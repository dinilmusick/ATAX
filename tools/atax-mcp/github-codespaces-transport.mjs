/**
 * tools/atax-mcp/github-codespaces-transport.mjs
 * Area B: Secure remote development execution transport for GitHub Codespaces.
 *
 * GitHub's Codespaces REST API manages machine lifecycle (create/start/stop/delete/publish),
 * but does not expose an arbitrary shell-execution endpoint. This module provides the
 * missing execution transport layer:
 *   - HTTPS SSH Execution Bridge (`http_relay`) for Cloudflare Worker / MCP control-plane execution
 *   - Sanitized `gh codespace ssh` CLI specification (`ssh_cli_spec`) for external agent workers
 *   - Safe repository file read/write with path-traversal protection
 *   - Bounded command execution, output truncation, timeout enforcement, and secret scrubbing
 *   - Local dev server process management and forwarded port inspection
 *
 * Pure ES module (zero external dependencies).
 */
import { validateCodespaceName } from './github-codespaces.mjs';

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_OUTPUT_BYTES = 65_536;
const MAX_OUTPUT_BYTES = 262_144;

const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsbp_[A-Za-z0-9]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
  /\bCCIPAT_[A-Za-z0-9_-]{16,}\b/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
];

export function scrubTransportOutput(text, extraSecrets = []) {
  let clean = String(text ?? '');
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.length >= 8) {
      clean = clean.split(secret).join('[REDACTED]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    clean = clean.replace(pattern, '[REDACTED]');
  }
  return clean;
}

export function validateWorkspaceRelativePath(rawPath) {
  const path = String(rawPath || '').trim().replace(/\\/g, '/');
  if (!path || path.length > 512) {
    throw new Error('Workspace file path is required and must be <= 512 characters');
  }
  if (path.includes('\0')) {
    throw new Error('Workspace file path must not contain null bytes');
  }
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) {
    throw new Error('Workspace file path must be relative to the repository root');
  }
  const segments = path.split('/');
  if (segments.some((seg) => seg === '..' || seg === '')) {
    throw new Error('Workspace file path must not contain parent traversal (..) or empty segments');
  }
  return path;
}

export function assertSafeBridgeUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid CODESPACES_EXEC_BRIDGE_URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('CODESPACES_EXEC_BRIDGE_URL must use HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new Error('CODESPACES_EXEC_BRIDGE_URL must not embed credentials');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error('CODESPACES_EXEC_BRIDGE_URL must target a public HTTPS host');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function clampTextBytes(text, maxBytes) {
  const str = String(text ?? '');
  if (str.length <= maxBytes) {
    return { text: str, truncated: false };
  }
  return { text: str.slice(0, maxBytes), truncated: true };
}

function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

export function buildSshConnectionSpec({ codespaceName, repository = null, accountAlias = null, command = null, cwd = null }) {
  const safeName = validateCodespaceName(codespaceName);
  const baseArgs = ['codespace', 'ssh', '-c', safeName];
  const fullCommand = command
    ? cwd
      ? `cd ${shellQuote(validateWorkspaceRelativePath(cwd))} && ${String(command)}`
      : String(command)
    : null;
  const sshCommand = fullCommand
    ? `gh ${baseArgs.join(' ')} -- ${shellQuote(fullCommand)}`
    : `gh ${baseArgs.join(' ')}`;

  return {
    transport: 'gh_codespace_ssh',
    codespace_name: safeName,
    repository,
    account_alias: accountAlias,
    ssh_command: sshCommand,
    ports_command: `gh codespace ports -c ${safeName} --json sourcePort,label,browseUrl,visibility`,
    copy_upload_command: `gh codespace cp -c ${safeName} <local-path> remote:<repo-path>`,
    copy_download_command: `gh codespace cp -c ${safeName} remote:<repo-path> <local-path>`,
    requires_external_ssh_worker: true,
    note: 'GitHub Codespaces REST API does not expose arbitrary shell execution; run this command from an authorized agent container/worker or configure CODESPACES_EXEC_BRIDGE_URL.',
  };
}

/**
 * Create a secure remote execution bridge for a GitHub Codespace.
 * When `bridgeUrl` (e.g. env.CODESPACES_EXEC_BRIDGE_URL) is configured, operations execute
 * against the HTTPS SSH execution bridge with bounded timeouts, size limits, and secret scrubbing.
 * When unconfigured, returns a structured `ssh_cli_spec` handoff for external workers using `gh codespace ssh`.
 */
