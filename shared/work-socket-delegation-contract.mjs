/**
 * WorkSocket delegation contract.
 * ATAX persists the work graph, checkpoints, evidence and budget state.
 * It does not create, schedule or host agents; an external orchestrator owns assignment.
 */
export const WORK_SOCKET_DELEGATION_CONTRACT_VERSION = 'work-socket-delegation-v1';
export const DELEGATION_LEVELS = Object.freeze(['vision', 'goal', 'task']);
export const DEFAULT_BUDGET_PRESSURE_FRACTION = 0.8;
export const MAX_CHECKPOINT_TEXT = 3000;
export const MAX_CHECKPOINT_ITEMS = 32;

const asText = (value, name, max = MAX_CHECKPOINT_TEXT, optional = false) => {
  if (optional && (value === null || value === undefined || value === '')) return null;
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(name + ' must be non-empty text');
  const text = value.trim();
  if (text.length > max) throw new RangeError(name + ' exceeds ' + max + ' characters');
  return text;
};
const asList = (value, name, maxItems = MAX_CHECKPOINT_ITEMS) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maxItems) throw new TypeError(name + ' must be an array of at most ' + maxItems + ' items');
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
  if (normalized === 'vision') return Object.freeze({ parentLevel: 'vision', childLevel: 'goal', mayDecompose: true });
  if (normalized === 'goal') return Object.freeze({ parentLevel: 'goal', childLevel: 'task', mayDecompose: true });
  return Object.freeze({ parentLevel: 'task', childLevel: 'task', mayDecompose: true, requiresCanonicalAtomization: true });
}

/** Validate the authoritative persisted budget snapshot; estimates are not authorization credentials. */
export function normalizeBudgetSnapshot(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('budget snapshot must be an object');
  const maxInputTokens = safeCount(raw.maxInputTokens ?? raw.max_input ?? raw.maxInput ?? 0, 'maxInputTokens');
  const maxOutputTokens = safeCount(raw.maxOutputTokens ?? raw.max_output ?? raw.maxOutput ?? 0, 'maxOutputTokens');
  const maxTotalTokens = safeCount(raw.maxTotalTokens ?? raw.max_total ?? raw.maxTotal ?? 0, 'maxTotalTokens');
  const inputUsedTokens = safeCount(raw.inputUsedTokens ?? raw.input_used ?? raw.inputUsed ?? 0, 'inputUsedTokens');
  const outputUsedTokens = safeCount(raw.outputUsedTokens ?? raw.output_used ?? raw.outputUsed ?? 0, 'outputUsedTokens');
  const totalUsedTokens = inputUsedTokens + outputUsedTokens;
  if (!maxInputTokens || !maxOutputTokens || !maxTotalTokens) {
    return Object.freeze({ configured: false, inputUsedTokens, outputUsedTokens, totalUsedTokens,
      maxInputTokens, maxOutputTokens, maxTotalTokens, pressure: null, status: 'budget_unconfigured' });
  }
  const pressure = Math.max(inputUsedTokens / maxInputTokens, outputUsedTokens / maxOutputTokens, totalUsedTokens / maxTotalTokens);
  const exceeded = inputUsedTokens > maxInputTokens || outputUsedTokens > maxOutputTokens || totalUsedTokens > maxTotalTokens;
  return Object.freeze({
    configured: true, inputUsedTokens, outputUsedTokens, totalUsedTokens,
    maxInputTokens, maxOutputTokens, maxTotalTokens, pressure,
    status: exceeded ? 'exceeded' : pressure >= DEFAULT_BUDGET_PRESSURE_FRACTION ? 'approaching_limit' : 'within_budget',
    remainingTotalTokens: Math.max(0, maxTotalTokens - totalUsedTokens),
  });
}

export function evaluateDelegationPressure({ level, budget = {}, hasUnfinishedWork = true, threshold = DEFAULT_BUDGET_PRESSURE_FRACTION } = {}) {
  const boundary = getDelegationBoundary(level);
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0 || threshold > 1) throw new RangeError('threshold must be in (0, 1]');
  const snapshot = normalizeBudgetSnapshot(budget);
  if (!hasUnfinishedWork) return Object.freeze({ action: 'continue_or_finalize', reason: 'no_unfinished_work', boundary, budget: snapshot });
  if (snapshot.status === 'exceeded') return Object.freeze({ action: 'checkpoint_required', reason: 'budget_exceeded', boundary, budget: snapshot, mayContinueCurrentSocket: false });
  if (snapshot.configured && snapshot.pressure >= threshold) return Object.freeze({ action: 'prepare_handoff', reason: 'budget_approaching_limit', boundary, budget: snapshot, mayContinueCurrentSocket: true });
  return Object.freeze({ action: 'continue_at_assigned_level', reason: snapshot.configured ? 'budget_available' : 'budget_unconfigured', boundary, budget: snapshot });
}

