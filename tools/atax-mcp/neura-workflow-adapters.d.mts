import type {
  NeuraNodeCategory,
  NeuraWorkflowNodeKind,
  NeuraValidationResult,
  NeuraPortCompatibilityResult,
} from '../../shared/neura/contract.d.mts';

export declare class NeuraWorkflowError extends Error {
  code: string;
  details?: unknown;
  constructor(code: string, message: string, details?: unknown);
}

export interface NeuraExecutionContext {
  input?: Record<string, unknown>;
  principal?: Record<string, unknown> | null;
  env?: Record<string, unknown>;
  db?: { rpc?: (name: string, params?: Record<string, unknown>) => Promise<unknown> } | null;
  fetcher?: typeof fetch;
  now?: number;
  traceId?: string | null;
  deps?: Record<string, unknown>;
}

export interface NeuraCrossModuleContextBundle {
  items: Record<string, unknown>[];
  serialized: string;
  redacted: boolean;
  truncated: boolean;
  modules: string[];
}

export declare function normalizeCrossModuleContextInput(
  rawInput: unknown,
  maxChars?: number,
): NeuraCrossModuleContextBundle;

export declare function executeNeuraBrainContextNode(
  node: Record<string, unknown>,
  ctx?: NeuraExecutionContext,
): Promise<Record<string, unknown>>;

export declare function executeNeuraModelRankNode(
  node: Record<string, unknown>,
  ctx?: NeuraExecutionContext,
): Promise<Record<string, unknown>>;

export declare function executeNeuraLlmInferenceNode(
  node: Record<string, unknown>,
  ctx?: NeuraExecutionContext,
): Promise<Record<string, unknown>>;

export declare function executeNeuraIntelligenceNode(
  node: Record<string, unknown>,
  ctx?: NeuraExecutionContext,
): Promise<Record<string, unknown>>;

export declare function executeNeuraWorkflowNode(
  node: Record<string, unknown>,
  ctx?: NeuraExecutionContext,
): Promise<Record<string, unknown>>;

export interface NeuraWorkflowNodeRegistry {
  readonly category: NeuraNodeCategory;
  readonly nodeKinds: readonly NeuraWorkflowNodeKind[];
  readonly validateNode: (node: unknown) => NeuraValidationResult;
  readonly validatePortCompatibility: (
    sourceNode: Record<string, unknown>,
    targetNode: Record<string, unknown>,
  ) => NeuraPortCompatibilityResult;
  readonly executeNode: (
    node: Record<string, unknown>,
    ctx?: NeuraExecutionContext,
  ) => Promise<Record<string, unknown>>;
  readonly adapters: Readonly<Record<NeuraWorkflowNodeKind, (
    node: Record<string, unknown>,
    ctx?: NeuraExecutionContext,
  ) => Promise<Record<string, unknown>>>>;
}

export declare function createNeuraWorkflowNodeRegistry(
  defaultDeps?: Record<string, unknown>,
): NeuraWorkflowNodeRegistry;
