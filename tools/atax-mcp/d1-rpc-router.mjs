/**
 * Cloudflare D1 Hot-State RPC & REST Router for ATAX.
 * Intercepts high-frequency hot execution RPCs and table reads on atax-state D1
 * (ATAX_DB on TODADJP, $0 egress), while leaving Auth, Vault, Brains, Goals,
 * Capabilities, and saved/task workflows on Supabase.
 */

import {
  fromJson,
  handleD1ContextRpc,
  nowIso,
  parsePositiveInt,
  toJson,
} from './d1-context-rpcs.mjs';
import {
  handleD1DispatchRpc,
  hydrateDispatchRow,
} from './d1-dispatch-rpcs.mjs';

export function isD1HotStateEnabled(env) {
  if (!env || !env.ATAX_DB || typeof env.ATAX_DB.prepare !== 'function') {
    return false;
  }
  const mode = String(env.ATAX_HOT_STATE_TRANSPORT || '').trim().toLowerCase();
  return mode === 'cloudflare-d1' || mode === 'd1' || mode === 'enabled' || mode === 'true';
}

function hydrateWorkflowRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    owner_subject: row.owner_subject,
    task_id: row.task_id ?? null,
    slug: row.slug ?? null,
    name: row.name,
    description: row.description ?? '',
    definition: fromJson(row.definition_json, {}),
    tags: fromJson(row.tags_json, []),
    revision: Number(row.revision ?? 1),
    status: row.status,
    last_run_id: row.last_run_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    expires_at: row.expires_at ?? null,
  };
}

function hydrateRunRow(row) {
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

function hydrateCheckpointRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    workflow_id: row.workflow_id,
    run_id: row.run_id,
    owner_subject: row.owner_subject,
    node_id: row.node_id,
    phase: row.phase,
    payload: fromJson(row.payload_json, null),
    size_bytes: Number(row.size_bytes ?? 0),
    truncated: Boolean(row.truncated),
    redacted: Boolean(row.redacted),
    captured_at: row.captured_at,
    expires_at: row.expires_at ?? null,
  };
}

