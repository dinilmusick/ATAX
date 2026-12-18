/**
 * Canonical identity contract for executable work in ATAX 3.0.
 *
 * A Workflow is the sole executable work entity (owned by Techne).
 * Hierarchy: Goal -> Workflow Nodes -> Workflow Node Graph -> Graph Nodes.
 *
 * Backward-compatibility: legacy "Capability Workflow" constants and constructors
 * ('capability_workflow') remain exported as aliases so existing callers continue
 * working while ATAX 3.0 callers adopt canonical 'workflow' / 'workflow_node'.
 */

import {
  WORKFLOW_ENTITY_KIND,
  LEGACY_CAPABILITY_WORKFLOW_ENTITY_KIND,
  GOAL_WORKFLOW_NODE_TYPE,
  isWorkflowEntityKind,
} from './techne-workflow-contract.mjs';

export {
  WORKFLOW_ENTITY_KIND,
  GOAL_WORKFLOW_NODE_TYPE,
  isWorkflowEntityKind,
};

// Backward-compatible legacy constants
export const CAPABILITY_WORKFLOW_ENTITY_KIND = LEGACY_CAPABILITY_WORKFLOW_ENTITY_KIND;
export const GOAL_GRAPH_CAPABILITY_WORKFLOW_NODE_TYPE = LEGACY_CAPABILITY_WORKFLOW_ENTITY_KIND;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function createWorkflowReference({
  workflowId,
  revision = null,
  goalNodeId = null,
  scope = null,
  sourceWorkflowId = null,
  sourceWorkflowRevision = null,
} = {}) {
  const cleanWorkflowId = typeof workflowId === 'string' ? workflowId.trim() : '';
  if (!cleanWorkflowId) throw new TypeError('A canonical Workflow ID is required.');
  if (revision !== null && (!Number.isInteger(revision) || revision < 1)) {
    throw new TypeError('Workflow revision must be a positive integer or null.');
  }
  if (goalNodeId !== null && (typeof goalNodeId !== 'string' || !goalNodeId.trim())) {
    throw new TypeError('Goal node ID must be a non-empty string or null.');
  }
  if (sourceWorkflowRevision !== null && (!Number.isInteger(sourceWorkflowRevision) || sourceWorkflowRevision < 1)) {
    throw new TypeError('Source workflow revision must be a positive integer or null.');
  }
  return Object.freeze({
    kind: WORKFLOW_ENTITY_KIND,
    workflowId: cleanWorkflowId,
    revision,
    goalNodeId: goalNodeId?.trim() || null,
    ...(scope ? { scope } : {}),
    ...(sourceWorkflowId ? { sourceWorkflowId: String(sourceWorkflowId).trim() } : {}),
    ...(sourceWorkflowRevision !== null ? { sourceWorkflowRevision } : {}),
  });
}

export function assertWorkflowReference(value) {
  if (!isRecord(value) || !isWorkflowEntityKind(value.kind)) {
    throw new TypeError('Expected a canonical Workflow reference.');
  }
  if (typeof value.workflowId !== 'string' || !value.workflowId.trim()) {
    throw new TypeError('Workflow reference requires workflowId.');
  }
  if ('taskId' in value || 'actions' in value || 'actionList' in value) {
    throw new TypeError('Executable work must be represented by the canonical Workflow definition only.');
  }
  if (
    value.revision !== null &&
    value.revision !== undefined &&
    (!Number.isInteger(value.revision) || value.revision < 1)
  ) {
    throw new TypeError('Workflow revision must be a positive integer or null.');
  }
  return value;
}

export function createGoalWorkflowNode({
  id,
  workflowId,
  revision = null,
  label = null,
  scope = 'reusable',
  sourceWorkflowId = null,
  sourceWorkflowRevision = null,
} = {}) {
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!cleanId) throw new TypeError('Goal workflow node ID is required.');
  const reference = createWorkflowReference({
    workflowId,
    revision,
    goalNodeId: cleanId,
    scope,
    sourceWorkflowId,
    sourceWorkflowRevision,
  });
  return Object.freeze({
    id: cleanId,
    type: GOAL_WORKFLOW_NODE_TYPE,
    data: Object.freeze({
      ...reference,
      label: typeof label === 'string' && label.trim() ? label.trim() : null,
    }),
  });
}

// Backward-compatible legacy constructors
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
  return assertWorkflowReference(value);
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
