/**
 * WorkSocket delegation and context-budget contract.
 * ATAX persists the work graph, append-only checkpoints, evidence, and authoritative budget state.
 * ATAX is a persistent state substrate, not an agent scheduler: it never creates, schedules, or hosts agents.
 * An external orchestrator or agent runtime owns agent creation and continuation assignment.
 */
export const WORK_SOCKET_DELEGATION_CONTRACT_VERSION = 'work-socket-delegation-v1';
export const DELEGATION_LEVELS = Object.freeze(['vision', 'goal', 'task']);
export const DEFAULT_BUDGET_PRESSURE_FRACTION = 0.8;
export const MAX_CHECKPOINT_TEXT = 3000;
export const MAX_CHECKPOINT_ITEMS = 32;
export const MAX_JOURNAL_ENTRIES = 50;
export const ACCOUNTING_METHOD_CONSERVATIVE = 'utf8-byte-upper-bound-v1';
export const VALID_CHECKPOINT_STATUSES = Object.freeze([
  'in_progress',
  'partially_completed',
  'blocked',
  'ready_for_handoff',
  'completed',
]);
export const VALID_INTERACTION_MODALITIES = Object.freeze(['conversation', 'planning', 'work']);

const asText = (value, name, max = MAX_CHECKPOINT_TEXT, optional = false) => {
  if (optional && (value === null || value === undefined || value === '')) return null;
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(name + ' must be non-empty text');
  const text = value.trim();
  if (text.length > max) throw new RangeError(name + ' exceeds ' + max + ' characters');
  return text;
};

const asList = (value, name, maxItems = MAX_CHECKPOINT_ITEMS) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new TypeError(name + ' must be an array of at most ' + maxItems + ' items');
  }
  return value.map((item, index) => asText(item, name + '[' + index + ']', 1000));
};

const safeCount = (value, name) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(name + ' must be a non-negative safe integer');
  return n;
};

export function getDelegationBoundary(level) {
  const normalized = String(level || '').trim().toLowerCase();
  if (!DELEGATION_LEVELS.includes(normalized)) throw new TypeError('Unsupported WorkNode level: ' + normalized);
  if (normalized === 'vision') {
    return Object.freeze({
      parentLevel: 'vision',
      childLevel: 'goal',
      mayDecompose: true,
      requiresCanonicalAtomization: false,
      responsibility: 'Overall direction and outcome ownership; decompose separable strategic tracks into child Goals.',
    });
  }
  if (normalized === 'goal') {
    return Object.freeze({
      parentLevel: 'goal',
      childLevel: 'task',
      mayDecompose: true,
      requiresCanonicalAtomization: false,
      responsibility: 'Implementation strategy and outcome ownership; decompose separable implementation work into child Tasks.',
    });
  }
  return Object.freeze({
    parentLevel: 'task',
    childLevel: 'task',
    mayDecompose: true,
    requiresCanonicalAtomization: true,
    responsibility: 'Bounded implementation; only further decompose through the canonical socket-atomisation contract when necessary.',
  });
}

/**
 * Aligns delegation operations with PR #1968's three-modality Conversation/Planning/Work boundary.
 * Does not introduce a competing routing system.
 */
export function validateDelegationModality(modality, operation = 'inspect') {
  if (modality === undefined || modality === null || modality === '') {
    return Object.freeze({ allowed: true, modality: null, operation });
  }
  const normalized = String(modality).trim().toLowerCase();
  if (!VALID_INTERACTION_MODALITIES.includes(normalized)) {
    throw new TypeError('Unsupported interaction modality: ' + normalized);
  }
  const op = String(operation || 'inspect').trim().toLowerCase();
  const isPlanningMutation = ['decompose_vision', 'decompose_goal', 'plan_children'].includes(op);
  const isWorkExecution = ['claim', 'checkpoint', 'handoff', 'release', 'atomize_task', 'execute'].includes(op);

  if (normalized === 'conversation' && (isPlanningMutation || isWorkExecution)) {
    return Object.freeze({
      allowed: false,
      modality: normalized,
      operation: op,
      code: 'conversation_is_read_only',
      reason: 'Conversation modality is read-only and cannot mutate planning nodes or execute WorkSockets.',
    });
  }
  if (normalized === 'planning' && isWorkExecution) {
    return Object.freeze({
      allowed: false,
      modality: normalized,
      operation: op,
      code: 'execution_requires_work_modality',
      reason: 'Claiming, checkpointing, task atomisation, and handoff execution require the work modality.',
    });
  }
  return Object.freeze({ allowed: true, modality: normalized, operation: op });
}

