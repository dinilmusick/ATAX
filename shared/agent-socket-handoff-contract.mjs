/**
 * @fileoverview Shared foundation contract, JSON schemas, validators, and pure
 * normalizers for MCP-to-ATAX WorkSocket Agent Handoff.
 *
 * This module has zero side effects and no runtime I/O dependencies so it can
 * be imported identically by Cloudflare Workers, MCP handlers, Node tests, and
 * future TypeScript/UI consumers.
 */

export const HANDOFF_CONTRACT_VERSION = '2026-12-11.v1';
export const DECOMPOSITION_OUTPUT_VERSION = '2026-12-11.v1';

export const HANDOFF_SOCKET_TYPES = Object.freeze([
  'vision',
  'goal',
  'task',
  'system',
  'subsystem',
]);

export const HANDOFF_EXECUTION_MODES = Object.freeze([
  'immediate_background',
  'queue_periodic',
  'attach_only',
]);

export const HANDOFF_TARGET_SOURCES = Object.freeze([
  'existing_socket',
  'inline_socket',
]);

export const HANDOFF_SELECTION_STRATEGIES = Object.freeze([
  'auto_best_fit',
  'explicit_model',
]);

export const HANDOFF_PRIORITIES = Object.freeze([
  'critical',
  'high',
  'normal',
  'low',
]);

export const DECOMPOSITION_FLOW_KINDS = Object.freeze([
  'sequence',
  'parallel',
  'join',
  'conditional',
]);

export const DECOMPOSABLE_SOCKET_CHILD_MAP = Object.freeze({
  vision: 'goal',
  goal: 'task',
});

export const AVAILABLE_MODELS_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  description:
    'Filter parameters for inspecting runnable ATAX models cross-referenced with configured accounts, remaining quota, and optional socket intelligence requirements.',
  properties: {
    socketType: {
      type: 'string',
      enum: HANDOFF_SOCKET_TYPES,
      description: 'Optional WorkSocket type used to rank candidate fit.',
    },
    socketId: {
      type: 'string',
      description: 'Optional WorkSocket ID to evaluate exact socket intelligence fit against.',
    },
    providerId: {
      type: 'string',
      description: 'Optional provider filter (e.g. google, groq, cerebras, openrouter, huggingface).',
    },
    requiredDomains: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional domain tags required from candidate models.',
    },
    requiredCapabilities: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional capability flags required from candidate models (e.g. structured_output, tool_calling).',
    },
    minConfidence: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      description: 'Minimum calibration confidence score (0..1). Defaults to 0.',
    },
    minFitScore: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      description: 'Minimum socket intelligence fit score (0..1). Defaults to 0.',
    },
    includeUnconfigured: {
      type: 'boolean',
      description: 'Include models whose providers have no configured active account alias. Defaults to false.',
    },
    includeZeroQuota: {
      type: 'boolean',
      description: 'Include configured models currently out of safe remaining quota. Defaults to false.',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 100,
      description: 'Maximum number of ranked runnable candidates to return (1..100, default 25).',
    },
  },
});

