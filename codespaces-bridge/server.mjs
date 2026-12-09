/**
 * ATAX Codespaces Execution Bridge
 * Stateless HTTPS relay that executes bounded commands, file I/O, process lifecycle,
 * and port inspection against GitHub Codespaces via `gh codespace ssh` / `gh codespace ports`.
 *
 * Security model:
 * - Fail-closed Bearer authentication using CODESPACES_EXEC_BRIDGE_TOKEN (timing-safe).
 * - Per-request GitHub token passed via X-Atax-GitHub-Token over HTTPS, injected ONLY into
 *   child process GH_TOKEN env (never argv, never persisted, always scrubbed from outputs).
 * - Zero npm dependencies (pure Node.js 20+ ESM).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_OUTPUT_BYTES = 65_536;
const MAX_OUTPUT_BYTES = 262_144;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsbp_[A-Za-z0-9]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
  /\bCCIPAT_[A-Za-z0-9_-]{16,}\b/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
];

export function scrubSecrets(text, extraSecrets = []) {
  let clean = String(text ?? '');
  for (const s of extraSecrets) {
    if (typeof s === 'string' && s.length >= 8) {
      clean = clean.split(s).join('[REDACTED]');
    }
  }
  for (const p of SECRET_PATTERNS) {
    clean = clean.replace(p, '[REDACTED]');
  }
  return clean;
}

export function validateCodespaceName(raw) {
  const name = String(raw || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$/.test(name)) {
    throw new Error('Invalid codespace_name');
  }
  return name;
}

export function validateRelativePath(raw) {
  const p = String(raw || '').trim().replace(/\\/g, '/');
  if (!p || p.length > 512 || p.includes('\0') || p.startsWith('/') || /^[A-Za-z]:/.test(p)) {
    throw new Error('Path must be a valid repository-relative path');
  }
  if (p.split('/').some((seg) => seg === '..' || seg === '')) {
    throw new Error('Path must not contain parent traversal (..) or empty segments');
  }
  return p;
}

export function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(Object.assign(new Error('JSON object body required'), { statusCode: 400 }));
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function defaultRunGh({ args, ghToken, stdinText = null, timeoutMs = DEFAULT_TIMEOUT_MS, maxOutputBytes = MAX_OUTPUT_BYTES }) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const clampedTimeout = Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    const childEnv = {
      PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      HOME: process.env.HOME || '/tmp',
      LANG: 'C.UTF-8',
      GH_PROMPT_DISABLED: '1',
      NO_COLOR: '1',
      ...(ghToken ? { GH_TOKEN: ghToken } : {}),
    };

    const child = spawn('gh', args, {
      env: childEnv,
      stdio: [stdinText !== null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;

    const append = (current, chunk) => {
      const next = current + chunk.toString('utf8');
      if (next.length > maxOutputBytes) {
        truncated = true;
        return next.slice(0, maxOutputBytes);
      }
      return next;
    };

    child.stdout.on('data', (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = append(stderr, chunk);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
    }, clampedTimeout);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        exit_code: timedOut ? 124 : (Number.isInteger(code) ? code : 1),
        stdout,
        stderr: timedOut ? `${stderr}\nCommand timed out after ${clampedTimeout}ms`.trim() : stderr,
        truncated,
        duration_ms: Date.now() - started,
      });
    });

    if (stdinText !== null) {
      child.stdin.end(stdinText, 'utf8');
    }
  });
}

export function createBridgeServer({
  bridgeToken = process.env.CODESPACES_EXEC_BRIDGE_TOKEN || '',
  runGh = defaultRunGh,
} = {}) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      try {
        const ver = await runGh({ args: ['--version'], ghToken: null, timeoutMs: 5000 });
        return sendJson(res, 200, {
          ok: true,
          service: 'atax-codespaces-bridge',
          gh_cli: ver.exit_code === 0 ? ver.stdout.split('\n')[0].trim() : false,
          auth_configured: Boolean(bridgeToken && bridgeToken.length >= 16),
        });
      } catch (err) {
        return sendJson(res, 200, {
          ok: true,
          service: 'atax-codespaces-bridge',
          gh_cli: false,
          error: String(err?.message || err),
        });
      }
    }

    if (req.method !== 'POST' || !url.pathname.startsWith('/v1/codespaces/')) {
      return sendJson(res, 404, { error: 'Not found' });
    }

    if (!bridgeToken || bridgeToken.length < 16) {
      return sendJson(res, 503, { error: 'Bridge authentication token not configured' });
    }

    const authHeader = String(req.headers.authorization || '');
    const presented = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!timingSafeEqualStr(presented, bridgeToken)) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    const ghToken = String(req.headers['x-atax-github-token'] || '').trim();
    if (!ghToken || ghToken.length < 16) {
      return sendJson(res, 400, { error: 'Missing X-Atax-GitHub-Token header' });
    }

    const secrets = [bridgeToken, ghToken];

    try {
      const body = await readJsonBody(req);
      const codespaceName = validateCodespaceName(body.codespace_name);

      if (url.pathname === '/v1/codespaces/exec') {
        const cmd = String(body.command || '').trim();
        if (!cmd || cmd.length > 4000) {
          return sendJson(res, 400, { error: 'Command is required and must be <= 4000 chars' });
        }
        const safeCwd = body.cwd ? validateRelativePath(body.cwd) : null;
        const fullCmd = safeCwd ? `cd ${shellQuote(safeCwd)} && ${cmd}` : cmd;
        const result = await runGh({
          args: ['codespace', 'ssh', '-c', codespaceName, '--', `bash -lc ${shellQuote(fullCmd)}`],
          ghToken,
          timeoutMs: body.timeout_ms,
        });
        return sendJson(res, 200, {
          exit_code: result.exit_code,
          stdout: scrubSecrets(result.stdout, secrets),
          stderr: scrubSecrets(result.stderr, secrets),
          truncated: result.truncated,
          duration_ms: result.duration_ms,
        });
      }

      if (url.pathname === '/v1/codespaces/files/read') {
        const safePath = validateRelativePath(body.path);
        const maxBytes = Math.max(1024, Math.min(MAX_OUTPUT_BYTES, Number(body.max_bytes) || DEFAULT_MAX_OUTPUT_BYTES));
        const result = await runGh({
          args: ['codespace', 'ssh', '-c', codespaceName, '--', `cat ${shellQuote(safePath)}`],
          ghToken,
          timeoutMs: 30_000,
          maxOutputBytes: maxBytes,
        });
        if (result.exit_code !== 0) {
          return sendJson(res, 404, { error: scrubSecrets(result.stderr || 'Failed to read file', secrets) });
        }
        return sendJson(res, 200, {
          content: scrubSecrets(result.stdout, secrets),
          truncated: result.truncated,
        });
      }

      if (url.pathname === '/v1/codespaces/files/write') {
        const safePath = validateRelativePath(body.path);
        const content = String(body.content ?? '');
        const writeCmd = `mkdir -p "$(dirname ${shellQuote(safePath)})" && cat > ${shellQuote(safePath)}`;
        const result = await runGh({
          args: ['codespace', 'ssh', '-c', codespaceName, '--', `sh -c ${shellQuote(writeCmd)}`],
          ghToken,
          stdinText: content,
          timeoutMs: 30_000,
        });
        if (result.exit_code !== 0) {
          return sendJson(res, 500, { error: scrubSecrets(result.stderr || 'Failed to write file', secrets) });
        }
        return sendJson(res, 200, {
          bytes_written: Buffer.byteLength(content, 'utf8'),
        });
      }

      if (url.pathname === '/v1/codespaces/process') {
        const action = String(body.action || '').trim();
        const procName = String(body.name || '').trim();
        if (!['start', 'status', 'stop', 'logs'].includes(action)) {
          return sendJson(res, 400, { error: 'Invalid process action' });
        }
        if (!/^[A-Za-z0-9._-]{1,64}$/.test(procName)) {
          return sendJson(res, 400, { error: 'Invalid process name' });
        }
        const pidFile = `/tmp/atax-procs/${procName}.pid`;
        const logFile = `/tmp/atax-procs/${procName}.log`;
        let remoteCmd;
        if (action === 'start') {
          const cmd = String(body.command || '').trim();
          if (!cmd || cmd.length > 4000) return sendJson(res, 400, { error: 'Command required for start' });
          const safeCwd = body.cwd ? validateRelativePath(body.cwd) : null;
          const workCmd = safeCwd ? `cd ${shellQuote(safeCwd)} && ${cmd}` : cmd;
          remoteCmd = `mkdir -p /tmp/atax-procs && nohup bash -lc ${shellQuote(workCmd)} > ${shellQuote(logFile)} 2>&1 < /dev/null & echo $! > ${shellQuote(pidFile)} && cat ${shellQuote(pidFile)}`;
        } else if (action === 'status') {
          remoteCmd = `if [ -f ${shellQuote(pidFile)} ] && kill -0 "$(cat ${shellQuote(pidFile)})" 2>/dev/null; then echo "running $(cat ${shellQuote(pidFile)})"; else echo "stopped"; fi`;
        } else if (action === 'stop') {
          remoteCmd = `if [ -f ${shellQuote(pidFile)} ]; then kill "$(cat ${shellQuote(pidFile)})" 2>/dev/null || true; rm -f ${shellQuote(pidFile)}; fi; echo "stopped"`;
        } else {
          remoteCmd = `tail -n 200 ${shellQuote(logFile)} 2>/dev/null || true`;
        }
        const result = await runGh({
          args: ['codespace', 'ssh', '-c', codespaceName, '--', `bash -lc ${shellQuote(remoteCmd)}`],
          ghToken,
          timeoutMs: 30_000,
        });
        if (action === 'logs') {
          return sendJson(res, 200, { status: 'logs', logs: scrubSecrets(result.stdout, secrets) });
        }
        const out = result.stdout.trim();
        const pidMatch = out.match(/(\d+)/);
        return sendJson(res, 200, {
          status: action === 'start' ? 'running' : out.startsWith('running') ? 'running' : 'stopped',
          pid: pidMatch ? Number(pidMatch[1]) : null,
          port: Number.isInteger(body.port) ? body.port : null,
        });
      }

      if (url.pathname === '/v1/codespaces/ports') {
        const result = await runGh({
          args: ['codespace', 'ports', '-c', codespaceName, '--json', 'sourcePort,label,browseUrl,visibility'],
          ghToken,
          timeoutMs: 30_000,
        });
        if (result.exit_code !== 0) {
          return sendJson(res, 502, { error: scrubSecrets(result.stderr || 'Failed to inspect ports', secrets) });
        }
        let ports = [];
        try {
          ports = JSON.parse(result.stdout || '[]');
        } catch {
          ports = [];
        }
        return sendJson(res, 200, { ports });
      }

      return sendJson(res, 404, { error: 'Unknown codespaces endpoint' });
    } catch (err) {
      const code = Number(err?.statusCode) || 400;
      return sendJson(res, code, { error: scrubSecrets(err?.message || 'Bridge error', secrets) });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createBridgeServer();
  server.listen(PORT, HOST, () => {
    console.log(`[atax-codespaces-bridge] listening on http://${HOST}:${PORT}`);
  });
}