function normalizeProviderUsage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const inputTokens = safeCount(raw.inputTokens ?? raw.input_tokens ?? raw.promptTokens ?? 0, 'providerUsage.inputTokens');
  const outputTokens = safeCount(raw.outputTokens ?? raw.output_tokens ?? raw.completionTokens ?? 0, 'providerUsage.outputTokens');
  const totalTokens = safeCount(raw.totalTokens ?? raw.total_tokens ?? (inputTokens + outputTokens), 'providerUsage.totalTokens');
  const maxTokens = safeCount(raw.maxTokens ?? raw.max_tokens ?? raw.contextWindowTokens ?? 0, 'providerUsage.maxTokens');
  const pressure = maxTokens > 0 ? totalTokens / maxTokens : null;
  const exceeded = maxTokens > 0 ? totalTokens > maxTokens : false;
  return Object.freeze({
    provider: raw.provider ? asText(String(raw.provider), 'providerUsage.provider', 80) : null,
    modelId: raw.modelId || raw.model_id ? asText(String(raw.modelId || raw.model_id), 'providerUsage.modelId', 120) : null,
    inputTokens,
    outputTokens,
    totalTokens,
    maxTokens,
    pressure,
    exceeded,
  });
}

/**
 * Validate the authoritative server-persisted budget snapshot.
 * Estimates and caller-supplied snapshots are never authorization credentials.
 * Preserves the distinction between conservative UTF-8 byte upper-bound accounting and exact provider tokenization.
 */
