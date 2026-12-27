import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDistributedWorkflowDispatcher,
  createWorkflowDispatchStore,
  decomposeWorkflowGraph,
  coalesceWorkflowChunks,
  coalesceRemoteWorkflowChunks,
  classifyNodeComputeDestination,
} from './distributed-workflow-dispatcher.mjs';
import { tryExecuteFullRemoteChunk, mapEndpointToRemoteOp, normalizeRemoteDispatchInputs } from './remote-workflow-chunks.mjs';
import { createExecutionReceipt } from '../../shared/distributed-workflow-contract.mjs';

const WORKER = 'Monking-MacMini-1-darwin-x64';
const PRINCIPAL = { id: 'user_test_1', scope: 'atax:write' };

function makeLocalMcpWorkflow(extraCloudNode = false) {
  const nodes = [
    { id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_remote_apps_list', input: { workerId: WORKER } },
    { id: 'n2', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_remote_mcp_discover', input: { workerId: WORKER, url: 'http://127.0.0.1:3000/mcp' } },
    { id: 'n3', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_remote_mcp_call', input: { workerId: WORKER, url: 'http://127.0.0.1:3000/mcp', toolName: 'get_diagnostics_code', arguments: {} } },
  ];
  const edges = [{ source: 'n1', target: 'n2' }, { source: 'n2', target: 'n3' }];
  if (extraCloudNode) {
    nodes.push({ id: 'n4_cloud', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_github_repo_info', placement: { targetClass: 'cloud_compute' }, input: { repo: 'dinilmusick/ATAX' } });
    edges.push({ source: 'n3', target: 'n4_cloud' });
  }
  return { id: 'wf_chunk_test', ownerId: PRINCIPAL.id, kind: 'temporary', revision: 1, definition: { nodes, edges } };
}

test('coalesces contiguous local-MCP nodes into 1 workflow_chunk dispatch via Gravity', async () => {
  const store = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore: store,
    gravityRouter: async () => ({ ok: true, profileId: 'local_first_low_cost', decisionId: 'grav_1', selected: { provider: 'atax_remote', resourceId: WORKER, workerId: WORKER } }),
  });
  const wf = makeLocalMcpWorkflow(false);
  const res = await dispatcher.admitAndDecomposeRun({
    db: null, principal: PRINCIPAL, workflow: wf, run: { id: 'run_1', workflowRevision: 1, correlationId: 'corr_1' },
    definitionSnapshot: wf.definition, inputs: { project: 'ATAX' },
  });
  assert.equal(res.chunks.length, 1);
  assert.deepEqual(res.chunks[0].nodeOrder, ['n1', 'n2', 'n3']);
  assert.equal(res.dispatches.length, 1);
  assert.equal(res.dispatches[0].targetClass, 'remote_device');
  assert.equal(res.dispatches[0].targetWorkerId, WORKER);
  assert.equal(res.dispatches[0].envelope.executionKind, 'workflow_chunk');
  assert.equal(res.dispatches[0].envelope.inputs.value.operation, 'workflow.chunk');
  assert.equal(res.dispatches[0].envelope.inputs.value.nodes.length, 3);
  assert.ok(res.outboxEvents.some((e) => e.eventType === 'dispatch.ready'));
});

test('heterogeneous workflow unlocks downstream cloud node when remote workflow_chunk succeeds', async () => {
  const store = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore: store,
    gravityRouter: async ({ node }) => ({
      ok: true, profileId: 'balanced', decisionId: 'grav_2',
      selected: node.placement?.targetClass === 'cloud_compute'
        ? { provider: 'cloudflare', resourceId: 'cf_worker_1', targetClass: 'cloud_compute' }
        : { provider: 'atax_remote', resourceId: WORKER, workerId: WORKER },
    }),
  });
  const wf = makeLocalMcpWorkflow(true);
  const run = { id: 'run_2', workflowRevision: 1, correlationId: 'corr_2' };
  const admitted = await dispatcher.admitAndDecomposeRun({ db: null, principal: PRINCIPAL, workflow: wf, run, definitionSnapshot: wf.definition });
  assert.equal(admitted.dispatches.length, 1);
  const chunkDisp = admitted.dispatches[0];
  const claimed = await store.claimDispatch(null, { ownerId: PRINCIPAL.id, dispatchId: chunkDisp.dispatchId, workerId: WORKER });
  const ft = claimed?.fencingToken || claimed?.dispatch?.fencingToken || 1;
  const rec = await dispatcher.reconcileDispatchReceipt({
    db: null, principal: PRINCIPAL, workflow: wf, run, workerId: WORKER, dispatchId: chunkDisp.dispatchId, fencingToken: ft,
    receipt: createExecutionReceipt({
      dispatchId: chunkDisp.dispatchId, workflowId: wf.id, runId: run.id, nodeId: chunkDisp.nodeId,
      ownerSubject: PRINCIPAL.id, workerId: WORKER, attempt: 1, fenceToken: ft, status: 'succeeded',
      output: { ok: true, executedNodes: ['n1', 'n2', 'n3'], finalOutput: { ok: true } },
    }),
  });
  assert.equal(rec.unlockedDispatches.length, 1);
  assert.equal(rec.unlockedDispatches[0].nodeId, 'n4_cloud');
});

test('tryExecuteFullRemoteChunk awaits single remote chunk dispatch and returns steps + distributed meta', async () => {
  const store = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({ dispatchStore: store });
  const wf = makeLocalMcpWorkflow(false);
  const admitWorkflowRun = async () => {
    const res = await dispatcher.admitAndDecomposeRun({ db: null, principal: PRINCIPAL, workflow: wf, run: { id: 'run_3', workflowRevision: 1 }, definitionSnapshot: wf.definition });
    const d = res.dispatches[0];
    setTimeout(async () => {
      const cl = await store.claimDispatch(null, { ownerId: PRINCIPAL.id, dispatchId: d.dispatchId, workerId: WORKER });
      const ft = cl?.fencingToken || cl?.dispatch?.fencingToken || 1;
      await dispatcher.reconcileDispatchReceipt({
        db: null, principal: PRINCIPAL, workflow: wf, run: { id: 'run_3', workflowRevision: 1 }, workerId: WORKER, dispatchId: d.dispatchId, fencingToken: ft,
        receipt: createExecutionReceipt({
          dispatchId: d.dispatchId, workflowId: wf.id, runId: 'run_3', nodeId: d.nodeId,
          ownerSubject: PRINCIPAL.id, workerId: WORKER, attempt: 1, fenceToken: ft, status: 'succeeded',
          output: { ok: true, steps: [{ nodeId: 'n1', status: 'completed' }, { nodeId: 'n2', status: 'completed' }, { nodeId: 'n3', status: 'completed' }], finalOutput: { diagnostics: 0 } },
        }),
      });
    }, 80);
    return { admitted: true, runId: 'run_3', dispatches: res.dispatches };
  };
  const out = await tryExecuteFullRemoteChunk({
    workflow: wf, inputs: {}, confirmed: false, timeoutMs: 5000, nowMs: Date.now(),
    awaitCompletion: true, db: null, principal: PRINCIPAL, entityKind: 'workflow',
    decomposeWorkflowGraph, admitWorkflowRun, dispatchStore: store,
  });
  assert.equal(out.status, 'completed');
  assert.equal(out.distributed.executionMode, 'workflow_chunk');
  assert.equal(out.distributed.workerId, WORKER);
  assert.deepEqual(out.distributed.coalescedNodes, ['n1', 'n2', 'n3']);
  assert.deepEqual(out.finalOutputSummary, { diagnostics: 0 });
  assert.equal(out.steps.length, 3);
});

test('generic workflow nodes never default to Cloudflare Worker execution', () => {
  const generic = { id: 'generic', kind: 'capability_endpoint', capabilityId: 'custom', endpointId: 'custom_execute' };
  assert.equal(classifyNodeComputeDestination(generic).targetClass, 'remote_device');
  assert.throws(
    () => classifyNodeComputeDestination({ ...generic, placement: { targetClass: 'cloudflare_worker' } }),
    (err) => err?.code === 'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN'
  );
  assert.throws(
    () => classifyNodeComputeDestination({ ...generic, placement: { targetClass: 'atax_deployment' } }),
    (err) => err?.code === 'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN'
  );
  assert.equal(
    classifyNodeComputeDestination({ ...generic, placement: { provider: 'cloudflare', targetClass: 'cloud_remote' } }).targetClass,
    'cloud_remote',
    'A separately registered external Cloud Remote worker is distinct from the ATAX control-plane Worker'
  );
  const localOnly = { ...generic, id: 'local_only', placement: { mode: 'local_only' } };
  assert.equal(classifyNodeComputeDestination(localOnly).localOnly, true);
  assert.equal(classifyNodeComputeDestination(localOnly, null, { externalOnly: true }).targetClass, 'remote_device');
});

test('generalized multi-destination chunking dispatches parallel remote + sandbox chunks and unlocks downstream CI chunk on receipt stitch', async () => {
  const store = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore: store,
    gravityRouter: async ({ node }) => {
      const tc = node.placement?.targetClass || node.targetClass || 'cloudflare_worker';
      if (tc === 'remote_device') {
        return { ok: true, profileId: 'balanced', decisionId: 'grav_remote', selected: { provider: 'atax_remote', resourceId: WORKER, workerId: WORKER, targetClass: 'remote_device' } };
      }
      if (tc === 'cloud_sandbox') {
        return { ok: true, profileId: 'balanced', decisionId: 'grav_sandbox', selected: { provider: 'e2b', resourceId: 'sandbox_pool_1', targetClass: 'cloud_sandbox' } };
      }
      return { ok: true, profileId: 'balanced', decisionId: 'grav_ci', selected: { provider: 'circleci', resourceId: 'ci_runner_1', targetClass: 'non_repo_ci' } };
    },
  });

  const wf = {
    id: 'wf_multi_dest_chunk',
    ownerId: PRINCIPAL.id,
    kind: 'temporary',
    revision: 1,
    definition: {
      nodes: [
        { id: 'r1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_compute_remote_native_apps_list', input: { workerId: WORKER } },
        { id: 'r2', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_compute_remote_local_mcp_call', input: { workerId: WORKER, url: 'http://127.0.0.1:3000/mcp', toolName: 'get_diagnostics_code', arguments: {} } },
        { id: 's1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_sandbox_exec', placement: { targetClass: 'cloud_sandbox' }, input: { cmd: 'npm test' } },
        { id: 's2', kind: 'transform', input: { map: 'summary' } },
        { id: 'm1', kind: 'merge' },
        { id: 'ci1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_ci_run', placement: { targetClass: 'non_repo_ci' }, input: { pipeline: 'deploy' } },
        { id: 'ci2', kind: 'output' },
      ],
      edges: [
        { source: 'r1', target: 'r2' },
        { source: 's1', target: 's2' },
        { source: 'r2', target: 'm1' },
        { source: 's2', target: 'm1' },
        { source: 'm1', target: 'ci1' },
        { source: 'ci1', target: 'ci2' },
      ],
    },
  };

  assert.equal(coalesceWorkflowChunks, coalesceRemoteWorkflowChunks);
  assert.equal(classifyNodeComputeDestination(wf.definition.nodes[0]).targetClass, 'remote_device');
  assert.equal(classifyNodeComputeDestination(wf.definition.nodes[2]).targetClass, 'cloud_sandbox');
  assert.equal(classifyNodeComputeDestination(wf.definition.nodes[5]).targetClass, 'non_repo_ci');

  const run = { id: 'run_multi_1', workflowRevision: 1, correlationId: 'corr_multi_1' };
  const admitted = await dispatcher.admitAndDecomposeRun({
    db: null, principal: PRINCIPAL, workflow: wf, run, definitionSnapshot: wf.definition,
  });

  // Wave 1 should dispatch 2 parallel chunks: remote_device [r1, r2] and cloud_sandbox [s1, s2]
  assert.equal(admitted.dispatches.length, 2);
  const remoteDisp = admitted.dispatches.find((d) => d.targetClass === 'remote_device');
  const sandboxDisp = admitted.dispatches.find((d) => d.targetClass === 'cloud_sandbox');
  assert.ok(remoteDisp, 'expected remote_device chunk dispatch in wave 1');
  assert.ok(sandboxDisp, 'expected cloud_sandbox chunk dispatch in wave 1');
  assert.equal(remoteDisp.envelope.executionKind, 'workflow_chunk');
  assert.equal(sandboxDisp.envelope.executionKind, 'workflow_chunk');
  assert.deepEqual(remoteDisp.envelope.inputs.value.nodes.map((n) => n.id), ['r1', 'r2']);
  assert.deepEqual(sandboxDisp.envelope.inputs.value.nodes.map((n) => n.id), ['s1', 's2']);

  // Reconcile remote chunk first — downstream merge/CI chunk must still wait for sandbox chunk
  const rClaim = await store.claimDispatch(null, { ownerId: PRINCIPAL.id, dispatchId: remoteDisp.dispatchId, workerId: WORKER });
  const rFt = rClaim?.fencingToken || rClaim?.dispatch?.fencingToken || 1;
  const rRec = await dispatcher.reconcileDispatchReceipt({
    db: null, principal: PRINCIPAL, workflow: wf, run, workerId: WORKER, dispatchId: remoteDisp.dispatchId, fencingToken: rFt,
    receipt: createExecutionReceipt({
      dispatchId: remoteDisp.dispatchId, workflowId: wf.id, runId: run.id, nodeId: remoteDisp.nodeId,
      ownerSubject: PRINCIPAL.id, workerId: WORKER, attempt: 1, fenceToken: rFt, status: 'succeeded',
      output: { ok: true, executedNodes: ['r1', 'r2'], finalOutput: { localOk: true } },
    }),
  });
  assert.equal(rRec.unlockedDispatches.length, 0);

  // Reconcile sandbox chunk — downstream merge + CI wave unlocks
  const sandboxWorkerId = sandboxDisp.targetWorkerId || 'sandbox_pool_1';
  const sClaim = await store.claimDispatch(null, { ownerId: PRINCIPAL.id, dispatchId: sandboxDisp.dispatchId, workerId: sandboxWorkerId });
  const sFt = sClaim?.fencingToken || sClaim?.dispatch?.fencingToken || 1;
  const sRec = await dispatcher.reconcileDispatchReceipt({
    db: null, principal: PRINCIPAL, workflow: wf, run, workerId: sandboxWorkerId, dispatchId: sandboxDisp.dispatchId, fencingToken: sFt,
    receipt: createExecutionReceipt({
      dispatchId: sandboxDisp.dispatchId, workflowId: wf.id, runId: run.id, nodeId: sandboxDisp.nodeId,
      ownerSubject: PRINCIPAL.id, workerId: sandboxWorkerId, attempt: 1, fenceToken: sFt, status: 'succeeded',
      output: { ok: true, executedNodes: ['s1', 's2'], finalOutput: { testsPassed: true } },
    }),
  });
  assert.equal(sRec.unlockedDispatches.length, 1);
  assert.equal(sRec.unlockedDispatches[0].nodeId, 'm1');
});

