export const CAPABILITY_WORKFLOW_ENTITY_KIND: 'capability_workflow';
export const GOAL_GRAPH_CAPABILITY_WORKFLOW_NODE_TYPE: 'capability_workflow';

export interface CapabilityWorkflowReference {
  readonly kind: 'capability_workflow';
  readonly workflowId: string;
  readonly revision: number | null;
  readonly goalNodeId: string | null;
}

export interface GoalGraphCapabilityWorkflowNode {
  readonly id: string;
  readonly type: 'capability_workflow';
  readonly data: CapabilityWorkflowReference & { readonly label: string | null };
}

export function createCapabilityWorkflowReference(input?: {
  workflowId?: string;
  revision?: number | null;
  goalNodeId?: string | null;
}): CapabilityWorkflowReference;

export function assertCapabilityWorkflowReference(value: unknown): CapabilityWorkflowReference;

export function createGoalGraphCapabilityWorkflowNode(input?: {
  id?: string;
  workflowId?: string;
  revision?: number | null;
  label?: string | null;
}): GoalGraphCapabilityWorkflowNode;