export function normalizeBudgetSnapshot(raw = {}) {
  if (raw === null || raw === undefined) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('budget snapshot must be an object');
  const maxInputTokens = safeCount(raw.maxInputTokens ?? raw.max_input ?? raw.maxInput ?? raw.inputLimit ?? 0, 'maxInputTokens');
  const maxOutputTokens = safeCount(raw.maxOutputTokens ?? raw.max_output ?? raw.maxOutput ?? raw.outputLimit ?? 0, 'maxOutputTokens');
  const maxTotalTokens = safeCount(raw.maxTotalTokens ?? raw.max_total ?? raw.maxTotal ?? raw.maxUsableTokens ?? 0, 'maxTotalTokens');
  const inputUsedTokens = safeCount(raw.inputUsedTokens ?? raw.input_used ?? raw.inputUsed ?? raw.inputTokens ?? 0, 'inputUsedTokens');
  const outputUsedTokens = safeCount(raw.outputUsedTokens ?? raw.output_used ?? raw.outputUsed ?? raw.outputTokens ?? 0, 'outputUsedTokens');
  const totalUsedTokens = inputUsedTokens + outputUsedTokens;
  const providerUsage = normalizeProviderUsage(raw.providerUsage ?? raw.provider_usage ?? null);
  const accountingMethod = raw.accountingMethod || raw.tokenizerId || ACCOUNTING_METHOD_CONSERVATIVE;
  const overflowReported = Boolean(raw.overflowReported ?? raw.overflow_reported ?? false);

  if (!maxInputTokens || !maxOutputTokens || !maxTotalTokens) {
    const providerExceeded = Boolean(providerUsage?.exceeded);
    const providerPressure = providerUsage?.pressure ?? null;
    const status = overflowReported || providerExceeded
      ? 'exceeded'
      : providerPressure !== null && providerPressure >= DEFAULT_BUDGET_PRESSURE_FRACTION
        ? 'approaching_limit'
        : 'budget_unconfigured';
    return Object.freeze({
      configured: false,
      budgetKnown: false,
      assumeUnlimited: false,
      inputUsedTokens,
      outputUsedTokens,
      totalUsedTokens,
      maxInputTokens,
      maxOutputTokens,
      maxTotalTokens,
      remainingInputTokens: null,
      remainingOutputTokens: null,
      remainingTotalTokens: null,
      pressure: providerPressure,
      conservativePressure: null,
      providerUsage,
      overflowReported,
      accountingMethod,
      isExactProviderTokenization: false,
      authoritativeSource: 'server_persisted_budget',
      callerSnapshotTrustedForAuth: false,
      admitAdditionalContext: status !== 'exceeded',
      status,
    });
  }

  const conservativePressure = Math.max(
    inputUsedTokens / maxInputTokens,
    outputUsedTokens / maxOutputTokens,
    totalUsedTokens / maxTotalTokens,
  );
  const pressure = providerUsage?.pressure !== null && providerUsage?.pressure !== undefined
    ? Math.max(conservativePressure, providerUsage.pressure)
    : conservativePressure;
  const conservativeExceeded = inputUsedTokens > maxInputTokens
    || outputUsedTokens > maxOutputTokens
    || totalUsedTokens > maxTotalTokens;
  const atHardLimit = inputUsedTokens >= maxInputTokens
    || outputUsedTokens >= maxOutputTokens
    || totalUsedTokens >= maxTotalTokens;
  const exceeded = conservativeExceeded || overflowReported || Boolean(providerUsage?.exceeded) || atHardLimit && Boolean(raw.hardLimitReached);

  return Object.freeze({
    configured: true,
    budgetKnown: true,
    assumeUnlimited: false,
    inputUsedTokens,
    outputUsedTokens,
    totalUsedTokens,
    maxInputTokens,
    maxOutputTokens,
    maxTotalTokens,
    remainingInputTokens: Math.max(0, maxInputTokens - inputUsedTokens),
    remainingOutputTokens: Math.max(0, maxOutputTokens - outputUsedTokens),
    remainingTotalTokens: Math.max(0, maxTotalTokens - totalUsedTokens),
    pressure,
    conservativePressure,
    providerUsage,
    overflowReported,
    accountingMethod,
    isExactProviderTokenization: false,
    authoritativeSource: 'server_persisted_budget',
    callerSnapshotTrustedForAuth: false,
    admitAdditionalContext: !exceeded,
    status: exceeded
      ? 'exceeded'
      : pressure >= DEFAULT_BUDGET_PRESSURE_FRACTION
        ? 'approaching_limit'
        : 'within_budget',
  });
}

export function evaluateDelegationPressure({
  level,
  budget = {},
  hasUnfinishedWork = true,
  threshold = DEFAULT_BUDGET_PRESSURE_FRACTION,
} = {}) {
  const boundary = getDelegationBoundary(level);
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
    throw new RangeError('threshold must be in (0, 1]');
  }
  const snapshot = normalizeBudgetSnapshot(budget);
  if (snapshot.status === 'exceeded') {
    return Object.freeze({
      action: 'checkpoint_required',
      reason: 'budget_exceeded',
      boundary,
      budget: snapshot,
      mayContinueCurrentSocket: false,
      admitAdditionalContext: false,
      assumeUnlimited: false,
    });
  }
  if (!hasUnfinishedWork) {
    return Object.freeze({
      action: 'continue_or_finalize',
      reason: 'no_unfinished_work',
      boundary,
      budget: snapshot,
      mayContinueCurrentSocket: true,
      admitAdditionalContext: true,
      assumeUnlimited: false,
    });
  }
  if (snapshot.pressure !== null && snapshot.pressure >= threshold) {
    return Object.freeze({
      action: 'prepare_handoff',
      reason: 'budget_approaching_limit',
      boundary,
      budget: snapshot,
      mayContinueCurrentSocket: true,
      admitAdditionalContext: true,
      assumeUnlimited: false,
    });
  }
  return Object.freeze({
    action: 'continue_at_assigned_level',
    reason: snapshot.configured ? 'budget_available' : 'budget_unconfigured',
    boundary,
    budget: snapshot,
    mayContinueCurrentSocket: true,
    admitAdditionalContext: true,
    assumeUnlimited: false,
    budgetKnown: snapshot.configured,
  });
}

