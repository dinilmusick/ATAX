/**
 * Cloudflare D1 implementations of ATAX workflow node dispatch & event outbox RPCs.
 * Targets atax-state D1 (ATAX_DB binding).
 */

import { fromJson, nowIso, parsePositiveInt, toJson } from './d1-context-rpcs.mjs';

export function hydrateDispatchRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    dispatch_id: row.dispatch_id,
    workflow_id: row.workflow_id,
    run_id: row.run_id,
    node_id: row.node_id,
    owner_subject: row.owner_subject,
    attempt: Number(row.attempt ?? 1),
    idempotency_key: row.idempotency_key,
    logical_key: row.logical_key,
    target_class: row.target_class,
    target_worker_id: row.target_worker_id ?? null,
    status: row.status,
    fencing_token: Number(row.fencing_token ?? 1),
    lease_expires_at: row.lease_expires_at ?? null,
    envelope: fromJson(row.envelope_json, {}),
    receipt: row.receipt_json == null ? null : fromJson(row.receipt_json, null),
    fmrl_correlation_id: row.fmrl_correlation_id ?? null,
    fmrl_depth: Number(row.fmrl_depth ?? 0),
    gravity_profile_id: row.gravity_profile_id ?? null,
    selected_provider: row.selected_provider ?? null,
    selected_account: row.selected_account ?? null,
    selected_resource_id: row.selected_resource_id ?? null,
    execution_evidence: fromJson(row.execution_evidence_json, []),
    cancel_requested: Boolean(row.cancel_requested),
    cancel_reason: row.cancel_reason ?? null,
    error_code: row.error_code ?? null,
    error_message: row.error_message ?? null,
    accepted_at: row.accepted_at ?? null,
    heartbeat_at: row.heartbeat_at ?? null,
    completed_at: row.completed_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function hydrateOutboxRow(row) {
  if (!row) return null;
  return {
    event_id: row.event_id,
    owner_subject: row.owner_subject,
    event_type: row.event_type,
    workflow_id: row.workflow_id,
    run_id: row.run_id,
    dispatch_id: row.dispatch_id ?? null,
    node_id: row.node_id ?? null,
    target_class: row.target_class ?? null,
    gravity_profile_id: row.gravity_profile_id ?? null,
    correlation_id: row.correlation_id ?? null,
    idempotency_key: row.idempotency_key,
    status: row.status,
    claimed_by: row.claimed_by ?? null,
    lease_expires_at: row.lease_expires_at ?? null,
    delivery_attempts: Number(row.delivery_attempts ?? 0),
    created_at: row.created_at,
    processed_at: row.processed_at ?? null,
  };
}

function addSecondsIso(baseIso, seconds) {
  const ms = Date.parse(baseIso) || Date.now();
  return new Date(ms + parsePositiveInt(seconds, 60, 1, 86400) * 1000).toISOString();
}

