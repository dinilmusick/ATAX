/**
 * tools/atax-mcp/remote-workflow-adapter.mjs
 *
 * First-class Techne adapter for `remote_workflow` nodes.
 *
 * Architecture:
 *   MCP Client -> Cloudflare ATAX MCP -> Techne Workflow Engine
 *     -> remote-workflow-adapter (this file)
 *       -> Existing `/api/local-workers/dispatches/*` transport (explicit workerId!)
 *         -> Selected Remote Worker -> Local Workflow Runtime -> Appium -> OS
 *
 * Hard invariants:
 *   - NEVER silently falls back to another machine when `workerId` is offline/unavailable.
 *   - Validates remote workflow input schemas when advertised by the remote.
 *   - Checks revision freshness (`expectedRevision`) for global workflows.
 *   - Propagates AbortSignal / cancellation to the remote dispatch.
 *   - Redacts secrets in inputs, outputs, errors, and provenance.
 */

import crypto from 'node:crypto';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import {
  REMOTE_DISPATCH_OPS,
  REMOTE_WORKFLOW_NODE_KIND,
  REMOTE_WORKFLOW_PROTOCOL_VERSION,
  normalizeRemoteWorkerDescriptor,
  redactRemoteSecrets,
  validateInputsAgainstJsonSchema,
  validateRemoteWorkflowNode,
} from '../../shared/remote-workflow-protocol.mjs';
import { validateLaunchApplicationRequest } from '../../shared/remote-session-launch-contract.mjs';

const DISTRIBUTED_PROTOCOL = 'atax-workflow-execution-v1';

function stripUndefinedDeep(value) {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item === undefined ? null : item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = stripUndefinedDeep(v);
    }
    return out;
  }
  return value;
}

