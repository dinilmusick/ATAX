/**
 * Pure contract primitives for isolated MCP Working Brain sessions.
 *
 * This is intentionally a foundation module. Persistence, MCP dispatch guards,
 * and UI wiring are completed in the follow-up implementation.
 */
export const WORKING_BRAIN_SESSION_CONTRACT_VERSION = 'working-brain-session-v1';
export const WORKING_BRAIN_MAX_MOUNTS = 8;
export const WORKING_BRAIN_DEFAULT_CONTEXT_BUDGET_CHARS = 8000;
export const WORKING_BRAIN_HARD_CONTEXT_BUDGET_CHARS = 12000;
export const WORKING_BRAIN_HISTORY_RETENTION_DAYS = 30;
export const WORKING_BRAIN_COMPLETION_GRACE_MS = 60 * 60 * 1000;

export class WorkingBrainSessionError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WorkingBrainSessionError';
    this.code = code;
    this.details = details;
  }
}

export function buildWorkingBrainSelectionMenu(workingBrains = []) {
  return {
    contract_version: WORKING_BRAIN_SESSION_CONTRACT_VERSION,
    selection_required: true,
    options: (Array.isArray(workingBrains) ? workingBrains : []).slice(0, 50).map((brain) => ({
      id: String(brain?.id || ''),
      name: String(brain?.name || brain?.id || 'Unnamed Working Brain'),
      description: String(brain?.description || ''),
      status: String(brain?.lifecycleStatus || brain?.lifecycle_status || 'active'),
      deadline_at: brain?.deadlineAt || brain?.deadline_at || null,
      mounted_brain_count: Array.isArray(brain?.mounts) ? brain.mounts.length : Number(brain?.mountedBrainCount || 0),
    })).filter((brain) => brain.id),
    create_new: {
      allowed: true,
      operation: 'atax_session_brain_select',
      selection_mode: 'create',
      required_fields: ['name', 'description', 'domain_tags'],
    },
    next_operation: 'atax_session_brain_select',
  };
}

export function assertWorkingBrainSelected(sessionBinding) {
  const id = sessionBinding?.workingBrainId || sessionBinding?.working_brain_id;
  if (typeof id !== 'string' || !id.trim()) {
    throw new WorkingBrainSessionError(
      'WORKING_BRAIN_SELECTION_REQUIRED',
      'Select or create a Temporary Working Brain before using context-bearing ATAX operations.',
    );
  }
  return id.trim();
}

export function assertWorkingBrainSessionMatch(sessionBinding, requestedBrainId) {
  const selectedId = assertWorkingBrainSelected(sessionBinding);
  if (requestedBrainId && String(requestedBrainId) !== selectedId) {
    throw new WorkingBrainSessionError(
      'working_brain_session_mismatch',
      'The requested Working Brain does not match this MCP session selection.',
      { selected_working_brain_id: selectedId },
    );
  }
  return selectedId;
}

export function assertWorkingBrainMountLimit(mounts = [], requestedMax = WORKING_BRAIN_MAX_MOUNTS) {
  const hardLimit = Math.min(WORKING_BRAIN_MAX_MOUNTS, Math.max(0, Number(requestedMax) || WORKING_BRAIN_MAX_MOUNTS));
  const count = Array.isArray(mounts) ? mounts.length : 0;
  if (count > hardLimit) {
    throw new WorkingBrainSessionError(
      'working_brain_mount_limit_exceeded',
      `Working Brain has ${count} mounted Long-Term Brains; the hard limit is ${hardLimit}.`,
      { mounted_count: count, max_mounted_brains: hardLimit },
    );
  }
  return { mounted_count: count, max_mounted_brains: hardLimit };
}

export function boundWorkingBrainContextBudget(requestedChars = WORKING_BRAIN_DEFAULT_CONTEXT_BUDGET_CHARS) {
  const numeric = Number(requestedChars);
  const requested = Number.isFinite(numeric) && numeric > 0
    ? Math.floor(numeric)
    : WORKING_BRAIN_DEFAULT_CONTEXT_BUDGET_CHARS;
  return {
    requested_chars: requested,
    max_chars: Math.min(requested, WORKING_BRAIN_HARD_CONTEXT_BUDGET_CHARS),
    hard_max_chars: WORKING_BRAIN_HARD_CONTEXT_BUDGET_CHARS,
    clamped: requested > WORKING_BRAIN_HARD_CONTEXT_BUDGET_CHARS,
  };
}

/**
 * Compute a Brain deadline from the longest dependency path through its Visions.
 * Each node duration is expressed in estimatedDurationMs / duration_ms / durationMinutes.
 * Parent/dependency edges point from prerequisite -> dependent. Cycles are rejected.
 */
