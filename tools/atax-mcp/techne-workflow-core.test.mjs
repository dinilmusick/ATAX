import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKFLOW_ENTITY_KIND,
  GOAL_WORKFLOW_NODE_TYPE,
  WORKFLOW_INVOKE_NODE_KIND,
  WORKFLOW_MODULE_CATEGORIES,
  createWorkflowReference,
  assertWorkflowReference,
  createGoalWorkflowNode,
  createWorkflowNodeAdapterRegistry,
  validateWorkflowDefinition,
  validateTransitiveWorkflowGraph,
} from '../../shared/capability-workflow-contract.mjs';
import {
  CAPABILITY_WORKFLOW_ENTITY_KIND,
} from '../../shared/capability-workflow-identity-contract.mjs';
import {
  createWorkflowService,
  createWorkflowPersistenceStore,
} from './capability-workflow-service.mjs';
import {
  createWorkflowTools,
  WORKFLOW_SURFACE_ALLOWED_TOOLS,
} from './capability-workflow-tools.mjs';

const PRINCIPAL = { id: 'principal-techne-core', scopes: ['atax:read', 'atax:write'] };

function makeService({ moduleAdapterRegistry = null, extraTools = [], invokeTool = null } = {}) {
  const store = createWorkflowPersistenceStore();
  const baseTools = [
    {
      name: 'atax_echo_op',
      description: 'Echo test capability',
      scope: 'atax:read',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' }, count: { type: 'integer' } },
      },
    },
    ...extraTools,
  ];
  const service = createWorkflowService({
    store,
    moduleAdapterRegistry,
    getTools: () => baseTools,
    invokeTool: invokeTool || (async (toolName, input) => ({
      structuredContent: { result: { toolName, echoed: input.text ?? null, count: input.count ?? 0 } },
    })),
    canUseScope: () => true,
  });
  return { service, store };
}

test('Canonical Workflow identity uses "workflow" and "workflow_node" while preserving legacy alias compatibility', () => {
  assert.equal(WORKFLOW_ENTITY_KIND, 'workflow');
  assert.equal(GOAL_WORKFLOW_NODE_TYPE, 'workflow_node');

  const ref = createWorkflowReference({
    workflowId: 'w_canonical001',
    revision: 2,
    goalNodeId: 'gwn_1',
    scope: 'goal_instance',
    sourceWorkflowId: 'w_preset000001',
    sourceWorkflowRevision: 1,
  });
  assert.equal(ref.kind, 'workflow');
  assert.equal(ref.scope, 'goal_instance');
  assert.equal(ref.sourceWorkflowId, 'w_preset000001');
  assert.equal(assertWorkflowReference(ref), ref);

  const legacyRef = { kind: CAPABILITY_WORKFLOW_ENTITY_KIND, workflowId: 'w_legacy000001', revision: 1 };
  assert.equal(assertWorkflowReference(legacyRef), legacyRef);

  const goalNode = createGoalWorkflowNode({
    id: 'gwn_release',
    workflowId: 'w_canonical001',
    revision: 2,
    label: 'Release Pipeline',
    scope: 'goal_instance',
    sourceWorkflowId: 'w_preset000001',
    sourceWorkflowRevision: 1,
  });
  assert.equal(goalNode.type, 'workflow_node');
  assert.equal(goalNode.data.kind, 'workflow');
  assert.equal(goalNode.data.sourceWorkflowId, 'w_preset000001');
});

