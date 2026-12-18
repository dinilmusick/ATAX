/**
 * shared/elements/agora/contract.mjs
 *
 * Canonical contract for the Agora Messaging & Collaboration Workflow Node Category (ATAX 3.0).
 *
 * Every operation in this contract maps 1:1 to a real, implemented messaging or collaboration
 * operation in the ATAX repository:
 *   - Gmail provider tools (`tools/atax-mcp/gmail-tools.mjs`)
 *   - ATAX Remote messaging, group chat, mentions, polls, and questionnaires
 *     (`tools/atax-mcp/local-worker-tools.mjs`, `remote-control-store.mjs`, `remote-messaging-llm.mjs`)
 *
 * Guardrails:
 *   - Never invent unsupported messaging operations.
 *   - Never embed raw credentials or tokens inside workflow node definitions.
 *   - Never silently perform externally visible sends or destructive deletions merely because
 *     a workflow was composed or validated; explicit confirmation is mandatory where required.
 *   - Preserve account routing, scope authorization, mention authorization, idempotency,
 *     bounded outputs, and auditability.
 */

export const AGORA_MODULE_CATEGORY = 'agora';
export const AGORA_NODE_KIND = 'agora_message';
export const AGORA_CONTRACT_VERSION = '3.0.0';

export const AGORA_CHANNELS = Object.freeze(['gmail', 'atax_remote']);

export const AGORA_SIDE_EFFECT_CLASSES = Object.freeze([
  'read',
  'write',
  'external_send',
  'destructive',
]);

export const AGORA_BOUNDS = Object.freeze({
  MAX_GMAIL_LIST_RESULTS: 100,
  DEFAULT_GMAIL_LIST_RESULTS: 20,
  MAX_GMAIL_BODY_CHARS: 65536,
  DEFAULT_GMAIL_BODY_CHARS: 32768,
  MAX_REMOTE_MESSAGES_LIMIT: 200,
  DEFAULT_REMOTE_MESSAGES_LIMIT: 50,
  MAX_REMOTE_GROUPS_LIMIT: 200,
  DEFAULT_REMOTE_GROUPS_LIMIT: 100,
  MAX_REMOTE_MENTIONS_LIMIT: 250,
  DEFAULT_REMOTE_MENTIONS_LIMIT: 120,
  MAX_REMOTE_BODY_CHARS: 20000,
  MAX_OUTPUT_CHARS: 32768,
  MAX_IDEMPOTENCY_KEY_CHARS: 128,
});

const ACCOUNT_ALIAS_RE = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const REMOTE_CHANNEL_ID_RE = /^[A-Za-z0-9._-]{2,80}$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:/-]{4,128}$/;

