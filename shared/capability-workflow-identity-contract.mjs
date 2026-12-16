/**
 * Canonical identity contract for executable work in ATAX.
 *
 * A Capability Workflow is the only executable work entity. Goal graphs
 * reference Capability Workflows directly; presentation surfaces may call
 * those references nodes, but must not introduce another executable model.
 */

export const CAPABILITY_WORKFLOW_ENTITY_KIND = 'capability_workflow';
export const GOAL_GRAPH_CAPABILITY_WORKFLOW_NODE_TYPE = 'capability_workflow';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function createCapabilityWorkflowReference({
  workflowId,
  revision = null,
  goalNodeId = null,
} = {}) {
  const cleanWorkflowId = typeof workflowId === 'string' ? workflowId.trim() : '';
  if (!cleanWorkflowId) throw new TypeError('A canonical Capability Workflow ID is required.');
  if (revision !== null && (!Number.isInteger(revision) || revision < 1)) {
    throw new TypeError('Workflow revision must be a positive integer or null.');
  }
  if (goalNodeId !== null && (typeof goalNodeId !== 'string' || !goalNodeId.trim())) {
    throw new TypeError('Goal node ID must be a non-empty string or null.');
  }
  return Object.freeze({
    kind: CAPABILITY_WORKFLOW_ENTITY_KIND,
    workflowId: cleanWorkflowId,
    revision,
    goalNodeId: goalNodeId?.trim() || null,
  });
}

export function assertCapabilityWorkflowReference(value) {
  if (!isRecord(value) || value.kind !== CAPABILITY_WORKFLOW_ENTITY_KIND) {
    throw new TypeError('Expected a canonical Capability Workflow reference.');
  }
  if (typeof value.workflowId !== 'string' || !value.workflowId.trim()) {
    throw new TypeError('Capability Workflow reference requires workflowId.');
  }
  if ('taskId' in value || 'actions' in value || 'actionList' in value) {
    throw new TypeError('Executable work must be represented by the Capability Workflow definition only.');
  }
  if (value.revision !== null && value.revision !== undefined &&
      (!Number.isInteger(value.revision) || value.revision < 1)) {
    throw new TypeError('Workflow revision must be a positive integer or null.');
  }
  return value;
}

export function createGoalGraphCapabilityWorkflowNode({
  id,
  workflowId,
  revision = null,
  label = null,
} = {}) {
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!cleanId) throw new TypeError('Goal graph node ID is required.');
  const reference = createCapabilityWorkflowReference({ workflowId, revision });
  return Object.freeze({
    id: cleanId,
    type: GOAL_GRAPH_CAPABILITY_WORKFLOW_NODE_TYPE,
    data: Object.freeze({
      ...reference,
      label: typeof label === 'string' && label.trim() ? label.trim() : null,
    }),
  });
}
