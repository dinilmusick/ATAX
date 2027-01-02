import {
  coalesceWorkflowChunks,
  coalesceRemoteWorkflowChunks,
  classifyNodeComputeDestination,
  extractNodeTargetWorkerId,
  isRemoteChunkEligibleNode,
  isRepoOrBurrowNode,
  mapEndpointToRemoteOp,
  normalizeRemoteDispatchInputs,
  buildChunkDispatchArtifacts,
} from './remote-workflow-chunks.mjs';
export {
  coalesceWorkflowChunks,
  coalesceRemoteWorkflowChunks,
  classifyNodeComputeDestination,
  extractNodeTargetWorkerId,
  isRemoteChunkEligibleNode,
};
/**
 * tools/atax-mcp/distributed-workflow-dispatcher.mjs
 *
 * Durable coordinator-side dispatcher for ATAX Distributed Capability Workflow Delegation.
 *
 * Reuses:
 *  - shared/distributed-workflow-contract.mjs (atax-workflow-execution-v1)
 *  - tools/atax-mcp/fmrl-recursive-envelope.mjs (Recursive FMRL v2.1)
 *  - existing aTax local worker registry (atax_local_workers) & deployment registry (atax_workers)
 *
 * No global scheduler: each workflow run coordinates its own ready-node dispatches
 * using durable dispatch records, idempotency keys, monotonic fencing tokens, and leases.
 */
import {
  DEFAULT_LEASE_SECONDS,
  DEFAULT_MAX_ATTEMPTS,
  DISTRIBUTED_WORKFLOW_PROTOCOL,
  MAX_ALLOWED_ATTEMPTS,
  TARGET_CLASSES,
  TERMINAL_DISPATCH_STATUSES,
  buildIdempotencyKey,
  buildLogicalIdempotencyKey,
  createDispatchId,
  createExecutionEnvelope,
  createExecutionReceipt,
  createOutboxEventRef,
  normalizeExecutionTarget,
  selectExecutionPlacement,
  validateExecutionEnvelope,
  validateExecutionReceipt,
  validateFmrlInheritance,
} from '../../shared/distributed-workflow-contract.mjs';
import {
  FMRL_DEFAULT_MAX_DEPTH,
  createRecursiveEnvelope,
  spawnChildEnvelope,
} from './fmrl-recursive-envelope.mjs';
import {
  isAtaxRemoteProvider,
  isForbiddenComputeProvider,
  isGeneralCiComputeProvider,
  isStorageOnlyProvider,
} from '../../shared/gravity-policy.mjs';
import { routeUnifiedComputeViaGravity } from './gravity-resource-sources.mjs';
import { NON_REPO_CI_PROVIDERS, dispatchCapabilityArtifactToCi } from './capability-artifact-dispatcher.mjs';
import { buildUnifiedAccounts, resolveUnifiedCredential } from './provider-accounts.mjs';
import { mintVaultCredentialLease, VAULT_SOLE_PROVIDER_INVARIANT } from './vault-credential-broker.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function resolveInternalOwnerPrincipal(runtimeEnv) {
  if (!isObj(runtimeEnv)) return null;
  if (runtimeEnv.MCP_SHARED_TOKEN_SHA256) {
    return { authMethod: 'shared', id: String(runtimeEnv.MCP_SHARED_SUBJECT || 'atax-mcp-operator') };
  }
  if (typeof runtimeEnv.ATAX_PROXY_SHARED_TOKEN === 'string' && runtimeEnv.ATAX_PROXY_SHARED_TOKEN.trim().length >= 12) {
    return { authMethod: 'deployment_proxy', id: String(runtimeEnv.MCP_SHARED_SUBJECT || 'atax-mcp-operator') };
  }
  const ownerJwt = String(runtimeEnv.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();
  if (ownerJwt.length >= 3) {
    return { authMethod: 'jwt', id: ownerJwt };
  }
  return null;
}

function cloneJson(v) {
  if (v === undefined) return undefined;
  return JSON.parse(JSON.stringify(v));
}

function normalizeDbDispatchRow(row) {
  if (!isObj(row)) return null;
  return {
    dispatchId: row.dispatchId || row.dispatch_id,
    workflowId: row.workflowId || row.workflow_id,
    runId: row.runId || row.run_id,
    nodeId: row.nodeId || row.node_id,
    ownerId: row.ownerId || row.owner_subject,
    attempt: Number(row.attempt || 1),
    idempotencyKey: row.idempotencyKey || row.idempotency_key,
    logicalKey: row.logicalKey || row.logical_key,
    targetClass: row.targetClass || row.target_class || 'remote_device',
    targetWorkerId: row.targetWorkerId ?? row.target_worker_id ?? null,
    status: row.status || 'pending',
    fencingToken: Number(row.fencingToken ?? row.fencing_token ?? 1),
    leaseExpiresAt: row.leaseExpiresAt ?? row.lease_expires_at ?? null,
    envelope: row.envelope || {},
    receipt: row.receipt ?? null,
    fmrlCorrelationId: row.fmrlCorrelationId ?? row.fmrl_correlation_id ?? null,
    fmrlDepth: Number(row.fmrlDepth ?? row.fmrl_depth ?? 0),
    gravityProfileId: row.gravityProfileId ?? row.gravity_profile_id ?? row.envelope?.gravity?.profileId ?? null,
    selectedProvider: row.selectedProvider ?? row.selected_provider ?? row.envelope?.gravity?.provider ?? null,
    selectedAccount: row.selectedAccount ?? row.selected_account ?? row.envelope?.gravity?.account ?? null,
    selectedResourceId: row.selectedResourceId ?? row.selected_resource_id ?? row.envelope?.gravity?.resourceId ?? null,
    executionEvidence: Array.isArray(row.executionEvidence ?? row.execution_evidence)
      ? cloneJson(row.executionEvidence ?? row.execution_evidence)
      : [],
    cancelRequested: Boolean(row.cancelRequested ?? row.cancel_requested ?? false),
    cancelReason: row.cancelReason ?? row.cancel_reason ?? null,
    errorCode: row.errorCode ?? row.error_code ?? null,
    errorMessage: row.errorMessage ?? row.error_message ?? null,
    createdAt: row.createdAt || row.created_at || new Date().toISOString(),
    acceptedAt: row.acceptedAt ?? row.accepted_at ?? null,
    heartbeatAt: row.heartbeatAt ?? row.heartbeat_at ?? null,
    completedAt: row.completedAt ?? row.completed_at ?? null,
    updatedAt: row.updatedAt || row.updated_at || new Date().toISOString(),
  };
}

/**
 * Durable dispatch store with Supabase SECURITY DEFINER RPC support and an
 * isolated in-memory fallback for local tests / non-Supabase execution.
 */
