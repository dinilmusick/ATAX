#!/usr/bin/env node
/**
 * ATAX Local Compute Worker Daemon
 *
 * Zero-dependency outbound daemon for macOS (including Intel x64 / Monterey 12.7.6)
 * and Ubuntu Linux. Connects outbound over HTTPS to the ATAX MCP server (no port
 * forwarding required), clones/checks out repositories inside a sandboxed workspace
 * directory, runs build/test/deploy steps, and streams logs back to ATAX.
 *
 * Requires: Node.js >= 18 (uses built-in global fetch; zero npm dependencies).
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRemoteConfigAgent, loadLocalPolicyCeiling, saveLocalPolicyCeiling } from './remote-config-agent.mjs';
import { inspectMachineCapabilities } from './macos-trust.mjs';
import { createAppSupervisor } from './app-supervisor.mjs';
import { fileURLToPath } from 'node:url';
import { launchNativeMacApp } from './native-app-manager.mjs';
import { createSelfUpdater } from './self-updater.mjs';
import { createLocalBrowserRuntime } from './browser-runtime.mjs';

function normalizeServerUrlList(rawValues) {
  const seen = new Set();
  const list = [];
  for (const raw of rawValues) {
    for (const part of String(raw || '').split(/[\s,]+/)) {
      const cleaned = part.trim().replace(/\/+$/, '');
      if (!cleaned || seen.has(cleaned)) continue;
      if (!/^https?:\/\/.+/.test(cleaned)) continue;
      seen.add(cleaned);
      list.push(cleaned);
    }
  }
  return list;
}

const SEED_SERVER_URLS = (() => {
  const parsed = normalizeServerUrlList([process.env.ATAX_SERVER_URLS, process.env.ATAX_SERVER_URL]);
  return parsed.length > 0 ? parsed : ['http://127.0.0.1:8787'];
})();
const FLEET_DISCOVERY_ENABLED = String(process.env.ATAX_FLEET_DISCOVERY || 'true').toLowerCase() !== 'false';
const FLEET_REFRESH_MS = Math.max(30_000, Number(process.env.ATAX_FLEET_REFRESH_MS || 5 * 60_000));
const WORKER_TOKEN = String(process.env.ATAX_WORKER_TOKEN || '').trim();
const WORKER_ID = String(process.env.ATAX_WORKER_ID || `${os.hostname().replace(/[^a-zA-Z0-9._-]/g, '-')}`).slice(0, 80);
const WORKSPACE_ROOT = path.resolve(process.env.ATAX_WORKSPACE_DIR || path.join(os.homedir(), 'atax-workspaces'));
const POLL_INTERVAL_MS = Math.max(1_000, Number(process.env.ATAX_POLL_INTERVAL_MS || 3_000));
const DEFAULT_TIMEOUT_MS = Math.max(5_000, Number(process.env.ATAX_JOB_TIMEOUT_MS || 15 * 60_000));
const PNPM_STORE_DIR = process.env.ATAX_PNPM_STORE_DIR || process.env.PNPM_STORE_DIR || '';
const BUN_CACHE_DIR = process.env.ATAX_BUN_CACHE_DIR || process.env.BUN_INSTALL_CACHE_DIR || '';
const DRAIN_FILE = path.resolve(process.env.ATAX_DRAIN_FILE || path.join(WORKSPACE_ROOT, '.atax-worker-drain'));
const PID_FILE = path.resolve(process.env.ATAX_PID_FILE || path.join(WORKSPACE_ROOT, '.atax-worker.pid'));
const STATE_FILE = path.resolve(process.env.ATAX_STATE_FILE || path.join(WORKSPACE_ROOT, '.atax-worker-state.json'));
const MESSAGES_FILE = path.resolve(process.env.ATAX_MESSAGES_FILE || path.join(WORKSPACE_ROOT, '.atax-remote-messages.json'));
const LOCAL_POLICY_FILE = path.resolve(process.env.ATAX_LOCAL_POLICY_FILE || path.join(os.homedir(), '.atax-remote-local-policy.json'));
const REMOTE_FEATURES_ENABLED = String(process.env.ATAX_REMOTE_CONTROL_PLANE || 'true').toLowerCase() !== 'false';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF_UPDATE_INTERVAL_MS = Math.max(60_000, Number(process.env.ATAX_SELF_UPDATE_INTERVAL_MS || 15 * 60_000));

fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

let candidateUrls = [...SEED_SERVER_URLS];
let activeServerUrl = candidateUrls[0];
let nextUrlCursor = 0;
let stopping = false;
let drainSignaled = false;
let forceStopping = false;
let activeChild = null;
let activeJobId = null;
let cancelRequested = false;
let sleepWake = null;
let streamAbort = null;
let claimLoopPromise = null;
let claimAgain = false;

function isDrainFilePresent() {
  try {
    return fs.existsSync(DRAIN_FILE);
  } catch {
    return false;
  }
}

function isDraining() {
  return stopping || drainSignaled || isDrainFilePresent();
}

function writeWorkerState(status, extra = {}) {
  try {
    const payload = {
      pid: process.pid,
      workerId: WORKER_ID,
      serverUrl: activeServerUrl,
      serverUrls: candidateUrls,
      status,
      currentJobId: activeJobId,
      draining: isDraining(),
      updatedAt: new Date().toISOString(),
      ...extra,
    };
    const tmp = `${STATE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n');
    fs.renameSync(tmp, STATE_FILE);
  } catch {
    // Best-effort local status file
  }
}

function writePidFile() {
  try {
    fs.writeFileSync(PID_FILE, `${process.pid}\n`);
  } catch {
    // Best-effort local PID file
  }
}

function cleanupRuntimeFiles() {
  try {
    if (fs.existsSync(PID_FILE) && fs.readFileSync(PID_FILE, 'utf8').trim() === String(process.pid)) {
      fs.unlinkSync(PID_FILE);
    }
  } catch {
    // Ignore cleanup errors
  }
}

function wakeLoop() {
  if (streamAbort) {
    try {
      streamAbort.abort();
    } catch {}
    streamAbort = null;
  }
  if (typeof sleepWake === 'function') {
    const fn = sleepWake;
    sleepWake = null;
    fn();
  }
}

function detectCapabilities() {
  const candidates = ['git', 'node', 'npm', 'pnpm', 'bun', 'python3', 'docker'];
  const found = [];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 3000 });
      found.push(bin);
    } catch {
      // Tool not installed on this machine
    }
  }
  return found;
}

function buildHeaders() {
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (WORKER_TOKEN) headers.authorization = `Bearer ${WORKER_TOKEN}`;
  return headers;
}

function mergeFleetUrls(fleetUrls, { removeUrl = null } = {}) {
  if (!FLEET_DISCOVERY_ENABLED) return;
  let next = [...candidateUrls];
  if (removeUrl) {
    const cleanedRemove = String(removeUrl).trim().replace(/\/+$/, '');
    if (cleanedRemove && !SEED_SERVER_URLS.includes(cleanedRemove)) {
      next = next.filter((u) => u !== cleanedRemove);
    }
  }
  if (Array.isArray(fleetUrls) && fleetUrls.length > 0) {
    const discovered = normalizeServerUrlList(fleetUrls);
    if (discovered.length > 0) {
      next = normalizeServerUrlList([...next, ...discovered]);
    }
  }
  if (next.length > 0) {
    const changed = next.length !== candidateUrls.length || next.some((u, i) => u !== candidateUrls[i]);
    candidateUrls = next;
    if (!candidateUrls.includes(activeServerUrl)) {
      activeServerUrl = candidateUrls[0];
    }
    if (changed) {
      console.log(`[atax-local-worker] updated ATAX Worker fleet (${candidateUrls.length}): ${candidateUrls.join(', ')}`);
      writeWorkerState(activeJobId ? 'busy' : isDraining() ? 'draining' : 'idle');
    }
  }
}

async function apiRequest(method, endpoint, body, { rotate = false } = {}) {
  const urls = candidateUrls.length > 0 ? candidateUrls : SEED_SERVER_URLS;
  let startIdx = 0;
  if (rotate && urls.length > 1) {
    startIdx = nextUrlCursor % urls.length;
    nextUrlCursor = (nextUrlCursor + 1) % urls.length;
  } else {
    const activeIdx = urls.indexOf(activeServerUrl);
    startIdx = activeIdx >= 0 ? activeIdx : 0;
  }

  let lastError = null;
  for (let offset = 0; offset < urls.length; offset += 1) {
    const baseUrl = urls[(startIdx + offset) % urls.length];
    try {
      const res = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: buildHeaders(),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20_000),
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      if (res.ok) {
        activeServerUrl = baseUrl;
        return data;
      }
      const err = new Error(`HTTP ${res.status} ${endpoint} (${baseUrl}): ${data?.error || text.slice(0, 160)}`);
      if (res.status === 400 || res.status === 403) {
        throw err;
      }
      lastError = err;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (lastError.message.startsWith('HTTP 400 ') || lastError.message.startsWith('HTTP 403 ')) {
        throw lastError;
      }
    }
  }
  throw lastError || new Error(`All ATAX server URLs failed for ${endpoint}`);
}

async function apiPost(endpoint, body, opts = {}) {
  return apiRequest('POST', endpoint, body, opts);
}

async function apiGet(endpoint, opts = {}) {
  return apiRequest('GET', endpoint, undefined, opts);
}

async function apiDelete(endpoint, opts = {}) {
  return apiRequest('DELETE', endpoint, undefined, opts);
}

const localBrowserRuntime = createLocalBrowserRuntime({
  workerId: WORKER_ID,
  workspaceRoot: WORKSPACE_ROOT,
});

const remoteConfigAgent = createRemoteConfigAgent({
  workerId: WORKER_ID,
  workspaceRoot: WORKSPACE_ROOT,
  localPolicyFile: LOCAL_POLICY_FILE,
  inspectCapabilities: () => inspectMachineCapabilities(),
});

async function resolveGitAuthForRepo(repoUrl) {
  try {
    const res = await apiPost('/api/remote/git-auth', {
      workerId: WORKER_ID,
      repoUrl,
    }, { timeoutMs: 12_000 });
    if (res && res.authenticated && res.host && res.extraHeader) {
      return res;
    }
  } catch {
    // Fall back to unauthenticated or local git credentials
  }
  return { authenticated: false };
}

async function resolveAppVaultEnvForInstance(instanceId) {
  try {
    return await apiPost(
      '/api/remote/vault/broker',
      {
        workerId: WORKER_ID,
        instanceId,
      },
      { timeoutMs: 12_000 }
    );
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      env: {},
      bindings: [],
    };
  }
}

const appSupervisor = createAppSupervisor({
  workerId: WORKER_ID,
  workspaceRoot: WORKSPACE_ROOT,
  getEffectiveConfig: () => remoteConfigAgent.getCurrentEffectiveConfig(),
  resolveGitAuth: resolveGitAuthForRepo,
  resolveAppVaultEnv: resolveAppVaultEnvForInstance,
  reportAppState: (instanceId, statePatch) =>
    apiPost(`/api/remote/apps/${encodeURIComponent(instanceId)}/state`, {
      workerId: WORKER_ID,
      ...statePatch,
    }),
  registerEndpoint: (endpointPayload) =>
    apiPost('/api/remote/endpoints/register', {
      workerId: WORKER_ID,
      ...endpointPayload,
    }),
  updateEndpointHealth: (endpointId, healthPatch) =>
    apiPost(`/api/remote/endpoints/${encodeURIComponent(endpointId)}/health`, {
      workerId: WORKER_ID,
      ...healthPatch,
    }),
  deregisterEndpoints: (instanceId) =>
    apiDelete(`/api/remote/apps/${encodeURIComponent(instanceId)}/endpoints?workerId=${encodeURIComponent(WORKER_ID)}`),
});

const MESSAGE_RETENTION_DAYS = 30;
let cachedRemoteMessages = [];

function writeLocalMessagesSnapshot(messages) {
  try {
    const now = Date.now();
    const active = (Array.isArray(messages) ? messages : [])
      .filter((m) => m && m.id && (!m.expiresAt || Date.parse(m.expiresAt) > now))
      .slice(-200);
    cachedRemoteMessages = active;
    fs.mkdirSync(path.dirname(MESSAGES_FILE), { recursive: true });
    const tmp = `${MESSAGES_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(
      tmp,
      JSON.stringify(
        {
          workerId: WORKER_ID,
          retentionDays: MESSAGE_RETENTION_DAYS,
          updatedAt: new Date().toISOString(),
          messages: active,
        },
        null,
        2
      ),
      { mode: 0o600 }
    );
    fs.renameSync(tmp, MESSAGES_FILE);
  } catch {
    // Non-fatal local snapshot write
  }
}

function notifyDesktopMessage(msg) {
  if (!msg || msg.senderType === 'device_user') return;
  const title = `ATAX · ${String(msg.senderLabel || 'Agent').slice(0, 60)}`;
  const body = String(msg.body || '').replace(/[\r\n]+/g, ' ').slice(0, 180);
  try {
    if (process.platform === 'darwin') {
      const script = `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)}`;
      const child = spawn('osascript', ['-e', script], { stdio: 'ignore', detached: true });
      child.unref?.();
    } else if (process.platform === 'linux') {
      const env = { ...process.env };
      if (!env.DISPLAY && !env.WAYLAND_DISPLAY) env.DISPLAY = ':0';
      const child = spawn('notify-send', ['-a', 'ATAX Remote', title, body], {
        env,
        stdio: 'ignore',
        detached: true,
      });
      child.unref?.();
    }
  } catch {
    // Non-fatal notification failure
  }
}

async function syncRemoteMessages() {
  try {
    const res = await ataxFetch(`/api/remote/messages?workerId=${encodeURIComponent(WORKER_ID)}&limit=100`, {
      method: 'GET',
    });
    if (res && Array.isArray(res.messages)) {
      writeLocalMessagesSnapshot(res.messages);
    }
  } catch {
    // Best-effort startup sync
  }
}

function handleIncomingRemoteMessage(msg) {
  if (!msg || !msg.id) return;
  const existingIdx = cachedRemoteMessages.findIndex((m) => m.id === msg.id);
  const next = existingIdx >= 0
    ? cachedRemoteMessages.map((m, idx) => (idx === existingIdx ? msg : m))
    : [...cachedRemoteMessages, msg];
  writeLocalMessagesSnapshot(next);
  if (existingIdx < 0) {
    notifyDesktopMessage(msg);
  }
}

async function reconcileRemoteConfig({ forceReconcile = false } = {}) {
  if (!REMOTE_FEATURES_ENABLED) return;
  try {
    const res = await apiGet(`/api/remote/config?workerId=${encodeURIComponent(WORKER_ID)}`);
    if (!res?.desired_config) return;
    const applied = await remoteConfigAgent.applyDesiredConfig(res.desired_config, { forceReconcile });
    await apiPost('/api/remote/effective-state', {
      workerId: WORKER_ID,
      ...applied.report,
    }).catch(() => {});
  } catch {
    // Control plane may be an older server without /api/remote/config; preserve backward compatibility
  }
}

async function reconcilePersistentApps() {
  if (!REMOTE_FEATURES_ENABLED) return;
  try {
    const res = await apiGet(`/api/remote/apps?workerId=${encodeURIComponent(WORKER_ID)}`);
    if (Array.isArray(res?.instances)) {
      await appSupervisor.reconcileAll(res.instances);
    }
  } catch {
    // Preserve backward compatibility with older servers
  }
}

async function handleGatewayRelayRequest(reqData) {
  if (!reqData?.requestId) return;
  const respond = (payload) =>
    apiPost(`/api/remote/gateway/respond/${encodeURIComponent(reqData.requestId)}`, {
      workerId: WORKER_ID,
      ...payload,
    }).catch(() => {});

  try {
    const inst = appSupervisor.getInstance(reqData.instanceId);
    if (!inst || inst.state !== 'running') {
      await respond({ status: 503, headers: { 'content-type': 'application/json' }, bodyBase64: Buffer.from(JSON.stringify({ error: 'Target app instance is not running' })).toString('base64') });
      return;
    }
    const localHost = reqData.localHost || '127.0.0.1';
    if (!['127.0.0.1', 'localhost', '::1'].includes(localHost)) {
      await respond({ status: 403, headers: { 'content-type': 'application/json' }, bodyBase64: Buffer.from(JSON.stringify({ error: 'Non-loopback gateway target rejected' })).toString('base64') });
      return;
    }
    const targetUrl = `${reqData.protocol || 'http'}://${localHost}:${reqData.localPort}${reqData.path || '/'}`;
    const bodyBuf = reqData.bodyBase64 ? Buffer.from(reqData.bodyBase64, 'base64') : undefined;
    const upstreamRes = await fetch(targetUrl, {
      method: reqData.method || 'GET',
      headers: reqData.headers || {},
      ...(bodyBuf && !['GET', 'HEAD'].includes(reqData.method) ? { body: bodyBuf } : {}),
      signal: AbortSignal.timeout(12_000),
    });
    const respBuf = Buffer.from(await upstreamRes.arrayBuffer());
    const respHeaders = {};
    for (const [k, v] of upstreamRes.headers.entries()) {
      respHeaders[k] = v;
    }
    await respond({
      status: upstreamRes.status,
      headers: respHeaders,
      bodyBase64: respBuf.toString('base64'),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await respond({
      status: 502,
      headers: { 'content-type': 'application/json' },
      bodyBase64: Buffer.from(JSON.stringify({ error: `Local upstream error: ${msg}` })).toString('base64'),
    });
  }
}

export function resolveSafeRepoDir(repoName, workspaceRoot = WORKSPACE_ROOT) {
  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(String(repoName || ''))) {
    throw new Error(`Invalid repoName "${repoName}": only letters, digits, ., _, - are allowed`);
  }
  const target = path.resolve(workspaceRoot, repoName);
  const rel = path.relative(workspaceRoot, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Path traversal rejected outside ATAX_WORKSPACE_DIR');
  }
  return target;
}

function buildJobEnv(extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  if (PNPM_STORE_DIR && !env.PNPM_STORE_DIR) env.PNPM_STORE_DIR = PNPM_STORE_DIR;
  if (BUN_CACHE_DIR && !env.BUN_INSTALL_CACHE_DIR) env.BUN_INSTALL_CACHE_DIR = BUN_CACHE_DIR;
  return env;
}

async function sendLog(jobId, step, stream, text) {
  try {
    const res = await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/log`, {
      workerId: WORKER_ID,
      step,
      stream,
      text,
    });
    if (res?.cancelRequested) {
      cancelRequested = true;
      if (activeChild) activeChild.kill('SIGTERM');
    }
  } catch {
    // Best-effort log shipping
  }
}

async function sendStep(jobId, step, status, exitCode = null) {
  try {
    const res = await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/step`, {
      workerId: WORKER_ID,
      step,
      status,
      exitCode,
    });
    if (res?.cancelRequested) {
      cancelRequested = true;
      if (activeChild) activeChild.kill('SIGTERM');
    }
  } catch {
    // Best-effort step reporting
  }
}

function runProcess(jobId, stepName, command, args, cwd, env, timeoutMs, useShell = false) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      shell: useShell,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChild = child;

    const timer = setTimeout(() => {
      sendLog(jobId, stepName, 'stderr', `Step timed out after ${timeoutMs}ms\n`);
      child.kill('SIGTERM');
    }, timeoutMs);

    const logPromises = [];
    child.stdout.on('data', (chunk) => {
      logPromises.push(sendLog(jobId, stepName, 'stdout', chunk.toString()));
    });
    child.stderr.on('data', (chunk) => {
      logPromises.push(sendLog(jobId, stepName, 'stderr', chunk.toString()));
    });

    child.on('error', async (err) => {
      clearTimeout(timer);
      activeChild = null;
      await sendLog(jobId, stepName, 'stderr', `${err.message}\n`);
      await Promise.allSettled(logPromises);
      resolve(1);
    });

    child.on('close', async (code) => {
      clearTimeout(timer);
      activeChild = null;
      await Promise.allSettled(logPromises);
      resolve(code ?? 1);
    });
  });
}

async function executeJob(job) {
  const jobId = job.job_id;
  const timeoutMs = Number(job.timeout_ms || DEFAULT_TIMEOUT_MS);
  const jobEnv = buildJobEnv(job.env || {});
  activeJobId = jobId;
  cancelRequested = false;
  writeWorkerState('busy');

  try {
    const repoDir = resolveSafeRepoDir(job.repo_name);

    await sendStep(jobId, 'git-checkout', 'started');
    const jobGitAuth = await resolveGitAuthForRepo(job.repo_url);
    const withJobGitAuth = (args) =>
      jobGitAuth && jobGitAuth.authenticated && jobGitAuth.host && jobGitAuth.extraHeader
        ? ['-c', `http.${jobGitAuth.host}.extraheader=${jobGitAuth.extraHeader}`, ...args]
        : args;
    let gitCode = 0;
    if (!fs.existsSync(path.join(repoDir, '.git'))) {
      gitCode = await runProcess(jobId, 'git-checkout', 'git', withJobGitAuth(['clone', job.repo_url, repoDir]), WORKSPACE_ROOT, jobEnv, timeoutMs);
    } else {
      gitCode = await runProcess(jobId, 'git-checkout', 'git', withJobGitAuth(['fetch', '--all', '--prune']), repoDir, jobEnv, timeoutMs);
    }
    if (gitCode === 0 && !cancelRequested) {
      gitCode = await runProcess(jobId, 'git-checkout', 'git', ['checkout', job.ref || 'main'], repoDir, jobEnv, timeoutMs);
    }
    if (gitCode === 0 && !cancelRequested) {
      let hasUpstreamBranch = false;
      try {
        execFileSync('git', ['symbolic-ref', '--quiet', 'HEAD'], { cwd: repoDir, stdio: 'ignore' });
        execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { cwd: repoDir, stdio: 'ignore' });
        hasUpstreamBranch = true;
      } catch {
        hasUpstreamBranch = false;
      }
      if (hasUpstreamBranch) {
        gitCode = await runProcess(jobId, 'git-checkout', 'git', withJobGitAuth(['pull', '--ff-only']), repoDir, jobEnv, timeoutMs);
      }
    }
    await sendStep(jobId, 'git-checkout', gitCode === 0 ? 'succeeded' : 'failed', gitCode);

    if (cancelRequested) {
      await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
        workerId: WORKER_ID,
        status: 'cancelled',
        exitCode: 130,
      });
      return;
    }
    if (gitCode !== 0) {
      await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
        workerId: WORKER_ID,
        status: 'failed',
        exitCode: gitCode,
        error: 'Git checkout failed',
      });
      return;
    }

    for (const step of job.steps || []) {
      if (cancelRequested) {
        await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
          workerId: WORKER_ID,
          status: 'cancelled',
          exitCode: 130,
        });
        return;
      }
      await sendStep(jobId, step.name, 'started');
      const code = await runProcess(jobId, step.name, step.cmd, [], repoDir, jobEnv, timeoutMs, true);
      await sendStep(jobId, step.name, code === 0 ? 'succeeded' : 'failed', code);

      if (cancelRequested) {
        await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
          workerId: WORKER_ID,
          status: 'cancelled',
          exitCode: 130,
        });
        return;
      }
      if (code !== 0) {
        await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
          workerId: WORKER_ID,
          status: 'failed',
          exitCode: code,
          error: `Step "${step.name}" failed with exit code ${code}`,
        });
        return;
      }
    }

    await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
      workerId: WORKER_ID,
      status: 'succeeded',
      exitCode: 0,
    });
  } catch (err) {
    await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
      workerId: WORKER_ID,
      status: 'failed',
      exitCode: 1,
      error: err instanceof Error ? err.message : String(err),
    }).catch(() => {});
  } finally {
    activeChild = null;
    activeJobId = null;
    cancelRequested = false;
    writeWorkerState(isDraining() ? 'draining' : 'idle');
  }
}

async function register() {
  const capabilities = detectCapabilities();
  const regRes = await apiPost(
    '/api/local-workers/register',
    {
      workerId: WORKER_ID,
      hostname: os.hostname(),
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      cpus: os.cpus().length,
      workspaceRoot: WORKSPACE_ROOT,
      capabilities: [...new Set([...capabilities, 'browser'])],
      metadata: {
        browserCapabilities: localBrowserRuntime.getCapabilities(),
        browserHeartbeat: localBrowserRuntime.buildHeartbeat(),
        nodeVersion: process.version,
        sharedPnpmStore: Boolean(PNPM_STORE_DIR),
        sharedBunCache: Boolean(BUN_CACHE_DIR),
        eventDriven: true,
      },
    },
    { rotate: true }
  );
  if (Array.isArray(regRes?.fleetUrls)) {
    mergeFleetUrls(regRes.fleetUrls);
  }
  console.log(
    `[atax-local-worker] registered "${WORKER_ID}" (${process.platform}/${process.arch}) via ${activeServerUrl} (fleet: ${candidateUrls.join(', ')}; capabilities: ${capabilities.join(', ')})`
  );
}

async function markOffline() {
  try {
    await localBrowserRuntime.shutdown().catch(() => {});
    await apiPost('/api/local-workers/heartbeat', {
      workerId: WORKER_ID,
      status: 'offline',
      currentJobId: null,
    });
    console.log(`[atax-local-worker] marked "${WORKER_ID}" offline`);
  } catch {
    // Best-effort offline notification
  }
}

async function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (sleepWake === done) sleepWake = null;
      resolve();
    }, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    sleepWake = done;
  });
}

function triggerClaimLoop(onAuthLost) {
  if (isDraining()) return;
  if (claimLoopPromise) {
    claimAgain = true;
    return;
  }
  claimLoopPromise = (async () => {
    do {
      claimAgain = false;
      while (!isDraining()) {
        const poll = await apiPost('/api/local-workers/poll', { workerId: WORKER_ID }, { rotate: true });
        if (poll?.cancelJobId && activeChild) {
          cancelRequested = true;
          activeChild.kill('SIGTERM');
        }
        if (!poll?.job) break;
        console.log(`[atax-local-worker] claimed job ${poll.job.job_id} (${poll.job.repo_name}@${poll.job.ref})`);
        await executeJob(poll.job);
      }
    } while (claimAgain && !isDraining());
  })()
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('HTTP 404') && typeof onAuthLost === 'function') {
        onAuthLost();
      } else {
        console.error(`[atax-local-worker] job claim error: ${msg}`);
      }
    })
    .finally(() => {
      claimLoopPromise = null;
    });
}

function handleSseEvent(eventName, rawData, onAuthLost) {
  let data = null;
  try {
    data = rawData ? JSON.parse(rawData) : null;
  } catch {
    return;
  }
  if (!data) return;

  if (eventName === 'connected') {
    if (Array.isArray(data.fleetUrls)) {
      mergeFleetUrls(data.fleetUrls);
    }
    writeWorkerState(activeJobId ? 'busy' : isDraining() ? 'draining' : 'idle', {
      eventMode: data.mode || 'sse',
    });
    if (data.hasQueuedJob && !isDraining()) {
      triggerClaimLoop(onAuthLost);
    }
    return;
  }

  if (eventName === 'fleet_event') {
    const appUrl = typeof data.appUrl === 'string' ? data.appUrl.trim().replace(/\/+$/, '') : '';
    if (appUrl) {
      if (data.status === 'disabled') {
        mergeFleetUrls(null, { removeUrl: appUrl });
      } else {
        console.log(`[atax-local-worker] Realtime fleet event (${data.eventType}): ${appUrl}`);
        mergeFleetUrls([appUrl]);
      }
    }
    return;
  }

  if (eventName === 'job_event') {
    if (data.cancelRequested && activeJobId && data.jobId === activeJobId && activeChild) {
      cancelRequested = true;
      activeChild.kill('SIGTERM');
      return;
    }
    if (data.status === 'queued' && !isDraining()) {
      triggerClaimLoop(onAuthLost);
    }
    return;
  }

  if (eventName === 'remote_config_event') {
    reconcileRemoteConfig().catch(() => {});
    return;
  }

  if (eventName === 'app_instance_event') {
    reconcilePersistentApps().catch(() => {});
    return;
  }

  if (eventName === 'native_app_event') {
    inspectMachineCapabilities()
      .then((caps) =>
        launchNativeMacApp(data, {
          effectiveConfig: remoteConfigAgent.getCurrentEffectiveConfig(),
          machineCapabilities: caps,
        })
      )
      .catch(() => {});
    return;
  }

  if (eventName === 'remote_message') {
    handleIncomingRemoteMessage(data);
    return;
  }

  if (eventName === 'gateway_request') {
    handleGatewayRelayRequest(data).catch(() => {});
    return;
  }

  if (eventName === 'stream_error') {
    throw new Error(data.message || 'Realtime stream error');
  }
}

async function readSseStream(body, onEvent, shouldStop = () => false) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!shouldStop()) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sepIdx;
      while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, sepIdx);
        buffer = buffer.slice(sepIdx + 2);
        if (!block.trim() || block.startsWith(':')) continue;
        let eventName = 'message';
        const dataLines = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length > 0) {
          let parsed = null;
          try {
            parsed = JSON.parse(dataLines.join('\n'));
          } catch {
            parsed = { raw: dataLines.join('\n') };
          }
          const stopSignal = await onEvent(eventName, parsed);
          if (stopSignal === true) return;
        }
      }
    }
  } finally {
    try { reader.cancel().catch(() => {}); } catch {}
  }
}

async function listenEventStream(onAuthLost) {
  const urls = candidateUrls.length > 0 ? candidateUrls : SEED_SERVER_URLS;
  const startIdx = urls.length > 1 ? nextUrlCursor % urls.length : 0;
  if (urls.length > 1) nextUrlCursor = (nextUrlCursor + 1) % urls.length;

  let res = null;
  let connectedUrl = null;
  let lastErr = null;
  const endpoint = `/api/local-workers/events?workerId=${encodeURIComponent(WORKER_ID)}`;

  for (let offset = 0; offset < urls.length; offset += 1) {
    if (isDraining()) return;
    const baseUrl = urls[(startIdx + offset) % urls.length];
    const ac = new AbortController();
    streamAbort = ac;
    const connectTimer = setTimeout(() => ac.abort(), 20_000);
    try {
      const candidateRes = await fetch(`${baseUrl}${endpoint}`, {
        method: 'GET',
        headers: { accept: 'text/event-stream', ...(WORKER_TOKEN ? { authorization: `Bearer ${WORKER_TOKEN}` } : {}) },
        signal: ac.signal,
      });
      clearTimeout(connectTimer);
      if (candidateRes.ok && candidateRes.body) {
        res = candidateRes;
        connectedUrl = baseUrl;
        activeServerUrl = baseUrl;
        break;
      }
      const errText = await candidateRes.text().catch(() => '');
      lastErr = new Error(`HTTP ${candidateRes.status} ${endpoint} (${baseUrl}): ${errText.slice(0, 160)}`);
      ac.abort();
      if (candidateRes.status === 400 || candidateRes.status === 403) throw lastErr;
    } catch (err) {
      clearTimeout(connectTimer);
      if (isDraining()) return;
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (!res || !res.body) {
    streamAbort = null;
    throw lastErr || new Error('Unable to open ATAX local-worker event stream');
  }

  console.log(`[atax-local-worker] subscribed to Realtime events via ${connectedUrl}`);
  try {
    await readSseStream(
      res.body,
      (eventName, data) => {
        if (!data || typeof data !== 'object' || 'raw' in data) {
          handleSseEvent(eventName, JSON.stringify(data?.raw ?? data), onAuthLost);
          return false;
        }
        handleSseEvent(eventName, JSON.stringify(data), onAuthLost);
        return false;
      },
      () => isDraining()
    );
  } finally {
    streamAbort = null;
  }
}

async function runLoop() {
  let registered = false;
  let backoffMs = Math.min(POLL_INTERVAL_MS, 2_000);
  let offlineMarkedForDrain = false;

  // Watch local drain file so `touch .atax-worker-drain` wakes SSE without network traffic
  const drainWatcher = setInterval(() => {
    if (isDrainFilePresent() && streamAbort) {
      wakeLoop();
    }
  }, 500);
  drainWatcher.unref?.();

  const selfUpdater = createSelfUpdater({
    repoDir: REPO_ROOT,
    workerId: WORKER_ID,
    platform: process.platform,
    isBusy: () => Boolean(activeJobId),
  });
  selfUpdater.handleStartupBootCheck();
  selfUpdater.checkAndApplyUpdate().catch((err) => {
    console.error(`[atax-self-updater] startup update check error: ${err instanceof Error ? err.message : String(err)}`);
  });
  const selfUpdateTimer = setInterval(() => {
    if (stopping || isDraining()) return;
    selfUpdater.checkAndApplyUpdate().catch((err) => {
      console.error(`[atax-self-updater] periodic update check error: ${err instanceof Error ? err.message : String(err)}`);
    });
  }, SELF_UPDATE_INTERVAL_MS);
  selfUpdateTimer.unref?.();

  writePidFile();
  writeWorkerState('starting');

  while (!stopping) {
    if (isDraining()) {
      if (claimLoopPromise) {
        await claimLoopPromise.catch(() => {});
      }
      if (registered && !offlineMarkedForDrain) {
        await markOffline();
        offlineMarkedForDrain = true;
      }
      writeWorkerState('drained');
      if (stopping) break;
      await sleep(500);
      if (!isDraining()) {
        registered = false;
        offlineMarkedForDrain = false;
        writeWorkerState('starting');
      }
      continue;
    }

    try {
      if (!registered) {
        await register();
        registered = true;
        offlineMarkedForDrain = false;
        selfUpdater.markBootHealthy();
        backoffMs = Math.min(POLL_INTERVAL_MS, 2_000);
        writeWorkerState('idle');
        await reconcileRemoteConfig({ forceReconcile: true });
        syncRemoteMessages().catch(() => {});
        await reconcilePersistentApps();
        appSupervisor.startHealthLoop();
        triggerClaimLoop(() => {
          registered = false;
          wakeLoop();
        });
      }

      await listenEventStream(() => {
        registered = false;
        wakeLoop();
      });

      if (claimLoopPromise) {
        await claimLoopPromise.catch(() => {});
      }
      if (stopping) break;
      if (isDraining()) continue;

      // SSE stream closed cleanly (e.g. edge worker recycle); reconnect promptly.
      await sleep(1_000);
    } catch (err) {
      if (isDraining()) continue;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('HTTP 404')) registered = false;
      console.error(`[atax-local-worker] event stream error: ${msg}; reconnecting in ${backoffMs}ms`);
      writeWorkerState('error', { lastError: msg });
      if (stopping) break;
      await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 30_000);
    }
  }

  clearInterval(drainWatcher);
  clearInterval(selfUpdateTimer);
  if (claimLoopPromise) {
    await claimLoopPromise.catch(() => {});
  }
  await appSupervisor.shutdownAll().catch(() => {});
  if (registered && !offlineMarkedForDrain) {
    await markOffline();
  }
  writeWorkerState('offline');
  cleanupRuntimeFiles();
  console.log(`[atax-local-worker] "${WORKER_ID}" stopped cleanly.`);
}

function handleSignal(sig) {
  if (sig === 'SIGUSR1') {
    drainSignaled = true;
    if (activeJobId) {
      console.log(`[atax-local-worker] drain requested (${sig}); finishing active job ${activeJobId} before stopping.`);
      writeWorkerState('draining');
    } else {
      console.log(`[atax-local-worker] drain requested (${sig}); no active job, marking offline.`);
    }
    wakeLoop();
    return;
  }

  if (!stopping) {
    stopping = true;
    if (activeJobId) {
      console.log(
        `[atax-local-worker] received ${sig}; finishing active job ${activeJobId} before shutting down (send ${sig} again to force-stop)...`
      );
      writeWorkerState('draining');
    } else {
      console.log(`[atax-local-worker] received ${sig}, shutting down cleanly...`);
      writeWorkerState('stopping');
    }
    wakeLoop();
    return;
  }

  if (!forceStopping) {
    forceStopping = true;
    console.log(`[atax-local-worker] received second ${sig}, force-stopping active job...`);
    cancelRequested = true;
    if (activeChild) activeChild.kill('SIGTERM');
    wakeLoop();
  }
}

function tryOpenBrowserUrl(url) {
  try {
    if (process.platform === 'darwin') {
      const child = spawn('open', [url], { stdio: 'ignore', detached: true });
      child.unref();
      return true;
    }
    if (process.platform === 'linux' && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
      const child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
      child.unref();
      return true;
    }
  } catch {
    // Ignore browser launch errors on headless terminals
  }
  return false;
}

export async function runEnrollment({
  serverUrls = SEED_SERVER_URLS,
  workerId = WORKER_ID,
  tokenFile = path.join(os.homedir(), '.atax-worker-token'),
  autoOpenBrowser = true,
} = {}) {
  let started = null;
  let originUrl = null;
  let lastErr = null;

  for (const baseUrl of serverUrls) {
    try {
      const res = await fetch(`${baseUrl}/api/local-workers/enroll/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          workerId,
          hostname: os.hostname(),
          platform: process.platform,
          arch: process.arch,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status} starting enrollment on ${baseUrl}`);
        continue;
      }
      const data = await res.json();
      if (data?.sessionId && data?.pairSecret && data?.userCode) {
        started = data;
        originUrl = baseUrl;
        break;
      }
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (!started || !originUrl) {
    throw lastErr || new Error('Unable to start ATAX worker enrollment across configured fleet URLs');
  }

  console.log('');
  console.log(`==> Automatic device pairing started for '${workerId}'`);
  console.log(`    Pairing Code: ${started.userCode}`);
  console.log(`    Approve URL:  ${started.verificationUrl}`);
  console.log(`    (Or ask an ATAX MCP agent: approve pairing code ${started.userCode})`);
  if (autoOpenBrowser && tryOpenBrowserUrl(started.verificationUrl)) {
    console.log('    Opened browser for one-click owner approval...');
  }
  console.log('==> Waiting for owner approval via Realtime push (zero polling)...');

  const eventsUrl = `${originUrl}/api/local-workers/enroll/events?sessionId=${encodeURIComponent(started.sessionId)}`;
  let resolvedToken = null;
  let resolvedFleet = [];

  for (let attempt = 0; attempt < 20 && !resolvedToken; attempt += 1) {
    const res = await fetch(eventsUrl, {
      method: 'GET',
      headers: {
        accept: 'text/event-stream',
        'x-atax-pair-secret': started.pairSecret,
      },
    });
    if (!res.ok || !res.body) {
      const msg = await res.text().catch(() => '');
      throw new Error(`Enrollment event stream failed (HTTP ${res.status}): ${msg.slice(0, 160)}`);
    }

    let terminalError = null;
    let streamDone = false;
    await readSseStream(res.body, (eventName, payload) => {
      if (eventName === 'approved' && payload?.token) {
        resolvedToken = payload.token;
        resolvedFleet = Array.isArray(payload.fleetUrls) ? payload.fleetUrls : [];
        streamDone = true;
        return true;
      }
      if (eventName === 'denied') {
        terminalError = new Error('Device pairing was denied by owner.');
        streamDone = true;
        return true;
      }
      if (eventName === 'expired') {
        terminalError = new Error('Device pairing code expired.');
        streamDone = true;
        return true;
      }
      if (eventName === 'claimed') {
        terminalError = new Error('Enrollment token was already claimed.');
        streamDone = true;
        return true;
      }
      return false;
    });

    if (terminalError) throw terminalError;
    if (resolvedToken || streamDone) break;
    await sleep(1_000);
  }

  if (!resolvedToken) {
    throw new Error('Did not receive worker token before enrollment stream closed');
  }

  fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
  fs.writeFileSync(tokenFile, `${resolvedToken}\n`, { mode: 0o600 });
  fs.chmodSync(tokenFile, 0o600);
  console.log(`==> Paired cleanly! Saved scoped device token to ${tokenFile}`);
  return { token: resolvedToken, fleetUrls: resolvedFleet, userCode: started.userCode };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    console.log(`OK ${WORKER_ID} node=${process.version}`);
    process.exit(0);
  }
  if (args.includes('--trusted-machine') || process.env.ATAX_TRUSTED_MACHINE === '1') {
    const current = loadLocalPolicyCeiling(LOCAL_POLICY_FILE);
    saveLocalPolicyCeiling(LOCAL_POLICY_FILE, {
      ...current,
      allowTrustedMachine: true,
      allowAppHosting: true,
      allowEndpointExposure: true,
      allowNativeApps: process.platform === 'darwin' || process.platform === 'linux',
    });
    console.log(`[atax-local-worker] Enabled local Trusted Machine policy ceiling in ${LOCAL_POLICY_FILE}`);
  }
  if (args.includes('--enroll')) {
    const tfIdx = args.indexOf('--token-file');
    const tokenFile = tfIdx !== -1 && args[tfIdx + 1]
      ? path.resolve(args[tfIdx + 1])
      : path.join(os.homedir(), '.atax-worker-token');
    const noBrowser = args.includes('--no-browser');
    runEnrollment({ tokenFile, autoOpenBrowser: !noBrowser }).catch((err) => {
      console.error(`[atax-local-worker] enrollment failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
  } else {
    process.on('SIGUSR1', () => handleSignal('SIGUSR1'));
    process.on('SIGINT', () => handleSignal('SIGINT'));
    process.on('SIGTERM', () => handleSignal('SIGTERM'));
    runLoop();
  }
}
