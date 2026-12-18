export interface HydraWorkflowOperationSpec {
  readonly operation: string;
  readonly toolName: string;
  readonly httpMethod: string;
  readonly httpPath: string;
  readonly mutating: boolean;
  readonly requiresConfirmation: boolean;
  readonly requiredAnyFields: readonly string[];
  readonly emits: readonly string[];
  readonly description: string;
}

export interface HydraWorkflowNodeValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  normalizedNode: Record<string, unknown> | null;
}

export interface HydraAssetHandle {
  kind: 'hydra_asset';
  driveId: string;
  assetId: string | null;
  logicalPath: string | null;
  shardId: string | null;
  shardCategory: string;
  assetKind: string | null;
  tags: string[];
  primaryUrl: string | null;
  mirrorUrl: string | null;
  contentText: string | null;
  protected: boolean | null;
  autoMirrorBackup: boolean;
}

export declare const HYDRA_WORKFLOW_EXTENSION_VERSION: '3.0.0';
export declare const HYDRA_WORKFLOW_OPERATION_SPECS: Readonly<Record<string, HydraWorkflowOperationSpec>>;
export declare const HYDRA_WORKFLOW_PORTS: Readonly<{
  emits: readonly string[];
  accepts: readonly string[];
}>;

export declare function resolveHydraEmittedPortTypes(node?: Record<string, unknown>): string[];
export declare function validateHydraWorkflowNode(node: Record<string, unknown>): HydraWorkflowNodeValidationResult;
export declare function buildHydraAssetHandle(
  rawResult: Record<string, unknown> | null | undefined,
  payload: Record<string, unknown>
): HydraAssetHandle;
export declare function executeHydraWorkflowNode(args: {
  node: Record<string, unknown>;
  nodeInput?: Record<string, unknown>;
  principal?: Record<string, unknown> | null;
  context?: Record<string, unknown> | null;
  hydraDriveExecutor?: ((payload: Record<string, unknown>) => Promise<Record<string, unknown>>) | null;
  invokeTool?: ((toolName: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>) | null;
  redactSecrets?: <T>(value: T) => T;
}): Promise<Record<string, unknown>>;

export declare const HYDRA_WORKFLOW_NODE_EXTENSION: Readonly<{
  contractVersion: '3.0.0';
  moduleId: 'hydra';
  category: 'hydra';
  displayName: 'Hydra';
  unitName: 'Hydrive';
  nodeKind: 'hydra_drive';
  categories: readonly string[];
  operations: readonly string[];
  operationSpecs: Readonly<Record<string, HydraWorkflowOperationSpec>>;
  ports: Readonly<{ emits: readonly string[]; accepts: readonly string[] }>;
  invariants: Readonly<Record<string, unknown>>;
  resolveEmittedPortTypes: typeof resolveHydraEmittedPortTypes;
  validateNode: typeof validateHydraWorkflowNode;
  executeNode: typeof executeHydraWorkflowNode;
}>;
