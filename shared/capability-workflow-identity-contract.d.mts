export const WORKFLOW_ENTITY_KIND: 'workflow';
export const GOAL_WORKFLOW_NODE_TYPE: 'workflow_node';
export const CAPABILITY_WORKFLOW_ENTITY_KIND: 'capability_workflow';
export const GOAL_GRAPH_CAPABILITY_WORKFLOW_NODE_TYPE: 'capability_workflow';

export interface WorkflowReference {
  readonly kind: 'workflow' | 'capability_workflow';
  readonly workflowId: string;
  readonly revision: number | null;
  readonly goalNodeId: string | null;
  readonly scope?: string;
  readonly sourceWorkflowId?: string;
  readonly sourceWorkflowRevision?: number;
}

export interface GoalWorkflowNode {
  readonly id: string;
  readonly type: 'workflow_node' | 'capability_workflow';
  readonly data: WorkflowReference & { readonly label: string | null };
}

export function isWorkflowEntityKind(value: unknown): boolean;

export function createWorkflowReference(input?: {
  workflowId: string;
  revision?: number | null;
  goalNodeId?: string | null;
  scope?: string | null;
  sourceWorkflowId?: string | null;
  sourceWorkflowRevision?: number | null;
}): WorkflowReference;

export function assertWorkflowReference<T extends WorkflowReference>(value: T): T;

export function createGoalWorkflowNode(input?: {
  id: string;
  workflowId: string;
  revision?: number | null;
  label?: string | null;
  scope?: string;
  sourceWorkflowId?: string | null;
  sourceWorkflowRevision?: number | null;
}): GoalWorkflowNode;

export function createCapabilityWorkflowReference(input?: {
  workflowId: string;
  revision?: number | null;
  goalNodeId?: string | null;
}): WorkflowReference;

export function assertCapabilityWorkflowReference<T extends WorkflowReference>(value: T): T;

export function createGoalGraphCapabilityWorkflowNode(input?: {
  id: string;
  workflowId: string;
  revision?: number | null;
  label?: string | null;
}): GoalWorkflowNode;
