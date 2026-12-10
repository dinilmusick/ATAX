/**
 * tools/atax-mcp/local-worker-routes.mjs
 * Stateless HTTP endpoints for ATAX Remote devices (/api/remote/*).
 * Legacy /api/local-workers/* paths remain accepted for installed runners.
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

function encodeSse(event, data) {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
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

async function authorizeLocalWorker(req, env, fetcher, authenticate, jwksCache, store) {
  const header = req.headers.get('authorization') || '';
  const bearer = /^Bearer [\x21-\x7E]{8,8192}$/.test(header) ? header.slice(7) : '';

  const expectedPlain = String(env?.ATAX_LOCAL_WORKER_TOKEN || '').trim();
  const expectedHash = String(env?.ATAX_LOCAL_WORKER_TOKEN_SHA256 || '').trim().toLowerCase();
  const digest = bearer ? await sha256Hex(bearer) : '';

  if (expectedPlain && bearer) {
    const expectedPlainHash = await sha256Hex(expectedPlain);
    if (timingSafeEqualHex(digest, expectedPlainHash)) return true;
  }
  if (expectedHash && digest) {
    if (timingSafeEqualHex(digest, expectedHash)) return true;
  }

  if (digest && store && typeof store.verifyWorkerTokenHash === 'function') {
    const tokenHit = await store.verifyWorkerTokenHash(digest).catch(() => null);
    if (tokenHit) return true;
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

async function authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache) {
  if (typeof env?.__isSettingsSessionAuthenticated === 'function') {
    const cookieOk = await env.__isSettingsSessionAuthenticated(req).catch(() => false);
    if (cookieOk) {
      return { authorized: true, actor: 'dashboard-owner' };
    }
  }

  const header = req.headers.get('authorization') || '';
  const bearer = /^Bearer [\x21-\x7E]{8,8192}$/.test(header) ? header.slice(7) : '';
  const ownerSub = String(env?.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();

  if (bearer && typeof authenticate === 'function') {
    const principal = await authenticate(req, env, fetcher, jwksCache).catch(() => null);
    if (principal) {
      const isSharedOwner = principal.authMethod === 'shared' &&
        (!principal.scopes || principal.scopes.has('atax:write') || principal.scopes.has('*'));
      const isJwtOwner = principal.authMethod === 'jwt' && ownerSub && principal.id === ownerSub;
      if (isSharedOwner || isJwtOwner) {
        return { authorized: true, actor: principal.id };
      }
    }
  }

  if (bearer && ownerSub && typeof env?.__ledgerDb?.getAuthUser === 'function') {
    const user = await env.__ledgerDb.getAuthUser(bearer).catch(() => null);
    if (user && user.id === ownerSub) {
      return { authorized: true, actor: user.email || user.id };
    }
  }

  if (
    String(env?.ATAX_LOCAL_WORKER_ALLOW_OPEN || '').toLowerCase() === 'true' &&
    !env?.MCP_SHARED_TOKEN_SHA256 &&
    !env?.MCP_AUTH_JWKS_URL &&
    !ownerSub
  ) {
    return { authorized: true, actor: 'local-open-owner' };
  }

  return { authorized: false, actor: null };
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

  const url = new URL(req.url);
  // Canonical ATAX Remote route namespace; preserve /api/local-workers/* for installed legacy runners.
  if (url.pathname === '/api/remote' || url.pathname.startsWith('/api/remote/')) {
    url.pathname = url.pathname.replace(/^\/api\/remote(?=\/|$)/, '/api/local-workers');
  }
  const store = createLocalWorkerStore(env, fetcher);
  const selfOrigin = url.origin.startsWith('https://') ? url.origin.replace(/\/+$/, '') : '';

  try {
    // Public initiation of ATAX Remote pairing (returns no owner credentials; only pairSecret to caller)
    if (req.method === 'POST' && url.pathname === '/api/local-workers/enroll/start') {
      const body = await readJson(req);
      const created = await store.createEnrollment(body);
      const discovered = await store.listFleetUrls().catch(() => []);
      const fleetUrls = Array.from(new Set([...(selfOrigin ? [selfOrigin] : []), ...discovered]));
      const verificationOrigin = selfOrigin || fleetUrls[0] || url.origin;
      const verificationUrl = `${verificationOrigin}/worker/pair?code=${encodeURIComponent(created.userCode)}`;
      return json({
        ok: true,
        ...created,
        verificationUrl,
        fleetUrls,
      });
    }

    // Public non-secret summary lookup for /worker/pair browser confirmation UI
    if (req.method === 'GET' && url.pathname === '/api/local-workers/enroll/info') {
      const code = String(url.searchParams.get('code') || '').trim();
      if (!code) return json({ error: 'code query parameter is required' }, 400);
      const enrollment = await store.getEnrollmentByCode(code);
      if (!enrollment) return json({ error: 'Pairing code not found' }, 404);
      return json({
        ok: true,
        enrollment,
        ownerAuthConfigured: Boolean(env?.MCP_ATAX_OWNER_JWT_SUBJECT),
      });
    }

    // Zero-polling Supabase Realtime SSE stream authenticated by the device's pairSecret
    if (req.method === 'GET' && url.pathname === '/api/local-workers/enroll/events') {
      const sessionId = String(url.searchParams.get('sessionId') || '').trim();
      const pairSecret = String(
        req.headers.get('x-atax-pair-secret') || url.searchParams.get('pairSecret') || ''
      ).trim();
      if (!sessionId || !pairSecret) {
        return json({ error: 'sessionId and x-atax-pair-secret are required' }, 400);
      }
      const checked = await store.getEnrollmentWithSecretCheck(sessionId, pairSecret);
      if (!checked) {
        return json({ error: 'Unauthorized or unknown enrollment session' }, 401);
      }

      const discovered = await store.listFleetUrls().catch(() => []);
      const fleetUrls = Array.from(new Set([...(selfOrigin ? [selfOrigin] : []), ...discovered]));
      const useRealtime = typeof env?.__ledgerDb?.openRealtimeChannel === 'function' && !env?.__localWorkerMemoryStore;

      let closed = false;
      let keepaliveId = null;
      let expiryId = null;
      let realtimeSub = null;
      let memoryUnsub = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (keepaliveId !== null) {
          clearInterval(keepaliveId);
          keepaliveId = null;
        }
        if (expiryId !== null) {
          clearTimeout(expiryId);
          expiryId = null;
        }
        if (realtimeSub) {
          try { realtimeSub.close(); } catch {}
          realtimeSub = null;
        }
        if (memoryUnsub) {
          try { memoryUnsub(); } catch {}
          memoryUnsub = null;
        }
      };

      const stream = new ReadableStream({
        async start(controller) {
          const safeSend = (chunk) => {
            if (closed) return;
            try {
              controller.enqueue(chunk);
            } catch {
              cleanup();
            }
          };

          const finishWithEvent = (event, payload) => {
            safeSend(encodeSse(event, payload));
            cleanup();
            try { controller.close(); } catch {}
          };

          // Fast path if approved before SSE opened
          const preClaimed = await store.claimEnrollmentToken(sessionId, pairSecret).catch(() => null);
          if (preClaimed?.token) {
            finishWithEvent('approved', {
              ok: true,
              ...preClaimed,
              fleetUrls,
            });
            return;
          }
          if (checked.publicInfo.status === 'denied' || checked.publicInfo.status === 'expired' || checked.publicInfo.status === 'claimed') {
            finishWithEvent(checked.publicInfo.status, checked.publicInfo);
            return;
          }

          req.signal?.addEventListener('abort', () => {
            cleanup();
            try { controller.close(); } catch {}
          }, { once: true });

          keepaliveId = setInterval(() => {
            safeSend(encoder.encode(': keepalive\n\n'));
          }, 25_000);
          keepaliveId.unref?.();

          const expiresMs = checked.publicInfo.expiresAt ? Math.max(1000, Date.parse(checked.publicInfo.expiresAt) - Date.now()) : 600_000;
          expiryId = setTimeout(() => {
            finishWithEvent('expired', { sessionId, status: 'expired' });
          }, Math.min(expiresMs, 600_000));
          expiryId.unref?.();

          const handleEnrollmentChange = async (change) => {
            if (closed || change?.table !== 'atax_worker_enrollments') return;
            const rec = change?.record;
            if (!rec || rec.session_id !== sessionId) return;
            if (rec.status === 'approved') {
              const claimed = await store.claimEnrollmentToken(sessionId, pairSecret).catch(() => null);
              if (claimed?.token) {
                finishWithEvent('approved', {
                  ok: true,
                  ...claimed,
                  fleetUrls,
                });
              }
            } else if (rec.status === 'denied') {
              finishWithEvent('denied', { sessionId, status: 'denied', workerId: rec.worker_id });
            }
          };

          if (useRealtime) {
            try {
              realtimeSub = await env.__ledgerDb.openRealtimeChannel({
                tables: ['atax_worker_enrollments'],
                onOpen: () => {
                  safeSend(encodeSse('pending', {
                    mode: 'supabase_realtime',
                    ...checked.publicInfo,
                    fleetUrls,
                  }));
                },
                onChange: (change) => {
                  handleEnrollmentChange(change).catch(() => {});
                },
                onClose: () => {
                  cleanup();
                  try { controller.close(); } catch {}
                },
                onError: () => {
                  safeSend(encodeSse('stream_error', { message: 'Supabase Realtime disconnected' }));
                  cleanup();
                  try { controller.close(); } catch {}
                },
              });
            } catch (err) {
              safeSend(encodeSse('stream_error', {
                message: err instanceof Error ? err.message : 'Unable to connect to Supabase Realtime',
              }));
              cleanup();
              try { controller.close(); } catch {}
            }
          } else {
            memoryUnsub = store.subscribe((change) => {
              handleEnrollmentChange(change).catch(() => {});
            });
            safeSend(encodeSse('pending', {
              mode: 'memory_events',
              ...checked.publicInfo,
              fleetUrls,
            }));
          }
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    // Owner-only device pairing approval / denial & per-device token management
    if (req.method === 'POST' && url.pathname === '/api/local-workers/enroll/approve') {
      const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
      if (!owner.authorized) {
        return json({ error: 'Owner Google sign-in or Dashboard passkey required' }, 401);
      }
      const body = await readJson(req);
      const res = await store.approveEnrollment({
        sessionId: body.sessionId,
        userCode: body.userCode,
        approvedBy: owner.actor,
      });
      return json(res);
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/enroll/deny') {
      const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
      if (!owner.authorized) {
        return json({ error: 'Owner Google sign-in or Dashboard passkey required' }, 401);
      }
      const body = await readJson(req);
      const res = await store.denyEnrollment({
        sessionId: body.sessionId,
        userCode: body.userCode,
        deniedBy: owner.actor,
      });
      return json(res);
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/tokens') {
      const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
      if (!owner.authorized) return json({ error: 'Owner authorization required' }, 401);
      const tokens = await store.listWorkerTokens();
      return json({ ok: true, tokens });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/tokens/revoke') {
      const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
      if (!owner.authorized) return json({ error: 'Owner authorization required' }, 401);
      const body = await readJson(req);
      const res = await store.revokeWorkerToken(body.tokenId);
      return json(res);
    }

    const authorized = await authorizeLocalWorker(req, env, fetcher, authenticate, jwksCache, store);
    if (!authorized) {
      return json({ error: 'Unauthorized local worker request' }, 401);
    }
    if (req.method === 'GET' && url.pathname === '/api/local-workers') {
      const workers = await store.listWorkers();
      return json({ providerId: 'local_daemon', workers });
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/fleet') {
      const discovered = await store.listFleetUrls();
      const selfOrigin = url.origin.startsWith('https://') ? url.origin.replace(/\/+$/, '') : '';
      const fleetUrls = Array.from(new Set([...(selfOrigin ? [selfOrigin] : []), ...discovered]));
      return json({ ok: true, fleetUrls });
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/events') {
      const workerId = String(url.searchParams.get('workerId') || '').trim().slice(0, 80);
      const discovered = await store.listFleetUrls();
      const selfOrigin = url.origin.startsWith('https://') ? url.origin.replace(/\/+$/, '') : '';
      const initialFleetUrls = Array.from(new Set([...(selfOrigin ? [selfOrigin] : []), ...discovered]));
      const hasQueuedJob = await store.hasQueuedJob(workerId).catch(() => false);
      const useRealtime = typeof env?.__ledgerDb?.openRealtimeChannel === 'function' && !env?.__localWorkerMemoryStore;

      let closed = false;
      let keepaliveId = null;
      let realtimeSub = null;
      let memoryUnsub = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (keepaliveId !== null) {
          clearInterval(keepaliveId);
          keepaliveId = null;
        }
        if (realtimeSub) {
          try { realtimeSub.close(); } catch {}
          realtimeSub = null;
        }
        if (memoryUnsub) {
          try { memoryUnsub(); } catch {}
          memoryUnsub = null;
        }
      };

      const stream = new ReadableStream({
        async start(controller) {
          const safeSend = (chunk) => {
            if (closed) return;
            try {
              controller.enqueue(chunk);
            } catch {
              cleanup();
            }
          };

          const handleChange = (change) => {
            const table = change?.table || '';
            const rec = change?.record || null;
            if (table === 'atax_workers') {
              const appUrl = typeof rec?.app_url === 'string' ? rec.app_url.trim().replace(/\/+$/, '') : '';
              if (!appUrl && !rec) return;
              safeSend(encodeSse('fleet_event', {
                table,
                eventType: change.eventType || 'UPDATE',
                appUrl,
                status: rec?.status || null,
                ts: change.commitTimestamp || new Date().toISOString(),
              }));
              return;
            }
            if (table === 'atax_local_worker_jobs') {
              const pref = rec?.preferred_worker_id || null;
              const owner = rec?.worker_id || null;
              if (workerId && pref && pref !== workerId && owner !== workerId) return;
              safeSend(encodeSse('job_event', {
                table,
                eventType: change.eventType || 'UPDATE',
                jobId: rec?.job_id || null,
                status: rec?.status || null,
                cancelRequested: Boolean(rec?.cancel_requested),
                preferredWorkerId: pref,
                workerId: owner,
                ts: change.commitTimestamp || new Date().toISOString(),
              }));
              return;
            }
            if (table === 'atax_local_workers') {
              safeSend(encodeSse('worker_event', {
                table,
                eventType: change.eventType || 'UPDATE',
                workerId: rec?.worker_id || null,
                status: rec?.status || null,
                ts: change.commitTimestamp || new Date().toISOString(),
              }));
            }
          };

          req.signal?.addEventListener('abort', () => {
            cleanup();
            try { controller.close(); } catch {}
          }, { once: true });

          keepaliveId = setInterval(() => {
            safeSend(encoder.encode(': keepalive\n\n'));
          }, 25_000);
          keepaliveId.unref?.();

          if (useRealtime) {
            try {
              realtimeSub = await env.__ledgerDb.openRealtimeChannel({
                tables: ['atax_workers', 'atax_local_workers', 'atax_local_worker_jobs'],
                onOpen: () => {
                  safeSend(encodeSse('connected', {
                    mode: 'supabase_realtime',
                    workerId: workerId || null,
                    fleetUrls: initialFleetUrls,
                    hasQueuedJob,
                    ts: new Date().toISOString(),
                  }));
                },
                onChange: handleChange,
                onClose: () => {
                  cleanup();
                  try { controller.close(); } catch {}
                },
                onError: () => {
                  safeSend(encodeSse('stream_error', {
                    message: 'Supabase Realtime WebSocket disconnected',
                    ts: new Date().toISOString(),
                  }));
                  cleanup();
                  try { controller.close(); } catch {}
                },
              });
            } catch (err) {
              safeSend(encodeSse('stream_error', {
                message: err instanceof Error ? err.message : 'Unable to connect to Supabase Realtime',
                ts: new Date().toISOString(),
              }));
              cleanup();
              try { controller.close(); } catch {}
            }
          } else {
            memoryUnsub = store.subscribe(handleChange);
            safeSend(encodeSse('connected', {
              mode: 'memory_events',
              workerId: workerId || null,
              fleetUrls: initialFleetUrls,
              hasQueuedJob,
              ts: new Date().toISOString(),
            }));
          }
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/register') {
      const body = await readJson(req);
      const worker = await store.registerWorker(body);
      const discovered = await store.listFleetUrls();
      const selfOrigin = url.origin.startsWith('https://') ? url.origin.replace(/\/+$/, '') : '';
      const fleetUrls = Array.from(new Set([...(selfOrigin ? [selfOrigin] : []), ...discovered]));
      return json({ ok: true, worker, fleetUrls });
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
