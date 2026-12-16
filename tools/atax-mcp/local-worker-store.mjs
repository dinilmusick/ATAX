/**
 * tools/atax-mcp/local-worker-store.mjs
 * Storage adapter for ATAX local compute daemons and their job queue.
 * Uses Supabase PostgREST (/rest/v1/atax_local_workers & atax_local_worker_jobs)
 * when ATAX_SUPABASE_URL + ATAX_SUPABASE_SECRET_KEY are configured, and falls back
 * cleanly to a shared in-memory store for local dev and unit tests.
 * Zero external npm dependencies.
 */

const MAX_LOG_ENTRIES = 400;
const MAX_LOG_TEXT_CHARS = 8192;
export const ACTIVE_JOB_STATUSES = Object.freeze(['leased', 'starting', 'running', 'cancelling']);
export const TERMINAL_JOB_STATUSES = Object.freeze(['succeeded', 'failed', 'cancelled', 'orphaned']);
export const CONNECTION_STATES = Object.freeze(['connected', 'stale', 'offline']);
export const EXECUTION_STATES = Object.freeze(['available', 'busy', 'suspended', 'draining', 'disabled']);
const DEFAULT_LEASE_SECONDS = 90;
const DEFAULT_CANCEL_GRACE_MS = 15_000;
const DEFAULT_STALE_HEARTBEAT_SECONDS = 120;

const fallbackMemoryStore = {
  workers: new Map(),
  jobs: new Map(),
  tokens: new Map(),
  enrollments: new Map(),
  listeners: new Set(),
};

function getMemoryStore(env) {
  if (env && typeof env === 'object' && env.__localWorkerMemoryStore) {
    if (!env.__localWorkerMemoryStore.listeners) {
      env.__localWorkerMemoryStore.listeners = new Set();
    }
    if (!env.__localWorkerMemoryStore.tokens) {
      env.__localWorkerMemoryStore.tokens = new Map();
    }
    if (!env.__localWorkerMemoryStore.enrollments) {
      env.__localWorkerMemoryStore.enrollments = new Map();
    }
    return env.__localWorkerMemoryStore;
  }
  return fallbackMemoryStore;
}

function emitMemoryEvent(mem, evt) {
  if (!mem?.listeners) return;
  for (const listener of Array.from(mem.listeners)) {
    try {
      listener(evt);
    } catch {
      // ignore listener errors
    }
  }
}

function getSupabaseConfig(env) {
  if (env?.__localWorkerMemoryStore) return null;
  if (env?.__ledgerDb && typeof env.__ledgerDb.request === 'function') {
    return { db: env.__ledgerDb };
  }
  const url = String(env?.ATAX_SUPABASE_URL || env?.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env?.ATAX_SUPABASE_SECRET_KEY || env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url.startsWith('https://') || key.length < 20) return null;
  return { url, key };
}

