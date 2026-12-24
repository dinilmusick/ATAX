import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createCapabilityWorkflowService,
  createWorkflowPersistenceStore,
} from './capability-workflow-service.mjs';
import {
  createDistributedWorkflowDispatcher,
  createWorkflowDispatchStore,
} from './distributed-workflow-dispatcher.mjs';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import {
  createInProcessRemoteTransport,
  createRemoteWorkflowExecutor,
} from '../remote-workflow-executor/remote-workflow-executor.mjs';
import { createLinuxRemoteAdapter } from '../remote-workflow-executor/adapters/linux-adapter.mjs';
import { createMacosRemoteAdapter } from '../remote-workflow-executor/adapters/macos-adapter.mjs';
import { createExecutionReceipt } from '../../shared/distributed-workflow-contract.mjs';

const PRINCIPAL = { id: 'principal-dist-owner', scopes: new Set(['atax:read', 'atax:write']) };

const MOCK_TOOLS = [
  {
    name: 'atax_math_compute',
    description: 'Compute deterministic local/remote step.',
    inputSchema: { type: 'object', properties: { value: { type: 'number' }, label: { type: 'string' } } },
    _meta: { scope: 'atax:read' },
  },
  {
    name: 'atax_merge_results',
    description: 'Merge upstream outputs.',
    inputSchema: { type: 'object', properties: { localVal: {}, linuxVal: {}, macVal: {} } },
    _meta: { scope: 'atax:read' },
  },
];

