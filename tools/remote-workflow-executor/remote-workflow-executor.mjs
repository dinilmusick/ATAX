/**
 * tools/remote-workflow-executor/remote-workflow-executor.mjs
 *
 * Canonical platform-independent Remote Execution Target engine implementing
 * `atax-workflow-execution-v1`.
 *
 * Works identically across Linux, macOS, Android, iOS, and future Cloudflare/Vercel
 * Remote deployments by delegating OS lifecycle & availability semantics to a
 * platform adapter.
 */
import {
  DEFAULT_LEASE_SECONDS,
  DISTRIBUTED_WORKFLOW_PROTOCOL,
  createExecutionReceipt,
  validateExecutionEnvelope,
} from '../../shared/distributed-workflow-contract.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Creates a Remote execution target client bound to a platform adapter,
 * a transport (HTTP to ATAX `/api/remote/*` or direct in-process store for tests),
 * and a capability/node handler map.
 */
export function createRemoteWorkflowExecutor({
  adapter,
  transport,
  executeNode,
  heartbeatIntervalMs = 5_000,
  nowProvider = () => Date.now(),
} = {}) {
  if (!adapter || typeof adapter.getRegistrationProfile !== 'function') {
    throw new Error('A valid platform adapter with getRegistrationProfile() is required.');
  }
  if (!transport || typeof transport.register !== 'function') {
    throw new Error('A valid transport is required.');
  }
  if (typeof executeNode !== 'function') {
    throw new Error('An executeNode(envelope, ctx) handler is required.');
  }

  let activeInvocations = 0;
  let registered = false;
  const activeAbortControllers = new Map();

  function getProfile() {
    const base = adapter.getRegistrationProfile();
    return {
      ...base,
      protocolVersions: [DISTRIBUTED_WORKFLOW_PROTOCOL],
      activeInvocations,
    };
  }

  async function register() {
    const profile = getProfile();
    const res = await transport.register(profile);
    registered = true;
    return res;
  }

  async function heartbeat() {
    const profile = getProfile();
    return transport.heartbeat(profile.workerId, {
      status: activeInvocations >= profile.maxConcurrency ? 'busy' : (profile.availabilityState === 'suspended' ? 'idle' : 'idle'),
      availabilityState: profile.availabilityState,
      activeInvocations,
      maxConcurrency: profile.maxConcurrency,
      backgroundRestricted: profile.backgroundRestricted,
      maxExecutionSeconds: profile.maxExecutionSeconds ?? undefined,
    });
  }

  async function executeEnvelopeDirectly(envelope, { fenceToken = null } = {}) {
    const profile = getProfile();
    const effectiveFence = Number(fenceToken ?? envelope?.fenceToken ?? 1);
    const startedIso = new Date(nowProvider()).toISOString();

    // 1. Validate envelope contract, bounds, and secret isolation
    const envValidation = validateExecutionEnvelope(envelope);
    if (!envValidation.valid) {
      return createExecutionReceipt({
        dispatchId: envelope?.dispatchId || 'unknown',
        workflowId: envelope?.workflowId || 'unknown',
        runId: envelope?.runId || 'unknown',
        nodeId: envelope?.nodeId || 'unknown',
        workerId: profile.workerId,
        status: 'rejected',
        attempt: envelope?.policy?.attempt || 1,
        fenceToken: effectiveFence,
        startedAt: startedIso,
        completedAt: new Date(nowProvider()).toISOString(),
        error: {
          code: 'INVALID_ENVELOPE',
          message: envValidation.errors.join(' '),
          retryable: false,
        },
      });
    }

    // 2. Platform lifecycle & concurrency admission check (e.g., iOS/Android background restrictions)
    if (typeof adapter.canAcceptEnvelope === 'function') {
      const admission = adapter.canAcceptEnvelope(envelope, { activeInvocations });
      if (!admission.allowed) {
        return createExecutionReceipt({
          dispatchId: envelope.dispatchId,
          workflowId: envelope.workflowId,
          runId: envelope.runId,
          nodeId: envelope.nodeId,
          workerId: profile.workerId,
          status: 'rejected',
          attempt: envelope.policy?.attempt || 1,
          fenceToken: effectiveFence,
          startedAt: startedIso,
          completedAt: new Date(nowProvider()).toISOString(),
          error: {
            code: admission.code || 'PLATFORM_UNAVAILABLE',
            message: admission.reason || 'Execution target cannot accept work in its current lifecycle state.',
            retryable: true,
          },
        });
      }
    }

    if (activeInvocations >= profile.maxConcurrency) {
      return createExecutionReceipt({
        dispatchId: envelope.dispatchId,
        workflowId: envelope.workflowId,
        runId: envelope.runId,
        nodeId: envelope.nodeId,
        workerId: profile.workerId,
        status: 'rejected',
        attempt: envelope.policy?.attempt || 1,
        fenceToken: effectiveFence,
        startedAt: startedIso,
        completedAt: new Date(nowProvider()).toISOString(),
        error: {
          code: 'CONCURRENCY_LIMIT_REACHED',
          message: `Worker "${profile.workerId}" is at max concurrency (${profile.maxConcurrency}).`,
          retryable: true,
        },
      });
    }

    activeInvocations += 1;
    const abortController = new AbortController();
    activeAbortControllers.set(envelope.dispatchId, abortController);

    const deadlineMs = Date.parse(envelope.deadline || '');
    const platformCapMs = profile.maxExecutionSeconds ? profile.maxExecutionSeconds * 1000 : null;
    const rawRemainingMs = Number.isFinite(deadlineMs) ? Math.max(50, deadlineMs - nowProvider()) : 30_000;
    const effectiveTimeoutMs = platformCapMs ? Math.min(rawRemainingMs, platformCapMs) : rawRemainingMs;

    let leaseTimer = null;
    let timeoutTimer = null;
    let cancelledByCoordinator = false;
    let timedOut = false;

    if (typeof transport.heartbeatDispatch === 'function' && heartbeatIntervalMs > 0) {
      leaseTimer = setInterval(async () => {
        try {
          const hbRes = await transport.heartbeatDispatch(profile.workerId, envelope.dispatchId, {
            fenceToken: effectiveFence,
            leaseSeconds: envelope.policy?.leaseSeconds || DEFAULT_LEASE_SECONDS,
            status: 'running',
          });
          if (hbRes?.cancelRequested) {
            cancelledByCoordinator = true;
            abortController.abort();
          }
        } catch {
          // transient heartbeat error; lease expiry will reconcile
        }
      }, heartbeatIntervalMs);
    }

    try {
      const output = await new Promise((resolve, reject) => {
        timeoutTimer = setTimeout(() => {
          timedOut = true;
          abortController.abort();
          reject(Object.assign(new Error(`Node execution timed out after ${effectiveTimeoutMs}ms.`), { code: 'EXECUTION_TIMEOUT' }));
        }, effectiveTimeoutMs);

        Promise.resolve()
          .then(() =>
            executeNode(envelope, {
              workerId: profile.workerId,
              platform: profile.platform,
              signal: abortController.signal,
              adapter,
            })
          )
          .then(resolve, reject);
      });

      const completedIso = new Date(nowProvider()).toISOString();
      return createExecutionReceipt({
        dispatchId: envelope.dispatchId,
        workflowId: envelope.workflowId,
        runId: envelope.runId,
        nodeId: envelope.nodeId,
        workerId: profile.workerId,
        status: cancelledByCoordinator ? 'cancelled' : 'succeeded',
        attempt: envelope.policy?.attempt || 1,
        fenceToken: effectiveFence,
        startedAt: startedIso,
        completedAt: completedIso,
        output: cancelledByCoordinator ? null : output,
        evidence: [
          `platform:${profile.platform}`,
          `targetClass:${profile.targetClass}`,
          `worker:${profile.workerId}`,
        ],
      });
    } catch (err) {
      const completedIso = new Date(nowProvider()).toISOString();
      const status = cancelledByCoordinator
        ? 'cancelled'
        : timedOut || err?.code === 'EXECUTION_TIMEOUT'
          ? 'timed_out'
          : 'failed';
      return createExecutionReceipt({
        dispatchId: envelope.dispatchId,
        workflowId: envelope.workflowId,
        runId: envelope.runId,
        nodeId: envelope.nodeId,
        workerId: profile.workerId,
        status,
        attempt: envelope.policy?.attempt || 1,
        fenceToken: effectiveFence,
        startedAt: startedIso,
        completedAt: completedIso,
        error: {
          code: err?.code || (status === 'timed_out' ? 'EXECUTION_TIMEOUT' : 'NODE_EXECUTION_FAILED'),
          message: err?.message || 'Remote node execution failed.',
          retryable: Boolean(err?.retryable ?? (status === 'timed_out')),
        },
        evidence: [`platform:${profile.platform}`, `worker:${profile.workerId}`],
      });
    } finally {
      if (leaseTimer) clearInterval(leaseTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      activeAbortControllers.delete(envelope.dispatchId);
      activeInvocations = Math.max(0, activeInvocations - 1);
    }
  }

  async function pollAndExecuteOnce() {
    const profile = getProfile();
    if (!registered) await register();

    // Respect platform background restrictions before polling
    if (typeof adapter.canPoll === 'function' && !adapter.canPoll({ activeInvocations })) {
      return { polled: false, reason: `platform_restricted:${profile.availabilityState}` };
    }
    if (activeInvocations >= profile.maxConcurrency) {
      return { polled: false, reason: 'concurrency_full' };
    }

    const claimed = await transport.pollDispatch(profile.workerId, {
      leaseSeconds: DEFAULT_LEASE_SECONDS,
    });
    if (!claimed || !isObj(claimed.envelope)) {
      return { polled: true, executed: false };
    }

    const receipt = await executeEnvelopeDirectly(claimed.envelope, {
      fenceToken: claimed.fencingToken ?? claimed.envelope.fenceToken,
    });

    const submitRes = await transport.submitReceipt(profile.workerId, claimed.dispatchId, {
      fenceToken: claimed.fencingToken ?? claimed.envelope.fenceToken,
      receipt,
    });

    return {
      polled: true,
      executed: true,
      dispatchId: claimed.dispatchId,
      receipt,
      submitRes,
    };
  }

  function cancelLocalExecution(dispatchId) {
    const ctrl = activeAbortControllers.get(dispatchId);
    if (ctrl) {
      ctrl.abort();
      return true;
    }
    return false;
  }

  return {
    adapter,
    getProfile,
    register,
    heartbeat,
    executeEnvelopeDirectly,
    pollAndExecuteOnce,
    cancelLocalExecution,
    get activeInvocations() {
      return activeInvocations;
    },
  };
}

/**
 * Creates an HTTP transport targeting an ATAX coordinator's `/api/remote/*` endpoints.
 */
export function createHttpRemoteTransport({
  baseUrl,
  authToken,
  fetcher = globalThis.fetch,
} = {}) {
  const origin = String(baseUrl || '').trim().replace(/\/+$/, '');
  const headers = () => ({
    'content-type': 'application/json',
    'x-atax-protocol': DISTRIBUTED_WORKFLOW_PROTOCOL,
    ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
  });

  async function postJson(path, body) {
    const res = await fetcher(`${origin}${path}`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data?.error || `HTTP ${res.status} on ${path}`), { status: res.status, data });
    }
    return data;
  }

  return {
    register: (profile) => postJson('/api/remote/register', profile),
    heartbeat: (workerId, patch) => postJson('/api/remote/heartbeat', { workerId, ...patch }),
    pollDispatch: async (workerId, opts = {}) => {
      const res = await postJson('/api/remote/dispatches/poll', { workerId, ...opts });
      return res.dispatch || null;
    },
    heartbeatDispatch: (workerId, dispatchId, opts = {}) =>
      postJson(`/api/remote/dispatches/${encodeURIComponent(dispatchId)}/heartbeat`, { workerId, ...opts }),
    submitReceipt: (workerId, dispatchId, { fenceToken, receipt }) =>
      postJson(`/api/remote/dispatches/${encodeURIComponent(dispatchId)}/receipt`, { workerId, fenceToken, receipt }),
  };
}