export function normalizeProgressCheckpoint(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('checkpoint must be an object');
  const status = String(raw.status || 'in_progress').trim().toLowerCase();
  if (!['in_progress', 'partially_completed', 'blocked', 'ready_for_handoff', 'completed'].includes(status)) throw new TypeError('Unsupported checkpoint status: ' + status);
  const budget = normalizeBudgetSnapshot(raw.budget || {});
  return Object.freeze({
    schemaVersion: 1,
    agentId: asText(raw.agentId, 'agentId', 160),
    status,
    summary: asText(raw.summary, 'summary'),
    completed: asList(raw.completed, 'completed'),
    remaining: asList(raw.remaining, 'remaining'),
    findings: asList(raw.findings, 'findings'),
    blockers: asList(raw.blockers, 'blockers'),
    evidenceRefs: asList(raw.evidenceRefs, 'evidenceRefs'),
    nextAction: asText(raw.nextAction, 'nextAction', 1200, true),
    budget,
    recordedAt: raw.recordedAt ? asText(raw.recordedAt, 'recordedAt', 60) : null,
  });
}

export function buildDelegationGuidance({ level, title = 'this WorkSocket', budget = {}, hasUnfinishedWork = true } = {}) {
  const decision = evaluateDelegationPressure({ level, budget, hasUnfinishedWork });
  const boundary = decision.boundary;
  return Object.freeze({
    contractVersion: WORK_SOCKET_DELEGATION_CONTRACT_VERSION,
    modality: 'delegation_guidance',
    socketTitle: String(title),
    assignedLevel: boundary.parentLevel,
    childLevel: boundary.childLevel,
    decision,
    instructions: Object.freeze([
      'Stay responsible for the assigned ' + boundary.parentLevel + ' level; do not absorb every lower-level implementation detail.',
      'Decompose separable lower-level outcomes into child WorkSockets with explicit acceptance criteria, dependencies and verification requirements.',
      'Persist progress and evidence before handing work off. The next agent must receive the latest checkpoint and relevant journal history.',
      'ATAX stores state and handoff context; it does not create, schedule or host the next agent. The external orchestrator/agent decides who continues.',
      'Never claim completion from a checkpoint. Completion still requires the canonical submission and verification path.',
    ]),
    recommendedAction: decision.action,
    ataxSpawnsAgents: false,
  });
}

export function buildExternalHandoffEnvelope({ socketId, level, checkpoint, journal = [], acceptance = [], verification = {} } = {}) {
  const normalizedSocketId = asText(socketId, 'socketId', 160);
  const normalizedCheckpoint = normalizeProgressCheckpoint(checkpoint);
  const boundary = getDelegationBoundary(level);
  if (!Array.isArray(journal)) throw new TypeError('journal must be an array');
  if (!Array.isArray(acceptance)) throw new TypeError('acceptance must be an array');
  return Object.freeze({
    contractVersion: WORK_SOCKET_DELEGATION_CONTRACT_VERSION,
    handoffKind: 'external_transient_agent_continuation',
    socket: { id: normalizedSocketId, level: boundary.parentLevel },
    checkpoint: normalizedCheckpoint,
    journal: journal.slice(-50),
    acceptance: acceptance.slice(0, MAX_CHECKPOINT_ITEMS),
    verification: { status: String(verification.status || 'pending_independent_verification'), selfVerificationAllowed: false },
    nextAgentContext: {
      required: ['socket snapshot', 'latest checkpoint', 'append-only journal', 'remaining work', 'blockers', 'acceptance criteria', 'evidence references', 'budget snapshot'],
      instruction: 'Resume from persisted state; do not repeat completed work without evidence that it is invalid.',
    },
    dispatch: { owner: 'external_orchestrator', performedByAtax: false },
  });
}
