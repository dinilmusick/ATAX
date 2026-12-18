export interface TerraWorkflowOperationSpec {
  readonly operation: string;
  readonly toolName: string | null;
  readonly httpMethod: string;
  readonly httpPath: string;
  readonly burrowAction: string | null;
  readonly mutating: boolean;
  readonly requiresBurrowRef: boolean;
  readonly emits: readonly string[];
  readonly accepts: readonly string[];
  readonly description: string;
}

export interface TerraWorkflowNodeValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  normalizedNode: Record<string, unknown> | null;
}

export declare const TERRA_WORKFLOW_EXTENSION_VERSION: '3.0.0';
export declare const TERRA_WORKFLOW_OPERATION_SPECS: Readonly<Record<string, TerraWorkflowOperationSpec>>;
export declare const TERRA_WORKFLOW_PORTS: Readonly<{
  emits: readonly string[];
  accepts: readonly string[];
  compatibleInputTypes: readonly string[];
}>;

export declare function hasForbiddenTerraCredentials(value: unknown): boolean;
export declare function checkTerraInputCompatibility(
  sourceNode: Record<string, unknown> | null | undefined,
  targetNode: Record<string, unknown> | null | undefined
): { compatible: boolean; warning: string | null };
export declare function validateTerraWorkflowNode(node: Record<string, unknown>): TerraWorkflowNodeValidationResult;
export declare function executeTerraWorkflowNode(args: {
  node: Record<string, unknown>;
  nodeInput?: Record<string, unknown>;
  principal?: Record<string, unknown> | null;
  context?: Record<string, unknown> | null;
  terraBurrowExecutor?: ((payload: Record<string, unknown>) => Promise<Record<string, unknown>>) | null;
  invokeTool?: ((toolName: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>) | null;
  redactSecrets?: <T>(value: T) => T;
}): Promise<Record<string, unknown>>;

export declare const TERRA_WORKFLOW_NODE_EXTENSION: Readonly<{
  contractVersion: '3.0.0';
  moduleId: 'terra';
  category: 'terra';
  displayName: 'Terra';
  unitName: 'Burrow';
  nodeKind: 'terra_burrow';
  categories: readonly string[];
  operations: readonly string[];
  burrowActions: readonly string[];
  linkModes: readonly string[];
  operationSpecs: Readonly<Record<string, TerraWorkflowOperationSpec>>;
  ports: Readonly<{
    emits: readonly string[];
    accepts: readonly string[];
    compatibleInputTypes: readonly string[];
  }>;
  checkInputCompatibility: typeof checkTerraInputCompatibility;
  validateNode: typeof validateTerraWorkflowNode;
  executeNode: typeof executeTerraWorkflowNode;
}>;