export async function handleD1DispatchRpc(db, fnName, args = {}) {
  const now = nowIso(args.p_now);
  switch (fnName) {
    case 'atax_mcp_workflow_dispatch_insert': {
      const id = String(args.p_id || args.p_dispatch_id || crypto.randomUUID());
      const dispatchId = String(args.p_dispatch_id || id);
      const idempotencyKey = String(args.p_idempotency_key || `${args.p_run_id}:${args.p_node_id}:${args.p_attempt ?? 1}`);
      const existing = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE idempotency_key = ?`)
        .bind(idempotencyKey)
        .first();
      if (existing) return [hydrateDispatchRow(existing)];
      const logicalKey = String(args.p_logical_key || `${args.p_run_id}:${args.p_node_id}`);
      await db
        .prepare(
          `INSERT INTO workflow_node_dispatches (
            id, dispatch_id, workflow_id, run_id, node_id, owner_subject, attempt,
            idempotency_key, logical_key, target_class, target_worker_id, status,
            fencing_token, lease_expires_at, envelope_json, receipt_json,
            fmrl_correlation_id, fmrl_depth, gravity_profile_id,
            selected_provider, selected_account, selected_resource_id,
            execution_evidence_json, cancel_requested, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL, ?, ?, ?, ?, ?, ?, '[]', 0, ?, ?)`,
        )
        .bind(
          id,
          dispatchId,
          String(args.p_workflow_id || ''),
          String(args.p_run_id || ''),
          String(args.p_node_id || ''),
          String(args.p_owner_subject || ''),
          parsePositiveInt(args.p_attempt, 1, 1, 100),
          idempotencyKey,
          logicalKey,
          String(args.p_target_class || 'cloud_remote'),
          args.p_target_worker_id ?? null,
          String(args.p_status || 'pending'),
          args.p_lease_expires_at ?? null,
          toJson(args.p_envelope, '{}'),
          args.p_fmrl_correlation_id ?? null,
          Number(args.p_fmrl_depth ?? 0),
          args.p_gravity_profile_id ?? null,
          args.p_selected_provider ?? null,
          args.p_selected_account ?? null,
          args.p_selected_resource_id ?? null,
          now,
          now,
        )
        .run();
      const row = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
        .bind(dispatchId)
        .first();
      return row ? [hydrateDispatchRow(row)] : [];
    }

    case 'atax_mcp_workflow_dispatch_poll': {
      const limit = parsePositiveInt(args.p_limit, 20, 1, 200);
      const clauses = [`status = 'pending'`, `cancel_requested = 0`];
      const binds = [];
      if (args.p_owner_subject) {
        clauses.push(`owner_subject = ?`);
        binds.push(String(args.p_owner_subject));
      }
      if (args.p_target_class) {
        clauses.push(`target_class = ?`);
        binds.push(String(args.p_target_class));
      }
      if (args.p_target_worker_id) {
        clauses.push(`(target_worker_id IS NULL OR target_worker_id = ?)`);
        binds.push(String(args.p_target_worker_id));
      }
      binds.push(limit);
      const res = await db
        .prepare(
          `SELECT * FROM workflow_node_dispatches WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC LIMIT ?`,
        )
        .bind(...binds)
        .all();
      return (res?.results || []).map(hydrateDispatchRow);
    }

    case 'atax_mcp_workflow_dispatch_accept': {
      const dispatchId = String(args.p_dispatch_id || '');
      const workerId = args.p_worker_id ?? args.p_target_worker_id ?? null;
      const leaseUntil = addSecondsIso(now, args.p_lease_seconds ?? 60);
      await db
        .prepare(
          `UPDATE workflow_node_dispatches
           SET status = 'running',
               target_worker_id = COALESCE(?, target_worker_id),
               fencing_token = fencing_token + 1,
               accepted_at = COALESCE(accepted_at, ?),
               heartbeat_at = ?,
               lease_expires_at = ?,
               updated_at = ?
           WHERE dispatch_id = ? AND status IN ('pending', 'queued')`,
        )
        .bind(workerId, now, now, leaseUntil, now, dispatchId)
        .run();
      const row = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
        .bind(dispatchId)
        .first();
      return row ? [hydrateDispatchRow(row)] : [];
    }

    case 'atax_mcp_workflow_dispatch_heartbeat': {
      const dispatchId = String(args.p_dispatch_id || '');
      const leaseUntil = addSecondsIso(now, args.p_lease_seconds ?? 60);
      const hasToken = args.p_fencing_token !== undefined && args.p_fencing_token !== null;
      const sql = hasToken
        ? `UPDATE workflow_node_dispatches SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ? WHERE dispatch_id = ? AND fencing_token = ?`
        : `UPDATE workflow_node_dispatches SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ? WHERE dispatch_id = ?`;
      const binds = hasToken
        ? [now, leaseUntil, now, dispatchId, Number(args.p_fencing_token)]
        : [now, leaseUntil, now, dispatchId];
      await db.prepare(sql).bind(...binds).run();
      const row = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
        .bind(dispatchId)
        .first();
      return row ? [hydrateDispatchRow(row)] : [];
    }

    case 'atax_mcp_workflow_dispatch_complete': {
      const dispatchId = String(args.p_dispatch_id || '');
      const status = String(args.p_status || 'completed');
      const receiptJson = args.p_receipt === undefined ? null : toJson(args.p_receipt, 'null');
      const evidenceJson =
        args.p_execution_evidence === undefined ? null : toJson(args.p_execution_evidence, '[]');
      const hasToken = args.p_fencing_token !== undefined && args.p_fencing_token !== null;
      const whereClause = hasToken ? `WHERE dispatch_id = ? AND fencing_token = ?` : `WHERE dispatch_id = ?`;
      const binds = [
        status,
        receiptJson,
        evidenceJson,
        args.p_error_code ?? null,
        args.p_error_message ?? null,
        now,
        now,
        dispatchId,
      ];
      if (hasToken) binds.push(Number(args.p_fencing_token));
      await db
        .prepare(
          `UPDATE workflow_node_dispatches
           SET status = ?,
               receipt_json = COALESCE(?, receipt_json),
               execution_evidence_json = COALESCE(?, execution_evidence_json),
               error_code = ?,
               error_message = ?,
               completed_at = ?,
               updated_at = ?
           ${whereClause}`,
        )
        .bind(...binds)
        .run();
      const row = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
        .bind(dispatchId)
        .first();
      return row ? [hydrateDispatchRow(row)] : [];
    }

    case 'atax_mcp_workflow_dispatch_list': {
      const limit = parsePositiveInt(args.p_limit, 100, 1, 500);
      const clauses = [];
      const binds = [];
      if (args.p_owner_subject) {
        clauses.push(`owner_subject = ?`);
        binds.push(String(args.p_owner_subject));
      }
      if (args.p_run_id) {
        clauses.push(`run_id = ?`);
        binds.push(String(args.p_run_id));
      }
      if (args.p_workflow_id) {
        clauses.push(`workflow_id = ?`);
        binds.push(String(args.p_workflow_id));
      }
      if (args.p_status) {
        clauses.push(`status = ?`);
        binds.push(String(args.p_status));
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      binds.push(limit);
      const res = await db
        .prepare(`SELECT * FROM workflow_node_dispatches ${where} ORDER BY created_at ASC LIMIT ?`)
        .bind(...binds)
        .all();
      return (res?.results || []).map(hydrateDispatchRow);
    }

    case 'atax_mcp_workflow_dispatch_cancel': {
      const reason = args.p_reason ?? args.p_cancel_reason ?? 'cancelled';
      const clauses = [];
      const binds = [reason, now, now];
      if (args.p_dispatch_id) {
        clauses.push(`dispatch_id = ?`);
        binds.push(String(args.p_dispatch_id));
      }
      if (args.p_run_id) {
        clauses.push(`run_id = ?`);
        binds.push(String(args.p_run_id));
      }
      if (args.p_owner_subject) {
        clauses.push(`owner_subject = ?`);
        binds.push(String(args.p_owner_subject));
      }
      if (!clauses.length) return [];
      await db
        .prepare(
          `UPDATE workflow_node_dispatches
           SET cancel_requested = 1,
               cancel_reason = ?,
               status = CASE WHEN status IN ('pending', 'queued') THEN 'cancelled' ELSE status END,
               completed_at = CASE WHEN status IN ('pending', 'queued') THEN ? ELSE completed_at END,
               updated_at = ?
           WHERE ${clauses.join(' AND ')}`,
        )
        .bind(...binds)
        .run();
      const selectBinds = binds.slice(3);
      const res = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE ${clauses.join(' AND ')}`)
        .bind(...selectBinds)
        .all();
      return (res?.results || []).map(hydrateDispatchRow);
    }

    case 'atax_mcp_workflow_dispatch_reclaim_expired': {
      const limit = parsePositiveInt(args.p_limit, 50, 1, 500);
      const expired = await db
        .prepare(
          `SELECT dispatch_id FROM workflow_node_dispatches
           WHERE status IN ('running', 'accepted') AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?
           ORDER BY lease_expires_at ASC LIMIT ?`,
        )
        .bind(now, limit)
        .all();
      const ids = (expired?.results || []).map((r) => r.dispatch_id);
      if (!ids.length) return [];
      const out = [];
      for (const dispatchId of ids) {
        await db
          .prepare(
            `UPDATE workflow_node_dispatches
             SET status = 'pending', attempt = attempt + 1, fencing_token = fencing_token + 1,
                 lease_expires_at = NULL, updated_at = ?
             WHERE dispatch_id = ?`,
          )
          .bind(now, dispatchId)
          .run();
        const row = await db
          .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
          .bind(dispatchId)
          .first();
        if (row) out.push(hydrateDispatchRow(row));
      }
      return out;
    }

    case 'atax_mcp_workflow_outbox_insert': {
      const eventId = String(args.p_event_id || `evt_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`);
      const idempotencyKey = String(args.p_idempotency_key || `${args.p_run_id}:${args.p_event_type}:${args.p_dispatch_id || ''}`);
      const existing = await db
        .prepare(`SELECT * FROM workflow_event_outbox WHERE idempotency_key = ?`)
        .bind(idempotencyKey)
        .first();
      if (existing) return [hydrateOutboxRow(existing)];
      await db
        .prepare(
          `INSERT INTO workflow_event_outbox (
            event_id, owner_subject, event_type, workflow_id, run_id, dispatch_id,
            node_id, target_class, gravity_profile_id, correlation_id,
            idempotency_key, status, delivery_attempts, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`,
        )
        .bind(
          eventId,
          String(args.p_owner_subject || ''),
          String(args.p_event_type || 'workflow.event'),
          String(args.p_workflow_id || ''),
          String(args.p_run_id || ''),
          args.p_dispatch_id ?? null,
          args.p_node_id ?? null,
          args.p_target_class ?? null,
          args.p_gravity_profile_id ?? null,
          args.p_correlation_id ?? null,
          idempotencyKey,
          now,
        )
        .run();
      const row = await db
        .prepare(`SELECT * FROM workflow_event_outbox WHERE event_id = ?`)
        .bind(eventId)
        .first();
      return row ? [hydrateOutboxRow(row)] : [];
    }

    case 'atax_mcp_workflow_outbox_claim': {
      const limit = parsePositiveInt(args.p_limit, 25, 1, 200);
      const claimedBy = String(args.p_claimed_by || args.p_worker_id || 'worker');
      const leaseUntil = addSecondsIso(now, args.p_lease_seconds ?? 60);
      const clauses = [`(status = 'pending' OR (status = 'claimed' AND lease_expires_at <= ?))`];
      const binds = [now];
      if (args.p_target_class) {
        clauses.push(`target_class = ?`);
        binds.push(String(args.p_target_class));
      }
      binds.push(limit);
      const pending = await db
        .prepare(
          `SELECT event_id FROM workflow_event_outbox WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC LIMIT ?`,
        )
        .bind(...binds)
        .all();
      const out = [];
      for (const item of pending?.results || []) {
        await db
          .prepare(
            `UPDATE workflow_event_outbox
             SET status = 'claimed', claimed_by = ?, lease_expires_at = ?, delivery_attempts = delivery_attempts + 1
             WHERE event_id = ?`,
          )
          .bind(claimedBy, leaseUntil, item.event_id)
          .run();
        const row = await db
          .prepare(`SELECT * FROM workflow_event_outbox WHERE event_id = ?`)
          .bind(item.event_id)
          .first();
        if (row) out.push(hydrateOutboxRow(row));
      }
      return out;
    }

    default:
      return undefined;
  }
}
