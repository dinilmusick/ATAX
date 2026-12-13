/**
 * Canonical contracts for hierarchical WorkSocket delegation and continuity.
 * This module never spawns, schedules, hosts, or selects an agent.
 */
export const AGENT_WORK_CONTINUITY_VERSION = 'agent-work-continuity-v1';
export const SOCKET_LEVELS = Object.freeze(['vision', 'goal', 'task']);
export const SOCKET_CHILD_LEVEL = Object.freeze({ vision: 'goal', goal: 'task', task: null });
export const JOURNAL_STATUSES = Object.freeze(['started','in_progress','partially_completed','blocked','ready_for_handoff','completed','failed','cancelled']);
export const JOURNAL_EVENT_TYPES = Object.freeze(['agent_started','progress','finding','blocker','budget_warning','handoff_prepared','agent_released','verification_result']);

export class AgentWorkContinuityError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'AgentWorkContinuityError'; this.code = code; this.details = details; }
}
const isRecord = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const textField = (v, field, max = 4000, required = false) => {
  if (v == null && !required) return null;
  if (typeof v !== 'string' || (required && !v.trim()) || v.length > max) throw new AgentWorkContinuityError('invalid_field', field + ' must be a ' + (required ? 'non-empty ' : '') + 'string up to ' + max + ' characters.');
  return v.trim();
};
const listField = (v, field, maxItems = 30) => {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > maxItems) throw new AgentWorkContinuityError('invalid_field', field + ' must be an array with at most ' + maxItems + ' entries.');
  return v.map((item, i) => textField(item, field + '[' + i + ']', 2000, true));
};

export function normalizeSocketLevel(value) {
  const level = String(value || '').trim().toLowerCase();
  if (!SOCKET_LEVELS.includes(level)) throw new AgentWorkContinuityError('unsupported_socket_level', 'WorkSocket level must be vision, goal, or task.', { value });
  return level;
}

export function buildDelegationGuidance({ socketType, socketId = null, remainingBudgetRatio = null } = {}) {
  const level = normalizeSocketLevel(socketType);
  const childLevel = SOCKET_CHILD_LEVEL[level];
  const hasBudgetObservation = remainingBudgetRatio !== null && remainingBudgetRatio !== undefined && remainingBudgetRatio !== '';
  const lowBudget = hasBudgetObservation && Number.isFinite(Number(remainingBudgetRatio)) && Number(remainingBudgetRatio) <= 0.2;
  return {
    contract_version: AGENT_WORK_CONTINUITY_VERSION,
    socket_type: level,
    socket_id: textField(socketId, 'socket_id', 160),
    responsibility: 'Remain accountable for the assigned ' + level + ' level and its acceptance criteria.',
    delegation: {
      recommended: Boolean(childLevel) || lowBudget,
      child_socket_type: childLevel,
      pattern: childLevel ? level + '_to_' + childLevel : 'task_is_leaf; coordinate parallel work through sibling tasks under the owning goal',
      instruction: childLevel
        ? 'Define the outcome and acceptance boundary at this level, then delegate lower-level ' + childLevel + ' work. Do not personally absorb every lower-level implementation detail.'
        : 'Complete this bounded Task. If it is too large, record the decomposition need and ask the parent Goal owner to create sibling Task sockets; do not create Task children.',
      external_agent_host_required: true,
      atax_spawns_agents: false,
    },
    continuity: { append_progress_before_release: true, include_incomplete_work: true, next_agent_must_read_journal: true, preserve_claim_and_fencing_rules: true },
    budget: { checkpoint_before_exhaustion: true, handoff_recommended: lowBudget, target_remaining_ratio: 0.2 },
  };
}

