/**
 * Canonical contracts for hierarchical WorkSocket delegation, append-only
 * progress continuity, per-agent-run context budgets, and handoff envelopes.
 *
 * Architectural invariant: ATAX is the durable substrate, never an agent host
 * or scheduler. This module never spawns, schedules, hosts, or selects an agent.
 */
export const AGENT_WORK_CONTINUITY_VERSION = 'agent-work-continuity-v1';
export const SOCKET_LEVELS = Object.freeze(['vision', 'goal', 'task']);
export const SOCKET_CHILD_LEVEL = Object.freeze({ vision: 'goal', goal: 'task', task: null });
export const JOURNAL_STATUSES = Object.freeze([
  'started',
  'in_progress',
  'partially_completed',
  'blocked',
  'ready_for_handoff',
  'completed',
  'failed',
  'cancelled',
]);
export const JOURNAL_EVENT_TYPES = Object.freeze([
  'agent_started',
  'progress',
  'finding',
  'blocker',
  'budget_warning',
  'handoff_prepared',
  'agent_released',
  'verification_result',
]);
export const ACCOUNTING_MODES = Object.freeze([
  'provider_reported',
  'estimated',
  'bounded_turn_fallback',
]);
export const BUDGET_STATES = Object.freeze([
  'within_budget',
  'handoff_recommended',
  'exhausted',
  'closed',
]);
export const DEFAULT_WARNING_RATIO = 0.2;
export const DEFAULT_BOUNDED_JOURNAL_WINDOW = 10;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class AgentWorkContinuityError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentWorkContinuityError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));

/**
 * Scrubs common bearer tokens, API keys, JWTs, and secret assignments before
 * persisting journal text or metadata.
 */
