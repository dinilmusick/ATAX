/**
 * Cloudflare D1 Hot-State RPC & REST Router for ATAX (_v1 parity).
 * Routes hot execution state (context records/cache, temporary workflows, runs,
 * dispatches, outbox, checkpoints) to atax-state D1 (ATAX_DB on TODADJP, $0 egress).
 * Auth, Vault, Brains, Goals, Capabilities, saved/task workflows stay on Supabase.
 */

import { addSecondsIso, clampInt, fromJson, handleD1ContextRpc, nowIso, toJson } from './d1-context-rpcs.mjs';
import { handleD1DispatchRpc, hydrateDispatchRow } from './d1-dispatch-rpcs.mjs';

export function isD1HotStateEnabled(env) {
  if (!env || !env.ATAX_DB || typeof env.ATAX_DB.prepare !== 'function') return false;
  const mode = String(env.ATAX_HOT_STATE_TRANSPORT || '').trim().toLowerCase();
  return mode === 'cloudflare-d1' || mode === 'd1' || mode === 'enabled' || mode === 'true';
}

function hydrateWorkflowCamel(row) {
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    ownerId: row.owner_subject,
    taskId: row.task_id ?? null,
    slug: row.slug ?? null,
    name: row.name,
    description: row.description ?? '',
    definition: fromJson(row.definition_json, {}),
    revision: Number(row.revision ?? 1),
    status: row.status,
    lastRunId: row.last_run_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at ?? null,
  };
}

function hydrateRunCamel(row) {
  if (!row) return null;
  return {
    id: row.id,
    workflowId: row.workflow_id,
    workflowRevision: Number(row.workflow_revision ?? 1),
    ownerId: row.owner_subject,
    status: row.status,
    nodeSummaries: fromJson(row.node_summaries_json, []),
    finalOutputSummary:
      row.final_output_summary_json == null ? null : fromJson(row.final_output_summary_json, null),
    failure: row.failure_json == null ? null : fromJson(row.failure_json, null),
    durationMs: Number(row.duration_ms ?? 0),
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at ?? null,
    expiresAt: row.expires_at ?? null,
  };
}

function hydrateRunSnake(row) {
  if (!row) return null;
  return {
    id: row.id,
    workflow_id: row.workflow_id,
    workflow_revision: Number(row.workflow_revision ?? 1),
    definition_snapshot: fromJson(row.definition_snapshot_json, {}),
    owner_subject: row.owner_subject,
    status: row.status,
    node_summaries: fromJson(row.node_summaries_json, []),
    final_output_summary:
      row.final_output_summary_json == null ? null : fromJson(row.final_output_summary_json, null),
    failure: row.failure_json == null ? null : fromJson(row.failure_json, null),
    duration_ms: Number(row.duration_ms ?? 0),
    correlation_id: row.correlation_id ?? null,
    idempotency_key: row.idempotency_key ?? null,
    inputs_snapshot: fromJson(row.inputs_snapshot_json, {}),
    budgets: fromJson(row.budgets_json, {}),
    admitted_at: row.admitted_at ?? null,
    execution_mode: row.execution_mode ?? 'event_driven',
    started_at: row.started_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at ?? null,
    expires_at: row.expires_at ?? null,
  };
}

function hydrateCheckpointCamel(row, includePayload = true) {
  if (!row) return null;
  const base = {
    id: row.id,
    workflowId: row.workflow_id,
    runId: row.run_id,
    nodeId: row.node_id,
    phase: row.phase,
    sizeBytes: Number(row.size_bytes ?? 0),
    truncated: Boolean(row.truncated),
    redacted: Boolean(row.redacted),
    capturedAt: row.captured_at,
  };
  if (includePayload) base.payload = fromJson(row.payload_json, null);
  return base;
}