export function normalizeProgressCheckpoint(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('checkpoint must be an object');
  const status = String(raw.status || 'in_progress').trim().toLowerCase();
  if (!VALID_CHECKPOINT_STATUSES.includes(status)) {
    throw new TypeError('Unsupported checkpoint status: ' + status);
  }
  const budget = normalizeBudgetSnapshot(raw.budget || {});
  const recordedAt = raw.recordedAt ?? raw.timestamp ?? null;
  return Object.freeze({
    schemaVersion: 1,
    agentId: asText(raw.agentId, 'agentId', 160),
    sessionId: asText(raw.sessionId ?? raw.session_id, 'sessionId', 160, true),
    status,
    summary: asText(raw.summary, 'summary'),
    completed: asList(raw.completed, 'completed'),
    remaining: asList(raw.remaining, 'remaining'),
    findings: asList(raw.findings, 'findings'),
    blockers: asList(raw.blockers, 'blockers'),
    evidenceRefs: asList(raw.evidenceRefs ?? raw.evidence_refs, 'evidenceRefs'),
    nextAction: asText(raw.nextAction ?? raw.next_action, 'nextAction', 1200, true),
    handoffReason: asText(raw.handoffReason ?? raw.handoff_reason ?? raw.reasonForHandoff, 'handoffReason', 500, true),
    budget,
    recordedAt: recordedAt ? asText(String(recordedAt), 'recordedAt', 60) : null,
  });
}

export function buildDelegationGuidance({
  level,
  title = 'this WorkSocket',
  budget = {},
  hasUnfinishedWork = true,
  modality = null,
  socketId = null,
  threshold = DEFAULT_BUDGET_PRESSURE_FRACTION,
} = {}) {
  const decision = evaluateDelegationPressure({ level, budget, hasUnfinishedWork, threshold });
  const boundary = decision.boundary;
  const levelSpecificInstruction = boundary.parentLevel === 'vision'
    ? 'Stay at the Vision level: own overall direction and decompose separable outcomes into child Goals with explicit acceptance criteria and dependencies.'
    : boundary.parentLevel === 'goal'
      ? 'Stay at the Goal level: own implementation strategy and decompose separable execution tracks into bounded child Tasks with dependencies and acceptance criteria.'
      : 'Stay at the Task level: execute bounded implementation and use canonical socket atomisation only when further decomposition is necessary.';

  const budgetInstruction = decision.action === 'checkpoint_required'
    ? 'Hard context-budget limit reached: stop admitting additional context or output, persist the last safely admitted checkpoint while the claim is valid, release the claim through the canonical fenced release RPC, and prepare a continuation handoff.'
    : decision.action === 'prepare_handoff'
      ? 'Context budget is at or above 80% with unfinished work remaining: prepare a structured append-only checkpoint, confirm persistence, release the active claim, and return a bounded continuation envelope.'
      : decision.reason === 'budget_unconfigured'
        ? 'Authoritative server-side context budget is unconfigured/unknown: do not assume unlimited capacity; keep work bounded and persist checkpoints before approaching session limits.'
        : 'Context budget is within limits (<80%): continue executing at the assigned abstraction level and delegate lower-level work cleanly.';

  return Object.freeze({
    contractVersion: WORK_SOCKET_DELEGATION_CONTRACT_VERSION,
    modality: 'delegation_guidance',
    interactionModality: modality ? String(modality).trim().toLowerCase() : null,
    deterministic: true,
    socketId: socketId ? String(socketId) : null,
    socketTitle: String(title),
    assignedLevel: boundary.parentLevel,
    childLevel: boundary.childLevel,
    requiresCanonicalAtomization: Boolean(boundary.requiresCanonicalAtomization),
    decision,
    instructions: Object.freeze([
      levelSpecificInstruction,
      budgetInstruction,
      'Persist progress and evidence in the append-only journal (public.task_events via canonical fenced heartbeat/checkpoint) before handing work off. Never misuse task_ledger_record_handoff while a claim is active.',
      'ATAX stores durable state and handoff context; it does not create, schedule, or host the next agent. The external orchestrator/agent decides who continues.',
      'Never claim completion from a checkpoint. Completion still requires the canonical submission and independent verification path.',
    ]),
    recommendedAction: decision.action,
    ataxSpawnsAgents: false,
    externalOrchestratorRequired: true,
  });
}