export const AGENT_HANDOFF_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  description:
    'Hand off an existing or inline WorkSocket to an ATAX internal agent for immediate non-blocking background execution and periodic child attendance.',
  properties: {
    socketType: {
      type: 'string',
      enum: HANDOFF_SOCKET_TYPES,
      description: 'Target WorkSocket type when handing off an existing socket.',
    },
    socketId: {
      type: 'string',
      description: 'Existing WorkSocket ID (or nodeId) to execute/decompose in the background.',
    },
    inlineSocket: {
      type: 'object',
      description: 'Optional socket payload to upsert atomically before spawning an agent into it.',
      properties: {
        socketType: { type: 'string', enum: HANDOFF_SOCKET_TYPES },
        socketId: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        parentId: { type: 'string' },
        intelligenceRequirement: { type: 'object' },
        metadata: { type: 'object' },
      },
      required: ['socketType', 'title'],
    },
    modelSelection: {
      type: 'object',
      description: 'Explicit runnable model tuple or auto_best_fit selection preference.',
      properties: {
        selectionStrategy: {
          type: 'string',
          enum: HANDOFF_SELECTION_STRATEGIES,
        },
        providerId: { type: 'string' },
        modelId: { type: 'string' },
        accountAlias: { type: 'string' },
      },
    },
    executionMode: {
      type: 'string',
      enum: HANDOFF_EXECUTION_MODES,
      description:
        'immediate_background (default): return receipt immediately and run via ctx.waitUntil; queue_periodic: enqueue trigger only; attach_only: attach agent without immediate execution.',
    },
    periodicAttendance: {
      type: 'object',
      description: 'Subtree periodic continuation bounds for decomposed/remaining child WorkSockets.',
      properties: {
        enabled: { type: 'boolean' },
        cascadeChildren: { type: 'boolean' },
        maxCycles: { type: 'integer', minimum: 1, maximum: 10 },
        maxAgents: { type: 'integer', minimum: 1, maximum: 5 },
        leaseSeconds: { type: 'integer', minimum: 30, maximum: 900 },
        priority: { type: 'string', enum: HANDOFF_PRIORITIES },
      },
    },
    actorId: {
      type: 'string',
      description: 'Identifier of the delegating MCP client principal.',
    },
    reason: {
      type: 'string',
      description: 'Human-readable planning rationale recorded on the handoff audit trail.',
    },
  },
});

export const AGENT_STATUS_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  description:
    'Inspect progress of a delegated WorkSocket handoff, attached ATAX agent, queued periodic triggers, and child WorkSockets.',
  properties: {
    handoffId: { type: 'string' },
    socketType: { type: 'string', enum: HANDOFF_SOCKET_TYPES },
    socketId: { type: 'string' },
    rootSocketId: { type: 'string' },
    includeChildren: { type: 'boolean' },
    includeTriggers: { type: 'boolean' },
    includeAttachedAgents: { type: 'boolean' },
  },
});

export const PERIODIC_ATTEND_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  description:
    'Trigger or schedule bounded ATAX periodic agent attendance across a root WorkSocket subtree or general ready queue.',
  properties: {
    rootSocketType: { type: 'string', enum: HANDOFF_SOCKET_TYPES },
    rootSocketId: { type: 'string' },
    socketType: { type: 'string', enum: HANDOFF_SOCKET_TYPES },
    socketId: { type: 'string' },
    mode: {
      type: 'string',
      enum: ['immediate_waituntil', 'enqueue_triggers', 'dry_run'],
      description: 'Defaults to immediate_waituntil when ExecutionContext is available.',
    },
    maxAgents: { type: 'integer', minimum: 1, maximum: 5 },
    maxCyclesPerAgent: { type: 'integer', minimum: 1, maximum: 10 },
    reason: { type: 'string' },
  },
});

/**
 * Clamp an integer input into `[min, max]`, falling back to `fallback` when
 * `value` is not a finite number.
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
export function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

/**
 * Clamp a floating-point input into `[min, max]`.
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
export function clampFloat(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

/**
 * Normalize query filters for `atax_intelligence_models_available`.
 * @param {Record<string, unknown>} [raw]
 */
export function normalizeAvailableModelsFilter(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const socketType = typeof source.socketType === 'string'
    ? source.socketType.trim().toLowerCase()
    : null;
  const socketId = typeof source.socketId === 'string' && source.socketId.trim()
    ? source.socketId.trim()
    : null;
  const providerId = typeof source.providerId === 'string' && source.providerId.trim()
    ? source.providerId.trim().toLowerCase()
    : null;

  return {
    socketType: socketType && HANDOFF_SOCKET_TYPES.includes(socketType) ? socketType : null,
    socketId,
    providerId,
    requiredDomains: Array.isArray(source.requiredDomains)
      ? source.requiredDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)
      : [],
    requiredCapabilities: Array.isArray(source.requiredCapabilities)
      ? source.requiredCapabilities.map((c) => String(c).trim().toLowerCase()).filter(Boolean)
      : [],
    minConfidence: clampFloat(source.minConfidence, 0, 1, 0),
    minFitScore: clampFloat(source.minFitScore, 0, 1, 0),
    includeUnconfigured: Boolean(source.includeUnconfigured),
    includeZeroQuota: Boolean(source.includeZeroQuota),
    limit: clampInt(source.limit, 1, 100, 25),
  };
}

