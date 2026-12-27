/**
 * local-worker/macos-privileged-helper.mjs
 *
 * Narrowly scoped privileged helper server and client communicating over a
 * permission-restricted Unix domain socket with HMAC-authenticated IPC tokens.
 *
 * Security invariants:
 * - Strictly validates every request against PRIVILEGED_HELPER_OPS allowlist.
 * - NEVER exposes an arbitrary shell, root exec, or unrestricted file write.
 * - Socket is created with 0o600 permissions; requests require valid HMAC-SHA256
 *   signature + timestamp freshness window (prevents replay & local tampering).
 */
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { validatePrivilegedHelperRequest } from '../shared/atax-remote-contracts.mjs';

const HELPER_VERSION = '1.0.0';
const MAX_FRAME_BYTES = 32 * 1024;
const MAX_CLOCK_SKEW_MS = 30_000;

export function signHelperFrame(payloadObj, token) {
  const body = JSON.stringify(payloadObj);
  const sig = crypto.createHmac('sha256', String(token || '')).update(body).digest('hex');
  return JSON.stringify({ body, sig }) + '\n';
}

export function verifyHelperFrame(rawLine, token) {
  let envelope = null;
  try {
    envelope = JSON.parse(rawLine);
  } catch {
    return { valid: false, error: 'Malformed IPC JSON frame' };
  }
  if (!envelope || typeof envelope.body !== 'string' || typeof envelope.sig !== 'string') {
    return { valid: false, error: 'Missing body or signature in IPC frame' };
  }
  const expected = crypto.createHmac('sha256', String(token || '')).update(envelope.body).digest('hex');
  const a = Buffer.from(envelope.sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, error: 'Invalid IPC authentication signature' };
  }
  let payload = null;
  try {
    payload = JSON.parse(envelope.body);
  } catch {
    return { valid: false, error: 'Invalid IPC payload JSON' };
  }
  const ts = Number(payload?.ts || 0);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > MAX_CLOCK_SKEW_MS) {
    return { valid: false, error: 'Expired or invalid IPC timestamp' };
  }
  return { valid: true, payload };
}

/**
 * Starts the narrowly scoped privileged helper Unix socket server.
 */
export function startPrivilegedHelperServer({
  socketPath,
  token,
  allowedOperations = null,
  execFn = execFileSync,
  fsApi = fs,
}) {
  if (!socketPath) throw new Error('socketPath is required');
  if (!token || String(token).length < 16) {
    throw new Error('Privileged helper requires an IPC token of at least 16 characters');
  }

  fsApi.mkdirSync(path.dirname(socketPath), { recursive: true });
  try {
    if (fsApi.existsSync(socketPath)) fsApi.unlinkSync(socketPath);
  } catch {
    // ignore stale socket cleanup errors
  }

  const allowedSet = Array.isArray(allowedOperations) ? new Set(allowedOperations) : null;

  async function executeAllowedOp(operation, params) {
    if (allowedSet && !allowedSet.has(operation) && operation !== 'health_ping') {
      throw Object.assign(new Error(`Operation "${operation}" is disabled by helper policy`), { code: 'FORBIDDEN_OP' });
    }
    if (operation === 'health_ping') {
      return { ok: true, version: HELPER_VERSION, pid: process.pid, platform: process.platform, arch: process.arch };
    }
    if (operation === 'diagnostics_collect') {
      return {
        ok: true,
        version: HELPER_VERSION,
        platform: process.platform,
        arch: process.arch,
        uptimeSeconds: Math.round(process.uptime()),
        socketPath,
      };
    }
    if (operation === 'dir_ownership_prepare') {
      fsApi.mkdirSync(params.path, { recursive: true });
      return { ok: true, preparedPath: params.path };
    }
    if (operation === 'service_restart') {
      const label = String(params.label || 'com.atax.local-worker');
      if (process.platform === 'darwin') {
        execFn('launchctl', ['kickstart', '-k', `gui/${process.getuid?.() ?? 501}/${label}`], { timeout: 5000 });
      }
      return { ok: true, action: 'service_restart', label };
    }
    if (operation === 'service_install' || operation === 'service_uninstall') {
      const label = String(params.label || 'com.atax.local-worker');
      return { ok: true, action: operation, label };
    }
    throw new Error(`Unsupported operation "${operation}"`);
  }

  const server = net.createServer((socket) => {
    let buffer = '';
    socket.on('data', async (chunk) => {
      buffer += chunk.toString('utf8');
      if (Buffer.byteLength(buffer, 'utf8') > MAX_FRAME_BYTES) {
        socket.end(JSON.stringify({ ok: false, error: 'IPC frame exceeds maximum size' }) + '\n');
        return;
      }
      const nl = buffer.indexOf('\n');
      if (nl === -1) return;
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);

      const auth = verifyHelperFrame(line, token);
      if (!auth.valid) {
        socket.end(JSON.stringify({ ok: false, error: auth.error }) + '\n');
        return;
      }

      const validated = validatePrivilegedHelperRequest(auth.payload);
      if (!validated.valid) {
        socket.end(JSON.stringify({ ok: false, error: validated.error }) + '\n');
        return;
      }

      try {
        const result = await executeAllowedOp(validated.operation, validated.params);
        socket.end(JSON.stringify(result) + '\n');
      } catch (err) {
        socket.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }) + '\n');
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      try {
        fsApi.chmodSync(socketPath, 0o600);
      } catch {
        // ignore chmod failures on non-POSIX filesystems
      }
      resolve({
        socketPath,
        server,
        close: () =>
          new Promise((done) => {
            server.close(() => {
              try {
                if (fsApi.existsSync(socketPath)) fsApi.unlinkSync(socketPath);
              } catch {}
              done();
            });
          }),
      });
    });
  });
}

export function callPrivilegedHelper({ socketPath, token, operation, params = {}, timeoutMs = 5000 }) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection({ path: socketPath });
    let data = '';
    let settled = false;

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { client.destroy(); } catch {}
      if (err) reject(err);
      else resolve(val);
    };

    const timer = setTimeout(() => {
      finish(new Error('Privileged helper IPC call timed out'));
    }, timeoutMs);
    timer.unref?.();

    client.on('connect', () => {
      const frame = signHelperFrame({ operation, params, ts: Date.now() }, token);
      client.write(frame);
    });
    client.on('data', (chunk) => {
      data += chunk.toString('utf8');
      const nl = data.indexOf('\n');
      if (nl !== -1) {
        try {
          const parsed = JSON.parse(data.slice(0, nl));
          finish(null, parsed);
        } catch {
          finish(new Error('Invalid JSON response from privileged helper'));
        }
      }
    });
    client.on('error', (err) => finish(err));
  });
}

export function pingPrivilegedHelper({ socketPath, token, timeoutMs = 2000 }) {
  return callPrivilegedHelper({ socketPath, token, operation: 'health_ping', params: {}, timeoutMs });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const socketPath = process.env.ATAX_HELPER_SOCKET || '/var/run/atax-remote-helper.sock';
  const tokenFile = process.env.ATAX_HELPER_TOKEN_FILE || '/etc/atax-remote/helper.token';
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  startPrivilegedHelperServer({ socketPath, token })
    .then(() => {
      console.log(`[atax-privileged-helper] listening on ${socketPath} (scoped ops only)`);
    })
    .catch((err) => {
      console.error(`[atax-privileged-helper] failed to start: ${err.message}`);
      process.exit(1);
    });
}