export function createWorkflowDispatchStore() {
  const byDispatchId = new Map();
  const idByIdempotencyKey = new Map();
  const outboxByEventId = new Map();
  const outboxIdByIdempotencyKey = new Map();
  const admittedRunsById = new Map();
  const admittedRunIdByIdempotencyKey = new Map();
  const listeners = new Set();

  function emit(event) {
    for (const fn of Array.from(listeners)) {
      try {
        fn(event);
      } catch {
        // ignore listener errors
      }
    }
  }

  async function tryRpc(db, rpcName, params) {
    if (!db || typeof db.rpc !== 'function') return { supported: false, value: null };
    try {
      const value = await db.rpc(rpcName, params);
      return { supported: true, value };
    } catch (err) {
      const msg = String(err?.message || '');
      if (msg.includes('owner authorization')) throw err;
      const isMissingRpc = /not mocked|unhandled rpc|unexpected rpc|PGRST202|does not exist|404/i.test(msg);
      if (isMissingRpc) return { supported: false, value: null };
      throw err;
    }
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async createDispatch(db, record, { nowMs = Date.now() } = {}) {
      if (!record?.ownerId) throw new Error('ownerId is required to create a dispatch.');
      if (!record?.dispatchId || !record?.idempotencyKey) {
        throw new Error('dispatchId and idempotencyKey are required.');
      }

      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_dispatch_create_v1', {
        owner_subject_in: record.ownerId,
        payload: record,
      });
      if (rpcRes.supported && isObj(rpcRes.value)) {
        const normalized = normalizeDbDispatchRow(rpcRes.value);
        byDispatchId.set(normalized.dispatchId, cloneJson(normalized));
        idByIdempotencyKey.set(normalized.idempotencyKey, normalized.dispatchId);
        emit({ type: 'dispatch.created', dispatch: cloneJson(normalized) });
        return normalized;
      }

      const existingId = idByIdempotencyKey.get(record.idempotencyKey);
      if (existingId && byDispatchId.has(existingId)) {
        const existing = byDispatchId.get(existingId);
        if (existing.ownerId !== record.ownerId) {
          const err = new Error('Dispatch owner authorization failed.');
          err.code = 'UNAUTHORIZED';
          throw err;
        }
        return cloneJson(existing);
      }

      const nowIso = new Date(nowMs).toISOString();
      const created = normalizeDbDispatchRow({
        ...record,
        status: record.status || 'pending',
        fencingToken: Number(record.fencingToken || 1),
        cancelRequested: false,
        createdAt: record.createdAt || nowIso,
        updatedAt: nowIso,
      });
      byDispatchId.set(created.dispatchId, cloneJson(created));
      idByIdempotencyKey.set(created.idempotencyKey, created.dispatchId);
      emit({ type: 'dispatch.created', dispatch: cloneJson(created) });
      return cloneJson(created);
    },

    async getDispatch(db, { dispatchId, ownerId = null }) {
      if (db && typeof db.request === 'function') {
        try {
          const rows = await db.request(
            `workflow_node_dispatches?dispatch_id=eq.${encodeURIComponent(dispatchId)}&limit=1`
          );
          const row = Array.isArray(rows) ? rows[0] : null;
          if (row) {
            const norm = normalizeDbDispatchRow(row);
            if (ownerId && norm.ownerId !== ownerId) {
              const err = new Error('Dispatch owner authorization failed.');
              err.code = 'UNAUTHORIZED';
              throw err;
            }
            byDispatchId.set(norm.dispatchId, cloneJson(norm));
            return norm;
          }
        } catch (err) {
          if (err?.code === 'UNAUTHORIZED') throw err;
        }
      }
      const local = byDispatchId.get(dispatchId) || null;
      if (local) {
        if (ownerId && local.ownerId !== ownerId) {
          const err = new Error('Dispatch owner authorization failed.');
          err.code = 'UNAUTHORIZED';
          throw err;
        }
        return cloneJson(local);
      }
      return null;
    },

    async listDispatchesForRun(db, { ownerId, runId }) {
      if (!ownerId || !runId) return [];
      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_dispatch_list_v1', {
        owner_subject_in: ownerId,
        run_id_in: runId,
      });
      if (rpcRes.supported && Array.isArray(rpcRes.value)) {
        return rpcRes.value.map(normalizeDbDispatchRow).filter(Boolean);
      }
      const out = [];
      for (const d of byDispatchId.values()) {
        if (d.ownerId === ownerId && d.runId === runId) {
          out.push(cloneJson(d));
        }
      }
      out.sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || '') || a.attempt - b.attempt);
      return out;
    },

    async claimDispatch(db, { workerId, dispatchId = null, leaseSeconds = DEFAULT_LEASE_SECONDS, nowMs = Date.now() }) {
      if (!workerId) throw new Error('workerId is required to claim a dispatch.');
      const clampedLease = Math.min(900, Math.max(10, Math.floor(Number(leaseSeconds) || DEFAULT_LEASE_SECONDS)));

      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_dispatch_claim_v1', {
        worker_id_in: workerId,
        dispatch_id_in: dispatchId,
        lease_seconds_in: clampedLease,
      });
      if (rpcRes.supported) {
        if (!rpcRes.value) return null;
        const norm = normalizeDbDispatchRow(rpcRes.value);
        byDispatchId.set(norm.dispatchId, cloneJson(norm));
        emit({ type: 'dispatch.claimed', dispatch: cloneJson(norm) });
        return norm;
      }

      let candidate = null;
      if (dispatchId) {
        const d = byDispatchId.get(dispatchId);
        if (
          d &&
          d.status === 'pending' &&
          !d.cancelRequested &&
          (!d.targetWorkerId || d.targetWorkerId === workerId)
        ) {
          candidate = d;
        }
      } else {
        const pending = Array.from(byDispatchId.values())
          .filter(
            (d) =>
              d.status === 'pending' &&
              !d.cancelRequested &&
              (!d.targetWorkerId || d.targetWorkerId === workerId)
          )
          .sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''));
        candidate = pending[0] || null;
      }

      if (!candidate) return null;

      const nowIso = new Date(nowMs).toISOString();
      candidate.status = 'accepted';
      candidate.targetWorkerId = workerId;
      candidate.fencingToken = Number(candidate.fencingToken || 1) + 1;
      candidate.leaseExpiresAt = new Date(nowMs + clampedLease * 1000).toISOString();
      candidate.acceptedAt = candidate.acceptedAt || nowIso;
      candidate.heartbeatAt = nowIso;
      candidate.updatedAt = nowIso;
      if (isObj(candidate.envelope)) {
        candidate.envelope.fenceToken = candidate.fencingToken;
      }

      emit({ type: 'dispatch.claimed', dispatch: cloneJson(candidate) });
      return cloneJson(candidate);
    },

    async heartbeatDispatch(db, { workerId, dispatchId, fencingToken, leaseSeconds = DEFAULT_LEASE_SECONDS, status = 'running', nowMs = Date.now() }) {
      const clampedLease = Math.min(900, Math.max(10, Math.floor(Number(leaseSeconds) || DEFAULT_LEASE_SECONDS)));
      const nextStatus = status === 'accepted' || status === 'running' ? status : 'running';

      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_dispatch_heartbeat_v1', {
        worker_id_in: workerId,
        dispatch_id_in: dispatchId,
        fencing_token_in: Number(fencingToken),
        lease_seconds_in: clampedLease,
        status_in: nextStatus,
      });
      if (rpcRes.supported && isObj(rpcRes.value)) {
        const result = rpcRes.value;
        if (result.ok && result.dispatch) {
          const norm = normalizeDbDispatchRow(result.dispatch);
          byDispatchId.set(norm.dispatchId, cloneJson(norm));
          return { ok: true, cancelRequested: Boolean(result.cancelRequested), dispatch: norm };
        }
        return {
          ok: false,
          reason: result.reason || 'heartbeat_rejected',
          cancelRequested: Boolean(result.cancelRequested),
          status: result.status || null,
        };
      }

      const d = byDispatchId.get(dispatchId);
      if (!d) return { ok: false, reason: 'not_found', cancelRequested: false };
      if (d.targetWorkerId !== workerId || Number(d.fencingToken) !== Number(fencingToken)) {
        return {
          ok: false,
          reason: 'fencing_mismatch',
          currentFencingToken: d.fencingToken,
          status: d.status,
          cancelRequested: Boolean(d.cancelRequested),
        };
      }
      if (d.status !== 'accepted' && d.status !== 'running') {
        return {
          ok: false,
          reason: 'already_terminal',
          status: d.status,
          cancelRequested: Boolean(d.cancelRequested),
        };
      }

      const nowIso = new Date(nowMs).toISOString();
      d.status = nextStatus;
      d.leaseExpiresAt = new Date(nowMs + clampedLease * 1000).toISOString();
      d.heartbeatAt = nowIso;
      d.updatedAt = nowIso;
      emit({ type: 'dispatch.heartbeat', dispatch: cloneJson(d) });
      return { ok: true, cancelRequested: Boolean(d.cancelRequested), dispatch: cloneJson(d) };
    },

    async completeDispatch(db, { workerId, dispatchId, fencingToken, receipt, nowMs = Date.now() }) {
      const existing = await this.getDispatch(db, { dispatchId });
      if (!existing) {
        return { accepted: false, reason: 'not_found' };
      }

      const validation = validateExecutionReceipt(receipt, {
        expectedEnvelope: existing.envelope,
        expectedWorkerId: existing.targetWorkerId,
        expectedFenceToken: existing.fencingToken,
        ownerSubject: existing.ownerId,
      });
      if (!validation.valid) {
        // Distinguish fencing mismatch vs structural error
        const isFenceErr = validation.errors.some((e) => /fenc/i.test(e));
        return {
          accepted: false,
          reason: isFenceErr ? 'stale_fencing_token' : 'invalid_receipt',
          errors: validation.errors,
        };
      }

      const terminalStatus = receipt.status;
      if (!TERMINAL_DISPATCH_STATUSES.includes(terminalStatus)) {
        return { accepted: false, reason: 'non_terminal_status', errors: [`Receipt status "${terminalStatus}" is not terminal.`] };
      }

      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_dispatch_complete_v1', {
        worker_id_in: workerId,
        dispatch_id_in: dispatchId,
        fencing_token_in: Number(fencingToken),
        status_in: terminalStatus,
        receipt_in: receipt,
      });
      if (rpcRes.supported && isObj(rpcRes.value)) {
        if (rpcRes.value.accepted && rpcRes.value.dispatch) {
          const norm = normalizeDbDispatchRow(rpcRes.value.dispatch);
          byDispatchId.set(norm.dispatchId, cloneJson(norm));
          emit({ type: 'dispatch.completed', dispatch: cloneJson(norm) });
          return { accepted: true, duplicate: Boolean(rpcRes.value.duplicate), dispatch: norm };
        }
        return { accepted: false, reason: rpcRes.value.reason || 'rejected' };
      }

      const d = byDispatchId.get(dispatchId);
      if (!d) return { accepted: false, reason: 'not_found' };
      if (d.targetWorkerId !== workerId) {
        return { accepted: false, reason: 'worker_mismatch' };
      }
      if (Number(d.fencingToken) !== Number(fencingToken)) {
        return {
          accepted: false,
          reason: 'stale_fencing_token',
          currentFencingToken: d.fencingToken,
          status: d.status,
        };
      }
      if (TERMINAL_DISPATCH_STATUSES.includes(d.status)) {
        // Idempotent duplicate delivery of the same fenced receipt
        return { accepted: true, duplicate: true, dispatch: cloneJson(d) };
      }

      const nowIso = new Date(nowMs).toISOString();
      d.status = terminalStatus;
      d.receipt = cloneJson(receipt);
      d.errorCode = receipt.error?.code || null;
      d.errorMessage = receipt.error?.message || null;
      d.completedAt = nowIso;
      d.updatedAt = nowIso;

      emit({ type: 'dispatch.completed', dispatch: cloneJson(d) });
      return { accepted: true, duplicate: false, dispatch: cloneJson(d) };
    },

    async cancelDispatches(db, { ownerId, runId, dispatchId = null, reason = 'cancelled_by_coordinator', nowMs = Date.now() }) {
      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_dispatch_cancel_v1', {
        owner_subject_in: ownerId,
        run_id_in: runId,
        dispatch_id_in: dispatchId,
        reason_in: reason,
      });
      if (rpcRes.supported && isObj(rpcRes.value)) {
        return rpcRes.value;
      }

      let cancelledCount = 0;
      const nowIso = new Date(nowMs).toISOString();
      for (const d of byDispatchId.values()) {
        if (d.ownerId !== ownerId || d.runId !== runId) continue;
        if (dispatchId && d.dispatchId !== dispatchId) continue;
        if (d.status === 'pending' || d.status === 'accepted' || d.status === 'running') {
          d.cancelRequested = true;
          d.cancelReason = reason;
          if (d.status === 'pending') {
            d.status = 'cancelled';
            d.completedAt = nowIso;
          }
          d.updatedAt = nowIso;
          cancelledCount += 1;
          emit({ type: 'dispatch.cancelled', dispatch: cloneJson(d) });
        }
      }
      return { cancelledCount, runId };
    },

    async reconcileExpiredLeases(db, { runId = null, nowMs = Date.now() } = {}) {
      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_dispatch_reconcile_expired_v1', {
        run_id_in: runId,
      });
      if (rpcRes.supported && Array.isArray(rpcRes.value)) {
        return rpcRes.value.map(normalizeDbDispatchRow).filter(Boolean);
      }

      const expired = [];
      const nowIso = new Date(nowMs).toISOString();
      for (const d of byDispatchId.values()) {
        if (runId && d.runId !== runId) continue;
        if ((d.status === 'accepted' || d.status === 'running') && d.leaseExpiresAt) {
          const expMs = Date.parse(d.leaseExpiresAt);
          if (Number.isFinite(expMs) && expMs <= nowMs) {
            d.status = 'expired';
            // Bump fencing token so any late receipt from the expired lease is rejected
            d.fencingToken = Number(d.fencingToken || 1) + 1;
            d.errorCode = d.errorCode || 'LEASE_EXPIRED';
            d.errorMessage = d.errorMessage || 'Execution lease expired before receipt was received.';
            d.completedAt = nowIso;
            d.updatedAt = nowIso;
            expired.push(cloneJson(d));
            emit({ type: 'dispatch.expired', dispatch: cloneJson(d) });
          }
        }
      }
      return expired;
    },

    countActiveForWorker(workerId) {
      let count = 0;
      for (const d of byDispatchId.values()) {
        if (d.targetWorkerId === workerId && (d.status === 'accepted' || d.status === 'running')) {
          count += 1;
        }
      }
      return count;
    },

    async claimDispatchForConsumer(
      db,
      { consumerId, targetClasses = null, dispatchId = null, leaseSeconds = DEFAULT_LEASE_SECONDS, nowMs = Date.now() }
    ) {
      if (!consumerId) throw new Error('consumerId is required to claim a dispatch.');
      const clampedLease = Math.min(900, Math.max(10, Math.floor(Number(leaseSeconds) || DEFAULT_LEASE_SECONDS)));
      const allowedClasses = Array.isArray(targetClasses) && targetClasses.length > 0
        ? targetClasses.map((c) => String(c).trim()).filter(Boolean)
        : null;

      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_dispatch_claim_for_consumer_v1', {
        consumer_id_in: consumerId,
        target_classes_in: allowedClasses,
        dispatch_id_in: dispatchId,
        lease_seconds_in: clampedLease,
      });
      if (rpcRes.supported) {
        if (!rpcRes.value) return null;
        const norm = normalizeDbDispatchRow(rpcRes.value);
        byDispatchId.set(norm.dispatchId, cloneJson(norm));
        emit({ type: 'dispatch.claimed', dispatch: cloneJson(norm) });
        return norm;
      }

      const matchesConsumer = (d) =>
        d.status === 'pending' &&
        !d.cancelRequested &&
        (!d.targetWorkerId || d.targetWorkerId === consumerId) &&
        (!allowedClasses || allowedClasses.includes(d.targetClass));

      let candidate = null;
      if (dispatchId) {
        const d = byDispatchId.get(dispatchId);
        if (d && matchesConsumer(d)) candidate = d;
      } else {
        const pending = Array.from(byDispatchId.values())
          .filter(matchesConsumer)
          .sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''));
        candidate = pending[0] || null;
      }
      if (!candidate) return null;

      const nowIso = new Date(nowMs).toISOString();
      candidate.status = 'accepted';
      candidate.targetWorkerId = consumerId;
      candidate.fencingToken = Number(candidate.fencingToken || 1) + 1;
      candidate.leaseExpiresAt = new Date(nowMs + clampedLease * 1000).toISOString();
      candidate.acceptedAt = candidate.acceptedAt || nowIso;
      candidate.heartbeatAt = nowIso;
      candidate.updatedAt = nowIso;
      if (isObj(candidate.envelope)) {
        candidate.envelope.fenceToken = candidate.fencingToken;
      }
      emit({ type: 'dispatch.claimed', dispatch: cloneJson(candidate) });
      return cloneJson(candidate);
    },

    async enqueueOutboxEvent(db, eventRef, { nowMs = Date.now() } = {}) {
      const normalized = createOutboxEventRef({ ...eventRef, nowMs });
      const existingId = outboxIdByIdempotencyKey.get(normalized.idempotencyKey);
      if (existingId && outboxByEventId.has(existingId)) {
        return { enqueued: false, duplicate: true, event: cloneJson(outboxByEventId.get(existingId)) };
      }
      if (db && typeof db.request === 'function') {
        try {
          const rows = await db.request('workflow_event_outbox?on_conflict=idempotency_key', {
            method: 'POST',
            headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
            body: JSON.stringify({
              event_id: normalized.eventId,
              owner_subject: normalized.ownerId,
              event_type: normalized.eventType,
              workflow_id: normalized.workflowId,
              run_id: normalized.runId,
              dispatch_id: normalized.dispatchId ?? null,
              node_id: normalized.nodeId ?? null,
              target_class: normalized.targetClass ?? null,
              gravity_profile_id: normalized.gravityProfileId ?? null,
              correlation_id: normalized.correlationId ?? null,
              idempotency_key: normalized.idempotencyKey,
              status: 'pending',
              created_at: normalized.createdAt || new Date(nowMs).toISOString(),
            }),
          });
          if (Array.isArray(rows) && rows.length === 0) {
            return { enqueued: false, duplicate: true, event: cloneJson(normalized) };
          }
        } catch (err) {
          if (!/404|PGRST205|does not exist/i.test(String(err?.message || err))) {
            console.warn('[dispatcher:enqueueOutboxEvent]', String(err?.message || err));
          }
        }
      }
      outboxByEventId.set(normalized.eventId, cloneJson(normalized));
      outboxIdByIdempotencyKey.set(normalized.idempotencyKey, normalized.eventId);
      emit({ type: 'outbox.enqueued', event: cloneJson(normalized) });
      return { enqueued: true, duplicate: false, event: cloneJson(normalized) };
    },

    async pollOutboxEvents(
      db,
      { consumerId, targetClasses = null, limit = 10, leaseSeconds = 30, nowMs = Date.now() } = {}
    ) {
      if (!consumerId) throw new Error('consumerId is required to poll outbox events.');
      const allowedClasses = Array.isArray(targetClasses) && targetClasses.length > 0
        ? targetClasses.map((c) => String(c).trim()).filter(Boolean)
        : null;
      const clampedLimit = Math.min(50, Math.max(1, Math.floor(Number(limit) || 10)));
      const clampedLease = Math.min(300, Math.max(5, Math.floor(Number(leaseSeconds) || 30)));

      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_outbox_poll_v1', {
        consumer_id_in: consumerId,
        target_classes_in: allowedClasses,
        limit_in: clampedLimit,
        lease_seconds_in: clampedLease,
      });
      if (rpcRes.supported && Array.isArray(rpcRes.value)) {
        return rpcRes.value.map((r) => ({
          eventId: r.eventId || r.event_id,
          ownerId: r.ownerId || r.owner_subject,
          eventType: r.eventType || r.event_type,
          workflowId: r.workflowId || r.workflow_id,
          runId: r.runId || r.run_id,
          dispatchId: r.dispatchId ?? r.dispatch_id ?? null,
          nodeId: r.nodeId ?? r.node_id ?? null,
          targetClass: r.targetClass ?? r.target_class ?? null,
          gravityProfileId: r.gravityProfileId ?? r.gravity_profile_id ?? null,
          correlationId: r.correlationId ?? r.correlation_id ?? null,
          idempotencyKey: r.idempotencyKey || r.idempotency_key,
          status: r.status || 'claimed',
          claimedBy: r.claimedBy ?? r.claimed_by ?? consumerId,
          leaseExpiresAt: r.leaseExpiresAt ?? r.lease_expires_at ?? null,
          deliveryAttempts: Number(r.deliveryAttempts ?? r.delivery_attempts ?? 1),
          createdAt: r.createdAt || r.created_at,
          processedAt: r.processedAt ?? r.processed_at ?? null,
        }));
      }

      const MAX_OUTBOX_DELIVERY_ATTEMPTS = 5;
      for (const e of outboxByEventId.values()) {
        const leaseExpired =
          e.status === 'claimed' &&
          e.leaseExpiresAt &&
          Number.isFinite(Date.parse(e.leaseExpiresAt)) &&
          Date.parse(e.leaseExpiresAt) <= nowMs;
        if ((e.status === 'pending' || leaseExpired) && Number(e.deliveryAttempts || 0) >= MAX_OUTBOX_DELIVERY_ATTEMPTS) {
          e.status = 'dead_letter';
          e.processedAt = new Date(nowMs).toISOString();
        }
      }

      const claimed = [];
      const candidates = Array.from(outboxByEventId.values())
        .filter((e) => {
          const leaseExpired =
            e.status === 'claimed' &&
            e.leaseExpiresAt &&
            Number.isFinite(Date.parse(e.leaseExpiresAt)) &&
            Date.parse(e.leaseExpiresAt) <= nowMs;
          const eligibleState = (e.status === 'pending' || leaseExpired) && Number(e.deliveryAttempts || 0) < MAX_OUTBOX_DELIVERY_ATTEMPTS;
          const classMatch = !allowedClasses
            ? true
            : e.eventType === 'dispatch.ready' && Boolean(e.targetClass && allowedClasses.includes(e.targetClass));
          return eligibleState && classMatch;
        })
        .sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''))
        .slice(0, clampedLimit);

      for (const evt of candidates) {
        evt.status = 'claimed';
        evt.claimedBy = consumerId;
        evt.leaseExpiresAt = new Date(nowMs + clampedLease * 1000).toISOString();
        evt.deliveryAttempts = Number(evt.deliveryAttempts || 0) + 1;
        claimed.push(cloneJson(evt));
      }
      return claimed;
    },

    async ackOutboxEvent(db, { consumerId, eventId, nowMs = Date.now() }) {
      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_outbox_ack_v1', {
        consumer_id_in: consumerId,
        event_id_in: eventId,
      });
      if (rpcRes.supported && isObj(rpcRes.value)) {
        return rpcRes.value;
      }
      const evt = outboxByEventId.get(eventId);
      if (!evt) return { acked: false, eventId };
      if (evt.claimedBy && evt.claimedBy !== consumerId) return { acked: false, eventId };
      evt.status = 'processed';
      evt.processedAt = new Date(nowMs).toISOString();
      return { acked: true, eventId, status: evt.status };
    },

    async listOutboxEventsForRun(db, { ownerId, runId }) {
      const out = [];
      for (const e of outboxByEventId.values()) {
        if ((!ownerId || e.ownerId === ownerId) && e.runId === runId) {
          out.push(cloneJson(e));
        }
      }
      out.sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''));
      return out;
    },

    async admitRunAtomically(
      db,
      {
        ownerId,
        runId,
        workflowId,
        workflowRevision = 1,
        definitionSnapshot = {},
        correlationId = null,
        idempotencyKey = null,
        inputsSnapshot = {},
        budgets = {},
        dispatches = [],
        outboxEvents = [],
        expiresAt = null,
        executionMode = 'event_driven',
        status = 'admitted',
        nowMs = Date.now(),
      }
    ) {
      if (!ownerId || !runId || !workflowId) {
        throw new Error('ownerId, runId, and workflowId are required for atomic workflow admission.');
      }

      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_admit_v1', {
        owner_subject_in: ownerId,
        payload: {
          runId,
          workflowId,
          workflowRevision,
          definitionSnapshot,
          correlationId,
          idempotencyKey,
          inputsSnapshot,
          budgets,
          dispatches,
          outboxEvents,
          expiresAt,
          executionMode,
          status,
        },
      });
      if (rpcRes.supported && isObj(rpcRes.value)) {
        // Mirror created dispatches & outbox refs into local cache for immediate inspection
        for (const d of dispatches) {
          const norm = normalizeDbDispatchRow({ ...d, ownerId, workflowId, runId });
          if (norm) {
            byDispatchId.set(norm.dispatchId, cloneJson(norm));
            idByIdempotencyKey.set(norm.idempotencyKey, norm.dispatchId);
          }
        }
        for (const e of outboxEvents) {
          const normEvt = createOutboxEventRef({ ...e, ownerId, workflowId, runId, correlationId, nowMs });
          outboxByEventId.set(normEvt.eventId, cloneJson(normEvt));
          outboxIdByIdempotencyKey.set(normEvt.idempotencyKey, normEvt.eventId);
        }
        return rpcRes.value;
      }

      // Transactional in-memory fallback with idempotent admission
      const idemScopeKey = idempotencyKey ? `${ownerId}:${workflowId}:${idempotencyKey}` : null;
      if (idemScopeKey && admittedRunIdByIdempotencyKey.has(idemScopeKey)) {
        const existingRunId = admittedRunIdByIdempotencyKey.get(idemScopeKey);
        const existing = admittedRunsById.get(existingRunId);
        if (existing) {
          return {
            admitted: true,
            idempotentReplay: true,
            runId: existing.runId,
            workflowId: existing.workflowId,
            workflowRevision: existing.workflowRevision,
            correlationId: existing.correlationId,
            idempotencyKey: existing.idempotencyKey,
            status: existing.status,
            admittedAt: existing.admittedAt,
          };
        }
      }

      const nowIso = new Date(nowMs).toISOString();
      const admittedRecord = {
        runId,
        workflowId,
        workflowRevision,
        ownerId,
        definitionSnapshot: cloneJson(definitionSnapshot),
        correlationId,
        idempotencyKey,
        inputsSnapshot: cloneJson(inputsSnapshot),
        budgets: cloneJson(budgets),
        executionMode,
        status,
        expiresAt,
        admittedAt: nowIso,
      };
      admittedRunsById.set(runId, admittedRecord);
      if (idemScopeKey) admittedRunIdByIdempotencyKey.set(idemScopeKey, runId);

      const createdDispatches = [];
      for (const d of dispatches) {
        const created = await this.createDispatch(
          db,
          { ...d, ownerId, workflowId, runId },
          { nowMs }
        );
        createdDispatches.push(created);
      }

      const createdEvents = [];
      for (const e of outboxEvents) {
        const res = await this.enqueueOutboxEvent(
          null,
          { ...e, ownerId, workflowId, runId, correlationId },
          { nowMs }
        );
        createdEvents.push(res.event);
      }

      return {
        admitted: true,
        idempotentReplay: false,
        runId,
        workflowId,
        workflowRevision,
        correlationId,
        idempotencyKey,
        status,
        dispatchesCreated: createdDispatches.length,
        outboxEventsCreated: createdEvents.length,
        admittedAt: nowIso,
      };
    },

    getAdmittedRun(ownerId, runId) {
      const rec = admittedRunsById.get(runId) || null;
      if (!rec) return null;
      if (ownerId && rec.ownerId !== ownerId) return null;
      return cloneJson(rec);
    },
  };
}

export const defaultWorkflowDispatchStore = createWorkflowDispatchStore();

/**
 * Aggregates and normalizes execution targets from existing ATAX registries:
 *  - `atax_local_workers` (Linux, macOS, Android, iOS Remote apps)
 *  - `atax_workers` deployments (filtered out as control-plane-only)
 *  - optional external `cloud_remote` targets (Cloudflare Worker replicas are forbidden)
 */
export async function listNormalizedExecutionTargets({
  localWorkerStore = null,
  listDeployments = null,
  cloudRemoteTargets = [],
  dispatchStore = null,
  nowMs = Date.now(),
} = {}) {
  const rawTargets = [];

  if (localWorkerStore && typeof localWorkerStore.listWorkers === 'function') {
    const devices = await localWorkerStore.listWorkers().catch(() => []);
    for (const dev of Array.isArray(devices) ? devices : []) {
      rawTargets.push({ ...dev, targetClass: dev.target_class || dev.targetClass || 'remote_device' });
    }
  }

  if (typeof listDeployments === 'function') {
    const deployments = await listDeployments().catch(() => []);
    for (const dep of Array.isArray(deployments) ? deployments : []) {
      rawTargets.push({ ...dep, targetClass: dep.target_class || dep.targetClass || 'cloud_remote' });
    }
  }

  for (const ct of Array.isArray(cloudRemoteTargets) ? cloudRemoteTargets : []) {
    rawTargets.push({ ...ct, targetClass: ct.target_class || ct.targetClass || 'cloud_remote' });
  }

  const normalized = [];
  for (const raw of rawTargets) {
    const target = normalizeExecutionTarget(raw, { nowMs });
    if (!target) continue;
    if (dispatchStore && typeof dispatchStore.countActiveForWorker === 'function') {
      target.activeInvocations = Math.max(
        target.activeInvocations,
        dispatchStore.countActiveForWorker(target.workerId)
      );
    }
    normalized.push(target);
  }
  return normalized;
}

/**
 * Pull-based adapter for `remote_device` targets (Linux, macOS, Android, iOS).
 * The coordinator persists the dispatch in `dispatchStore` and waits for the target
 * to claim, heartbeat, and submit its fenced receipt (via HTTP routes or in-process runner).
 */
export function createRemoteDeviceTargetAdapter({
  dispatchStore = defaultWorkflowDispatchStore,
  pollIntervalMs = 50,
} = {}) {
  return {
    targetClass: 'remote_device',

    async execute({ db, dispatch, timeoutMs = 30_000, nowProvider = () => Date.now(), signal = null }) {
      const deadlineMs = nowProvider() + Math.max(250, timeoutMs);

      const checkState = async () => {
        await dispatchStore.reconcileExpiredLeases(db, { runId: dispatch.runId, nowMs: nowProvider() });
        const latest = await dispatchStore.getDispatch(db, {
          dispatchId: dispatch.dispatchId,
          ownerId: dispatch.ownerId,
        });
        if (!latest) return { done: true, error: Object.assign(new Error('Dispatch record disappeared.'), { code: 'DISPATCH_NOT_FOUND' }) };
        if (TERMINAL_DISPATCH_STATUSES.includes(latest.status)) {
          return { done: true, dispatch: latest };
        }
        return { done: false, dispatch: latest };
      };

      const initial = await checkState();
      if (initial.done) {
        if (initial.error) throw initial.error;
        return initial.dispatch;
      }

      return new Promise((resolve, reject) => {
        let settled = false;
        let timer = null;
        let pollTimer = null;
        let unsub = null;

        const cleanup = () => {
          if (timer) clearTimeout(timer);
          if (pollTimer) clearInterval(pollTimer);
          if (unsub) unsub();
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        };

        const finish = (err, value) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (err) reject(err);
          else resolve(value);
        };

        const onAbort = async () => {
          await dispatchStore.cancelDispatches(db, {
            ownerId: dispatch.ownerId,
            runId: dispatch.runId,
            dispatchId: dispatch.dispatchId,
            reason: 'aborted_by_coordinator',
            nowMs: nowProvider(),
          }).catch(() => {});
          const latest = await dispatchStore.getDispatch(db, {
            dispatchId: dispatch.dispatchId,
            ownerId: dispatch.ownerId,
          }).catch(() => null);
          finish(null, latest || { ...dispatch, status: 'cancelled' });
        };

        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
        }

        const inspect = async () => {
          try {
            const state = await checkState();
            if (state.done) {
              if (state.error) finish(state.error);
              else finish(null, state.dispatch);
              return;
            }
            if (nowProvider() >= deadlineMs) {
              finish(null, { ...state.dispatch, status: 'timed_out', _coordinatorTimedOut: true });
            }
          } catch (err) {
            finish(err);
          }
        };

        unsub = dispatchStore.subscribe((evt) => {
          if (evt?.dispatch?.dispatchId === dispatch.dispatchId) {
            inspect();
          }
        });

        pollTimer = setInterval(inspect, Math.max(10, pollIntervalMs));
        timer = setTimeout(inspect, Math.max(20, deadlineMs - nowProvider()));
      });
    },
  };
}

/**
 * HTTP push adapter for external `cloud_remote` targets only
 * implementing `POST <endpoint>/api/remote/dispatches/execute` with `atax-workflow-execution-v1`.
 */
async function signPeerDispatchPayload(secret, timestampSec, rawBody) {
  const subtle = globalThis.crypto?.subtle || (await import('node:crypto')).webcrypto.subtle;
  const enc = new TextEncoder();
  const key = await subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sigBuf = await subtle.sign('HMAC', key, enc.encode(`${timestampSec}.${rawBody}`));
  const hex = Array.from(new Uint8Array(sigBuf), (b) => b.toString(16).padStart(2, '0')).join('');
  return `t=${timestampSec},v1=${hex}`;
}

