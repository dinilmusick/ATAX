import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createCapabilityWorkflowService,
  createWorkflowPersistenceStore,
} from './capability-workflow-service.mjs';
import { createWorkflowDispatchStore } from './distributed-workflow-dispatcher.mjs';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import { createRemoteWorkflowAdapter } from './remote-workflow-adapter.mjs';
import {
  REMOTE_DISPATCH_OPS,
  REMOTE_WORKFLOW_NODE_KIND,
  validateRemoteWorkflowNode,
  redactRemoteSecrets,
} from '../../shared/remote-workflow-protocol.mjs';
import {
  extractWorkflowDependencies,
  extractSubworkflowIds,
  computeWorkflowGraphSignature,
} from '../../shared/capability-workflow-contract.mjs';

function makeLocalWorkerStore(workers = []) {
  return {
    async listWorkers() {
      return workers;
    },
  };
}

function startFakeWorkerPoller(dispatchStore, workerId, handler) {
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      const dispatch = await dispatchStore.claimDispatchForConsumer(null, {
        consumerId: workerId,
        targetClasses: ['remote_device'],
        leaseSeconds: 30,
      });
      if (dispatch) {
        try {
          const out = redactRemoteSecrets(await handler(dispatch));
          await dispatchStore.completeDispatch(null, {
            workerId,
            dispatchId: dispatch.dispatchId,
            fencingToken: dispatch.fencingToken,
            receipt: {
              protocol: 'atax-workflow-execution-v1',
              dispatchId: dispatch.dispatchId,
              workflowId: dispatch.workflowId,
              runId: dispatch.runId,
              nodeId: dispatch.nodeId,
              workerId,
              status: out?.ok === false ? 'failed' : 'succeeded',
              attempt: 1,
              fenceToken: dispatch.fencingToken,
              startedAt: new Date().toISOString(),
              completedAt: new Date().toISOString(),
              output: { mode: 'inline', value: out },
              error: out?.ok === false ? { code: out.code || 'REMOTE_EXECUTION_FAILED', message: out.error || 'failed', retryable: false } : null,
              evidence: [],
              children: [],
            },
          });
        } catch (err) {
          await dispatchStore.completeDispatch(null, {
            workerId,
            dispatchId: dispatch.dispatchId,
            fencingToken: dispatch.fencingToken,
            receipt: {
              protocol: 'atax-workflow-execution-v1',
              dispatchId: dispatch.dispatchId,
              workflowId: dispatch.workflowId,
              runId: dispatch.runId,
              nodeId: dispatch.nodeId,
              workerId,
              status: 'failed',
              attempt: 1,
              fenceToken: dispatch.fencingToken,
              startedAt: new Date().toISOString(),
              completedAt: new Date().toISOString(),
              output: null,
              error: { code: err?.code || 'REMOTE_EXECUTION_FAILED', message: err.message, retryable: false },
              evidence: [],
              children: [],
            },
          });
        }
      }
      await new Promise((r) => setTimeout(r, 15));
    }
  })();
  return () => {
    stopped = true;
    return loop;
  };
}

const PRINCIPAL = { id: 'owner-1', scopes: ['atax:read', 'atax:write'] };

