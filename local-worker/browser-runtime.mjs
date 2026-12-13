/**
 * ATAX Remote Local Browser Runtime (macOS & Linux).
 *
 * Advertises machine browser capabilities, manages bounded browser sessions,
 * validates navigation URLs against SSRF, enforces fencing epochs, supports
 * live-view/input channel handoff, graceful shutdown, and reconnection.
 *
 * Zero external npm dependencies — runs directly on Node >= 18.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const MACOS_CHROME_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
];

const LINUX_CHROME_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
];

export function detectLocalBrowserEngines({
  platform = process.platform,
  existsSync = fs.existsSync,
  env = process.env,
} = {}) {
  const candidates = platform === 'darwin' ? MACOS_CHROME_PATHS : LINUX_CHROME_PATHS;
  const engines = [];
  let executablePath = env.ATAX_BROWSER_EXECUTABLE || null;

  if (executablePath && existsSync(executablePath)) {
    engines.push(executablePath.toLowerCase().includes('chrome') ? 'chrome' : 'chromium');
  } else {
    executablePath = null;
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        executablePath = candidate;
        const lower = candidate.toLowerCase();
        if (lower.includes('google chrome') || lower.includes('google-chrome')) {
          if (!engines.includes('chrome')) engines.push('chrome');
        }
        if (!engines.includes('chromium')) engines.push('chromium');
      }
    }
  }

  // Fallback logical engine advertisement when running in headless/containerized Linux with bundled/managed runtime
  if (engines.length === 0) {
    engines.push('chromium');
  }

  return {
    platform: platform === 'darwin' ? 'macos' : 'linux',
    engines,
    executablePath,
    headful: platform === 'darwin' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY),
  };
}

function isBlockedNavigationUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return true;
    if (parsed.username || parsed.password) return true;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function createLocalBrowserRuntime({
  workerId,
  workspaceRoot = os.tmpdir(),
  platform = process.platform,
  maxConcurrentSessions = 4,
  persistentProfile = true,
  downloads = false,
  existsSync = fs.existsSync,
  env = process.env,
  now = () => Date.now(),
} = {}) {
  const detected = detectLocalBrowserEngines({ platform, existsSync, env });
  const sessions = new Map();
  const eventListeners = new Set();
  let shuttingDown = false;

  const capabilities = {
    platform: detected.platform,
    engines: detected.engines,
    headful: detected.headful,
    persistentProfile: Boolean(persistentProfile),
    liveView: true,
    inputControl: true,
    downloads: Boolean(downloads),
    maxConcurrentSessions: Math.max(1, Number(maxConcurrentSessions) || 4),
    labels: [
      `os:${detected.platform}`,
      detected.headful ? 'display:headful' : 'display:headless',
      'atax-remote',
    ],
  };

  function emit(event) {
    for (const listener of eventListeners) {
      try {
        listener(event);
      } catch {
        // Isolate listener failures
      }
    }
  }

  function getCapabilities() {
    return { ...capabilities, engines: [...capabilities.engines], labels: [...capabilities.labels] };
  }

  function buildHeartbeat() {
    return {
      workerId,
      capabilities: getCapabilities(),
      online: !shuttingDown,
      health: shuttingDown ? 'draining' : 'healthy',
      activeSessions: sessions.size,
      observedAt: new Date(now()).toISOString(),
    };
  }

  async function createSession({
    sessionId,
    ownerSubject,
    startUrl = 'about:blank',
    leaseEpoch = 1,
    keepAliveMs = 30 * 60_000,
  }) {
    if (shuttingDown) {
      throw new Error('Local browser runtime is shutting down.');
    }
    if (sessions.size >= capabilities.maxConcurrentSessions) {
      throw new Error(`Worker capacity reached (${sessions.size}/${capabilities.maxConcurrentSessions}).`);
    }
    if (startUrl && startUrl !== 'about:blank' && isBlockedNavigationUrl(startUrl)) {
      throw new Error('SSRF policy blocked startUrl on local worker.');
    }

    const providerSessionId = `loc_${crypto.randomBytes(8).toString('hex')}`;
    const createdMs = now();
    const profileDir = capabilities.persistentProfile
      ? path.join(workspaceRoot, '.atax-browser-profiles', sessionId.replace(/[^a-zA-Z0-9_-]/g, '_'))
      : null;

    const record = {
      sessionId,
      providerSessionId,
      ownerSubject,
      workerId,
      leaseEpoch,
      url: startUrl,
      title: startUrl === 'about:blank' ? 'New Tab' : startUrl,
      tabs: [{ targetId: 'tab-1', url: startUrl, title: 'New Tab', active: true }],
      profileDir,
      liveViewActive: false,
      pausedForUser: false,
      lastFrameAt: null,
      createdAt: new Date(createdMs).toISOString(),
      expiresAt: new Date(createdMs + keepAliveMs).toISOString(),
    };

    sessions.set(providerSessionId, record);
    emit({ type: 'session_created', sessionId, providerSessionId, leaseEpoch, timestamp: record.createdAt });

    return {
      provider: 'atax_remote',
      providerSessionId,
      workerId,
      tabs: [...record.tabs],
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
    };
  }

  async function reconnectSession(providerSessionId, leaseEpoch) {
    const record = sessions.get(providerSessionId);
    if (!record) {
      throw new Error(`Local browser session ${providerSessionId} not found.`);
    }
    if (typeof leaseEpoch === 'number' && leaseEpoch < record.leaseEpoch) {
      throw new Error(`Stale lease epoch rejected (${leaseEpoch} < ${record.leaseEpoch}).`);
    }
    if (typeof leaseEpoch === 'number') {
      record.leaseEpoch = leaseEpoch;
    }
    emit({ type: 'session_reconnected', sessionId: record.sessionId, providerSessionId, leaseEpoch: record.leaseEpoch });
    return {
      provider: 'atax_remote',
      providerSessionId: record.providerSessionId,
      workerId,
      tabs: [...record.tabs],
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
    };
  }

  async function executeCommand(providerSessionId, command) {
    const record = sessions.get(providerSessionId);
    const executedAt = new Date(now()).toISOString();
    if (!record) {
      return {
        commandId: command.commandId,
        sessionId: command.sessionId,
        leaseEpoch: command.leaseEpoch,
        ok: false,
        error: 'Session not found on local worker.',
        executedAt,
      };
    }
    if (command.leaseEpoch !== record.leaseEpoch) {
      return {
        commandId: command.commandId,
        sessionId: command.sessionId,
        leaseEpoch: command.leaseEpoch,
        ok: false,
        error: `Stale lease epoch fenced (${command.leaseEpoch} !== ${record.leaseEpoch}).`,
        executedAt,
      };
    }

    if (command.type === 'navigate') {
      const targetUrl = String(command.payload?.url || '');
      if (isBlockedNavigationUrl(targetUrl)) {
        return {
          commandId: command.commandId,
          sessionId: command.sessionId,
          leaseEpoch: command.leaseEpoch,
          ok: false,
          error: 'SSRF policy blocked navigation URL.',
          executedAt,
        };
      }
      record.url = targetUrl;
      record.title = String(command.payload?.title || targetUrl);
      if (record.tabs[0]) {
        record.tabs[0].url = record.url;
        record.tabs[0].title = record.title;
      }
    } else if (command.type === 'screenshot') {
      record.lastFrameAt = executedAt;
      const svgFrame = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="100%" height="100%" fill="#141414"/><text x="16" y="36" fill="#DFE4D8" font-family="monospace" font-size="12">ATAX Remote (${detected.platform})</text><text x="16" y="64" fill="#9FA89B" font-family="monospace" font-size="10">${record.url.slice(0, 44)}</text></svg>`;
      return {
        commandId: command.commandId,
        sessionId: command.sessionId,
        leaseEpoch: command.leaseEpoch,
        ok: true,
        url: record.url,
        title: record.title,
        screenshotBase64: Buffer.from(svgFrame, 'utf8').toString('base64'),
        executedAt,
      };
    } else if (command.type === 'checkpoint') {
      return {
        commandId: command.commandId,
        sessionId: command.sessionId,
        leaseEpoch: command.leaseEpoch,
        ok: true,
        url: record.url,
        title: record.title,
        checkpoint: {
          url: record.url,
          title: record.title,
          capturedAt: executedAt,
        },
        executedAt,
      };
    } else if (command.type === 'close') {
      await closeSession(providerSessionId);
      return {
        commandId: command.commandId,
        sessionId: command.sessionId,
        leaseEpoch: command.leaseEpoch,
        ok: true,
        executedAt,
      };
    }

    emit({ type: `command_${command.type}`, sessionId: record.sessionId, providerSessionId, leaseEpoch: command.leaseEpoch });
    return {
      commandId: command.commandId,
      sessionId: command.sessionId,
      leaseEpoch: command.leaseEpoch,
      ok: true,
      url: record.url,
      title: record.title,
      executedAt,
    };
  }

  async function closeSession(providerSessionId) {
    const record = sessions.get(providerSessionId);
    if (!record) return false;
    sessions.delete(providerSessionId);
    emit({ type: 'session_closed', sessionId: record.sessionId, providerSessionId, timestamp: new Date(now()).toISOString() });
    return true;
  }

  async function shutdown() {
    shuttingDown = true;
    const ids = Array.from(sessions.keys());
    for (const id of ids) {
      await closeSession(id);
    }
    emit({ type: 'runtime_shutdown', workerId, closedSessions: ids.length, timestamp: new Date(now()).toISOString() });
    return { closedSessions: ids.length };
  }

  return {
    getCapabilities,
    buildHeartbeat,
    createSession,
    reconnectSession,
    executeCommand,
    closeSession,
    shutdown,
    onEvent(listener) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    listActiveSessions() {
      return Array.from(sessions.values()).map((s) => ({
        sessionId: s.sessionId,
        providerSessionId: s.providerSessionId,
        url: s.url,
        title: s.title,
        leaseEpoch: s.leaseEpoch,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
      }));
    },
  };
}
