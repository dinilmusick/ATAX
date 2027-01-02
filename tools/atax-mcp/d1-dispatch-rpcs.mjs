/**
 * Cloudflare D1 implementations of ATAX workflow node dispatch & event outbox RPCs (_v1).
 * Matches 20261222120000_unified_gravity_event_workflows.sql and
 * 20261222174024_reconcile_workflow_node_dispatches_and_rpcs.sql.
 */

import { addSecondsIso, clampInt, fromJson, nowIso, toJson } from './d1-context-rpcs.mjs';

const TERMINAL_DISPATCH_STATUSES = new Set([
  'succeeded',
  'failed',
  'timed_out',
  'cancelled',
  'rejected',
  'expired',
]);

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

async function claimDispatch(db, consumerId, dispatchId, targetClasses, leaseSeconds, now) {
  if (!consumerId) throw new Error('worker_id_in / consumer_id_in is required');
  const leaseSecs = clampInt(leaseSeconds, 60, 10, 900);
  const clauses = [
    `status = 'pending'`,
    `cancel_requested = 0`,
    `(target_worker_id IS NULL OR target_worker_id = ?)`,
  ];
  const binds = [consumerId];
  if (dispatchId && String(dispatchId).trim()) {
    clauses.push(`dispatch_id = ?`);
    binds.push(String(dispatchId).trim());
  }
  if (Array.isArray(targetClasses) && targetClasses.length > 0) {
    const placeholders = targetClasses.map(() => '?').join(', ');
    clauses.push(`target_class IN (${placeholders})`);
    binds.push(...targetClasses.map(String));
  }

  const candidate = await db
    .prepare(
      `SELECT * FROM workflow_node_dispatches WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC LIMIT 1`,
    )
    .bind(...binds)
    .first();
  if (!candidate) return null;

  const nextFence = Number(candidate.fencing_token ?? 1) + 1;
  const envObj = fromJson(candidate.envelope_json, {});
  const nextEnv = envObj && typeof envObj === 'object' ? { ...envObj, fenceToken: nextFence } : { fenceToken: nextFence };
  const leaseUntil = addSecondsIso(now, leaseSecs);

  await db
    .prepare(
      `UPDATE workflow_node_dispatches
       SET status = 'accepted',
           target_worker_id = ?,
           fencing_token = ?,
           lease_expires_at = ?,
           accepted_at = COALESCE(accepted_at, ?),
           heartbeat_at = ?,
           updated_at = ?,
           envelope_json = ?
       WHERE dispatch_id = ? AND status = 'pending'`,
    )
    .bind(consumerId, nextFence, leaseUntil, now, now, now, toJson(nextEnv, '{}'), candidate.dispatch_id)
    .run();

  const updated = await db
    .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
    .bind(candidate.dispatch_id)
    .first();
  return hydrateDispatchRow(updated);
}

