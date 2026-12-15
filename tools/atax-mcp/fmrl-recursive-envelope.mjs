/**
 * tools/atax-mcp/fmrl-recursive-envelope.mjs
 * Recursive FMRL v2.1 Bounded Delegation & Receipt Rollup Engine.
 *
 * Allows any FMRL component (orchestrator, planner, coding harness, or WorkSocket agent)
 * to recursively invoke FMRL to break down complex multi-app work with fail-closed
 * depth limits, cycle detection, correlation IDs, budget inheritance, and receipt rollup.
 */

export const FMRL_DEFAULT_MAX_DEPTH = 3;
export const FMRL_HARD_MAX_DEPTH = 4;

const TIER_ORDER = Object.freeze([
  'plane_0_preflight',
  'tier_1_ci',
  'tier_2_sandbox',
  'tier_3_codespaces',
  'tier_4_local_worker',
]);

export function clampMaxDepth(maxDepth = FMRL_DEFAULT_MAX_DEPTH) {
  const parsed = Number.isFinite(Number(maxDepth)) ? Math.floor(Number(maxDepth)) : FMRL_DEFAULT_MAX_DEPTH;
  if (parsed < 0) return 0;
  return Math.min(parsed, FMRL_HARD_MAX_DEPTH);
}

export function createRecursiveEnvelope({
  runId,
  parentRunId = 'root',
  rootRunId = null,
  depth = 0,
  maxDepth = FMRL_DEFAULT_MAX_DEPTH,
  cycleGuard = [],
  budgetRemaining = 100,
  scarcityTierCap = 'tier_4_local_worker',
} = {}) {
  const safeDepth = Math.max(0, Math.floor(Number(depth) || 0));
  const safeMaxDepth = clampMaxDepth(maxDepth);
  const generatedRunId = runId || `fmrl-d${safeDepth}-${Date.now().toString(36)}`;
  const normalizedRoot = rootRunId || (parentRunId === 'root' ? generatedRunId : parentRunId);
  const normalizedCycle = Array.isArray(cycleGuard)
    ? cycleGuard.map((k) => String(k).trim()).filter(Boolean)
    : String(cycleGuard || '')
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);

  return Object.freeze({
    protocol: 'fmrl-recursive-v2.1',
    runId: generatedRunId,
    parentRunId: String(parentRunId || 'root'),
    rootRunId: String(normalizedRoot),
    depth: safeDepth,
    maxDepth: safeMaxDepth,
    cycleGuard: Object.freeze([...new Set(normalizedCycle)]),
    budgetRemaining: Math.max(0, Math.floor(Number(budgetRemaining) || 0)),
    scarcityTierCap: TIER_ORDER.includes(scarcityTierCap) ? scarcityTierCap : 'tier_4_local_worker',
  });
}

export function spawnChildEnvelope(parentEnvelope, { subtaskKey, requestedTier = null, childRunId = null } = {}) {
  const key = String(subtaskKey || '').trim();
  if (!key) {
    return { ok: false, code: 'FMRL_INVALID_SUBTASK_KEY', error: 'subtaskKey is required for recursive FMRL dispatch.' };
  }

  if (parentEnvelope.depth >= parentEnvelope.maxDepth) {
    return {
      ok: false,
      code: 'FMRL_MAX_DEPTH_REACHED',
      action: 'execute_as_leaf',
      depth: parentEnvelope.depth,
      maxDepth: parentEnvelope.maxDepth,
      runId: parentEnvelope.runId,
      rootRunId: parentEnvelope.rootRunId,
    };
  }

  if (parentEnvelope.cycleGuard.includes(key)) {
    return {
      ok: false,
      code: 'FMRL_CYCLE_DETECTED',
      subtaskKey: key,
      ancestors: [...parentEnvelope.cycleGuard],
    };
  }

  const parentTierIdx = TIER_ORDER.indexOf(parentEnvelope.scarcityTierCap);
  const requestedTierIdx = requestedTier ? TIER_ORDER.indexOf(requestedTier) : parentTierIdx;
  const effectiveTierIdx =
    requestedTierIdx >= 0 ? Math.min(parentTierIdx, requestedTierIdx) : parentTierIdx;

  const inheritedBudget =
    parentEnvelope.budgetRemaining > 10
      ? Math.floor(parentEnvelope.budgetRemaining / 2)
      : parentEnvelope.budgetRemaining;

  const child = createRecursiveEnvelope({
    runId: childRunId || `fmrl-d${parentEnvelope.depth + 1}-${key.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 24)}-${Date.now().toString(36)}`,
    parentRunId: parentEnvelope.runId,
    rootRunId: parentEnvelope.rootRunId,
    depth: parentEnvelope.depth + 1,
    maxDepth: parentEnvelope.maxDepth,
    cycleGuard: [...parentEnvelope.cycleGuard, key],
    budgetRemaining: inheritedBudget,
    scarcityTierCap: TIER_ORDER[effectiveTierIdx] || parentEnvelope.scarcityTierCap,
  });

  return { ok: true, envelope: child };
}

export function buildRecursiveReceipt({
  envelope,
  status = 'completed',
  repository = null,
  branch = null,
  commitSha = null,
  prUrl = null,
  verificationEvidence = [],
  cleanupVerified404 = true,
  children = [],
} = {}) {
  const failedChildren = children.filter((c) => c && c.status !== 'completed');
  const effectiveStatus = failedChildren.length > 0 && status === 'completed' ? 'partially_completed' : status;

  return {
    protocol: 'fmrl-recursive-v2.1',
    runId: envelope?.runId || null,
    parentRunId: envelope?.parentRunId || 'root',
    rootRunId: envelope?.rootRunId || null,
    depth: envelope?.depth ?? 0,
    maxDepth: envelope?.maxDepth ?? FMRL_DEFAULT_MAX_DEPTH,
    status: effectiveStatus,
    repository,
    branch,
    commitSha,
    prUrl,
    cleanupVerified404: Boolean(cleanupVerified404),
    verificationEvidence,
    childCount: children.length,
    children,
    recordedAt: new Date().toISOString(),
  };
}