/**
 * Creates a direct in-process transport bound to a LocalWorkerStore and WorkflowDispatchStore.
 * Used by local unit/integration tests and embedded workers.
 */
export function createInProcessRemoteTransport({
  localWorkerStore,
  dispatchStore,
  db = null,
  nowProvider = () => Date.now(),
} = {}) {
  return {
    register: (profile) => localWorkerStore.registerWorker(profile),
    heartbeat: (workerId, patch) => localWorkerStore.heartbeatWorker(workerId, patch),
    pollDispatch: (workerId, { leaseSeconds = DEFAULT_LEASE_SECONDS } = {}) =>
      dispatchStore.claimDispatch(db, { workerId, leaseSeconds, nowMs: nowProvider() }),
    heartbeatDispatch: (workerId, dispatchId, { fenceToken, leaseSeconds = DEFAULT_LEASE_SECONDS, status = 'running' } = {}) =>
      dispatchStore.heartbeatDispatch(db, {
        workerId,
        dispatchId,
        fencingToken: fenceToken,
        leaseSeconds,
        status,
        nowMs: nowProvider(),
      }),
    submitReceipt: (workerId, dispatchId, { fenceToken, receipt }) =>
      dispatchStore.completeDispatch(db, {
        workerId,
        dispatchId,
        fencingToken: fenceToken,
        receipt,
        nowMs: nowProvider(),
      }),
  };
}
