export declare const PUBLIC_MCP_WORKFLOW_TOOL_NAME: 'atax_workflow';
export declare const SINGLE_MCP_WORKFLOW_OPERATIONS: readonly string[];
export declare const SINGLE_MCP_EXTENDED_OPERATIONS: readonly string[];
export const WORKFLOW_ENTITY_KIND: 'workflow';
export const LEGACY_CAPABILITY_WORKFLOW_ENTITY_KIND: 'capability_workflow';
export const GOAL_WORKFLOW_NODE_TYPE: 'workflow_node';
export const WORKFLOW_INVOKE_NODE_KIND: 'workflow_invoke';
export const LEGACY_SUBWORKFLOW_NODE_KIND: 'sub_workflow';
export const WORKFLOW_SCOPE_KINDS: readonly ['temporary', 'reusable', 'goal_instance'];
export const WORKFLOW_MODULE_CATEGORIES: readonly ['techne', 'neura', 'hydra', 'ferna', 'terra', 'agora'];
export const WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION: 1;
export const MAX_TOTAL_EXECUTION_NODES: 256;
export const HARD_MAX_NESTING_DEPTH: 8;
export const DEFAULT_MAX_NESTING_DEPTH: 4;
export const PORT_PRIMITIVE_TYPES: readonly ['any', 'string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];
export const BUILT_IN_NODE_KIND_TO_CATEGORY: Readonly<Record<string, string>>;

export type WorkflowModuleCategory = 'techne' | 'neura' | 'hydra' | 'ferna' | 'terra' | 'agora';
export type WorkflowScopeKind = 'temporary' | 'reusable' | 'goal_instance';

export interface WorkflowModuleNodeAdapter {
  contractVersion?: number;
  category: WorkflowModuleCategory;
  nodeKinds: readonly string[];
  operations?: Record<string, string[]>;
  portSpec?: Record<string, { emits: string[]; accepts: string[] }>;
  validateNode?: (node: Record<string, unknown>, ctx?: Record<string, unknown>) => {
    valid: boolean;
    errors: string[];
    warnings?: string[];
  };
  executeNode?: (ctx: Record<string, unknown>) => Promise<unknown>;
}

export interface GoalWorkflowInstanceProvenance {
  readonly goalId: string;
  readonly goalNodeId: string | null;
  readonly sourceWorkflowId: string;
  readonly sourceWorkflowRevision: number;
  readonly syncedRevision: number;
  readonly instantiatedAt: string;
  readonly lastSavedBackAt: string | null;
}

export interface WorkflowCallProvenance {
  readonly parentWorkflowId: string | null;
  readonly parentWorkflowRevision: number | null;
  readonly parentRunId: string | null;
  readonly callerNodeId: string | null;
  readonly calleeWorkflowId: string;
  readonly calleeWorkflowRevision: number;
  readonly calleeRunId: string | null;
  readonly depth: number;
  readonly callChain: readonly string[];
}

export function isWorkflowEntityKind(value: unknown): boolean;
export function isWorkflowInvokeNode(node: unknown): boolean;
export function getTargetWorkflowId(node: unknown): string;
export function resolveNodeModuleCategory(node: unknown, adapterRegistry?: ReturnType<typeof createWorkflowNodeAdapterRegistry> | null): WorkflowModuleCategory | null;
export function createWorkflowNodeAdapterRegistry(initialAdapters?: WorkflowModuleNodeAdapter[]): {
  register(adapter: WorkflowModuleNodeAdapter, opts?: { override?: boolean }): Readonly<WorkflowModuleNodeAdapter>;
  unregister(nodeKind: string): boolean;
  getByNodeKind(nodeKind: string): Readonly<WorkflowModuleNodeAdapter> | null;
  hasNodeKind(nodeKind: string): boolean;
  listNodeKinds(): string[];
  listByCategory(category: WorkflowModuleCategory): Readonly<WorkflowModuleNodeAdapter>[];
  validateNode(node: Record<string, unknown>, ctx?: Record<string, unknown>): {
    handled: boolean;
    valid: boolean;
    errors: string[];
    warnings: string[];
  };
  describeCatalog(): {
    contractVersion: number;
    categories: Record<string, { category: string; nodeKinds: string[]; operations: Record<string, string[]>; portSpec: Record<string, { emits: string[]; accepts: string[] }> }>;
  };
};
export function matchesPortType(value: unknown, expectedType: string): boolean;
export function validateValueAgainstPortSchema(value: unknown, schema: Record<string, unknown> | null | undefined, label?: string): { valid: boolean; errors: string[] };
export function applyTypedPortMapping(input: {
  mapping: Record<string, unknown> | null | undefined;
  sourceData: unknown;
  fallbackData?: unknown;
  direction?: 'input' | 'output';
  nodeId?: string;
}): unknown;
export function validateWorkflowInvokeNode(node: Record<string, unknown>, opts?: { calleeWorkflow?: Record<string, unknown> | null }): {
  valid: boolean;
  errors: string[];
  warnings: string[];
};
export function extractReferencedWorkflows(definition: Record<string, unknown>): Array<{
  nodeId: string;
  targetWorkflowId: string;
  pinnedRevision: number | null;
}>;
export function validateTransitiveWorkflowGraph(input: {
  rootWorkflowId?: string | null;
  rootDefinition: Record<string, unknown>;
  knownWorkflowsById?: Map<string, Record<string, unknown>>;
  maxDepth?: number;
  maxTotalNodes?: number;
  requireTargetsExist?: boolean;
}): {
  valid: boolean;
  errors: string[];
  cyclePath: string[] | null;
  maxObservedDepth: number;
  estimatedTotalNodes: number;
  resolvedRevisions: Record<string, number>;
};
export function createExecutionBudgetTracker(opts?: {
  maxDepth?: number;
  maxTotalNodes?: number;
  runTimeoutMs?: number;
  startedAtMs?: number;
}): {
  maxDepth: number;
  maxTotalNodes: number;
  deadlineMs: number;
  checkDepth(depth: number): void;
  consumeNode(nodeId: string): number;
  remainingMs(nowMs?: number): number;
  snapshot(): { executedNodes: number; maxTotalNodes: number; maxDepth: number; remainingMs: number };
};
export function createWorkflowCallProvenance(input: {
  parentWorkflowId?: string | null;
  parentWorkflowRevision?: number | null;
  parentRunId?: string | null;
  callerNodeId?: string | null;
  calleeWorkflowId: string;
  calleeWorkflowRevision?: number;
  calleeRunId?: string | null;
  depth?: number;
  callChain?: string[];
}): WorkflowCallProvenance;
export function createGoalWorkflowInstanceProvenance(input: {
  goalId: string;
  goalNodeId?: string | null;
  sourceWorkflowId: string;
  sourceWorkflowRevision?: number;
  instantiatedAt?: string;
  syncedRevision?: number;
  lastSavedBackAt?: string | null;
}): GoalWorkflowInstanceProvenance;
export function createGoalWorkflowNodeInstance(input: {
  goalId: string;
  goalNodeId?: string | null;
  sourceWorkflow: Record<string, unknown>;
  ownerId: string;
  label?: string | null;
  nowMs?: number;
  idFactory: () => string;
}): {
  instanceWorkflow: Record<string, unknown>;
  goalWorkflowNode: Record<string, unknown>;
  provenance: GoalWorkflowInstanceProvenance;
};
export function saveGoalWorkflowInstanceBackToPreset(input: {
  instanceWorkflow: Record<string, unknown>;
  presetWorkflow: Record<string, unknown>;
  ownerId: string;
  nowMs?: number;
}): {
  updatedPreset: Record<string, unknown>;
  updatedInstance: Record<string, unknown>;
};
