/**
 * Cloudflare D1 Hot-State Store for ATAX (Dual-Database Split Architecture).
 *
 * Separation of concerns:
 * 1. Supabase: Auth, Vault/owner policy, low-volume canonical metadata, and Hydra's own DB.
 * 2. Cloudflare D1 (this module): High-frequency "busy work" / hot execution state ($0 egress):
 *    workflow runs, dispatches, outbox events, remote worker heartbeats, and ephemeral leases.
 * 3. Hydra (separate asset layer): Used directly by ATAX only when storing/reading big
 *    persistent assets (workflows, capability bundles, blobs). Hydra never sits between
 *    ATAX and its backend databases, and this module contains zero direct R2 bindings.
 */

export const D1_HOT_STATE_TRANSPORT = 'cloudflare-d1';
export const DEFAULT_TEMP_RUN_TTL_MS = 24 * 60 * 60 * 1000;

export class D1HotStateError extends Error {
  constructor(message, code = 'D1_HOT_STATE_ERROR', status = 500) {
    super(message);
    this.name = 'D1HotStateError';
    this.code = code;
    this.status = status;
  }
}

export function isD1HotStateEnabled(env) {
  if (!env || typeof env !== 'object') return false;
  const flag = String(env.ATAX_HOT_STATE_TRANSPORT || env.ATAX_DATABASE_TRANSPORT || '')
    .trim()
    .toLowerCase();
  const hasD1Binding = Boolean(env.ATAX_DB && typeof env.ATAX_DB.prepare === 'function');
  if (flag === D1_HOT_STATE_TRANSPORT || flag === 'd1') {
    if (!hasD1Binding) {
      throw new D1HotStateError(
        'Cloudflare D1 hot-state transport is enabled but env.ATAX_DB binding is missing',
        'D1_BINDING_MISSING',
        500
      );
    }
    return true;
  }
  return false;
}

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function createD1HotStateStore(d1) {
  if (!d1 || typeof d1.prepare !== 'function') {
    throw new D1HotStateError('A valid Cloudflare D1 binding is required', 'D1_BINDING_MISSING', 500);
  }

  return {
    transport: D1_HOT_STATE_TRANSPORT,
    d1,

    async ping() {
      const row = await d1.prepare('SELECT 1 AS ok').first();
      return Number(row?.ok) === 1;
    },

    async admitWorkflowRun(run) {
      const nowIso = run?.startedAt || new Date().toISOString();
      const workflowKind = run?.workflowKind || 'temporary';
      const expiresAt =
        run?.expiresAt ||
        (workflowKind === 'temporary'
          ? new Date(Date.now() + DEFAULT_TEMP_RUN_TTL_MS).toISOString()
          : null);

      await d1
        .prepare(
          `INSERT INTO workflow_runs
            (run_id, workflow_id, workflow_name, workflow_kind, workflow_revision,
             status, started_at, asset_uri, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(run_id) DO UPDATE SET
             status = excluded.status,
             asset_uri = COALESCE(excluded.asset_uri, workflow_runs.asset_uri)`
        )
        .bind(
          run.runId,
          run.workflowId,
          run.workflowName || run.workflowId,
          workflowKind,
          Number(run.workflowRevision || 1),
          run.status || 'admitted',
          nowIso,
          run.assetUri || null,
          expiresAt
        )
        .run();

      return { runId: run.runId, status: run.status || 'admitted', startedAt: nowIso, expiresAt };
    },

    async recordDispatch(dispatch) {
      await d1
        .prepare(
          `INSERT INTO workflow_dispatches
            (dispatch_id, run_id, node_id, target_class, target_worker_id, status, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(dispatch_id) DO UPDATE SET
             status = excluded.status,
             payload_json = excluded.payload_json,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
        )
        .bind(
          dispatch.dispatchId,
          dispatch.runId,
          dispatch.nodeId,
          dispatch.targetClass || 'cloud_remote',
          dispatch.targetWorkerId || null,
          dispatch.status || 'pending',
          dispatch.payload ? JSON.stringify(dispatch.payload) : null
        )
        .run();
      return { dispatchId: dispatch.dispatchId, status: dispatch.status || 'pending' };
    },

    async appendOutboxEvent(evt) {
      await d1
        .prepare(
          `INSERT OR IGNORE INTO workflow_outbox_events
            (event_id, run_id, event_type, dispatch_id, node_id, target_class)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(
          evt.eventId,
          evt.runId,
          evt.eventType,
          evt.dispatchId || null,
          evt.nodeId || null,
          evt.targetClass || null
        )
        .run();
      return { eventId: evt.eventId };
    },

    async completeWorkflowRun(update) {
      const completedAt = update?.completedAt || new Date().toISOString();
      await d1
        .prepare(
          `UPDATE workflow_runs
              SET status = ?,
                  duration_ms = ?,
                  step_count = ?,
                  completed_at = ?,
                  failure_json = ?,
                  output_summary_json = ?,
                  asset_uri = COALESCE(?, asset_uri)
            WHERE run_id = ?`
        )
        .bind(
          update.status || 'completed',
          Number(update.durationMs || 0),
          Number(update.stepCount || 0),
          completedAt,
          update.failure ? JSON.stringify(update.failure) : null,
          update.finalOutputSummary !== undefined ? JSON.stringify(update.finalOutputSummary) : null,
          update.assetUri || null,
          update.runId
        )
        .run();
      return { runId: update.runId, status: update.status || 'completed', completedAt };
    },

    async listWorkflowRunHistory({ sinceIso = '1970-01-01T00:00:00.000Z', limit = 50, status = null } = {}) {
      const boundedLimit = Math.max(1, Math.min(200, Number(limit || 50)));
      const stmt = status
        ? d1
            .prepare(
              `SELECT run_id, workflow_id, workflow_name, workflow_kind, workflow_revision,
                      status, duration_ms, step_count, started_at, completed_at,
                      failure_json, output_summary_json, asset_uri
                 FROM workflow_runs
                WHERE started_at >= ? AND status = ?
                ORDER BY started_at DESC
                LIMIT ?`
            )
            .bind(sinceIso, status, boundedLimit)
        : d1
            .prepare(
              `SELECT run_id, workflow_id, workflow_name, workflow_kind, workflow_revision,
                      status, duration_ms, step_count, started_at, completed_at,
                      failure_json, output_summary_json, asset_uri
                 FROM workflow_runs
                WHERE started_at >= ?
                ORDER BY started_at DESC
                LIMIT ?`
            )
            .bind(sinceIso, boundedLimit);

      const res = await stmt.all();
      return (res?.results || []).map((r) => ({
        runId: r.run_id,
        workflowId: r.workflow_id,
        workflowName: r.workflow_name,
        workflowKind: r.workflow_kind,
        workflowRevision: r.workflow_revision,
        status: r.status,
        durationMs: r.duration_ms,
        stepCount: r.step_count,
        startedAt: r.started_at,
        completedAt: r.completed_at,
        failure: safeJsonParse(r.failure_json, null),
        finalOutputSummary: safeJsonParse(r.output_summary_json, null),
        assetUri: r.asset_uri ?? null,
      }));
    },

    async upsertRemoteWorkerHeartbeat(worker) {
      const nowIso = worker?.lastHeartbeatAt || new Date().toISOString();
      await d1
        .prepare(
          `INSERT INTO remote_workers
            (worker_id, name, platform, status, capabilities_json, metadata_json, last_heartbeat_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(worker_id) DO UPDATE SET
             name = excluded.name,
             platform = excluded.platform,
             status = excluded.status,
             capabilities_json = excluded.capabilities_json,
             metadata_json = excluded.metadata_json,
             last_heartbeat_at = excluded.last_heartbeat_at,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
        )
        .bind(
          worker.workerId,
          worker.name || worker.workerId,
          worker.platform || 'linux',
          worker.status || 'online',
          JSON.stringify(worker.capabilities || []),
          JSON.stringify(worker.metadata || {}),
          nowIso
        )
        .run();
      return { workerId: worker.workerId, status: worker.status || 'online', lastHeartbeatAt: nowIso };
    },

    async listRemoteWorkers({ staleAfterSeconds = 90 } = {}) {
      const cutoffIso = new Date(Date.now() - Math.max(10, Number(staleAfterSeconds)) * 1000).toISOString();
      const res = await d1
        .prepare(
          `SELECT worker_id, name, platform, status, capabilities_json, metadata_json, last_heartbeat_at
             FROM remote_workers
            ORDER BY last_heartbeat_at DESC
            LIMIT 100`
        )
        .all();
      return (res?.results || []).map((r) => ({
        workerId: r.worker_id,
        name: r.name,
        platform: r.platform,
        status: r.last_heartbeat_at && r.last_heartbeat_at >= cutoffIso ? r.status : 'offline',
        capabilities: safeJsonParse(r.capabilities_json, []),
        metadata: safeJsonParse(r.metadata_json, {}),
        lastHeartbeatAt: r.last_heartbeat_at,
      }));
    },

    async cleanupExpiredRuns(nowIso = new Date().toISOString()) {
      const res = await d1
        .prepare(
          `DELETE FROM workflow_runs
            WHERE workflow_kind = 'temporary'
              AND expires_at IS NOT NULL
              AND expires_at <= ?`
        )
        .bind(nowIso)
        .run();
      return {
        deleted: Number(res?.meta?.changes || 0),
        cutoffIso: nowIso,
      };
    },
  };
}

export async function openD1HotStateStore(env) {
  if (!env?.ATAX_DB) {
    throw new D1HotStateError('Missing Cloudflare D1 binding ATAX_DB', 'D1_BINDING_MISSING', 500);
  }
  return createD1HotStateStore(env.ATAX_DB);
}
