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

const fallbackMemoryStore = {
  workers: new Map(),
  jobs: new Map(),
  listeners: new Set(),
};

function getMemoryStore(env) {
  if (env && typeof env === 'object' && env.__localWorkerMemoryStore) {
    if (!env.__localWorkerMemoryStore.listeners) {
      env.__localWorkerMemoryStore.listeners = new Set();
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

function enrichWorkerOnline(row, staleAfterSeconds = null) {
  const lastMs = row?.last_heartbeat_at ? Date.parse(row.last_heartbeat_at) : 0;
  const ageSeconds = lastMs ? Math.max(0, Math.round((Date.now() - lastMs) / 1000)) : null;
  const withinStale = staleAfterSeconds === null || staleAfterSeconds === undefined
    ? true
    : ageSeconds !== null && ageSeconds <= staleAfterSeconds;
  const online = row.status !== 'offline' && withinStale;
  return {
    ...row,
    online,
    heartbeat_age_seconds: ageSeconds,
  };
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
      const record = {
        worker_id: workerId,
        hostname: String(payload.hostname || '').slice(0, 128),
        platform: String(payload.platform || '').slice(0, 32),
        arch: String(payload.arch || '').slice(0, 32),
        os_release: String(payload.osRelease || payload.os_release || '').slice(0, 64),
        cpus: Math.max(1, Math.min(256, Number(payload.cpus || 1) || 1)),
        workspace_root: String(payload.workspaceRoot || payload.workspace_root || '').slice(0, 256),
        status: 'idle',
        current_job_id: null,
        capabilities: Array.isArray(payload.capabilities) ? payload.capabilities.slice(0, 32).map(String) : [],
        metadata: payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {},
        connected_at: ts,
        last_heartbeat_at: ts,
        updated_at: ts,
      };

      if (!cfg) {
        mem.workers.set(workerId, record);
        const enriched = enrichWorkerOnline(record);
        emitMemoryEvent(mem, { table: 'atax_local_workers', eventType: 'UPSERT', record: enriched });
        return enriched;
      }
      const rows = await sbRequest(cfg, fetcher, 'atax_local_workers?on_conflict=worker_id', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: record,
      });
      return enrichWorkerOnline(Array.isArray(rows) ? rows[0] : record);
    },

    async heartbeatWorker(workerId, patch = {}) {
      const ts = nowIso();
      const update = {
        last_heartbeat_at: ts,
        updated_at: ts,
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.currentJobId !== undefined ? { current_job_id: patch.currentJobId } : {}),
      };
      if (!cfg) {
        const existing = mem.workers.get(workerId);
        if (!existing) throw Object.assign(new Error('Worker not registered'), { status: 404 });
        const next = { ...existing, ...update };
        mem.workers.set(workerId, next);
        const enriched = enrichWorkerOnline(next);
        emitMemoryEvent(mem, { table: 'atax_local_workers', eventType: 'UPDATE', record: enriched });
        return enriched;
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
      return enrichWorkerOnline(rows[0]);
    },

    async listWorkers({ staleAfterSeconds = null } = {}) {
      if (!cfg) {
        return Array.from(mem.workers.values()).map((w) => enrichWorkerOnline(w, staleAfterSeconds));
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        'atax_local_workers?select=*&order=last_heartbeat_at.desc&limit=100'
      );
      return (Array.isArray(rows) ? rows : []).map((w) => enrichWorkerOnline(w, staleAfterSeconds));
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
        status: 'queued',
        cancel_requested: false,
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
  };
}