export function computeWorkingBrainCriticalPathDeadline({
  visions = [],
  startedAt,
} = {}) {
  const rows = (Array.isArray(visions) ? visions : []).filter((v) => v && v.id);
  const startMs = Date.parse(startedAt || '');
  if (!Number.isFinite(startMs)) {
    throw new WorkingBrainSessionError('invalid_brain_started_at', 'A valid Brain startedAt timestamp is required.');
  }
  if (rows.length === 0) {
    return { deadline_at: null, critical_path_duration_ms: 0, path_vision_ids: [], unknown_duration_vision_ids: [] };
  }

  const byId = new Map(rows.map((v) => [String(v.id), v]));
  const durationOf = (v) => {
    const rawMs = v.estimatedDurationMs ?? v.duration_ms;
    if (rawMs !== undefined && rawMs !== null && rawMs !== '') {
      const n = Number(rawMs);
      return Number.isFinite(n) && n >= 0 ? n : null;
    }
    const rawMin = v.durationMinutes ?? v.duration_minutes;
    if (rawMin !== undefined && rawMin !== null && rawMin !== '') {
      const n = Number(rawMin);
      return Number.isFinite(n) && n >= 0 ? n * 60000 : null;
    }
    return null;
  };
  const depsOf = (v) => {
    const deps = Array.isArray(v.dependsOn) ? v.dependsOn : Array.isArray(v.depends_on) ? v.depends_on : [];
    const parent = v.parentId ?? v.parent_id;
    return Array.from(new Set([...deps, ...(parent ? [parent] : [])].map(String))).filter((id) => byId.has(id));
  };

  const visiting = new Set();
  const memo = new Map();
  const unknown = new Set();
  function longestFrom(id) {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id)) {
      throw new WorkingBrainSessionError('vision_dependency_cycle', 'Vision dependencies must be acyclic to calculate a Brain deadline.', { vision_id: id });
    }
    visiting.add(id);
    const row = byId.get(id);
    const duration = durationOf(row);
    if (duration === null) unknown.add(id);
    let bestChild = { duration: 0, path: [] };
    for (const child of rows.filter((candidate) => depsOf(candidate).includes(id))) {
      const result = longestFrom(String(child.id));
      if (result.duration > bestChild.duration) bestChild = result;
    }
    visiting.delete(id);
    const result = {
      duration: (duration ?? 0) + bestChild.duration,
      path: [id, ...bestChild.path],
    };
    memo.set(id, result);
    return result;
  }

  const roots = rows.filter((v) => depsOf(v).length === 0);
  let best = { duration: 0, path: [] };
  for (const root of roots) {
    const result = longestFrom(String(root.id));
    if (result.duration > best.duration) best = result;
  }
  // A cycle with no root is also invalid.
  if (memo.size !== rows.length) {
    for (const row of rows) longestFrom(String(row.id));
  }
  if (unknown.size > 0) {
    return {
      deadline_at: null,
      critical_path_duration_ms: best.duration,
      path_vision_ids: best.path,
      unknown_duration_vision_ids: [...unknown],
    };
  }
  return {
    deadline_at: new Date(startMs + best.duration).toISOString(),
    critical_path_duration_ms: best.duration,
    path_vision_ids: best.path,
    unknown_duration_vision_ids: [],
  };
}

/**
 * Lifecycle is deliberately asymmetric: overdue unfinished work stays temporary
 * and is prioritized; only completed brains enter grace and eventual disposal.
 */
export function evaluateWorkingBrainLifecycle({
  deadlineAt = null,
  allWorkComplete = false,
  nowMs = Date.now(),
  completedAt = null,
  graceMs = WORKING_BRAIN_COMPLETION_GRACE_MS,
} = {}) {
  const deadlineMs = Date.parse(deadlineAt || '');
  if (!allWorkComplete) {
    const overdue = Number.isFinite(deadlineMs) && nowMs >= deadlineMs;
    return {
      status: overdue ? 'overdue' : 'active',
      prioritize_unfinished_work: overdue,
      notify_completion: false,
      eligible_for_discard: false,
      eligible_for_promotion: false,
    };
  }
  const doneMs = Date.parse(completedAt || '');
  if (!Number.isFinite(doneMs)) {
    return {
      status: 'completion_pending_timestamp',
      prioritize_unfinished_work: false,
      notify_completion: true,
      eligible_for_discard: false,
      eligible_for_promotion: true,
    };
  }
  const discardAt = doneMs + Math.max(0, Number(graceMs) || 0);
  const eligible = nowMs >= discardAt;
  return {
    status: eligible ? 'completed_expired' : 'completed_retention',
    prioritize_unfinished_work: false,
    notify_completion: true,
    completion_grace_ends_at: new Date(discardAt).toISOString(),
    eligible_for_discard: eligible,
    // Promotion is a separate explicit curation action, never a lifecycle fallback.
    eligible_for_promotion: true,
  };
}