test('Test A/B: remote discovery exposes identity, OS, availability, Appium driver, capabilities, and workflow schemas without secrets', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const localWorkerStore = makeLocalWorkerStore([
    {
      workerId: 'mac-mini-01',
      hostname: 'Mac-Mini-01.local',
      platform: 'darwin',
      arch: 'x64',
      status: 'idle',
      metadata: {
        secretToken: 'ghp_SUPERSECRET12345678901234567890',
        localRuntime: {
          active: true,
          protocolVersion: 'atax-remote-workflow-v1',
          automationDriver: {
            driver: 'mac2',
            maturity: 'ga_official',
            installed: true,
            ready: true,
            appiumVersion: '3.9.1',
            driverVersion: '4.0.0',
          },
          capabilities: [
            { id: 'local.device.info', name: 'Local Device Info', version: '1.0.0', enabled: true, health: { status: 'healthy' } },
            { id: 'local.automation.inspect_ui', name: 'Inspect UI', version: '1.0.0', enabled: true, health: { status: 'healthy' } },
          ],
          workflows: [
            {
              id: 'lwf_note1',
              name: 'create_note',
              description: 'Create and verify a note via generic automation',
              sourceType: 'local',
              revision: 2,
              inputSchema: { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string' } } },
              outputSchema: { type: 'object', required: ['verified', 'title'] },
            },
          ],
        },
      },
    },
    {
      workerId: 'linux-box-02',
      platform: 'linux',
      arch: 'x64',
      status: 'offline',
      metadata: {},
    },
  ]);

  const service = createCapabilityWorkflowService({
    store: createWorkflowPersistenceStore(),
    localWorkerStore,
    dispatchStore,
    canUseScope: () => true,
  });

  const disc = await service.discoverCapabilities({ db: null, principal: PRINCIPAL });
  assert.equal(disc.remoteWorkers.length, 2);
  const mac = disc.remoteWorkers.find((w) => w.workerId === 'mac-mini-01');
  assert.equal(mac.os, 'macos');
  assert.equal(mac.online, true);
  assert.equal(mac.availability, 'available');
  assert.equal(mac.automationDriver.driver, 'mac2');
  assert.equal(mac.automationDriver.ready, true);
  assert.equal(mac.capabilities.length, 2);
  assert.equal(mac.localWorkflows[0].name, 'create_note');
  assert.equal(mac.localWorkflows[0].revision, 2);
  assert.deepEqual(mac.localWorkflows[0].inputSchema.required, ['title', 'body']);
  assert.ok(!JSON.stringify(disc.remoteWorkers).includes('ghp_SUPERSECRET'));

  const linux = disc.remoteWorkers.find((w) => w.workerId === 'linux-box-02');
  assert.equal(linux.os, 'linux');
  assert.equal(linux.online, false);
  assert.equal(linux.availability, 'offline');
});