const SECRET_KEY_RE = /(token|secret|password|passwd|api[_-]?key|authorization|bearer|credential|private[_-]?key|cookie)/i;
const SECRET_VALUE_PATTERNS = Object.freeze([
  /\bya29\.[A-Za-z0-9._-]{10,}\b/,
  /\b1\/\/[A-Za-z0-9._-]{10,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{12,}\b/i,
  /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----/,
]);

function freezeSpec(spec) {
  return Object.freeze({
    ...spec,
    requiredParams: Object.freeze([...(spec.requiredParams || [])]),
    optionalParams: Object.freeze([...(spec.optionalParams || [])]),
    bounds: Object.freeze({ ...(spec.bounds || {}) }),
  });
}

/**
 * Exhaustive catalog of real Agora operations backed by existing ATAX implementations.
 * Each entry binds directly to its underlying tool name so adapters delegate without duplicating logic.
 */
export const AGORA_OPERATION_CATALOG = Object.freeze({
  // ── Gmail (tools/atax-mcp/gmail-tools.mjs) ──────────────────────────────────
  gmail_profile_get: freezeSpec({
    operation: 'gmail_profile_get',
    channel: 'gmail',
    underlyingTool: 'atax_gmail_profile_get',
    sideEffect: 'read',
    requiredScope: 'atax:read',
    confirmationRequired: false,
    supportsIdempotency: false,
    accountRouting: 'gmail_unified_alias',
    description: 'Read authenticated Gmail mailbox profile (email address, message/thread counts, historyId).',
    requiredParams: [],
    optionalParams: ['account'],
    bounds: {},
  }),
  gmail_labels_list: freezeSpec({
    operation: 'gmail_labels_list',
    channel: 'gmail',
    underlyingTool: 'atax_gmail_labels_list',
    sideEffect: 'read',
    requiredScope: 'atax:read',
    confirmationRequired: false,
    supportsIdempotency: false,
    accountRouting: 'gmail_unified_alias',
    description: 'List system and user labels in the routed Gmail mailbox.',
    requiredParams: [],
    optionalParams: ['account'],
    bounds: {},
  }),
  gmail_messages_list: freezeSpec({
    operation: 'gmail_messages_list',
    channel: 'gmail',
    underlyingTool: 'atax_gmail_messages_list',
    sideEffect: 'read',
    requiredScope: 'atax:read',
    confirmationRequired: false,
    supportsIdempotency: false,
    accountRouting: 'gmail_unified_alias',
    description: 'Search or list Gmail messages using Gmail query syntax with bounded header metadata.',
    requiredParams: [],
    optionalParams: ['account', 'q', 'label_ids', 'max_results', 'page_token', 'include_spam_trash'],
    bounds: { max_results: { min: 1, max: AGORA_BOUNDS.MAX_GMAIL_LIST_RESULTS } },
  }),
  gmail_message_get: freezeSpec({
    operation: 'gmail_message_get',
    channel: 'gmail',
    underlyingTool: 'atax_gmail_message_get',
    sideEffect: 'read',
    requiredScope: 'atax:read',
    confirmationRequired: false,
    supportsIdempotency: false,
    accountRouting: 'gmail_unified_alias',
    description: 'Fetch a single Gmail message with decoded headers, body, and attachment metadata.',
    requiredParams: ['message_id'],
    optionalParams: ['account', 'max_body_chars'],
    bounds: { max_body_chars: { min: 256, max: AGORA_BOUNDS.MAX_GMAIL_BODY_CHARS } },
  }),
  gmail_thread_get: freezeSpec({
    operation: 'gmail_thread_get',
    channel: 'gmail',
    underlyingTool: 'atax_gmail_thread_get',
    sideEffect: 'read',
    requiredScope: 'atax:read',
    confirmationRequired: false,
    supportsIdempotency: false,
    accountRouting: 'gmail_unified_alias',
    description: 'Fetch a Gmail conversation thread (bounded up to 50 messages).',
    requiredParams: ['thread_id'],
    optionalParams: ['account', 'max_body_chars'],
    bounds: { max_body_chars: { min: 256, max: AGORA_BOUNDS.MAX_GMAIL_BODY_CHARS } },
  }),
  gmail_drafts_list: freezeSpec({
    operation: 'gmail_drafts_list',
    channel: 'gmail',
    underlyingTool: 'atax_gmail_drafts_list',
    sideEffect: 'read',
    requiredScope: 'atax:read',
    confirmationRequired: false,
    supportsIdempotency: false,
    accountRouting: 'gmail_unified_alias',
    description: 'List Gmail drafts in the routed mailbox.',
    requiredParams: [],
    optionalParams: ['account', 'q', 'max_results', 'page_token'],
    bounds: { max_results: { min: 1, max: AGORA_BOUNDS.MAX_GMAIL_LIST_RESULTS } },
  }),
  gmail_draft_create: freezeSpec({
    operation: 'gmail_draft_create',
    channel: 'gmail',
    underlyingTool: 'atax_gmail_draft_create',
    sideEffect: 'write',
    requiredScope: 'atax:write',
    confirmationRequired: false,
    supportsIdempotency: true,
    accountRouting: 'gmail_unified_alias',
    description: 'Create an unsent Gmail draft (safe staging step without external transmission).',
    requiredParams: ['to', 'subject'],
    optionalParams: ['account', 'cc', 'bcc', 'body_text', 'body_html', 'reply_to', 'in_reply_to', 'references', 'thread_id'],
    bounds: {},
  }),
  gmail_message_send: freezeSpec({
    operation: 'gmail_message_send',
    channel: 'gmail',
    underlyingTool: 'atax_gmail_message_send',
    sideEffect: 'external_send',
    requiredScope: 'atax:write',
    confirmationRequired: true,
    supportsIdempotency: true,
    accountRouting: 'gmail_unified_alias',
    description: 'Send an email directly or transmit an existing Gmail draft. Externally visible side effect; requires explicit confirmation.',
    requiredParams: [],
    optionalParams: ['account', 'draft_id', 'to', 'cc', 'bcc', 'subject', 'body_text', 'body_html', 'reply_to', 'in_reply_to', 'references', 'thread_id'],
    bounds: {},
  }),
  gmail_message_modify: freezeSpec({
    operation: 'gmail_message_modify',
    channel: 'gmail',
    underlyingTool: 'atax_gmail_message_modify',
    sideEffect: 'write',
    requiredScope: 'atax:write',
    confirmationRequired: false,
    supportsIdempotency: true,
    accountRouting: 'gmail_unified_alias',
    description: 'Add or remove Gmail labels on a message (reversible mailbox state change).',
    requiredParams: ['message_id'],
    optionalParams: ['account', 'add_label_ids', 'remove_label_ids'],
    bounds: {},
  }),
  gmail_message_delete: freezeSpec({
    operation: 'gmail_message_delete',
    channel: 'gmail',
    underlyingTool: 'atax_gmail_message_delete',
    sideEffect: 'destructive',
    requiredScope: 'atax:write',
    confirmationRequired: 'conditional_permanent',
    supportsIdempotency: true,
    accountRouting: 'gmail_unified_alias',
    description: 'Trash, untrash, or permanently delete a Gmail message. Permanent deletion requires explicit confirmation and confirm_permanent_delete=true.',
    requiredParams: ['message_id'],
    optionalParams: ['account', 'action', 'confirm_permanent_delete'],
    bounds: {},
  }),

  // ── ATAX Remote Messaging & Group Chat (tools/atax-mcp/local-worker-tools.mjs) ──
  remote_messages_list: freezeSpec({
    operation: 'remote_messages_list',
    channel: 'atax_remote',
    underlyingTool: 'atax_compute_remote_messages_list',
    sideEffect: 'read',
    requiredScope: 'atax:read',
    confirmationRequired: false,
    supportsIdempotency: false,
    accountRouting: 'remote_channel',
    description: 'List recent ATAX Remote direct or group chat messages (30-day rolling retention).',
    requiredParams: [],
    optionalParams: ['workerId', 'groupId', 'channelId', 'limit', 'since'],
    bounds: { limit: { min: 1, max: AGORA_BOUNDS.MAX_REMOTE_MESSAGES_LIMIT } },
  }),
  remote_message_send: freezeSpec({
    operation: 'remote_message_send',
    channel: 'atax_remote',
    underlyingTool: 'atax_compute_remote_message_send',
    sideEffect: 'external_send',
    requiredScope: 'atax:write',
    confirmationRequired: true,
    supportsIdempotency: true,
    accountRouting: 'remote_channel',
    description: 'Send a message to an ATAX Remote device thread or group chat channel with optional polls, questionnaires, or mentions. Requires explicit confirmation.',
    requiredParams: [],
    optionalParams: [
      'workerId',
      'groupId',
      'channelId',
      'body',
      'text',
      'contentFormat',
      'senderName',
      'replyToMessageId',
      'anchorMessageId',
      'polls',
      'questionnaires',
      'mentionedEntities',
      'mentionModelId',
      'mentionProviderId',
      'invokeModel',
    ],
    bounds: {},
  }),
  remote_chat_groups_list: freezeSpec({
    operation: 'remote_chat_groups_list',
    channel: 'atax_remote',
    underlyingTool: 'atax_compute_remote_chat_groups_list',
    sideEffect: 'read',
    requiredScope: 'atax:read',
    confirmationRequired: false,
    supportsIdempotency: false,
    accountRouting: 'remote_workspace',
    description: 'List ATAX Remote collaboration group chat channels.',
    requiredParams: [],
    optionalParams: ['limit'],
    bounds: { limit: { min: 1, max: AGORA_BOUNDS.MAX_REMOTE_GROUPS_LIMIT } },
  }),
  remote_chat_group_create: freezeSpec({
    operation: 'remote_chat_group_create',
    channel: 'atax_remote',
    underlyingTool: 'atax_compute_remote_chat_group_create',
    sideEffect: 'write',
    requiredScope: 'atax:write',
    confirmationRequired: false,
    supportsIdempotency: true,
    accountRouting: 'remote_workspace',
    description: 'Create an ATAX Remote group chat channel for multi-device/agent collaboration.',
    requiredParams: ['name'],
    optionalParams: ['description', 'topic', 'memberWorkerIds', 'groupId'],
    bounds: {},
  }),
  remote_chat_group_update: freezeSpec({
    operation: 'remote_chat_group_update',
    channel: 'atax_remote',
    underlyingTool: 'atax_compute_remote_chat_group_update',
    sideEffect: 'write',
    requiredScope: 'atax:write',
    confirmationRequired: false,
    supportsIdempotency: true,
    accountRouting: 'remote_channel',
    description: 'Update metadata or membership of an existing ATAX Remote group chat channel.',
    requiredParams: [],
    optionalParams: ['groupId', 'channelId', 'name', 'description', 'topic', 'memberWorkerIds'],
    bounds: {},
  }),
  remote_chat_group_delete: freezeSpec({
    operation: 'remote_chat_group_delete',
    channel: 'atax_remote',
    underlyingTool: 'atax_compute_remote_chat_group_delete',
    sideEffect: 'destructive',
    requiredScope: 'atax:write',
    confirmationRequired: true,
    supportsIdempotency: true,
    accountRouting: 'remote_channel',
    description: 'Delete an ATAX Remote group chat channel. Destructive side effect; requires explicit confirmation.',
    requiredParams: [],
    optionalParams: ['groupId', 'channelId'],
    bounds: {},
  }),
  remote_chat_mentions_list: freezeSpec({
    operation: 'remote_chat_mentions_list',
    channel: 'atax_remote',
    underlyingTool: 'atax_compute_remote_chat_mentions_list',
    sideEffect: 'read',
    requiredScope: 'atax:read',
    confirmationRequired: false,
    supportsIdempotency: false,
    accountRouting: 'remote_workspace',
    description: 'List mentionable @model and workspace entities available for scoped collaboration mentions.',
    requiredParams: [],
    optionalParams: ['q', 'limit'],
    bounds: { limit: { min: 1, max: AGORA_BOUNDS.MAX_REMOTE_MENTIONS_LIMIT } },
  }),
  remote_message_poll_vote: freezeSpec({
    operation: 'remote_message_poll_vote',
    channel: 'atax_remote',
    underlyingTool: 'atax_compute_remote_message_poll_vote',
    sideEffect: 'write',
    requiredScope: 'atax:write',
    confirmationRequired: false,
    supportsIdempotency: true,
    accountRouting: 'remote_channel',
    description: 'Cast or toggle a vote on a poll embedded in an ATAX Remote chat message.',
    requiredParams: ['messageId', 'pollId', 'optionId'],
    optionalParams: ['workerId', 'groupId', 'channelId', 'voterId', 'voterName'],
    bounds: {},
  }),
  remote_message_questionnaire_submit: freezeSpec({
    operation: 'remote_message_questionnaire_submit',
    channel: 'atax_remote',
    underlyingTool: 'atax_compute_remote_message_questionnaire_submit',
    sideEffect: 'write',
    requiredScope: 'atax:write',
    confirmationRequired: false,
    supportsIdempotency: true,
    accountRouting: 'remote_channel',
    description: 'Submit or update structured answers to a questionnaire embedded in an ATAX Remote message.',
    requiredParams: ['messageId', 'questionnaireId', 'answers'],
    optionalParams: ['workerId', 'groupId', 'channelId', 'respondentId', 'respondentName'],
    bounds: {},
  }),
});

export const AGORA_NODE_OPERATIONS = Object.freeze(Object.keys(AGORA_OPERATION_CATALOG));

export const AGORA_COMPATIBLE_INPUT_TYPES = Object.freeze([
  'intelligence_output',
  'neura_output',
  'brain_context',
  'llm_response',
  'hydra_asset',
  'furnace_output',
  'terra_deployment',
  'capability_output',
  'text',
  'structured_message',
]);

export const AGORA_PORT_COMPATIBILITY = Object.freeze({
  emits: Object.freeze([
    'agora_receipt',
    'agora_message',
    'agora_thread',
    'agora_draft',
    'agora_group',
    'agora_mentions',
    'structured_data',
  ]),
  accepts: AGORA_COMPATIBLE_INPUT_TYPES,
});

export function getAgoraOperationSpec(operation) {
  const key = String(operation || '').trim().toLowerCase();
  return AGORA_OPERATION_CATALOG[key] || null;
}

/**
 * Determine whether a given Agora operation + parameters requires explicit confirmation
 * before execution.
 */
export function isAgoraConfirmationRequired(operation, params = {}) {
  const spec = getAgoraOperationSpec(operation);
  if (!spec) {
    return {
      required: true,
      reason: `Unknown Agora operation "${operation}" cannot bypass confirmation.`,
      requiresPermanentDeleteFlag: false,
    };
  }
  if (spec.confirmationRequired === true) {
    return {
      required: true,
      reason:
        spec.sideEffect === 'external_send'
          ? `Operation "${spec.operation}" performs an externally visible message transmission and requires explicit confirmation.`
          : `Operation "${spec.operation}" performs a destructive collaboration change and requires explicit confirmation.`,
      requiresPermanentDeleteFlag: false,
    };
  }
  if (spec.confirmationRequired === 'conditional_permanent') {
    const action = String(params?.action || 'trash').trim().toLowerCase();
    if (action === 'delete') {
      return {
        required: true,
        reason: 'Permanent Gmail message deletion ("action: delete") is irreversible and requires explicit confirmation plus confirm_permanent_delete=true.',
        requiresPermanentDeleteFlag: true,
      };
    }
    return {
      required: false,
      reason: null,
      requiresPermanentDeleteFlag: false,
    };
  }
  return {
    required: false,
    reason: null,
    requiresPermanentDeleteFlag: false,
  };
}

/**
 * Recursively scan a node/param payload for raw embedded secrets or credentials.
 */
export function detectEmbeddedSecrets(value, path = '', findings = []) {
  if (value === null || value === undefined) return findings;
  if (typeof value === 'string') {
    for (const pattern of SECRET_VALUE_PATTERNS) {
      if (pattern.test(value)) {
        findings.push(path || 'value');
        break;
      }
    }
    return findings;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      detectEmbeddedSecrets(value[i], `${path}[${i}]`, findings);
    }
    return findings;
  }
  if (typeof value === 'object') {
    for (const [key, val] of Object.entries(value)) {
      const nextPath = path ? `${path}.${key}` : key;
      if (SECRET_KEY_RE.test(key) && typeof val === 'string' && val.trim().length > 0) {
        findings.push(nextPath);
        continue;
      }
      detectEmbeddedSecrets(val, nextPath, findings);
    }
  }
  return findings;
}

