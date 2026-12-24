import test from 'node:test';
import assert from 'node:assert/strict';
import { DIRECT_EXECUTION_BYPASS_DENIED_OPERATIONS } from '../../shared/stock-capabilities.mjs';
import { createSingleWorkflowTool } from './workflow-entrypoint.mjs';
import { createCapabilityWorkflowService } from './capability-workflow-service.mjs';
import { createCapabilityWorkflowTools } from './capability-workflow-tools.mjs';

const PRINCIPAL = { id: 'principal-hardening-1', scopes: ['atax:read', 'atax:write'] };

function makeTool(name, scope = 'atax:write') {
  return {
    name,
    description: `Test tool ${name}`,
    scope,
    inputSchema: { type: 'object', properties: {} },
    invoke: async (args) => ({ ok: true, tool: name, args }),
  };
}

test('Public Techne Workflow execution is event-driven-only and always returns after durable admission', async () => {
  const calls = [];
  const service = {
    executeWorkflow: async (args) => {
      calls.push(args);
      return { admitted: true, executionMode: args.executionMode, status: 'admitted' };
    },
  };
  const wfTool = createSingleWorkflowTool({
    service,
    invokeTool: async () => ({ ok: true }),
    canUseScope: () => true,
  });

  const catalogue = await wfTool.invoke({ operation: 'operations.list', input: { category: 'execution' } }, null, PRINCIPAL);
  const executeSchema = catalogue.operations.find((op) => op.name === 'execute').inputSchema;
  assert.deepEqual(executeSchema.properties.execution_mode.enum, ['event_driven']);
  assert.deepEqual(executeSchema.properties.executionMode.enum, ['event_driven']);
  assert.equal(executeSchema.properties.await_completion, undefined);
  assert.equal(executeSchema.properties.awaitCompletion, undefined);

  await assert.rejects(
    () => wfTool.invoke({ operation: 'execute', input: { definition: { nodes: [] }, execution_mode: 'sync' } }, null, PRINCIPAL),
    (err) => err?.code === 'EVENT_DRIVEN_ONLY'
  );
  await assert.rejects(
    () => wfTool.invoke({ operation: 'execute', input: { definition: { nodes: [] }, await_completion: true } }, null, PRINCIPAL),
    (err) => err?.code === 'EVENT_DRIVEN_ONLY'
  );

  const ack = await wfTool.invoke({ operation: 'execute', input: { definition: { nodes: [] } } }, null, PRINCIPAL);
  assert.equal(ack.admitted, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].executionMode, 'event_driven');
  assert.equal(calls[0].awaitCompletion, false);
});

test('Test C: server boundary rejects all direct-execution bypass operations on atax_workflow', async () => {
  let directInvoked = false;
  const service = createCapabilityWorkflowService({
    getTools: () => [
      makeTool('atax_work_socket_discover', 'atax:read'),
      ...DIRECT_EXECUTION_BYPASS_DENIED_OPERATIONS.map((name) => makeTool(name, 'atax:write')),
    ],
    invokeTool: async () => {
      directInvoked = true;
      return { ok: true };
    },
    canUseScope: () => true,
  });
  const wfTool = createSingleWorkflowTool({
    service,
    invokeTool: async () => {
      directInvoked = true;
      return { ok: true };
    },
    canUseScope: () => true,
  });

  const listed = await wfTool.invoke({ operation: 'operations.list' }, null, PRINCIPAL);
  const listedNames = listed.operations.map((o) => o.name);
  for (const op of DIRECT_EXECUTION_BYPASS_DENIED_OPERATIONS) {
    assert.equal(listedNames.includes(op), false, `"${op}" must not appear in operations.list`);
    await assert.rejects(
      () => wfTool.invoke({ operation: op, input: {} }, null, PRINCIPAL),
      (err) => err?.code === 'UNKNOWN_WORKFLOW_OPERATION' || /UNKNOWN_WORKFLOW_OPERATION|WORKFLOW_ONLY/i.test(String(err?.message || '')),
      `"${op}" must be rejected at the server boundary`
    );
  }
  assert.equal(directInvoked, false, 'Denied bypass operations must never reach invokeTool');
});

test('Test F & G: atax_workflow exposes cancel, resume, and reconcile_stale operations', async () => {
  const service = createCapabilityWorkflowService({ stockTools: [] });
  const wfTool = createSingleWorkflowTool({
    service,
    invokeTool: async () => ({ ok: true }),
    canUseScope: () => true,
  });
  const listed = await wfTool.invoke({ operation: 'operations.list' }, null, PRINCIPAL);
  const listedNames = new Set(listed.operations.map((o) => o.name));
  for (const op of ['cancel', 'resume', 'reconcile_stale']) {
    assert.ok(listedNames.has(op), `atax_workflow must expose ${op}`);
  }
  const wfTools = createCapabilityWorkflowTools(service);
  const names = new Set(wfTools.map((t) => t.name));
  for (const op of ['atax_workflow_cancel', 'atax_workflow_resume', 'atax_workflow_reconcile_stale']) {
    assert.ok(names.has(op), `capability-workflow-tools must register ${op}`);
  }
});