function normalizeRelationRef(item) {
  if (!item) return null;
  if (typeof item === 'string') return { id: item };
  if (typeof item === 'object') {
    return {
      id: item.id ?? item.socketId ?? item.socket_id ?? null,
      level: item.level ?? item.socketType ?? item.socket_type ?? null,
      title: item.title ?? null,
      status: item.status ?? null,
    };
  }
  return null;
}

export function buildContinuationContext({
  socket,
  parentSocket = null,
  childSockets = [],
  latestCheckpoint = null,
  journal = [],
  journalMeta = {},
  acceptance = [],
  dependencies = [],
  budget = {},
  verification = {},
  isolation = {},
} = {}) {
  const socketId = asText(socket?.id ?? socket?.socketId, 'socket.id', 160);
  const boundary = getDelegationBoundary(socket?.level ?? socket?.socketType);
  const normalizedBudget = normalizeBudgetSnapshot(budget);
  const normalizedCheckpoint = latestCheckpoint ? normalizeProgressCheckpoint(latestCheckpoint) : null;
  const safeJournal = Array.isArray(journal) ? journal.slice(-MAX_JOURNAL_ENTRIES) : [];
  const safeChildren = Array.isArray(childSockets) ? childSockets.slice(0, MAX_CHECKPOINT_ITEMS).map(normalizeRelationRef).filter(Boolean) : [];
  const safeAcceptance = Array.isArray(acceptance) ? acceptance.slice(0, MAX_CHECKPOINT_ITEMS) : [];
  const safeDependencies = Array.isArray(dependencies) ? dependencies.slice(0, MAX_CHECKPOINT_ITEMS) : [];

  return Object.freeze({
    contractVersion: WORK_SOCKET_DELEGATION_CONTRACT_VERSION,
    retrievalMode: 'bounded_lazy',
    socket: Object.freeze({
      id: socketId,
      level: boundary.parentLevel,
      title: socket?.title ? String(socket.title) : socketId,
      description: socket?.description ? String(socket.description).slice(0, MAX_CHECKPOINT_TEXT) : null,
      status: String(socket?.status || 'unknown'),
      systemKey: socket?.systemKey ?? socket?.system_key ?? null,
      workingBrainId: isolation?.workingBrainId ?? socket?.workingBrainId ?? socket?.working_brain_id ?? null,
    }),
    relationships: Object.freeze({
      parent: normalizeRelationRef(parentSocket ?? socket?.parent ?? null),
      children: Object.freeze(safeChildren),
    }),
    latestCheckpoint: normalizedCheckpoint,
    journal: Object.freeze(safeJournal),
    journalMeta: Object.freeze({
      limit: Number(journalMeta.limit ?? MAX_JOURNAL_ENTRIES),
      returned: safeJournal.length,
      totalCount: journalMeta.totalCount ?? safeJournal.length,
      truncated: Boolean(journalMeta.truncated ?? (Array.isArray(journal) && journal.length > MAX_JOURNAL_ENTRIES)),
      nextCursor: journalMeta.nextCursor ?? null,
      appendOnly: true,
    }),
    completedWork: normalizedCheckpoint ? normalizedCheckpoint.completed : Object.freeze([]),
    remainingWork: normalizedCheckpoint ? normalizedCheckpoint.remaining : Object.freeze([]),
    findings: normalizedCheckpoint ? normalizedCheckpoint.findings : Object.freeze([]),
    blockers: normalizedCheckpoint ? normalizedCheckpoint.blockers : Object.freeze([]),
    evidenceRefs: normalizedCheckpoint ? normalizedCheckpoint.evidenceRefs : Object.freeze([]),
    acceptance: Object.freeze(safeAcceptance),
    dependencies: Object.freeze(safeDependencies),
    budget: normalizedBudget,
    verification: Object.freeze({
      status: String(verification.status || 'pending_independent_verification'),
      selfVerificationAllowed: false,
      verifierMustDifferFromExecutor: true,
      verifierId: verification.verifierId ?? verification.verifier_id ?? null,
    }),
    isolation: Object.freeze({
      principalId: isolation?.principalId ?? null,
      workingBrainId: isolation?.workingBrainId ?? socket?.workingBrainId ?? socket?.working_brain_id ?? null,
      enforced: true,
    }),
    dispatch: Object.freeze({ owner: 'external_orchestrator', performedByAtax: false }),
  });
}

