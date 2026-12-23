import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLocalWorkerRequest } from './local-worker-routes.mjs';

test('POST /api/local-workers/dispatches/:id/receipt falls back to completeDispatch on NOT_FOUND for synthetic local-MCP workflows', async () => {
  const completedCalls = [];
  const reconcileCalls = [];

  const mockDispatchStore = {
    async getDispatch(_db, { dispatchId }) {
      return {
        dispatchId,
        workflowId: 'atax_remote_local_mcp',
        runId: 'localmcp_test_run_1',
        ownerId: 'owner-1',
        status: 'accepted',
      };
    },
    async completeDispatch(_db, args) {
      completedCalls.push(args);
      return { accepted: true, status: 'succeeded', dispatchId: args.dispatchId };
    },
  };

  const mockWorkflowService = {
    async reconcileWorkflowDispatchReceipt(args) {
      reconcileCalls.push(args);
      const err = new Error(`Workflow "${args.workflowId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    },
  };

  const env = {
    ATAX_LOCAL_WORKER_TOKEN: 'test-worker-token',
    __workflowDispatchStore: mockDispatchStore,
    __workflowService: mockWorkflowService,
    __ledgerDb: {},
  };

  const req = new Request('https://atax.local/api/local-workers/dispatches/disp_localmcp_test1/receipt', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer test-worker-token',
    },
    body: JSON.stringify({
      workerId: 'linux-todadjp-hunter',
      fencingToken: 2,
      receipt: {
        status: 'succeeded',
        output: { ok: true, tools: ['read_file'] },
      },
    }),
  });

  const res = await handleLocalWorkerRequest(req, env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.accepted, true);
  assert.equal(reconcileCalls.length, 1);
  assert.equal(completedCalls.length, 1);
  assert.equal(completedCalls[0].dispatchId, 'disp_localmcp_test1');
  assert.equal(completedCalls[0].workerId, 'linux-todadjp-hunter');
  assert.equal(completedCalls[0].fencingToken, 2);
});

test('POST /api/local-workers/dispatches/:id/receipt keeps persisted workflow reconciliation path when workflow exists', async () => {
  const completedCalls = [];
  const reconcileCalls = [];

  const mockDispatchStore = {
    async getDispatch(_db, { dispatchId }) {
      return {
        dispatchId,
        workflowId: 'wf_persisted_123',
        runId: 'run_persisted_123',
        ownerId: 'owner-1',
        status: 'accepted',
      };
    },
    async completeDispatch(_db, args) {
      completedCalls.push(args);
      return { accepted: true };
    },
  };

  const mockWorkflowService = {
    async reconcileWorkflowDispatchReceipt(args) {
      reconcileCalls.push(args);
      return { accepted: true, reconciled: true, dispatchId: args.dispatchId };
    },
  };

  const env = {
    ATAX_LOCAL_WORKER_TOKEN: 'test-worker-token',
    __workflowDispatchStore: mockDispatchStore,
    __workflowService: mockWorkflowService,
    __ledgerDb: {},
  };

  const req = new Request('https://atax.local/api/local-workers/dispatches/disp_wf_test1/receipt', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer test-worker-token',
    },
    body: JSON.stringify({
      workerId: 'linux-todadjp-hunter',
      fencingToken: 1,
      receipt: { status: 'succeeded', output: { ok: true } },
    }),
  });

  const res = await handleLocalWorkerRequest(req, env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.accepted, true);
  assert.equal(body.reconciled, true);
  assert.equal(reconcileCalls.length, 1);
  assert.equal(completedCalls.length, 0);
});