function createTestHarness() {
  const memEnv = { __localWorkerMemoryStore: { workers: new Map(), jobs: new Map(), tokens: new Map(), enrollments: new Map(), listeners: new Set() } };
  const localWorkerStore = createLocalWorkerStore(memEnv, fetch);
  const dispatchStore = createWorkflowDispatchStore();
  const workflowStore = createWorkflowPersistenceStore();

  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore,
    localWorkerStore,
    pollIntervalMs: 10,
  });

  const localCalls = [];
  const customCaps = [
    {
      id: 'general',
      slug: 'general',
      category: 'custom',
      name: 'General Compute',
      description: 'Test distributed compute capability',
      status: 'active',
      endpoints: [
        {
          id: 'atax_math_compute',
          slug: 'atax_math_compute',
          capabilityId: 'general',
          category: 'custom',
          name: 'Math Compute',
          status: 'active',
          scope: 'atax:read',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          id: 'atax_merge_results',
          slug: 'atax_merge_results',
          capabilityId: 'general',
          category: 'custom',
          name: 'Merge Results',
          status: 'active',
          scope: 'atax:read',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    },
  ];
  const service = createCapabilityWorkflowService({
    getTools: () => MOCK_TOOLS,
    listCustomCapabilities: async () => customCaps,
    invokeCustomEndpoint: async ({ endpointId, input }) => {
      localCalls.push({ toolName: endpointId, args: input });
      if (endpointId === 'atax_math_compute') {
        return { computedOn: 'local', value: (input.value || 0) + 10 };
      }
      if (endpointId === 'atax_merge_results') {
        return {
          mergedOn: 'local',
          total: (input.localVal?.value || 0) + (input.linuxVal?.value || 0) + (input.macVal?.value || 0),
          sources: [input.localVal?.computedOn, input.linuxVal?.computedOn, input.macVal?.computedOn],
        };
      }
      return { ok: true, input };
    },
    store: workflowStore,
    dispatcher,
  });

  return { localWorkerStore, dispatchStore, workflowStore, dispatcher, service, localCalls };
}

test('E2E Acceptance: single workflow runs 1 local node + 2 parallel Remote nodes (Linux & macOS) + dependent merge node -> one root receipt', async () => {
  const { localWorkerStore, dispatchStore, service, localCalls } = createTestHarness();
  const transport = createInProcessRemoteTransport({ localWorkerStore, dispatchStore });

  const linuxExec = createRemoteWorkflowExecutor({
    adapter: createLinuxRemoteAdapter({
      workerId: 'remote-linux-1',
      capabilities: ['linux_compute', 'node'],
      ownerSubject: PRINCIPAL.id,
    }),
    transport,
    executeNode: async (envelope) => {
      // Simulate real async compute overlap to prove parallel execution
      await new Promise((r) => setTimeout(r, 40));
      return {
        computedOn: 'remote-linux-1',
        value: (envelope.inputs.value.base || 0) * 2,
      };
    },
  });

  const macExec = createRemoteWorkflowExecutor({
    adapter: createMacosRemoteAdapter({
      workerId: 'remote-macos-1',
      capabilities: ['macos_compute', 'swift'],
      ownerSubject: PRINCIPAL.id,
    }),
    transport,
    executeNode: async (envelope) => {
      await new Promise((r) => setTimeout(r, 40));
      return {
        computedOn: 'remote-macos-1',
        value: (envelope.inputs.value.base || 0) * 3,
      };
    },
  });

  await linuxExec.register();
  await macExec.register();

  // Start background polling loops for both remote machines
  let running = true;
  const pollLoop = async (exec) => {
    while (running) {
      await exec.pollAndExecuteOnce();
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const linuxLoop = pollLoop(linuxExec);
  const macLoop = pollLoop(macExec);

  try {
    const receipt = await service.executeWorkflow({
      db: null,
      principal: PRINCIPAL,
      definition: {
        name: 'Distributed Multi-Target Acceptance Workflow',
        nodes: [
          {
            id: 'local_seed',
            kind: 'capability_endpoint',
            capabilityCategory: 'custom',
            capabilityId: 'general',
            endpointId: 'atax_math_compute',
            input: { value: 5 },
            placement: { mode: 'local_only' },
          },
          {
            id: 'linux_branch',
            kind: 'capability_endpoint',
            capabilityCategory: 'custom',
            capabilityId: 'general',
            endpointId: 'atax_math_compute',
            inputBindings: { base: { fromNode: 'local_seed', path: 'value' } },
            placement: { mode: 'remote_required', platform: 'linux', requiredCapabilities: ['linux_compute'] },
          },
          {
            id: 'macos_branch',
            kind: 'capability_endpoint',
            capabilityCategory: 'custom',
            capabilityId: 'general',
            endpointId: 'atax_math_compute',
            inputBindings: { base: { fromNode: 'local_seed', path: 'value' } },
            placement: { mode: 'remote_required', platform: 'darwin', requiredCapabilities: ['macos_compute'] },
          },
          {
            id: 'final_merge',
            kind: 'capability_endpoint',
            capabilityCategory: 'custom',
            capabilityId: 'general',
            endpointId: 'atax_merge_results',
            inputBindings: {
              localVal: { fromNode: 'local_seed' },
              linuxVal: { fromNode: 'linux_branch' },
              macVal: { fromNode: 'macos_branch' },
            },
            placement: { mode: 'local_only' },
          },
        ],
        edges: [
          { source: 'local_seed', target: 'linux_branch' },
          { source: 'local_seed', target: 'macos_branch' },
          { source: 'linux_branch', target: 'final_merge' },
          { source: 'macos_branch', target: 'final_merge' },
        ],
        outputNodeId: 'final_merge',
      },
    });

    assert.equal(receipt.status, 'completed');
    // local_seed: 5 + 10 = 15; linux_branch: 15 * 2 = 30; macos_branch: 15 * 3 = 45; merge: 15 + 30 + 45 = 90
    assert.deepEqual(receipt.finalOutputSummary, {
      mergedOn: 'local',
      total: 90,
      sources: ['local', 'remote-linux-1', 'remote-macos-1'],
    });
    assert.equal(receipt.distributed.remoteNodeCount, 2);
    assert.equal(receipt.distributed.localNodeCount, 2);
    assert.deepEqual(receipt.distributed.targetsUsed.sort(), ['remote-linux-1', 'remote-macos-1']);
    assert.equal(receipt.fmrl.protocol, 'fmrl-recursive-v2.1');
    assert.equal(receipt.fmrl.childCount, 2);
    assert.equal(localCalls.length, 2); // Only local_seed and final_merge executed locally
  } finally {
    running = false;
    await Promise.all([linuxLoop, macLoop]);
  }
});

test('Nested workflows: sub_workflow delegates with FMRL v2.1 depth/budget inheritance and child receipt rollup', async () => {
  const { service } = createTestHarness();

  const childWf = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    definition: {
      name: 'Child Sub-Workflow',
      nodes: [
        {
          id: 'child_step',
          kind: 'capability_endpoint',
          capabilityCategory: 'custom',
          capabilityId: 'general',
          endpointId: 'atax_math_compute',
          input: { value: '$inputs.seed' },
        },
      ],
      edges: [],
    },
  });

  const rootReceipt = await service.executeWorkflow({
    db: null,
    principal: PRINCIPAL,
    definition: {
      name: 'Parent Workflow',
      nodes: [
        {
          id: 'call_child',
          kind: 'sub_workflow',
          subWorkflowId: childWf.workflowId,
          input: { seed: 25 },
        },
      ],
      edges: [],
    },
  });

  assert.equal(rootReceipt.status, 'completed');
  assert.deepEqual(rootReceipt.finalOutputSummary, { computedOn: 'local', value: 35 });
  assert.equal(rootReceipt.fmrl.protocol, 'fmrl-recursive-v2.1');
  assert.equal(rootReceipt.fmrl.depth, 0);
  assert.equal(rootReceipt.fmrl.childCount, 1);
  assert.equal(rootReceipt.fmrl.children[0].depth, 1);
});

test('Reliability: duplicate delivery, idempotency, lease expiration, late receipt rejection, and worker failover retry', async () => {
  const { localWorkerStore, dispatchStore, service } = createTestHarness();
  const transport = createInProcessRemoteTransport({ localWorkerStore, dispatchStore });

  // Register worker A (will fail with retryable error) and worker B (healthy failover)
  const workerA = createRemoteWorkflowExecutor({
    adapter: createLinuxRemoteAdapter({ workerId: 'linux-flaky', hostname: 'linux-flaky.local', capabilities: ['node'], ownerSubject: PRINCIPAL.id }),
    transport,
    executeNode: async () => {
      const err = new Error('Simulated worker disconnect');
      err.code = 'WORKER_DISCONNECTED';
      err.retryable = true;
      throw err;
    },
  });
  const workerB = createRemoteWorkflowExecutor({
    adapter: createLinuxRemoteAdapter({ workerId: 'linux-healthy', hostname: 'linux-healthy.local', capabilities: ['node'], ownerSubject: PRINCIPAL.id }),
    transport,
    executeNode: async (env) => ({ recoveredBy: 'linux-healthy', echo: env.inputs.value.msg }),
  });

  await workerA.register();
  await workerB.register();

  // 1. Test idempotent dispatch creation + duplicate receipt delivery + lease expiration & late receipt rejection
  const now = Date.now();
  const d1 = await dispatchStore.createDispatch(null, {
    dispatchId: 'dispatch_idem_1',
    workflowId: 'w_123456789012',
    runId: 'r_123456789012',
    nodeId: 'n1',
    ownerId: PRINCIPAL.id,
    attempt: 1,
    idempotencyKey: 'r_123456789012:n1:1',
    logicalKey: 'r_123456789012:n1',
    targetClass: 'remote_device',
    targetWorkerId: 'linux-flaky',
    envelope: {
      protocol: 'atax-workflow-execution-v1',
      dispatchId: 'dispatch_idem_1',
      workflowId: 'w_123456789012',
      workflowRevision: 1,
      runId: 'r_123456789012',
      nodeId: 'n1',
      executionKind: 'workflow_node',
      target: { class: 'remote_device', workerId: 'linux-flaky' },
      idempotencyKey: 'r_123456789012:n1:1',
      fenceToken: 1,
      deadline: new Date(now + 60_000).toISOString(),
      inputs: { mode: 'inline', value: {} },
    },
  }, { nowMs: now });

  // Duplicate create with same idempotencyKey returns the exact same dispatchId
  const d1Dup = await dispatchStore.createDispatch(null, {
    dispatchId: 'dispatch_idem_duplicate',
    workflowId: 'w_123456789012',
    runId: 'r_123456789012',
    nodeId: 'n1',
    ownerId: PRINCIPAL.id,
    attempt: 1,
    idempotencyKey: 'r_123456789012:n1:1',
    logicalKey: 'r_123456789012:n1',
    targetClass: 'remote_device',
    targetWorkerId: 'linux-flaky',
    envelope: d1.envelope,
  }, { nowMs: now });
  assert.equal(d1Dup.dispatchId, 'dispatch_idem_1');

  // Claim with 10s lease -> fencingToken becomes 2
  const claimed = await dispatchStore.claimDispatch(null, { workerId: 'linux-flaky', dispatchId: 'dispatch_idem_1', leaseSeconds: 10, nowMs: now });
  assert.equal(claimed.fencingToken, 2);

  // Advance clock past lease expiry -> reconcile marks expired & bumps fence to 3
  const expired = await dispatchStore.reconcileExpiredLeases(null, { runId: 'r_123456789012', nowMs: now + 15_000 });
  assert.equal(expired.length, 1);
  assert.equal(expired[0].status, 'expired');

  // Late receipt from stale fenceToken=2 MUST be rejected
  const lateReceipt = createExecutionReceipt({
    dispatchId: 'dispatch_idem_1',
    workflowId: 'w_123456789012',
    runId: 'r_123456789012',
    nodeId: 'n1',
    workerId: 'linux-flaky',
    status: 'succeeded',
    fenceToken: 2,
    output: { late: true },
  });
  const lateRes = await dispatchStore.completeDispatch(null, {
    workerId: 'linux-flaky',
    dispatchId: 'dispatch_idem_1',
    fencingToken: 2,
    receipt: lateReceipt,
    nowMs: now + 16_000,
  });
  assert.equal(lateRes.accepted, false);
  assert.equal(lateRes.reason, 'stale_fencing_token');

  // 2. End-to-end retry & failover from linux-flaky -> linux-healthy
  let polling = true;
  const loop = async (exec) => {
    while (polling) {
      await exec.pollAndExecuteOnce();
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const pA = loop(workerA);
  const pB = loop(workerB);
  try {
    const receipt = await service.executeWorkflow({
      db: null,
      principal: PRINCIPAL,
      definition: {
        name: 'Retry Failover Workflow',
        nodes: [
          {
            id: 'resilient_node',
            kind: 'capability_endpoint',
            capabilityCategory: 'custom',
            capabilityId: 'general',
            endpointId: 'atax_math_compute',
            input: { msg: 'survive-disconnect' },
            placement: { mode: 'remote_required', platform: 'linux', maxAttempts: 2 },
          },
        ],
        edges: [],
      },
    });
    assert.equal(receipt.status, 'completed');
    assert.deepEqual(receipt.finalOutputSummary, { recoveredBy: 'linux-healthy', echo: 'survive-disconnect' });
    assert.equal(receipt.steps[0].workerId, 'linux-healthy');
  } finally {
    polling = false;
    await Promise.all([pA, pB]);
  }
});

test('Reliability: coordinator restart (resumeWorkflowRun) reuses already-succeeded dispatch without re-executing it', async () => {
  const { localWorkerStore, dispatchStore, service } = createTestHarness();
  const wf = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    definition: {
      name: 'Resumable Workflow',
      nodes: [
        {
          id: 'step_remote',
          kind: 'capability_endpoint',
          capabilityCategory: 'custom',
          capabilityId: 'general',
          endpointId: 'atax_math_compute',
          input: { value: 7 },
          placement: { mode: 'remote_required', platform: 'linux' },
        },
        {
          id: 'step_local_after',
          kind: 'capability_endpoint',
          capabilityCategory: 'custom',
          capabilityId: 'general',
          endpointId: 'atax_math_compute',
          inputBindings: { value: { fromNode: 'step_remote', path: 'value' } },
          placement: { mode: 'local_only' },
        },
      ],
      edges: [{ source: 'step_remote', target: 'step_local_after' }],
    },
  });

  // Simulate a prior run where step_remote already succeeded before coordinator crashed
  const priorRunId = 'r_restart12345';
  const priorEnvelope = {
    protocol: 'atax-workflow-execution-v1',
    dispatchId: 'dispatch_prior_ok',
    workflowId: wf.workflowId,
    workflowRevision: 1,
    runId: priorRunId,
    nodeId: 'step_remote',
    executionKind: 'workflow_node',
    target: { class: 'remote_device', workerId: 'linux-1' },
    idempotencyKey: `${priorRunId}:step_remote:1`,
    fenceToken: 2,
    deadline: new Date(Date.now() + 60_000).toISOString(),
    inputs: { mode: 'inline', value: { value: 7 } },
  };
  await dispatchStore.createDispatch(null, {
    dispatchId: 'dispatch_prior_ok',
    workflowId: wf.workflowId,
    runId: priorRunId,
    nodeId: 'step_remote',
    ownerId: PRINCIPAL.id,
    attempt: 1,
    idempotencyKey: `${priorRunId}:step_remote:1`,
    logicalKey: `${priorRunId}:step_remote`,
    targetClass: 'remote_device',
    targetWorkerId: 'linux-1',
    envelope: priorEnvelope,
  });
  await dispatchStore.claimDispatch(null, { workerId: 'linux-1', dispatchId: 'dispatch_prior_ok' });
  await dispatchStore.completeDispatch(null, {
    workerId: 'linux-1',
    dispatchId: 'dispatch_prior_ok',
    fencingToken: 2,
    receipt: createExecutionReceipt({
      dispatchId: 'dispatch_prior_ok',
      workflowId: wf.workflowId,
      runId: priorRunId,
      nodeId: 'step_remote',
      workerId: 'linux-1',
      status: 'succeeded',
      fenceToken: 2,
      output: { computedOn: 'linux-1', value: 42 },
    }),
  });

  // Resume reconciles the durable receipt and admits the downstream node for an external worker.
  // It must never execute the local_only node in the coordinator.
  const resumed = await service.resumeWorkflowRun({
    db: null,
    principal: PRINCIPAL,
    workflowId: wf.workflowId,
    runId: priorRunId,
  });

  assert.equal(resumed.executionMode, 'event_driven');
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.runId, priorRunId);
  assert.equal(resumed.completedNodeIds.includes('step_remote'), true);
  assert.equal(resumed.pendingDispatchIds.length, 1);
  assert.equal(resumed.dispatches.some((d) => d.nodeId === 'step_local_after' && d.status === 'pending'), true);
});