test('Test G: recordRun falls back to REST PATCH on UNIQUE_VIOLATION instead of dropping terminal status', async () => {
  const patches = [];
  let runRecordCalls = 0;
  const db = {
    async rpc(name, payload) {
      if (name === 'atax_mcp_workflow_run_record_v1') {
        runRecordCalls += 1;
        if (runRecordCalls > 1) {
          const err = new Error('duplicate record key violates unique constraint');
          err.code = 'UNIQUE_VIOLATION';
          throw err;
        }
        return payload.payload;
      }
      if (name === 'atax_mcp_workflow_record_upsert_v1') return payload.payload;
      throw new Error(`Unexpected RPC ${name}`);
    },
    async request(path, opts = {}) {
      if (opts.method === 'PATCH') {
        patches.push({ path, body: JSON.parse(opts.body) });
        return [];
      }
      return [];
    },
  };

  const echoTool = {
    name: 'atax_provider_accounts_list',
    description: 'Echoes value',
    scope: 'atax:read',
    inputSchema: { type: 'object', properties: { msg: { type: 'string' } } },
    invoke: async (args) => ({ echoed: args.msg }),
  };

  const service = createCapabilityWorkflowService({
    getTools: () => [echoTool],
    invokeTool: async (_name, input) => ({ structuredContent: { result: await echoTool.invoke(input) } }),
    canUseScope: () => true,
  });

  const receipt = await service.executeWorkflow({
    db,
    principal: PRINCIPAL,
    context: { persistInlineRun: true },
    definition: {
      nodes: [
        {
          id: 'step1',
          kind: 'capability_endpoint',
          capabilityCategory: 'stock',
          capabilityId: 'atax-platform',
          endpointId: 'atax_provider_accounts_list',
          input: { msg: 'hello-hardening' },
        },
      ],
      outputNodeId: 'step1',
    },
  });

  assert.equal(receipt.status, 'completed');
  assert.equal(patches.length, 2, 'Should PATCH both capability_workflow_runs and atax_capability_workflows on UNIQUE_VIOLATION');
  assert.match(patches[0].path, /^capability_workflow_runs\?/);
  assert.equal(patches[0].body.status, 'completed');
  assert.ok(patches[0].body.completed_at);
  assert.match(patches[1].path, /^atax_capability_workflows\?/);
  assert.equal(patches[1].body.status, 'completed');
});

test('Test G: reconcileStaleRuns transitions expired running executions to timed_out while preserving history', async () => {
  const service = createCapabilityWorkflowService({ stockTools: [], canUseScope: () => true });
  const nowMs = Date.parse('2026-12-20T05:00:00.000Z');
  const staleWf = {
    id: 'w_stale_test_1',
    kind: 'temporary',
    ownerId: PRINCIPAL.id,
    name: 'Stale WF',
    definition: { nodes: [] },
    revision: 1,
    status: 'running',
    lastRunId: 'r_stale_run_1',
    createdAt: '2026-12-20T04:00:00.000Z',
    updatedAt: '2026-12-20T04:00:00.000Z',
    expiresAt: '2026-12-21T04:00:00.000Z',
  };
  await service.store.saveWorkflow(null, staleWf);
  await service.store.recordRun(null, {
    id: 'r_stale_run_1',
    workflowId: 'w_stale_test_1',
    workflowRevision: 1,
    ownerId: PRINCIPAL.id,
    status: 'running',
    nodeSummaries: [],
    startedAt: '2026-12-20T04:00:00.000Z',
    updatedAt: '2026-12-20T04:00:00.000Z',
    completedAt: null,
    leaseExpiresAt: '2026-12-20T04:05:00.000Z',
  });

  const rec = await service.reconcileStaleRuns({ db: null, principal: PRINCIPAL, nowMs });
  assert.equal(rec.ok, true);
  assert.equal(rec.reconciledRuns, 1);
  assert.equal(rec.preservedHistoricalRecords, true);
  assert.deepEqual(rec.sampleRunIds, ['r_stale_run_1']);

  const inspected = await service.inspectWorkflow({ db: null, principal: PRINCIPAL, workflowId: 'w_stale_test_1', nowMs });
  assert.equal(inspected.status, 'timed_out');
  assert.equal(inspected.runs.length, 1, 'Historical run record must be preserved, never deleted');
  assert.equal(inspected.runs[0].status, 'timed_out');
  assert.equal(inspected.runs[0].failure.code, 'EXECUTION_LEASE_EXPIRED');
});