test('Test E/F: 3-level nested Techne workflow invokes remote-local workflows with un-truncated output and full provenance', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const localWorkerStore = makeLocalWorkerStore([
    {
      workerId: 'mac-mini-01',
      platform: 'darwin',
      arch: 'x64',
      status: 'idle',
      metadata: {
        localRuntime: {
          active: true,
          capabilities: [{ id: 'local.app.launch', name: 'Launch App', enabled: true }],
          workflows: [
            { id: 'lwf_prep', name: 'prepare_app', sourceType: 'local', revision: 1, inputSchema: { type: 'object', required: ['appName'] } },
            { id: 'lwf_doc', name: 'create_doc', sourceType: 'local', revision: 1, inputSchema: { type: 'object', required: ['title', 'body'] } },
          ],
        },
      },
    },
  ]);

  const executedOps = [];
  const stopWorker = startFakeWorkerPoller(dispatchStore, 'mac-mini-01', async (dispatch) => {
    const val = dispatch.envelope.inputs.value;
    executedOps.push({ op: val.operation, wf: val.workflowName, inputs: val.inputs });
    if (val.operation === REMOTE_DISPATCH_OPS.WORKFLOWS_EXECUTE && val.workflowName === 'prepare_app') {
      return { ok: true, runId: 'lrun_prep_1', workflowName: 'prepare_app', revision: 1, output: { launched: true, appName: val.inputs.appName, detail: 'x'.repeat(700) }, provenance: { callChain: ['lwf_prep'] } };
    }
    if (val.operation === REMOTE_DISPATCH_OPS.WORKFLOWS_EXECUTE && val.workflowName === 'create_doc') {
      return { ok: true, runId: 'lrun_doc_2', workflowName: 'create_doc', revision: 1, output: { created: true, docId: 'doc_42', title: val.inputs.title, verified: true }, provenance: { callChain: ['lwf_doc'] } };
    }
    return { ok: false, code: 'WORKFLOW_NOT_FOUND', error: `Unknown op ${val.operation}` };
  });

  try {
    const store = createWorkflowPersistenceStore();
    const service = createCapabilityWorkflowService({
      store,
      localWorkerStore,
      dispatchStore,
      canUseScope: () => true,
    });

    const wfA = await service.composeWorkflow({
      db: null,
      principal: PRINCIPAL,
      kind: 'saved',
      definition: {
        name: 'Workflow A: Prepare Application',
        nodes: [
          {
            id: 'prep',
            kind: REMOTE_WORKFLOW_NODE_KIND,
            operation: 'execute_workflow',
            workerId: 'mac-mini-01',
            workflowName: 'prepare_app',
            input: { inputs: { appName: 'Notes' } },
          },
        ],
        edges: [],
        outputNodeId: 'prep',
      },
    });

    const wfB = await service.composeWorkflow({
      db: null,
      principal: PRINCIPAL,
      kind: 'saved',
      definition: {
        name: 'Workflow B: Create Document',
        nodes: [
          {
            id: 'doc',
            kind: REMOTE_WORKFLOW_NODE_KIND,
            operation: 'execute_workflow',
            workerId: 'mac-mini-01',
            workflowName: 'create_doc',
            input: { inputs: { title: 'Integration Spec', body: 'Hello from Techne' } },
          },
        ],
        edges: [],
        outputNodeId: 'doc',
      },
    });

    const wfC = await service.composeWorkflow({
      db: null,
      principal: PRINCIPAL,
      kind: 'saved',
      definition: {
        name: 'Workflow C: Complete Document Operation',
        nodes: [
          { id: 'call_a', kind: 'workflow_invoke', targetWorkflowId: wfA.workflowId },
          { id: 'call_b', kind: 'workflow_invoke', targetWorkflowId: wfB.workflowId },
          { id: 'verify', kind: 'eval', field: 'output.verified', expectedValue: 'true' },
        ],
        edges: [
          { source: 'call_a', target: 'call_b' },
          { source: 'call_b', target: 'verify' },
        ],
        outputNodeId: 'verify',
      },
    });

    // Verify PR #2068 dependency extraction handles canonical workflow_invoke + remote_workflow
    assert.ok(wfC.dependencies.includes(`workflow:${wfA.workflowId}`));
    assert.ok(wfC.dependencies.includes(`workflow:${wfB.workflowId}`));
    assert.ok(wfA.dependencies.includes('remote_workflow:mac-mini-01:prepare_app'));
    assert.deepEqual(
      extractSubworkflowIds({
        nodes: [
          { id: 'call_a', kind: 'workflow_invoke', targetWorkflowId: wfA.workflowId },
          { id: 'call_b', kind: 'sub_workflow', subWorkflowId: wfB.workflowId },
        ],
      }),
      [wfA.workflowId, wfB.workflowId].sort()
    );

    // Distinct remote workflows must have distinct graph signatures
    assert.notEqual(wfA.graphSignature, wfB.graphSignature);

    const receipt = await service.executeWorkflow({
      db: null,
      principal: PRINCIPAL,
      workflowId: wfC.workflowId,
    });
    assert.equal(receipt.status, 'completed');
    assert.equal(receipt.nestedRuns.length, 2);
    assert.equal(receipt.nestedRuns[0].calleeWorkflowId, wfA.workflowId);
    assert.equal(receipt.nestedRuns[1].calleeWorkflowId, wfB.workflowId);
    assert.equal(executedOps.length, 2);
    assert.equal(executedOps[0].wf, 'prepare_app');
    assert.equal(executedOps[1].wf, 'create_doc');
    // Un-truncated nested output allowed eval to verify output.verified === true!
    assert.equal(receipt.finalOutputSummary.passed, true);
  } finally {
    await stopWorker();
  }
});