export async function handleD1DispatchRpc(db, fnName, args = {}) {
  const now = nowIso();
  switch (fnName) {
    case 'atax_mcp_workflow_dispatch_create_v1': {
      const owner = String(args.owner_subject_in ?? '').trim();
      const payload = args.payload && typeof args.payload === 'object' ? args.payload : {};
      const dispatchId = String(payload.dispatchId ?? '').trim();
      const idemKey = String(payload.idempotencyKey ?? '').trim();
      if (!owner) throw new Error('owner_subject_in is required');
      if (!dispatchId || !idemKey) throw new Error('dispatchId and idempotencyKey are required');

      const existing = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE idempotency_key = ?`)
        .bind(idemKey)
        .first();
      if (existing) {
        if (existing.owner_subject !== owner) throw new Error('Dispatch owner authorization failed');
        return hydrateDispatchRow(existing);
      }

      await db
        .prepare(
          `INSERT INTO workflow_node_dispatches (
            id, dispatch_id, workflow_id, run_id, node_id, owner_subject, attempt,
            idempotency_key, logical_key, target_class, target_worker_id, status,
            fencing_token, lease_expires_at, envelope_json, fmrl_correlation_id,
            fmrl_depth, gravity_profile_id, selected_provider, selected_account,
            selected_resource_id, execution_evidence_json, cancel_requested, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .bind(
          dispatchId,
          dispatchId,
          String(payload.workflowId || ''),
          String(payload.runId || ''),
          String(payload.nodeId || ''),
          owner,
          clampInt(payload.attempt, 1, 1, 100),
          idemKey,
          String(payload.logicalKey || `${payload.runId || ''}:${payload.nodeId || ''}`),
          String(payload.targetClass || 'remote_device'),
          String(payload.targetWorkerId || '').trim() || null,
          String(payload.status || 'pending'),
          clampInt(payload.fencingToken, 1, 1, 1_000_000),
          payload.leaseExpiresAt || null,
          toJson(payload.envelope, '{}'),
          String(payload.fmrlCorrelationId || '').trim() || null,
          clampInt(payload.fmrlDepth, 0, 0, 100),
          String(payload.gravityProfileId || '').trim() || null,
          String(payload.selectedProvider || '').trim() || null,
          String(payload.selectedAccount || '').trim() || null,
          String(payload.selectedResourceId || '').trim() || null,
          toJson(payload.executionEvidence, '[]'),
          now,
          now,
        )
        .run();

      const row = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
        .bind(dispatchId)
        .first();
      return hydrateDispatchRow(row);
    }

    case 'atax_mcp_workflow_dispatch_list_v1': {
      const owner = String(args.owner_subject_in ?? '').trim();
      const runId = String(args.run_id_in ?? '').trim();
      const res = await db
        .prepare(
          `SELECT * FROM workflow_node_dispatches WHERE owner_subject = ? AND run_id = ? ORDER BY created_at ASC`,
        )
        .bind(owner, runId)
        .all();
      return (res?.results || []).map(hydrateDispatchRow);
    }

    case 'atax_mcp_workflow_dispatch_claim_v1':
      return claimDispatch(
        db,
        String(args.worker_id_in ?? '').trim(),
        args.dispatch_id_in ?? null,
        null,
        args.lease_seconds_in,
        now,
      );

    case 'atax_mcp_workflow_dispatch_claim_for_consumer_v1':
      return claimDispatch(
        db,
        String(args.consumer_id_in ?? '').trim(),
        args.dispatch_id_in ?? null,
        args.target_classes_in ?? null,
        args.lease_seconds_in,
        now,
      );

    case 'atax_mcp_workflow_dispatch_heartbeat_v1': {
      const workerId = String(args.worker_id_in ?? '').trim();
      const dispatchId = String(args.dispatch_id_in ?? '').trim();
      const fencingToken = Number(args.fencing_token_in);
      const leaseSecs = clampInt(args.lease_seconds_in, 60, 10, 900);
      const nextStatus = args.status_in === 'accepted' || args.status_in === 'running' ? args.status_in : 'running';

      const row = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
        .bind(dispatchId)
        .first();
      if (!row) return { ok: false, reason: 'not_found' };
      if ((row.target_worker_id ?? null) !== workerId || Number(row.fencing_token) !== fencingToken) {
        return {
          ok: false,
          reason: 'fencing_mismatch',
          currentFencingToken: Number(row.fencing_token),
          status: row.status,
        };
      }
      if (row.status !== 'accepted' && row.status !== 'running') {
        return {
          ok: false,
          reason: 'already_terminal',
          status: row.status,
          cancelRequested: Boolean(row.cancel_requested),
        };
      }
      const leaseUntil = addSecondsIso(now, leaseSecs);
      await db
        .prepare(
          `UPDATE workflow_node_dispatches
           SET status = ?, lease_expires_at = ?, heartbeat_at = ?, updated_at = ?
           WHERE dispatch_id = ?`,
        )
        .bind(nextStatus, leaseUntil, now, now, dispatchId)
        .run();
      const updated = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
        .bind(dispatchId)
        .first();
      return {
        ok: true,
        dispatch: hydrateDispatchRow(updated),
        cancelRequested: Boolean(updated?.cancel_requested),
      };
    }

    case 'atax_mcp_workflow_dispatch_complete_v1': {
      const workerId = String(args.worker_id_in ?? '').trim();
      const dispatchId = String(args.dispatch_id_in ?? '').trim();
      const fencingToken = Number(args.fencing_token_in);
      const statusIn = String(args.status_in ?? '').trim();
      if (!TERMINAL_DISPATCH_STATUSES.has(statusIn)) {
        throw new Error(`Invalid terminal dispatch status: ${statusIn}`);
      }
      const row = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
        .bind(dispatchId)
        .first();
      if (!row) return { accepted: false, reason: 'not_found' };
      if ((row.target_worker_id ?? null) !== workerId) {
        return { accepted: false, reason: 'worker_mismatch' };
      }
      if (Number(row.fencing_token) !== fencingToken) {
        return {
          accepted: false,
          reason: 'stale_fencing_token',
          currentFencingToken: Number(row.fencing_token),
          status: row.status,
        };
      }
      if (TERMINAL_DISPATCH_STATUSES.has(row.status)) {
        return { accepted: true, duplicate: true, dispatch: hydrateDispatchRow(row) };
      }
      const receipt = args.receipt_in ?? null;
      const errCode = receipt?.error?.code ? String(receipt.error.code) : null;
      const errMsg = receipt?.error?.message ? String(receipt.error.message) : null;
      await db
        .prepare(
          `UPDATE workflow_node_dispatches
           SET status = ?, receipt_json = ?, error_code = ?, error_message = ?,
               completed_at = ?, updated_at = ?
           WHERE dispatch_id = ?`,
        )
        .bind(statusIn, receipt === null ? null : toJson(receipt, 'null'), errCode, errMsg, now, now, dispatchId)
        .run();
      const updated = await db
        .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
        .bind(dispatchId)
        .first();
      return { accepted: true, duplicate: false, dispatch: hydrateDispatchRow(updated) };
    }

    case 'atax_mcp_workflow_dispatch_cancel_v1': {
      const owner = String(args.owner_subject_in ?? '').trim();
      const runId = String(args.run_id_in ?? '').trim();
      if (!owner || !runId) throw new Error('owner_subject_in and run_id_in are required');
      const reason = String(args.reason_in || '').trim() || 'cancelled_by_coordinator';
      const clauses = [`owner_subject = ?`, `run_id = ?`, `status IN ('pending', 'accepted', 'running')`];
      const binds = [reason, now, now, owner, runId];
      if (args.dispatch_id_in) {
        clauses.push(`dispatch_id = ?`);
        binds.push(String(args.dispatch_id_in));
      }
      const res = await db
        .prepare(
          `UPDATE workflow_node_dispatches
           SET cancel_requested = 1,
               cancel_reason = ?,
               status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END,
               completed_at = CASE WHEN status = 'pending' THEN ? ELSE completed_at END,
               updated_at = ?
           WHERE ${clauses.join(' AND ')}`,
        )
        .bind(...binds)
        .run();
      return { cancelledCount: Number(res?.meta?.changes ?? 0), runId };
    }

    case 'atax_mcp_workflow_dispatch_reconcile_expired_v1': {
      const runId = args.run_id_in ? String(args.run_id_in).trim() : null;
      const clauses = [`status IN ('accepted', 'running')`, `lease_expires_at IS NOT NULL`, `lease_expires_at < ?`];
      const binds = [now];
      if (runId) {
        clauses.push(`run_id = ?`);
        binds.push(runId);
      }
      const stale = await db
        .prepare(`SELECT dispatch_id FROM workflow_node_dispatches WHERE ${clauses.join(' AND ')}`)
        .bind(...binds)
        .all();
      const out = [];
      for (const item of stale?.results || []) {
        await db
          .prepare(
            `UPDATE workflow_node_dispatches
             SET status = 'expired',
                 error_code = COALESCE(error_code, 'LEASE_EXPIRED'),
                 error_message = COALESCE(error_message, 'Execution lease expired before receipt was received.'),
                 completed_at = COALESCE(completed_at, ?),
                 updated_at = ?
             WHERE dispatch_id = ?`,
          )
          .bind(now, now, item.dispatch_id)
          .run();
        const row = await db
          .prepare(`SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?`)
          .bind(item.dispatch_id)
          .first();
        if (row) out.push(hydrateDispatchRow(row));
      }
      return out;
    }

    case 'atax_mcp_workflow_outbox_poll_v1': {
      const consumerId = String(args.consumer_id_in ?? '').trim();
      if (!consumerId) throw new Error('consumer_id_in is required');
      const limit = clampInt(args.limit_in, 10, 1, 50);
      const leaseSecs = clampInt(args.lease_seconds_in, 30, 5, 300);
      const leaseUntil = addSecondsIso(now, leaseSecs);
      const clauses = [`(status = 'pending' OR (status = 'claimed' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))`];
      const binds = [now];
      if (Array.isArray(args.target_classes_in) && args.target_classes_in.length > 0) {
        const ph = args.target_classes_in.map(() => '?').join(', ');
        clauses.push(`(target_class IS NULL OR target_class IN (${ph}))`);
        binds.push(...args.target_classes_in.map(String));
      }
      binds.push(limit);
      const picked = await db
        .prepare(
          `SELECT event_id FROM workflow_event_outbox WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC LIMIT ?`,
        )
        .bind(...binds)
        .all();
      const out = [];
      for (const item of picked?.results || []) {
        await db
          .prepare(
            `UPDATE workflow_event_outbox
             SET status = 'claimed', claimed_by = ?, lease_expires_at = ?, delivery_attempts = delivery_attempts + 1
             WHERE event_id = ?`,
          )
          .bind(consumerId, leaseUntil, item.event_id)
          .run();
        const row = await db
          .prepare(`SELECT * FROM workflow_event_outbox WHERE event_id = ?`)
          .bind(item.event_id)
          .first();
        if (row) out.push(hydrateOutboxRow(row));
      }
      return out;
    }

    case 'atax_mcp_workflow_outbox_ack_v1': {
      const consumerId = String(args.consumer_id_in ?? '').trim();
      const eventId = String(args.event_id_in ?? '').trim();
      const res = await db
        .prepare(
          `UPDATE workflow_event_outbox
           SET status = 'processed', processed_at = ?
           WHERE event_id = ? AND (claimed_by IS NULL OR claimed_by = ?)`,
        )
        .bind(now, eventId, consumerId)
        .run();
      if (Number(res?.meta?.changes ?? 0) === 0) {
        return { acked: false, eventId };
      }
      return { acked: true, eventId, status: 'processed' };
    }

    default:
      return undefined;
  }
}
