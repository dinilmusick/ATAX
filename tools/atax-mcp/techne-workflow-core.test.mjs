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
          input: { summary: 'Result for ', score: 42 },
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
// __NEXT_CHUNK__