test('Test G/H/I: global workflow sync with stale-revision rejection, offline remote fails closed without fallback, and secret redaction', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const localWorkerStore = makeLocalWorkerStore([
    { workerId: 'mac-online', platform: 'darwin', status: 'idle', metadata: { localRuntime: { active: true, workflows: [] } } },
    { workerId: 'mac-offline', platform: 'darwin', status: 'offline', metadata: { localRuntime: { active: true, workflows: [] } } },
  ]);

  let syncedGlobal = null;
  const stopWorker = startFakeWorkerPoller(dispatchStore, 'mac-online', async (dispatch) => {
    const val = dispatch.envelope.inputs.value;
    if (val.operation === REMOTE_DISPATCH_OPS.WORKFLOWS_GLOBAL_SYNC_AND_EXECUTE) {
      syncedGlobal = val.globalWorkflow;
      return {
        ok: true,
        runId: 'lrun_global_1',
        sourceType: 'global',
        sourceId: val.globalWorkflow.sourceId,
        sourceRevision: val.globalWorkflow.sourceRevision,
        output: { status: 'ran_globally', apiToken: 'sk-LEAKEDTOKEN123456789012345678' },
      };
    }
    return { ok: false, code: 'UNEXPECTED', error: 'unexpected op' };
  });

  try {
    const store = createWorkflowPersistenceStore();
    const service = createCapabilityWorkflowService({
      store,
      localWorkerStore,
      dispatchStore,
      canUseScope: () => true,
    });

    // Save reusable workflow (Test H)
    const globalWf = await service.composeWorkflow({
      db: null,
      principal: PRINCIPAL,
      kind: 'saved',
      definition: {
        name: 'Global Device Check',
        nodes: [{ id: 's', kind: 'script', input: { check: 'ok' } }],
        edges: [],
        outputNodeId: 's',
      },
    });
    assert.equal(globalWf.revision, 1);

    // Offline target MUST fail closed with REMOTE_DISCONNECTED — never fallback to mac-online
    const offlineRun = await service.executeWorkflow({
      db: null,
      principal: PRINCIPAL,
      definition: {
        name: 'Pinned Offline Test',
        nodes: [
          {
            id: 'r',
            kind: REMOTE_WORKFLOW_NODE_KIND,
            operation: 'execute_workflow',
            workerId: 'mac-offline',
            workflowName: 'create_note',
            input: { inputs: { title: 't', body: 'b' } },
          },
        ],
        edges: [],
        outputNodeId: 'r',
      },
    });
    assert.equal(offlineRun.status, 'failed');
    assert.equal(offlineRun.failure.code, 'REMOTE_DISCONNECTED');
    assert.equal(syncedGlobal, null);

    // Missing workerId rejected at validation
    const badNode = validateRemoteWorkflowNode({ id: 'x', kind: 'remote_workflow', operation: 'execute_workflow', workflowName: 'create_note' });
    assert.equal(badNode.valid, false);

    // Stale revision rejected
    const staleRun = await service.executeWorkflow({
      db: null,
      principal: PRINCIPAL,
      definition: {
        name: 'Stale Revision Test',
        nodes: [
          {
            id: 'g',
            kind: REMOTE_WORKFLOW_NODE_KIND,
            operation: 'execute_global_workflow',
            workerId: 'mac-online',
            sourceWorkflowId: globalWf.workflowId,
            expectedRevision: 99,
          },
        ],
        edges: [],
        outputNodeId: 'g',
      },
    });
    assert.equal(staleRun.status, 'failed');
    assert.equal(staleRun.failure.code, 'STALE_WORKFLOW_REVISION');

    // Raw credentials embedded in a workflow definition MUST be rejected
    await assert.rejects(
      () => service.executeWorkflow({
        db: null,
        principal: PRINCIPAL,
        definition: {
          name: 'Embedded Secret Test',
          nodes: [
            {
              id: 'g',
              kind: REMOTE_WORKFLOW_NODE_KIND,
              operation: 'execute_global_workflow',
              workerId: 'mac-online',
              sourceWorkflowId: globalWf.workflowId,
              expectedRevision: 1,
              input: { inputs: { token: 'sk-INPUTSECRET12345678901234567' } },
            },
          ],
          edges: [],
          outputNodeId: 'g',
        },
      }),
      /must not embed raw credentials/i
    );

    // Valid global workflow executes on mac-online with provenance & output redaction
    const globalRun = await service.executeWorkflow({
      db: null,
      principal: PRINCIPAL,
      definition: {
        name: 'Global On Remote Test',
        nodes: [
          {
            id: 'g',
            kind: REMOTE_WORKFLOW_NODE_KIND,
            operation: 'execute_global_workflow',
            workerId: 'mac-online',
            sourceWorkflowId: globalWf.workflowId,
            expectedRevision: 1,
            input: { inputs: { check: 'ok' } },
          },
        ],
        edges: [],
        outputNodeId: 'g',
      },
    });
    assert.equal(globalRun.status, 'completed');
    assert.equal(syncedGlobal.sourceId, globalWf.workflowId);
    assert.equal(syncedGlobal.sourceRevision, 1);
    assert.ok(!JSON.stringify(globalRun).includes('sk-LEAKEDTOKEN'));

    // Direct redaction check
    const scrubbed = redactRemoteSecrets({ password: 'abc', nested: 'Bearer ghp_1234567890123456789012345' });
    assert.equal(scrubbed.password, '[REDACTED]');
    assert.ok(!scrubbed.nested.includes('ghp_1234567890'));
  } finally {
    await stopWorker();
  }
});