export function normalizeJournalEntry(input = {}) {
  if (!isRecord(input)) throw new AgentWorkContinuityError('invalid_journal_entry', 'Journal entry must be an object.');
  const socketType = normalizeSocketLevel(input.socket_type ?? input.socketType);
  const status = String(input.status || 'in_progress').trim().toLowerCase();
  const eventType = String(input.event_type ?? input.eventType ?? 'progress').trim().toLowerCase();
  if (!JOURNAL_STATUSES.includes(status)) throw new AgentWorkContinuityError('invalid_status', 'Unsupported journal status.', { status });
  if (!JOURNAL_EVENT_TYPES.includes(eventType)) throw new AgentWorkContinuityError('invalid_event_type', 'Unsupported journal event type.', { eventType });
  const usage = isRecord(input.usage) ? input.usage : {};
  const normalizedUsage = {};
  for (const key of ['input_tokens','output_tokens','total_tokens','context_window_tokens']) {
    if (usage[key] == null) continue;
    const n = Number(usage[key]);
    if (!Number.isSafeInteger(n) || n < 0) throw new AgentWorkContinuityError('invalid_usage', 'usage.' + key + ' must be a non-negative safe integer.');
    normalizedUsage[key] = n;
  }
  return {
    socket_type: socketType,
    socket_id: textField(input.socket_id ?? input.socketId, 'socket_id', 160, true),
    agent_id: textField(input.agent_id ?? input.agentId, 'agent_id', 160, true),
    agent_run_id: textField(input.agent_run_id ?? input.agentRunId, 'agent_run_id', 160, true),
    handoff_id: textField(input.handoff_id ?? input.handoffId, 'handoff_id', 160),
    event_type: eventType, status,
    summary: textField(input.summary, 'summary', 4000, true),
    completed: listField(input.completed, 'completed'),
    remaining: listField(input.remaining, 'remaining'),
    findings: listField(input.findings, 'findings'),
    blockers: listField(input.blockers, 'blockers'),
    next_action: textField(input.next_action ?? input.nextAction, 'next_action', 2000),
    usage: normalizedUsage,
    metadata: isRecord(input.metadata) ? input.metadata : {},
  };
}

export function normalizeContextBudget(input = {}) {
  if (!isRecord(input)) throw new AgentWorkContinuityError('invalid_budget', 'Context budget must be an object.');
  const maxTokens = Number(input.max_tokens ?? input.maxTokens);
  const consumed = Number(input.consumed_tokens ?? input.consumedTokens ?? 0);
  const reserved = Number(input.reserved_tokens ?? input.reservedTokens ?? 0);
  const warningRatio = Number(input.warning_ratio ?? input.warningRatio ?? 0.2);
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) throw new AgentWorkContinuityError('invalid_budget', 'max_tokens must be a positive safe integer.');
  for (const [key, value] of [['consumed_tokens', consumed], ['reserved_tokens', reserved]]) if (!Number.isSafeInteger(value) || value < 0) throw new AgentWorkContinuityError('invalid_budget', key + ' must be a non-negative safe integer.');
  if (!Number.isFinite(warningRatio) || warningRatio <= 0 || warningRatio >= 1) throw new AgentWorkContinuityError('invalid_budget', 'warning_ratio must be greater than 0 and less than 1.');
  const remaining = Math.max(0, maxTokens - consumed - reserved);
  const ratio = remaining / maxTokens;
  return {
    max_tokens: maxTokens, consumed_tokens: consumed, reserved_tokens: reserved,
    remaining_tokens: remaining, remaining_ratio: Number(ratio.toFixed(6)),
    warning_ratio: warningRatio,
    state: remaining === 0 ? 'exhausted' : ratio <= warningRatio ? 'handoff_recommended' : 'within_budget',
    handoff_required: remaining === 0,
    handoff_recommended: remaining === 0 || ratio <= warningRatio,
  };
}

export function buildContinuityHandoffEnvelope({ socketType, socketId, agentId, agentRunId, budget, journal = [], claimState = null, acceptanceCriteria = [], dependencies = [], evidenceRefs = [], journalCursor = null } = {}) {
  const normalizedBudget = normalizeContextBudget(budget || {});
  const entries = (Array.isArray(journal) ? journal : []).map(normalizeJournalEntry);
  // Journal pages are newest-first, matching the canonical Supabase list RPC.
  const latest = entries.length ? entries[0] : null;
  return {
    contract_version: AGENT_WORK_CONTINUITY_VERSION,
    socket_type: normalizeSocketLevel(socketType),
    socket_id: textField(socketId, 'socket_id', 160, true),
    outgoing_agent: textField(agentId, 'agent_id', 160, true),
    outgoing_agent_run_id: textField(agentRunId, 'agent_run_id', 160, true),
    status: latest?.status || 'in_progress',
    latest_progress: latest,
    journal_count: entries.length,
    journal_cursor: journalCursor,
    claim_state: claimState,
    acceptance_criteria: listField(acceptanceCriteria, 'acceptance_criteria'),
    dependencies: listField(dependencies, 'dependencies'),
    evidence_refs: listField(evidenceRefs, 'evidence_refs'),
    context_budget: normalizedBudget,
    next_agent_instructions: [
      'Read the relevant WorkSocket journal before acting.',
      'Continue from persisted completed and remaining items; do not repeat verified work.',
      'Preserve the assigned abstraction level and delegate lower-level work through the external agent host.',
      'Record progress and blockers before releasing the WorkSocket.',
      'Acquire the canonical atomic claim before any work mutation.',
    ],
    dispatch: { mode: 'external_agent_handoff_request', requires_external_host: true, atax_spawns_or_schedules_agent: false },
  };
}