function makeError(code, message, details = {}) {
  const err = new Error(message);
  err.code = code;
  err.details = details;
  return err;
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function getDispatchTerminalState(dispatch) {
  const st = String(dispatch?.status || '').toLowerCase();
  return st === 'succeeded' || st === 'completed' || st === 'failed' || st === 'cancelled' || st === 'timed_out' || st === 'expired';
}

export function createRemoteWorkflowAdapter({
  localWorkerStore = null,
  dispatchStore = null,
  defaultPollIntervalMs = 250,
  defaultTimeoutMs = 60_000,
} = {}) {
  function resolveWorkerStore({ env = null, fetcher = globalThis.fetch, db = null } = {}) {
    const runtimeEnv = env && typeof env === 'object' ? { ...env } : {};
    if (!runtimeEnv.__ledgerDb && db && typeof db.request === 'function') {
      runtimeEnv.__ledgerDb = db;
    }
    const hasRemoteDb = Boolean(
      (runtimeEnv.__ledgerDb && typeof runtimeEnv.__ledgerDb.request === 'function')
      || ((runtimeEnv.ATAX_SUPABASE_URL || runtimeEnv.SUPABASE_URL) && (runtimeEnv.ATAX_SUPABASE_SERVICE_ROLE_KEY || runtimeEnv.SUPABASE_SERVICE_ROLE_KEY))
    );
    if (hasRemoteDb && !runtimeEnv.__localWorkerMemoryStore && (!localWorkerStore || localWorkerStore.backend === 'memory')) {
      return createLocalWorkerStore(runtimeEnv, fetcher || globalThis.fetch);
    }
    return localWorkerStore;
  }

  async function listRemoteWorkers({ query = '', env = null, fetcher = globalThis.fetch, db = null } = {}) {
    const activeWorkerStore = resolveWorkerStore({ env, fetcher, db });
    if (!activeWorkerStore || typeof activeWorkerStore.listWorkers !== 'function') {
      return [];
    }
    const rawWorkers = await activeWorkerStore.listWorkers().catch(() => []);
    const q = String(query || '').trim().toLowerCase();
    const genericDiscovery = !q || /^(remote|remotes|remote[\s_-]*workers?|remote[\s_-]*workflows?|workers?|machines?|devices?)$/i.test(q);
    return (Array.isArray(rawWorkers) ? rawWorkers : [])
      .map((w) => normalizeRemoteWorkerDescriptor(w))
      .filter(Boolean)
      .filter((w) => {
        if (genericDiscovery) return true;
        if (w.workerId.toLowerCase().includes(q) || w.os.toLowerCase().includes(q) || w.hostname.toLowerCase().includes(q)) return true;
        if (w.capabilities.some((c) => c.id.toLowerCase().includes(q) || c.name.toLowerCase().includes(q))) return true;
        if (w.localWorkflows.some((wf) => wf.name.toLowerCase().includes(q) || wf.id.toLowerCase().includes(q))) return true;
        return false;
      });
  }

  async function requireWorker(workerId, { env = null, fetcher = globalThis.fetch, db = null } = {}) {
    const targetId = String(workerId || '').trim();
    if (!targetId) {
      throw makeError('REMOTE_INVALID_INPUT', 'Explicit workerId is required (no silent cross-machine fallback).');
    }
    const workers = await listRemoteWorkers({ env, fetcher, db });
    const match = workers.find((w) => w.workerId === targetId);
    if (!match) {
      throw makeError('REMOTE_UNAVAILABLE', `Remote worker "${targetId}" is not registered.`, { workerId: targetId });
    }
    if (!match.online) {
      throw makeError(
        'REMOTE_DISCONNECTED',
        `Remote worker "${targetId}" is currently offline (${match.status}). Refusing silent fallback to another machine.`,
        { workerId: targetId, status: match.status, os: match.os }
      );
    }
    return match;
  }

  async function dispatchAndAwait({
    db,
    principal,
    workflow,
    run,
    node,
    workerId,
    operation,
    payload,
    timeoutMs,
    abortSignal,
    provenance = {},
  }) {
    if (!dispatchStore || typeof dispatchStore.createDispatch !== 'function') {
      throw makeError('REMOTE_UNAVAILABLE', 'Workflow dispatch store is not configured for remote execution.');
    }
    const dispatchId = `disp_${crypto.randomBytes(8).toString('hex')}`;
    const safePayload = stripUndefinedDeep(redactRemoteSecrets(payload));
    const idempotencyKey = `${run?.id || 'run'}:${node?.id || 'node'}:${dispatchId}`;
    const deadlineMs = Date.now() + Math.max(500, Math.min(Number(timeoutMs || defaultTimeoutMs), 300_000));

    const envelope = stripUndefinedDeep({
      protocol: DISTRIBUTED_PROTOCOL,
      remoteWorkflowProtocol: REMOTE_WORKFLOW_PROTOCOL_VERSION,
      dispatchId,
      workflowId: workflow?.id || 'unknown',
      runId: run?.id || 'unknown',
      nodeId: node?.id || 'remote_workflow',
      nodeKind: REMOTE_WORKFLOW_NODE_KIND,
      executionKind: 'remote_workflow',
      targetClass: 'remote_device',
      targetWorkerId: workerId,
      idempotencyKey,
      policy: { attempt: 1, allowCrossMachineFallback: false },
      provenance: redactRemoteSecrets(provenance),
      inputs: {
        mode: 'inline',
        value: {
          kind: REMOTE_WORKFLOW_NODE_KIND,
          operation,
          ...safePayload,
        },
      },
    });

    await dispatchStore.createDispatch(db, {
      dispatchId,
      idempotencyKey,
      ownerId: principal.id,
      workflowId: workflow?.id || 'unknown',
      workflowRevision: workflow?.revision ?? 1,
      runId: run?.id || 'unknown',
      nodeId: node?.id || 'remote_workflow',
      targetClass: 'remote_device',
      targetWorkerId: workerId,
      status: 'pending',
      envelope,
      fencingToken: 1,
      maxAttempts: 1,
      expiresAt: new Date(deadlineMs + 60_000).toISOString(),
    });

    const cancelOnAbort = async () => {
      try {
        await dispatchStore.cancelDispatches(db, {
          ownerId: principal.id,
          runId: run?.id || 'unknown',
          dispatchId,
          reason: 'cancelled_by_parent_workflow',
        });
      } catch {
        // Best-effort remote cancellation propagation
      }
    };

    if (abortSignal?.aborted) {
      await cancelOnAbort();
      throw makeError('REMOTE_CANCELLED', `Remote dispatch "${dispatchId}" cancelled before pickup.`, { dispatchId, workerId });
    }

    let aborted = false;
    const onAbort = () => {
      aborted = true;
      cancelOnAbort();
    };
    abortSignal?.addEventListener('abort', onAbort, { once: true });

    const isRemoteLedger = Boolean(db && (typeof db.request === 'function' || typeof db.rpc === 'function'));
    const basePollMs = isRemoteLedger
      ? Math.max(1000, Number(defaultPollIntervalMs || 1000))
      : Math.max(10, Number(defaultPollIntervalMs || 250));
    let pollAttempt = 0;

    try {
      while (Date.now() < deadlineMs) {
        if (aborted || abortSignal?.aborted) {
          throw makeError('REMOTE_CANCELLED', `Remote workflow execution cancelled on "${workerId}".`, { dispatchId, workerId });
        }
        const current = await dispatchStore.getDispatch(db, { dispatchId, ownerId: principal.id });
        if (current && getDispatchTerminalState(current)) {
          const receipt = current.receipt || current.result || null;
          const outputVal = receipt?.output?.value ?? receipt?.output ?? null;
          const status = String(current.status || '').toLowerCase();

          if (status === 'cancelled') {
            throw makeError('REMOTE_CANCELLED', receipt?.error?.message || `Remote dispatch "${dispatchId}" was cancelled.`, {
              dispatchId,
              workerId,
              remoteRunId: outputVal?.runId || null,
            });
          }
          if (status === 'failed' || status === 'timed_out' || status === 'expired' || (isPlainObject(outputVal) && outputVal.ok === false)) {
            const errCode = outputVal?.code || receipt?.error?.code || (status === 'timed_out' ? 'REMOTE_EXECUTION_TIMEOUT' : 'REMOTE_EXECUTION_FAILED');
            const errMsg = outputVal?.error || receipt?.error?.message || `Remote execution failed (${status}) on "${workerId}".`;
            throw makeError(String(errCode), String(redactRemoteSecrets(errMsg)), {
              dispatchId,
              workerId,
              remoteRunId: outputVal?.runId || null,
              remoteStatus: status,
            });
          }
          return {
            ok: true,
            dispatchId,
            workerId,
            remoteRunId: outputVal?.runId || null,
            output: redactRemoteSecrets(outputVal),
          };
        }
        pollAttempt += 1;
        const stepDelayMs = isRemoteLedger
          ? Math.min(2000, Math.round(basePollMs * (pollAttempt > 4 ? 1.5 : 1)))
          : basePollMs;
        const remaining = deadlineMs - Date.now();
        if (remaining <= 0) break;
        await new Promise((r) => setTimeout(r, Math.min(stepDelayMs, remaining)));
      }

      await cancelOnAbort();
      throw makeError('REMOTE_EXECUTION_TIMEOUT', `Timed out waiting for remote worker "${workerId}" (dispatch ${dispatchId}).`, {
        dispatchId,
        workerId,
      });
    } finally {
      abortSignal?.removeEventListener('abort', onAbort);
    }
  }

  async function executeNode({
    db,
    principal,
    env = null,
    fetcher = globalThis.fetch,
    workflow,
    run,
    node,
    nodeInput,
    timeoutMs,
    abortSignal,
    resolveGlobalWorkflow = null,
    parentProvenance = null,
  }) {
    const check = validateRemoteWorkflowNode(node);
    if (!check.valid) {
      throw makeError('REMOTE_INVALID_INPUT', check.errors.join(' '));
    }
    const op = check.operation;
    const rawIn = isPlainObject(nodeInput) ? nodeInput : {};
    const workerId = String(node.workerId || node.targetWorkerId || rawIn.workerId || '').trim();

    if (op === 'discover_remotes') {
      const workers = await listRemoteWorkers({ query: rawIn.query || '', env, fetcher, db });
      return { ok: true, operation: op, count: workers.length, workers };
    }

    // All remaining ops target an explicit remote worker (NO silent fallback).
    const worker = await requireWorker(workerId, { env, fetcher, db });

    const provenance = {
      parentWorkflowId: workflow?.id || null,
      parentWorkflowRevision: workflow?.revision ?? 1,
      parentRunId: run?.id || null,
      callerNodeId: node?.id || null,
      targetWorkerId: worker.workerId,
      targetOs: worker.os,
      ...(parentProvenance || {}),
    };

    if (op === 'discover_capabilities') {
      if (worker.localRuntimeActive && rawIn.refresh !== true) {
        return {
          ok: true,
          operation: op,
          workerId: worker.workerId,
          os: worker.os,
          availability: worker.availability,
          automationDriver: worker.automationDriver,
          capabilities: worker.capabilities,
        };
      }
      const res = await dispatchAndAwait({
        db, principal, workflow, run, node, workerId: worker.workerId,
        operation: REMOTE_DISPATCH_OPS.CAPABILITIES_LIST,
        payload: { filters: rawIn.filters || {} },
        timeoutMs, abortSignal, provenance,
      });
      return { ok: true, operation: op, workerId: worker.workerId, ...res.output };
    }

    if (op === 'discover_workflows') {
      if (worker.localRuntimeActive && rawIn.refresh !== true) {
        return {
          ok: true,
          operation: op,
          workerId: worker.workerId,
          os: worker.os,
          workflows: worker.localWorkflows,
        };
      }
      const res = await dispatchAndAwait({
        db, principal, workflow, run, node, workerId: worker.workerId,
        operation: REMOTE_DISPATCH_OPS.WORKFLOWS_LIST,
        payload: { includeGlobal: rawIn.includeGlobal !== false, query: rawIn.query || '' },
        timeoutMs, abortSignal, provenance,
      });
      return { ok: true, operation: op, workerId: worker.workerId, ...res.output };
    }

    if (op === 'get_workflow_schema') {
      const wfKey = String(node.workflowName || node.remoteWorkflowName || rawIn.workflowName || rawIn.name || rawIn.workflowId || '').trim();
      const res = await dispatchAndAwait({
        db, principal, workflow, run, node, workerId: worker.workerId,
        operation: REMOTE_DISPATCH_OPS.WORKFLOWS_GET,
        payload: { workflowIdOrName: wfKey },
        timeoutMs, abortSignal, provenance,
      });
      if (!res.output || res.output.workflow === null) {
        throw makeError('REMOTE_WORKFLOW_NOT_FOUND', `Workflow "${wfKey}" not found on remote "${worker.workerId}".`, {
          workerId: worker.workerId, workflowName: wfKey,
        });
      }
      return { ok: true, operation: op, workerId: worker.workerId, workflow: res.output.workflow };
    }

    if (op === 'execute_workflow') {
      const wfKey = String(node.workflowName || node.remoteWorkflowName || rawIn.workflowName || rawIn.name || rawIn.workflowId || '').trim();
      const wfInputs = isPlainObject(rawIn.inputs) ? rawIn.inputs : (isPlainObject(node.workflowInputs) ? node.workflowInputs : {});

      // Pre-validate against advertised remote schema when present
      const advertised = worker.localWorkflows.find(
        (w) => w.name.toLowerCase() === wfKey.toLowerCase() || w.id.toLowerCase() === wfKey.toLowerCase()
      );
      if (advertised?.inputSchema) {
        const schemaCheck = validateInputsAgainstJsonSchema(wfInputs, advertised.inputSchema, `remote(${wfKey}).inputs`);
        if (!schemaCheck.valid) {
          throw makeError('REMOTE_INVALID_INPUT', schemaCheck.errors.join('; '), {
            workerId: worker.workerId, workflowName: wfKey, validationErrors: schemaCheck.errors,
          });
        }
      }

      const res = await dispatchAndAwait({
        db, principal, workflow, run, node, workerId: worker.workerId,
        operation: REMOTE_DISPATCH_OPS.WORKFLOWS_EXECUTE,
        payload: {
          workflowName: wfKey,
          inputs: wfInputs,
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(Array.isArray(rawIn.grantedPermissions) ? { grantedPermissions: rawIn.grantedPermissions } : {}),
        },
        timeoutMs, abortSignal, provenance,
      });
      return {
        ok: true,
        operation: op,
        workerId: worker.workerId,
        os: worker.os,
        dispatchId: res.dispatchId,
        remoteRunId: res.remoteRunId,
        remoteWorkflowName: res.output?.workflowName || wfKey,
        remoteWorkflowRevision: res.output?.revision ?? null,
        output: res.output?.output ?? res.output,
        provenance: {
          ...provenance,
          remoteRunId: res.remoteRunId,
          remoteCallChain: res.output?.provenance?.callChain || [],
        },
      };
    }

    if (op === 'execute_global_workflow') {
      const sourceId = String(node.sourceWorkflowId || node.workflowId || rawIn.sourceWorkflowId || rawIn.workflowId || '').trim();
      if (typeof resolveGlobalWorkflow !== 'function') {
        throw makeError('REMOTE_UNAVAILABLE', 'Global workflow resolver is not configured.');
      }
      const globalWf = await resolveGlobalWorkflow(sourceId);
      if (!globalWf) {
        throw makeError('REMOTE_WORKFLOW_NOT_FOUND', `Global workflow "${sourceId}" not found.`, { sourceId });
      }
      const expectedRev = node.expectedRevision ?? rawIn.expectedRevision;
      if (expectedRev != null && Number(expectedRev) !== Number(globalWf.revision ?? 1)) {
        throw makeError(
          'STALE_WORKFLOW_REVISION',
          `Global workflow "${sourceId}" revision mismatch: expected ${expectedRev}, current is ${globalWf.revision ?? 1}.`,
          { sourceId, expectedRevision: Number(expectedRev), actualRevision: Number(globalWf.revision ?? 1) }
        );
      }
      const wfInputs = isPlainObject(rawIn.inputs) ? rawIn.inputs : (isPlainObject(node.workflowInputs) ? node.workflowInputs : {});
      const res = await dispatchAndAwait({
        db, principal, workflow, run, node, workerId: worker.workerId,
        operation: REMOTE_DISPATCH_OPS.WORKFLOWS_GLOBAL_SYNC_AND_EXECUTE,
        payload: {
          globalWorkflow: {
            sourceId: globalWf.id,
            name: globalWf.name || globalWf.definition?.name || globalWf.id,
            description: globalWf.description || globalWf.definition?.description || '',
            sourceRevision: globalWf.revision ?? 1,
            definition: globalWf.definition,
            inputSchema: globalWf.inputSchema || globalWf.definition?.inputSchema || null,
            outputSchema: globalWf.outputSchema || globalWf.definition?.outputSchema || null,
            provenance: {
              registry: 'atax-central',
              syncedFrom: 'atax_workflow',
              publishedBy: principal.id,
            },
          },
          inputs: wfInputs,
          timeoutMs,
        },
        timeoutMs, abortSignal,
        provenance: { ...provenance, sourceWorkflowId: globalWf.id, sourceWorkflowRevision: globalWf.revision ?? 1 },
      });
      return {
        ok: true,
        operation: op,
        workerId: worker.workerId,
        os: worker.os,
        sourceWorkflowId: globalWf.id,
        sourceWorkflowRevision: globalWf.revision ?? 1,
        dispatchId: res.dispatchId,
        remoteRunId: res.remoteRunId,
        output: res.output?.output ?? res.output,
        provenance: {
          ...provenance,
          sourceWorkflowId: globalWf.id,
          sourceWorkflowRevision: globalWf.revision ?? 1,
          remoteRunId: res.remoteRunId,
        },
      };
    }

    if (op === 'automation_execute') {
      const request = isPlainObject(rawIn.request) ? rawIn.request : { ...rawIn };
      delete request.workerId;
      const res = await dispatchAndAwait({
        db, principal, workflow, run, node, workerId: worker.workerId,
        operation: REMOTE_DISPATCH_OPS.AUTOMATION_EXECUTE,
        payload: { request },
        timeoutMs, abortSignal, provenance,
      });
      return { ok: true, operation: op, workerId: worker.workerId, dispatchId: res.dispatchId, result: res.output };
    }

    if (op === 'prepare_session') {
      const request = isPlainObject(rawIn.request) ? { ...rawIn.request } : { ...rawIn };
      delete request.workerId;
      delete request.operation;
      const res = await dispatchAndAwait({
        db, principal, workflow, run, node, workerId: worker.workerId,
        operation: REMOTE_DISPATCH_OPS.SESSION_PREPARE,
        payload: { request },
        timeoutMs, abortSignal, provenance,
      });
      return { ok: true, operation: op, workerId: worker.workerId, os: worker.os, dispatchId: res.dispatchId, result: res.output };
    }

    if (op === 'launch_application') {
      const rawReq = isPlainObject(rawIn.request) ? { ...rawIn.request } : { ...rawIn };
      delete rawReq.workerId;
      delete rawReq.operation;
      const checkReq = validateLaunchApplicationRequest(rawReq);
      if (!checkReq.valid) {
        throw makeError('REMOTE_INVALID_INPUT', checkReq.errors.join(' '), {
          workerId: worker.workerId,
          validationErrors: checkReq.errors,
        });
      }
      const res = await dispatchAndAwait({
        db, principal, workflow, run, node, workerId: worker.workerId,
        operation: REMOTE_DISPATCH_OPS.LAUNCH_APPLICATION,
        payload: { request: checkReq.normalized },
        timeoutMs, abortSignal, provenance,
      });
      return { ok: true, operation: op, workerId: worker.workerId, os: worker.os, dispatchId: res.dispatchId, result: res.output };
    }

    if (op === 'inspect_run') {
      const res = await dispatchAndAwait({
        db, principal, workflow, run, node, workerId: worker.workerId,
        operation: REMOTE_DISPATCH_OPS.WORKFLOWS_HISTORY,
        payload: { workflowId: rawIn.workflowId || null, limit: rawIn.limit || 20 },
        timeoutMs, abortSignal, provenance,
      });
      return { ok: true, operation: op, workerId: worker.workerId, ...res.output };
    }

    if (op === 'cancel_run') {
      const targetDispatchId = String(rawIn.dispatchId || '').trim();
      const targetRunId = String(rawIn.runId || run?.id || '').trim();
      if (!dispatchStore?.cancelDispatches) {
        throw makeError('REMOTE_UNAVAILABLE', 'Dispatch cancellation is not configured.');
      }
      const cancelled = await dispatchStore.cancelDispatches(db, {
        ownerId: principal.id,
        runId: targetRunId,
        dispatchId: targetDispatchId || null,
        reason: rawIn.reason || 'cancelled_by_techne_node',
      });
      return { ok: true, operation: op, workerId: worker.workerId, ...cancelled };
    }

    if (op === 'admin_snapshot') {
      const res = await dispatchAndAwait({
        db, principal, workflow, run, node, workerId: worker.workerId,
        operation: REMOTE_DISPATCH_OPS.ADMIN_SNAPSHOT,
        payload: {},
        timeoutMs, abortSignal, provenance,
      });
      return { ok: true, operation: op, workerId: worker.workerId, snapshot: res.output };
    }

    throw makeError('REMOTE_INVALID_INPUT', `Unsupported remote_workflow operation "${op}".`);
  }

  return {
    listRemoteWorkers,
    executeNode,
  };
}