test('Test I: remote workflow cancellation reaches dispatch store cleanly', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const localWorkerStore = makeLocalWorkerStore([
    { workerId: 'mac-slow', platform: 'darwin', status: 'idle', metadata: { localRuntime: { active: true, workflows: [] } } },
  ]);
  const adapter = createRemoteWorkflowAdapter({ localWorkerStore, dispatchStore, defaultPollIntervalMs: 25 });
  const ac = new AbortController();

  const execPromise = adapter.executeNode({
    db: null,
    principal: PRINCIPAL,
    workflow: { id: 'wf_c', revision: 1 },
    run: { id: 'run_c' },
    node: { id: 'n1', kind: REMOTE_WORKFLOW_NODE_KIND, operation: 'execute_workflow', workerId: 'mac-slow', workflowName: 'slow_task' },
    nodeInput: { inputs: {} },
    timeoutMs: 5000,
    abortSignal: ac.signal,
  });

  setTimeout(() => ac.abort(), 80);
  await assert.rejects(() => execPromise, (err) => err.code === 'REMOTE_CANCELLED');
});

test('Regression: module-level memory localWorkerStore dynamically upgrades to per-request __ledgerDb store', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  // Simulates worker.mjs initializing sharedLocalWorkerStore with empty env ({}) at module load time
  const moduleGlobalStore = createLocalWorkerStore({}, fetch);
  assert.equal(moduleGlobalStore.backend, 'memory');

  const adapter = createRemoteWorkflowAdapter({ localWorkerStore: moduleGlobalStore, dispatchStore });
  const service = createCapabilityWorkflowService({
    store: createWorkflowPersistenceStore(),
    invokeTool: async () => ({ ok: true }),
    remoteWorkflowAdapter: adapter,
    canUseScope: () => true,
  });

  const nowIso = new Date().toISOString();
  const fakeEnv = {
    __ledgerDb: {
      async request(path) {
        if (String(path).startsWith('atax_local_workers?')) {
          return [
            {
              worker_id: 'Monking-MacMini-1-darwin-x64',
              platform: 'darwin',
              arch: 'x64',
              status: 'idle',
              last_heartbeat_at: nowIso,
              updated_at: nowIso,
              metadata: {
                os: 'macos',
                localRuntime: {
                  active: true,
                  protocolVersion: 'atax-remote-workflow-v1',
                  automationDriver: { ready: true, driver: 'mac2', engine: 'appium' },
                  capabilities: [{ id: 'local.automation.inspect_ui', name: 'Inspect UI' }],
                  workflows: [{ id: 'lwf_note', name: 'create_note', description: 'Create a note' }],
                },
              },
            },
          ];
        }
        return [];
      },
    },
  };

  // Before fix: returned empty [] because moduleGlobalStore was empty memory store
  const discovered = await service.discoverCapabilities({
    db: null,
    principal: PRINCIPAL,
    env: fakeEnv,
    query: 'remote',
  });
  assert.equal(discovered.remoteWorkers.length, 1);
  assert.equal(discovered.remoteWorkers[0].workerId, 'Monking-MacMini-1-darwin-x64');
  assert.equal(discovered.remoteWorkers[0].localWorkflows.length, 1);

  const nodeCatalog = await service.listAvailableWorkflowNodes({
    db: null,
    principal: PRINCIPAL,
    env: fakeEnv,
    query: 'Monking-MacMini-1-darwin-x64',
  });
  assert.ok(Array.isArray(nodeCatalog.nodes) || Array.isArray(nodeCatalog.remoteWorkers) || nodeCatalog.totalNodes >= 0);

  const execRes = await service.executeWorkflow({
    db: null,
    principal: PRINCIPAL,
    env: fakeEnv,
    definition: {
      name: 'discover-live-remotes',
      nodes: [
        {
          id: 'disc',
          kind: REMOTE_WORKFLOW_NODE_KIND,
          operation: 'discover_remotes',
        },
        {
          id: 'verify',
          kind: 'eval',
          field: 'count',
          expectedValue: '1',
        },
      ],
      edges: [{ source: 'disc', target: 'verify' }],
      outputNodeId: 'verify',
    },
  });
  assert.equal(execRes.status, 'completed');
  assert.equal(execRes.finalOutputSummary.passed, true);
});