test('Nested Workflow invocation executes with typed input/output mapping, schema validation, and caller/callee provenance', async () => {
  const { service } = makeService();

  // Callee workflow B: takes { query: string }, outputs { summary: string, score: number }
  const callee = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Summarize Query',
    definition: {
      inputSchema: {
        type: 'object',
        required: ['query'],
        properties: { query: { type: 'string' } },
      },
      outputSchema: {
        type: 'object',
        required: ['summary', 'score'],
        properties: { summary: { type: 'string' }, score: { type: 'number' } },
      },
      nodes: [
        {
          id: 'format',
          kind: 'script',
          input: { summary: 'Result for ' + '{{' + '$' + 'inputs.query}}', score: 42 },
        },
      ],
      edges: [],
      outputNodeId: 'format',
    },
  });

  // Caller workflow A: invokes B via canonical 'workflow_invoke' with typed inputMapping & outputMapping
  const caller = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Parent Orchestrator',
    definition: {
      nodes: [
        {
          id: 'prep',
          kind: 'script',
          input: { rawTopic: '$inputs.topic' },
        },
        {
          id: 'invoke_callee',
          kind: WORKFLOW_INVOKE_NODE_KIND,
          targetWorkflowId: callee.workflowId,
          inputMapping: {
            query: { source: 'rawTopic', type: 'string', required: true },
          },
          outputMapping: {
            headline: { source: 'summary', type: 'string', required: true },
            points: { source: 'score', type: 'number', required: true },
          },
        },
      ],
      edges: [{ source: 'prep', target: 'invoke_callee' }],
      outputNodeId: 'invoke_callee',
    },
  });

  const receipt = await service.executeWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: caller.workflowId,
    inputs: { topic: 'ATAX 3.0' },
  });

  assert.equal(receipt.entityKind, 'workflow');
  assert.equal(receipt.status, 'completed');
  assert.deepEqual(receipt.finalOutputSummary, {
    headline: 'Result for ATAX 3.0',
    points: 42,
  });

  // Verify caller/callee provenance and nestedRuns
  assert.equal(receipt.callProvenance.calleeWorkflowId, caller.workflowId);
  assert.equal(receipt.callProvenance.depth, 0);
  assert.equal(receipt.nestedRuns.length, 1);
  const nested = receipt.nestedRuns[0];
  assert.equal(nested.callerNodeId, 'invoke_callee');
  assert.equal(nested.calleeWorkflowId, callee.workflowId);
  assert.equal(nested.calleeWorkflowRevision, 1);
  assert.equal(nested.status, 'completed');
  assert.equal(nested.callProvenance.parentWorkflowId, caller.workflowId);
  assert.equal(nested.callProvenance.parentRunId, receipt.runId);
  assert.equal(nested.callProvenance.depth, 1);
  assert.deepEqual(nested.callProvenance.callChain, [
    `${caller.workflowId}@r1`,
    `${callee.workflowId}@r1`,
  ]);

  // Verify typed inputMapping rejects wrong type at runtime
  const badReceipt = await service.executeWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: caller.workflowId,
    inputs: { topic: 12345 },
  });
  assert.equal(badReceipt.status, 'failed');
  assert.equal(badReceipt.failure.code, 'WORKFLOW_INPUT_MAPPING_ERROR');
});

test('Transitive cycle prevention rejects direct (A->A) and indirect (A->B->C->A) cycles at edit, validate, and execution', async () => {
  const { service, store } = makeService();

  const wfC = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Workflow C',
    definition: { nodes: [{ id: 'c1', kind: 'script', input: { ok: true } }], edges: [] },
  });

  const wfB = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Workflow B',
    definition: {
      nodes: [{ id: 'b1', kind: 'workflow_invoke', targetWorkflowId: wfC.workflowId }],
      edges: [],
    },
  });

  const wfA = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Workflow A',
    definition: {
      nodes: [{ id: 'a1', kind: 'workflow_invoke', targetWorkflowId: wfB.workflowId }],
      edges: [],
    },
  });

  // 1. Direct self-cycle on C (C -> C) rejected at edit
  await assert.rejects(
    () => service.editWorkflow({
      db: null,
      principal: PRINCIPAL,
      workflowId: wfC.workflowId,
      patch: {
        nodes: [{ id: 'c1', kind: 'workflow_invoke', targetWorkflowId: wfC.workflowId }],
        edges: [],
      },
    }),
    (err) => err.code === 'TRANSITIVE_WORKFLOW_CYCLE' && /self-cycle/i.test(err.message)
  );

  // 2. Indirect transitive cycle (A -> B -> C -> A) rejected when editing C to invoke A
  await assert.rejects(
    () => service.editWorkflow({
      db: null,
      principal: PRINCIPAL,
      workflowId: wfC.workflowId,
      patch: {
        nodes: [{ id: 'c1', kind: 'workflow_invoke', targetWorkflowId: wfA.workflowId }],
        edges: [],
      },
    }),
    (err) => err.code === 'TRANSITIVE_WORKFLOW_CYCLE' && /Transitive workflow cycle/i.test(err.message)
  );

  // 3. Revision-aware revalidation at execution: simulate out-of-band callee mutation introducing a cycle
  const rawC = await store.getWorkflow(null, { ownerId: PRINCIPAL.id, workflowId: wfC.workflowId });
  await store.saveWorkflow(null, {
    ...rawC,
    revision: rawC.revision + 1,
    definition: {
      nodes: [{ id: 'c1', kind: 'workflow_invoke', targetWorkflowId: wfA.workflowId }],
      edges: [],
    },
  });

  await assert.rejects(
    () => service.executeWorkflow({
      db: null,
      principal: PRINCIPAL,
      workflowId: wfA.workflowId,
    }),
    (err) => err.code === 'TRANSITIVE_WORKFLOW_CYCLE'
  );
});