/**
 * Validate and normalize an incoming `atax_work_socket_agent_handoff` request.
 * Returns `{ ok: true, value }` or `{ ok: false, error }` without throwing.
 * @param {Record<string, unknown>} [raw]
 */
export function normalizeHandoffRequest(raw = {}) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'handoff payload must be an object' };
  }

  const hasInline = Boolean(raw.inlineSocket && typeof raw.inlineSocket === 'object');
  const executionMode = typeof raw.executionMode === 'string' && raw.executionMode.trim()
    ? raw.executionMode.trim()
    : 'immediate_background';

  if (!HANDOFF_EXECUTION_MODES.includes(executionMode)) {
    return {
      ok: false,
      error: `invalid executionMode "${executionMode}"; expected one of ${HANDOFF_EXECUTION_MODES.join(', ')}`,
    };
  }

  let targetSource;
  let targetSocket;

  if (hasInline) {
    targetSource = 'inline_socket';
    const inline = /** @type {Record<string, unknown>} */ (raw.inlineSocket);
    const socketType = typeof inline.socketType === 'string'
      ? inline.socketType.trim().toLowerCase()
      : '';
    const title = typeof inline.title === 'string' ? inline.title.trim() : '';

    if (!HANDOFF_SOCKET_TYPES.includes(socketType)) {
      return {
        ok: false,
        error: `inlineSocket.socketType must be one of ${HANDOFF_SOCKET_TYPES.join(', ')}`,
      };
    }
    if (!title) {
      return { ok: false, error: 'inlineSocket.title is required' };
    }

    targetSocket = {
      socketType,
      socketId: typeof inline.socketId === 'string' && inline.socketId.trim()
        ? inline.socketId.trim()
        : null,
      title,
      description: typeof inline.description === 'string' ? inline.description : '',
      parentId: typeof inline.parentId === 'string' && inline.parentId.trim()
        ? inline.parentId.trim()
        : null,
      intelligenceRequirement:
        inline.intelligenceRequirement && typeof inline.intelligenceRequirement === 'object'
          ? inline.intelligenceRequirement
          : null,
      metadata:
        inline.metadata && typeof inline.metadata === 'object' ? inline.metadata : {},
    };
  } else {
    targetSource = 'existing_socket';
    const socketType = typeof raw.socketType === 'string'
      ? raw.socketType.trim().toLowerCase()
      : '';
    const socketId = typeof raw.socketId === 'string' ? raw.socketId.trim() : '';

    if (!HANDOFF_SOCKET_TYPES.includes(socketType)) {
      return {
        ok: false,
        error: `socketType must be one of ${HANDOFF_SOCKET_TYPES.join(', ')} (or provide inlineSocket)`,
      };
    }
    if (!socketId) {
      return {
        ok: false,
        error: 'socketId is required when inlineSocket is omitted',
      };
    }

    targetSocket = {
      socketType,
      socketId,
    };
  }

  const rawModelSelection =
    raw.modelSelection && typeof raw.modelSelection === 'object'
      ? /** @type {Record<string, unknown>} */ (raw.modelSelection)
      : {};
  const explicitProvider =
    typeof rawModelSelection.providerId === 'string' && rawModelSelection.providerId.trim()
      ? rawModelSelection.providerId.trim().toLowerCase()
      : null;
  const explicitModel =
    typeof rawModelSelection.modelId === 'string' && rawModelSelection.modelId.trim()
      ? rawModelSelection.modelId.trim()
      : null;
  const explicitAlias =
    typeof rawModelSelection.accountAlias === 'string' && rawModelSelection.accountAlias.trim()
      ? rawModelSelection.accountAlias.trim()
      : null;

  const inferredStrategy = explicitProvider || explicitModel ? 'explicit_model' : 'auto_best_fit';
  const selectionStrategy =
    typeof rawModelSelection.selectionStrategy === 'string' &&
    HANDOFF_SELECTION_STRATEGIES.includes(rawModelSelection.selectionStrategy.trim())
      ? rawModelSelection.selectionStrategy.trim()
      : inferredStrategy;

  if (selectionStrategy === 'explicit_model' && (!explicitProvider || !explicitModel)) {
    return {
      ok: false,
      error: 'explicit_model selectionStrategy requires both modelSelection.providerId and modelSelection.modelId',
    };
  }

  const rawPeriodic =
    raw.periodicAttendance && typeof raw.periodicAttendance === 'object'
      ? /** @type {Record<string, unknown>} */ (raw.periodicAttendance)
      : {};
  const rawPriority =
    typeof rawPeriodic.priority === 'string' ? rawPeriodic.priority.trim().toLowerCase() : 'high';
  const priority = HANDOFF_PRIORITIES.includes(rawPriority) ? rawPriority : 'high';

  return {
    ok: true,
    value: {
      contractVersion: HANDOFF_CONTRACT_VERSION,
      targetSource,
      targetSocket,
      executionMode,
      modelSelection: {
        selectionStrategy,
        providerId: explicitProvider,
        modelId: explicitModel,
        accountAlias: explicitAlias,
      },
      periodicAttendance: {
        enabled: rawPeriodic.enabled === undefined ? true : Boolean(rawPeriodic.enabled),
        cascadeChildren:
          rawPeriodic.cascadeChildren === undefined ? true : Boolean(rawPeriodic.cascadeChildren),
        maxCycles: clampInt(rawPeriodic.maxCycles, 1, 10, 5),
        maxAgents: clampInt(rawPeriodic.maxAgents, 1, 5, 2),
        leaseSeconds: clampInt(rawPeriodic.leaseSeconds, 30, 900, 300),
        priority,
      },
      actorId:
        typeof raw.actorId === 'string' && raw.actorId.trim()
          ? raw.actorId.trim()
          : 'mcp-client-delegate',
      reason: typeof raw.reason === 'string' ? raw.reason.trim() : '',
    },
  };
}