test('Regression: remote dispatch envelope omits undefined fields for strict PostgREST RPC validation', async () => {
  const captured = [];
  const adapter = createRemoteWorkflowAdapter({
    localWorkerStore: makeLocalWorkerStore([
      { workerId: 'mac-mini-01', platform: 'darwin', status: 'idle', metadata: { localRuntime: { active: true, workflows: [] } } },
    ]),
    dispatchStore: {
      async createDispatch(_db, rec) {
        captured.push(rec);
        return rec;
      },
      async getDispatch(_db, { dispatchId }) {
        return { dispatchId, status: 'succeeded', receipt: { output: { value: { ok: true, output: { ok: true } } } } };
      },
      async cancelDispatches() {
        return { cancelledCount: 0 };
      },
    },
    defaultPollIntervalMs: 10,
  });

  await adapter.executeNode({
    db: null,
    principal: PRINCIPAL,
    workflow: { id: 'wf_undef', revision: 1 },
    run: { id: 'run_undef' },
    node: { id: 'n1', kind: REMOTE_WORKFLOW_NODE_KIND, operation: 'execute_workflow', workerId: 'mac-mini-01', workflowName: 'demo' },
    nodeInput: { inputs: { appId: 'com.apple.calculator' } },
  });

  assert.equal(captured.length, 1);
  const stack = [captured[0]];
  while (stack.length) {
    const cur = stack.pop();
    if (Array.isArray(cur)) {
      for (const item of cur) {
        assert.notEqual(item, undefined);
        if (item && typeof item === 'object') stack.push(item);
      }
    } else if (cur && typeof cur === 'object') {
      for (const [k, v] of Object.entries(cur)) {
        assert.notEqual(v, undefined, `Dispatch record key "${k}" must not be undefined`);
        if (v && typeof v === 'object') stack.push(v);
      }
    }
  }
});

test('Regression: remote ledger db polling avoids subrequest exhaustion (>=1000ms cadence)', async () => {
  let polls = 0;
  const fakeLedgerDb = { async request() { return []; } };
  const adapter = createRemoteWorkflowAdapter({
    localWorkerStore: {
      async listWorkers() {
        return [{ workerId: 'mac-mini-01', platform: 'darwin', status: 'idle', metadata: { localRuntime: { active: true } } }];
      },
    },
    dispatchStore: {
      async createDispatch(_db, rec) { return rec; },
      async getDispatch(_db, { dispatchId }) {
        polls += 1;
        if (polls >= 2) {
          return { dispatchId, status: 'succeeded', receipt: { output: { value: { ok: true, output: { done: true } } } } };
        }
        return { dispatchId, status: 'running' };
      },
      async cancelDispatches() { return { cancelledCount: 0 }; },
    },
    defaultPollIntervalMs: 50,
  });

  const t0 = Date.now();
  const res = await adapter.executeNode({
    db: fakeLedgerDb,
    principal: PRINCIPAL,
    workflow: { id: 'wf_poll', revision: 1 },
    run: { id: 'run_poll' },
    node: { id: 'n1', kind: REMOTE_WORKFLOW_NODE_KIND, operation: 'execute_workflow', workerId: 'mac-mini-01', workflowName: 'demo' },
    nodeInput: { inputs: {} },
    timeoutMs: 5000,
  });
  const elapsed = Date.now() - t0;
  assert.equal(res.ok, true);
  assert.ok(elapsed >= 950, `Expected remote ledger poll interval >=1000ms, got ${elapsed}ms`);
});