export function createCodespaceExecutionBridge({
  bridgeUrl = null,
  bridgeToken = null,
  githubToken = null,
  accountAlias = null,
  fetcher = fetch,
  extraSecrets = [],
} = {}) {
  const resolvedBridgeUrl = bridgeUrl ? assertSafeBridgeUrl(bridgeUrl) : null;
  const secretsToScrub = [bridgeToken, githubToken, ...extraSecrets].filter(Boolean);

  async function postBridge(endpoint, payload, timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (!resolvedBridgeUrl) {
      return {
        bridge_configured: false,
        transport: 'ssh_cli_spec',
      };
    }
    const clampedTimeout = Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': 'atax-mcp-codespaces-transport',
    };
    if (bridgeToken) {
      headers.authorization = `Bearer ${bridgeToken}`;
      if (githubToken) {
        headers['x-atax-github-token'] = String(githubToken);
      }
    }
    if (accountAlias) {
      headers['x-atax-github-account'] = String(accountAlias);
    }

    const res = await fetcher(`${resolvedBridgeUrl}${endpoint}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(clampedTimeout),
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      const rawText = await res.text().catch(() => '');
      data = { message: scrubTransportOutput(rawText, secretsToScrub) };
    }

    if (!res.ok) {
      const safeErr = scrubTransportOutput(data?.error || data?.message || `HTTP ${res.status}`, secretsToScrub);
      throw new Error(`Codespace execution bridge error (${endpoint}): ${safeErr}`);
    }
    return { bridge_configured: true, transport: 'http_relay', data };
  }

  return {
    mode: resolvedBridgeUrl ? 'http_relay' : 'ssh_cli_spec',

    async execCommand({
      codespaceName,
      command,
      cwd = null,
      env = {},
      timeoutMs = DEFAULT_TIMEOUT_MS,
      maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
      repository = null,
    }) {
      const safeName = validateCodespaceName(codespaceName);
      const safeCmd = String(command || '').trim();
      if (!safeCmd || safeCmd.length > 4000) {
        throw new Error('Command is required and must be <= 4000 characters');
      }
      const safeCwd = cwd ? validateWorkspaceRelativePath(cwd) : null;
      const safeMaxBytes = Math.max(1024, Math.min(MAX_OUTPUT_BYTES, Number(maxOutputBytes) || DEFAULT_MAX_OUTPUT_BYTES));

      const bridgeRes = await postBridge(
        '/v1/codespaces/exec',
        {
          codespace_name: safeName,
          command: safeCmd,
          ...(safeCwd ? { cwd: safeCwd } : {}),
          ...(env && typeof env === 'object' ? { env } : {}),
          timeout_ms: Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_TIMEOUT_MS)),
        },
        timeoutMs,
      );

      if (!bridgeRes.bridge_configured) {
        return {
          ok: false,
          executed: false,
          transport: 'ssh_cli_spec',
          codespace_name: safeName,
          reason: 'codespaces_exec_bridge_not_configured',
          ssh_spec: buildSshConnectionSpec({
            codespaceName: safeName,
            repository,
            accountAlias,
            command: safeCmd,
            cwd: safeCwd,
          }),
        };
      }

      const rawStdout = scrubTransportOutput(bridgeRes.data?.stdout ?? '', secretsToScrub);
      const rawStderr = scrubTransportOutput(bridgeRes.data?.stderr ?? '', secretsToScrub);
      const stdout = clampTextBytes(rawStdout, safeMaxBytes);
      const stderr = clampTextBytes(rawStderr, safeMaxBytes);
      const exitCode = Number.isInteger(bridgeRes.data?.exit_code) ? bridgeRes.data.exit_code : 0;

      return {
        ok: exitCode === 0,
        executed: true,
        transport: 'http_relay',
        codespace_name: safeName,
        exit_code: exitCode,
        stdout: stdout.text,
        stderr: stderr.text,
        truncated: stdout.truncated || stderr.truncated || Boolean(bridgeRes.data?.truncated),
        duration_ms: Number.isFinite(Number(bridgeRes.data?.duration_ms)) ? Number(bridgeRes.data.duration_ms) : null,
      };
    },

    async readFile({ codespaceName, path, maxBytes = DEFAULT_MAX_OUTPUT_BYTES, repository = null }) {
      const safeName = validateCodespaceName(codespaceName);
      const safePath = validateWorkspaceRelativePath(path);
      const safeMaxBytes = Math.max(1024, Math.min(MAX_OUTPUT_BYTES, Number(maxBytes) || DEFAULT_MAX_OUTPUT_BYTES));

      const bridgeRes = await postBridge('/v1/codespaces/files/read', {
        codespace_name: safeName,
        path: safePath,
        max_bytes: safeMaxBytes,
      });

      if (!bridgeRes.bridge_configured) {
        return {
          ok: false,
          executed: false,
          transport: 'ssh_cli_spec',
          codespace_name: safeName,
          path: safePath,
          reason: 'codespaces_exec_bridge_not_configured',
          ssh_spec: buildSshConnectionSpec({
            codespaceName: safeName,
            repository,
            accountAlias,
            command: `cat ${shellQuote(safePath)}`,
          }),
        };
      }

      const scrubbed = scrubTransportOutput(bridgeRes.data?.content ?? '', secretsToScrub);
      const clamped = clampTextBytes(scrubbed, safeMaxBytes);
      return {
        ok: true,
        executed: true,
        transport: 'http_relay',
        codespace_name: safeName,
        path: safePath,
        content: clamped.text,
        truncated: clamped.truncated,
      };
    },

    async writeFile({ codespaceName, path, content, repository = null }) {
      const safeName = validateCodespaceName(codespaceName);
      const safePath = validateWorkspaceRelativePath(path);
      const textContent = String(content ?? '');

      const bridgeRes = await postBridge('/v1/codespaces/files/write', {
        codespace_name: safeName,
        path: safePath,
        content: textContent,
      });

      if (!bridgeRes.bridge_configured) {
        return {
          ok: false,
          executed: false,
          transport: 'ssh_cli_spec',
          codespace_name: safeName,
          path: safePath,
          reason: 'codespaces_exec_bridge_not_configured',
          ssh_spec: buildSshConnectionSpec({ codespaceName: safeName, repository, accountAlias }),
        };
      }

      return {
        ok: true,
        executed: true,
        transport: 'http_relay',
        codespace_name: safeName,
        path: safePath,
        bytes_written: Number(bridgeRes.data?.bytes_written ?? textContent.length),
      };
    },

    async manageProcess({ codespaceName, action, name, command = null, cwd = null, port = null, repository = null }) {
      const safeName = validateCodespaceName(codespaceName);
      if (!['start', 'status', 'stop', 'logs'].includes(action)) {
        throw new Error('Process action must be start, status, stop, or logs');
      }
      const procName = String(name || '').trim();
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(procName)) {
        throw new Error('Valid process name is required');
      }
      if (action === 'start' && !String(command || '').trim()) {
        throw new Error('Command is required when starting a Codespace process');
      }
      const safeCwd = cwd ? validateWorkspaceRelativePath(cwd) : null;

      const bridgeRes = await postBridge('/v1/codespaces/process', {
        codespace_name: safeName,
        action,
        name: procName,
        ...(command ? { command: String(command).trim() } : {}),
        ...(safeCwd ? { cwd: safeCwd } : {}),
        ...(Number.isInteger(port) ? { port } : {}),
      });

      if (!bridgeRes.bridge_configured) {
        return {
          ok: false,
          executed: false,
          transport: 'ssh_cli_spec',
          codespace_name: safeName,
          process_name: procName,
          action,
          reason: 'codespaces_exec_bridge_not_configured',
          ssh_spec: buildSshConnectionSpec({
            codespaceName: safeName,
            repository,
            accountAlias,
            command: action === 'start' ? String(command).trim() : null,
            cwd: safeCwd,
          }),
        };
      }

      return {
        ok: true,
        executed: true,
        transport: 'http_relay',
        codespace_name: safeName,
        process_name: procName,
        action,
        status: bridgeRes.data?.status || action,
        pid: bridgeRes.data?.pid ?? null,
        port: bridgeRes.data?.port ?? port ?? null,
        logs: bridgeRes.data?.logs ? scrubTransportOutput(bridgeRes.data.logs, secretsToScrub) : undefined,
      };
    },

    async inspectPorts({ codespaceName, repository = null }) {
      const safeName = validateCodespaceName(codespaceName);
      const bridgeRes = await postBridge('/v1/codespaces/ports', {
        codespace_name: safeName,
      });

      if (!bridgeRes.bridge_configured) {
        return {
          ok: false,
          executed: false,
          transport: 'ssh_cli_spec',
          codespace_name: safeName,
          ports: [],
          reason: 'codespaces_exec_bridge_not_configured',
          ssh_spec: buildSshConnectionSpec({ codespaceName: safeName, repository, accountAlias }),
        };
      }

      const ports = Array.isArray(bridgeRes.data?.ports)
        ? bridgeRes.data.ports.map((p) => ({
            port: Number(p.sourcePort ?? p.port),
            label: p.label || null,
            browse_url: p.browseUrl || p.browse_url || null,
            visibility: p.visibility || 'private',
          }))
        : [];
      return {
        ok: true,
        executed: true,
        transport: 'http_relay',
        codespace_name: safeName,
        ports,
      };
    },
  };
}