/**
 * Extract JSON from plain prose or markdown fences when an internal agent returns
 * structured decomposition output for a `vision` or `goal` socket.
 * @param {string} rawText
 * @returns {unknown}
 */
function tryParseJsonPayload(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to fenced / substring extraction.
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch && fenceMatch[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // Fall through to brace extraction.
    }
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Parse and validate an internal agent's structured decomposition response for a
 * `vision` or `goal` WorkSocket without throwing on plain-text prose.
 * @param {string | Record<string, unknown>} rawResponse
 * @param {string} parentType
 */
export function parseStructuredDecompositionContract(rawResponse, parentType) {
  const normalizedParent = typeof parentType === 'string' ? parentType.trim().toLowerCase() : '';
  const rawText = typeof rawResponse === 'string' ? rawResponse : JSON.stringify(rawResponse ?? '');

  const parsed =
    rawResponse && typeof rawResponse === 'object' && !Array.isArray(rawResponse)
      ? rawResponse
      : tryParseJsonPayload(rawText);

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      structured: false,
      version: DECOMPOSITION_OUTPUT_VERSION,
      summary: rawText.trim(),
      childNodes: [],
      decompositionFlow: null,
      fallbackReason: 'response did not contain parseable JSON object',
      rawText,
    };
  }

  const record = /** @type {Record<string, unknown>} */ (parsed);
  const summary = typeof record.summary === 'string' && record.summary.trim()
    ? record.summary.trim()
    : rawText.trim();

  if (!Array.isArray(record.childNodes) || record.childNodes.length === 0) {
    return {
      ok: false,
      structured: false,
      version: DECOMPOSITION_OUTPUT_VERSION,
      summary,
      childNodes: [],
      decompositionFlow: null,
      fallbackReason: 'response JSON omitted non-empty childNodes array',
      rawText,
    };
  }

  const expectedChildType = DECOMPOSABLE_SOCKET_CHILD_MAP[normalizedParent] || 'task';
  const normalizedChildren = [];

  for (let i = 0; i < record.childNodes.length; i += 1) {
    const item = record.childNodes[i];
    if (!item || typeof item !== 'object') {
      return {
        ok: false,
        structured: false,
        version: DECOMPOSITION_OUTPUT_VERSION,
        summary,
        childNodes: [],
        decompositionFlow: null,
        fallbackReason: `childNodes[${i}] must be an object`,
        rawText,
      };
    }

    const child = /** @type {Record<string, unknown>} */ (item);
    const title = typeof child.title === 'string' ? child.title.trim() : '';
    if (!title) {
      return {
        ok: false,
        structured: false,
        version: DECOMPOSITION_OUTPUT_VERSION,
        summary,
        childNodes: [],
        decompositionFlow: null,
        fallbackReason: `childNodes[${i}].title is required`,
        rawText,
      };
    }

    const childType = typeof child.socketType === 'string' && child.socketType.trim()
      ? child.socketType.trim().toLowerCase()
      : expectedChildType;

    if (DECOMPOSABLE_SOCKET_CHILD_MAP[normalizedParent] && childType !== expectedChildType) {
      return {
        ok: false,
        structured: false,
        version: DECOMPOSITION_OUTPUT_VERSION,
        summary,
        childNodes: [],
        decompositionFlow: null,
        fallbackReason: `parent socketType "${normalizedParent}" requires child socketType "${expectedChildType}", got "${childType}"`,
        rawText,
      };
    }

    const childId = typeof child.id === 'string' && child.id.trim()
      ? child.id.trim()
      : `${childType}-${i + 1}`;

    normalizedChildren.push({
      id: childId,
      socketType: childType,
      title,
      description: typeof child.description === 'string' ? child.description.trim() : '',
      priority:
        typeof child.priority === 'string' && HANDOFF_PRIORITIES.includes(child.priority.trim())
          ? child.priority.trim()
          : 'normal',
      dependencies: Array.isArray(child.dependencies)
        ? child.dependencies.map((d) => String(d).trim()).filter(Boolean)
        : [],
      intelligenceRequirement:
        child.intelligenceRequirement && typeof child.intelligenceRequirement === 'object'
          ? child.intelligenceRequirement
          : null,
      metadata: child.metadata && typeof child.metadata === 'object' ? child.metadata : {},
    });
  }

  const rawFlow =
    record.decompositionFlow && typeof record.decompositionFlow === 'object'
      ? /** @type {Record<string, unknown>} */ (record.decompositionFlow)
      : null;
  const flowKind =
    rawFlow &&
    typeof rawFlow.kind === 'string' &&
    DECOMPOSITION_FLOW_KINDS.includes(rawFlow.kind.trim())
      ? rawFlow.kind.trim()
      : 'sequence';

  const decompositionFlow = {
    kind: flowKind,
    children: normalizedChildren.map((child) => ({
      id: child.id,
      socketType: child.socketType,
    })),
    edges: rawFlow && Array.isArray(rawFlow.edges) ? rawFlow.edges : [],
  };

  return {
    ok: true,
    structured: true,
    version: DECOMPOSITION_OUTPUT_VERSION,
    summary,
    childNodes: normalizedChildren,
    decompositionFlow,
    fallbackReason: null,
    rawText,
  };
}