/**
 * Validate a typed Agora workflow node definition.
 * Validation is strictly side-effect-free and never executes or sends messages.
 */
export function validateAgoraNode(node) {
  const errors = [];
  const warnings = [];

  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return {
      valid: false,
      errors: ['Agora node must be an object.'],
      warnings,
      operationSpec: null,
      confirmationPolicy: null,
    };
  }

  const id = String(node.id || '').trim();
  if (!id) {
    errors.push('Agora node requires a non-empty id.');
  }

  if (node.kind !== undefined && node.kind !== AGORA_NODE_KIND) {
    errors.push(`Agora node "${id || 'unknown'}" has invalid kind "${node.kind}"; expected "${AGORA_NODE_KIND}".`);
  }

  const operation = String(node.operation || '').trim().toLowerCase();
  const spec = getAgoraOperationSpec(operation);
  if (!spec) {
    errors.push(
      `Agora node "${id || 'unknown'}" has unsupported operation "${node.operation || ''}". Supported operations: ${AGORA_NODE_OPERATIONS.join(', ')}.`,
    );
    return { valid: false, errors, warnings, operationSpec: null, confirmationPolicy: null };
  }

  if (node.channel !== undefined && String(node.channel).trim().toLowerCase() !== spec.channel) {
    errors.push(
      `Agora node "${id || 'unknown'}" channel "${node.channel}" does not match operation "${spec.operation}" (expected "${spec.channel}").`,
    );
  }

  const params = node.params && typeof node.params === 'object' && !Array.isArray(node.params)
    ? node.params
    : {};

  // Reject any attempt to disable confirmation via policy flags.
  if (node.allowUnconfirmedExternalSend === true || params.allowUnconfirmedExternalSend === true) {
    errors.push(`Agora node "${id || 'unknown'}" cannot set allowUnconfirmedExternalSend=true; external side-effect confirmation policy is mandatory.`);
  }
  if (node.confirmationRequired === false && spec.confirmationRequired === true) {
    errors.push(`Agora node "${id || 'unknown'}" cannot override confirmationRequired=false for "${spec.operation}".`);
  }

  // Secret hygiene check across node & params.
  const secretFindings = detectEmbeddedSecrets({
    account: node.account,
    params,
    metadata: node.metadata,
  });
  if (secretFindings.length > 0) {
    errors.push(
      `Agora node "${id || 'unknown'}" contains raw secret/credential material at: ${secretFindings.join(', ')}. Use Vault/unified account aliases instead.`,
    );
  }

  // Account alias validation for Gmail.
  const account = params.account ?? node.account;
  if (account !== undefined && account !== null && String(account).trim() !== '') {
    if (spec.channel !== 'gmail') {
      warnings.push(`Account alias "${account}" is ignored for non-Gmail operation "${spec.operation}".`);
    } else if (!ACCOUNT_ALIAS_RE.test(String(account).trim())) {
      errors.push(`Agora node "${id || 'unknown'}" has invalid Gmail account alias "${account}".`);
    }
  }

  // Channel / worker / group ID validation for ATAX Remote.
  if (spec.channel === 'atax_remote') {
    for (const field of ['workerId', 'groupId', 'channelId']) {
      const val = params[field] ?? node[field];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        if (!REMOTE_CHANNEL_ID_RE.test(String(val).trim())) {
          errors.push(`Agora node "${id || 'unknown'}" has invalid ${field} "${val}".`);
        }
      }
    }
  }

  // Idempotency key validation.
  const idempotencyKey = node.idempotencyKey ?? params.idempotencyKey;
  if (idempotencyKey !== undefined && idempotencyKey !== null && String(idempotencyKey).trim() !== '') {
    if (!IDEMPOTENCY_KEY_RE.test(String(idempotencyKey).trim())) {
      errors.push(`Agora node "${id || 'unknown'}" has invalid idempotencyKey; must be 4-128 chars of [A-Za-z0-9._:/-].`);
    }
  }

  // Bounds validation.
  for (const [boundField, range] of Object.entries(spec.bounds)) {
    const raw = params[boundField];
    if (raw !== undefined && raw !== null) {
      const num = Number(raw);
      if (!Number.isInteger(num) || num < range.min || num > range.max) {
        errors.push(
          `Agora node "${id || 'unknown'}" parameter "${boundField}" must be an integer between ${range.min} and ${range.max}.`,
        );
      }
    }
  }

  // Static required parameter validation (skipped for fields explicitly marked as upstream-bound).
  const hasDynamicUpstream = Boolean(node.consumeUpstream || node.inputBinding || node.fromUpstream);
  for (const reqField of spec.requiredParams) {
    const val = params[reqField];
    const isMissing =
      val === undefined ||
      val === null ||
      (typeof val === 'string' && val.trim() === '') ||
      (Array.isArray(val) && val.length === 0);
    if (isMissing && !hasDynamicUpstream) {
      errors.push(`Agora node "${id || 'unknown'}" operation "${spec.operation}" requires params.${reqField}.`);
    }
  }

  // Operation-specific structural checks.
  if (spec.operation === 'gmail_message_send' && !hasDynamicUpstream) {
    const hasDraft = typeof params.draft_id === 'string' && params.draft_id.trim().length > 0;
    const hasDirect =
      typeof params.to === 'string' &&
      params.to.trim().length > 0 &&
      typeof params.subject === 'string' &&
      params.subject.trim().length > 0;
    if (!hasDraft && !hasDirect) {
      errors.push(
        `Agora node "${id || 'unknown'}" operation "gmail_message_send" requires either params.draft_id or both params.to and params.subject.`,
      );
    }
  }

  if (spec.operation === 'gmail_message_delete' && params.action !== undefined) {
    const action = String(params.action).trim().toLowerCase();
    if (!['trash', 'untrash', 'delete'].includes(action)) {
      errors.push(`Agora node "${id || 'unknown'}" gmail_message_delete action must be "trash", "untrash", or "delete".`);
    }
  }

  if (
    ['remote_messages_list', 'remote_message_send', 'remote_chat_group_update', 'remote_chat_group_delete'].includes(
      spec.operation,
    ) &&
    !hasDynamicUpstream
  ) {
    const target = String(
      params.groupId || params.channelId || params.workerId || node.groupId || node.channelId || node.workerId || '',
    ).trim();
    if (!target) {
      errors.push(
        `Agora node "${id || 'unknown'}" operation "${spec.operation}" requires workerId, groupId, or channelId.`,
      );
    }
  }

  if (spec.operation === 'remote_message_send' && !hasDynamicUpstream) {
    const body = String(params.body || params.text || '').trim();
    if (!body) {
      errors.push(`Agora node "${id || 'unknown'}" operation "remote_message_send" requires non-empty params.body or params.text.`);
    } else if (body.length > AGORA_BOUNDS.MAX_REMOTE_BODY_CHARS) {
      errors.push(
        `Agora node "${id || 'unknown'}" remote_message_send body exceeds max length (${AGORA_BOUNDS.MAX_REMOTE_BODY_CHARS} chars).`,
      );
    }
  }

  const confirmationPolicy = isAgoraConfirmationRequired(spec.operation, params);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    operationSpec: spec,
    confirmationPolicy,
  };
}