export function buildExternalHandoffEnvelope({
  socketId,
  level,
  socket = null,
  parentSocket = null,
  childSockets = [],
  checkpoint,
  journal = [],
  journalMeta = {},
  acceptance = [],
  dependencies = [],
  budget = null,
  verification = {},
  isolation = {},
} = {}) {
  const normalizedSocketId = asText(socketId ?? socket?.id, 'socketId', 160);
  const normalizedCheckpoint = normalizeProgressCheckpoint(checkpoint);
  const boundary = getDelegationBoundary(level ?? socket?.level);
  if (!Array.isArray(journal)) throw new TypeError('journal must be an array');
  if (!Array.isArray(acceptance)) throw new TypeError('acceptance must be an array');
  if (!Array.isArray(dependencies)) throw new TypeError('dependencies must be an array');

  const continuation = buildContinuationContext({
    socket: {
      ...(socket && typeof socket === 'object' ? socket : {}),
      id: normalizedSocketId,
      level: boundary.parentLevel,
    },
    parentSocket,
    childSockets,
    latestCheckpoint: normalizedCheckpoint,
    journal,
    journalMeta,
    acceptance,
    dependencies,
    budget: budget ?? normalizedCheckpoint.budget,
    verification,
    isolation,
  });

  return Object.freeze({
    contractVersion: WORK_SOCKET_DELEGATION_CONTRACT_VERSION,
    handoffKind: 'external_transient_agent_continuation',
    socket: continuation.socket,
    relationships: continuation.relationships,
    checkpoint: normalizedCheckpoint,
    journal: continuation.journal,
    journalMeta: continuation.journalMeta,
    acceptance: continuation.acceptance,
    dependencies: continuation.dependencies,
    budget: continuation.budget,
    verification: continuation.verification,
    isolation: continuation.isolation,
    nextAgentContext: Object.freeze({
      required: Object.freeze([
        'parent and child WorkSocket relationships',
        'socket snapshot',
        'latest checkpoint',
        'append-only journal',
        'completed work',
        'remaining work',
        'findings',
        'blockers',
        'acceptance criteria',
        'dependencies',
        'evidence references',
        'budget snapshot',
        'independent verification requirements',
      ]),
      instruction: 'Resume from persisted state; do not repeat completed work without evidence that it is invalid.',
    }),
    dispatch: Object.freeze({ owner: 'external_orchestrator', performedByAtax: false }),
  });
}