export async function handleD1WorkflowRpc(db, fnName, args = {}) {
  const now = nowIso();
  switch (fnName) {
    case 'atax_mcp_workflow_record_upsert_v1': {
      const owner = String(args.owner_subject_in ?? '').trim();
      const p = args.payload && typeof args.payload === 'object' ? args.payload : {};
      const kind = String(p.kind || 'temporary').trim() || 'temporary';
      if (kind !== 'temporary') return undefined; // saved & task workflows remain on Supabase
      const id = String(p.id ?? '').trim();
      if (!owner) throw new Error('owner_subject_in is required');
      if (!id) throw new Error('workflow id is required');

      const existing = await db.prepare(`SELECT * FROM atax_capability_workflows WHERE id = ?`).bind(id).first();
      if (existing) {
        if (existing.owner_subject !== owner) throw new Error('Workflow owner authorization failed');
        if (existing.expires_at && existing.expires_at <= now) throw new Error('Temporary workflow has expired');
      }
      const expiresAt = p.expiresAt || addSecondsIso(now, 86400);
      const name = String(p.name || p.definition?.name || id).trim() || id;
      const desc = String(p.description ?? p.definition?.description ?? '');
      await db
        .prepare(
          `INSERT INTO atax_capability_workflows (
            id, kind, owner_subject, task_id, slug, name, description,
            definition_json, tags_json, revision, status, last_run_id,
            created_at, updated_at, expires_at
          ) VALUES (?, 'temporary', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            task_id = COALESCE(excluded.task_id, task_id),
            slug = COALESCE(excluded.slug, slug),
            name = excluded.name,
            description = excluded.description,
            definition_json = excluded.definition_json,
            revision = excluded.revision,
            status = excluded.status,
            last_run_id = COALESCE(excluded.last_run_id, last_run_id),
            updated_at = excluded.updated_at,
            expires_at = excluded.expires_at`,
        )
        .bind(
          id,
          owner,
          String(p.taskId || '').trim() || null,
          String(p.slug || '').trim() || null,
          name,
          desc,
          toJson(p.definition, '{}'),
          toJson(p.tags, '[]'),
          clampInt(p.revision, 1, 1, 100000),
          String(p.status || 'draft').trim() || 'draft',
          String(p.lastRunId || '').trim() || null,
          p.createdAt || now,
          p.updatedAt || now,
          expiresAt,
        )
        .run();
      const row = await db.prepare(`SELECT * FROM atax_capability_workflows WHERE id = ?`).bind(id).first();
      return hydrateWorkflowCamel(row);
    }

    case 'atax_mcp_workflow_record_get_v1': {
      const owner = String(args.owner_subject_in ?? '').trim();
      const wfId = String(args.workflow_id_in ?? '').trim();
      if (!owner) throw new Error('owner_subject_in is required');
      const row = await db
        .prepare(
          `SELECT * FROM atax_capability_workflows
           WHERE id = ? AND owner_subject = ? AND (kind <> 'temporary' OR expires_at IS NULL OR expires_at > ?)`,
        )
        .bind(wfId, owner, now)
        .first();
      if (!row) return undefined; // fall through to Supabase for saved/task workflows
      return hydrateWorkflowCamel(row);
    }

    case 'atax_mcp_workflow_history_list_v1': {
      if (args.kind_in !== 'temporary') return undefined; // let Supabase serve saved/task or mixed lists
      const owner = String(args.owner_subject_in ?? '').trim();
      const limit = clampInt(args.limit_in, 50, 1, 200);
      const res = await db
        .prepare(
          `SELECT * FROM atax_capability_workflows
           WHERE owner_subject = ? AND kind = 'temporary' AND (expires_at IS NULL OR expires_at > ?)
           ORDER BY updated_at DESC LIMIT ?`,
        )
        .bind(owner, now, limit)
        .all();
      return (res?.results || []).map((r) => {
        const w = hydrateWorkflowCamel(r);
        delete w.definition;
        return w;
      });
    }

    case 'atax_mcp_workflow_run_record_v1': {
      const owner = String(args.owner_subject_in ?? '').trim();
      const p = args.payload && typeof args.payload === 'object' ? args.payload : {};
      if (!owner) throw new Error('owner_subject_in is required');
      const runId = String(p.id || `r_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`);
      const wfId = String(p.workflowId || '');
      const wf = await db
        .prepare(`SELECT * FROM atax_capability_workflows WHERE id = ? AND owner_subject = ?`)
        .bind(wfId, owner)
        .first();
      const expiresAt = p.expiresAt || wf?.expires_at || addSecondsIso(now, 30 * 86400);
      await db
        .prepare(
          `INSERT INTO capability_workflow_runs (
            id, workflow_id, workflow_revision, definition_snapshot_json, owner_subject,
            status, node_summaries_json, final_output_summary_json, failure_json,
            duration_ms, started_at, updated_at, completed_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            status = excluded.status,
            node_summaries_json = excluded.node_summaries_json,
            final_output_summary_json = excluded.final_output_summary_json,
            failure_json = excluded.failure_json,
            duration_ms = excluded.duration_ms,
            updated_at = excluded.updated_at,
            completed_at = excluded.completed_at`,
        )
        .bind(
          runId,
          wfId,
          clampInt(p.workflowRevision, wf?.revision ?? 1, 1, 100000),
          toJson(p.definitionSnapshot, wf?.definition_json || '{}'),
          owner,
          String(p.status || 'completed'),
          toJson(p.nodeSummaries, '[]'),
          p.finalOutputSummary === undefined ? null : toJson(p.finalOutputSummary, 'null'),
          p.failure === undefined ? null : toJson(p.failure, 'null'),
          clampInt(p.durationMs, 0, 0, 86400000),
          p.startedAt || now,
          p.updatedAt || now,
          p.completedAt || null,
          expiresAt,
        )
        .run();
      if (wf) {
        await db
          .prepare(`UPDATE atax_capability_workflows SET status = ?, last_run_id = ?, updated_at = ? WHERE id = ?`)
          .bind(String(p.status || 'completed'), runId, now, wfId)
          .run();
      }
      const row = await db.prepare(`SELECT * FROM capability_workflow_runs WHERE id = ?`).bind(runId).first();
      return hydrateRunCamel(row);
    }

    case 'atax_mcp_workflow_runs_list_v1': {
      const owner = String(args.owner_subject_in ?? '').trim();
      const wfId = String(args.workflow_id_in ?? '').trim();
      const limit = clampInt(args.limit_in, 25, 1, 100);
      const res = await db
        .prepare(
          `SELECT * FROM capability_workflow_runs
           WHERE owner_subject = ? AND workflow_id = ? AND (expires_at IS NULL OR expires_at > ?)
           ORDER BY started_at DESC LIMIT ?`,
        )
        .bind(owner, wfId, now, limit)
        .all();
      return (res?.results || []).map(hydrateRunCamel);
    }

    case 'atax_mcp_workflow_checkpoint_put_v1': {
      const owner = String(args.owner_subject_in ?? '').trim();
      const p = args.payload && typeof args.payload === 'object' ? args.payload : {};
      if (!owner) throw new Error('owner_subject_in is required');
      const id = String(p.id || `chk_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`);
      const payloadJson = toJson(p.payload, 'null');
      const expiresAt = p.expiresAt || addSecondsIso(now, 7 * 86400);
      await db
        .prepare(
          `INSERT INTO capability_workflow_checkpoints (
            id, workflow_id, run_id, owner_subject, node_id, phase,
            payload_json, size_bytes, truncated, redacted, captured_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(workflow_id, run_id, node_id, phase) DO UPDATE SET
            payload_json = excluded.payload_json,
            size_bytes = excluded.size_bytes,
            truncated = excluded.truncated,
            redacted = excluded.redacted,
            captured_at = excluded.captured_at`,
        )
        .bind(
          id,
          String(p.workflowId || ''),
          String(p.runId || ''),
          owner,
          String(p.nodeId || ''),
          String(p.phase || 'output'),
          payloadJson,
          clampInt(p.sizeBytes, payloadJson.length, 0, 10_000_000),
          p.truncated ? 1 : 0,
          p.redacted ? 1 : 0,
          p.capturedAt || now,
          expiresAt,
        )
        .run();
      const row = await db
        .prepare(
          `SELECT * FROM capability_workflow_checkpoints WHERE workflow_id = ? AND run_id = ? AND node_id = ? AND phase = ?`,
        )
        .bind(String(p.workflowId || ''), String(p.runId || ''), String(p.nodeId || ''), String(p.phase || 'output'))
        .first();
      return hydrateCheckpointCamel(row, false);
    }

    case 'atax_mcp_workflow_checkpoint_get_v1': {
      const owner = String(args.owner_subject_in ?? '').trim();
      if (!owner) throw new Error('owner_subject_in is required');
      const row = await db
        .prepare(
          `SELECT * FROM capability_workflow_checkpoints
           WHERE owner_subject = ? AND workflow_id = ? AND run_id = ? AND node_id = ? AND phase = ?
             AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .bind(
          owner,
          String(args.workflow_id_in || ''),
          String(args.run_id_in || ''),
          String(args.node_id_in || ''),
          String(args.phase_in || ''),
          now,
        )
        .first();
      return row ? hydrateCheckpointCamel(row, true) : null;
    }

    case 'atax_mcp_workflow_cleanup_expired_v1': {
      const owner = args.owner_subject_in ? String(args.owner_subject_in).trim() : null;
      const wRes = owner
        ? await db
            .prepare(
              `DELETE FROM atax_capability_workflows WHERE kind = 'temporary' AND expires_at IS NOT NULL AND expires_at <= ? AND owner_subject = ?`,
            )
            .bind(now, owner)
            .run()
        : await db
            .prepare(
              `DELETE FROM atax_capability_workflows WHERE kind = 'temporary' AND expires_at IS NOT NULL AND expires_at <= ?`,
            )
            .bind(now)
            .run();
      await db
        .prepare(`DELETE FROM capability_workflow_runs WHERE expires_at IS NOT NULL AND expires_at <= ?`)
        .bind(now)
        .run();
      await db
        .prepare(`DELETE FROM capability_workflow_checkpoints WHERE expires_at IS NOT NULL AND expires_at <= ?`)
        .bind(now)
        .run();
      return { deletedWorkflows: Number(wRes?.meta?.changes ?? 0), cleanedAt: now };
    }

    case 'atax_mcp_workflow_runs_reconcile_stale_v1': {
      const staleSecs = clampInt(args.stale_after_seconds_in, 300, 30, 86400);
      const cutoff = addSecondsIso(now, -staleSecs);
      const clauses = [`status IN ('queued', 'admitted', 'running')`, `updated_at < ?`];
      const binds = [now, now, cutoff];
      if (args.owner_subject_in) {
        clauses.push(`owner_subject = ?`);
        binds.push(String(args.owner_subject_in).trim());
      }
      const res = await db
        .prepare(
          `UPDATE capability_workflow_runs
           SET status = 'failed', completed_at = ?, updated_at = ?
           WHERE ${clauses.join(' AND ')}`,
        )
        .bind(...binds)
        .run();
      return { reconciledCount: Number(res?.meta?.changes ?? 0), reconciledAt: now };
    }

    case 'atax_mcp_workflow_admit_v1': {
      const owner = String(args.owner_subject_in ?? '').trim();
      const p = args.payload && typeof args.payload === 'object' ? args.payload : {};
      if (!owner) throw new Error('owner authorization required');
      const runId = String(p.runId ?? '').trim();
      const wfId = String(p.workflowId ?? '').trim();
      if (!runId || !wfId) throw new Error('runId and workflowId are required for durable admission');
      const wfRev = clampInt(p.workflowRevision, 1, 1, 100000);
      const corrId = String(p.correlationId ?? '').trim() || null;
      const idemKey = String(p.idempotencyKey ?? '').trim() || null;

      if (idemKey) {
        const existing = await db
          .prepare(
            `SELECT * FROM capability_workflow_runs WHERE owner_subject = ? AND workflow_id = ? AND idempotency_key = ? LIMIT 1`,
          )
          .bind(owner, wfId, idemKey)
          .first();
        if (existing) {
          return {
            admitted: true,
            idempotentReplay: true,
            runId: existing.id,
            workflowId: existing.workflow_id,
            workflowRevision: Number(existing.workflow_revision ?? 1),
            correlationId: existing.correlation_id ?? null,
            idempotencyKey: existing.idempotency_key ?? null,
            status: existing.status,
            admittedAt: existing.admitted_at,
          };
        }
      }

      const status = String(p.status || 'admitted').trim() || 'admitted';
      await db
        .prepare(
          `INSERT OR IGNORE INTO capability_workflow_runs (
            id, workflow_id, workflow_revision, definition_snapshot_json, owner_subject,
            status, node_summaries_json, correlation_id, idempotency_key,
            inputs_snapshot_json, budgets_json, admitted_at, execution_mode,
            started_at, updated_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          runId,
          wfId,
          wfRev,
          toJson(p.definitionSnapshot, '{}'),
          owner,
          status,
          corrId,
          idemKey,
          toJson(p.inputsSnapshot, '{}'),
          toJson(p.budgets, '{}'),
          now,
          String(p.executionMode || 'event_driven').trim() || 'event_driven',
          now,
          now,
          p.expiresAt || null,
        )
        .run();

      let dispatchesCreated = 0;
      if (Array.isArray(p.dispatches)) {
        for (const d of p.dispatches) {
          const dId = String(d.dispatchId || '');
          await db
            .prepare(
              `INSERT OR IGNORE INTO workflow_node_dispatches (
                id, dispatch_id, workflow_id, run_id, node_id, owner_subject, attempt,
                idempotency_key, logical_key, target_class, target_worker_id, status,
                fencing_token, envelope_json, fmrl_correlation_id, fmrl_depth,
                gravity_profile_id, selected_provider, selected_account,
                selected_resource_id, execution_evidence_json, cancel_requested,
                created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
            )
            .bind(
              dId,
              dId,
              wfId,
              runId,
              String(d.nodeId || ''),
              owner,
              clampInt(d.attempt, 1, 1, 100),
              String(d.idempotencyKey || `${runId}:${d.nodeId || ''}:1`),
              String(d.logicalKey || `${runId}:${d.nodeId || ''}`),
              String(d.targetClass || 'remote_device'),
              String(d.targetWorkerId || '').trim() || null,
              clampInt(d.fencingToken, 1, 1, 1_000_000),
              toJson(d.envelope, '{}'),
              String(d.fmrlCorrelationId || '').trim() || null,
              clampInt(d.fmrlDepth, 0, 0, 100),
              String(d.gravityProfileId || '').trim() || null,
              String(d.selectedProvider || '').trim() || null,
              String(d.selectedAccount || '').trim() || null,
              String(d.selectedResourceId || '').trim() || null,
              toJson(d.executionEvidence, '[]'),
              now,
              now,
            )
            .run();
          dispatchesCreated += 1;
        }
      }

      let outboxEventsCreated = 0;
      if (Array.isArray(p.outboxEvents)) {
        for (const ev of p.outboxEvents) {
          await db
            .prepare(
              `INSERT OR IGNORE INTO workflow_event_outbox (
                event_id, owner_subject, event_type, workflow_id, run_id, dispatch_id,
                node_id, target_class, gravity_profile_id, correlation_id,
                idempotency_key, status, delivery_attempts, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`,
            )
            .bind(
              String(ev.eventId || ''),
              owner,
              String(ev.eventType || ''),
              wfId,
              runId,
              String(ev.dispatchId || '').trim() || null,
              String(ev.nodeId || '').trim() || null,
              String(ev.targetClass || '').trim() || null,
              String(ev.gravityProfileId || '').trim() || null,
              corrId,
              String(ev.idempotencyKey || `${runId}:${ev.eventType || ''}:${ev.dispatchId || ''}`),
              now,
            )
            .run();
          outboxEventsCreated += 1;
        }
      }

      return {
        admitted: true,
        idempotentReplay: false,
        runId,
        workflowId: wfId,
        workflowRevision: wfRev,
        correlationId: corrId,
        idempotencyKey: idemKey,
        status,
        dispatchesCreated,
        outboxEventsCreated,
        admittedAt: now,
      };
    }

    default:
      return undefined;
  }
}

export async function handleD1HotRpc(db, fnName, args = {}) {
  const ctx = await handleD1ContextRpc(db, fnName, args);
  if (ctx !== undefined) return ctx;
  const disp = await handleD1DispatchRpc(db, fnName, args);
  if (disp !== undefined) return disp;
  return handleD1WorkflowRpc(db, fnName, args);
}

const HOT_REST_TABLES = {
  capability_workflow_runs: { hydrate: hydrateRunSnake, defaultOrder: 'started_at DESC' },
  workflow_node_dispatches: { hydrate: hydrateDispatchRow, defaultOrder: 'created_at ASC' },
};

const SAFE_COL_RE = /^[a-z_][a-z0-9_]*$/;

async function tryHandleD1Rest(db, rawPath, method, body) {
  const cleaned = String(rawPath || '').replace(/^\/+/, '');
  const [table, qs = ''] = cleaned.split('?');
  const spec = HOT_REST_TABLES[table];
  if (!spec) return undefined;
  const params = new URLSearchParams(qs);
  const clauses = [];
  const binds = [];
  let limit = 100;
  let orderBy = spec.defaultOrder;
  for (const [key, val] of params.entries()) {
    if (key === 'select') continue;
    if (key === 'limit') {
      limit = clampInt(val, 100, 1, 500);
      continue;
    }
    if (key === 'order') {
      const [col, dir] = val.split('.');
      if (SAFE_COL_RE.test(col)) {
        orderBy = `${col} ${String(dir || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC'}`;
      }
      continue;
    }
    if (!SAFE_COL_RE.test(key)) return undefined;
    if (val.startsWith('eq.')) {
      clauses.push(`${key} = ?`);
      binds.push(val.slice(3));
    } else if (val.startsWith('gte.')) {
      clauses.push(`${key} >= ?`);
      binds.push(val.slice(4));
    } else if (val.startsWith('lte.')) {
      clauses.push(`${key} <= ?`);
      binds.push(val.slice(4));
    } else {
      return undefined;
    }
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  if (method === 'GET') {
    const res = await db
      .prepare(`SELECT * FROM ${table} ${where} ORDER BY ${orderBy} LIMIT ?`)
      .bind(...binds, limit)
      .all();
    return (res?.results || []).map(spec.hydrate);
  }
  if (method === 'PATCH' && table === 'capability_workflow_runs' && clauses.length > 0 && body && typeof body === 'object') {
    const jsonColMap = {
      node_summaries: 'node_summaries_json',
      final_output_summary: 'final_output_summary_json',
      failure: 'failure_json',
      definition_snapshot: 'definition_snapshot_json',
      inputs_snapshot: 'inputs_snapshot_json',
      budgets: 'budgets_json',
    };
    const sets = [];
    const setBinds = [];
    for (const [k, v] of Object.entries(body)) {
      const col = jsonColMap[k] || k;
      if (!SAFE_COL_RE.test(col)) return undefined;
      sets.push(`${col} = ?`);
      setBinds.push(jsonColMap[k] ? (v === null ? null : toJson(v, 'null')) : v);
    }
    if (!sets.length) return [];
    await db
      .prepare(`UPDATE ${table} SET ${sets.join(', ')} ${where}`)
      .bind(...setBinds, ...binds)
      .run();
    const res = await db.prepare(`SELECT * FROM ${table} ${where}`).bind(...binds).all();
    return (res?.results || []).map(spec.hydrate);
  }
  return undefined;
}

export function wrapLedgerWithD1HotState(db, baseLedger) {
  if (!db || !baseLedger) return baseLedger;
  return {
    ...baseLedger,
    hotStateTransport: 'cloudflare-d1',
    async rpc(fnName, args = {}) {
      const handled = await handleD1HotRpc(db, fnName, args);
      if (handled !== undefined) return handled;
      return baseLedger.rpc(fnName, args);
    },
    async request(path, options = {}) {
      const method = String(options?.method || 'GET').toUpperCase();
      const body = typeof options?.body === 'string' ? fromJson(options.body, {}) : options?.body;
      const rpcMatch = /^\/?rpc\/([a-zA-Z0-9_]+)/.exec(String(path || ''));
      if (method === 'POST' && rpcMatch) {
        const handled = await handleD1HotRpc(db, rpcMatch[1], body || {});
        if (handled !== undefined) return handled;
      }
      if (method === 'GET' || method === 'PATCH') {
        const restHandled = await tryHandleD1Rest(db, path, method, body);
        if (restHandled !== undefined) return restHandled;
      }
      return baseLedger.request(path, options);
    },
  };
}
