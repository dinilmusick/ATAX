/**
 * tools/atax-mcp/elements/agora-workflow-adapter.mjs
 *
 * Agora Messaging & Collaboration Workflow Node Adapter (ATAX 3.0).
 *
 * Delegates every Agora workflow node operation directly to the real underlying
 * ATAX messaging implementations:
 *   - `tools/atax-mcp/gmail-tools.mjs` (`gmailTools`, 10 Gmail operations)
 *   - `tools/atax-mcp/local-worker-tools.mjs` (`ataxRemoteTools`, 9 ATAX Remote messaging & group chat operations)
 *
 * Zero duplicate messaging logic. Preserves:
 *   - Actual account routing (Gmail unified account alias; ATAX Remote workerId/groupId/channelId)
 *   - Caller scope & owner authorization + scoped mention authorization
 *   - Mandatory confirmation policy for externally visible sends & destructive actions
 *   - Idempotent write/send deduplication on workflow retries
 *   - Bounded, secret-redacted outputs and structured audit records
 */

import {
  AGORA_BOUNDS,
  AGORA_CONTRACT_VERSION,
  AGORA_MODULE_CATEGORY,
  AGORA_NODE_KIND,
  AGORA_NODE_OPERATIONS,
  AGORA_OPERATION_CATALOG,
  AGORA_PORT_COMPATIBILITY,
  boundAgoraOutput,
  evaluateAgoraSideEffectPolicy,
  getAgoraOperationSpec,
  isAgoraConfirmationRequired,
  normalizeAgoraFromNeuraInput,
  validateAgoraNode,
} from '../../../shared/elements/agora/contract.mjs';
import {
  assertMentionGrantAuthorized,
  evaluateMentionAuthorization,
  parseResourceMentions,
} from '../../../shared/mention-authorization-contract.mjs';
import { gmailTools } from '../gmail-tools.mjs';
import { ataxRemoteTools } from '../local-worker-tools.mjs';

function createInMemoryIdempotencyStore() {
  const entries = new Map();
  return {
    get(key) {
      return entries.get(key) || null;
    },
    set(key, value) {
      entries.set(key, value);
    },
    has(key) {
      return entries.has(key);
    },
    size() {
      return entries.size;
    },
  };
}

function defaultCanUseScope(principal, requiredScope) {
  if (!principal || !principal.id) return false;
  if (!requiredScope) return true;
  if (!principal.scopes) return true;
  if (principal.scopes instanceof Set) {
    return principal.scopes.has(requiredScope) || principal.scopes.has('*');
  }
  if (Array.isArray(principal.scopes)) {
    return principal.scopes.includes(requiredScope) || principal.scopes.includes('*');
  }
  return false;
}

function pickAllowedToolArgs(spec, mergedParams) {
  const allowedKeys = new Set([...spec.requiredParams, ...spec.optionalParams]);
  const args = {};
  for (const [key, value] of Object.entries(mergedParams)) {
    if (!allowedKeys.has(key) || value === undefined) continue;
    args[key] = value;
  }
  return args;
}

function resolveTargetSummary(spec, toolArgs) {
  if (spec.channel === 'gmail') {
    return {
      account: toolArgs.account || 'single_configured_default',
      to: toolArgs.to || null,
      draftId: toolArgs.draft_id || null,
      messageId: toolArgs.message_id || null,
      threadId: toolArgs.thread_id || null,
    };
  }
  return {
    channelId: toolArgs.groupId || toolArgs.channelId || toolArgs.workerId || null,
    messageId: toolArgs.messageId || null,
    pollId: toolArgs.pollId || null,
    questionnaireId: toolArgs.questionnaireId || null,
  };
}

