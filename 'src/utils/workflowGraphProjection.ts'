/**
 * Canonical Goal-Graph Capability Workflow projection helpers.
 *
 * Replaces legacy task-specific internal graph projections and numbered
 * actions lists with direct Capability Workflow node references.
 */

import type { CustomEdgeItem } from '../types/substrate';
import {
  CAPABILITY_WORKFLOW_ENTITY_KIND,
  GOAL_GRAPH_CAPABILITY_WORKFLOW_NODE_TYPE,
} from '../../shared/capability-workflow-identity-contract.mjs';

export const CANONICAL_WORKFLOW_NODE_TYPE = GOAL_GRAPH_CAPABILITY_WORKFLOW_NODE_TYPE;

export function getGoalWorkflowNodeId(workflowId: string): string {
  return `${CAPABILITY_WORKFLOW_ENTITY_KIND}:${workflowId}`;
}

export function isCanonicalExecutionEdge(edge: Pick<CustomEdgeItem, 'sourceHandle' | 'targetHandle'>): boolean {
  const sh = String(edge.sourceHandle || '');
  const th = String(edge.targetHandle || '');
  return sh.startsWith('exec-') || th.startsWith('exec-');
}