test('coalesces Android and iOS remote worker workflows into typed workflow_chunk dispatches', async () => {
  const store = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore: store,
    gravityRouter: async ({ node }) => {
      const wid = node?.input?.workerId || 'pool';
      return {
        ok: true,
        profileId: 'local_first_low_cost',
        decisionId: `grav_${wid}`,
        selected: { provider: 'atax_remote', resourceId: wid, workerId: wid, targetClass: 'remote_device' },
      };
    },
  });

  const wf = {
    id: 'wf_mobile_chunks',
    ownerId: PRINCIPAL.id,
    kind: 'temporary',
    revision: 1,
    definition: {
      nodes: [
        { id: 'a1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_compute_remote_android_apps_list', input: { workerId: 'pixel-android-1', query: 'chrome' } },
        { id: 'a2', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_compute_remote_android_open_url', input: { workerId: 'pixel-android-1', url: 'https://example.com' } },
        { id: 'i1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_compute_remote_ios_run_shortcut', input: { workerId: 'iphone-ios-1', shortcutName: 'Morning Brief' } },
        { id: 'i2', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_compute_remote_ios_notify', input: { workerId: 'iphone-ios-1', title: 'Done', message: 'Chunk finished' } },
      ],
      edges: [
        { source: 'a1', target: 'a2' },
        { source: 'i1', target: 'i2' },
      ],
    },
  };

  const admitted = await dispatcher.admitAndDecomposeRun({
    db: null,
    principal: PRINCIPAL,
    workflow: wf,
    run: { id: 'run_mobile_1', workflowRevision: 1, correlationId: 'corr_mobile_1' },
    definitionSnapshot: wf.definition,
  });

  assert.equal(admitted.dispatches.length, 2);
  const androidDisp = admitted.dispatches.find((d) => d.targetWorkerId === 'pixel-android-1');
  const iosDisp = admitted.dispatches.find((d) => d.targetWorkerId === 'iphone-ios-1');
  assert.ok(androidDisp, 'expected Android workflow_chunk dispatch');
  assert.ok(iosDisp, 'expected iOS workflow_chunk dispatch');
  assert.deepEqual(
    androidDisp.envelope.inputs.value.nodes.map((n) => n.operation),
    ['android.list_apps', 'android.open_url'],
  );
  assert.deepEqual(
    iosDisp.envelope.inputs.value.nodes.map((n) => n.operation),
    ['ios.run_shortcut', 'ios.notify'],
  );
});


test('native desktop app launch endpoint is translated into a remote native_app.launch operation', () => {
  const node = {
    id: 'launch_firefox',
    kind: 'capability_endpoint',
    capabilityId: 'atax-platform',
    endpointId: 'atax_compute_remote_native_app_launch',
    input: {
      workerId: 'linux-debianhunter',
      appId: 'firefox-esr',
      args: ['--kiosk', 'https://www.youtube.com/watch?v=tF1XM_RmHCI'],
    },
  };
  assert.equal(mapEndpointToRemoteOp(node), 'native_app.launch');
  assert.deepEqual(normalizeRemoteDispatchInputs(node, node.input), {
    ...node.input,
    operation: 'native_app.launch',
  });
});
