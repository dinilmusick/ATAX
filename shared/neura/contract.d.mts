export type NeuraNodeCategory = 'neura';
export type NeuraBrainContextNodeKind = 'neura_brain_context';
export type NeuraModelRankNodeKind = 'neura_model_rank';
export type NeuraLlmInferenceNodeKind = 'neura_llm_inference';
export type NeuraIntelligenceNodeKind = 'neura_intelligence';

export type NeuraWorkflowNodeKind =
  | NeuraBrainContextNodeKind
  | NeuraModelRankNodeKind
  | NeuraLlmInferenceNodeKind
  | NeuraIntelligenceNodeKind;

export type NeuraBrainContextOperation =
  | 'select_brain'
  | 'get_context'
  | 'viewport'
  | 'search_memory'
  | 'store_memory';

export type NeuraModelRankOperation =
  | 'rank_models'
  | 'select_model'
  | 'list_models'
  | 'list_providers';

export type NeuraLlmInferenceOperation = 'infer';
export type NeuraIntelligenceOperation = 'compose' | 'delegated_prompt';

export type NeuraBrainSelectionMode = 'explicit' | 'policy';
export type NeuraModelSelectionMode = 'explicit' | 'policy' | 'upstream_selection';
export type NeuraScoreDimension = 'reasoning' | 'planning' | 'tool_use' | 'context' | 'execution';

export interface NeuraIntelligenceSpec {
  minimum?: number;
  tolerance?: number;
  maxCostPerCall?: number;
  dimensions?: Partial<Record<NeuraScoreDimension, number>>;
  weights?: Partial<Record<NeuraScoreDimension, number>>;
  domainTags?: string[];
  requiredCapabilities?: string[];
}

export interface NeuraPermissionPolicy {
  readonly scope: 'atax:read' | 'atax:write';
  readonly requiresOwnerPrincipal: boolean;
  readonly invokesInference: boolean;
  readonly mutatesState: boolean;
  readonly backingApis: readonly string[];
}

export interface NeuraValidationResult {
  valid: boolean;
  errors: string[];
  code: string | null;
}

export interface NeuraPortCompatibilityResult {
  compatible: boolean;
  warning: string | null;
}

export interface NeuraBoundedTextResult {
  text: string;
  truncated: boolean;
  redacted: boolean;
  charCount: number;
  originalCharCount: number;
}

export interface NeuraObservabilityEnvelope {
  readonly category: NeuraNodeCategory;
  readonly nodeId: string | null;
  readonly nodeKind: NeuraWorkflowNodeKind;
  readonly operation: string;
  readonly durationMs: number;
  readonly selectionMode: string | null;
  readonly selectionSource: string | null;
  readonly invokesInference: boolean;
  readonly redacted: boolean;
  readonly truncated: boolean;
  readonly tokenUsage?: { inputTokens: number | null; outputTokens: number | null };
  readonly failoverChain?: string[];
  readonly stageTimings?: Record<string, number>;
  readonly traceId?: string;
}

export declare const NEURA_NODE_CATEGORY: NeuraNodeCategory;
export declare const NEURA_BRAIN_CONTEXT_NODE_KIND: NeuraBrainContextNodeKind;
export declare const NEURA_MODEL_RANK_NODE_KIND: NeuraModelRankNodeKind;
export declare const NEURA_LLM_INFERENCE_NODE_KIND: NeuraLlmInferenceNodeKind;
export declare const NEURA_INTELLIGENCE_NODE_KIND: NeuraIntelligenceNodeKind;
export declare const NEURA_WORKFLOW_NODE_KINDS: readonly NeuraWorkflowNodeKind[];
export declare const NEURA_BRAIN_CONTEXT_OPERATIONS: readonly NeuraBrainContextOperation[];
export declare const NEURA_MODEL_RANK_OPERATIONS: readonly NeuraModelRankOperation[];
export declare const NEURA_LLM_INFERENCE_OPERATIONS: readonly NeuraLlmInferenceOperation[];
export declare const NEURA_INTELLIGENCE_OPERATIONS: readonly NeuraIntelligenceOperation[];
export declare const NEURA_BRAIN_SELECTION_MODES: readonly NeuraBrainSelectionMode[];
export declare const NEURA_MODEL_SELECTION_MODES: readonly NeuraModelSelectionMode[];
export declare const NEURA_SCORE_DIMENSIONS: readonly NeuraScoreDimension[];
export declare const NEURA_LIMITS: Readonly<Record<string, number>>;
export declare const NEURA_ERROR_CODES: Readonly<Record<string, string>>;
export declare const NEURA_NODE_PERMISSIONS: Readonly<Record<string, NeuraPermissionPolicy>>;
export declare const NEURA_CROSS_MODULE_INPUT_TYPES: readonly string[];
export declare const NEURA_NODE_PORT_COMPATIBILITY: Readonly<Record<NeuraWorkflowNodeKind, {
  readonly category: NeuraNodeCategory;
  readonly emits: readonly string[];
  readonly accepts: readonly string[];
}>>;
export declare const NEURA_NODE_CATALOG: readonly Readonly<Record<string, unknown>>[];

export declare function isNeuraNodeKind(kind: unknown): kind is NeuraWorkflowNodeKind;
export declare function getNeuraOperationPermission(kind: string, operation: string): NeuraPermissionPolicy | null;
export declare function validateNeuraBrainContextNode(node: unknown): NeuraValidationResult;
export declare function validateNeuraModelRankNode(node: unknown): NeuraValidationResult;
export declare function validateNeuraLlmInferenceNode(node: unknown): NeuraValidationResult;
export declare function validateNeuraIntelligenceNode(node: unknown): NeuraValidationResult;
export declare function validateNeuraNode(node: unknown): NeuraValidationResult;
export declare function validateNeuraPortCompatibility(sourceNode: Record<string, unknown>, targetNode: Record<string, unknown>): NeuraPortCompatibilityResult;
export declare function boundNeuraText(text: unknown, maxChars?: number): NeuraBoundedTextResult;
export declare function createNeuraObservabilityEnvelope(fields?: Record<string, unknown>): NeuraObservabilityEnvelope;