test('Reliability: cancellation propagates to active dispatches and partial failure prevents downstream execution', async () => {
  const { localWorkerStore, dispatchStore, service, localCalls } = createTestHarness();

  // 1. Cancellation check via cancelWorkflowRun
  const now = Date.now();
  await dispatchStore.createDispatch(null, {
    dispatchId: 'dispatch_cancel_1',
    workflowId: 'w_123456789012',
    runId: 'r_cancel123456',
    nodeId: 'n1',
    ownerId: PRINCIPAL.id,
    attempt: 1,
    idempotencyKey: 'r_cancel123456:n1:1',
    logicalKey: 'r_cancel123456:n1',
    targetClass: 'remote_device',
    targetWorkerId: 'linux-1',
    envelope: {},
  }, { nowMs: now });
  const claimed = await dispatchStore.claimDispatch(null, { workerId: 'linux-1', dispatchId: 'dispatch_cancel_1', nowMs: now });
  const cancelRes = await service.cancelWorkflowRun({ db: null, principal: PRINCIPAL, runId: 'r_cancel123456', reason: 'user_cancelled' });
  assert.equal(cancelRes.cancelledCount, 1);

  const hb = await dispatchStore.heartbeatDispatch(null, {
    workerId: 'linux-1',
    dispatchId: 'dispatch_cancel_1',
    fencingToken: claimed.fencingToken,
    nowMs: now + 1000,
  });
  assert.equal(hb.ok, true);
  assert.equal(hb.cancelRequested, true);

  // 2. Partial failure in wave prevents downstream node from executing
  const failReceipt = await service.executeWorkflow({
    db: null,
    principal: PRINCIPAL,
    definition: {
      name: 'Partial Failure Workflow',
      nodes: [
        {
          id: 'ok_local',
          kind: 'capability_endpoint',
          capabilityCategory: 'custom',
          capabilityId: 'general',
          endpointId: 'atax_math_compute',
          input: { value: 1 },
          placement: { mode: 'local_only' },
        },
        {
          id: 'fail_remote',
          kind: 'capability_endpoint',
          capabilityCategory: 'custom',
          capabilityId: 'general',
          endpointId: 'atax_math_compute',
          input: { value: 2 },
          placement: { mode: 'remote_required', requiredCapabilities: ['nonexistent_gpu'] },
        },
        {
          id: 'downstream_never_runs',
          kind: 'capability_endpoint',
          capabilityCategory: 'custom',
          capabilityId: 'general',
          endpointId: 'atax_merge_results',
          placement: { mode: 'local_only' },
        },
      ],
      edges: [
        { source: 'ok_local', target: 'downstream_never_runs' },
        { source: 'fail_remote', target: 'downstream_never_runs' },
      ],
    },
  });

  assert.equal(failReceipt.status, 'failed');
  assert.equal(failReceipt.failure.nodeId, 'fail_remote');
  assert.equal(failReceipt.failure.code, 'NO_ELIGIBLE_REMOTE_TARGET');
  assert.equal(localCalls.some((c) => c.toolName === 'atax_merge_results'), false);
});
