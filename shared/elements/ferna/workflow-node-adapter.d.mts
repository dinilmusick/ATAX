export interface FernaWorkflowOperationSpec {
  readonly operation: string;
  readonly toolName: string | null;
  readonly httpMethod: string;
  readonly httpPath: string;
  readonly mutating: boolean;
  readonly requiresFurnaceRef: boolean;
  readonly emits: readonly string[];
  readonly accepts: readonly string[];
  readonly description: string;
}

export interface FernaWorkflowNodeValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  normalizedNode: Record<string, unknown> | null;
}

export declare const FERNA_WORKFLOW_EXTENSION_VERSION: '3.0.0';
export declare const FERNA_WORKFLOW_OPERATION_SPECS: Readonly<Record<string, FernaWorkflowOperationSpec>>;
export declare const FERNA_WORKFLOW_PORTS: Readonly<{
  emits: readonly string[];
  accepts: readonly string[];
  compatibleInputTypes: readonly string[];
}>;

export declare function hasForbiddenFernaCredentials(value: unknown): boolean;
export declare function checkFernaInputCompatibility(
  sourceNode: Record<string, unknown> | null | undefined,
  targetNode: Record<string, unknown> | null | undefined
): { compatible: boolean; warning: string | null };
export declare function validateFernaWorkflowNode(node: Record<string, unknown>): FernaWorkflowNodeValidationResult;
export declare function executeFernaWorkflowNode(args: {
  node: Record<string, unknown>;
  nodeInput?: Record<string, unknown>;
  principal?: Record<string, unknown> | null;
  context?: Record<string, unknown> | null;
  fernaFurnaceExecutor?: ((payload: Record<string, unknown>) => Promise<Record<string, unknown>>) | null;
  invokeTool?: ((toolName: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>) | null;
  redactSecrets?: <T>(value: T) => T;
}): Promise<Record<string, unknown>>;

export declare const FERNA_WORKFLOW_NODE_EXTENSION: Readonly<{
  contractVersion: '3.0.0';
  moduleId: 'ferna';
  category: 'ferna';
  displayName: 'Ferna';
  unitName: 'Furnace';
  nodeKind: 'ferna_furnace';
  categories: readonly string[];
  operations: readonly string[];
  operationSpecs: Readonly<Record<string, FernaWorkflowOperationSpec>>;
  ports: Readonly<{
    emits: readonly string[];
    accepts: readonly string[];
    compatibleInputTypes: readonly string[];
  }>;
  policy: Readonly<Record<string, unknown>>;
  checkInputCompatibility: typeof checkFernaInputCompatibility;
  validateNode: typeof validateFernaWorkflowNode;
  executeNode: typeof executeFernaWorkflowNode;
}>;