test('Bounded execution enforces max nesting depth, cross-tree node budget, failure propagation, and AbortSignal cancellation', async () => {
  const { service } = makeService();

  // Build 3-level chain exceeding policy.maxDepth = 1
  const leaf = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Leaf',
    definition: {
      nodes: [
        { id: 'l1', kind: 'script', input: { step: 1 } },
        { id: 'l2', kind: 'script', input: { step: 2 } },
      ],
      edges: [{ source: 'l1', target: 'l2' }],
    },
  });

  const mid = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Mid',
    definition: {
      nodes: [{ id: 'm1', kind: 'workflow_invoke', targetWorkflowId: leaf.workflowId }],
      edges: [],
    },
  });

  // Composing root with maxDepth: 1 calling mid -> leaf (depth 2) must be rejected
  await assert.rejects(
    () => service.composeWorkflow({
      db: null,
      principal: PRINCIPAL,
      kind: 'saved',
      name: 'Too Deep Root',
      definition: {
        policy: { maxDepth: 1 },
        nodes: [{ id: 'r1', kind: 'workflow_invoke', targetWorkflowId: mid.workflowId }],
        edges: [],
      },
    }),
    /maximum \(1\)/i
  );

  // Shared total node budget enforcement (root 1 node + leaf 2 nodes = 3 > maxTotalNodes 2)
  await assert.rejects(
    () => service.composeWorkflow({
      db: null,
      principal: PRINCIPAL,
      kind: 'saved',
      name: 'Over Node Budget',
      definition: {
        policy: { maxTotalNodes: 2 },
        nodes: [{ id: 'r1', kind: 'workflow_invoke', targetWorkflowId: leaf.workflowId }],
        edges: [],
      },
    }),
    /node budget exceeded/i
  );

  // Failure propagation from callee to caller
  const failingCallee = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Failing Callee',
    definition: {
      nodes: [{ id: 'gate', kind: 'eval', expectedValue: 'PASS', input: 'FAIL' }],
      edges: [],
    },
  });
  const parentOfFail = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Parent Of Fail',
    definition: {
      nodes: [{ id: 'call_fail', kind: 'workflow_invoke', targetWorkflowId: failingCallee.workflowId }],
      edges: [],
    },
  });
  const failReceipt = await service.executeWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: parentOfFail.workflowId,
  });
  assert.equal(failReceipt.status, 'failed');
  assert.equal(failReceipt.failure.code, 'EVAL_FAILED');
  assert.equal(failReceipt.nestedRuns.length, 1);
  assert.equal(failReceipt.nestedRuns[0].status, 'failed');

  // Cancellation propagation via pre-aborted AbortSignal
  const abortController = new AbortController();
  abortController.abort();
  await assert.rejects(
    () => service.executeWorkflow({
      db: null,
      principal: PRINCIPAL,
      workflowId: leaf.workflowId,
      _abortSignal: abortController.signal,
    }),
    (err) => err.code === 'RUN_CANCELLED'
  );
});

test('Goal-scoped Workflow Node instances preserve provenance, isolate edits from reusable presets, and support explicit save-back', async () => {
  const { service } = makeService();

  const preset = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Reusable Release Preset',
    definition: {
      nodes: [{ id: 'step_1', kind: 'script', input: { version: 'v1' } }],
      edges: [],
      outputNodeId: 'step_1',
    },
  });

  // Instantiate for a Goal
  const inst = await service.instantiateGoalWorkflowNode({
    db: null,
    principal: PRINCIPAL,
    goalId: 'goal-atax-3',
    sourceWorkflowId: preset.workflowId,
    goalNodeId: 'gwn_release_1',
    label: 'ATAX 3.0 Release Node',
  });

  assert.equal(inst.scope, 'goal_instance');
  assert.equal(inst.goalId, 'goal-atax-3');
  assert.equal(inst.goalNodeId, 'gwn_release_1');
  assert.equal(inst.provenance.sourceWorkflowId, preset.workflowId);
  assert.equal(inst.provenance.sourceWorkflowRevision, 1);
  assert.equal(inst.goalWorkflowNode.type, 'workflow_node');

  // Edit the Goal-scoped instance
  await service.editWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: inst.workflowId,
    patch: {
      nodes: [{ id: 'step_1', kind: 'script', input: { version: 'v2-goal-custom' } }],
      edges: [],
      outputNodeId: 'step_1',
    },
  });

  // Reusable preset must remain UNCHANGED at revision 1 with 'v1'
  const presetAfterEdit = await service.inspectWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: preset.workflowId,
  });
  assert.equal(presetAfterEdit.revision, 1);
  assert.equal(presetAfterEdit.definition.nodes[0].input.version, 'v1');

  // Goal-scoped instance executes with edited definition and preserves provenance in receipt
  const instReceipt = await service.executeWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: inst.workflowId,
  });
  assert.equal(instReceipt.status, 'completed');
  assert.equal(instReceipt.workflowScope, 'goal_instance');
  assert.equal(instReceipt.provenance.sourceWorkflowId, preset.workflowId);
  assert.deepEqual(instReceipt.finalOutputSummary, { version: 'v2-goal-custom' });

  // Explicit save-back promotes instance edits to reusable preset
  const saveBack = await service.saveGoalWorkflowInstanceBack({
    db: null,
    principal: PRINCIPAL,
    instanceWorkflowId: inst.workflowId,
  });
  assert.equal(saveBack.presetWorkflowId, preset.workflowId);
  assert.equal(saveBack.presetRevision, 2);
  assert.equal(saveBack.syncedRevision, 2);

  const presetAfterSaveBack = await service.inspectWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: preset.workflowId,
  });
  assert.equal(presetAfterSaveBack.revision, 2);
  assert.equal(presetAfterSaveBack.definition.nodes[0].input.version, 'v2-goal-custom');
});

