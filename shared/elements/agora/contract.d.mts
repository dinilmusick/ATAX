export type AgoraChannel = 'gmail' | 'atax_remote';
export type AgoraSideEffectClass = 'read' | 'write' | 'external_send' | 'destructive';

export type AgoraOperation =
  | 'gmail_profile_get'
  | 'gmail_labels_list'
  | 'gmail_messages_list'
  | 'gmail_message_get'
  | 'gmail_thread_get'
  | 'gmail_drafts_list'
  | 'gmail_draft_create'
  | 'gmail_message_send'
  | 'gmail_message_modify'
  | 'gmail_message_delete'
  | 'remote_messages_list'
  | 'remote_message_send'
  | 'remote_chat_groups_list'
  | 'remote_chat_group_create'
  | 'remote_chat_group_update'
  | 'remote_chat_group_delete'
  | 'remote_chat_mentions_list'
  | 'remote_message_poll_vote'
  | 'remote_message_questionnaire_submit';

export interface AgoraOperationSpec {
  readonly operation: AgoraOperation;
  readonly channel: AgoraChannel;
  readonly underlyingTool: string;
  readonly sideEffect: AgoraSideEffectClass;
  readonly requiredScope: 'atax:read' | 'atax:write';
  readonly confirmationRequired: boolean | 'conditional_permanent';
  readonly supportsIdempotency: boolean;
  readonly accountRouting: 'gmail_unified_alias' | 'remote_channel' | 'remote_workspace';
  readonly description: string;
  readonly requiredParams: readonly string[];
  readonly optionalParams: readonly string[];
  readonly bounds: Readonly<Record<string, { readonly min: number; readonly max: number }>>;
}

export interface AgoraConfirmationPolicy {
  required: boolean;
  reason: string | null;
  requiresPermanentDeleteFlag: boolean;
}

export interface AgoraWorkflowNode {
  id: string;
  kind?: 'agora_message';
  operation: AgoraOperation;
  channel?: AgoraChannel;
  account?: string;
  workerId?: string;
  groupId?: string;
  channelId?: string;
  params?: Record<string, unknown>;
  idempotencyKey?: string;
  confirmed?: boolean;
  consumeUpstream?: boolean;
  inputBinding?: string | Record<string, string>;
  fromUpstream?: boolean;
  metadata?: Record<string, unknown>;
}

export interface AgoraValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  operationSpec: AgoraOperationSpec | null;
  confirmationPolicy: AgoraConfirmationPolicy | null;
}

export interface AgoraSideEffectDecision {
  allowed: boolean;
  status: 'allowed' | 'blocked';
  code: string | null;
  reason: string | null;
  confirmationRequired: boolean;
  sideEffect: AgoraSideEffectClass | 'unknown';
}

export declare const AGORA_MODULE_CATEGORY = 'agora';
export declare const AGORA_NODE_KIND = 'agora_message';
export declare const AGORA_CONTRACT_VERSION = '3.0.0';
export declare const AGORA_CHANNELS: readonly AgoraChannel[];
export declare const AGORA_SIDE_EFFECT_CLASSES: readonly AgoraSideEffectClass[];
export declare const AGORA_BOUNDS: Readonly<{
  MAX_GMAIL_LIST_RESULTS: number;
  DEFAULT_GMAIL_LIST_RESULTS: number;
  MAX_GMAIL_BODY_CHARS: number;
  DEFAULT_GMAIL_BODY_CHARS: number;
  MAX_REMOTE_MESSAGES_LIMIT: number;
  DEFAULT_REMOTE_MESSAGES_LIMIT: number;
  MAX_REMOTE_GROUPS_LIMIT: number;
  DEFAULT_REMOTE_GROUPS_LIMIT: number;
  MAX_REMOTE_MENTIONS_LIMIT: number;
  DEFAULT_REMOTE_MENTIONS_LIMIT: number;
  MAX_REMOTE_BODY_CHARS: number;
  MAX_OUTPUT_CHARS: number;
  MAX_IDEMPOTENCY_KEY_CHARS: number;
}>;
export declare const AGORA_OPERATION_CATALOG: Readonly<Record<AgoraOperation, AgoraOperationSpec>>;
export declare const AGORA_NODE_OPERATIONS: readonly AgoraOperation[];
export declare const AGORA_COMPATIBLE_INPUT_TYPES: readonly string[];
export declare const AGORA_PORT_COMPATIBILITY: Readonly<{
  emits: readonly string[];
  accepts: readonly string[];
}>;

export declare function getAgoraOperationSpec(operation: unknown): AgoraOperationSpec | null;
export declare function isAgoraConfirmationRequired(
  operation: unknown,
  params?: Record<string, unknown>,
): AgoraConfirmationPolicy;
export declare function detectEmbeddedSecrets(value: unknown, path?: string, findings?: string[]): string[];
export declare function validateAgoraNode(node: unknown): AgoraValidationResult;
export declare function evaluateAgoraSideEffectPolicy(
  node: AgoraWorkflowNode,
  options?: { confirmed?: boolean; runtimeParams?: Record<string, unknown> },
): AgoraSideEffectDecision;
export declare function normalizeAgoraFromNeuraInput(
  upstreamInput: unknown,
  operation: unknown,
): Record<string, unknown>;
export declare function boundAgoraOutput<T>(value: T, options?: { maxChars?: number }): T;