async function sbRequest(cfg, fetcher, path, options = {}) {
  if (cfg.db) {
    return cfg.db.request(path, {
      method: options.method || 'GET',
      ...(options.prefer ? { headers: { prefer: options.prefer } } : {}),
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  }
  const res = await fetcher(`${cfg.url}/rest/v1/${path}`, {
    method: options.method || 'GET',
    headers: {
      apikey: cfg.key,
      authorization: `Bearer ${cfg.key}`,
      'content-type': 'application/json',
      accept: 'application/json',
      ...(options.prefer ? { prefer: options.prefer } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Local worker store request failed (HTTP ${res.status})`), {
      status: res.status,
      detail: typeof data === 'object' ? data?.message : String(data || '').slice(0, 200),
    });
  }
  return data;
}

function nowIso() {
  return new Date().toISOString();
}

function randomId(prefix) {
  const bytes = new Uint8Array(6);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

function randomSecretHex(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function generateUserCode() {
  const bytes = new Uint8Array(8);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    if (i === 4) out += '-';
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle || (await import('node:crypto')).webcrypto.subtle;
  const digest = new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

function sanitizePublicEnrollment(row) {
  if (!row) return null;
  const expired = row.expires_at ? Date.parse(row.expires_at) <= Date.now() : false;
  const effectiveStatus = row.status === 'pending' && expired ? 'expired' : row.status;
  return {
    sessionId: row.session_id,
    userCode: row.user_code,
    workerId: row.worker_id,
    hostname: row.hostname || '',
    platform: row.platform || '',
    arch: row.arch || '',
    status: effectiveStatus,
    tokenId: row.token_id || null,
    approvedBy: row.approved_by || null,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeConnectionState(raw, { isOffline = false, heartbeatFresh = true } = {}) {
  if (isOffline) return 'offline';
  const explicit = String(raw || '').trim().toLowerCase();
  if (explicit === 'offline') return 'offline';
  if (!heartbeatFresh) return 'stale';
  if (CONNECTION_STATES.includes(explicit)) return explicit;
  return 'connected';
}

function normalizeExecutionState(raw, row = {}) {
  const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const explicit = String(
    raw || row?.execution_state || meta.executionState || meta.execution_state || ''
  ).trim().toLowerCase();
  if (EXECUTION_STATES.includes(explicit)) return explicit;
  const avail = String(meta.availabilityState || meta.availability_state || '').trim().toLowerCase();
  if (EXECUTION_STATES.includes(avail)) return avail;
  if (avail === 'foreground_active' || avail === 'foreground_service' || avail === 'bg_task_bounded') {
    return row?.current_job_id || row?.status === 'busy' ? 'busy' : 'available';
  }
  if (row?.current_job_id || row?.status === 'busy') return 'busy';
  const plat = String(row?.platform || '').trim().toLowerCase();
  if ((plat === 'android' || plat === 'ios') && meta.foreground === false) return 'suspended';
  return 'available';
}

function enrichWorkerOnline(row, staleAfterSeconds = null, nowMs = Date.now()) {
  const lastMs = row?.last_heartbeat_at ? Date.parse(row.last_heartbeat_at) : 0;
  const ageSeconds = lastMs ? Math.max(0, Math.round((nowMs - lastMs) / 1000)) : null;
  const effectiveStale = staleAfterSeconds === null || staleAfterSeconds === undefined
    ? null
    : Math.max(1, Number(staleAfterSeconds) || DEFAULT_STALE_HEARTBEAT_SECONDS);
  const withinStale = effectiveStale === null
    ? true
    : ageSeconds !== null && ageSeconds <= effectiveStale;
  const isOffline = row?.status === 'offline';
  const online = !isOffline && withinStale;
  const connectionState = normalizeConnectionState(
    row?.connection_state || row?.metadata?.connectionState,
    { isOffline, heartbeatFresh: withinStale }
  );
  const executionState = normalizeExecutionState(row?.execution_state, row);
  const workerSessionId = row?.worker_session_id || row?.metadata?.workerSessionId || row?.metadata?.sessionId || null;
  const currentExecutionId = row?.current_execution_id || row?.metadata?.currentExecutionId || null;
  const currentPhase = row?.current_phase || row?.metadata?.currentPhase || null;
  const lastProgressAt = row?.last_progress_at || row?.metadata?.lastProgressAt || null;
  return {
    ...row,
    online,
    heartbeat_age_seconds: ageSeconds,
    connection_state: connectionState,
    connectionState,
    execution_state: executionState,
    executionState,
    worker_session_id: workerSessionId,
    workerSessionId,
    current_execution_id: currentExecutionId,
    currentExecutionId,
    current_phase: currentPhase,
    currentPhase,
    last_progress_at: lastProgressAt,
    lastProgressAt,
  };
}

function getDeviceFingerprint(row) {
  const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const fp = meta.deviceFingerprint || meta.machineId || meta.deviceId || row?.deviceFingerprint || row?.machineId || row?.deviceId || '';
  return String(fp || '').trim().toLowerCase();
}

function isSamePhysicalDevice(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const fpA = getDeviceFingerprint(a);
  const fpB = getDeviceFingerprint(b);
  if (fpA && fpB) return fpA === fpB;
  const hostA = String(a.hostname || a.device_name || '').trim().toLowerCase();
  const hostB = String(b.hostname || b.device_name || '').trim().toLowerCase();
  const platA = String(a.platform || '').trim().toLowerCase();
  const platB = String(b.platform || '').trim().toLowerCase();
  const archA = String(a.arch || '').trim().toLowerCase();
  const archB = String(b.arch || '').trim().toLowerCase();
  if (!hostA || !hostB || hostA !== hostB) return false;
  if (platA !== platB) return false;
  if (archA && archB && archA !== archB) return false;
  return true;
}

export function deduplicateWorkers(workers = []) {
  if (!Array.isArray(workers) || workers.length <= 1) return Array.isArray(workers) ? workers : [];
  const byMachine = new Map();
  const timestampOf = (w) => {
    const raw = w?.last_heartbeat_at || w?.updated_at || w?.connected_at || '';
    const ms = raw ? Date.parse(raw) : 0;
    return Number.isFinite(ms) ? ms : 0;
  };
  const isBetter = (candidate, current) => {
    const candOnline = Boolean(candidate?.online);
    const currOnline = Boolean(current?.online);
    if (candOnline !== currOnline) return candOnline;
    return timestampOf(candidate) > timestampOf(current);
  };
  for (const w of workers) {
    if (!w || typeof w !== 'object') continue;
    const host = String(w.hostname || '').trim().toLowerCase();
    const plat = String(w.platform || '').trim().toLowerCase();
    const arch = String(w.arch || '').trim().toLowerCase();
    const key = host ? `${host}|${plat}|${arch}` : String(w.worker_id || '');
    if (!key) continue;
    const existing = byMachine.get(key);
    if (!existing || isBetter(w, existing)) {
      byMachine.set(key, w);
    }
  }
  return Array.from(byMachine.values()).sort((a, b) => {
    const aOnline = Boolean(a?.online);
    const bOnline = Boolean(b?.online);
    if (aOnline !== bOnline) return aOnline ? -1 : 1;
    return timestampOf(b) - timestampOf(a);
  });
}

export function createLocalWorkerStore(env = {}, fetcher = fetch) {
  const cfg = getSupabaseConfig(env);
  const mem = getMemoryStore(env);

  return {
    backend: cfg ? 'supabase' : 'memory',

    subscribe(listener) {
      mem.listeners.add(listener);
      return () => mem.listeners.delete(listener);
    },

    async hasQueuedJob(workerId) {
      if (!cfg) {
        return Array.from(mem.jobs.values()).some(
          (j) =>
            j.status === 'queued' &&
            (!j.preferred_worker_id || !workerId || j.preferred_worker_id === workerId)
        );
      }
      const filter = workerId
        ? `status=eq.queued&or=(preferred_worker_id.is.null,preferred_worker_id.eq.${encodeURIComponent(workerId)})&limit=1`
        : 'status=eq.queued&limit=1';
      const rows = await sbRequest(cfg, fetcher, `atax_local_worker_jobs?select=job_id&${filter}`);
      return Array.isArray(rows) && rows.length > 0;
    },

    async listFleetUrls() {
      if (!cfg) {
        return Array.isArray(env?.__localWorkerFleetUrls) ? env.__localWorkerFleetUrls : [];
      }
      try {
        const rows = await sbRequest(
          cfg,
          fetcher,
          'atax_workers?select=app_url,status,last_heartbeat_at&status=neq.disabled&order=last_heartbeat_at.desc&limit=50'
        );
        const urls = [];
        const seen = new Set();
        for (const row of Array.isArray(rows) ? rows : []) {
          const raw = String(row?.app_url || '').trim().replace(/\/+$/, '');
          if (!raw.startsWith('https://') || seen.has(raw)) continue;
          seen.add(raw);
          urls.push(raw);
        }
        return urls;
      } catch {
        return [];
      }
    },

    async registerWorker(payload) {
      const ts = nowIso();
      const workerId = String(payload.workerId || payload.worker_id || '').trim();
      if (!/^[a-zA-Z0-9._-]{2,80}$/.test(workerId)) {
        throw new Error('workerId must be 2-80 chars of letters, digits, ., _, or -');
      }
      const workerSessionId = String(
        payload.sessionId || payload.workerSessionId || payload.worker_session_id || randomId('wsess')
      ).trim().slice(0, 128);
      const rawExecState = normalizeExecutionState(payload.executionState || payload.execution_state, {
        platform: payload.platform,
        status: 'idle',
        metadata: {
          ...(payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {}),
          ...(payload.availabilityState ? { availabilityState: String(payload.availabilityState) } : {}),
          ...(payload.foreground !== undefined ? { foreground: Boolean(payload.foreground) } : {}),
        },
      });
      const record = {
        worker_id: workerId,
        worker_session_id: workerSessionId,
        connection_state: 'connected',
        execution_state: rawExecState,
        current_execution_id: null,
        current_phase: null,
        last_progress_at: ts,
        hostname: String(payload.hostname || '').slice(0, 128),
        platform: String(payload.platform || '').slice(0, 32),
        arch: String(payload.arch || '').slice(0, 32),
        os_release: String(payload.osRelease || payload.os_release || '').slice(0, 64),
        cpus: Math.max(1, Math.min(256, Number(payload.cpus || 1) || 1)),
        workspace_root: String(payload.workspaceRoot || payload.workspace_root || '').slice(0, 256),
        status: 'idle',
        current_job_id: null,
        capabilities: Array.isArray(payload.capabilities) ? payload.capabilities.slice(0, 32).map(String) : [],
        metadata: {
          ...(payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {}),
          workerSessionId,
          connectionState: 'connected',
          executionState: rawExecState,
          ...(payload.targetClass ? { targetClass: String(payload.targetClass) } : {}),
          ...(Array.isArray(payload.protocolVersions) ? { protocolVersions: payload.protocolVersions.map(String) } : {}),
          ...(payload.availabilityState ? { availabilityState: String(payload.availabilityState) } : {}),
          ...(payload.foreground !== undefined ? { foreground: Boolean(payload.foreground) } : {}),
          ...(payload.backgroundRestricted !== undefined ? { backgroundRestricted: Boolean(payload.backgroundRestricted) } : {}),
          ...(payload.maxConcurrency !== undefined ? { maxConcurrency: Math.max(1, Math.floor(Number(payload.maxConcurrency) || 1)) } : {}),
          ...(payload.activeInvocations !== undefined ? { activeInvocations: Math.max(0, Math.floor(Number(payload.activeInvocations) || 0)) } : {}),
          ...(payload.runtime ? { runtime: String(payload.runtime) } : {}),
          ...(payload.runtimeVersion ? { runtimeVersion: String(payload.runtimeVersion) } : {}),
          ...(payload.maxExecutionSeconds !== undefined ? { maxExecutionSeconds: Number(payload.maxExecutionSeconds) } : {}),
          ...(payload.ownerSubject ? { ownerSubject: String(payload.ownerSubject) } : {}),
        },
        connected_at: ts,
        last_heartbeat_at: ts,
        updated_at: ts,
      };

      if (!cfg) {
        for (const [existingId, existingRec] of Array.from(mem.workers.entries())) {
          if (existingId !== workerId && isSamePhysicalDevice(existingRec, record)) {
            mem.workers.delete(existingId);
            emitMemoryEvent(mem, { table: 'atax_local_workers', eventType: 'DELETE', record: { worker_id: existingId } });
          }
        }
        mem.workers.set(workerId, record);
        await this.reconcileStaleJobs({ workerId }).catch(() => {});
        const enriched = enrichWorkerOnline(mem.workers.get(workerId) || record);
        emitMemoryEvent(mem, { table: 'atax_local_workers', eventType: 'UPSERT', record: enriched });
        return enriched;
      }
      try {
        const existingWorkers = await sbRequest(
          cfg,
          fetcher,
          'atax_local_workers?select=worker_id,hostname,platform,arch,metadata&limit=200'
        );
        if (Array.isArray(existingWorkers)) {
          for (const existingRec of existingWorkers) {
            const oldId = String(existingRec?.worker_id || '').trim();
            if (oldId && oldId !== workerId && isSamePhysicalDevice(existingRec, record)) {
              await sbRequest(cfg, fetcher, `atax_local_workers?worker_id=eq.${encodeURIComponent(oldId)}`, {
                method: 'DELETE',
                prefer: 'return=minimal',
              }).catch(() => {});
            }
          }
        }
      } catch {
        // Non-blocking cleanup: deduplicateWorkers() remains as read-time safeguard
      }
      const rows = await sbRequest(cfg, fetcher, 'atax_local_workers?on_conflict=worker_id', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: record,
      });
      await this.reconcileStaleJobs({ workerId }).catch(() => {});
      return enrichWorkerOnline(Array.isArray(rows) ? rows[0] : record);
    },

    async heartbeatWorker(workerId, patch = {}) {
      const ts = nowIso();
      const sessionId = patch.sessionId || patch.workerSessionId || patch.worker_session_id || undefined;
      const connState = patch.connectionState || patch.connection_state || (patch.status === 'offline' ? 'offline' : 'connected');
      const execState = patch.executionState || patch.execution_state || undefined;
      const metaPatch = {
        ...(sessionId ? { workerSessionId: String(sessionId).trim().slice(0, 128) } : {}),
        ...(connState && CONNECTION_STATES.includes(String(connState).toLowerCase()) ? { connectionState: String(connState).toLowerCase() } : {}),
        ...(execState && EXECUTION_STATES.includes(String(execState).toLowerCase()) ? { executionState: String(execState).toLowerCase() } : {}),
        ...(patch.currentExecutionId !== undefined ? { currentExecutionId: patch.currentExecutionId || null } : {}),
        ...(patch.currentPhase !== undefined ? { currentPhase: patch.currentPhase ? String(patch.currentPhase).slice(0, 80) : null } : {}),
        ...(patch.lastProgressAt !== undefined ? { lastProgressAt: patch.lastProgressAt || ts } : {}),
        ...(patch.availabilityState ? { availabilityState: String(patch.availabilityState) } : {}),
        ...(patch.activeInvocations !== undefined ? { activeInvocations: Math.max(0, Math.floor(Number(patch.activeInvocations) || 0)) } : {}),
        ...(patch.maxConcurrency !== undefined ? { maxConcurrency: Math.max(1, Math.floor(Number(patch.maxConcurrency) || 1)) } : {}),
        ...(patch.foreground !== undefined ? { foreground: Boolean(patch.foreground) } : {}),
        ...(patch.backgroundRestricted !== undefined ? { backgroundRestricted: Boolean(patch.backgroundRestricted) } : {}),
        ...(patch.maxExecutionSeconds !== undefined ? { maxExecutionSeconds: Number(patch.maxExecutionSeconds) } : {}),
      };
      const hasMetaPatch = Object.keys(metaPatch).length > 0;
      const update = {
        last_heartbeat_at: ts,
        updated_at: ts,
        connection_state: CONNECTION_STATES.includes(String(connState).toLowerCase()) ? String(connState).toLowerCase() : 'connected',
        ...(patch.status ? { status: patch.status } : {}),
        ...(sessionId ? { worker_session_id: String(sessionId).trim().slice(0, 128) } : {}),
        ...(execState && EXECUTION_STATES.includes(String(execState).toLowerCase()) ? { execution_state: String(execState).toLowerCase() } : {}),
        ...(patch.currentJobId !== undefined ? { current_job_id: patch.currentJobId } : {}),
        ...(patch.currentExecutionId !== undefined ? { current_execution_id: patch.currentExecutionId || null } : {}),
        ...(patch.currentPhase !== undefined ? { current_phase: patch.currentPhase ? String(patch.currentPhase).slice(0, 80) : null } : {}),
        ...(patch.lastProgressAt !== undefined ? { last_progress_at: patch.lastProgressAt || ts } : {}),
      };
      if (!cfg) {
        const existing = mem.workers.get(workerId);
        if (!existing) throw Object.assign(new Error('Worker not registered'), { status: 404 });
        const sessionRotated = Boolean(sessionId && existing.worker_session_id && existing.worker_session_id !== sessionId);
        const nextMeta = hasMetaPatch ? { ...(existing.metadata || {}), ...metaPatch } : existing.metadata;
        const next = {
          ...existing,
          ...update,
          metadata: nextMeta,
          ...(execState ? {} : { execution_state: normalizeExecutionState(undefined, { ...existing, ...update, metadata: nextMeta }) }),
        };
        mem.workers.set(workerId, next);
        // Renew active job lease if heartbeat matches active job & session
        if (next.current_job_id && !sessionRotated) {
          const activeJob = mem.jobs.get(next.current_job_id);
          if (activeJob && ACTIVE_JOB_STATUSES.includes(activeJob.status) && activeJob.worker_id === workerId) {
            if (!sessionId || !activeJob.worker_session_id || activeJob.worker_session_id === sessionId) {
              const leaseSeconds = Math.max(15, Math.min(600, Number(patch.leaseSeconds || DEFAULT_LEASE_SECONDS) || DEFAULT_LEASE_SECONDS));
              activeJob.lease_expires_at = new Date(Date.now() + leaseSeconds * 1000).toISOString();
              if (patch.lastProgressAt) activeJob.last_progress_at = patch.lastProgressAt;
              activeJob.updated_at = ts;
              mem.jobs.set(activeJob.job_id, activeJob);
            }
          }
        }
        if (sessionRotated) {
          await this.reconcileStaleJobs({ workerId }).catch(() => {});
        }
        const enriched = enrichWorkerOnline(mem.workers.get(workerId) || next);
        emitMemoryEvent(mem, { table: 'atax_local_workers', eventType: 'UPDATE', record: enriched });
        return enriched;
      }
      const existingRows = await sbRequest(cfg, fetcher, `atax_local_workers?select=metadata,worker_session_id,current_job_id,platform,status&worker_id=eq.${encodeURIComponent(workerId)}&limit=1`).catch(() => []);
      const existingRow = Array.isArray(existingRows) ? existingRows[0] : null;
      const sessionRotated = Boolean(sessionId && existingRow?.worker_session_id && existingRow.worker_session_id !== sessionId);
      if (hasMetaPatch) {
        const prevMeta = (existingRow?.metadata && typeof existingRow.metadata === 'object') ? existingRow.metadata : {};
        update.metadata = { ...prevMeta, ...metaPatch };
      }
      if (!update.execution_state && existingRow) {
        update.execution_state = normalizeExecutionState(undefined, { ...existingRow, ...update });
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_local_workers?worker_id=eq.${encodeURIComponent(workerId)}`,
        { method: 'PATCH', prefer: 'return=representation', body: update }
      );
      if (!Array.isArray(rows) || rows.length === 0) {
        throw Object.assign(new Error('Worker not registered'), { status: 404 });
      }
      const updatedWorker = rows[0];
      if (updatedWorker.current_job_id && !sessionRotated) {
        const leaseSeconds = Math.max(15, Math.min(600, Number(patch.leaseSeconds || DEFAULT_LEASE_SECONDS) || DEFAULT_LEASE_SECONDS));
        const leaseExpiresAt = new Date(Date.now() + leaseSeconds * 1000).toISOString();
        const sessionFilter = sessionId ? `&worker_session_id=eq.${encodeURIComponent(sessionId)}` : '';
        await sbRequest(
          cfg,
          fetcher,
          `atax_local_worker_jobs?job_id=eq.${encodeURIComponent(updatedWorker.current_job_id)}&worker_id=eq.${encodeURIComponent(workerId)}&status=in.(leased,starting,running,cancelling)${sessionFilter}`,
          {
            method: 'PATCH',
            prefer: 'return=minimal',
            body: {
              lease_expires_at: leaseExpiresAt,
              ...(patch.lastProgressAt ? { last_progress_at: patch.lastProgressAt } : {}),
              updated_at: ts,
            },
          }
        ).catch(() => {});
      }
      if (sessionRotated) {
        await this.reconcileStaleJobs({ workerId }).catch(() => {});
      }
      return enrichWorkerOnline(updatedWorker);
    },

    async listWorkers({ staleAfterSeconds = null, includeDuplicates = false } = {}) {
      if (!cfg) {
        const list = Array.from(mem.workers.values()).map((w) => enrichWorkerOnline(w, staleAfterSeconds));
        return includeDuplicates ? list : deduplicateWorkers(list);
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        'atax_local_workers?select=*&order=last_heartbeat_at.desc&limit=100'
      );
      const list = (Array.isArray(rows) ? rows : []).map((w) => enrichWorkerOnline(w, staleAfterSeconds));
      return includeDuplicates ? list : deduplicateWorkers(list);
    },

    async submitJob(input) {
      const repoUrl = String(input.repoUrl || '').trim();
      const repoName = String(input.repoName || '').trim();
      if (!repoUrl) throw new Error('repoUrl is required');
      if (!/^[a-zA-Z0-9._-]{1,100}$/.test(repoName)) {
        throw new Error('repoName must match ^[a-zA-Z0-9._-]{1,100}$');
      }
      if (!Array.isArray(input.steps) || input.steps.length === 0) {
        throw new Error('steps must be a non-empty array of { name, cmd }');
      }

      const ts = nowIso();
      const job = {
        job_id: randomId('ljob'),
        repo_url: repoUrl,
        repo_name: repoName,
        ref: String(input.ref || 'main').trim().slice(0, 120),
        steps: input.steps.slice(0, 20).map((s, idx) => ({
          name: String(s?.name || `step-${idx + 1}`).slice(0, 80),
          cmd: String(s?.cmd || '').slice(0, 4000),
        })),
        env: input.env && typeof input.env === 'object' ? input.env : {},
        preferred_worker_id: input.workerId ? String(input.workerId).trim() : null,
        worker_id: null,
        worker_session_id: null,
        execution_id: null,
        lease_id: null,
        lease_expires_at: null,
        status: 'queued',
        cancel_requested: false,
        cancel_requested_at: null,
        cancel_deadline_at: null,
        cancel_ack_at: null,
        cancel_reason: null,
        last_progress_at: null,
        step_results: [],
        logs: [],
        exit_code: null,
        error: null,
        timeout_ms: Math.max(5_000, Math.min(3_600_000, Number(input.timeoutMs || 900_000))),
        created_by: input.createdBy ? String(input.createdBy).slice(0, 120) : null,
        created_at: ts,
        started_at: null,
        finished_at: null,
        updated_at: ts,
      };

      if (!cfg) {
        mem.jobs.set(job.job_id, job);
        emitMemoryEvent(mem, { table: 'atax_local_worker_jobs', eventType: 'INSERT', record: job });
        return job;
      }
      const rows = await sbRequest(cfg, fetcher, 'atax_local_worker_jobs', {
        method: 'POST',
        prefer: 'return=representation',
        body: job,
      });
      return Array.isArray(rows) ? rows[0] : job;
    },

    async getQueueDiagnostics(job) {
      if (!job || job.status !== 'queued') return null;
      const targetWorker = job.preferred_worker_id || null;
      if (!cfg) {
        const queued = Array.from(mem.jobs.values())
          .filter((j) => j.status === 'queued' && (!targetWorker || !j.preferred_worker_id || j.preferred_worker_id === targetWorker))
          .sort((a, b) => a.created_at.localeCompare(b.created_at));
        const pos = queued.findIndex((j) => j.job_id === job.job_id);
        const running = Array.from(mem.jobs.values()).find((j) => j.status === 'running' && (!targetWorker || j.worker_id === targetWorker)) || null;
        return {
          assignedWorkerId: targetWorker,
          queuePosition: pos >= 0 ? pos + 1 : 1,
          blockingJobId: running?.job_id || null,
          blockingRepoName: running?.repo_name || null,
        };
      }
      try {
        const qRows = await sbRequest(
          cfg,
          fetcher,
          `atax_local_worker_jobs?select=job_id,preferred_worker_id,created_at&status=eq.queued&order=created_at.asc&limit=50`
        );
        const queued = (Array.isArray(qRows) ? qRows : []).filter(
          (j) => !targetWorker || !j.preferred_worker_id || j.preferred_worker_id === targetWorker
        );
        const pos = queued.findIndex((j) => j.job_id === job.job_id);
        const rFilter = targetWorker
          ? `status=eq.running&worker_id=eq.${encodeURIComponent(targetWorker)}&limit=1`
          : `status=eq.running&limit=1`;
        const rRows = await sbRequest(cfg, fetcher, `atax_local_worker_jobs?select=job_id,worker_id,repo_name&${rFilter}`);
        const running = Array.isArray(rRows) && rRows.length > 0 ? rRows[0] : null;
        return {
          assignedWorkerId: running?.worker_id || targetWorker,
          queuePosition: pos >= 0 ? pos + 1 : 1,
          blockingJobId: running?.job_id || null,
          blockingRepoName: running?.repo_name || null,
        };
      } catch {
        return { assignedWorkerId: targetWorker, queuePosition: null, blockingJobId: null, blockingRepoName: null };
      }
    },

    async getJob(jobId) {
      if (!cfg) return mem.jobs.get(jobId) || null;
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_local_worker_jobs?job_id=eq.${encodeURIComponent(jobId)}&limit=1`
      );
      return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    },

    async pollNextJob(workerId) {
      const ts = nowIso();
      const worker = await this.heartbeatWorker(workerId);

      if (worker.current_job_id) {
        const running = await this.getJob(worker.current_job_id);
        if (running && running.status === 'running' && running.cancel_requested) {
          return { job: null, cancelJobId: running.job_id };
        }
        return { job: null, cancelJobId: null };
      }

      let candidate = null;
      if (!cfg) {
        const queued = Array.from(mem.jobs.values())
          .filter(
            (j) =>
              j.status === 'queued' &&
              (!j.preferred_worker_id || j.preferred_worker_id === workerId)
          )
          .sort((a, b) => a.created_at.localeCompare(b.created_at));
        candidate = queued[0] || null;
        if (!candidate) return { job: null, cancelJobId: null };
        candidate.status = 'running';
        candidate.worker_id = workerId;
        candidate.started_at = ts;
        candidate.updated_at = ts;
        mem.jobs.set(candidate.job_id, candidate);
        await this.heartbeatWorker(workerId, { status: 'busy', currentJobId: candidate.job_id });
        return { job: candidate, cancelJobId: null };
      }

      const filter = `status=eq.queued&or=(preferred_worker_id.is.null,preferred_worker_id.eq.${encodeURIComponent(workerId)})&order=created_at.asc&limit=1`;
      const queuedRows = await sbRequest(cfg, fetcher, `atax_local_worker_jobs?select=*&${filter}`);
      candidate = Array.isArray(queuedRows) ? queuedRows[0] : null;
      if (!candidate) return { job: null, cancelJobId: null };

      const claimedRows = await sbRequest(
        cfg,
        fetcher,
        `atax_local_worker_jobs?job_id=eq.${encodeURIComponent(candidate.job_id)}&status=eq.queued`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: { status: 'running', worker_id: workerId, started_at: ts, updated_at: ts },
        }
      );
      const claimed = Array.isArray(claimedRows) && claimedRows.length > 0 ? claimedRows[0] : null;
      if (!claimed) return { job: null, cancelJobId: null };
      await this.heartbeatWorker(workerId, { status: 'busy', currentJobId: claimed.job_id });
      return { job: claimed, cancelJobId: null };
    },

    async recordJobStep(jobId, workerId, stepEntry) {
      const job = await this.getJob(jobId);
      if (!job) throw Object.assign(new Error('Job not found'), { status: 404 });
      if (job.worker_id && job.worker_id !== workerId) {
        throw Object.assign(new Error('Job owned by another worker'), { status: 403 });
      }
      const nextSteps = [
        ...(Array.isArray(job.step_results) ? job.step_results : []),
        {
          step: String(stepEntry.step || 'step').slice(0, 80),
          status: String(stepEntry.status || 'started').slice(0, 32),
          exitCode: stepEntry.exitCode ?? null,
          ts: nowIso(),
        },
      ].slice(-100);

      if (!cfg) {
        job.step_results = nextSteps;
        job.updated_at = nowIso();
        mem.jobs.set(jobId, job);
        return { ok: true, cancelRequested: Boolean(job.cancel_requested) };
      }
      await sbRequest(cfg, fetcher, `atax_local_worker_jobs?job_id=eq.${encodeURIComponent(jobId)}`, {
        method: 'PATCH',
        body: { step_results: nextSteps, updated_at: nowIso() },
      });
      return { ok: true, cancelRequested: Boolean(job.cancel_requested) };
    },

    async appendJobLog(jobId, workerId, entry) {
      const job = await this.getJob(jobId);
      if (!job) throw Object.assign(new Error('Job not found'), { status: 404 });
      if (job.worker_id && job.worker_id !== workerId) {
        throw Object.assign(new Error('Job owned by another worker'), { status: 403 });
      }
      const nextLogs = [
        ...(Array.isArray(job.logs) ? job.logs : []),
        {
          ts: nowIso(),
          step: String(entry.step || 'step').slice(0, 80),
          stream: entry.stream === 'stderr' ? 'stderr' : 'stdout',
          text: String(entry.text || '').slice(0, MAX_LOG_TEXT_CHARS),
        },
      ].slice(-MAX_LOG_ENTRIES);

      if (!cfg) {
        job.logs = nextLogs;
        job.updated_at = nowIso();
        mem.jobs.set(jobId, job);
        return { ok: true, cancelRequested: Boolean(job.cancel_requested) };
      }
      await sbRequest(cfg, fetcher, `atax_local_worker_jobs?job_id=eq.${encodeURIComponent(jobId)}`, {
        method: 'PATCH',
        body: { logs: nextLogs, updated_at: nowIso() },
      });
      return { ok: true, cancelRequested: Boolean(job.cancel_requested) };
    },

    async completeJob(jobId, workerId, result) {
      const job = await this.getJob(jobId);
      if (!job) throw Object.assign(new Error('Job not found'), { status: 404 });
      if (job.worker_id && job.worker_id !== workerId) {
        throw Object.assign(new Error('Job owned by another worker'), { status: 403 });
      }
      const status = ['succeeded', 'failed', 'cancelled'].includes(result.status)
        ? result.status
        : 'failed';
      const ts = nowIso();
      const patch = {
        status,
        exit_code: result.exitCode ?? null,
        error: result.error ? String(result.error).slice(0, 1000) : null,
        finished_at: ts,
        updated_at: ts,
      };
      if (!cfg) {
        Object.assign(job, patch);
        mem.jobs.set(jobId, job);
      } else {
        await sbRequest(cfg, fetcher, `atax_local_worker_jobs?job_id=eq.${encodeURIComponent(jobId)}`, {
          method: 'PATCH',
          body: patch,
        });
      }
      await this.heartbeatWorker(workerId, { status: 'idle', currentJobId: null }).catch(() => {});
      return { job_id: jobId, ...patch };
    },

    async cancelJob(jobId) {
      const job = await this.getJob(jobId);
      if (!job) throw Object.assign(new Error('Job not found'), { status: 404 });
      const ts = nowIso();
      if (job.status === 'queued') {
        const patch = { status: 'cancelled', cancel_requested: true, finished_at: ts, updated_at: ts };
        if (!cfg) {
          Object.assign(job, patch);
          mem.jobs.set(jobId, job);
        } else {
          await sbRequest(cfg, fetcher, `atax_local_worker_jobs?job_id=eq.${encodeURIComponent(jobId)}`, {
            method: 'PATCH',
            body: patch,
          });
        }
        return { job_id: jobId, status: 'cancelled' };
      }
      if (job.status === 'running') {
        const patch = { cancel_requested: true, updated_at: ts };
        if (!cfg) {
          Object.assign(job, patch);
          mem.jobs.set(jobId, job);
          emitMemoryEvent(mem, { table: 'atax_local_worker_jobs', eventType: 'UPDATE', record: job });
        } else {
          await sbRequest(cfg, fetcher, `atax_local_worker_jobs?job_id=eq.${encodeURIComponent(jobId)}`, {
            method: 'PATCH',
            body: patch,
          });
        }
        return { job_id: jobId, status: 'cancelling', worker_id: job.worker_id };
      }
      return { job_id: jobId, status: job.status, note: `Job already ${job.status}` };
    },

    async verifyWorkerTokenHash(tokenSha256) {
      const normalized = String(tokenSha256 || '').trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(normalized)) return null;
      const ts = nowIso();
      if (!cfg) {
        for (const rec of mem.tokens.values()) {
          if (rec.token_sha256 === normalized && !rec.revoked_at) {
            rec.last_used_at = ts;
            return { token_id: rec.token_id, worker_id: rec.worker_id, approved_by: rec.approved_by };
          }
        }
        return null;
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_local_worker_tokens?select=token_id,worker_id,approved_by&token_sha256=eq.${normalized}&revoked_at=is.null&limit=1`
      );
      const hit = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
      if (!hit) return null;
      sbRequest(cfg, fetcher, `atax_local_worker_tokens?token_id=eq.${encodeURIComponent(hit.token_id)}`, {
        method: 'PATCH',
        body: { last_used_at: ts },
      }).catch(() => {});
      return hit;
    },

    async listWorkerTokens() {
      if (!cfg) {
        return Array.from(mem.tokens.values())
          .map((t) => ({
            tokenId: t.token_id,
            workerId: t.worker_id,
            platform: t.platform,
            deviceName: t.device_name,
            approvedBy: t.approved_by,
            createdAt: t.created_at,
            lastUsedAt: t.last_used_at,
            revokedAt: t.revoked_at,
          }))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        'atax_local_worker_tokens?select=token_id,worker_id,platform,device_name,approved_by,created_at,last_used_at,revoked_at&order=created_at.desc&limit=100'
      );
      return (Array.isArray(rows) ? rows : []).map((t) => ({
        tokenId: t.token_id,
        workerId: t.worker_id,
        platform: t.platform,
        deviceName: t.device_name,
        approvedBy: t.approved_by,
        createdAt: t.created_at,
        lastUsedAt: t.last_used_at,
        revokedAt: t.revoked_at,
      }));
    },

    async revokeWorkerToken(tokenId) {
      const cleanId = String(tokenId || '').trim();
      if (!cleanId) throw Object.assign(new Error('tokenId is required'), { status: 400 });
      const ts = nowIso();
      if (!cfg) {
        const rec = mem.tokens.get(cleanId);
        if (!rec) throw Object.assign(new Error('Worker token not found'), { status: 404 });
        rec.revoked_at = ts;
        return { ok: true, tokenId: cleanId, revokedAt: ts };
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_local_worker_tokens?token_id=eq.${encodeURIComponent(cleanId)}&select=token_id,worker_id,revoked_at`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: { revoked_at: ts },
        }
      );
      if (!Array.isArray(rows) || rows.length === 0) {
        throw Object.assign(new Error('Worker token not found'), { status: 404 });
      }
      return { ok: true, tokenId: cleanId, workerId: rows[0].worker_id, revokedAt: ts };
    },

    async createEnrollment(input = {}) {
      const workerId = String(input.workerId || input.worker_id || '').trim();
      if (!/^[a-zA-Z0-9._-]{2,80}$/.test(workerId)) {
        throw Object.assign(new Error('workerId must be 2-80 chars of letters, digits, ., _, or -'), { status: 400 });
      }
      const ts = nowIso();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      const sessionId = randomId('wenv') + randomSecretHex(4);
      const userCode = generateUserCode();
      const pairSecret = `atp_${randomSecretHex(24)}`;
      const pairSecretSha256 = await sha256Hex(pairSecret);

      const record = {
        session_id: sessionId,
        user_code: userCode,
        pair_secret_sha256: pairSecretSha256,
        worker_id: workerId,
        hostname: String(input.hostname || '').slice(0, 128),
        platform: String(input.platform || '').slice(0, 32),
        arch: String(input.arch || '').slice(0, 32),
        status: 'pending',
        issued_token: null,
        token_id: null,
        approved_by: null,
        expires_at: expiresAt,
        created_at: ts,
        updated_at: ts,
      };

      if (!cfg) {
        mem.enrollments.set(sessionId, record);
        emitMemoryEvent(mem, { table: 'atax_worker_enrollments', eventType: 'INSERT', record });
      } else {
        await sbRequest(cfg, fetcher, 'atax_worker_enrollments', {
          method: 'POST',
          prefer: 'return=minimal',
          body: record,
        });
      }

      return {
        sessionId,
        userCode,
        pairSecret,
        expiresAt,
        ...sanitizePublicEnrollment(record),
      };
    },

    async listPendingEnrollments() {
      const now = Date.now();
      const isPendingActive = (rec) =>
        rec &&
        rec.status === 'pending' &&
        (!rec.expires_at || Date.parse(rec.expires_at) > now);

      if (!cfg) {
        return Array.from(mem.enrollments.values())
          .filter(isPendingActive)
          .sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0))
          .slice(0, 50)
          .map(sanitizePublicEnrollment);
      }

      const rows = await sbRequest(
        cfg,
        fetcher,
        'atax_worker_enrollments?select=session_id,user_code,worker_id,hostname,platform,arch,status,token_id,approved_by,expires_at,created_at,updated_at&status=eq.pending&order=created_at.desc&limit=50'
      );
      return (Array.isArray(rows) ? rows : [])
        .filter(isPendingActive)
        .map(sanitizePublicEnrollment);
    },

    async getEnrollmentByCode(userCode) {
      const clean = String(userCode || '').trim().toUpperCase();
      if (!clean) return null;
      if (!cfg) {
        for (const rec of mem.enrollments.values()) {
          if (rec.user_code === clean) return sanitizePublicEnrollment(rec);
        }
        return null;
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_worker_enrollments?select=session_id,user_code,worker_id,hostname,platform,arch,status,token_id,approved_by,expires_at,created_at,updated_at&user_code=eq.${encodeURIComponent(clean)}&limit=1`
      );
      return sanitizePublicEnrollment(Array.isArray(rows) ? rows[0] : null);
    },

    async getEnrollmentWithSecretCheck(sessionId, pairSecret) {
      const cleanId = String(sessionId || '').trim();
      const secret = String(pairSecret || '').trim();
      if (!cleanId || !secret) return null;
      const expectedHash = await sha256Hex(secret);

      let row = null;
      if (!cfg) {
        row = mem.enrollments.get(cleanId) || null;
      } else {
        const rows = await sbRequest(
          cfg,
          fetcher,
          `atax_worker_enrollments?select=session_id,user_code,pair_secret_sha256,worker_id,hostname,platform,arch,status,token_id,approved_by,expires_at,created_at,updated_at&session_id=eq.${encodeURIComponent(cleanId)}&limit=1`
        );
        row = Array.isArray(rows) ? rows[0] : null;
      }
      if (!row || row.pair_secret_sha256 !== expectedHash) return null;
      return { raw: row, publicInfo: sanitizePublicEnrollment(row) };
    },

    async approveEnrollment({ sessionId = '', userCode = '', approvedBy = 'owner' } = {}) {
      const cleanSession = String(sessionId || '').trim();
      const cleanCode = String(userCode || '').trim().toUpperCase();
      if (!cleanSession && !cleanCode) {
        throw Object.assign(new Error('userCode or sessionId is required'), { status: 400 });
      }

      let row = null;
      if (!cfg) {
        for (const rec of mem.enrollments.values()) {
          if ((cleanSession && rec.session_id === cleanSession) || (cleanCode && rec.user_code === cleanCode)) {
            row = rec;
            break;
          }
        }
      } else {
        const query = cleanSession
          ? `session_id=eq.${encodeURIComponent(cleanSession)}`
          : `user_code=eq.${encodeURIComponent(cleanCode)}`;
        const rows = await sbRequest(
          cfg,
          fetcher,
          `atax_worker_enrollments?select=*&${query}&limit=1`
        );
        row = Array.isArray(rows) ? rows[0] : null;
      }

      if (!row) throw Object.assign(new Error('Enrollment session not found'), { status: 404 });
      if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
        throw Object.assign(new Error('Enrollment session has expired'), { status: 410 });
      }
      if (row.status !== 'pending') {
        throw Object.assign(new Error(`Enrollment already ${row.status}`), { status: 409 });
      }

      const rawToken = `atw_${randomSecretHex(24)}`;
      const tokenSha256 = await sha256Hex(rawToken);
      const tokenId = randomId('wtok') + randomSecretHex(2);
      const ts = nowIso();
      const actor = String(approvedBy || 'owner').slice(0, 120);

      const tokenRow = {
        token_id: tokenId,
        token_sha256: tokenSha256,
        worker_id: row.worker_id,
        platform: row.platform || '',
        device_name: row.hostname || row.worker_id || '',
        approved_by: actor,
        created_at: ts,
        last_used_at: null,
        revoked_at: null,
      };

      if (!cfg) {
        const supersededWorkerIds = new Set();
        for (const [oldTokId, oldTok] of mem.tokens.entries()) {
          if (oldTok.revoked_at) continue;
          const sameWorkerId = oldTok.worker_id === row.worker_id;
          const sameDevice = row.hostname
            && String(oldTok.device_name || '').trim().toLowerCase() === String(row.hostname).trim().toLowerCase()
            && String(oldTok.platform || '').trim().toLowerCase() === String(row.platform || '').trim().toLowerCase();
          if (sameWorkerId || sameDevice) {
            oldTok.revoked_at = ts;
            mem.tokens.set(oldTokId, oldTok);
            if (oldTok.worker_id && oldTok.worker_id !== row.worker_id) {
              supersededWorkerIds.add(oldTok.worker_id);
            }
          }
        }
        for (const oldWId of supersededWorkerIds) {
          if (mem.workers.delete(oldWId)) {
            emitMemoryEvent(mem, { table: 'atax_local_workers', eventType: 'DELETE', record: { worker_id: oldWId } });
          }
        }
        mem.tokens.set(tokenId, tokenRow);
        row.status = 'approved';
        row.issued_token = rawToken;
        row.token_id = tokenId;
        row.approved_by = actor;
        row.updated_at = ts;
        mem.enrollments.set(row.session_id, row);
        emitMemoryEvent(mem, { table: 'atax_worker_enrollments', eventType: 'UPDATE', record: { ...row } });
      } else {
        try {
          const existingTokens = await sbRequest(
            cfg,
            fetcher,
            'atax_local_worker_tokens?select=token_id,worker_id,platform,device_name,revoked_at&revoked_at=is.null&limit=200'
          );
          if (Array.isArray(existingTokens)) {
            const supersededWorkerIds = new Set();
            for (const oldTok of existingTokens) {
              const sameWorkerId = oldTok.worker_id === row.worker_id;
              const sameDevice = row.hostname
                && String(oldTok.device_name || '').trim().toLowerCase() === String(row.hostname).trim().toLowerCase()
                && String(oldTok.platform || '').trim().toLowerCase() === String(row.platform || '').trim().toLowerCase();
              if (sameWorkerId || sameDevice) {
                await sbRequest(
                  cfg,
                  fetcher,
                  `atax_local_worker_tokens?token_id=eq.${encodeURIComponent(oldTok.token_id)}`,
                  { method: 'PATCH', prefer: 'return=minimal', body: { revoked_at: ts } }
                ).catch(() => {});
                if (oldTok.worker_id && oldTok.worker_id !== row.worker_id) {
                  supersededWorkerIds.add(oldTok.worker_id);
                }
              }
            }
            for (const oldWId of supersededWorkerIds) {
              await sbRequest(
                cfg,
                fetcher,
                `atax_local_workers?worker_id=eq.${encodeURIComponent(oldWId)}`,
                { method: 'DELETE', prefer: 'return=minimal' }
              ).catch(() => {});
            }
          }
        } catch {
          // Non-blocking cleanup
        }
        await sbRequest(cfg, fetcher, 'atax_local_worker_tokens', {
          method: 'POST',
          prefer: 'return=minimal',
          body: tokenRow,
        });
        const updatedRows = await sbRequest(
          cfg,
          fetcher,
          `atax_worker_enrollments?session_id=eq.${encodeURIComponent(row.session_id)}&status=eq.pending`,
          {
            method: 'PATCH',
            prefer: 'return=representation',
            body: {
              status: 'approved',
              issued_token: rawToken,
              token_id: tokenId,
              approved_by: actor,
              updated_at: ts,
            },
          }
        );
        if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
          throw Object.assign(new Error('Enrollment could not be approved (status changed)'), { status: 409 });
        }
        row = updatedRows[0];
      }

      return {
        ok: true,
        ...sanitizePublicEnrollment(row),
      };
    },

    async denyEnrollment({ sessionId = '', userCode = '', deniedBy = 'owner' } = {}) {
      const cleanSession = String(sessionId || '').trim();
      const cleanCode = String(userCode || '').trim().toUpperCase();
      if (!cleanSession && !cleanCode) {
        throw Object.assign(new Error('userCode or sessionId is required'), { status: 400 });
      }
      const ts = nowIso();
      if (!cfg) {
        for (const rec of mem.enrollments.values()) {
          if ((cleanSession && rec.session_id === cleanSession) || (cleanCode && rec.user_code === cleanCode)) {
            rec.status = 'denied';
            rec.issued_token = null;
            rec.approved_by = String(deniedBy || 'owner').slice(0, 120);
            rec.updated_at = ts;
            emitMemoryEvent(mem, { table: 'atax_worker_enrollments', eventType: 'UPDATE', record: { ...rec } });
            return { ok: true, ...sanitizePublicEnrollment(rec) };
          }
        }
        throw Object.assign(new Error('Enrollment session not found'), { status: 404 });
      }
      const query = cleanSession
        ? `session_id=eq.${encodeURIComponent(cleanSession)}`
        : `user_code=eq.${encodeURIComponent(cleanCode)}`;
      const rows = await sbRequest(cfg, fetcher, `atax_worker_enrollments?${query}`, {
        method: 'PATCH',
        prefer: 'return=representation',
        body: {
          status: 'denied',
          issued_token: null,
          approved_by: String(deniedBy || 'owner').slice(0, 120),
          updated_at: ts,
        },
      });
      if (!Array.isArray(rows) || rows.length === 0) {
        throw Object.assign(new Error('Enrollment session not found'), { status: 404 });
      }
      return { ok: true, ...sanitizePublicEnrollment(rows[0]) };
    },

    async claimEnrollmentToken(sessionId, pairSecret) {
      const cleanId = String(sessionId || '').trim();
      const secret = String(pairSecret || '').trim();
      if (!cleanId || !secret) return null;
      const secretHash = await sha256Hex(secret);

      if (!cfg) {
        const rec = mem.enrollments.get(cleanId);
        if (!rec || rec.pair_secret_sha256 !== secretHash) return null;
        if (rec.status !== 'approved' || !rec.issued_token) return null;
        if (rec.expires_at && Date.parse(rec.expires_at) <= Date.now()) return null;
        const token = rec.issued_token;
        rec.status = 'claimed';
        rec.issued_token = null;
        rec.updated_at = nowIso();
        return {
          sessionId: rec.session_id,
          userCode: rec.user_code,
          workerId: rec.worker_id,
          tokenId: rec.token_id,
          token,
          approvedBy: rec.approved_by,
        };
      }

      if (typeof cfg.db?.claimWorkerEnrollment === 'function') {
        const claimed = await cfg.db.claimWorkerEnrollment(cleanId, secretHash);
        if (!claimed || !claimed.token) return null;
        return {
          sessionId: claimed.session_id,
          userCode: claimed.user_code,
          workerId: claimed.worker_id,
          tokenId: claimed.token_id,
          token: claimed.token,
          approvedBy: claimed.approved_by,
        };
      }
      return null;
    },
  };
}