function classifyExecutionError(error, spec) {
  if (error?.code && typeof error.code === 'string') return error.code;
  const msg = String(error?.message || '').toLowerCase();
  if (msg.includes('account alias') || msg.includes('provider account') || msg.includes('multiple accounts')) {
    return 'AGORA_ACCOUNT_ROUTING_ERROR';
  }
  if (msg.includes('not authorized') || msg.includes('unauthorized') || msg.includes('lacks atax:') || msg.includes('owner principal')) {
    return 'AGORA_AUTHORIZATION_DENIED';
  }
  if (msg.includes('confirm_permanent_delete')) {
    return 'PERMANENT_DELETE_CONFIRMATION_REQUIRED';
  }
  if (spec?.channel === 'gmail') return 'AGORA_GMAIL_EXECUTION_ERROR';
  if (spec?.channel === 'atax_remote') return 'AGORA_REMOTE_EXECUTION_ERROR';
  return 'AGORA_EXECUTION_ERROR';
}

/**
 * Return typed node descriptors for Techne Workflow discovery and module palette registration.
 */
export function listAgoraNodeDescriptors() {
  return AGORA_NODE_OPERATIONS.map((op) => {
    const spec = AGORA_OPERATION_CATALOG[op];
    return Object.freeze({
      category: AGORA_MODULE_CATEGORY,
      nodeKind: AGORA_NODE_KIND,
      contractVersion: AGORA_CONTRACT_VERSION,
      operation: spec.operation,
      channel: spec.channel,
      underlyingTool: spec.underlyingTool,
      sideEffect: spec.sideEffect,
      requiredScope: spec.requiredScope,
      confirmationRequired: spec.confirmationRequired,
      supportsIdempotency: spec.supportsIdempotency,
      accountRouting: spec.accountRouting,
      description: spec.description,
      requiredParams: spec.requiredParams,
      optionalParams: spec.optionalParams,
      bounds: spec.bounds,
      ports: AGORA_PORT_COMPATIBILITY,
    });
  });
}

/**
 * Create an Agora workflow adapter bound to real Gmail and ATAX Remote tool implementations.
 */