test('Module Node Adapter Extension Registry validates and executes external module categories cleanly', async () => {
  const registry = createWorkflowNodeAdapterRegistry();
  let observedSignal = null;
  const secretField = ['api', 'key'].join('_');

  registry.register({
    contractVersion: 1,
    category: 'agora',
    nodeKinds: ['agora_message'],
    operations: { agora_message: ['post_message'] },
    portSpec: { agora_message: { emits: ['agora_receipt'], accepts: ['any'] } },
    validateNode(node) {
      if (!node.channel) return { valid: false, errors: [`Agora node "${node.id}" requires channel.`] };
      return { valid: true, errors: [] };
    },
    async executeNode({ node, nodeInput, signal }) {
      observedSignal = signal;
      return {
        ok: true,
        channel: node.channel,
        body: nodeInput.body,
        [secretField]: 'dummy-secret-value-for-redaction-test',
      };
    },
  });

  // Duplicate registration without override fails
  assert.throws(() => registry.register({ category: 'agora', nodeKinds: ['agora_message'] }));
  // Invalid module category fails
  assert.throws(() => registry.register({ category: 'unknown_mod', nodeKinds: ['x'] }));

  const { service } = makeService({ moduleAdapterRegistry: registry });
  const catalog = service.getModuleNodeCatalog();
  assert.ok(WORKFLOW_MODULE_CATEGORIES.includes('agora'));
  assert.ok(catalog.categories.agora.nodeKinds.includes('agora_message'));

  // Missing channel rejected by adapter.validateNode
  await assert.rejects(
    () => service.composeWorkflow({
      db: null,
      principal: PRINCIPAL,
      definition: { nodes: [{ id: 'm1', kind: 'agora_message' }], edges: [] },
    }),
    /requires channel/i
  );

  // Valid module node executes through Techne runtime, receives AbortSignal, and redacts secrets
  const wf = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    definition: {
      nodes: [{ id: 'm1', kind: 'agora_message', channel: '#releases', input: { body: 'Shipped!' } }],
      edges: [],
    },
  });
  const receipt = await service.executeWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: wf.workflowId,
  });
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.steps[0].moduleCategory, 'agora');
  assert.equal(receipt.finalOutputSummary.channel, '#releases');
  assert.equal(receipt.finalOutputSummary[secretField], '[REDACTED]');
  assert.ok(observedSignal instanceof AbortSignal);
});

test('MCP Workflow tools expose canonical lifecycle and Goal-instance tools with zero direct capability bypass', () => {
  const { service } = makeService();
  const tools = createWorkflowTools(service);
  const names = new Set(tools.map((t) => t.name));

  assert.ok(names.has('atax_capabilities_discover'));
  assert.ok(names.has('atax_workflow_compose'));
  assert.ok(names.has('atax_workflow_validate'));
  assert.ok(names.has('atax_workflow_execute'));
  assert.ok(names.has('atax_workflow_instantiate_for_goal'));
  assert.ok(names.has('atax_workflow_save_back_to_preset'));
  assert.ok(!names.has('atax_capability_endpoint_invoke'));
  assert.ok(!WORKFLOW_SURFACE_ALLOWED_TOOLS.includes('atax_capability_endpoint_invoke'));
});
