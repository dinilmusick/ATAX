/**
 * tools/atax-mcp/local-worker-routes.mjs
 * Stateless HTTP endpoints for outbound ATAX local machine daemons (/api/local-workers/*).
 * Runs identically on Cloudflare Workers (no Durable Objects required) and Node.js.
 */
import { createLocalWorkerStore } from './local-worker-store.mjs';

const encoder = new TextEncoder();
const MAX_BODY_BYTES = 256 * 1024;

const safeHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: safeHeaders });
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle || (await import('node:crypto')).webcrypto.subtle;
  const digest = new Uint8Array(await subtle.digest('SHA-256', encoder.encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function authorizeLocalWorker(req, env, fetcher, authenticate, jwksCache) {
  const header = req.headers.get('authorization') || '';
  const bearer = /^Bearer [\x21-\x7E]{8,8192}$/.test(header) ? header.slice(7) : '';

  const expectedPlain = String(env?.ATAX_LOCAL_WORKER_TOKEN || '').trim();
  const expectedHash = String(env?.ATAX_LOCAL_WORKER_TOKEN_SHA256 || '').trim().toLowerCase();

  if (expectedPlain && bearer) {
    const [a, b] = await Promise.all([sha256Hex(bearer), sha256Hex(expectedPlain)]);
    if (timingSafeEqualHex(a, b)) return true;
  }
  if (expectedHash && bearer) {
    const digest = await sha256Hex(bearer);
    if (timingSafeEqualHex(digest, expectedHash)) return true;
  }

  if (bearer && typeof authenticate === 'function' && (env?.MCP_SHARED_TOKEN_SHA256 || env?.MCP_AUTH_JWKS_URL)) {
    const principal = await authenticate(req, env, fetcher, jwksCache).catch(() => null);
    if (principal && (!principal.scopes || principal.scopes.has('atax:write') || principal.scopes.has('*'))) {
      return true;
    }
  }

  if (
    String(env?.ATAX_LOCAL_WORKER_ALLOW_OPEN || '').toLowerCase() === 'true' &&
    !expectedPlain &&
    !expectedHash &&
    !env?.MCP_SHARED_TOKEN_SHA256 &&
    !env?.MCP_AUTH_JWKS_URL
  ) {
    return true;
  }

  return false;
}

async function readJson(req) {
  const text = await req.text();
  if (encoder.encode(text).length > MAX_BODY_BYTES) {
    throw Object.assign(new Error('Request body too large'), { status: 413 });
  }
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON object required');
    }
    return parsed;
  } catch {
    throw Object.assign(new Error('Invalid JSON payload'), { status: 400 });
  }
}

export async function handleLocalWorkerRequest(req, env, fetcher, authenticate, jwksCache) {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...safeHeaders, allow: 'POST, GET, OPTIONS' } });
  }

  const authorized = await authorizeLocalWorker(req, env, fetcher, authenticate, jwksCache);
  if (!authorized) {
    return json({ error: 'Unauthorized local worker request' }, 401);
  }

  const url = new URL(req.url);
  const store = createLocalWorkerStore(env, fetcher);

  try {
    if (req.method === 'GET' && url.pathname === '/api/local-workers') {
      const workers = await store.listWorkers();
      return json({ providerId: 'local_daemon', workers });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/register') {
      const body = await readJson(req);
      const worker = await store.registerWorker(body);
      return json({ ok: true, worker });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/heartbeat') {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      const worker = await store.heartbeatWorker(String(body.workerId), {
        status: body.status,
        currentJobId: body.currentJobId,
      });
      return json({ ok: true, worker });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/poll') {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      const result = await store.pollNextJob(String(body.workerId));
      return json({ ok: true, ...result });
    }

    const stepMatch = url.pathname.match(/^\/api\/local-workers\/jobs\/([a-zA-Z0-9_-]+)\/step$/);
    if (req.method === 'POST' && stepMatch) {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      const res = await store.recordJobStep(stepMatch[1], String(body.workerId), body);
      return json(res);
    }

    const logMatch = url.pathname.match(/^\/api\/local-workers\/jobs\/([a-zA-Z0-9_-]+)\/log$/);
    if (req.method === 'POST' && logMatch) {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      const res = await store.appendJobLog(logMatch[1], String(body.workerId), body);
      return json(res);
    }

    const completeMatch = url.pathname.match(/^\/api\/local-workers\/jobs\/([a-zA-Z0-9_-]+)\/complete$/);
    if (req.method === 'POST' && completeMatch) {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      const res = await store.completeJob(completeMatch[1], String(body.workerId), body);
      return json({ ok: true, result: res });
    }

    return json({ error: 'Not found' }, 404);
  } catch (err) {
    const status = Number(err?.status) || 400;
    return json({ error: err instanceof Error ? err.message : 'Local worker request failed' }, status);
  }
}