export function scrubSensitiveText(raw) {
  if (typeof raw !== 'string') return raw;
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '[REDACTED]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
    .replace(/\bsb_secret_[A-Za-z0-9._-]{16,}\b/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]')
    .replace(/((?:password|secret|api[_-]?key|access[_-]?token|refresh[_-]?token)\s*[:=]\s*)([^\s,;'"`]{4,})/gi, '$1[REDACTED]');
}

export function scrubSensitiveMetadata(value, depth = 0) {
  if (depth > 5 || value == null) return value;
  if (typeof value === 'string') return scrubSensitiveText(value).slice(0, 2000);
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => scrubSensitiveMetadata(item, depth + 1));
  if (isRecord(value)) {
    const out = {};
    for (const [key, val] of Object.entries(value).slice(0, 50)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (/(?:^|_)(?:password|secret|token|api_?key|authorization|private_?key)(?:$|_)/i.test(key) && typeof val === 'string' && val.length > 0) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = scrubSensitiveMetadata(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}

const textField = (v, field, max = 4000, required = false, { scrub = false } = {}) => {
  if (v == null && !required) return null;
  if (typeof v !== 'string' || (required && !v.trim()) || v.length > max) {
    throw new AgentWorkContinuityError(
      'invalid_field',
      field + ' must be a ' + (required ? 'non-empty ' : '') + 'string up to ' + max + ' characters.',
    );
  }
  const trimmed = v.trim();
  return scrub ? scrubSensitiveText(trimmed).slice(0, max) : trimmed;
};

const listField = (v, field, maxItems = 30, { scrub = false } = {}) => {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > maxItems) {
    throw new AgentWorkContinuityError(
      'invalid_field',
      field + ' must be an array with at most ' + maxItems + ' entries.',
    );
  }
  return v.map((item, i) => textField(item, field + '[' + i + ']', 2000, true, { scrub }));
};

export function normalizeSocketLevel(value) {
  const level = String(value || '').trim().toLowerCase();
  if (!SOCKET_LEVELS.includes(level)) {
    throw new AgentWorkContinuityError(
      'unsupported_socket_level',
      'WorkSocket level must be vision, goal, or task.',
      { value },
    );
  }
  return level;
}

export function normalizeAccountingMode(value, fallback = 'provider_reported') {
  if (value == null || value === '') return fallback;
  const mode = String(value).trim().toLowerCase();
  if (!ACCOUNTING_MODES.includes(mode)) {
    throw new AgentWorkContinuityError(
      'invalid_accounting_mode',
      'accounting_mode must be provider_reported, estimated, or bounded_turn_fallback.',
      { value },
    );
  }
  return mode;
}

/**
 * Compact general hierarchy rule returned for hydrate-only requests when no
 * specific WorkSocket is selected yet.
 */
export function buildGeneralHierarchyGuidance() {
  return {
    contract_version: AGENT_WORK_CONTINUITY_VERSION,
    socket_type: null,
    socket_id: null,
    hierarchy: {
      vision: 'Establish outcomes, scope, constraints, and success definition; delegate Goals.',
      goal: 'Establish strategy, milestones, dependencies, and acceptance criteria; delegate Tasks.',
      task: 'Complete one bounded executable unit with evidence; return oversized work to the parent Goal for sibling Task decomposition.',
    },
    delegation: {
      selective_parallel: true,
      criteria: [
        'Work is genuinely separable into independent units.',
        'Dependencies and acceptance criteria are explicit.',
        'Parent owner remains accountable for integration and verification.',
        'Coordination cost is justified and respects concurrency, quota, deadlines, and claim leases.',
      ],
      external_agent_host_required: true,
      atax_spawns_agents: false,
    },
    continuity: {
      append_progress_before_release: true,
      include_incomplete_work: true,
      next_agent_must_read_journal: true,
      preserve_claim_and_fencing_rules: true,
      independent_verification_required: true,
    },
    budget: {
      scope: 'per_agent_run_per_work_socket',
      checkpoint_before_exhaustion: true,
      hard_stop_at_exhaustion: true,
      target_remaining_ratio: DEFAULT_WARNING_RATIO,
    },
  };
}

/**
 * Universal level-aware delegation guidance shared across external MCP clients
 * and transient inference execution paths.
 */
export function buildDelegationGuidance({
  socketType,
  socketId = null,
  remainingBudgetRatio = null,
  warningRatio = DEFAULT_WARNING_RATIO,
} = {}) {
  const level = normalizeSocketLevel(socketType);
  const childLevel = SOCKET_CHILD_LEVEL[level];
  const hasBudgetObservation =
    remainingBudgetRatio !== null &&
    remainingBudgetRatio !== undefined &&
    remainingBudgetRatio !== '';
  const numericRatio = hasBudgetObservation ? Number(remainingBudgetRatio) : null;
  const effectiveWarningRatio =
    Number.isFinite(Number(warningRatio)) && Number(warningRatio) > 0 && Number(warningRatio) < 1
      ? Number(warningRatio)
      : DEFAULT_WARNING_RATIO;
  const exhausted = hasBudgetObservation && Number.isFinite(numericRatio) && numericRatio <= 0;
  const lowBudget = hasBudgetObservation && Number.isFinite(numericRatio) && numericRatio <= effectiveWarningRatio;

  const levelOwnership =
    level === 'vision'
      ? 'Establish outcomes, scope, constraints, and success definition at the Vision level, then delegate Goals.'
      : level === 'goal'
        ? 'Establish strategy, milestones, dependencies, and acceptance criteria at the Goal level, then delegate Tasks.'
        : 'Complete this bounded leaf Task with concrete evidence. Do not create Task children; return oversized work to the parent Goal for sibling Task decomposition.';

  return {
    contract_version: AGENT_WORK_CONTINUITY_VERSION,
    socket_type: level,
    socket_id: textField(socketId, 'socket_id', 160),
    responsibility: 'Remain accountable for the assigned ' + level + ' level and its acceptance criteria. ' + levelOwnership,
    delegation: {
      recommended: Boolean(childLevel) || lowBudget,
      child_socket_type: childLevel,
      selective_parallel: Boolean(childLevel),
      pattern: childLevel
        ? level + '_to_' + childLevel
        : 'task_is_leaf; coordinate parallel work through sibling tasks under the owning goal',
      instruction: childLevel
        ? 'Define the outcome and acceptance boundary at this ' +
          level +
          ' level, then selectively delegate separable lower-level ' +
          childLevel +
          ' work in parallel where coordination cost is justified. Do not personally absorb every lower-level implementation detail.'
        : 'Complete this bounded Task. If it is too large, record the decomposition need in the WorkSocket journal and ask the parent Goal owner to create sibling Task sockets; do not create Task children.',
      criteria: [
        'Work is genuinely separable with explicit dependencies and acceptance criteria.',
        'Parent owner retains accountability for cohesion and independent verification.',
        'Respect concurrency, provider quotas, deadlines, and canonical claim leases.',
      ],
      external_agent_host_required: true,
      atax_spawns_agents: false,
    },
    continuity: {
      append_progress_before_release: true,
      include_incomplete_work: true,
      next_agent_must_read_journal: true,
      preserve_claim_and_fencing_rules: true,
      independent_verification_required: true,
    },
    budget: {
      scope: 'per_agent_run_per_work_socket',
      checkpoint_before_exhaustion: true,
      hard_stop_at_exhaustion: true,
      handoff_required: exhausted,
      handoff_recommended: lowBudget,
      target_remaining_ratio: effectiveWarningRatio,
    },
  };
}

/**
 * Formats a buildDelegationGuidance() object into a compact normative prompt
 * block so external MCP clients and transient inference paths enforce the
 * exact same hierarchy, journaling, and budget rules.
 */
export function formatDelegationGuidancePrompt(guidance) {
  if (!isRecord(guidance)) return '';
  const level = guidance.socket_type ? String(guidance.socket_type).toUpperCase() : 'WORKSOCKET';
  const lines = [
    `[ATAX HIERARCHICAL DELEGATION & CONTINUITY — ${level}]`,
    guidance.responsibility || 'Remain at your assigned abstraction level.',
    guidance.delegation?.instruction || '',
    'Lifecycle rule: Both external hosts and ATAX quota-aware handoff/periodic agents can claim and continue open WorkSockets in Working Brains.',
    'Continuity rule: Read the WorkSocket journal before acting, never overwrite prior progress, append completed/remaining/findings/blockers/next_action/usage before release, and preserve independent verification (executor cannot verify its own work).',
    'Budget rule: Checkpoint and prepare handoff at the warning threshold; hard-stop new execution, checkpoint, and release the canonical claim at exhaustion.',
  ].filter(Boolean);
  return lines.join('\n');
}

export function normalizeJournalEntry(input = {}) {
  if (!isRecord(input)) {
    throw new AgentWorkContinuityError('invalid_journal_entry', 'Journal entry must be an object.');
  }
  const socketType = normalizeSocketLevel(input.socket_type ?? input.socketType);
  const status = String(input.status || 'in_progress').trim().toLowerCase();
  const eventType = String(input.event_type ?? input.eventType ?? 'progress').trim().toLowerCase();
  if (!JOURNAL_STATUSES.includes(status)) {
    throw new AgentWorkContinuityError('invalid_status', 'Unsupported journal status.', { status });
  }
  if (!JOURNAL_EVENT_TYPES.includes(eventType)) {
    throw new AgentWorkContinuityError('invalid_event_type', 'Unsupported journal event type.', { eventType });
  }
  const supersedesEntryId = textField(
    input.supersedes_entry_id ?? input.supersedesEntryId,
    'supersedes_entry_id',
    64,
  );
  if (supersedesEntryId && !UUID_REGEX.test(supersedesEntryId)) {
    throw new AgentWorkContinuityError(
      'invalid_field',
      'supersedes_entry_id must be a valid UUID.',
      { supersedesEntryId },
    );
  }
  const idempotencyKey = textField(
    input.idempotency_key ?? input.idempotencyKey,
    'idempotency_key',
    160,
  );

  const usage = isRecord(input.usage) ? input.usage : {};
  const normalizedUsage = {};
  for (const key of ['input_tokens', 'output_tokens', 'total_tokens', 'context_window_tokens']) {
    if (usage[key] == null) continue;
    const n = Number(usage[key]);
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new AgentWorkContinuityError(
        'invalid_usage',
        'usage.' + key + ' must be a non-negative safe integer.',
      );
    }
    normalizedUsage[key] = n;
  }
  if (usage.accounting_mode != null || usage.accountingMode != null) {
    normalizedUsage.accounting_mode = normalizeAccountingMode(
      usage.accounting_mode ?? usage.accountingMode,
    );
    normalizedUsage.estimated = normalizedUsage.accounting_mode !== 'provider_reported';
  } else if (usage.estimated != null) {
    normalizedUsage.estimated = Boolean(usage.estimated);
    normalizedUsage.accounting_mode = normalizedUsage.estimated ? 'estimated' : 'provider_reported';
  }
  if (
    normalizedUsage.total_tokens == null &&
    (normalizedUsage.input_tokens != null || normalizedUsage.output_tokens != null)
  ) {
    normalizedUsage.total_tokens = (normalizedUsage.input_tokens || 0) + (normalizedUsage.output_tokens || 0);
  }

  return {
    socket_type: socketType,
    socket_id: textField(input.socket_id ?? input.socketId, 'socket_id', 160, true),
    agent_id: textField(input.agent_id ?? input.agentId, 'agent_id', 160, true),
    agent_run_id: textField(input.agent_run_id ?? input.agentRunId, 'agent_run_id', 160, true),
    handoff_id: textField(input.handoff_id ?? input.handoffId, 'handoff_id', 160),
    supersedes_entry_id: supersedesEntryId,
    idempotency_key: idempotencyKey,
    event_type: eventType,
    status,
    summary: textField(input.summary, 'summary', 4000, true, { scrub: true }),
    completed: listField(input.completed, 'completed', 30, { scrub: true }),
    remaining: listField(input.remaining, 'remaining', 30, { scrub: true }),
    findings: listField(input.findings, 'findings', 30, { scrub: true }),
    blockers: listField(input.blockers, 'blockers', 30, { scrub: true }),
    next_action: textField(input.next_action ?? input.nextAction, 'next_action', 2000, false, { scrub: true }),
    usage: normalizedUsage,
    metadata: isRecord(input.metadata) ? scrubSensitiveMetadata(input.metadata) : {},
  };
}

/**
 * Builds a bounded hydration summary from newest-first journal entries so a
 * receiving agent can resume without unbounded context growth.
 */
export function buildBoundedJournalSummary(entries = [], { maxEntries = DEFAULT_BOUNDED_JOURNAL_WINDOW, nextCursor = null } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const cap = Math.max(1, Math.min(100, Number(maxEntries) || DEFAULT_BOUNDED_JOURNAL_WINDOW));
  const bounded = list.slice(0, cap);
  const latest = bounded.length ? bounded[0] : null;

  const completedSet = new Set();
  const findingsSet = new Set();
  // Walk oldest-to-newest within the bounded window so accumulated items stay chronological.
  for (let i = bounded.length - 1; i >= 0; i -= 1) {
    const item = bounded[i];
    if (Array.isArray(item?.completed)) {
      for (const c of item.completed) completedSet.add(String(c));
    }
    if (Array.isArray(item?.findings)) {
      for (const f of item.findings) findingsSet.add(String(f));
    }
  }

  return {
    total_returned: bounded.length,
    truncated: list.length > bounded.length || Boolean(nextCursor),
    latest_status: latest?.status ?? null,
    latest_event_type: latest?.event_type ?? null,
    latest_agent_id: latest?.agent_id ?? null,
    latest_agent_run_id: latest?.agent_run_id ?? null,
    latest_handoff_id: latest?.handoff_id ?? null,
    latest_summary: latest?.summary ?? null,
    completed_work: [...completedSet],
    remaining_work: Array.isArray(latest?.remaining) ? [...latest.remaining] : [],
    findings: [...findingsSet],
    blockers: Array.isArray(latest?.blockers) ? [...latest.blockers] : [],
    recommended_next_action: latest?.next_action ?? null,
    recent_entries: bounded,
    next_cursor: nextCursor ?? null,
  };
}

export function normalizeContextBudget(input = {}) {
  if (!isRecord(input)) {
    throw new AgentWorkContinuityError('invalid_budget', 'Context budget must be an object.');
  }
  const requestedMaxTokens = Number(input.max_tokens ?? input.maxTokens);
  const consumed = Number(input.consumed_tokens ?? input.consumedTokens ?? 0);
  const reserved = Number(input.reserved_tokens ?? input.reservedTokens ?? 0);
  const warningRatio = Number(input.warning_ratio ?? input.warningRatio ?? DEFAULT_WARNING_RATIO);
  const accountingMode = normalizeAccountingMode(
    input.accounting_mode ?? input.accountingMode,
    'provider_reported',
  );
  const requestedState = input.state != null ? String(input.state).trim().toLowerCase() : null;

  if (!Number.isSafeInteger(requestedMaxTokens) || requestedMaxTokens < 1) {
    throw new AgentWorkContinuityError('invalid_budget', 'max_tokens must be a positive safe integer.');
  }
  for (const [key, value] of [
    ['consumed_tokens', consumed],
    ['reserved_tokens', reserved],
  ]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new AgentWorkContinuityError('invalid_budget', key + ' must be a non-negative safe integer.');
    }
  }
  if (!Number.isFinite(warningRatio) || warningRatio <= 0 || warningRatio >= 1) {
    throw new AgentWorkContinuityError(
      'invalid_budget',
      'warning_ratio must be greater than 0 and less than 1.',
    );
  }
  if (requestedState && !BUDGET_STATES.includes(requestedState)) {
    throw new AgentWorkContinuityError('invalid_budget', 'Unsupported budget state.', { state: requestedState });
  }

  let effectiveMaxTokens = requestedMaxTokens;
  let parentCapped = false;
  const parentRemainingRaw = input.parent_remaining_tokens ?? input.parentRemainingTokens;
  if (parentRemainingRaw !== undefined && parentRemainingRaw !== null) {
    const parentRemaining = Number(parentRemainingRaw);
    if (!Number.isSafeInteger(parentRemaining) || parentRemaining < 0) {
      throw new AgentWorkContinuityError(
        'invalid_budget',
        'parent_remaining_tokens must be a non-negative safe integer.',
      );
    }
    if (parentRemaining === 0) {
      throw new AgentWorkContinuityError(
        'parent_budget_exhausted',
        'Parent context budget is exhausted; cannot allocate child budget.',
      );
    }
    if (effectiveMaxTokens > parentRemaining) {
      effectiveMaxTokens = parentRemaining;
      parentCapped = true;
    }
  }

  const remaining = Math.max(0, effectiveMaxTokens - consumed - reserved);
  const ratio = remaining / effectiveMaxTokens;
  const computedState =
    requestedState === 'closed'
      ? 'closed'
      : remaining === 0
        ? 'exhausted'
        : ratio <= warningRatio
          ? 'handoff_recommended'
          : 'within_budget';

  return {
    max_tokens: effectiveMaxTokens,
    requested_max_tokens: requestedMaxTokens,
    parent_capped: parentCapped,
    consumed_tokens: consumed,
    reserved_tokens: reserved,
    remaining_tokens: remaining,
    remaining_ratio: Number(ratio.toFixed(6)),
    warning_ratio: warningRatio,
    accounting_mode: accountingMode,
    is_estimate: accountingMode !== 'provider_reported',
    state: computedState,
    handoff_required: computedState === 'exhausted',
    handoff_recommended: computedState === 'exhausted' || computedState === 'handoff_recommended',
    can_initiate_execution: computedState !== 'exhausted' && computedState !== 'closed',
  };
}

/**
 * Deterministic per-agent-run, per-WorkSocket context budget tracker.
 *
 * - Supports in-flight reservation & reconciliation with actual provider usage
 *   or explicitly labeled estimates / bounded-turn fallback.
 * - Deduplicates usage events via `usageEventId` so retries never double-count.
 * - Derives child budget caps without double-counting child physical tokens
 *   against the parent's `consumed_tokens`.
 */
export function createRunBudgetTracker({
  maxTokens,
  consumedTokens = 0,
  warningRatio = DEFAULT_WARNING_RATIO,
  accountingMode = 'provider_reported',
  parentRemainingTokens = null,
  maxTurnsFallback = 8,
} = {}) {
  const initial = normalizeContextBudget({
    max_tokens: maxTokens,
    consumed_tokens: consumedTokens,
    reserved_tokens: 0,
    warning_ratio: warningRatio,
    accounting_mode: accountingMode,
    ...(parentRemainingTokens !== null ? { parent_remaining_tokens: parentRemainingTokens } : {}),
  });

  let consumed = initial.consumed_tokens;
  let mode = initial.accounting_mode;
  let closed = false;
  let turnsCompleted = 0;
  const reservations = new Map();
  const appliedUsageEventIds = new Set();

  const totalReserved = () => {
    let sum = 0;
    for (const amount of reservations.values()) sum += amount;
    return sum;
  };

  const snapshot = () =>
    normalizeContextBudget({
      max_tokens: initial.max_tokens,
      consumed_tokens: consumed,
      reserved_tokens: totalReserved(),
      warning_ratio: initial.warning_ratio,
      accounting_mode: mode,
      state: closed ? 'closed' : undefined,
    });

  return {
    snapshot,
    canExecute() {
      const current = snapshot();
      return current.can_initiate_execution;
    },
    reserve(tokens, reservationId) {
      const amount = Number(tokens);
      if (!Number.isSafeInteger(amount) || amount < 0) {
        throw new AgentWorkContinuityError('invalid_reservation', 'Reservation tokens must be a non-negative safe integer.');
      }
      const key = textField(reservationId, 'reservationId', 160, true);
      const current = snapshot();
      if (!current.can_initiate_execution) {
        throw new AgentWorkContinuityError(
          'budget_exhausted',
          'Context budget is exhausted or closed; stop initiating further execution, checkpoint, and release the claim.',
          { budget: current },
        );
      }
      if (reservations.has(key)) {
        return { reserved: false, duplicate: true, budget: current };
      }
      const clamped = Math.min(amount, current.remaining_tokens);
      reservations.set(key, clamped);
      return { reserved: true, duplicate: false, reserved_tokens: clamped, budget: snapshot() };
    },
    releaseReservation(reservationId) {
      const key = String(reservationId || '').trim();
      const existed = reservations.delete(key);
      return { released: existed, budget: snapshot() };
    },
    reconcile(reservationId, {
      actualUsage = null,
      estimatedTokens = null,
      accountingMode: overrideMode = null,
      usageEventId = null,
    } = {}) {
      const key = reservationId ? String(reservationId).trim() : null;
      if (key) reservations.delete(key);

      const dedupKey = usageEventId ? String(usageEventId).trim() : null;
      if (dedupKey && appliedUsageEventIds.has(dedupKey)) {
        return {
          applied: false,
          duplicate_usage_event: true,
          delta_tokens: 0,
          budget: snapshot(),
        };
      }

      let delta = 0;
      let nextMode = mode;

      const providerTotal =
        isRecord(actualUsage) && actualUsage.total_tokens != null
          ? Number(actualUsage.total_tokens)
          : isRecord(actualUsage) && (actualUsage.input_tokens != null || actualUsage.output_tokens != null)
            ? Number(actualUsage.input_tokens || 0) + Number(actualUsage.output_tokens || 0)
            : null;

      if (providerTotal !== null && Number.isSafeInteger(providerTotal) && providerTotal >= 0) {
        delta = providerTotal;
        nextMode = overrideMode ? normalizeAccountingMode(overrideMode) : 'provider_reported';
      } else if (estimatedTokens !== null && Number.isSafeInteger(Number(estimatedTokens)) && Number(estimatedTokens) >= 0) {
        delta = Number(estimatedTokens);
        nextMode = overrideMode ? normalizeAccountingMode(overrideMode) : 'estimated';
      } else {
        // Conservative bounded-turn fallback when neither provider usage nor token estimate is available.
        const safeMaxTurns = Math.max(1, Number(maxTurnsFallback) || 8);
        delta = Math.max(1, Math.ceil(initial.max_tokens / safeMaxTurns));
        nextMode = 'bounded_turn_fallback';
      }

      consumed += delta;
      turnsCompleted += 1;
      mode = nextMode;
      if (dedupKey) appliedUsageEventIds.add(dedupKey);

      const updated = snapshot();
      return {
        applied: true,
        duplicate_usage_event: false,
        delta_tokens: delta,
        turns_completed: turnsCompleted,
        should_checkpoint: updated.handoff_recommended,
        must_stop: updated.handoff_required,
        budget: updated,
      };
    },
    /**
     * Derives a child WorkSocket budget cap bounded by both the parent's
     * remaining budget and the child's own profile cap, without mutating
     * parent consumed_tokens (preventing physical token double-counting).
     */
    deriveChildBudgetCap(requestedChildMaxTokens) {
      const requested = Number(requestedChildMaxTokens);
      if (!Number.isSafeInteger(requested) || requested < 1) {
        throw new AgentWorkContinuityError('invalid_budget', 'requestedChildMaxTokens must be a positive safe integer.');
      }
      const parentSnapshot = snapshot();
      if (parentSnapshot.remaining_tokens <= 0) {
        throw new AgentWorkContinuityError(
          'parent_budget_exhausted',
          'Parent context budget is exhausted; cannot allocate child budget.',
          { parent_budget: parentSnapshot },
        );
      }
      const effectiveMax = Math.min(requested, parentSnapshot.remaining_tokens);
      return {
        max_tokens: effectiveMax,
        requested_max_tokens: requested,
        parent_remaining_tokens: parentSnapshot.remaining_tokens,
        parent_capped: requested > effectiveMax,
        double_counted: false,
      };
    },
    close() {
      reservations.clear();
      closed = true;
      return snapshot();
    },
  };
}

export function buildContinuityHandoffEnvelope({
  socketType,
  socketId,
  agentId,
  agentRunId,
  budget,
  journal = [],
  claimState = null,
  acceptanceCriteria = [],
  dependencies = [],
  evidenceRefs = [],
  journalCursor = null,
  maxJournalEntries = DEFAULT_BOUNDED_JOURNAL_WINDOW,
} = {}) {
  const normalizedBudget = normalizeContextBudget(budget || {});
  const entries = (Array.isArray(journal) ? journal : []).map(normalizeJournalEntry);
  // Journal pages are newest-first, matching the canonical Supabase list RPC.
  const latest = entries.length ? entries[0] : null;
  const boundedSummary = buildBoundedJournalSummary(entries, {
    maxEntries: maxJournalEntries,
    nextCursor: journalCursor,
  });

  return {
    contract_version: AGENT_WORK_CONTINUITY_VERSION,
    socket_type: normalizeSocketLevel(socketType),
    socket_id: textField(socketId, 'socket_id', 160, true),
    outgoing_agent: textField(agentId, 'agent_id', 160, true),
    outgoing_agent_run_id: textField(agentRunId, 'agent_run_id', 160, true),
    status: latest?.status || 'in_progress',
    latest_progress: latest,
    journal_summary: boundedSummary,
    journal_count: entries.length,
    journal_cursor: journalCursor,
    claim_state: claimState,
    acceptance_criteria: listField(acceptanceCriteria, 'acceptance_criteria'),
    dependencies: listField(dependencies, 'dependencies'),
    evidence_refs: listField(evidenceRefs, 'evidence_refs'),
    context_budget: normalizedBudget,
    independent_verification_required: true,
    self_verification_allowed: false,
    next_agent_instructions: [
      '1. Rehydrate the canonical WorkSocket and verify its claimability.',
      '2. Read the relevant bounded WorkSocket journal history before acting.',
      '3. Understand completed and remaining work; do not repeat verified work.',
      '4. Inspect blockers and the recommended next action.',
      '5. Acquire the canonical atomic claim before any work mutation (this packet is context, not authorization).',
      '6. Preserve your assigned abstraction level, delegate lower-level work through the external agent host, and checkpoint before release or budget exhaustion.',
    ],
    dispatch: {
      mode: 'external_agent_handoff_request',
      requires_external_host: true,
      atax_spawns_or_schedules_agent: false,
    },
  };
}