test('Test F: idempotencyKey prevents duplicate side-effect execution on workflow retries', async () => {
  let execCount = 0;
  const sideEffectTool = {
    name: 'atax_github_branch_create',
    description: 'Non-idempotent action',
    scope: 'atax:write',
    inputSchema: { type: 'object', properties: { amount: { type: 'number' } } },
    invoke: async (args) => {
      execCount += 1;
      return { count: execCount, amount: args.amount };
    },
  };

  const service = createCapabilityWorkflowService({
    getTools: () => [sideEffectTool],
    invokeTool: async (_name, input) => ({ structuredContent: { result: await sideEffectTool.invoke(input) } }),
    canUseScope: () => true,
  });

  const composed = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Idempotent Action WF',
    definition: {
      nodes: [
        {
          id: 'n1',
          kind: 'capability_endpoint',
          capabilityCategory: 'stock',
          capabilityId: 'atax-platform',
          endpointId: 'atax_github_branch_create',
          input: { amount: 42 },
        },
      ],
      outputNodeId: 'n1',
    },
  });

  const first = await service.executeWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: composed.workflowId,
    idempotencyKey: 'idem-key-001',
  });
  const second = await service.executeWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: composed.workflowId,
    idempotencyKey: 'idem-key-001',
  });

  assert.equal(execCount, 1, 'Side-effect tool must execute only once for the same idempotencyKey');
  assert.equal(first.status, 'completed');
  assert.equal(second.idempotentReplay, true);
  assert.equal(second.runId, first.runId);
});

test('Test D: Goal-scoped Workflow instantiation links to work_nodes and execution syncs Goal progress and isolation', async () => {
  const goalId = '11111111-2222-3333-4444-555555555555';
  const workNodes = new Map([
    [
      goalId,
      {
        id: goalId,
        node_key: 'goal-hardening-demo',
        level: 'goal',
        title: 'Hardening Goal',
        status: 'ready',
        progress: 0,
        metadata: {},
      },
    ],
  ]);

  const savedWfs = new Map();
  const db = {
    async rpc(name, args) {
      if (name === 'atax_mcp_workflow_record_upsert_v1') {
        savedWfs.set(args.payload.id, structuredClone(args.payload));
        return args.payload;
      }
      if (name === 'atax_mcp_workflow_record_get_v1') {
        return savedWfs.get(args.p_workflow_id) || null;
      }
      if (name === 'atax_mcp_workflow_run_record_v1') {
        return args.payload;
      }
      return null;
    },
    async request(path, opts = {}) {
      if (path.startsWith('work_nodes?')) {
        if (opts.method === 'PATCH') {
          const patch = JSON.parse(opts.body);
          const row = workNodes.get(goalId);
          workNodes.set(goalId, { ...row, ...patch });
          return [];
        }
        return [workNodes.get(goalId)];
      }
      return [];
    },
  };

  const echoTool = {
    name: 'atax_provider_accounts_list',
    description: 'Goal step tool',
    scope: 'atax:read',
    inputSchema: { type: 'object', properties: { tag: { type: 'string' } } },
    invoke: async (args) => ({ ok: true, tag: args.tag }),
  };

  const service = createCapabilityWorkflowService({
    getTools: () => [echoTool],
    invokeTool: async (_name, input) => ({ structuredContent: { result: await echoTool.invoke(input) } }),
    canUseScope: () => true,
  });

  const preset = await service.composeWorkflow({
    db,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Reusable Goal Preset',
    definition: {
      nodes: [
        {
          id: 'step1',
          kind: 'capability_endpoint',
          capabilityCategory: 'stock',
          capabilityId: 'atax-platform',
          endpointId: 'atax_provider_accounts_list',
          input: { tag: 'preset-v1' },
        },
      ],
      outputNodeId: 'step1',
    },
  });

  const inst = await service.instantiateGoalWorkflowNode({
    db,
    principal: PRINCIPAL,
    goalId,
    sourceWorkflowId: preset.workflowId,
    label: 'Primary Goal Workflow Node',
  });

  assert.equal(inst.scope, 'goal_instance');
  assert.equal(inst.provenance.sourceWorkflowId, preset.workflowId);
  assert.equal(inst.goalLink?.linked, true);
  assert.equal(workNodes.get(goalId).metadata.workflowNodes.length, 1);

  // Edit preset — must NOT mutate the Goal-scoped instance
  await service.editWorkflow({
    db,
    principal: PRINCIPAL,
    workflowId: preset.workflowId,
    name: 'Reusable Goal Preset v2',
    patch: {
      updateNodes: [
        {
          id: 'step1',
          input: { tag: 'preset-v2-mutated' },
        },
      ],
    },
  });
  const instBeforeExec = await service.inspectWorkflow({ db, principal: PRINCIPAL, workflowId: inst.workflowId });
  assert.equal(instBeforeExec.definition.nodes[0].input.tag, 'preset-v1', 'Preset edits must not mutate existing Goal instances');

  // Execute Goal-scoped instance — must sync Goal progress & status
  const receipt = await service.executeWorkflow({
    db,
    principal: PRINCIPAL,
    workflowId: inst.workflowId,
  });

  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.goalSync?.synced, true);
  assert.equal(receipt.goalSync?.goalStatus, 'completed');
  assert.equal(receipt.goalSync?.goalProgress, 100);
  assert.equal(receipt.goalSync?.acceptancePassed, true);

  const updatedGoal = workNodes.get(goalId);
  assert.equal(updatedGoal.status, 'completed');
  assert.equal(updatedGoal.progress, 1);
  assert.equal(updatedGoal.metadata.workflowNodes[0].lastRunId, receipt.runId);
});