/**
 * Executes a single distributed Techne workflow dispatch envelope directly on the
 * current Cloudflare Worker / Node runtime using the peer_data_plane execution path.
 * Used both for in-process self-execution on the originating Worker (avoiding
 * Cloudflare same-zone HTTP loopback) and by /api/remote/dispatches/execute for
 * peer deployment dispatches.
 */
export async function executeDispatchEnvelopeLocally({
  envelope,
  env = {},
  fetcher = globalThis.fetch,
  authenticate = null,
  jwksCache = null,
  req = null,
  peerSigOk = true,
  db = null,
} = {}) {
  const workflowService = env?.__workflowService || null;
  if (!workflowService || typeof workflowService.executeWorkflow !== 'function') {
    const err = new Error('Peer workflow execution service unavailable');
    err.status = 503;
    throw err;
  }

  const selfDeploymentId = String(env?.ATAX_DEPLOYMENT_ID || env?.__workerDeploymentId || '').trim();
  const originDeploymentId = String(
    envelope?.originDeploymentId ||
      envelope?.policy?.originDeploymentId ||
      envelope?.gravity?.originDeploymentId ||
      req?.headers?.get?.('x-atax-origin-deployment-id') ||
      ''
  ).trim();
  const isSelfExecution = Boolean(selfDeploymentId && originDeploymentId && selfDeploymentId === originDeploymentId);

  const startedAt = new Date().toISOString();
  const dispatchDb = db || env?.__ledgerDb || null;
  const peerWorkerId = selfDeploymentId || String(envelope?.target?.workerId || 'peer-deployment').trim();
  const authedPrincipal = !peerSigOk && req && typeof authenticate === 'function'
    ? await authenticate(req, env, fetcher, jwksCache).catch(() => null)
    : null;
  const envOwnerJwt = String(env?.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();
  const envCanonicalOwner = String(env?.MCP_OWNER_SUBJECT || '').trim();
  const envelopeOwner = String(envelope?.ownerSubject || '').trim();
  const principalId = envelopeOwner || envOwnerJwt || 'peer-worker';
  const resolvedOwnerSubject = (envOwnerJwt && envCanonicalOwner && principalId === envOwnerJwt)
    ? envCanonicalOwner
    : (envelopeOwner || envCanonicalOwner || 'peer-worker');
  const principal = authedPrincipal || {
    id: principalId,
    ownerSubject: resolvedOwnerSubject,
    authMethod: (envOwnerJwt && principalId === envOwnerJwt) ? 'jwt' : 'shared',
    scopes: new Set([
      'atax:admin',
      'atax:read',
      'atax:write',
      'atax:verify',
      'atax:github:read',
      'atax:github:create',
      'atax:cloudflare:read',
      'atax:neon:read',
      'atax:neon:write',
      'atax:vercel:read',
      'atax:vercel:write',
      'atax:supabase:read',
      'atax:supabase:write',
      'atax:fmrl:execute',
    ]),
  };

  const rawInputs =
    envelope.inputs && typeof envelope.inputs === 'object' && envelope.inputs.mode === 'inline' && 'value' in envelope.inputs
      ? envelope.inputs.value
      : envelope.inputs;
  let definition;
  let workflowInputs = {};
  if (envelope.executionKind === 'workflow_chunk' && Array.isArray(rawInputs?.nodes) && rawInputs.nodes.length > 0) {
    const nodeOrder = Array.isArray(rawInputs.nodeOrder) && rawInputs.nodeOrder.length > 0
      ? rawInputs.nodeOrder
      : rawInputs.nodes.map((n) => n.id);
    const stripPeerInjectedRemoteOp = (spec, inp) => {
      if (!inp || typeof inp !== 'object') return {};
      const copy = { ...inp };
      const ep = String(spec?.endpointId || spec?.endpoint_id || '').trim();
      if (
        (spec?.kind || spec?.type || 'capability_endpoint') === 'capability_endpoint' &&
        ep &&
        typeof copy.operation === 'string' &&
        (
          /^(android|ios|remote|fs|shell|git|browser|workflow|compute|apps|mcp)\./i.test(copy.operation) ||
          (copy.operation === 'command' && (ep === 'atax_compute_remote_job_submit' || ep === 'atax_compute_local_job_submit'))
        )
      ) {
        delete copy.operation;
      }
      return copy;
    };
    definition = {
      name: String(envelope.nodeSpec?.label || envelope.nodeId || 'Peer Workflow Chunk'),
      schemaVersion: 1,
      nodes: rawInputs.nodes.map((cn) => (
        cn && typeof cn === 'object' && cn.input && typeof cn.input === 'object'
          ? { ...cn, input: stripPeerInjectedRemoteOp(cn, cn.input) }
          : cn
      )),
      edges: Array.isArray(rawInputs.edges) ? rawInputs.edges : [],
      outputNodeId: nodeOrder[nodeOrder.length - 1],
    };
    workflowInputs = rawInputs.workflowInputs && typeof rawInputs.workflowInputs === 'object'
      ? rawInputs.workflowInputs
      : {};
  } else {
    const nodeSpec = envelope.nodeSpec && typeof envelope.nodeSpec === 'object' ? envelope.nodeSpec : {};
    const nodeId = String(envelope.nodeId || 'step_1');
    definition = {
      name: String(nodeSpec.label || nodeId),
      schemaVersion: 1,
      nodes: [
        {
          id: nodeId,
          kind: nodeSpec.kind || 'capability_endpoint',
          capabilityCategory: nodeSpec.capabilityCategory || 'stock',
          ...(nodeSpec.capabilityId ? { capabilityId: nodeSpec.capabilityId } : {}),
          ...(nodeSpec.endpointId ? { endpointId: nodeSpec.endpointId } : {}),
          ...(nodeSpec.operation ? { operation: nodeSpec.operation } : {}),
          ...(nodeSpec.expression !== undefined ? { expression: nodeSpec.expression } : {}),
          ...(nodeSpec.code !== undefined ? { code: nodeSpec.code } : {}),
          input: (() => {
            if (!rawInputs || typeof rawInputs !== 'object') return {};
            const copy = { ...rawInputs };
            if (
              (nodeSpec.kind || 'capability_endpoint') === 'capability_endpoint' &&
              nodeSpec.endpointId &&
              typeof copy.operation === 'string' &&
              (
                /^(android|ios|remote|fs|shell|git|browser|workflow|compute|apps|mcp)\./i.test(copy.operation) ||
                (copy.operation === 'command' && (nodeSpec.endpointId === 'atax_compute_remote_job_submit' || nodeSpec.endpointId === 'atax_compute_local_job_submit'))
              )
            ) {
              delete copy.operation;
            }
            return copy;
          })(),
          checkpoints: { output: true, maxBytes: 131072 },
        },
      ],
      edges: [],
      outputNodeId: nodeId,
    };
  }

  const reqSessionId = req?.headers?.get?.('mcp-session-id') || envelope?.policy?.sessionId || null;
  const reqClientId = req?.headers?.get?.('x-atax-client-id') || envelope?.policy?.clientId || null;
  const deploymentEvidence = isSelfExecution
    ? `self_deployment:${peerWorkerId}`
    : `peer_deployment:${peerWorkerId}`;

  try {
    const execResult = await workflowService.executeWorkflow({
      db: dispatchDb,
      principal,
      env,
      fetcher,
      definition,
      inputs: workflowInputs,
      confirmed: envelope.policy?.confirmationSatisfied === true,
      timeoutMs: Number(envelope.timeoutMs) || 30_000,
      awaitCompletion: true,
      executionMode: 'peer_data_plane',
      context: {
        peerExecution: true,
        selfExecution: isSelfExecution,
        originDeploymentId: originDeploymentId || null,
        selfDeploymentId: selfDeploymentId || null,
        ...(reqSessionId ? { sessionId: reqSessionId, mcpSessionId: reqSessionId } : {}),
        ...(reqClientId ? { clientId: reqClientId } : {}),
        ...(envelope?.policy?.workingBrainId ? { workingBrainId: envelope.policy.workingBrainId } : {}),
      },
    });
    const completedAt = new Date().toISOString();
    const isFailed = execResult?.status === 'failed';
    const fullOutput = execResult?.[Symbol.for('atax.techne.finalOutput')] !== undefined
      ? execResult[Symbol.for('atax.techne.finalOutput')]
      : (execResult?.finalOutputSummary ?? null);
    return createExecutionReceipt({
      dispatchId: envelope.dispatchId,
      workflowId: envelope.workflowId,
      runId: envelope.runId,
      nodeId: envelope.nodeId,
      workerId: peerWorkerId,
      status: isFailed ? 'failed' : 'succeeded',
      attempt: envelope.attempt || 1,
      fenceToken: envelope.fenceToken || 1,
      startedAt,
      completedAt,
      output: isFailed ? null : fullOutput,
      error: isFailed
        ? {
            code: execResult?.failure?.code || 'PEER_EXECUTION_FAILED',
            message: execResult?.failure?.message || 'Peer deployment execution failed.',
            retryable: false,
          }
        : null,
      evidence: [deploymentEvidence],
      gravity: envelope.gravity || null,
    });
  } catch (err) {
    const completedAt = new Date().toISOString();
    return createExecutionReceipt({
      dispatchId: envelope.dispatchId,
      workflowId: envelope.workflowId,
      runId: envelope.runId,
      nodeId: envelope.nodeId,
      workerId: peerWorkerId,
      status: 'failed',
      attempt: envelope.attempt || 1,
      fenceToken: envelope.fenceToken || 1,
      startedAt,
      completedAt,
      output: null,
      error: {
        code: err?.code || 'PEER_EXECUTION_ERROR',
        message: err instanceof Error ? err.message : String(err),
        retryable: false,
      },
      evidence: [deploymentEvidence],
      gravity: envelope.gravity || null,
    });
  }
}

export function createHttpPushTargetAdapter({
  targetClass = 'cloud_remote',
  fetcher = null,
  getAuthHeader = null,
  dispatchStore = defaultWorkflowDispatchStore,
  env = {},
} = {}) {
  if (targetClass === 'atax_deployment' || targetClass === 'cloudflare_worker') {
    const err = new Error('CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN: ATAX and Cloudflare deployments cannot execute workflow workloads.');
    err.code = 'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN';
    throw err;
  }
  return {
    targetClass,

    async execute({ db, target, dispatch, envelope, timeoutMs = 30_000, nowProvider = () => Date.now(), signal = null }) {
      const providerKey = String(target?.provider || target?.providerId || '').trim().toLowerCase();
      if (
        ['atax_deployment'].includes(providerKey) ||
        ['cloudflare_worker', 'atax_deployment'].includes(target?.targetClass)
      ) {
        const err = new Error('CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN: ATAX and Cloudflare deployments cannot execute workflow workloads.');
        err.code = 'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN';
        throw err;
      }
      const runtimeEnv = target?.env || env || {};
      const selfDeploymentId = String(
        runtimeEnv?.ATAX_DEPLOYMENT_ID ||
          runtimeEnv?.__workerDeploymentId ||
          env?.ATAX_DEPLOYMENT_ID ||
          ''
      ).trim();
      const originDeploymentId = String(
        envelope?.policy?.originDeploymentId ||
          envelope?.gravity?.originDeploymentId ||
          selfDeploymentId ||
          ''
      ).trim();
      const extractNormalizedOrigin = (raw) => {
        const str = String(raw || '').trim();
        if (!str || (!str.startsWith('https://') && !str.startsWith('http://'))) return '';
        try { return new URL(str).origin.toLowerCase(); } catch { return ''; }
      };
      const selfOrigin = extractNormalizedOrigin(
        runtimeEnv?.__appOrigin || runtimeEnv?.APP_URL || env?.__appOrigin || env?.APP_URL || ''
      );
      const targetOrigin = extractNormalizedOrigin(
        target?.appUrl || target?.endpointUrl || target?.endpointIdentity || ''
      );
      const isSelfIdMatch = Boolean(
        selfDeploymentId && target?.workerId && String(target.workerId).trim().toLowerCase() === selfDeploymentId.toLowerCase()
      );
      const isSameOriginTarget = Boolean(selfOrigin && targetOrigin && selfOrigin === targetOrigin);
      const isSelfTarget = Boolean(isSelfIdMatch || isSameOriginTarget);

      // In-process self-execution on the originating Cloudflare Worker (avoids same-zone HTTP loopback)
      if (isSelfTarget && typeof runtimeEnv?.__workflowService?.executeWorkflow === 'function') {
        const claimed = await dispatchStore.claimDispatch(db, {
          workerId: target.workerId,
          dispatchId: dispatch.dispatchId,
          leaseSeconds: envelope.leaseSeconds || DEFAULT_LEASE_SECONDS,
          nowMs: nowProvider(),
        });
        const activeDispatch = claimed || dispatch;
        const fencedEnvelope = {
          ...envelope,
          fenceToken: activeDispatch.fencingToken,
          target: {
            ...(isObj(envelope?.target) ? envelope.target : {}),
            class: activeDispatch.targetClass || target.targetClass || envelope?.target?.class || 'cloud_remote',
            workerId: activeDispatch.targetWorkerId || target.workerId,
          },
        };
        const activeFetch = typeof fetcher === 'function' ? fetcher : globalThis.fetch;
        const receipt = await executeDispatchEnvelopeLocally({
          envelope: fencedEnvelope,
          env: runtimeEnv,
          fetcher: activeFetch,
          peerSigOk: true,
          db,
        });
        const assignedWorkerId = activeDispatch.targetWorkerId || target.workerId;
        const alignedReceipt =
          receipt && typeof receipt === 'object' && assignedWorkerId && receipt.workerId !== assignedWorkerId
            ? { ...receipt, workerId: assignedWorkerId }
            : receipt;
        const completed = await dispatchStore.completeDispatch(db, {
          workerId: assignedWorkerId,
          dispatchId: activeDispatch.dispatchId,
          fencingToken: activeDispatch.fencingToken,
          receipt: alignedReceipt,
          nowMs: nowProvider(),
        });
        if (!completed.accepted) {
          const err = new Error(`Receipt validation failed: ${(completed.errors || [completed.reason]).join('; ')}`);
          err.code = 'INVALID_RECEIPT';
          throw err;
        }
        return completed.dispatch;
      }

      const baseUrl = String(target?.appUrl || target?.endpointUrl || target?.endpointIdentity || '').trim().replace(/\/+$/, '');
      if (!baseUrl.startsWith('https://') && !baseUrl.startsWith('http://')) {
        const err = new Error(`Target "${target?.workerId}" does not expose a valid HTTP endpoint URL.`);
        err.code = 'TARGET_ENDPOINT_MISSING';
        throw err;
      }

      const claimed = await dispatchStore.claimDispatch(db, {
        workerId: target.workerId,
        dispatchId: dispatch.dispatchId,
        leaseSeconds: envelope.leaseSeconds || DEFAULT_LEASE_SECONDS,
        nowMs: nowProvider(),
      });
      const activeDispatch = claimed || dispatch;
      const fencedEnvelope = {
        ...envelope,
        fenceToken: activeDispatch.fencingToken,
        target: {
          ...(isObj(envelope?.target) ? envelope.target : {}),
          class: activeDispatch.targetClass || target.targetClass || envelope?.target?.class || 'cloud_remote',
          workerId: activeDispatch.targetWorkerId || target.workerId,
        },
      };
      const rawBody = JSON.stringify(fencedEnvelope);

      const authHeader = typeof getAuthHeader === 'function' ? await getAuthHeader(target) : null;
      const peerSecret = String(runtimeEnv?.__peerDispatchSecret || runtimeEnv?.ATAX_SUPABASE_SECRET_KEY || runtimeEnv?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
      const peerSig = peerSecret
        ? await signPeerDispatchPayload(peerSecret, Math.floor(nowProvider() / 1000), rawBody).catch(() => null)
        : null;
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), Math.max(250, timeoutMs));
      const onParentAbort = () => controller.abort();
      if (signal) signal.addEventListener('abort', onParentAbort, { once: true });

      try {
        const activeFetch = typeof fetcher === 'function' ? fetcher : globalThis.fetch;
        const res = await activeFetch(`${baseUrl}/api/remote/dispatches/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-atax-protocol': DISTRIBUTED_WORKFLOW_PROTOCOL,
            ...(originDeploymentId ? { 'x-atax-origin-deployment-id': originDeploymentId } : {}),
            ...(envelope?.policy?.sessionId ? { 'mcp-session-id': String(envelope.policy.sessionId) } : {}),
            ...(envelope?.policy?.clientId ? { 'x-atax-client-id': String(envelope.policy.clientId) } : {}),
            ...(peerSig ? { 'x-atax-peer-signature': peerSig } : {}),
            ...(authHeader ? { authorization: authHeader } : {}),
          },
          body: rawBody,
          signal: controller.signal,
        });

        const body = await res.json().catch(() => null);
        if (!res.ok || !isObj(body)) {
          const failureStatus = res.status === 408 || res.status === 504 ? 'timed_out' : 'failed';
          const assignedWorkerId = activeDispatch.targetWorkerId || target.workerId;
          const errCode = `HTTP_${res.status}`;
          const errMsg = body?.error || `Remote target returned HTTP ${res.status}.`;
          const failureReceipt = createExecutionReceipt({
            dispatchId: activeDispatch.dispatchId,
            workflowId: activeDispatch.workflowId,
            runId: activeDispatch.runId,
            nodeId: activeDispatch.nodeId,
            workerId: assignedWorkerId,
            status: failureStatus,
            attempt: activeDispatch.attempt || 1,
            fenceToken: activeDispatch.fencingToken,
            completedAt: new Date(nowProvider()).toISOString(),
            error: {
              code: errCode,
              message: errMsg,
              retryable: res.status >= 500 || res.status === 429 || res.status === 408,
            },
          });
          const completedFailure = await dispatchStore
            .completeDispatch(db, {
              workerId: assignedWorkerId,
              dispatchId: activeDispatch.dispatchId,
              fencingToken: activeDispatch.fencingToken,
              receipt: failureReceipt,
              nowMs: nowProvider(),
            })
            .catch(() => null);
          if (completedFailure?.accepted && completedFailure.dispatch) {
            return {
              ...completedFailure.dispatch,
              errorCode: completedFailure.dispatch.errorCode || errCode,
              errorMessage: completedFailure.dispatch.errorMessage || errMsg,
            };
          }
          return {
            ...activeDispatch,
            status: failureStatus,
            errorCode: errCode,
            errorMessage: errMsg,
            receipt: failureReceipt,
          };
        }

        const completed = await dispatchStore.completeDispatch(db, {
          workerId: target.workerId,
          dispatchId: activeDispatch.dispatchId,
          fencingToken: activeDispatch.fencingToken,
          receipt: body,
          nowMs: nowProvider(),
        });
        if (!completed.accepted) {
          const err = new Error(`Receipt validation failed: ${(completed.errors || [completed.reason]).join('; ')}`);
          err.code = 'INVALID_RECEIPT';
          throw err;
        }
        return completed.dispatch;
      } catch (err) {
        if (err?.name === 'AbortError') {
          return { ...activeDispatch, status: 'timed_out', _coordinatorTimedOut: true };
        }
        throw err;
      } finally {
        clearTimeout(timeoutHandle);
        if (signal) signal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

/**
 * Deterministically resolves the canonical Gravity consumer profile binding key
 * for a Techne workflow node without any LLM involvement.
 */
export function resolveNodeGravityProfile(node = {}, policy = {}) {
  const explicit =
    node?.gravityProfile ||
    node?.placement?.gravityProfile ||
    policy?.gravityProfile ||
    null;
  if (typeof explicit === 'string' && explicit.trim()) {
    return explicit.trim();
  }

  const kind = String(node?.kind || 'capability_endpoint').trim().toLowerCase();
  const category = String(node?.moduleCategory || node?.capabilityCategory || '').trim().toLowerCase();
  const capabilityId = String(node?.capabilityId || '').trim().toLowerCase();
  const endpointId = String(node?.endpointId || node?.operation || '').trim().toLowerCase();
  const workloadClass = String(node?.placement?.workloadClass || node?.workloadClass || '').trim().toLowerCase();

  if (
    kind === 'ferna_furnace' ||
    category === 'ferna' ||
    capabilityId.includes('ferna') ||
    endpointId.includes('furnace') ||
    endpointId.startsWith('atax_ci_') ||
    endpointId.startsWith('atax_browser_test_') ||
    endpointId.startsWith('atax_fmrl_')
  ) {
    return 'ferna_furnace';
  }
  if (
    kind === 'terra_burrow' ||
    workloadClass === 'persistent_hosting' ||
    endpointId.includes('burrow_deploy') ||
    endpointId.includes('terra_deploy')
  ) {
    return 'terra_burrow';
  }
  if (category === 'terra' || capabilityId.includes('terra') || workloadClass === 'transient_cli') {
    return 'terra_transient';
  }
  if (
    kind === 'hydra_drive' ||
    category === 'hydra' ||
    capabilityId.includes('hydra') ||
    endpointId.includes('hydra_sync')
  ) {
    return 'hydra_sync';
  }
  if (category === 'neura' || capabilityId.includes('neura') || workloadClass === 'inference') {
    return 'neura_inference';
  }
  return 'techne_workflow';
}

/**
 * Maps a Gravity-selected resource descriptor to a canonical dispatch target class.
 * Categorically rejects forbidden compute providers (GitHub Codespaces) at the
 * dispatch boundary as defense-in-depth.
 */
export function mapGravityResourceToTargetClass(resource = null) {
  if (!isObj(resource)) return 'remote_device';
  const provider = String(resource.provider || '').trim().toLowerCase();
  if (isForbiddenComputeProvider(provider)) {
    const err = new Error(`Provider "${provider}" is categorically forbidden for ATAX compute or hosting.`);
    err.code = 'FORBIDDEN_PROVIDER';
    throw err;
  }
  if (isStorageOnlyProvider(provider)) {
    const err = new Error(`Provider "${provider}" is object-storage-only and cannot execute workflow nodes.`);
    err.code = 'STORAGE_PROVIDER_NOT_COMPUTE';
    err.retryable = false;
    throw err;
  }
  const metaTargetClass = String(resource.targetClass || resource.metadata?.targetClass || '').trim();
  const cloudflareHostingTarget = provider === 'cloudflare' && (
    metaTargetClass === 'persistent_hosting' ||
    resource.metadata?.persistentHosting === true ||
    ['hosting', 'deployment', 'persistent_hosting'].includes(String(resource.resourceKind || '').toLowerCase())
  );
  if (
    metaTargetClass === 'cloudflare_worker' ||
    metaTargetClass === 'atax_deployment' ||
    resource.resourceKind === 'cloudflare_worker' ||
    resource.resourceKind === 'atax_deployment' ||
    provider === 'atax_deployment'
  ) {
    const err = new Error('CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN: Cloudflare Workers and ATAX deployments are control-plane only and cannot execute workflow nodes.');
    err.code = 'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN';
    throw err;
  }
  if (cloudflareHostingTarget) return 'persistent_hosting';
  if (TARGET_CLASSES.includes(metaTargetClass)) {
    return metaTargetClass;
  }
  if (provider === 'cloudflare_workers') return 'cloud_remote';
  if (isAtaxRemoteProvider(provider) || resource.resourceKind === 'remote_worker') {
    return 'remote_device';
  }
  if (isGeneralCiComputeProvider(provider)) {
    return 'non_repo_ci';
  }
  if (resource.metadata?.persistentHosting === true && resource.metadata?.ephemeralCompute !== true) {
    return 'persistent_hosting';
  }
  if (['daytona', 'e2b', 'modal', 'fly', 'render', 'railway', 'vercel', 'cloudflare'].includes(provider)) {
    return resource.metadata?.persistentHosting === true ? 'persistent_hosting' : 'cloud_sandbox';
  }
  return 'cloud_remote';
}

/**
 * Pure, deterministic DAG decomposition operating strictly on the persisted
 * immutable workflow definition snapshot. Never invokes an LLM.
 *
 * Computes:
 *  - Node dependency graph & dependents
 *  - Deterministic parallelizable topological waves
 *  - Ready nodes (only unlocked once ALL upstream nodes are durably committed)
 *  - Required Gravity consumer profile, capabilities, budgets, security
 *    restrictions, and side-effect confirmation state per node.
 */
export function decomposeWorkflowGraph({
  workflow = null,
  definitionSnapshot = null,
  runId = null,
  workflowRevision = 1,
  inputs = {},
  completedOutputs = {},
  existingDispatches = [],
  confirmed = false,
  nowMs = Date.now(),
} = {}) {
  const definition = isObj(definitionSnapshot)
    ? definitionSnapshot
    : isObj(workflow?.definition)
      ? workflow.definition
      : { nodes: [], edges: [] };

  const nodes = Array.isArray(definition.nodes) ? definition.nodes : [];
  const edges = Array.isArray(definition.edges) ? definition.edges : [];
  const policy = isObj(definition.policy) ? definition.policy : {};
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  // Build deterministic dependency & dependent maps
  const depsByNode = new Map();
  const dependentsByNode = new Map();
  for (const n of nodes) {
    depsByNode.set(n.id, new Set());
    dependentsByNode.set(n.id, new Set());
  }
  for (const edge of edges) {
    if (depsByNode.has(edge.target) && nodeById.has(edge.source)) {
      depsByNode.get(edge.target).add(edge.source);
      dependentsByNode.get(edge.source).add(edge.target);
    }
  }
  for (const n of nodes) {
    if (isObj(n.inputBindings)) {
      for (const binding of Object.values(n.inputBindings)) {
        if (isObj(binding) && typeof binding.fromNode === 'string' && nodeById.has(binding.fromNode)) {
          depsByNode.get(n.id).add(binding.fromNode);
          dependentsByNode.get(binding.fromNode).add(n.id);
        }
      }
    }
  }

  // Compute deterministic topological waves (Kahn's algorithm, lexicographically sorted)
  const inDegree = new Map();
  for (const [nId, deps] of depsByNode.entries()) {
    inDegree.set(nId, deps.size);
  }
  const waves = [];
  const placed = new Set();
  while (placed.size < nodes.length) {
    const wave = Array.from(inDegree.entries())
      .filter(([nId, deg]) => !placed.has(nId) && deg === 0)
      .map(([nId]) => nId)
      .sort((a, b) => a.localeCompare(b));
    if (wave.length === 0) {
      const err = new Error('Cannot deterministically decompose cyclic workflow graph.');
      err.code = 'WORKFLOW_CYCLE_DETECTED';
      throw err;
    }
    waves.push(wave);
    for (const nId of wave) {
      placed.add(nId);
      for (const depOf of dependentsByNode.get(nId) || []) {
        inDegree.set(depOf, Math.max(0, (inDegree.get(depOf) || 0) - 1));
      }
    }
  }

  // Index existing durable dispatches per node (including workflow_chunk)
  const dispatchesByNode = new Map();
  const completedMap = completedOutputs instanceof Map
    ? completedOutputs
    : new Map(Object.entries(isObj(completedOutputs) ? completedOutputs : {}));

  for (const d of Array.isArray(existingDispatches) ? existingDispatches : []) {
    if (!d?.nodeId) continue;
    if (!dispatchesByNode.has(d.nodeId)) dispatchesByNode.set(d.nodeId, []);
    dispatchesByNode.get(d.nodeId).push(d);
    const chunkNodeOrder = Array.isArray(d.envelope?.inputs?.value?.nodeOrder) ? d.envelope.inputs.value.nodeOrder : null;
    if (d.envelope?.executionKind === 'workflow_chunk' && chunkNodeOrder) {
      const chunkOut = isObj(d.receipt?.output) && Object.prototype.hasOwnProperty.call(d.receipt.output, 'value') ? d.receipt.output.value : d.receipt?.output;
      const nodeResults = isObj(chunkOut?.nodeResults) ? chunkOut.nodeResults : null;
      for (const memberId of chunkNodeOrder) {
        if (!dispatchesByNode.has(memberId)) dispatchesByNode.set(memberId, []);
        dispatchesByNode.get(memberId).push(d);
        const mr = nodeResults && isObj(nodeResults[memberId]) ? nodeResults[memberId] : null;
        const memberDone = mr ? (mr.status === 'completed' || mr.status === 'succeeded') : (d.status === 'succeeded');
        if (memberDone && !completedMap.has(memberId)) {
          completedMap.set(memberId, mr ? (mr.output ?? null) : (chunkOut?.finalOutput ?? chunkOut ?? null));
        }
      }
    }
  }

  // Also treat any node with a durably succeeded dispatch receipt as completed
  for (const [nId, list] of dispatchesByNode.entries()) {
    const okDispatch = list.find((d) => d.status === 'succeeded' && isObj(d.receipt) && d.envelope?.executionKind !== 'workflow_chunk');
    if (okDispatch && !completedMap.has(nId)) {
      const val =
        isObj(okDispatch.receipt.output) && Object.prototype.hasOwnProperty.call(okDispatch.receipt.output, 'value')
          ? okDispatch.receipt.output.value
          : okDispatch.receipt.output;
      completedMap.set(nId, val);
    }
  }

  const plannedNodes = [];
  const readyNodes = [];
  let anyCancelled = false;
  let anyTerminalFailure = false;

  for (let waveIndex = 0; waveIndex < waves.length; waveIndex += 1) {
    for (const nodeId of waves[waveIndex]) {
      const node = nodeById.get(nodeId);
      const dependencies = Array.from(depsByNode.get(nodeId) || []).sort();
      const dependents = Array.from(dependentsByNode.get(nodeId) || []).sort();
      const nodeDispatches = (dispatchesByNode.get(nodeId) || []).slice().sort((a, b) => (a.attempt || 1) - (b.attempt || 1));
      const latestDispatch = nodeDispatches[nodeDispatches.length - 1] || null;
      const maxAttempts = Math.min(
        MAX_ALLOWED_ATTEMPTS,
        Math.max(1, Number(node?.placement?.maxAttempts ?? policy?.placement?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) || DEFAULT_MAX_ATTEMPTS)
      );
      const timeoutMs = Math.max(500, Number(node?.timeoutMs ?? policy?.nodeTimeoutMs ?? 30_000) || 30_000);
      const leaseSeconds = Math.max(10, Math.min(900, Number(node?.placement?.leaseSeconds ?? policy?.placement?.leaseSeconds ?? DEFAULT_LEASE_SECONDS) || DEFAULT_LEASE_SECONDS));
      const gravityProfile = resolveNodeGravityProfile(node, policy);
      const requiredCapabilities = Array.from(
        new Set(
          [
            ...(Array.isArray(node?.placement?.requiredCapabilities) ? node.placement.requiredCapabilities : []),
            ...(Array.isArray(node?.requiredCapabilities) ? node.requiredCapabilities : []),
          ]
            .map((c) => String(c || '').trim())
            .filter(Boolean)
        )
      ).sort();
      const confirmationRequired = Boolean(node?.confirmationRequired || node?.sideEffects === true);
      const confirmationSatisfied = !confirmationRequired || Boolean(confirmed || node?.confirmed === true);

      let state = 'blocked_upstream';
      const allDepsCompleted = dependencies.every((depId) => completedMap.has(depId));
      const anyDepFailed = dependencies.some((depId) => {
        const depList = dispatchesByNode.get(depId) || [];
        const depLatest = depList[depList.length - 1];
        return depLatest && (depLatest.status === 'failed' || depLatest.status === 'cancelled' || depLatest.status === 'timed_out') && !completedMap.has(depId);
      });

      if (completedMap.has(nodeId)) {
        state = 'completed';
      } else if (latestDispatch?.status === 'cancelled' || latestDispatch?.cancelRequested) {
        state = 'cancelled';
        anyCancelled = true;
      } else if (latestDispatch && (latestDispatch.status === 'pending' || latestDispatch.status === 'accepted' || latestDispatch.status === 'running')) {
        state = 'in_flight';
      } else if (
        latestDispatch &&
        (latestDispatch.status === 'failed' || latestDispatch.status === 'timed_out' || latestDispatch.status === 'rejected' || latestDispatch.status === 'expired') &&
        ((latestDispatch.attempt || 1) >= maxAttempts || (latestDispatch.receipt?.error?.retryable === false))
      ) {
        state = 'failed';
        anyTerminalFailure = true;
      } else if (anyDepFailed) {
        state = 'blocked_upstream_failure';
      } else if (allDepsCompleted) {
        state = confirmationSatisfied ? 'ready' : 'awaiting_confirmation';
      }

      const planEntry = {
        nodeId,
        kind: node.kind || 'capability_endpoint',
        waveIndex,
        dependencies,
        dependents,
        gravityProfile,
        requiredCapabilities,
        budgets: {
          timeoutMs,
          leaseSeconds,
          maxAttempts,
          attemptCount: nodeDispatches.length,
        },
        securityRestrictions: {
          forbidCodespaces: true,
          forbidRepoCiGeneralCompute: true,
          forbidHeavySupabaseEdge: true,
          secretFreeEnvelope: true,
        },
        confirmationRequired,
        confirmationSatisfied,
        state,
        latestDispatchId: latestDispatch?.dispatchId || null,
        latestDispatchStatus: latestDispatch?.status || null,
      };
      plannedNodes.push(planEntry);
      if (state === 'ready') {
        readyNodes.push(planEntry);
      }
    }
  }

  const allCompleted = plannedNodes.length > 0 && plannedNodes.every((n) => n.state === 'completed');
  const terminalState = anyCancelled
    ? 'cancelled'
    : allCompleted
      ? 'completed'
      : anyTerminalFailure
        ? 'failed'
        : 'in_progress';

  return {
    deterministic: true,
    decomposedAt: new Date(nowMs).toISOString(),
    workflowId: workflow?.id || null,
    workflowRevision: Number(workflowRevision || workflow?.revision || 1),
    runId: runId || null,
    totalNodes: plannedNodes.length,
    waves,
    nodes: plannedNodes,
    readyNodes,
    parallelizableNodeIds: readyNodes.map((n) => n.nodeId),
    completedNodeIds: plannedNodes.filter((n) => n.state === 'completed').map((n) => n.nodeId),
    terminalState,
    hasInputs: isObj(inputs) && Object.keys(inputs).length > 0,
  };
}

/**
 * Unified adapter for non-repository external CI providers
 * (CircleCI, Semaphore, Buildkite, AppVeyor) reusing PR #2049's
 * `dispatchCapabilityArtifactToCi`. Rejects repo-hosted CI and Codespaces.
 */
export function createNonRepoCiTargetAdapter({
  dispatchStore = defaultWorkflowDispatchStore,
  dispatchArtifact = dispatchCapabilityArtifactToCi,
  env = {},
  fetcher = globalThis.fetch,
} = {}) {
  return {
    targetClass: 'non_repo_ci',

    async execute({ db, target, dispatch, envelope, nowProvider = () => Date.now() }) {
      const provider = String(
        dispatch?.selectedProvider || envelope?.gravity?.provider || target?.provider || ''
      ).trim().toLowerCase();
      if (isForbiddenComputeProvider(provider)) {
        const err = new Error(`Provider "${provider}" is forbidden for workflow execution.`);
        err.code = 'FORBIDDEN_PROVIDER';
        throw err;
      }
      if (!isGeneralCiComputeProvider(provider)) {
        const err = new Error(
          `Provider "${provider || 'unknown'}" is not an eligible non-repository CI provider (allowed: circleci, semaphore, buildkite, appveyor).`
        );
        err.code = 'INELIGIBLE_CI_PROVIDER';
        throw err;
      }

      const claimed = await dispatchStore.claimDispatchForConsumer(db, {
        consumerId: target?.workerId || `${provider}:ci`,
        targetClasses: ['non_repo_ci'],
        dispatchId: dispatch.dispatchId,
        leaseSeconds: envelope.policy?.leaseSeconds || DEFAULT_LEASE_SECONDS,
        nowMs: nowProvider(),
      });
      const activeDispatch = claimed || dispatch;
      const startedAt = new Date(nowProvider()).toISOString();

      const runtimeEnv = isObj(target?.env) ? target.env : env;
      const profileId = String(envelope?.gravity?.profileId || 'techne.workflow.v1').trim().toLowerCase();
      const rawCap = String(envelope?.nodeSpec?.capabilityId || '').trim().toLowerCase();
      const resolvedCapability = rawCap.startsWith('module-')
        ? rawCap
        : profileId.startsWith('hydra')
          ? 'module-hydra'
          : profileId.startsWith('terra')
            ? 'module-terra'
            : profileId.startsWith('ferna')
              ? 'module-ferna'
              : 'module-techne';
      const inputVal = isObj(envelope?.inputs?.value) ? envelope.inputs.value : {};
      const ownerPrincipal = target?.principal || resolveInternalOwnerPrincipal(runtimeEnv);
      const accounts = Array.isArray(target?.accounts)
        ? target.accounts
        : (ownerPrincipal ? buildUnifiedAccounts(runtimeEnv || {}, ownerPrincipal, []) : []);
      const credentialLookup =
        typeof target?.credentialLookup === 'function'
          ? target.credentialLookup
          : (prov, alias) => resolveUnifiedCredential(runtimeEnv || {}, ownerPrincipal, prov, alias);
      const preferredCiProviders = [provider, ...NON_REPO_CI_PROVIDERS.filter((p) => p !== provider)];

      const targetRepo = String(inputVal.repository || inputVal.TARGET_REPOSITORY || runtimeEnv?.HYDRA_MIRROR_WORKFLOW_REPO || 'dinilmusick/ATAX');
      const ataxJob =
        String(inputVal.artifactSlug || '').toLowerCase().includes('b2') ||
        String(inputVal.workloadType || '').toLowerCase() === 'hydra_b2_backup'
          ? 'hydra_b2_backup'
          : (resolvedCapability === 'module-hydra' ? 'hydra_gitlab_mirror' : '');
      const ghAlias = String(inputVal.githubAccount || 'DINILMUSICK').toUpperCase();
      const glAlias = String(inputVal.gitlabAccount || 'TODADJP').toUpperCase();
      const b2Alias = String(inputVal.b2Account || 'TODADJP').toUpperCase();
      const vaultGrants = Array.isArray(inputVal.vaultGrants) && inputVal.vaultGrants.length > 0
        ? inputVal.vaultGrants
        : (resolvedCapability === 'module-hydra'
            ? [
                { envVar: 'HYDRA_GITHUB_TOKEN', provider: 'github', alias: ghAlias, field: 'token' },
                ...(ataxJob === 'hydra_b2_backup'
                  ? [
                      { envVar: 'HYDRA_B2_KEY_ID', provider: 'backblaze_b2', alias: b2Alias, field: 'accountId' },
                      { envVar: 'HYDRA_B2_APP_KEY', provider: 'backblaze_b2', alias: b2Alias, field: 'token' },
                    ]
                  : [{ envVar: 'HYDRA_GITLAB_TOKEN', provider: 'gitlab', alias: glAlias, field: 'token' }]),
              ]
            : []);
      const hasSigningSecret = Boolean(
        runtimeEnv?.ATAX_VAULT_LEASE_SIGNING_SECRET ||
        runtimeEnv?.MCP_SHARED_TOKEN_SHA256 ||
        runtimeEnv?.ATAX_SUPABASE_SECRET_KEY ||
        runtimeEnv?.SUPABASE_SERVICE_ROLE_KEY ||
        runtimeEnv?.ATAX_PROXY_SHARED_TOKEN
      );
      let vaultLease = null;
      if (hasSigningSecret && ownerPrincipal && vaultGrants.length > 0) {
        vaultLease = await mintVaultCredentialLease({
          env: runtimeEnv,
          principal: ownerPrincipal,
          scope: ataxJob || resolvedCapability,
          jobId: activeDispatch.dispatchId,
          grants: vaultGrants,
        });
      }
      const ciParameters = resolvedCapability === 'module-hydra'
        ? {
            atax_job: ataxJob,
            atax_vault_broker_url: vaultLease?.brokerUrl || '',
            atax_vault_lease_token: vaultLease?.leaseToken || '',
            target_repository: targetRepo,
            github_account: ghAlias,
            b2_bucket: String(inputVal.b2Bucket || 'atax-github-backups'),
            drive_id: String(inputVal.driveId || ''),
            max_repos: Math.max(1, Math.min(200, Math.floor(Number(inputVal.maxRepos || 50)))),
          }
        : null;
      const ciResult = await dispatchArtifact({
        db,
        env: runtimeEnv,
        fetcher,
        accounts,
        credentialLookup,
        capability: resolvedCapability,
        capabilitySlug: resolvedCapability,
        artifactSlug: typeof inputVal.artifactSlug === 'string' ? inputVal.artifactSlug : null,
        repository: targetRepo,
        ref: String(inputVal.ref || 'main'),
        preferredCiProviders,
        providerOrder: [provider],
        forbidGitHubCi: true,
        allowAutonomousFmrlLastResort: false,
        variables: {
          RUN_ID: envelope.runId,
          DISPATCH_ID: activeDispatch.dispatchId,
          NODE_ID: envelope.nodeId,
          WORKFLOW_ID: envelope.workflowId,
          GRAVITY_PROFILE_ID: envelope?.gravity?.profileId || 'techne.workflow.v1',
          ...(inputVal.driveId ? { DRIVE_ID: String(inputVal.driveId) } : {}),
          ...(inputVal.repository ? { TARGET_REPOSITORY: String(inputVal.repository) } : {}),
          ...(inputVal.maxRepos ? { MAX_REPOS: String(inputVal.maxRepos) } : {}),
          ...(inputVal.githubAccount ? { GITHUB_ACCOUNT: String(inputVal.githubAccount) } : {}),
          ...(inputVal.b2Bucket ? { B2_BUCKET: String(inputVal.b2Bucket) } : {}),
          ...(vaultLease ? {
            ATAX_VAULT_BROKER_URL: vaultLease.brokerUrl,
            ATAX_VAULT_LEASE_TOKEN: vaultLease.leaseToken,
            VAULT_INVARIANT_RULE_ID: VAULT_SOLE_PROVIDER_INVARIANT.ruleId,
          } : {}),
        },
        ...(ciParameters ? { parameters: ciParameters } : {}),
        inputs: inputVal,
      });

      const ok = Boolean(ciResult?.ok !== false && ciResult?.status !== 'failed');
      const receipt = createExecutionReceipt({
        dispatchId: activeDispatch.dispatchId,
        workflowId: envelope.workflowId,
        runId: envelope.runId,
        nodeId: envelope.nodeId,
        workerId: activeDispatch.targetWorkerId || target?.workerId || `${provider}:ci`,
        status: ok ? 'succeeded' : 'failed',
        attempt: activeDispatch.attempt,
        fenceToken: activeDispatch.fencingToken,
        startedAt,
        completedAt: new Date(nowProvider()).toISOString(),
        output: ok ? ciResult : null,
        error: ok
          ? null
          : {
              code: ciResult?.errorCode || 'CI_DISPATCH_FAILED',
              message: ciResult?.error || `Non-repo CI provider "${provider}" failed.`,
              retryable: ciResult?.retryable !== false,
            },
        evidence: [`provider:${provider}`, `adapter:non_repo_ci`, `dispatch:${activeDispatch.dispatchId}`],
        gravity: envelope.gravity || null,
      });

      const completed = await dispatchStore.completeDispatch(db, {
        workerId: activeDispatch.targetWorkerId || target?.workerId || `${provider}:ci`,
        dispatchId: activeDispatch.dispatchId,
        fencingToken: activeDispatch.fencingToken,
        receipt,
        nowMs: nowProvider(),
      });
      return completed.dispatch || { ...activeDispatch, status: receipt.status, receipt };
    },
  };
}

/**
 * Legacy adapter retained only to fail closed for persisted/third-party callers.
 * Cloudflare Workers are the ATAX control plane and must never execute workflow nodes.
 */
export function createCloudflareWorkerTargetAdapter() {
  return {
    targetClass: 'cloudflare_worker',
    async execute() {
      const err = new Error('CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN: Cloudflare Workers cannot execute workflow workloads.');
      err.code = 'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN';
      throw err;
    },
  };
}

/**
 * Unified adapter for cloud sandboxes (`cloud_sandbox`) and persistent hosting
 * deployments (`persistent_hosting`). Enforces exact provider match against the
 * Gravity routing decision and categorically blocks Codespaces.
 */
export function createGenericComputeTargetAdapter({
  targetClass = 'cloud_sandbox',
  dispatchStore = defaultWorkflowDispatchStore,
  executor = null,
} = {}) {
  return {
    targetClass,
    executorConfigured: typeof executor === 'function',

    async execute({ db, target, dispatch, envelope, nowProvider = () => Date.now() }) {
      const selectedProvider = String(
        dispatch?.selectedProvider || envelope?.gravity?.provider || target?.provider || ''
      ).trim().toLowerCase();
      if (isForbiddenComputeProvider(selectedProvider)) {
        const err = new Error(`Provider "${selectedProvider}" is categorically forbidden.`);
        err.code = 'FORBIDDEN_PROVIDER';
        throw err;
      }

      const consumerId = target?.workerId || `${selectedProvider || targetClass}:consumer`;
      const claimed = await dispatchStore.claimDispatchForConsumer(db, {
        consumerId,
        targetClasses: [targetClass],
        dispatchId: dispatch.dispatchId,
        leaseSeconds: envelope.policy?.leaseSeconds || DEFAULT_LEASE_SECONDS,
        nowMs: nowProvider(),
      });
      const activeDispatch = claimed || dispatch;
      const startedAt = new Date(nowProvider()).toISOString();

      try {
        if (typeof executor !== 'function') {
          const err = new Error(`No executor configured for targetClass "${targetClass}" (provider=${selectedProvider}).`);
          err.code = 'TARGET_EXECUTOR_MISSING';
          err.retryable = true;
          throw err;
        }
        const out = await executor({ target, dispatch: activeDispatch, envelope, provider: selectedProvider });
        const receipt = createExecutionReceipt({
          dispatchId: activeDispatch.dispatchId,
          workflowId: envelope.workflowId,
          runId: envelope.runId,
          nodeId: envelope.nodeId,
          workerId: consumerId,
          status: 'succeeded',
          attempt: activeDispatch.attempt,
          fenceToken: activeDispatch.fencingToken,
          startedAt,
          completedAt: new Date(nowProvider()).toISOString(),
          output: out,
          evidence: [`provider:${selectedProvider}`, `adapter:${targetClass}`, `dispatch:${activeDispatch.dispatchId}`],
          gravity: envelope.gravity || null,
        });
        const completed = await dispatchStore.completeDispatch(db, {
          workerId: consumerId,
          dispatchId: activeDispatch.dispatchId,
          fencingToken: activeDispatch.fencingToken,
          receipt,
          nowMs: nowProvider(),
        });
        return completed.dispatch || { ...activeDispatch, status: 'succeeded', receipt };
      } catch (err) {
        const receipt = createExecutionReceipt({
          dispatchId: activeDispatch.dispatchId,
          workflowId: envelope.workflowId,
          runId: envelope.runId,
          nodeId: envelope.nodeId,
          workerId: consumerId,
          status: 'failed',
          attempt: activeDispatch.attempt,
          fenceToken: activeDispatch.fencingToken,
          startedAt,
          completedAt: new Date(nowProvider()).toISOString(),
          error: {
            code: err?.code || 'PROVIDER_EXECUTION_FAILED',
            message: err?.message || `Provider "${selectedProvider}" execution failed.`,
            retryable: err?.retryable !== false,
          },
          evidence: [`provider:${selectedProvider}`, `adapter:${targetClass}`],
          gravity: envelope.gravity || null,
        });
        const completed = await dispatchStore.completeDispatch(db, {
          workerId: consumerId,
          dispatchId: activeDispatch.dispatchId,
          fencingToken: activeDispatch.fencingToken,
          receipt,
          nowMs: nowProvider(),
        });
        return completed.dispatch || { ...activeDispatch, status: 'failed', receipt };
      }
    },
  };
}

/**
 * Main coordinator-side Distributed Workflow Dispatcher.
 * Integrates fleet placement, Recursive FMRL v2.1, durable dispatch records,
 * reconciliation before retry, and target adapters.
 */
export function createDistributedWorkflowDispatcher({
  dispatchStore = defaultWorkflowDispatchStore,
  listTargets = null,
  adapters = null,
  localWorkerStore = null,
  listDeployments = null,
  cloudRemoteTargets = [],
  gravityPool = null,
  routeCompute = null,
  env = {},
  fetcher = null,
  getAuthHeader = null,
  pollIntervalMs = 25,
  nowProvider = () => Date.now(),
} = {}) {
  const adapterByClass = new Map();
  const defaultAdapters = [
    createRemoteDeviceTargetAdapter({ dispatchStore, pollIntervalMs }),
    createHttpPushTargetAdapter({ targetClass: 'cloud_remote', fetcher, getAuthHeader, dispatchStore, env }),
    createNonRepoCiTargetAdapter({ dispatchStore, env, fetcher }),
    createGenericComputeTargetAdapter({ targetClass: 'cloud_sandbox', dispatchStore }),
    createGenericComputeTargetAdapter({ targetClass: 'persistent_hosting', dispatchStore }),
  ];
  for (const a of defaultAdapters) {
    adapterByClass.set(a.targetClass, a);
  }
  if (adapters && typeof adapters === 'object') {
    for (const [cls, adapter] of Object.entries(adapters)) {
      if (adapter && typeof adapter.execute === 'function') {
        adapterByClass.set(cls, adapter);
      }
    }
  }

  const effectiveListDeployments = typeof listDeployments === 'function'
    ? listDeployments
    : async (runtimeEnv = env, runtimeDb = null) => {
        const activeDb = runtimeDb || runtimeEnv?.__ledgerDb || env?.__ledgerDb || null;
        if (activeDb && typeof activeDb.request === 'function') {
          try {
            const rows = await activeDb.request(
              'atax_workers?status=eq.active&select=worker_id,app_url,status,last_heartbeat_at,active_invocations,metadata'
            );
            if (Array.isArray(rows)) return rows;
          } catch {
            // Fall back to direct REST lookup when env credentials are provided.
          }
        }
        const activeEnv = runtimeEnv && typeof runtimeEnv === 'object' ? runtimeEnv : env;
        const sbUrl = String(activeEnv?.ATAX_SUPABASE_URL || activeEnv?.SUPABASE_URL || env?.ATAX_SUPABASE_URL || env?.SUPABASE_URL || '').trim().replace(/\/+$/, '');
        const sbKey = String(activeEnv?.ATAX_SUPABASE_SECRET_KEY || activeEnv?.SUPABASE_SERVICE_ROLE_KEY || env?.ATAX_SUPABASE_SECRET_KEY || env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
        const activeFetch = typeof fetcher === 'function' ? fetcher : globalThis.fetch;
        if (!sbUrl || !sbKey || typeof activeFetch !== 'function') return [];
        const res = await activeFetch(
          `${sbUrl}/rest/v1/atax_workers?status=eq.active&select=worker_id,app_url,status,last_heartbeat_at,active_invocations,metadata`,
          {
            method: 'GET',
            headers: {
              apikey: sbKey,
              Authorization: `Bearer ${sbKey}`,
              Accept: 'application/json',
            },
          }
        );
        if (!res.ok) return [];
        const rows = await res.json().catch(() => []);
        return Array.isArray(rows) ? rows : [];
      };

  async function resolveTargets(workflow = null, runtimeEnv = env, runtimeDb = null) {
    if (typeof listTargets === 'function') {
      const raw = await listTargets();
      return (Array.isArray(raw) ? raw : [])
        .map((t) => normalizeExecutionTarget(t, { nowMs: nowProvider() }))
        .filter(Boolean);
    }
    return listNormalizedExecutionTargets({
      localWorkerStore,
      listDeployments: () => effectiveListDeployments(runtimeEnv, runtimeDb),
      cloudRemoteTargets,
      dispatchStore,
      nowMs: nowProvider(),
    });
  }

  /**
   * Resolves placement for a workflow node and, if remote, runs durable dispatch
   * with FMRL v2.1 inheritance, reconciliation-before-retry, and receipt validation.
   */
  async function dispatchNode({
    db,
    principal,
    workflow,
    run,
    node,
    nodeInput,
    placementPolicy = null,
    fmrlParent = null,
    timeoutMs = 30_000,
    signal = null,
  }) {
    const effectivePlacement = {
      ...(isObj(placementPolicy) ? placementPolicy : {}),
      ...(isObj(node?.placement) ? node.placement : {}),
    };
    const mode = effectivePlacement.mode || 'local_only';

    if (mode === 'local_only') {
      return {
        executedRemotely: false,
        placement: { mode: 'local_only', decision: 'local', reason: 'explicit_local_only' },
      };
    }

    // 1. Reconcile existing dispatches for (run.id, node.id) BEFORE creating any new dispatch
    await dispatchStore.reconcileExpiredLeases(db, { runId: run.id, nowMs: nowProvider() });
    const existingForRun = await dispatchStore.listDispatchesForRun(db, {
      ownerId: principal.id,
      runId: run.id,
    });
    const existingForNode = existingForRun.filter((d) => d.nodeId === node.id);

    // If a previous attempt already succeeded (e.g., coordinator restarted after receipt arrived),
    // reuse its validated receipt without re-executing!
    const succeededAttempt = existingForNode.find((d) => d.status === 'succeeded' && isObj(d.receipt));
    if (succeededAttempt) {
      return {
        executedRemotely: true,
        reusedExistingReceipt: true,
        dispatch: succeededAttempt,
        receipt: succeededAttempt.receipt,
        output: isObj(succeededAttempt.receipt.output) && Object.prototype.hasOwnProperty.call(succeededAttempt.receipt.output, 'value') ? succeededAttempt.receipt.output.value : succeededAttempt.receipt.output,
        placement: {
          mode,
          decision: 'remote',
          targetClass: succeededAttempt.targetClass,
          workerId: succeededAttempt.targetWorkerId,
          reason: 'reconciled_existing_succeeded_dispatch',
        },
      };
    }

    const targets = await resolveTargets(workflow);
    const executionKind = node.kind === 'sub_workflow' ? 'sub_workflow' : 'workflow_node';
    const maxAttempts = Math.min(
      MAX_ALLOWED_ATTEMPTS,
      Math.max(1, Number(effectivePlacement.maxAttempts) || DEFAULT_MAX_ATTEMPTS)
    );
    const leaseSeconds = Number(effectivePlacement.leaseSeconds) || DEFAULT_LEASE_SECONDS;

    // Build / spawn FMRL v2.1 child envelope
    const rootFmrl = fmrlParent || createRecursiveEnvelope({
      runId: run.id,
      parentRunId: 'root',
      rootRunId: run.id,
      depth: 0,
      maxDepth: FMRL_DEFAULT_MAX_DEPTH,
      cycleGuard: [workflow.id],
      budgetRemaining: 100,
      scarcityTierCap: 'tier_4_local_worker',
    });

    const subtaskKey = node.kind === 'sub_workflow' && node.subWorkflowId
      ? node.subWorkflowId
      : `${workflow.id}:${node.id}`;

    const childFmrl = spawnChildEnvelope(rootFmrl, {
      subtaskKey,
      requestedTier: effectivePlacement.scarcityTierCap || null,
      childRunId: `${run.id}:${node.id}`,
    });
    if (!childFmrl.ok) {
      const err = new Error(`FMRL recursion policy rejected delegation: ${childFmrl.error || childFmrl.code}`);
      err.code = childFmrl.code || 'FMRL_RECURSION_BLOCKED';
      throw err;
    }

    const fmrlCheck = validateFmrlInheritance(childFmrl.envelope, rootFmrl);
    if (!fmrlCheck.valid) {
      const err = new Error(`FMRL inheritance violation: ${fmrlCheck.errors.join(' ')}`);
      err.code = 'FMRL_INHERITANCE_INVALID';
      throw err;
    }

    const failedWorkerIds = new Set(
      existingForNode
        .filter((d) => d.status === 'failed' || d.status === 'expired' || d.status === 'rejected')
        .map((d) => d.targetWorkerId)
        .filter(Boolean)
    );
    const failedProviders = new Set(
      existingForNode
        .filter((d) => d.status === 'failed' || d.status === 'expired' || d.status === 'rejected')
        .map((d) => d.selectedProvider)
        .filter(Boolean)
    );
    const failedResourceIds = new Set(
      existingForNode
        .filter((d) => d.status === 'failed' || d.status === 'expired' || d.status === 'rejected')
        .map((d) => d.selectedResourceId || d.targetWorkerId)
        .filter(Boolean)
    );

    let lastFailure = null;
    let startAttempt = existingForNode.length > 0
      ? Math.max(...existingForNode.map((d) => Number(d.attempt || 1)))
      : 0;

    // Check if the latest attempt is still active (accepted/running with valid lease) -> await it first!
    const inFlight = existingForNode.find((d) => d.status === 'accepted' || d.status === 'running' || d.status === 'pending');
    if (inFlight) {
      const adapter = adapterByClass.get(inFlight.targetClass);
      if (adapter) {
        const settled = await adapter.execute({
          db,
          target: targets.find((t) => t.workerId === inFlight.targetWorkerId) || { workerId: inFlight.targetWorkerId },
          dispatch: inFlight,
          envelope: inFlight.envelope,
          timeoutMs,
          nowProvider,
          signal,
        });
        if (settled?.status === 'succeeded' && isObj(settled.receipt)) {
          return {
            executedRemotely: true,
            reusedExistingReceipt: true,
            dispatch: settled,
            receipt: settled.receipt,
            output: isObj(settled.receipt.output) && Object.prototype.hasOwnProperty.call(settled.receipt.output, 'value') ? settled.receipt.output.value : settled.receipt.output,
            placement: {
              mode,
              decision: 'remote',
              targetClass: settled.targetClass,
              workerId: settled.targetWorkerId,
              reason: 'reconciled_in_flight_dispatch',
            },
          };
        }
        if (settled?.status === 'cancelled') {
          const err = new Error('Distributed dispatch was cancelled.');
          err.code = 'DISPATCH_CANCELLED';
          throw err;
        }
        lastFailure = {
          code: settled?.errorCode || settled?.receipt?.error?.code || 'DISPATCH_FAILED',
          message: settled?.errorMessage || settled?.receipt?.error?.message || `Dispatch ended with status ${settled?.status}.`,
        };
        if (inFlight.targetWorkerId) failedWorkerIds.add(inFlight.targetWorkerId);
      }
    }

    for (let attempt = startAttempt + 1; attempt <= maxAttempts; attempt += 1) {
      // Workstream 5: When a unified Gravity pool or router is configured,
      // obtain a real Gravity decision and re-evaluate on retries instead of
      // blindly retrying the same failed provider.
      let gravityMeta = null;
      let gravityTargetOverride = null;
      if (gravityPool || typeof routeCompute === 'function') {
        const deterministicRoutingCodes = new Set([
          'TARGET_EXECUTOR_MISSING',
          'STORAGE_PROVIDER_NOT_COMPUTE',
          'FORBIDDEN_PROVIDER',
          'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN',
        ]);
        let gDecision = await selectExecutableGravityTarget({
          node: { ...node, placement: effectivePlacement },
          workflow,
          policy: workflow?.definition?.policy || {},
          excludeResourceIds: Array.from(failedResourceIds),
          excludeProviders: Array.from(failedProviders),
          estimatedDurationSeconds: effectivePlacement.estimatedDurationSeconds ?? Math.ceil((Number(timeoutMs) || 30_000) / 1000),
        });
        for (const p of gDecision?.quarantinedProviders || []) failedProviders.add(p);
        for (const r of gDecision?.quarantinedResourceIds || []) failedResourceIds.add(r);
        if (!gDecision?.ok && failedProviders.size > 0 && !deterministicRoutingCodes.has(lastFailure?.code)) {
          gDecision = await selectComputeViaGravity({
            node: { ...node, placement: effectivePlacement },
            workflow,
            policy: workflow?.definition?.policy || {},
            excludeResourceIds: Array.from(failedResourceIds),
            excludeProviders: [],
            estimatedDurationSeconds: effectivePlacement.estimatedDurationSeconds ?? Math.ceil((Number(timeoutMs) || 30_000) / 1000),
          });
        }
        if (gDecision?.ok && gDecision.selected) {
          const gTargetClass = mapGravityResourceToTargetClass(gDecision.selected);
          const gWorkerId = gDecision.selected.workerId || gDecision.selected.metadata?.workerId || gDecision.selected.resourceId || gDecision.selected.id;
          gravityMeta = {
            profileId: gDecision.profileId || resolveNodeGravityProfile(node, workflow?.definition?.policy || {}),
            provider: gDecision.selected.provider || null,
            account: gDecision.selected.account || gDecision.selected.accountId || gDecision.selected.metadata?.accountAlias || null,
            resourceId: gDecision.selected.resourceId || gDecision.selected.id || null,
            targetClass: gTargetClass,
            decisionId: gDecision.decisionId || null,
          };
          gravityTargetOverride = {
            workerId: gWorkerId,
            targetClass: gTargetClass,
            provider: gDecision.selected.provider || null,
            platform: gDecision.selected.metadata?.platform || null,
            appUrl: gDecision.selected.metadata?.appUrl || null,
            endpointIdentity: gDecision.selected.metadata?.endpointIdentity || `gravity://${gWorkerId}`,
          };
        }
      }

      const currentTargets = attempt === startAttempt + 1 ? targets : await resolveTargets(workflow);
      const placementResult = gravityTargetOverride
        ? {
            ok: true,
            location: 'remote',
            mode,
            target: currentTargets.find((t) => t.workerId === gravityTargetOverride.workerId) || gravityTargetOverride,
            score: 0,
            reason: `gravity_selected:${gravityMeta.provider}:${gravityMeta.resourceId}`,
          }
        : selectExecutionPlacement({
            placement: { ...effectivePlacement, mode },
            targets: currentTargets,
            ownerSubject: principal.id,
            estimatedDurationSeconds: effectivePlacement.estimatedDurationSeconds ?? Math.ceil((Number(timeoutMs) || 30_000) / 1000),
            excludeWorkerIds: Array.from(failedWorkerIds),
            nowMs: nowProvider(),
          });

      // If no alternative worker remained after exclusions, retry without exclusions if still allowed
      let selected = placementResult;
      if (!placementResult.ok && failedWorkerIds.size > 0) {
        selected = selectExecutionPlacement({
          placement: { ...effectivePlacement, mode },
          targets: currentTargets,
          ownerSubject: principal.id,
          estimatedDurationSeconds: effectivePlacement.estimatedDurationSeconds ?? Math.ceil((Number(timeoutMs) || 30_000) / 1000),
          excludeWorkerIds: [],
          nowMs: nowProvider(),
        });
      }

      if (selected.ok && selected.location === 'local') {
        return {
          executedRemotely: false,
          placement: {
            mode,
            decision: 'local',
            reason: selected.reason || 'fallback_local',
          },
        };
      }

      if (!selected.ok || !selected.target) {
        const err = new Error(
          `No eligible remote execution target for node "${node.id}" (mode=${mode}, reason=${selected.reason}).`
        );
        err.code = selected.code || 'NO_ELIGIBLE_REMOTE_TARGET';
        err.placement = selected;
        throw err;
      }

      const target = selected.target;
      const adapter = adapterByClass.get(target.targetClass);
      if (!adapter) {
        const err = new Error(`No execution adapter registered for targetClass "${target.targetClass}".`);
        err.code = 'TARGET_ADAPTER_MISSING';
        throw err;
      }

      const dispatchId = createDispatchId();
      const idempotencyKey = buildIdempotencyKey(run.id, node.id, attempt);
      const logicalKey = buildLogicalIdempotencyKey(run.id, node.id);

      const envelope = createExecutionEnvelope({
        dispatchId,
        workflowId: workflow.id,
        workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
        runId: run.id,
        nodeId: node.id,
        executionKind,
        target: {
          class: target.targetClass,
          workerId: target.workerId,
        },
        attempt,
        fenceToken: 1,
        timeoutMs,
        inputs: nodeInput,
        inputMode: effectivePlacement.payloadMode || 'inline',
        artifactRefs: Array.isArray(effectivePlacement.artifactRefs) ? effectivePlacement.artifactRefs : [],
        nodeSpec: executionKind === 'sub_workflow'
          ? {
              kind: 'sub_workflow',
              subWorkflowId: node.subWorkflowId,
              label: node.label || node.id,
              timeoutMs,
            }
          : {
              kind: node.kind || 'capability_endpoint',
              capabilityCategory: node.capabilityCategory || node.category || 'stock',
              capabilityId: node.capabilityId || null,
              endpointId: node.endpointId || null,
              label: node.label || node.id,
              timeoutMs,
            },
        policy: {
          confirmationSatisfied: Boolean(effectivePlacement.confirmationSatisfied),
          maxAttempts,
          leaseSeconds,
        },
        fmrl: childFmrl.envelope,
        gravity: gravityMeta,
        ownerSubject: principal.id,
        nowMs: nowProvider(),
      });

      const envValidation = validateExecutionEnvelope(envelope, {
        parentFmrl: rootFmrl,
        ownerSubject: principal.id,
      });
      if (!envValidation.valid) {
        const err = new Error(`Invalid execution envelope for node "${node.id}": ${envValidation.errors.join(' ')}`);
        err.code = 'INVALID_ENVELOPE';
        err.validation = envValidation;
        throw err;
      }

      const dispatchRecord = await dispatchStore.createDispatch(
        db,
        {
          dispatchId,
          workflowId: workflow.id,
          runId: run.id,
          nodeId: node.id,
          ownerId: principal.id,
          attempt,
          idempotencyKey,
          logicalKey,
          targetClass: target.targetClass,
          targetWorkerId: target.workerId,
          status: 'pending',
          fencingToken: 1,
          envelope,
          fmrlCorrelationId: childFmrl.envelope.rootRunId,
          fmrlDepth: childFmrl.envelope.depth,
          ...(gravityMeta
            ? {
                gravityProfileId: gravityMeta.profileId,
                selectedProvider: gravityMeta.provider,
                selectedAccount: gravityMeta.account,
                selectedResourceId: gravityMeta.resourceId,
              }
            : {}),
        },
        { nowMs: nowProvider() }
      );

      const settled = await adapter.execute({
        db,
        target,
        dispatch: dispatchRecord,
        envelope,
        timeoutMs,
        nowProvider,
        signal,
      });

      // Reconcile dispatch state from durable store before deciding whether to retry
      const reconciled = (await dispatchStore.getDispatch(db, {
        dispatchId: dispatchRecord.dispatchId,
        ownerId: principal.id,
      })) || settled;

      if (reconciled?.status === 'succeeded' && isObj(reconciled.receipt)) {
        return {
          executedRemotely: true,
          dispatch: reconciled,
          receipt: reconciled.receipt,
          output: isObj(reconciled.receipt.output) && Object.prototype.hasOwnProperty.call(reconciled.receipt.output, 'value') ? reconciled.receipt.output.value : reconciled.receipt.output,
          fmrl: childFmrl.envelope,
          placement: {
            mode,
            decision: 'remote',
            targetClass: target.targetClass,
            workerId: target.workerId,
            platform: target.platform,
            score: selected.score ?? null,
            attempt,
            fencingToken: reconciled.fencingToken,
            ...(gravityMeta ? { gravity: gravityMeta } : {}),
          },
        };
      }

      if (reconciled?.status === 'cancelled') {
        const err = new Error(`Remote dispatch "${dispatchId}" for node "${node.id}" was cancelled.`);
        err.code = 'DISPATCH_CANCELLED';
        throw err;
      }

      // Never blindly retry a timed-out dispatch if it is still actively running with a valid lease!
      if (settled?._coordinatorTimedOut) {
        const leaseMs = reconciled?.leaseExpiresAt ? Date.parse(reconciled.leaseExpiresAt) : NaN;
        if (
          (reconciled?.status === 'accepted' || reconciled?.status === 'running') &&
          Number.isFinite(leaseMs) &&
          leaseMs > nowProvider()
        ) {
          const err = new Error(
            `Remote dispatch "${dispatchId}" timed out at coordinator while worker lease is still active; reconciliation required before retry.`
          );
          err.code = 'DISPATCH_TIMEOUT_IN_FLIGHT';
          err.dispatchId = dispatchId;
          throw err;
        }
      }

      const retryable =
        reconciled?.status === 'expired' ||
        reconciled?.status === 'rejected' ||
        reconciled?.receipt?.error?.retryable === true ||
        settled?._coordinatorTimedOut === true;

      lastFailure = {
        code: reconciled?.errorCode || reconciled?.receipt?.error?.code || 'REMOTE_EXECUTION_FAILED',
        message: reconciled?.errorMessage || reconciled?.receipt?.error?.message || `Remote node "${node.id}" failed with status "${reconciled?.status || 'unknown'}".`,
        dispatchId,
        workerId: target.workerId,
      };

      failedWorkerIds.add(target.workerId);
      if (gravityMeta?.provider) failedProviders.add(gravityMeta.provider);
      if (gravityMeta?.resourceId) failedResourceIds.add(gravityMeta.resourceId);
      if (!retryable || attempt >= maxAttempts) {
        break;
      }
    }

    const err = new Error(lastFailure?.message || `Remote execution failed for node "${node.id}".`);
    err.code = lastFailure?.code || 'REMOTE_EXECUTION_FAILED';
    err.dispatchId = lastFailure?.dispatchId || null;
    err.workerId = lastFailure?.workerId || null;
    throw err;
  }

  async function cancelRunDispatches({ db, principal, runId, reason = 'cancelled_by_user' }) {
    if (!principal?.id || !runId) throw new Error('principal and runId are required.');
    return dispatchStore.cancelDispatches(db, {
      ownerId: principal.id,
      runId,
      reason,
      nowMs: nowProvider(),
    });
  }

  async function resolveGravityPool(runtimeEnv = env, runtimeDb = null) {
    if (typeof gravityPool === 'function') {
      return (await gravityPool(runtimeEnv)) || {};
    }
    if (isObj(gravityPool)) {
      return gravityPool;
    }
    const effectiveEnv = runtimeEnv && typeof runtimeEnv === 'object' && (Object.keys(runtimeEnv).length > 0 || runtimeEnv.__ledgerDb || runtimeEnv.ATAX_DEPLOYMENT_ID) ? runtimeEnv : env;
    const ownerPrincipal = resolveInternalOwnerPrincipal(effectiveEnv);
    const accounts = ownerPrincipal
      ? buildUnifiedAccounts(effectiveEnv, ownerPrincipal, [])
      : [];
    let remoteWorkers = [];
    if (localWorkerStore && typeof localWorkerStore.listWorkers === 'function') {
      try {
        const listed = await localWorkerStore.listWorkers({ limit: 50 });
        remoteWorkers = Array.isArray(listed?.workers) ? listed.workers : Array.isArray(listed) ? listed : [];
      } catch {
        remoteWorkers = [];
      }
    }
    let deployments = [];
    try {
      const listedDeps = await effectiveListDeployments(effectiveEnv, runtimeDb);
      deployments = Array.isArray(listedDeps) ? listedDeps : [];
    } catch {
      deployments = [];
    }
    if (accounts.length === 0 && remoteWorkers.length === 0 && deployments.length === 0) {
      return null;
    }
    return { accounts, remoteWorkers, deployments };
  }

  /**
   * Obtains a real Gravity compute routing decision for a workflow node using
   * the canonical unified compute pool. Supports exclusion lists so retries
   * re-evaluate through Gravity rather than blindly retrying a failed provider.
   */
  async function selectComputeViaGravity({
    node,
    workflow = null,
    policy = {},
    excludeResourceIds = [],
    excludeProviders = [],
    estimatedDurationSeconds = null,
    payloadBytes = null,
    env: runtimeEnv = env,
    db: runtimeDb = null,
  }) {
    const profileKey = resolveNodeGravityProfile(node, policy);
    const request = {
      profile: profileKey,
      workloadKind: node?.kind || 'workflow_node',
      targetClass: node?.placement?.targetClass || null,
      requiredCapabilities: Array.isArray(node?.placement?.requiredCapabilities)
        ? node.placement.requiredCapabilities
        : [],
      platform: node?.placement?.platform || null,
      region: node?.placement?.region || null,
      excludeResourceIds,
      excludeProviders,
      estimatedDurationSeconds: estimatedDurationSeconds ?? Math.ceil((Number(node?.timeoutMs) || 30_000) / 1000),
      payloadBytes: payloadBytes ?? 0,
      allowDatabaseEdge: node?.placement?.allowDatabaseEdge === true,
      originDeploymentId: String(workflow?.originDeploymentId || workflow?.registeredFromDeploymentId || workflow?.metadata?.originDeploymentId || runtimeEnv?.ATAX_DEPLOYMENT_ID || env?.ATAX_DEPLOYMENT_ID || '').trim() || null,
    };

    if (typeof routeCompute === 'function') {
      return routeCompute({ node, workflow, profileKey, request, nowMs: nowProvider() });
    }

    const pool = await resolveGravityPool(runtimeEnv, runtimeDb);
    if (!pool) return null;

    return routeUnifiedComputeViaGravity({
      ...pool,
      profile: profileKey,
      request,
      nowMs: nowProvider(),
    });
  }

  /**
   * Gravity selection filtered to target classes whose registered adapter can
   * actually execute. Selections that map to an executor-less target class
   * (e.g. the default cloud_sandbox/persistent_hosting adapters) or that fail
   * target-class mapping (forbidden or storage-only providers) are quarantined:
   * their provider and resource are excluded and Gravity re-queries, so retries
   * fail over to an executable candidate instead of looping on TARGET_EXECUTOR_MISSING.
   */
  async function selectExecutableGravityTarget({
    node,
    workflow = null,
    policy = {},
    excludeResourceIds = [],
    excludeProviders = [],
    estimatedDurationSeconds = null,
    maxRounds = 6,
  } = {}) {
    const quarantinedProviders = new Set();
    const quarantinedResourceIds = new Set();
    let lastDecision = null;
    for (let round = 0; round < maxRounds; round += 1) {
      const decision = await selectComputeViaGravity({
        node,
        workflow,
        policy,
        excludeResourceIds: [...excludeResourceIds, ...quarantinedResourceIds],
        excludeProviders: [...excludeProviders, ...quarantinedProviders],
        estimatedDurationSeconds,
      });
      lastDecision = decision;
      if (!decision?.ok || !decision.selected) break;
      const selected = decision.selected;
      let targetClass = null;
      try {
        targetClass = mapGravityResourceToTargetClass(selected);
      } catch {
        targetClass = null;
      }
      const adapter = targetClass ? adapterByClass.get(targetClass) : null;
      if (targetClass && adapter && adapter.executorConfigured !== false) {
        return { ...decision, quarantinedProviders: [...quarantinedProviders], quarantinedResourceIds: [...quarantinedResourceIds] };
      }
      if (selected.provider) quarantinedProviders.add(String(selected.provider).toLowerCase());
      const resourceId = selected.resourceId || selected.id;
      if (resourceId) quarantinedResourceIds.add(resourceId);
    }
    return {
      ok: false,
      selected: null,
      reason: lastDecision?.reason || 'no_executable_gravity_target',
      quarantinedProviders: [...quarantinedProviders],
      quarantinedResourceIds: [...quarantinedResourceIds],
    };
  }

  /**
   * Workstream 2 & 3: Deterministically decomposes the immutable workflow graph
   * snapshot, routes ready nodes through Gravity (when pool is configured),
   * and atomically persists the run + initial dispatches + compact outbox
   * wake-up events BEFORE acknowledging durable admission.
   */
  async function admitAndDecomposeRun({
    db,
    principal,
    workflow,
    run,
    inputs = {},
    confirmed = false,
    correlationId = null,
    idempotencyKey = null,
    sessionContext = null,
    env: runtimeEnv = env,
    nowMs = nowProvider(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required for workflow admission.');
    const definitionSnapshot = cloneJson(run?.definitionSnapshot || workflow?.definition || { nodes: [], edges: [] });
    const decomposition = decomposeWorkflowGraph({
      workflow,
      definitionSnapshot,
      runId: run.id,
      workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
      inputs,
      completedOutputs: {},
      existingDispatches: [],
      confirmed,
      nowMs,
    });

    const nodeById = new Map((definitionSnapshot.nodes || []).map((n) => [n.id, n]));
    const policy = isObj(definitionSnapshot.policy) ? definitionSnapshot.policy : {};
    const rootFmrl = createRecursiveEnvelope({
      runId: run.id,
      parentRunId: 'root',
      rootRunId: run.id,
      depth: 0,
      maxDepth: Number.isInteger(policy.maxDepth) ? policy.maxDepth : FMRL_DEFAULT_MAX_DEPTH,
      cycleGuard: [workflow.id],
      budgetRemaining: Number(policy.budgetRemaining ?? 100),
      scarcityTierCap: policy.scarcityTierCap || 'tier_4_local_worker',
    });

    const dispatches = [];
    const outboxEvents = [
      createOutboxEventRef({
        ownerId: principal.id,
        eventType: 'workflow.admitted',
        workflowId: workflow.id,
        runId: run.id,
        correlationId: correlationId || run.id,
        idempotencyKey: `workflow.admitted:${run.id}`,
        nowMs,
      }),
    ];

    const { chunks: coalescedChunks, unchunkedReadyNodes } = coalesceRemoteWorkflowChunks({
      definitionSnapshot, decomposition, resolveGravityProfile: resolveNodeGravityProfile, externalOnly: true,
    });
    for (const chunk of coalescedChunks) {
      const anchor = nodeById.get(chunk.nodeOrder[0]) || { id: chunk.chunkId, kind: 'workflow_chunk' };
      const chunkTargetClass = chunk.explicitTargetClass ? chunk.targetClass : null;
      const gravityDecision = await selectComputeViaGravity({
        node: {
          ...anchor,
          placement: {
            ...(anchor.placement || {}),
            ...(chunkTargetClass ? { targetClass: chunkTargetClass } : {}),
            ...(chunk.workerId ? { workerId: chunk.workerId } : {}),
            ...(chunk.providerHint ? { provider: chunk.providerHint } : {}),
          },
        },
        workflow, policy, estimatedDurationSeconds: Math.ceil(chunk.timeoutMs / 1000), env: runtimeEnv, db,
      });
      const dispatchChunk = gravityDecision?.selected
        ? { ...chunk, targetClass: mapGravityResourceToTargetClass(gravityDecision.selected) }
        : chunk;
      const built = buildChunkDispatchArtifacts({
        chunk: dispatchChunk, workflow, run, principal, inputs, rootFmrl, gravityDecision, sessionContext, nowMs,
        helpers: { createDispatchId, spawnChildEnvelope, createExecutionEnvelope, validateExecutionEnvelope, buildIdempotencyKey, buildLogicalIdempotencyKey, createOutboxEventRef },
      });
      dispatches.push(built.dispatch);
      outboxEvents.push(built.outboxEvent);
    }
    for (const planNode of unchunkedReadyNodes) {
      const node = nodeById.get(planNode.nodeId);
      const explicitWid = extractNodeTargetWorkerId(node);
      const gravityDecision = await selectComputeViaGravity({
        node, workflow, policy, estimatedDurationSeconds: Math.ceil(planNode.budgets.timeoutMs / 1000), env: runtimeEnv, db,
      });
      const selectedRes = gravityDecision?.selected || null;
      if (['cloudflare_worker', 'atax_deployment'].includes(node?.placement?.targetClass)) {
        const err = new Error('CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN: Cloudflare Workers and ATAX deployments are control-plane only.');
        err.code = 'CLOUDFLARE_WORKLOAD_EXECUTION_FORBIDDEN';
        throw err;
      }
      let targetClass = explicitWid && isRemoteChunkEligibleNode(node) ? 'remote_device'
        : selectedRes ? mapGravityResourceToTargetClass(selectedRes)
        : (node?.placement?.targetClass && TARGET_CLASSES.includes(node.placement.targetClass) ? node.placement.targetClass : 'remote_device');
      if (isRepoOrBurrowNode(node) && targetClass === 'non_repo_ci' && !node?.placement?.targetClass) {
        targetClass = 'remote_device';
      }
      const targetWorkerId = (explicitWid && isRemoteChunkEligibleNode(node) ? explicitWid : null) ||
        selectedRes?.workerId || selectedRes?.metadata?.workerId || selectedRes?.resourceId || selectedRes?.id || node?.placement?.workerId || null;

      const dispatchId = createDispatchId();
      const attempt = 1;
      const childFmrl = spawnChildEnvelope(rootFmrl, {
        subtaskKey: `${workflow.id}:${node.id}`,
        childRunId: `${run.id}:${node.id}`,
      });

      const originDeploymentId = String(workflow?.originDeploymentId || workflow?.registeredFromDeploymentId || workflow?.metadata?.originDeploymentId || runtimeEnv?.ATAX_DEPLOYMENT_ID || env?.ATAX_DEPLOYMENT_ID || '').trim() || null;
      const selectedAppUrl = String(selectedRes?.appUrl || selectedRes?.metadata?.appUrl || selectedRes?.endpointIdentity || '').trim();
      const safeSelectedAppUrl = selectedAppUrl.startsWith('http://') || selectedAppUrl.startsWith('https://') ? selectedAppUrl : null;
      const gravityMeta = selectedRes
        ? {
            profileId: gravityDecision.profileId || planNode.gravityProfile,
            provider: selectedRes.provider || null,
            account: selectedRes.account || selectedRes.accountId || selectedRes.metadata?.accountAlias || null,
            resourceId: selectedRes.resourceId || selectedRes.id || null,
            targetClass,
            decisionId: gravityDecision.decisionId || null,
            ...(safeSelectedAppUrl ? { targetAppUrl: safeSelectedAppUrl } : {}),
            ...(originDeploymentId ? { originDeploymentId } : {}),
          }
        : {
            profileId: planNode.gravityProfile,
            provider: null,
            account: null,
            resourceId: null,
            targetClass,
            decisionId: null,
            ...(originDeploymentId ? { originDeploymentId } : {}),
          };

      const envelope = createExecutionEnvelope({
        dispatchId,
        workflowId: workflow.id,
        workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
        runId: run.id,
        nodeId: node.id,
        executionKind: node.kind === 'sub_workflow' ? 'sub_workflow' : 'workflow_node',
        target: {
          class: targetClass,
          workerId: targetWorkerId || `${targetClass}:any`,
        },
        attempt,
        fenceToken: 1,
        timeoutMs: planNode.budgets.timeoutMs,
        inputs: normalizeRemoteDispatchInputs(
          node,
          { ...(isObj(inputs) ? inputs : {}), ...(isObj(node?.input) ? node.input : (isObj(node?.config) ? node.config : {})) },
          targetClass
        ),
        nodeSpec: {
          kind: node.kind || 'capability_endpoint',
          capabilityCategory: node.capabilityCategory || node.category || 'stock',
          capabilityId: node.capabilityId || null,
          endpointId: node.endpointId || null,
          ...(node.operation ? { operation: node.operation } : {}),
          label: node.label || node.id,
          timeoutMs: planNode.budgets.timeoutMs,
        },
        policy: {
          confirmationSatisfied: planNode.confirmationSatisfied,
          maxAttempts: planNode.budgets.maxAttempts,
          leaseSeconds: planNode.budgets.leaseSeconds,
          ...(originDeploymentId ? { originDeploymentId } : {}),
          ...(sessionContext?.sessionId ? { sessionId: String(sessionContext.sessionId).trim() } : {}),
          ...(sessionContext?.clientId ? { clientId: String(sessionContext.clientId).trim() } : {}),
          ...(sessionContext?.workingBrainId ? { workingBrainId: String(sessionContext.workingBrainId).trim() } : {}),
        },
        fmrl: childFmrl.ok ? childFmrl.envelope : null,
        gravity: gravityMeta,
        ownerSubject: principal.id,
        nowMs,
      });

      const envCheck = validateExecutionEnvelope(envelope, {
        parentFmrl: rootFmrl,
        ownerSubject: principal.id,
      });
      if (!envCheck.valid) {
        const err = new Error(`Invalid decomposed envelope for node "${node.id}": ${envCheck.errors.join(' ')}`);
        err.code = 'INVALID_ENVELOPE';
        throw err;
      }

      dispatches.push({
        dispatchId,
        workflowId: workflow.id,
        runId: run.id,
        nodeId: node.id,
        ownerId: principal.id,
        attempt,
        idempotencyKey: buildIdempotencyKey(run.id, node.id, attempt),
        logicalKey: buildLogicalIdempotencyKey(run.id, node.id),
        targetClass,
        targetWorkerId: targetWorkerId || null,
        status: 'pending',
        fencingToken: 1,
        envelope,
        fmrlCorrelationId: rootFmrl.rootRunId,
        fmrlDepth: childFmrl.ok ? childFmrl.envelope.depth : 1,
        gravityProfileId: gravityMeta.profileId,
        selectedProvider: gravityMeta.provider,
        selectedAccount: gravityMeta.account,
        selectedResourceId: gravityMeta.resourceId,
        executionEvidence: [],
      });

      outboxEvents.push(
        createOutboxEventRef({
          ownerId: principal.id,
          eventType: 'dispatch.ready',
          workflowId: workflow.id,
          runId: run.id,
          dispatchId,
          nodeId: node.id,
          targetClass,
          gravityProfileId: gravityMeta.profileId,
          correlationId: correlationId || run.id,
          idempotencyKey: `dispatch.ready:${dispatchId}`,
          nowMs,
        })
      );
    }

    const admission = await dispatchStore.admitRunAtomically(db, {
      ownerId: principal.id,
      runId: run.id,
      workflowId: workflow.id,
      workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
      definitionSnapshot,
      correlationId: correlationId || run.id,
      idempotencyKey: idempotencyKey || run.idempotencyKey || null,
      inputsSnapshot: isObj(inputs) ? inputs : {},
      budgets: {
        maxTotalNodes: policy.maxTotalNodes ?? 64,
        maxDepth: policy.maxDepth ?? FMRL_DEFAULT_MAX_DEPTH,
        runTimeoutMs: policy.runTimeoutMs ?? 60_000,
      },
      dispatches,
      outboxEvents,
      expiresAt: workflow.expiresAt ?? null,
      executionMode: 'event_driven',
      status: 'admitted',
      nowMs,
    });

    return {
      admission,
      decomposition,
      chunks: coalescedChunks,
      dispatches,
      outboxEvents,
    };
  }

  /**
   * Workstream 4 & 5: Competing consumer claim-and-execute step.
   * Multiple Worker replicas, ATAX Remote workers, CI consumers, or sandboxes
   * compete via atomic `claimDispatchForConsumer`; only one consumer wins.
   */
  async function claimAndExecuteNextDispatch({
    db,
    consumerId,
    targetClasses = null,
    dispatchId = null,
    leaseSeconds = DEFAULT_LEASE_SECONDS,
    executor = null,
    nowMs = nowProvider(),
  }) {
    const claimed = await dispatchStore.claimDispatchForConsumer(db, {
      consumerId,
      targetClasses,
      dispatchId,
      leaseSeconds,
      nowMs,
    });
    if (!claimed) {
      return { claimed: false, dispatch: null };
    }

    if (typeof executor === 'function') {
      const startedAt = new Date(nowMs).toISOString();
      try {
        const result = await executor({ dispatch: claimed, envelope: claimed.envelope, consumerId });
        const receipt = isObj(result) && result.protocol === DISTRIBUTED_WORKFLOW_PROTOCOL
          ? result
          : createExecutionReceipt({
              dispatchId: claimed.dispatchId,
              workflowId: claimed.workflowId,
              runId: claimed.runId,
              nodeId: claimed.nodeId,
              workerId: consumerId,
              status: 'succeeded',
              attempt: claimed.attempt,
              fenceToken: claimed.fencingToken,
              startedAt,
              completedAt: new Date(nowProvider()).toISOString(),
              output: result,
              evidence: [`consumer:${consumerId}`, `targetClass:${claimed.targetClass}`],
              gravity: claimed.envelope?.gravity || null,
            });
        const completed = await dispatchStore.completeDispatch(db, {
          workerId: consumerId,
          dispatchId: claimed.dispatchId,
          fencingToken: claimed.fencingToken,
          receipt,
          nowMs: nowProvider(),
        });
        return { claimed: true, dispatch: completed.dispatch || claimed, receipt, completion: completed };
      } catch (err) {
        const receipt = createExecutionReceipt({
          dispatchId: claimed.dispatchId,
          workflowId: claimed.workflowId,
          runId: claimed.runId,
          nodeId: claimed.nodeId,
          workerId: consumerId,
          status: 'failed',
          attempt: claimed.attempt,
          fenceToken: claimed.fencingToken,
          startedAt,
          completedAt: new Date(nowProvider()).toISOString(),
          error: {
            code: err?.code || 'CONSUMER_EXECUTION_FAILED',
            message: err?.message || 'Consumer execution failed.',
            retryable: err?.retryable !== false,
          },
          evidence: [`consumer:${consumerId}`, `targetClass:${claimed.targetClass}`],
          gravity: claimed.envelope?.gravity || null,
        });
        const completed = await dispatchStore.completeDispatch(db, {
          workerId: consumerId,
          dispatchId: claimed.dispatchId,
          fencingToken: claimed.fencingToken,
          receipt,
          nowMs: nowProvider(),
        });
        return { claimed: true, dispatch: completed.dispatch || claimed, receipt, completion: completed };
      }
    }

    return { claimed: true, dispatch: claimed };
  }

  /**
   * Workstream 6: Durable Result Reconciliation.
   * 1. Authenticates execution source & owner
   * 2. Verifies dispatch correlation & fencing token
   * 3. Validates receipt output & bounds
   * 4. Commits dispatch receipt (releasing consumer capacity)
   * 5. On retryable failure, re-evaluates through Gravity (excluding failed provider/resource)
   * 6. Unlocks newly ready downstream nodes deterministically
   * 7. Emits compact outbox wake-up events & computes terminal root workflow status
   */
  async function reconcileDispatchReceipt({
    db,
    principal,
    workflow,
    run,
    workerId,
    dispatchId,
    fencingToken,
    receipt,
    inputs = {},
    confirmed = false,
    env: runtimeEnv = env,
    nowMs = nowProvider(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required for reconciliation.');
    const existing = await dispatchStore.getDispatch(db, { dispatchId, ownerId: principal.id });
    if (!existing) {
      return { accepted: false, reason: 'not_found' };
    }

    // Complete & validate receipt (checks protocol, correlation, workerId, fencingToken, bounds, no secrets)
    const completed = await dispatchStore.completeDispatch(db, {
      workerId,
      dispatchId,
      fencingToken,
      receipt,
      nowMs,
    });
    if (!completed.accepted) {
      return {
        accepted: false,
        reason: completed.reason,
        errors: completed.errors || [],
        currentFencingToken: completed.currentFencingToken ?? existing.fencingToken,
      };
    }

    // Duplicate delivery must remain idempotent, but it must still re-run
    // deterministic decomposition so a coordinator restart can unlock downstream
    // dispatches whose upstream receipt was committed before the crash.
    const duplicateReceipt = Boolean(completed.duplicate);
    const committed = completed.dispatch;
    const allDispatches = await dispatchStore.listDispatchesForRun(db, {
      ownerId: principal.id,
      runId: run.id,
    });
    const definitionSnapshot = run?.definitionSnapshot || workflow?.definition || { nodes: [], edges: [] };
    const nodeById = new Map((definitionSnapshot.nodes || []).map((n) => [n.id, n]));
    const policy = isObj(definitionSnapshot.policy) ? definitionSnapshot.policy : {};
    const emittedOutbox = [];
    let retriedDispatch = null;
    const unlockedDispatches = [];

    // Retryable failure -> re-evaluate through Gravity excluding failed provider/resource
    const failedNode = nodeById.get(committed.nodeId);
    const maxAttempts = Math.min(
      MAX_ALLOWED_ATTEMPTS,
      Math.max(1, Number(failedNode?.placement?.maxAttempts ?? policy?.placement?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) || DEFAULT_MAX_ATTEMPTS)
    );
    const isRetryableFailure =
      (committed.status === 'failed' || committed.status === 'expired' || committed.status === 'rejected' || committed.status === 'timed_out') &&
      committed.receipt?.error?.retryable !== false &&
      committed.attempt < maxAttempts;

    if (isRetryableFailure && failedNode) {
      const nodeAttempts = allDispatches.filter((d) => d.nodeId === committed.nodeId);
      const excludeResourceIds = Array.from(
        new Set(nodeAttempts.map((d) => d.selectedResourceId || d.targetWorkerId).filter(Boolean))
      );
      const excludeProviders = Array.from(
        new Set(nodeAttempts.map((d) => d.selectedProvider).filter(Boolean))
      );

      let gravityDecision = await selectExecutableGravityTarget({
        node: failedNode,
        workflow,
        policy,
        excludeResourceIds,
        excludeProviders,
      });
      // If excluding providers leaves no executable candidate, re-evaluate excluding
      // only the failed resource IDs — unless the failure was a deterministic routing
      // error (missing executor / storage-only or forbidden provider), where retrying
      // the same provider class is guaranteed to fail again.
      const deterministicRoutingCodes = new Set([
        'TARGET_EXECUTOR_MISSING',
        'STORAGE_PROVIDER_NOT_COMPUTE',
        'FORBIDDEN_PROVIDER',
        'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN',
      ]);
      if (!gravityDecision?.ok && excludeProviders.length > 0 && !deterministicRoutingCodes.has(committed.receipt?.error?.code)) {
        gravityDecision = await selectComputeViaGravity({
          node: failedNode,
          workflow,
          policy,
          excludeResourceIds,
          excludeProviders: [],
        });
      }

      if (gravityDecision?.ok && gravityDecision.selected) {
        const nextAttempt = committed.attempt + 1;
        const targetClass = mapGravityResourceToTargetClass(gravityDecision.selected);
        const targetWorkerId = gravityDecision.selected.workerId || gravityDecision.selected.metadata?.workerId || gravityDecision.selected.resourceId || gravityDecision.selected.id || null;
        const nextDispatchId = createDispatchId();
        const gravityMeta = {
          profileId: gravityDecision.profileId || resolveNodeGravityProfile(failedNode, policy),
          provider: gravityDecision.selected.provider || null,
          account: gravityDecision.selected.account || gravityDecision.selected.accountId || gravityDecision.selected.metadata?.accountAlias || null,
          resourceId: gravityDecision.selected.resourceId || gravityDecision.selected.id || null,
          targetClass,
          decisionId: gravityDecision.decisionId || null,
        };
        const nextEnvelope = createExecutionEnvelope({
          dispatchId: nextDispatchId,
          workflowId: workflow.id,
          workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
          runId: run.id,
          nodeId: failedNode.id,
          executionKind: failedNode.kind === 'sub_workflow' ? 'sub_workflow' : 'workflow_node',
          target: { class: targetClass, workerId: targetWorkerId || `${targetClass}:any` },
          attempt: nextAttempt,
          fenceToken: 1,
          timeoutMs: Number(failedNode.timeoutMs) || 30_000,
          inputs: committed.envelope?.inputs?.value ?? inputs ?? {},
          nodeSpec: committed.envelope?.nodeSpec || { kind: failedNode.kind || 'capability_endpoint' },
          policy: committed.envelope?.policy || { maxAttempts, leaseSeconds: DEFAULT_LEASE_SECONDS },
          fmrl: committed.envelope?.fmrl || null,
          gravity: gravityMeta,
          ownerSubject: principal.id,
          nowMs,
        });
        retriedDispatch = await dispatchStore.createDispatch(
          db,
          {
            dispatchId: nextDispatchId,
            workflowId: workflow.id,
            runId: run.id,
            nodeId: failedNode.id,
            ownerId: principal.id,
            attempt: nextAttempt,
            idempotencyKey: buildIdempotencyKey(run.id, failedNode.id, nextAttempt),
            logicalKey: buildLogicalIdempotencyKey(run.id, failedNode.id),
            targetClass,
            targetWorkerId,
            status: 'pending',
            fencingToken: 1,
            envelope: nextEnvelope,
            fmrlCorrelationId: committed.fmrlCorrelationId,
            fmrlDepth: committed.fmrlDepth,
            gravityProfileId: gravityMeta.profileId,
            selectedProvider: gravityMeta.provider,
            selectedAccount: gravityMeta.account,
            selectedResourceId: gravityMeta.resourceId,
            executionEvidence: [`rerouted_from:${committed.selectedProvider || committed.targetWorkerId || 'unknown'}`],
          },
          { nowMs }
        );
        const evtRes = await dispatchStore.enqueueOutboxEvent(
          db,
          {
            ownerId: principal.id,
            eventType: 'dispatch.ready',
            workflowId: workflow.id,
            runId: run.id,
            dispatchId: retriedDispatch.dispatchId,
            nodeId: failedNode.id,
            targetClass,
            gravityProfileId: gravityMeta.profileId,
            correlationId: run.correlationId || run.id,
            idempotencyKey: `dispatch.ready:${retriedDispatch.dispatchId}`,
          },
          { nowMs }
        );
        emittedOutbox.push(evtRes.event);
      }
    }

    // Re-run deterministic decomposition to unlock downstream nodes whose upstream dependencies are now ALL committed
    const refreshedDispatches = await dispatchStore.listDispatchesForRun(db, {
      ownerId: principal.id,
      runId: run.id,
    });
    const decomposition = decomposeWorkflowGraph({
      workflow,
      definitionSnapshot,
      runId: run.id,
      workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
      inputs,
      completedOutputs: {},
      existingDispatches: refreshedDispatches,
      confirmed,
      nowMs,
    });

    const { chunks: nextChunks, unchunkedReadyNodes: nextUnchunked } = coalesceRemoteWorkflowChunks({
      definitionSnapshot, decomposition, resolveGravityProfile: resolveNodeGravityProfile, externalOnly: true,
    });
    for (const chunk of nextChunks) {
      if (refreshedDispatches.some((d) => d.nodeId === chunk.chunkId && (d.status === 'pending' || d.status === 'accepted' || d.status === 'running' || d.status === 'succeeded'))) continue;
      const anchor = nodeById.get(chunk.nodeOrder[0]) || { id: chunk.chunkId, kind: 'workflow_chunk' };
      const chunkTargetClass = chunk.targetClass || 'remote_device';
      const gravityDecision = await selectComputeViaGravity({
        node: {
          ...anchor,
          placement: {
            ...(anchor.placement || {}),
            targetClass: chunkTargetClass,
            ...(chunk.workerId ? { workerId: chunk.workerId } : {}),
            ...(chunk.providerHint ? { provider: chunk.providerHint } : {}),
          },
        },
        workflow, policy, estimatedDurationSeconds: Math.ceil(chunk.timeoutMs / 1000),
      });
      const dispatchChunk = gravityDecision?.selected
        ? { ...chunk, targetClass: mapGravityResourceToTargetClass(gravityDecision.selected) }
        : chunk;
      const built = buildChunkDispatchArtifacts({
        chunk: dispatchChunk, workflow, run, principal, inputs, rootFmrl: null, gravityDecision, nowMs,
        helpers: { createDispatchId, spawnChildEnvelope, createExecutionEnvelope, validateExecutionEnvelope, buildIdempotencyKey, buildLogicalIdempotencyKey, createOutboxEventRef },
      });
      const created = await dispatchStore.createDispatch(db, built.dispatch, { nowMs });
      const evtRes = await dispatchStore.enqueueOutboxEvent(db, built.outboxEvent, { nowMs });
      unlockedDispatches.push(created);
      emittedOutbox.push(evtRes.event);
    }
    for (const readyNode of nextUnchunked) {
      const node = nodeById.get(readyNode.nodeId);
      if (!node) continue;
      if (refreshedDispatches.some((d) => d.nodeId === node.id && (d.status === 'pending' || d.status === 'accepted' || d.status === 'running' || d.status === 'succeeded'))) {
        continue;
      }
      const gravityDecision = await selectComputeViaGravity({
        node,
        workflow,
        policy,
        estimatedDurationSeconds: Math.ceil(readyNode.budgets.timeoutMs / 1000),
        env: runtimeEnv,
        db,
      });
      const selectedRes = gravityDecision?.selected || null;
      if (['cloudflare_worker', 'atax_deployment'].includes(node?.placement?.targetClass)) {
        const err = new Error('CLOUDFLARE_WORKLOAD_EXECUTION_FORBIDDEN: Cloudflare Workers are control-plane only.');
        err.code = 'CLOUDFLARE_WORKLOAD_EXECUTION_FORBIDDEN';
        throw err;
      }
      const targetClass = selectedRes
        ? mapGravityResourceToTargetClass(selectedRes)
        : (node?.placement?.targetClass && TARGET_CLASSES.includes(node.placement.targetClass)
            ? node.placement.targetClass
            : 'remote_device');
      const targetWorkerId = selectedRes?.workerId || selectedRes?.metadata?.workerId || selectedRes?.resourceId || selectedRes?.id || node?.placement?.workerId || null;
      const nextDispatchId = createDispatchId();
      const attempt = refreshedDispatches.filter((d) => d.nodeId === node.id).length + 1;
      const originDeploymentId = String(
        committed?.envelope?.policy?.originDeploymentId ||
          committed?.envelope?.gravity?.originDeploymentId ||
          workflow?.originDeploymentId ||
          workflow?.registeredFromDeploymentId ||
          workflow?.metadata?.originDeploymentId ||
          runtimeEnv?.ATAX_DEPLOYMENT_ID ||
          env?.ATAX_DEPLOYMENT_ID ||
          ''
      ).trim() || null;
      const selectedAppUrl = String(selectedRes?.appUrl || selectedRes?.metadata?.appUrl || selectedRes?.endpointIdentity || '').trim();
      const safeSelectedAppUrl = selectedAppUrl.startsWith('http://') || selectedAppUrl.startsWith('https://') ? selectedAppUrl : null;
      const gravityMeta = {
        profileId: gravityDecision?.profileId || readyNode.gravityProfile,
        provider: selectedRes?.provider || null,
        account: selectedRes?.account || selectedRes?.accountId || selectedRes?.metadata?.accountAlias || null,
        resourceId: selectedRes?.resourceId || selectedRes?.id || null,
        targetClass,
        decisionId: gravityDecision?.decisionId || null,
        ...(safeSelectedAppUrl ? { targetAppUrl: safeSelectedAppUrl } : {}),
        ...(originDeploymentId ? { originDeploymentId } : {}),
      };

      // Gather committed upstream outputs for this downstream node
      const upstreamOutputs = {};
      for (const depId of readyNode.dependencies) {
        const depOk = refreshedDispatches.find((d) => d.nodeId === depId && d.status === 'succeeded' && isObj(d.receipt));
        if (depOk) {
          upstreamOutputs[depId] =
            isObj(depOk.receipt.output) && Object.prototype.hasOwnProperty.call(depOk.receipt.output, 'value')
              ? depOk.receipt.output.value
              : depOk.receipt.output;
        }
      }

      const inheritedPolicy = isObj(committed?.envelope?.policy) ? committed.envelope.policy : {};
      const envelope = createExecutionEnvelope({
        dispatchId: nextDispatchId,
        workflowId: workflow.id,
        workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
        runId: run.id,
        nodeId: node.id,
        executionKind: node.kind === 'sub_workflow' ? 'sub_workflow' : 'workflow_node',
        target: { class: targetClass, workerId: targetWorkerId || `${targetClass}:any` },
        attempt,
        fenceToken: 1,
        timeoutMs: readyNode.budgets.timeoutMs,
        inputs: normalizeRemoteDispatchInputs(
          node,
          {
            ...(isObj(inputs) ? inputs : {}),
            ...(isObj(node?.input) ? node.input : (isObj(node?.config) ? node.config : {})),
            ...(Object.keys(upstreamOutputs).length > 0 ? { upstream: upstreamOutputs } : {}),
          },
          targetClass
        ),
        nodeSpec: {
          kind: node.kind || 'capability_endpoint',
          capabilityCategory: node.capabilityCategory || node.category || 'stock',
          capabilityId: node.capabilityId || null,
          endpointId: node.endpointId || null,
          ...(node.operation ? { operation: node.operation } : {}),
          label: node.label || node.id,
          timeoutMs: readyNode.budgets.timeoutMs,
        },
        policy: {
          confirmationSatisfied: readyNode.confirmationSatisfied,
          maxAttempts: readyNode.budgets.maxAttempts,
          leaseSeconds: readyNode.budgets.leaseSeconds,
          ...(originDeploymentId ? { originDeploymentId } : {}),
          ...(inheritedPolicy.sessionId ? { sessionId: String(inheritedPolicy.sessionId).trim() } : {}),
          ...(inheritedPolicy.clientId ? { clientId: String(inheritedPolicy.clientId).trim() } : {}),
          ...(inheritedPolicy.workingBrainId ? { workingBrainId: String(inheritedPolicy.workingBrainId).trim() } : {}),
        },
        gravity: gravityMeta,
        ownerSubject: principal.id,
        nowMs,
      });

      const created = await dispatchStore.createDispatch(
        db,
        {
          dispatchId: nextDispatchId,
          workflowId: workflow.id,
          runId: run.id,
          nodeId: node.id,
          ownerId: principal.id,
          attempt,
          idempotencyKey: buildIdempotencyKey(run.id, node.id, attempt),
          logicalKey: buildLogicalIdempotencyKey(run.id, node.id),
          targetClass,
          targetWorkerId,
          status: 'pending',
          fencingToken: 1,
          envelope,
          gravityProfileId: gravityMeta.profileId,
          selectedProvider: gravityMeta.provider,
          selectedAccount: gravityMeta.account,
          selectedResourceId: gravityMeta.resourceId,
          executionEvidence: [],
        },
        { nowMs }
      );
      unlockedDispatches.push(created);

      const evtRes = await dispatchStore.enqueueOutboxEvent(
        db,
        {
          ownerId: principal.id,
          eventType: 'dispatch.ready',
          workflowId: workflow.id,
          runId: run.id,
          dispatchId: created.dispatchId,
          nodeId: node.id,
          targetClass,
          gravityProfileId: gravityMeta.profileId,
          correlationId: run.correlationId || run.id,
          idempotencyKey: `dispatch.ready:${created.dispatchId}`,
        },
        { nowMs }
      );
      emittedOutbox.push(evtRes.event);
    }

    // Emit terminal workflow event if run reached a terminal state
    let rootReceipt = null;
    if (decomposition.terminalState === 'completed' || decomposition.terminalState === 'failed' || decomposition.terminalState === 'cancelled') {
      const finalEventType =
        decomposition.terminalState === 'completed'
          ? 'workflow.completed'
          : decomposition.terminalState === 'cancelled'
            ? 'workflow.cancelled'
            : 'workflow.failed';
      const evtRes = await dispatchStore.enqueueOutboxEvent(
        db,
        {
          ownerId: principal.id,
          eventType: finalEventType,
          workflowId: workflow.id,
          runId: run.id,
          correlationId: run.correlationId || run.id,
          idempotencyKey: `${finalEventType}:${run.id}`,
        },
        { nowMs }
      );
      emittedOutbox.push(evtRes.event);

      const outputNodeId =
        definitionSnapshot.outputNodeId ||
        decomposition.waves[decomposition.waves.length - 1]?.[0] ||
        committed.nodeId;
      const terminalDispatch =
        refreshedDispatches.find(
          (d) => d.nodeId === outputNodeId && d.status === 'succeeded' && isObj(d.receipt)
        ) ||
        refreshedDispatches.find(
          (d) =>
            d.status === 'succeeded' &&
            isObj(d.receipt) &&
            Array.isArray(d.envelope?.inputs?.value?.nodeOrder) &&
            d.envelope.inputs.value.nodeOrder.includes(outputNodeId)
        ) ||
        (refreshedDispatches.length === 1 && refreshedDispatches[0].status === 'succeeded' && isObj(refreshedDispatches[0].receipt)
          ? refreshedDispatches[0]
          : undefined);
      const dispatchSummaries = refreshedDispatches.map((d) => {
        const error = d.receipt?.error
          ? d.receipt.error
          : (d.errorCode || d.errorMessage
              ? { code: d.errorCode || 'DISPATCH_FAILED', message: d.errorMessage || 'Dispatch failed.' }
              : null);
        return {
          dispatchId: d.dispatchId,
          nodeId: d.nodeId,
          attempt: d.attempt,
          status: d.status,
          targetClass: d.targetClass,
          workerId: d.targetWorkerId,
          gravityProfileId: d.gravityProfileId,
          selectedProvider: d.selectedProvider,
          selectedAccount: d.selectedAccount,
          selectedResourceId: d.selectedResourceId,
          ...(error ? { error } : {}),
        };
      });
      const firstFailure = dispatchSummaries.find((d) => d.error && ['failed', 'timed_out', 'rejected', 'expired'].includes(d.status))?.error || null;
      rootReceipt = {
        workflowId: workflow.id,
        workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
        runId: run.id,
        status: decomposition.terminalState,
        completedNodeIds: decomposition.completedNodeIds,
        finalOutput: terminalDispatch
          ? (isObj(terminalDispatch.receipt.output) && Object.prototype.hasOwnProperty.call(terminalDispatch.receipt.output, 'value')
              ? terminalDispatch.receipt.output.value
              : terminalDispatch.receipt.output)
          : null,
        failure: decomposition.terminalState === 'failed'
          ? (firstFailure || { code: 'WORKFLOW_FAILED', message: 'One or more workflow dispatches failed.' })
          : null,
        dispatches: dispatchSummaries,
        completedAt: new Date(nowMs).toISOString(),
      };
    }

    return {
      accepted: true,
      duplicate: duplicateReceipt,
      dispatch: committed,
      retriedDispatch,
      unlockedDispatches,
      outboxEvents: emittedOutbox,
      decomposition,
      rootReceipt,
    };
  }

  /**
   * Event-driven outbox consumer for coordinator-dispatchable compute classes
   * (non_repo_ci, cloud_sandbox, persistent_hosting).
   * Polls compact outbox wake-up references via `atax_mcp_workflow_outbox_poll_v1`,
   * atomically claims and executes each pending dispatch on its Gravity-selected
   * compute adapter, and acknowledges processed events via `atax_mcp_workflow_outbox_ack_v1`.
   * Leaves `remote_device` events untouched for ATAX Remote daemons unless explicitly included.
   */
  async function drainPendingOutboxDispatches({
    db,
    consumerId = 'atax-coordinator-consumer',
    targetClasses = ['cloud_remote', 'non_repo_ci', 'cloud_sandbox', 'persistent_hosting'],
    limit = 5,
    leaseSeconds = 60,
    env: runtimeEnv = env,
    onReceipt = null,
    priorityDispatches = [],
    nowMs = nowProvider(),
  } = {}) {
    const priorityEvents = [];
    const seenDispatchIds = new Set();
    const seenEventIds = new Set();
    const priorityDispatchById = new Map();

    if (Array.isArray(priorityDispatches) && priorityDispatches.length > 0) {
      for (const item of priorityDispatches) {
        const d = item?.dispatch || null;
        const e = item?.outboxEvent || null;
        const dId = d?.dispatchId || item?.dispatchId || e?.dispatchId || null;
        const eId = e?.eventId || item?.eventId || null;
        if (!dId || seenDispatchIds.has(dId)) continue;
        seenDispatchIds.add(dId);
        if (eId) seenEventIds.add(eId);
        if (d) priorityDispatchById.set(dId, d);
        priorityEvents.push({
          eventId: eId || `priority:${dId}`,
          eventType: 'dispatch.ready',
          dispatchId: dId,
          targetClass: d?.targetClass || e?.targetClass || null,
          deliveryAttempts: Number(e?.deliveryAttempts || 1),
          _isSyntheticPriority: !eId,
        });
        if (priorityEvents.length >= limit) break;
      }
    }

    const remainingLimit = Math.max(0, limit - priorityEvents.length);
    const polledEvents = remainingLimit > 0
      ? await dispatchStore.pollOutboxEvents(db, {
          consumerId,
          targetClasses,
          limit: remainingLimit,
          leaseSeconds,
          nowMs,
        })
      : [];

    const events = [...priorityEvents];
    for (const pe of Array.isArray(polledEvents) ? polledEvents : []) {
      const peId = pe?.eventId || pe?.event_id;
      const pdId = pe?.dispatchId || pe?.dispatch_id;
      if ((peId && seenEventIds.has(peId)) || (pdId && seenDispatchIds.has(pdId))) continue;
      if (peId) seenEventIds.add(peId);
      if (pdId) seenDispatchIds.add(pdId);
      events.push(pe);
    }

    const processed = [];
    const skipped = [];
    const failed = [];
    const cloudWorkersCache = new Map();

    const getCachedCloudWorkers = async (originDeploymentId) => {
      const cacheKey = originDeploymentId || '__default__';
      if (cloudWorkersCache.has(cacheKey)) return cloudWorkersCache.get(cacheKey);
      const candidates = await resolveTargets(originDeploymentId ? { originDeploymentId } : null, runtimeEnv, db).catch(() => []);
      const cloudWorkers = (Array.isArray(candidates) ? candidates : []).filter((t) =>
        t.targetClass === 'cloud_remote' &&
        t.online !== false &&
        String(t.appUrl || t.endpointIdentity || '').startsWith('http')
      );
      cloudWorkersCache.set(cacheKey, cloudWorkers);
      return cloudWorkers;
    };

    const NON_RETRYABLE_ERROR_CODES = new Set([
      'TARGET_ENDPOINT_MISSING',
      'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN',
      'INVALID_RECEIPT',
    ]);

    for (const evt of events) {
      const eventId = evt?.eventId || evt?.event_id;
      const eventType = evt?.eventType || evt?.event_type;
      const dispatchId = evt?.dispatchId || evt?.dispatch_id;
      const isSyntheticPriority = Boolean(evt?._isSyntheticPriority);
      if (!eventId) continue;

      if (eventType !== 'dispatch.ready' || !dispatchId) {
        if (!isSyntheticPriority) {
          await dispatchStore.ackOutboxEvent(db, { consumerId, eventId, nowMs }).catch(() => undefined);
        }
        skipped.push({ eventId, reason: 'non_dispatch_ready_event' });
        continue;
      }

      const dispatch = priorityDispatchById.get(dispatchId) || (await dispatchStore.getDispatch(db, { dispatchId }));
      if (!dispatch || dispatch.status !== 'pending') {
        if (!isSyntheticPriority) {
          await dispatchStore.ackOutboxEvent(db, { consumerId, eventId, nowMs }).catch(() => undefined);
        }
        skipped.push({ eventId, dispatchId, reason: dispatch ? `status_${dispatch.status}` : 'dispatch_not_found' });
        continue;
      }

      const adapter = adapterByClass.get(dispatch.targetClass);
      if (!adapter || typeof adapter.execute !== 'function') {
        skipped.push({ eventId, dispatchId, targetClass: dispatch.targetClass, reason: 'no_adapter_for_target_class' });
        continue;
      }

      try {
        const envelope = dispatch.envelope || {};
        const originDeploymentId = String(
          envelope?.policy?.originDeploymentId ||
            envelope?.gravity?.originDeploymentId ||
            runtimeEnv?.ATAX_DEPLOYMENT_ID ||
            ''
        ).trim() || null;
        let targetWorkerId = dispatch.targetWorkerId || `${dispatch.selectedProvider || dispatch.targetClass}:${consumerId}`;
        let targetAppUrl = String(
          envelope?.gravity?.targetAppUrl ||
            envelope?.target?.appUrl ||
            dispatch.targetAppUrl ||
            ''
        ).trim() || null;

        if (dispatch.targetClass === 'cloud_remote' && !targetAppUrl) {
          const cloudWorkers = await getCachedCloudWorkers(originDeploymentId);
          const matched =
            cloudWorkers.find((t) => String(t.workerId || '').trim().toLowerCase() === String(targetWorkerId).trim().toLowerCase()) ||
            cloudWorkers[0] ||
            null;
          if (matched) {
            targetWorkerId = matched.workerId;
            targetAppUrl = String(matched.appUrl || matched.endpointIdentity).trim();
          }
        }

        const target = {
          workerId: targetWorkerId,
          targetClass: dispatch.targetClass,
          provider: dispatch.selectedProvider || null,
          ...(targetAppUrl ? { appUrl: targetAppUrl } : {}),
          env: runtimeEnv,
        };
        const result = await adapter.execute({
          db,
          target,
          dispatch,
          envelope,
          nowProvider,
        });
        if (typeof onReceipt === 'function' && result?.receipt) {
          await onReceipt({ db, dispatch, target, result, receipt: result.receipt, nowMs: nowProvider() }).catch(() => undefined);
        }
        if (!isSyntheticPriority) {
          await dispatchStore.ackOutboxEvent(db, { consumerId, eventId, nowMs: nowProvider() }).catch(() => undefined);
        }
        processed.push({
          eventId,
          dispatchId,
          targetClass: dispatch.targetClass,
          selectedProvider: dispatch.selectedProvider || null,
          status: result?.status || result?.receipt?.status || 'completed',
        });
      } catch (err) {
        const errorCode = String(err?.code || 'OUTBOX_DISPATCH_ERROR');
        const errorMessage = err instanceof Error ? err.message.slice(0, 200) : 'outbox_dispatch_error';
        const attempts = Number(evt?.deliveryAttempts ?? evt?.delivery_attempts ?? 1);
        const shouldDeadLetter = NON_RETRYABLE_ERROR_CODES.has(errorCode) || attempts >= 3;
        if (shouldDeadLetter) {
          if (!isSyntheticPriority) {
            await dispatchStore.ackOutboxEvent(db, { consumerId, eventId, nowMs: nowProvider() }).catch(() => undefined);
          }
          const failWorkerId = dispatch.targetWorkerId || consumerId;
          const failureReceipt = {
            dispatchId: dispatch.dispatchId,
            workflowId: dispatch.workflowId,
            runId: dispatch.runId,
            nodeId: dispatch.nodeId,
            workerId: failWorkerId,
            targetClass: dispatch.targetClass,
            status: 'failed',
            fenceToken: dispatch.fencingToken ?? 1,
            errorCode,
            errorMessage,
            completedAt: new Date(nowProvider()).toISOString(),
          };
          const completedFail = await dispatchStore
            .completeDispatch(db, {
              workerId: failWorkerId,
              dispatchId: dispatch.dispatchId,
              fencingToken: dispatch.fencingToken ?? 1,
              receipt: failureReceipt,
              nowMs: nowProvider(),
            })
            .catch(() => null);
          if (typeof onReceipt === 'function') {
            await onReceipt({
              db,
              dispatch,
              target: { workerId: failWorkerId, targetClass: dispatch.targetClass },
              result: completedFail?.dispatch || { ...dispatch, status: 'failed', receipt: failureReceipt },
              receipt: failureReceipt,
              nowMs: nowProvider(),
            }).catch(() => undefined);
          }
        }
        failed.push({
          eventId,
          dispatchId,
          targetClass: dispatch.targetClass,
          selectedProvider: dispatch.selectedProvider || null,
          error: errorMessage,
          deadLettered: shouldDeadLetter,
        });
      }
    }

    return {
      polled: events.length,
      processedCount: processed.length,
      skippedCount: skipped.length,
      failedCount: failed.length,
      processed,
      skipped,
      failed,
    };
  }

  return {
    dispatchStore,
    resolveTargets,
    selectComputeViaGravity,
    selectExecutableGravityTarget,
    dispatchNode,
    admitAndDecomposeRun,
    claimAndExecuteNextDispatch,
    drainPendingOutboxDispatches,
    reconcileDispatchReceipt,
    cancelRunDispatches,
  };
}