/**
 * Evaluate runtime external-side-effect confirmation policy before delegating to messaging tools.
 * Ensures that composing or validating a workflow can NEVER silently send messages or delete channels.
 */
export function evaluateAgoraSideEffectPolicy(node, { confirmed = false, runtimeParams = {} } = {}) {
  const operation = String(node?.operation || '').trim().toLowerCase();
  const spec = getAgoraOperationSpec(operation);
  if (!spec) {
    return {
      allowed: false,
      status: 'blocked',
      code: 'AGORA_OPERATION_UNSUPPORTED',
      reason: `Unsupported Agora operation "${operation}".`,
      confirmationRequired: true,
      sideEffect: 'unknown',
    };
  }

  const mergedParams = { ...(node?.params || {}), ...(runtimeParams || {}) };
  const policy = isAgoraConfirmationRequired(spec.operation, mergedParams);
  const isConfirmed = confirmed === true || node?.confirmed === true;

  if (policy.required && !isConfirmed) {
    return {
      allowed: false,
      status: 'blocked',
      code: 'CONFIRMATION_REQUIRED',
      reason: policy.reason,
      confirmationRequired: true,
      sideEffect: spec.sideEffect,
    };
  }

  if (policy.requiresPermanentDeleteFlag && mergedParams.confirm_permanent_delete !== true) {
    return {
      allowed: false,
      status: 'blocked',
      code: 'PERMANENT_DELETE_CONFIRMATION_REQUIRED',
      reason: 'Permanent Gmail deletion requires confirm_permanent_delete=true in addition to explicit workflow confirmation.',
      confirmationRequired: true,
      sideEffect: spec.sideEffect,
    };
  }

  return {
    allowed: true,
    status: 'allowed',
    code: null,
    reason: null,
    confirmationRequired: policy.required,
    sideEffect: spec.sideEffect,
  };
}

