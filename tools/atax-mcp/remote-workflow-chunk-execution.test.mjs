import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDistributedWorkflowDispatcher,
  createWorkflowDispatchStore,
  decomposeWorkflowGraph,
  coalesceRemoteWorkflowChunks,
} from './distributed-workflow-dispatcher.mjs';
import { tryExecuteFullRemoteChunk } from './remote-workflow-chunks.mjs';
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