export function createAgoraWorkflowAdapter({
  gmailTools: customGmailTools = gmailTools,
  remoteTools: customRemoteTools = ataxRemoteTools,
  idempotencyStore = createInMemoryIdempotencyStore(),
  auditSink = null,
  canUseScope = defaultCanUseScope,
} = {}) {
  const toolMap = new Map();
  for (const t of [...(customGmailTools || []), ...(customRemoteTools || [])]) {
    if (t && typeof t.name === 'string' && typeof t.invoke === 'function') {
      toolMap.set(t.name, t);
    }
  }

  function recordAudit(event) {
    if (typeof auditSink === 'function') {
      auditSink(event);
    }
    return event;
  }

  function getUnderlyingTool(operation) {
    const spec = getAgoraOperationSpec(operation);
    if (!spec) return null;
    return toolMap.get(spec.underlyingTool) || null;
  }

  /**
   * Execute a single Agora workflow node with full validation, authorization,
   * confirmation enforcement, idempotency, bounded output, and auditability.
   */
  async function executeNode({
    node,
    upstreamInput = null,
    runtimeParams = {},
    confirmed = false,
    principal = null,
    db = null,
    context = {},
    workflowId = null,
    runId = null,
    mentionGrants = [],
    revokedMentionGrantIds = new Set(),
    mentionPolicy = {},
  } = {}) {
    const startedAt = new Date().toISOString();
    const spec = getAgoraOperationSpec(node?.operation);

    // 1. Merge Neura/upstream compatible inputs -> static node params -> runtime overrides.
    const normalizedUpstream = spec ? normalizeAgoraFromNeuraInput(upstreamInput, spec.operation) : {};
    const nodeLevelRouting = {};
    if (node?.account !== undefined) nodeLevelRouting.account = node.account;
    if (node?.workerId !== undefined) nodeLevelRouting.workerId = node.workerId;
    if (node?.groupId !== undefined) nodeLevelRouting.groupId = node.groupId;
    if (node?.channelId !== undefined) nodeLevelRouting.channelId = node.channelId;

    const mergedParams = {
      ...normalizedUpstream,
      ...nodeLevelRouting,
      ...(node?.params || {}),
      ...(runtimeParams || {}),
    };

    const effectiveNode = {
      ...(node || {}),
      params: mergedParams,
    };

    // 2. Validate resolved node contract (blocks invented ops, raw secrets, out-of-bounds limits).
    const validation = validateAgoraNode({
      ...effectiveNode,
      consumeUpstream: false,
      inputBinding: undefined,
      fromUpstream: false,
    });
    if (!validation.valid) {
      const auditEvent = recordAudit({
        timestamp: startedAt,
        workflowId,
        runId,
        nodeId: node?.id || null,
        principalId: principal?.id || null,
        operation: node?.operation || null,
        channel: spec?.channel || null,
        underlyingTool: spec?.underlyingTool || null,
        sideEffect: spec?.sideEffect || 'unknown',
        confirmationRequired: null,
        confirmationSatisfied: false,
        idempotencyKey: node?.idempotencyKey || mergedParams.idempotencyKey || null,
        idempotentReplay: false,
        outcome: 'invalid',
        errorCode: 'AGORA_NODE_INVALID',
      });
      const err = new Error(validation.errors.join(' '));
      err.code = 'AGORA_NODE_INVALID';
      err.details = validation.errors;
      err.auditEvent = auditEvent;
      throw err;
    }

    const toolArgs = pickAllowedToolArgs(spec, mergedParams);
    const targetSummary = resolveTargetSummary(spec, toolArgs);
    const idempotencyKey = String(node?.idempotencyKey || mergedParams.idempotencyKey || '').trim() || null;

    // 3. Enforce caller authentication & required scope before any side-effect or lookup.
    if (!principal || !principal.id) {
      const auditEvent = recordAudit({
        timestamp: startedAt,
        workflowId,
        runId,
        nodeId: node.id,
        principalId: null,
        operation: spec.operation,
        channel: spec.channel,
        underlyingTool: spec.underlyingTool,
        target: targetSummary,
        sideEffect: spec.sideEffect,
        confirmationRequired: isAgoraConfirmationRequired(spec.operation, toolArgs).required,
        confirmationSatisfied: false,
        idempotencyKey,
        idempotentReplay: false,
        outcome: 'denied',
        errorCode: 'AGORA_AUTHENTICATION_REQUIRED',
      });
      const err = new Error(`Authenticated principal is required for Agora operation "${spec.operation}".`);
      err.code = 'AGORA_AUTHENTICATION_REQUIRED';
      err.status = 401;
      err.auditEvent = auditEvent;
      throw err;
    }

    if (!canUseScope(principal, spec.requiredScope)) {
      const auditEvent = recordAudit({
        timestamp: startedAt,
        workflowId,
        runId,
        nodeId: node.id,
        principalId: principal.id,
        operation: spec.operation,
        channel: spec.channel,
        underlyingTool: spec.underlyingTool,
        target: targetSummary,
        sideEffect: spec.sideEffect,
        confirmationRequired: isAgoraConfirmationRequired(spec.operation, toolArgs).required,
        confirmationSatisfied: false,
        idempotencyKey,
        idempotentReplay: false,
        outcome: 'denied',
        errorCode: 'AGORA_AUTHORIZATION_DENIED',
      });
      const err = new Error(`Principal "${principal.id}" lacks required scope "${spec.requiredScope}" for "${spec.operation}".`);
      err.code = 'AGORA_AUTHORIZATION_DENIED';
      err.status = 403;
      err.auditEvent = auditEvent;
      throw err;
    }

    // 4. Scoped mention authorization verification (mentions identify resources; never grant ambient rights).
    let mentionEvaluation = null;
    let parsedMentions = null;
    if (spec.channel === 'atax_remote' && spec.operation === 'remote_message_send') {
      const textBody = String(toolArgs.body || toolArgs.text || '');
      if (textBody.includes('@') || (Array.isArray(toolArgs.mentionedEntities) && toolArgs.mentionedEntities.length > 0)) {
        parsedMentions = parseResourceMentions(textBody);
        mentionEvaluation = evaluateMentionAuthorization({
          mentions: parsedMentions.mentions,
          actorId: principal.id,
          runId: runId || `agora:${node.id}`,
          policy: mentionPolicy,
          revokedGrantIds: revokedMentionGrantIds,
        });
      }
      if (Array.isArray(mentionGrants) && mentionGrants.length > 0) {
        for (const grant of mentionGrants) {
          assertMentionGrantAuthorized({
            grants: mentionGrants,
            resourceKind: grant?.resourceKind,
            resourceId: grant?.resourceId,
            operation: grant?.operations?.[0] || 'read',
            revokedGrantIds: revokedMentionGrantIds,
          });
        }
      }
    }

    // 5. Enforce external-side-effect confirmation policy BEFORE delegating to any messaging tool.
    const decision = evaluateAgoraSideEffectPolicy(effectiveNode, {
      confirmed,
      runtimeParams: toolArgs,
    });
    if (!decision.allowed) {
      const auditEvent = recordAudit({
        timestamp: startedAt,
        workflowId,
        runId,
        nodeId: node.id,
        principalId: principal.id,
        operation: spec.operation,
        channel: spec.channel,
        underlyingTool: spec.underlyingTool,
        target: targetSummary,
        sideEffect: decision.sideEffect,
        confirmationRequired: true,
        confirmationSatisfied: false,
        idempotencyKey,
        idempotentReplay: false,
        outcome: 'blocked',
        errorCode: decision.code,
      });
      return {
        ok: false,
        status: 'blocked',
        code: decision.code,
        reason: decision.reason,
        confirmationRequired: true,
        sideEffect: decision.sideEffect,
        nodeKind: AGORA_NODE_KIND,
        category: AGORA_MODULE_CATEGORY,
        operation: spec.operation,
        channel: spec.channel,
        underlyingTool: spec.underlyingTool,
        target: targetSummary,
        auditEvent,
      };
    }

    // 6. Idempotent write/send replay guard (prevents duplicate sends on workflow retries).
    const cacheKey =
      spec.supportsIdempotency && idempotencyKey
        ? `${principal.id}:${spec.operation}:${idempotencyKey}`
        : null;
    if (cacheKey && idempotencyStore) {
      const cached = await idempotencyStore.get(cacheKey);
      if (cached) {
        const auditEvent = recordAudit({
          timestamp: startedAt,
          workflowId,
          runId,
          nodeId: node.id,
          principalId: principal.id,
          operation: spec.operation,
          channel: spec.channel,
          underlyingTool: spec.underlyingTool,
          target: targetSummary,
          sideEffect: spec.sideEffect,
          confirmationRequired: decision.confirmationRequired,
          confirmationSatisfied: decision.confirmationRequired ? true : false,
          idempotencyKey,
          idempotentReplay: true,
          outcome: 'replayed',
          errorCode: null,
        });
        return {
          ...cached,
          idempotentReplay: true,
          auditEvent,
        };
      }
    }

    // 7. Resolve and delegate to the real underlying tool (zero duplicate messaging implementation).
    const underlyingTool = toolMap.get(spec.underlyingTool);
    if (!underlyingTool) {
      const err = new Error(`Underlying Agora tool "${spec.underlyingTool}" is not registered.`);
      err.code = 'AGORA_TOOL_UNAVAILABLE';
      throw err;
    }

    try {
      const rawResult = await underlyingTool.invoke(toolArgs, db, principal, context);
      const boundedResult = boundAgoraOutput(rawResult, { maxChars: AGORA_BOUNDS.MAX_OUTPUT_CHARS });

      const auditEvent = recordAudit({
        timestamp: startedAt,
        workflowId,
        runId,
        nodeId: node.id,
        principalId: principal.id,
        operation: spec.operation,
        channel: spec.channel,
        underlyingTool: spec.underlyingTool,
        target: targetSummary,
        sideEffect: spec.sideEffect,
        confirmationRequired: decision.confirmationRequired,
        confirmationSatisfied: decision.confirmationRequired ? true : false,
        idempotencyKey,
        idempotentReplay: false,
        outcome: 'completed',
        errorCode: null,
      });

      const receipt = {
        ok: true,
        status: 'completed',
        nodeKind: AGORA_NODE_KIND,
        category: AGORA_MODULE_CATEGORY,
        operation: spec.operation,
        channel: spec.channel,
        underlyingTool: spec.underlyingTool,
        sideEffect: spec.sideEffect,
        confirmationRequired: decision.confirmationRequired,
        confirmationSatisfied: decision.confirmationRequired ? true : false,
        idempotencyKey,
        idempotentReplay: false,
        target: targetSummary,
        mentionPolicy: mentionEvaluation
          ? {
              grantsAmbientPermissions: false,
              grantsFullToolSurface: mentionEvaluation.grantsFullToolSurface,
              exposesCredentials: false,
              parsedMentionCount: parsedMentions?.mentions?.length || 0,
              issuedGrantCount: mentionEvaluation.grants.length,
              deniedMentionCount: mentionEvaluation.denied.length,
            }
          : null,
        result: boundedResult,
        auditEvent,
      };

      if (cacheKey && idempotencyStore) {
        await idempotencyStore.set(cacheKey, receipt);
      }

      return receipt;
    } catch (error) {
      const errorCode = classifyExecutionError(error, spec);
      const auditEvent = recordAudit({
        timestamp: startedAt,
        workflowId,
        runId,
        nodeId: node.id,
        principalId: principal.id,
        operation: spec.operation,
        channel: spec.channel,
        underlyingTool: spec.underlyingTool,
        target: targetSummary,
        sideEffect: spec.sideEffect,
        confirmationRequired: decision.confirmationRequired,
        confirmationSatisfied: decision.confirmationRequired ? true : false,
        idempotencyKey,
        idempotentReplay: false,
        outcome: 'failed',
        errorCode,
      });
      const wrapped = new Error(error?.message || `Agora operation "${spec.operation}" failed.`);
      wrapped.code = errorCode;
      wrapped.status = error?.status || 500;
      wrapped.cause = error;
      wrapped.auditEvent = auditEvent;
      throw wrapped;
    }
  }

  /**
   * Executor function compatible with Techne's `capability-workflow-service.mjs`
   * module-node dispatch pattern (parallel to `hydraDriveExecutor`, `fernaFurnaceExecutor`).
   */
  function createExecutor() {
    return async (payload = {}) =>
      executeNode({
        node: payload.node || {
          id: payload.nodeId || 'agora_node',
          kind: AGORA_NODE_KIND,
          operation: payload.operation,
          account: payload.account,
          workerId: payload.workerId,
          groupId: payload.groupId,
          channelId: payload.channelId,
          params: payload.params || {},
          idempotencyKey: payload.idempotencyKey,
          confirmed: payload.confirmed,
        },
        upstreamInput: payload.upstreamInput ?? payload.nodeInput ?? null,
        runtimeParams: payload.runtimeParams || {},
        confirmed: payload.confirmed === true,
        principal: payload.principal || null,
        db: payload.db || null,
        context: payload.context || {},
        workflowId: payload.workflowId || null,
        runId: payload.runId || null,
        mentionGrants: payload.mentionGrants || [],
        revokedMentionGrantIds: payload.revokedMentionGrantIds || new Set(),
        mentionPolicy: payload.mentionPolicy || {},
      });
  }

  return {
    executeNode,
    validateNode: validateAgoraNode,
    listDescriptors: listAgoraNodeDescriptors,
    createExecutor,
    getUnderlyingTool,
  };
}

export function createAgoraExecutor(options = {}) {
  return createAgoraWorkflowAdapter(options).createExecutor();
}
