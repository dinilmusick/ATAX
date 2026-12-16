import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPABILITY_WORKFLOW_ENTITY_KIND,
  GOAL_GRAPH_CAPABILITY_WORKFLOW_NODE_TYPE,
  assertCapabilityWorkflowReference,
  createCapabilityWorkflowReference,
  createGoalGraphCapabilityWorkflowNode,
} from './capability-workflow-identity-contract.mjs';

test('Capability Workflow is the canonical executable work identity', () => {
  const reference = createCapabilityWorkflowReference({
    workflowId: 'w_0123456789ab',
    revision: 3,
    goalNodeId: 'goal-node-1',
  });
  assert.deepEqual(reference, {
    kind: CAPABILITY_WORKFLOW_ENTITY_KIND,
    workflowId: 'w_0123456789ab',
    revision: 3,
    goalNodeId: 'goal-node-1',
  });
  assert.equal(assertCapabilityWorkflowReference(reference), reference);
});

test('Goal graph nodes reference the canonical workflow directly', () => {
  const node = createGoalGraphCapabilityWorkflowNode({
    id: 'goal-work-1',
    workflowId: 'w_0123456789ab',
    revision: 2,
    label: 'Prepare release',
  });
  assert.equal(node.type, GOAL_GRAPH_CAPABILITY_WORKFLOW_NODE_TYPE);
  assert.equal(node.data.workflowId, 'w_0123456789ab');
  assert.equal(node.data.revision, 2);
  assert.equal('taskId' in node.data, false);
});

test('canonical references reject parallel identity and action-list fields', () => {
  for (const invalid of [
    { kind: CAPABILITY_WORKFLOW_ENTITY_KIND, workflowId: 'w_0123456789ab', taskId: 'legacy-1' },
    { kind: CAPABILITY_WORKFLOW_ENTITY_KIND, workflowId: 'w_0123456789ab', actions: [] },
    { kind: CAPABILITY_WORKFLOW_ENTITY_KIND, workflowId: 'w_0123456789ab', actionList: [] },
  ]) assert.throws(() => assertCapabilityWorkflowReference(invalid));
});

test('workflow references require a stable identity and valid revision', () => {
  assert.throws(() => createCapabilityWorkflowReference({ workflowId: '' }));
  assert.throws(() => createCapabilityWorkflowReference({ workflowId: 'w_0123456789ab', revision: 0 }));
  assert.throws(() => createGoalGraphCapabilityWorkflowNode({ id: '', workflowId: 'w_0123456789ab' }));
});