export async function handleD1WorkflowRpc(db, fnName, args = {}) {
  const now = nowIso(args.p_now);
  switch (fnName) {
    case 'atax_mcp_workflow_record_upsert': {
      const kind = String(args.p_kind || 'temporary');
      if (kind !== 'temporary') return undefined; // saved/task workflows stay on Supabase
      const id = String(args.p_id || `w_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`);
      await db
        .prepare(
          `INSERT INTO atax_capability_workflows (
            id, kind, owner_subject, task_id, slug, name, description,
            definition_json, tags_json, revision, status, last_run_id,
            created_at, updated_at, expires_at
          ) VALUES (?, 'temporary', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            description = excluded.description,
            definition_json = excluded.definition_json,
            tags_json = excluded.tags_json,
            revision = excluded.revision,
            status = excluded.status,
            last_run_id = COALESCE(excluded.last_run_id, last_run_id),
            updated_at = excluded.updated_at,
            expires_at = excluded.expires_at`,
        )
        .bind(
          id,
          String(args.p_owner_subject || ''),
          args.p_task_id ?? null,
          args.p_slug ?? null,
          String(args.p_name || 'Untitled Workflow'),
          String(args.p_description || ''),
          toJson(args.p_definition, '{}'),
          toJson(args.p_tags, '[]'),
          parsePositiveInt(args.p_revision, 1, 1, 100000),
          String(args.p_status || 'active'),
          args.p_last_run_id ?? null,
          now,
          now,
          args.p_expires_at ?? new Date(Date.now() + 24 * 3600_000).toISOString(),
        )
        .run();
      const row = await db
        .prepare(`SELECT * FROM atax_capability_workflows WHERE id = ?`)
        .bind(id)
        .first();
      return row ? [hydrateWorkflowRow(row)] : [];
    }

    case 'atax_mcp_workflow_record_get': {
      const id = String(args.p_id || args.p_workflow_id || '');
      const owner = args.p_owner_subject ? String(args.p_owner_subject) : null;
      const row = owner
        ? await db
            .prepare(`SELECT * FROM atax_capability_workflows WHERE id = ? AND owner_subject = ?`)
            .bind(id, owner)
            .first()
        : await db.prepare(`SELECT * FROM atax_capability_workflows WHERE id = ?`).bind(id).first();
      if (!row) return undefined; // fall through to Supabase for saved/task workflows
      return [hydrateWorkflowRow(row)];
    }

    case 'atax_mcp_workflow_record_list': {
      if (String(args.p_kind || '') !== 'temporary') return undefined;
      const limit = parsePositiveInt(args.p_limit, 50, 1, 500);
      const clauses = [`kind = 'temporary'`];
      const binds = [];
      if (args.p_owner_subject) {
        clauses.push(`owner_subject = ?`);
        binds.push(String(args.p_owner_subject));
      }
      binds.push(limit);
      const res = await db
        .prepare(
          `SELECT * FROM atax_capability_workflows WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`,
        )
        .bind(...binds)
        .all();
      return (res?.results || []).map(hydrateWorkflowRow);
    }

    case 'atax_mcp_workflow_record_delete': {
      const id = String(args.p_id || args.p_workflow_id || '');
      const res = await db
        .prepare(`DELETE FROM atax_capability_workflows WHERE id = ?`)
        .bind(id)
        .run();
      if (Number(res?.meta?.changes ?? 0) > 0) return [{ deleted: true, id }];
      return undefined; // fall through to Supabase for saved/task workflows
    }

    case 'atax_mcp_workflow_run_insert': {
      const id = String(args.p_id || args.p_run_id || `r_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`);
      const owner = String(args.p_owner_subject || '');
      const wfId = String(args.p_workflow_id || '');
      const idemKey = args.p_idempotency_key ?? null;
      if (idemKey) {
        const existing = await db
          .prepare(
            `SELECT * FROM capability_workflow_runs WHERE owner_subject = ? AND workflow_id = ? AND idempotency_key = ?`,
          )
          .bind(owner, wfId, String(idemKey))
          .first();
        if (existing) return [hydrateRunRow(existing)];
      }
      await db
        .prepare(
          `INSERT INTO capability_workflow_runs (
            id, workflow_id, workflow_revision, definition_snapshot_json, owner_subject,
            status, node_summaries_json, final_output_summary_json, failure_json,
            duration_ms, correlation_id, idempotency_key, inputs_snapshot_json,
            budgets_json, admitted_at, execution_mode, started_at, updated_at,
            completed_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          wfId,
          parsePositiveInt(args.p_workflow_revision, 1, 1, 100000),
          toJson(args.p_definition_snapshot, '{}'),
          owner,
          String(args.p_status || 'admitted'),
          toJson(args.p_node_summaries, '[]'),
          args.p_final_output_summary === undefined ? null : toJson(args.p_final_output_summary, 'null'),
          args.p_failure === undefined ? null : toJson(args.p_failure, 'null'),
          Number(args.p_duration_ms ?? 0),
          args.p_correlation_id ?? id,
          idemKey,
          toJson(args.p_inputs_snapshot, '{}'),
          toJson(args.p_budgets, '{}'),
          args.p_admitted_at ?? now,
          String(args.p_execution_mode || 'event_driven'),
          args.p_started_at ?? now,
          now,
          args.p_completed_at ?? null,
          args.p_expires_at ?? new Date(Date.now() + 30 * 86400_000).toISOString(),
        )
        .run();
      const row = await db.prepare(`SELECT * FROM capability_workflow_runs WHERE id = ?`).bind(id).first();
      return row ? [hydrateRunRow(row)] : [];
    }

    case 'atax_mcp_workflow_run_update': {
      const id = String(args.p_id || args.p_run_id || '');
      const sets = [`updated_at = ?`];
      const binds = [now];
      if (args.p_status !== undefined) {
        sets.push(`status = ?`);
        binds.push(String(args.p_status));
      }
      if (args.p_node_summaries !== undefined) {
        sets.push(`node_summaries_json = ?`);
        binds.push(toJson(args.p_node_summaries, '[]'));
      }
      if (args.p_final_output_summary !== undefined) {
        sets.push(`final_output_summary_json = ?`);
        binds.push(args.p_final_output_summary === null ? null : toJson(args.p_final_output_summary, 'null'));
      }
      if (args.p_failure !== undefined) {
        sets.push(`failure_json = ?`);
        binds.push(args.p_failure === null ? null : toJson(args.p_failure, 'null'));
      }
      if (args.p_duration_ms !== undefined) {
        sets.push(`duration_ms = ?`);
        binds.push(Number(args.p_duration_ms ?? 0));
      }
      if (args.p_completed_at !== undefined) {
        sets.push(`completed_at = ?`);
        binds.push(args.p_completed_at);
      }
      binds.push(id);
      await db
        .prepare(`UPDATE capability_workflow_runs SET ${sets.join(', ')} WHERE id = ?`)
        .bind(...binds)
        .run();
      const row = await db.prepare(`SELECT * FROM capability_workflow_runs WHERE id = ?`).bind(id).first();
      return row ? [hydrateRunRow(row)] : [];
    }

    case 'atax_mcp_workflow_run_get': {
      const id = String(args.p_id || args.p_run_id || '');
      const owner = args.p_owner_subject ? String(args.p_owner_subject) : null;
      const row = owner
        ? await db
            .prepare(`SELECT * FROM capability_workflow_runs WHERE id = ? AND owner_subject = ?`)
            .bind(id, owner)
            .first()
        : await db.prepare(`SELECT * FROM capability_workflow_runs WHERE id = ?`).bind(id).first();
      if (!row) return undefined; // fall through to Supabase for pre-cutover runs
      return [hydrateRunRow(row)];
    }

    case 'atax_mcp_workflow_run_list': {
      const limit = parsePositiveInt(args.p_limit, 100, 1, 500);
      const clauses = [];
      const binds = [];
      if (args.p_owner_subject) {
        clauses.push(`owner_subject = ?`);
        binds.push(String(args.p_owner_subject));
      }
      if (args.p_workflow_id) {
        clauses.push(`workflow_id = ?`);
        binds.push(String(args.p_workflow_id));
      }
      if (args.p_status) {
        clauses.push(`status = ?`);
        binds.push(String(args.p_status));
      }
      if (args.p_since) {
        clauses.push(`started_at >= ?`);
        binds.push(String(args.p_since));
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      binds.push(limit);
      const res = await db
        .prepare(`SELECT * FROM capability_workflow_runs ${where} ORDER BY started_at DESC LIMIT ?`)
        .bind(...binds)
        .all();
      return (res?.results || []).map(hydrateRunRow);
    }

    case 'atax_mcp_workflow_checkpoint_upsert': {
      const id = String(args.p_id || `chk_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`);
      const payloadJson = toJson(args.p_payload, 'null');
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
            captured_at = excluded.captured_at,
            expires_at = excluded.expires_at`,
        )
        .bind(
          id,
          String(args.p_workflow_id || ''),
          String(args.p_run_id || ''),
          String(args.p_owner_subject || ''),
          String(args.p_node_id || ''),
          String(args.p_phase || 'output'),
          payloadJson,
          Number(args.p_size_bytes ?? payloadJson.length),
          args.p_truncated ? 1 : 0,
          args.p_redacted ? 1 : 0,
          now,
          args.p_expires_at ?? new Date(Date.now() + 7 * 86400_000).toISOString(),
        )
        .run();
      const row = await db
        .prepare(
          `SELECT * FROM capability_workflow_checkpoints WHERE workflow_id = ? AND run_id = ? AND node_id = ? AND phase = ?`,
        )
        .bind(
          String(args.p_workflow_id || ''),
          String(args.p_run_id || ''),
          String(args.p_node_id || ''),
          String(args.p_phase || 'output'),
        )
        .first();
      return row ? [hydrateCheckpointRow(row)] : [];
    }

    case 'atax_mcp_workflow_checkpoint_list': {
      const limit = parsePositiveInt(args.p_limit, 200, 1, 1000);
      const clauses = [];
      const binds = [];
      if (args.p_owner_subject) {
        clauses.push(`owner_subject = ?`);
        binds.push(String(args.p_owner_subject));
      }
      if (args.p_workflow_id) {
        clauses.push(`workflow_id = ?`);
        binds.push(String(args.p_workflow_id));
      }
      if (args.p_run_id) {
        clauses.push(`run_id = ?`);
        binds.push(String(args.p_run_id));
      }
      if (args.p_node_id) {
        clauses.push(`node_id = ?`);
        binds.push(String(args.p_node_id));
      }
      if (args.p_phase) {
        clauses.push(`phase = ?`);
        binds.push(String(args.p_phase));
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      binds.push(limit);
      const res = await db
        .prepare(`SELECT * FROM capability_workflow_checkpoints ${where} ORDER BY captured_at ASC LIMIT ?`)
        .bind(...binds)
        .all();
      return (res?.results || []).map(hydrateCheckpointRow);
    }

    case 'atax_mcp_workflow_cleanup_expired': {
      const limit = parsePositiveInt(args.p_limit, 500, 1, 5000);
      const wRes = await db
        .prepare(
          `DELETE FROM atax_capability_workflows WHERE id IN (
            SELECT id FROM atax_capability_workflows WHERE kind = 'temporary' AND expires_at IS NOT NULL AND expires_at <= ? LIMIT ?
          )`,
        )
        .bind(now, limit)
        .run();
      const rRes = await db
        .prepare(
          `DELETE FROM capability_workflow_runs WHERE id IN (
            SELECT id FROM capability_workflow_runs WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT ?
          )`,
        )
        .bind(now, limit)
        .run();
      const cRes = await db
        .prepare(
          `DELETE FROM capability_workflow_checkpoints WHERE id IN (
            SELECT id FROM capability_workflow_checkpoints WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT ?
          )`,
        )
        .bind(now, limit)
        .run();
      return [
        {
          deleted_workflows: Number(wRes?.meta?.changes ?? 0),
          deleted_runs: Number(rRes?.meta?.changes ?? 0),
          deleted_checkpoints: Number(cRes?.meta?.changes ?? 0),
        },
      ];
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
  capability_workflow_runs: { hydrate: hydrateRunRow, defaultOrder: 'started_at DESC' },
  workflow_node_dispatches: { hydrate: hydrateDispatchRow, defaultOrder: 'created_at ASC' },
  capability_workflow_checkpoints: { hydrate: hydrateCheckpointRow, defaultOrder: 'captured_at ASC' },
};

const SAFE_COL_RE = /^[a-z_][a-z0-9_]*$/;

async function tryHandleD1RestGet(db, rawPath) {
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
      limit = parsePositiveInt(val, 100, 1, 500);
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
  binds.push(limit);
  const res = await db
    .prepare(`SELECT * FROM ${table} ${where} ORDER BY ${orderBy} LIMIT ?`)
    .bind(...binds)
    .all();
  return (res?.results || []).map(spec.hydrate);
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
      const rpcMatch = /^\/?rpc\/([a-zA-Z0-9_]+)/.exec(String(path || ''));
      if (method === 'POST' && rpcMatch) {
        const body =
          typeof options.body === 'string'
            ? fromJson(options.body, {})
            : options.body || {};
        const handled = await handleD1HotRpc(db, rpcMatch[1], body);
        if (handled !== undefined) return handled;
      }
      if (method === 'GET') {
        const restHandled = await tryHandleD1RestGet(db, path);
        if (restHandled !== undefined) return restHandled;
      }
      return baseLedger.request(path, options);
    },
  };
}