/**
 * Construct a standardized non-blocking handoff receipt returned immediately to
 * the calling MCP client.
 * @param {Record<string, unknown>} [params]
 */
export function buildHandoffReceiptEnvelope(params = {}) {
  const socketType = params.socketType || null;
  const socketId = params.socketId || null;
  const rootSocketId = params.rootSocketId || socketId;

  return {
    contractVersion: HANDOFF_CONTRACT_VERSION,
    handoffId: params.handoffId || null,
    triggerId: params.triggerId || null,
    socketType,
    socketId,
    rootSocketId,
    executionMode: params.executionMode || 'immediate_background',
    nonBlocking: params.executionMode !== 'attach_only',
    dispatchState: params.dispatchState || 'scheduled_background',
    claimStatus: params.claimStatus || 'pending_agent_claim',
    selectedModel: params.selectedModel || null,
    attachedAgent: params.attachedAgent || null,
    periodicAttendance: params.periodicAttendance || null,
    verification_status: 'pending_independent_verification',
    self_verification_allowed: false,
    nextActions: [
      {
        tool: 'atax_work_socket_agent_status',
        arguments: {
          handoffId: params.handoffId || undefined,
          socketType: socketType || undefined,
          socketId: socketId || undefined,
          rootSocketId: rootSocketId || undefined,
        },
      },
      {
        tool: 'atax_work_socket_periodic_attend',
        arguments: {
          rootSocketType: socketType || undefined,
          rootSocketId: rootSocketId || undefined,
        },
      },
    ],
  };
}