/**
 * Extract compatible message fields from upstream Neura / Brain / LLM / module outputs
 * without overriding explicitly configured node parameters.
 */
export function normalizeAgoraFromNeuraInput(upstreamInput, operation) {
  if (!upstreamInput || typeof upstreamInput !== 'object') {
    if (typeof upstreamInput === 'string' && upstreamInput.trim()) {
      const spec = getAgoraOperationSpec(operation);
      if (spec?.channel === 'gmail') return { body_text: upstreamInput.trim() };
      if (spec?.channel === 'atax_remote') return { body: upstreamInput.trim() };
    }
    return {};
  }

  const spec = getAgoraOperationSpec(operation);
  const intelligence =
    upstreamInput.intelligenceOutput ||
    upstreamInput.neuraOutput ||
    upstreamInput.llmResponse ||
    upstreamInput;

  const textCandidate =
    intelligence.body_text ??
    intelligence.body ??
    intelligence.text ??
    intelligence.summary ??
    intelligence.answer ??
    intelligence.content ??
    intelligence.outputText ??
    upstreamInput.assetHandle?.contentText ??
    null;

  const htmlCandidate = intelligence.body_html ?? intelligence.html ?? null;
  const subjectCandidate = intelligence.subject ?? intelligence.title ?? intelligence.headline ?? null;
  const toCandidate = intelligence.to ?? intelligence.recipient ?? intelligence.email ?? null;
  const targetChannel =
    intelligence.groupId ??
    intelligence.channelId ??
    intelligence.workerId ??
    upstreamInput.groupId ??
    upstreamInput.channelId ??
    upstreamInput.workerId ??
    null;

  if (spec?.channel === 'gmail') {
    const out = {};
    if (typeof toCandidate === 'string' && toCandidate.trim()) out.to = toCandidate.trim();
    if (typeof subjectCandidate === 'string' && subjectCandidate.trim()) out.subject = subjectCandidate.trim();
    if (typeof textCandidate === 'string' && textCandidate.trim()) out.body_text = textCandidate.trim();
    if (typeof htmlCandidate === 'string' && htmlCandidate.trim()) out.body_html = htmlCandidate.trim();
    if (typeof intelligence.thread_id === 'string' && intelligence.thread_id.trim()) out.thread_id = intelligence.thread_id.trim();
    if (typeof intelligence.draft_id === 'string' && intelligence.draft_id.trim()) out.draft_id = intelligence.draft_id.trim();
    return out;
  }

  if (spec?.channel === 'atax_remote') {
    const out = {};
    if (typeof textCandidate === 'string' && textCandidate.trim()) out.body = textCandidate.trim();
    if (typeof targetChannel === 'string' && targetChannel.trim()) {
      if (targetChannel.startsWith('grp_') || targetChannel.startsWith('group_') || intelligence.groupId) {
        out.groupId = targetChannel.trim();
      } else {
        out.workerId = targetChannel.trim();
      }
    }
    if (Array.isArray(intelligence.mentionedEntities)) {
      out.mentionedEntities = intelligence.mentionedEntities;
    }
    if (typeof intelligence.contentFormat === 'string' && intelligence.contentFormat.trim()) {
      out.contentFormat = intelligence.contentFormat.trim();
    }
    return out;
  }

  return {};
}

/**
 * Redact secret-looking fields and enforce bounded string sizes on Agora node outputs.
 */
export function boundAgoraOutput(value, { maxChars = AGORA_BOUNDS.MAX_OUTPUT_CHARS } = {}) {
  const limit = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : AGORA_BOUNDS.MAX_OUTPUT_CHARS;

  function walk(item, depth) {
    if (depth > 12) return '[truncated: max depth]';
    if (item === null || item === undefined) return item;
    if (typeof item === 'string') {
      let cleaned = item;
      for (const pattern of SECRET_VALUE_PATTERNS) {
        if (pattern.test(cleaned)) {
          cleaned = cleaned.replace(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`), '[REDACTED]');
        }
      }
      if (cleaned.length > limit) {
        return `${cleaned.slice(0, limit)}...[truncated ${cleaned.length - limit} chars]`;
      }
      return cleaned;
    }
    if (Array.isArray(item)) {
      return item.map((el) => walk(el, depth + 1));
    }
    if (typeof item === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(item)) {
        if (SECRET_KEY_RE.test(k)) {
          out[k] = '[REDACTED]';
        } else {
          out[k] = walk(v, depth + 1);
        }
      }
      return out;
    }
    return item;
  }

  return walk(value, 0);
}
