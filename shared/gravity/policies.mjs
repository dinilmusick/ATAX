/**
 * ATAX Gravity Engine — Hard Exclusions, Eligibility, Health, Quota & Cost Policies
 *
 * Pure, deterministic policy evaluators with injectable clock support and
 * strict separation between inviolable hard exclusions and relaxable soft constraints.
 */

import {
  COST_TIERS,
  COST_TIER_RANK,
  EXCLUSION_CODES,
  HEALTH_STATES,
  SOFT_CONSTRAINTS,
  clampNumber,
  normalizeStringList,
  parseTimestampMs,
} from './contract.mjs';

function resolvePath(obj, dotPath) {
  if (!obj || typeof obj !== 'object' || typeof dotPath !== 'string') return undefined;
  const parts = dotPath.split('.');
  let current = obj;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function evaluateDeclarativeRule(rule, resource, request) {
  const actual = resolvePath(resource, rule.field);
  const expected = rule.value;
  switch (rule.op) {
    case 'eq':
      return actual === expected;
    case 'neq':
      return actual !== expected;
    case 'in':
      return Array.isArray(expected) && expected.includes(actual);
    case 'not_in':
      return Array.isArray(expected) && !expected.includes(actual);
    case 'contains':
      if (Array.isArray(actual)) return actual.includes(expected);
      if (typeof actual === 'string' && typeof expected === 'string') return actual.includes(expected);
      return false;
    case 'gt':
      return typeof actual === 'number' && typeof expected === 'number' && actual > expected;
    case 'gte':
      return typeof actual === 'number' && typeof expected === 'number' && actual >= expected;
    case 'lt':
      return typeof actual === 'number' && typeof expected === 'number' && actual < expected;
    case 'lte':
      return typeof actual === 'number' && typeof expected === 'number' && actual <= expected;
    case 'exists':
      return expected ? actual !== undefined && actual !== null : actual === undefined || actual === null;
    default:
      return false;
  }
}

/**
 * Evaluate all hard exclusions (global, profile, request) plus explicit pinning.
 * Hard exclusions are NEVER bypassed by any fallback strategy.
 */
export function evaluateHardExclusions(resource, request, policyLayers = []) {
  const reasons = [];

  // 1. Explicit pinning is an inviolable hard boundary
  if (request?.pin) {
    const { resourceId, provider, account } = request.pin;
    if (resourceId && resource.id !== resourceId) {
      reasons.push({
        code: EXCLUSION_CODES.PINNED_TARGET_MISMATCH,
        reason: `Resource "${resource.id}" does not match pinned resourceId "${resourceId}".`,
        hard: true,
        source: 'pin',
      });
    }
    if (provider && resource.provider !== provider.trim().toLowerCase()) {
      reasons.push({
        code: EXCLUSION_CODES.PINNED_TARGET_MISMATCH,
        reason: `Provider "${resource.provider}" does not match pinned provider "${provider}".`,
        hard: true,
        source: 'pin',
      });
    }
    if (account && resource.account !== account.trim()) {
      reasons.push({
        code: EXCLUSION_CODES.PINNED_TARGET_MISMATCH,
        reason: `Account "${resource.account ?? 'none'}" does not match pinned account "${account}".`,
        hard: true,
        source: 'pin',
      });
    }
  }

  // 2. Evaluate each hard exclusion policy layer (global -> profile -> request)
  for (const layer of policyLayers) {
    if (!layer || !layer.policy) continue;
    const { source = 'policy', policy } = layer;

    const excludedIds = normalizeStringList(policy.excludedResourceIds);
    if (excludedIds.includes(resource.id)) {
      reasons.push({
        code: EXCLUSION_CODES.HARD_EXCLUDED_ID,
        reason: `Resource "${resource.id}" is hard-excluded by ${source}.`,
        hard: true,
        source,
      });
    }

    const excludedProviders = normalizeStringList(policy.excludedProviders, { lowercase: true });
    if (excludedProviders.includes(resource.provider)) {
      reasons.push({
        code: EXCLUSION_CODES.HARD_EXCLUDED_PROVIDER,
        reason: `Provider "${resource.provider}" is hard-excluded by ${source}.`,
        hard: true,
        source,
      });
    }

    const excludedAccounts = normalizeStringList(policy.excludedAccounts);
    if (resource.account && excludedAccounts.includes(resource.account)) {
      reasons.push({
        code: EXCLUSION_CODES.HARD_EXCLUDED_ACCOUNT,
        reason: `Account "${resource.account}" is hard-excluded by ${source}.`,
        hard: true,
        source,
      });
    }

    const excludedRegions = normalizeStringList(policy.excludedRegions, { lowercase: true });
    if (excludedRegions.length > 0 && resource.regions.some((r) => excludedRegions.includes(r))) {
      const matched = resource.regions.filter((r) => excludedRegions.includes(r));
      reasons.push({
        code: EXCLUSION_CODES.HARD_EXCLUDED_REGION,
        reason: `Region(s) [${matched.join(', ')}] hard-excluded by ${source}.`,
        hard: true,
        source,
      });
    }

    const excludedTags = normalizeStringList(policy.excludedTags, { lowercase: true });
    if (excludedTags.length > 0 && resource.tags.some((t) => excludedTags.includes(t))) {
      const matched = resource.tags.filter((t) => excludedTags.includes(t));
      reasons.push({
        code: EXCLUSION_CODES.HARD_EXCLUDED_TAG,
        reason: `Tag(s) [${matched.join(', ')}] hard-excluded by ${source}.`,
        hard: true,
        source,
      });
    }

    const excludedCapabilities = normalizeStringList(policy.excludedCapabilities, { lowercase: true });
    if (excludedCapabilities.length > 0 && resource.capabilities.some((c) => excludedCapabilities.includes(c))) {
      const matched = resource.capabilities.filter((c) => excludedCapabilities.includes(c));
      reasons.push({
        code: EXCLUSION_CODES.HARD_EXCLUDED_CAPABILITY,
        reason: `Capability(s) [${matched.join(', ')}] hard-excluded by ${source}.`,
        hard: true,
        source,
      });
    }

    const excludedTiers = normalizeStringList(policy.excludedTiers, { lowercase: true });
    if (excludedTiers.includes(resource.tier)) {
      reasons.push({
        code: EXCLUSION_CODES.HARD_EXCLUDED_TIER,
        reason: `Cost/scarcity tier "${resource.tier}" is hard-excluded by ${source}.`,
        hard: true,
        source,
      });
    }

    // Allowlist boundaries
    const allowedProviders = normalizeStringList(policy.allowedProviders, { lowercase: true });
    if (allowedProviders.length > 0 && !allowedProviders.includes(resource.provider)) {
      reasons.push({
        code: EXCLUSION_CODES.PROVIDER_NOT_ALLOWED,
        reason: `Provider "${resource.provider}" is outside ${source} allowedProviders.`,
        hard: true,
        source,
      });
    }

    const allowedAccounts = normalizeStringList(policy.allowedAccounts);
    if (allowedAccounts.length > 0 && (!resource.account || !allowedAccounts.includes(resource.account))) {
      reasons.push({
        code: EXCLUSION_CODES.ACCOUNT_NOT_ALLOWED,
        reason: `Account "${resource.account ?? 'none'}" is outside ${source} allowedAccounts.`,
        hard: true,
        source,
      });
    }

    const allowedRegions = normalizeStringList(policy.allowedRegions, { lowercase: true });
    if (
      allowedRegions.length > 0 &&
      (resource.regions.length === 0 || !resource.regions.some((r) => allowedRegions.includes(r)))
    ) {
      reasons.push({
        code: EXCLUSION_CODES.REGION_NOT_ALLOWED,
        reason: `Resource regions [${resource.regions.join(', ')}] do not intersect ${source} allowedRegions.`,
        hard: true,
        source,
      });
    }

    const allowedTiers = normalizeStringList(policy.allowedTiers, { lowercase: true });
    if (allowedTiers.length > 0 && !allowedTiers.includes(resource.tier)) {
      reasons.push({
        code: EXCLUSION_CODES.TIER_NOT_ALLOWED,
        reason: `Tier "${resource.tier}" is outside ${source} allowedTiers.`,
        hard: true,
        source,
      });
    }

    const requiredResidency = normalizeStringList(policy.requiredDataResidency, { lowercase: true });
    if (
      requiredResidency.length > 0 &&
      !requiredResidency.some((zone) => resource.dataResidency.includes(zone))
    ) {
      reasons.push({
        code: EXCLUSION_CODES.DATA_RESIDENCY_VIOLATION,
        reason: `Resource dataResidency [${resource.dataResidency.join(', ')}] does not satisfy required [${requiredResidency.join(', ')}].`,
        hard: true,
        source,
      });
    }

    const forbiddenPrivacy = normalizeStringList(policy.forbiddenPrivacyBoundaries, { lowercase: true });
    if (forbiddenPrivacy.includes(resource.privacyBoundary)) {
      reasons.push({
        code: EXCLUSION_CODES.PRIVACY_BOUNDARY_VIOLATION,
        reason: `Resource privacyBoundary "${resource.privacyBoundary}" is forbidden by ${source}.`,
        hard: true,
        source,
      });
    }

    // Custom hard rules (predicate or declarative)
    if (Array.isArray(policy.rules)) {
      for (const rule of policy.rules) {
        let excluded = false;
        if (typeof rule.predicate === 'function') {
          excluded = Boolean(rule.predicate(resource, request));
        } else if (typeof rule.field === 'string' && typeof rule.op === 'string') {
          excluded = evaluateDeclarativeRule(rule, resource, request);
        }
        if (excluded) {
          reasons.push({
            code: rule.code || EXCLUSION_CODES.HARD_EXCLUSION_RULE,
            reason: rule.reason || `Excluded by hard rule "${rule.id}".`,
            hard: true,
            source,
            ruleId: rule.id,
          });
        }
      }
    }
  }

  return {
    excluded: reasons.length > 0,
    reasons,
  };
}

/**
 * Stateful, provider-independent Health & Circuit Breaker tracker.
 */
export function createHealthTracker(options = {}) {
  const clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
  const circuitFailureThreshold = Number.isInteger(options.circuitFailureThreshold)
    ? Math.max(1, options.circuitFailureThreshold)
    : 3;
  const baseCooldownMs = Number.isFinite(options.baseCooldownMs) ? Math.max(1000, options.baseCooldownMs) : 15_000;
  const maxCooldownMs = Number.isFinite(options.maxCooldownMs) ? Math.max(baseCooldownMs, options.maxCooldownMs) : 300_000;
  const defaultRateLimitCooldownMs = Number.isFinite(options.defaultRateLimitCooldownMs)
    ? Math.max(1000, options.defaultRateLimitCooldownMs)
    : 60_000;

  /** @type {Map<string, object>} */
  const records = new Map();

  function recordSuccess(resourceId, { latencyMs = null } = {}) {
    const now = clock();
    const prev = records.get(resourceId);
    const totalCalls = (prev?.totalCalls ?? 0) + 1;
    const totalFailures = prev?.totalFailures ?? 0;
    const next = {
      resourceId,
      state: HEALTH_STATES.HEALTHY,
      consecutiveFailures: 0,
      totalCalls,
      totalFailures,
      errorRate: totalCalls > 0 ? totalFailures / totalCalls : 0,
      latencyMs: typeof latencyMs === 'number' && Number.isFinite(latencyMs) ? latencyMs : (prev?.latencyMs ?? null),
      cooldownUntil: null,
      lastFailureCode: null,
      lastFailureReason: null,
      updatedAt: now,
    };
    records.set(resourceId, next);
    return { ...next };
  }

  function recordFailure(resourceId, failure = {}) {
    const now = clock();
    const prev = records.get(resourceId);
    const statusCode = typeof failure.statusCode === 'number' ? failure.statusCode : null;
    const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
    const totalCalls = (prev?.totalCalls ?? 0) + 1;
    const totalFailures = (prev?.totalFailures ?? 0) + 1;

    let state = HEALTH_STATES.DEGRADED;
    let cooldownUntil = null;

    if (statusCode === 401 || statusCode === 403 || failure.authFailed === true) {
      state = HEALTH_STATES.UNHEALTHY;
      cooldownUntil = null; // Sticky until explicitly reset or healed
    } else if (statusCode === 429 || failure.rateLimited === true) {
      state = HEALTH_STATES.RATE_LIMITED;
      const retryMs = Number.isFinite(failure.retryAfterSeconds) && failure.retryAfterSeconds > 0
        ? failure.retryAfterSeconds * 1000
        : defaultRateLimitCooldownMs;
      cooldownUntil = now + Math.min(retryMs, maxCooldownMs);
    } else {
      const backoffMs = Math.min(baseCooldownMs * Math.pow(2, consecutiveFailures - 1), maxCooldownMs);
      cooldownUntil = now + backoffMs;
      state = consecutiveFailures >= circuitFailureThreshold
        ? HEALTH_STATES.CIRCUIT_OPEN
        : HEALTH_STATES.DEGRADED;
    }

    const next = {
      resourceId,
      state,
      consecutiveFailures,
      totalCalls,
      totalFailures,
      errorRate: totalCalls > 0 ? totalFailures / totalCalls : 1,
      latencyMs: prev?.latencyMs ?? null,
      cooldownUntil,
      lastFailureCode: statusCode ?? failure.code ?? 'RUNTIME_ERROR',
      lastFailureReason: failure.reason ?? failure.message ?? 'Execution failed',
      updatedAt: now,
    };
    records.set(resourceId, next);
    return { ...next };
  }

  function getState(resourceId) {
    const rec = records.get(resourceId);
    return rec ? { ...rec } : null;
  }

  function reset(resourceId) {
    if (resourceId === undefined) {
      records.clear();
      return;
    }
    records.delete(resourceId);
  }

  function snapshot() {
    const out = {};
    for (const [id, rec] of records.entries()) {
      out[id] = { ...rec };
    }
    return out;
  }

  return {
    recordSuccess,
    recordFailure,
    getState,
    reset,
    snapshot,
  };
}

/**
 * Evaluate resource health, circuit state, staleness, error rate, and latency.
 */
export function evaluateHealth(resource, policy = {}, context = {}) {
  const now = typeof context.now === 'number' ? context.now : Date.now();
  const allowDegraded = policy.allowDegraded === true;
  const allowUnknown = policy.allowUnknown !== false;
  const maxStalenessMs = Number.isFinite(policy.maxStalenessMs) ? policy.maxStalenessMs : null;
  const maxErrorRate = Number.isFinite(policy.maxErrorRate) ? policy.maxErrorRate : null;
  const targetLatencyMs = Number.isFinite(policy.targetLatencyMs) ? policy.targetLatencyMs : 1000;

  const tracked = context.healthTracker ? context.healthTracker.getState(resource.id) : null;
  const rawHealth = resource.health || {};

  // Prefer tracker state when it is at least as fresh as the static descriptor snapshot
  const rawUpdatedAt = parseTimestampMs(rawHealth.updatedAt);
  const useTracked = Boolean(tracked && (rawUpdatedAt === null || tracked.updatedAt >= rawUpdatedAt));
  const merged = useTracked
    ? {
        ...rawHealth,
        ...tracked,
        latencyMs: tracked.latencyMs ?? rawHealth.latencyMs ?? null,
      }
    : rawHealth;

  let effectiveState = merged.state || HEALTH_STATES.UNKNOWN;
  const cooldownUntil = parseTimestampMs(merged.cooldownUntil);
  const cooldownActive = cooldownUntil !== null && cooldownUntil > now;

  // If cooldown has expired on rate_limited or circuit_open, transition to degraded (half-open probe)
  if (
    (effectiveState === HEALTH_STATES.RATE_LIMITED || effectiveState === HEALTH_STATES.CIRCUIT_OPEN) &&
    cooldownUntil !== null &&
    cooldownUntil <= now
  ) {
    effectiveState = HEALTH_STATES.DEGRADED;
  }

  const reasons = [];
  let hardBlocked = false;

  if (effectiveState === HEALTH_STATES.UNHEALTHY) {
    hardBlocked = true;
    reasons.push({
      code: EXCLUSION_CODES.HEALTH_UNHEALTHY,
      reason: merged.lastFailureReason || 'Resource health state is unhealthy.',
      hard: true,
    });
  } else if (effectiveState === HEALTH_STATES.CIRCUIT_OPEN) {
    hardBlocked = true;
    reasons.push({
      code: EXCLUSION_CODES.HEALTH_CIRCUIT_OPEN,
      reason: `Circuit breaker is open${cooldownActive ? ` until ${new Date(cooldownUntil).toISOString()}` : ''}.`,
      hard: true,
    });
  } else if (effectiveState === HEALTH_STATES.RATE_LIMITED) {
    hardBlocked = true;
    reasons.push({
      code: EXCLUSION_CODES.HEALTH_RATE_LIMITED,
      reason: `Resource is rate-limited${cooldownActive ? ` until ${new Date(cooldownUntil).toISOString()}` : ''}.`,
      hard: true,
    });
  } else if (effectiveState === HEALTH_STATES.DEGRADED && !allowDegraded) {
    reasons.push({
      code: EXCLUSION_CODES.HEALTH_DEGRADED_BLOCKED,
      reason: 'Resource health is degraded and allowDegraded is false.',
      hard: false,
    });
  } else if (effectiveState === HEALTH_STATES.UNKNOWN && !allowUnknown) {
    reasons.push({
      code: EXCLUSION_CODES.HEALTH_UNKNOWN_BLOCKED,
      reason: 'Resource health is unknown and allowUnknown is false.',
      hard: false,
    });
  }

  // Heartbeat / probe staleness check
  const effectiveUpdatedAt = parseTimestampMs(merged.updatedAt);
  if (maxStalenessMs !== null && effectiveUpdatedAt !== null && now - effectiveUpdatedAt > maxStalenessMs) {
    reasons.push({
      code: EXCLUSION_CODES.HEALTH_STALE,
      reason: `Health snapshot is stale (${now - effectiveUpdatedAt}ms > ${maxStalenessMs}ms).`,
      hard: policy.failClosedOnStaleHealth !== false,
    });
    if (policy.failClosedOnStaleHealth !== false) hardBlocked = true;
  }

  // Error rate gate
  const errorRate = typeof merged.errorRate === 'number' && Number.isFinite(merged.errorRate)
    ? clampNumber(merged.errorRate, 0, 1, 0)
    : 0;
  if (maxErrorRate !== null && errorRate > maxErrorRate) {
    reasons.push({
      code: EXCLUSION_CODES.HEALTH_ERROR_RATE_EXCEEDED,
      reason: `Observed error rate ${(errorRate * 100).toFixed(1)}% exceeds max ${(maxErrorRate * 100).toFixed(1)}%.`,
      hard: false,
    });
  }

  // Compute healthScore (0..1)
  const baseByState = {
    [HEALTH_STATES.HEALTHY]: 1.0,
    [HEALTH_STATES.DEGRADED]: 0.55,
    [HEALTH_STATES.UNKNOWN]: 0.65,
    [HEALTH_STATES.RATE_LIMITED]: 0.1,
    [HEALTH_STATES.CIRCUIT_OPEN]: 0.05,
    [HEALTH_STATES.UNHEALTHY]: 0.0,
  };
  const healthScore = clampNumber((baseByState[effectiveState] ?? 0.5) * (1 - errorRate * 0.5), 0, 1, 0.5);

  // Compute latencyScore (0..1)
  const latencyMs = typeof merged.latencyMs === 'number' && Number.isFinite(merged.latencyMs) && merged.latencyMs >= 0
    ? merged.latencyMs
    : null;
  const latencyScore = latencyMs === null
    ? 0.65
    : clampNumber(1 / (1 + latencyMs / Math.max(1, targetLatencyMs)), 0.05, 1, 0.65);

  return {
    eligible: reasons.length === 0,
    hardBlocked,
    effectiveState,
    errorRate,
    latencyMs,
    healthScore,
    latencyScore,
    reasons,
  };
}

/**
 * Evaluate multi-dimensional quotas and concurrency limits.
 */
export function evaluateQuota(resource, request, options = {}) {
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const relaxReserve = options.relaxReserve === true;
  const quotas = resource.quotas || {};
  const demand = request?.workload?.quotaDemand || {};
  const reserveRatio = relaxReserve
    ? 0
    : clampNumber(
        request?.quotaPolicy?.reserveRatio ?? options.defaultReserveRatio ?? 0.05,
        0,
        0.9,
        0.05,
      );
  const maxQuotaStalenessMs = Number.isFinite(request?.quotaPolicy?.maxStalenessMs)
    ? request.quotaPolicy.maxStalenessMs
    : (Number.isFinite(options.maxQuotaStalenessMs) ? options.maxQuotaStalenessMs : null);
  const failClosedOnStale = request?.quotaPolicy?.failClosedOnStale ?? options.failClosedOnStale ?? false;

  const reasons = [];
  let hardBlocked = false;
  const headroomRatios = [];

  // Concurrency check if present
  if (quotas.concurrency && typeof quotas.concurrency === 'object') {
    const limit = quotas.concurrency.limit;
    const active = quotas.concurrency.active ?? 0;
    const needed = request?.workload?.concurrency ?? 1;
    if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 0) {
      const remaining = Math.max(0, limit - active);
      if (remaining < needed) {
        hardBlocked = true;
        reasons.push({
          code: EXCLUSION_CODES.CONCURRENCY_EXHAUSTED,
          reason: `Concurrency remaining (${remaining}) is less than required (${needed}).`,
          hard: true,
        });
      } else if (limit > 0) {
        headroomRatios.push(remaining / limit);
      }
    }
  }

  // Named quota metrics
  const metrics = quotas.metrics && typeof quotas.metrics === 'object' ? quotas.metrics : quotas;
  for (const [metricName, rawMetric] of Object.entries(metrics)) {
    if (metricName === 'concurrency' || metricName === 'updatedAt' || !rawMetric || typeof rawMetric !== 'object') {
      continue;
    }
    const limit = typeof rawMetric.limit === 'number' && Number.isFinite(rawMetric.limit) ? rawMetric.limit : null;
    const used = typeof rawMetric.used === 'number' && Number.isFinite(rawMetric.used) ? rawMetric.used : 0;
    const remaining = typeof rawMetric.remaining === 'number' && Number.isFinite(rawMetric.remaining)
      ? rawMetric.remaining
      : (limit !== null ? Math.max(0, limit - used) : null);

    // Check reset window: if resetAt is in the past and limit is known, quota has refreshed
    const resetAt = parseTimestampMs(rawMetric.resetAt);
    const effectiveRemaining = resetAt !== null && resetAt <= now && limit !== null ? limit : remaining;

    const updatedAt = parseTimestampMs(rawMetric.updatedAt ?? quotas.updatedAt);
    if (
      maxQuotaStalenessMs !== null &&
      updatedAt !== null &&
      now - updatedAt > maxQuotaStalenessMs &&
      failClosedOnStale
    ) {
      hardBlocked = true;
      reasons.push({
        code: EXCLUSION_CODES.QUOTA_STALE_BLOCKED,
        reason: `Quota metric "${metricName}" is stale (${now - updatedAt}ms > ${maxQuotaStalenessMs}ms).`,
        hard: true,
      });
      continue;
    }

    const requestedUnits = typeof demand[metricName] === 'number' && Number.isFinite(demand[metricName])
      ? demand[metricName]
      : 0;

    if (effectiveRemaining !== null) {
      if (effectiveRemaining <= 0 || effectiveRemaining < requestedUnits) {
        hardBlocked = true;
        reasons.push({
          code: EXCLUSION_CODES.QUOTA_EXHAUSTED,
          reason: `Quota "${metricName}" exhausted (remaining=${effectiveRemaining}, required=${requestedUnits}).`,
          hard: true,
        });
        continue;
      }

      if (limit !== null && limit > 0) {
        const postRemaining = effectiveRemaining - requestedUnits;
        const ratio = clampNumber(postRemaining / limit, 0, 1, 0);
        headroomRatios.push(ratio);
        if (reserveRatio > 0 && ratio < reserveRatio) {
          reasons.push({
            code: EXCLUSION_CODES.QUOTA_INSUFFICIENT_HEADROOM,
            reason: `Quota "${metricName}" post-request headroom ${(ratio * 100).toFixed(1)}% is below reserve ${(reserveRatio * 100).toFixed(1)}%.`,
            hard: false,
            softConstraint: SOFT_CONSTRAINTS.QUOTA_RESERVE_RATIO,
          });
        }
      }
    }
  }

  const quotaScore = headroomRatios.length > 0
    ? clampNumber(Math.min(...headroomRatios) * 0.6 + (headroomRatios.reduce((a, b) => a + b, 0) / headroomRatios.length) * 0.4, 0, 1, 0.7)
    : 0.75;

  return {
    eligible: reasons.length === 0,
    hardBlocked,
    quotaScore,
    reasons,
  };
}

/**
 * Estimate workload cost and enforce hard budget gates.
 */
export function evaluateCost(resource, request) {
  const cost = resource.cost || {};
  const workload = request?.workload || {};
  const budget = request?.budget || {};

  const fixedPerCall = Number.isFinite(cost.fixedPerCall) ? cost.fixedPerCall : 0;
  const perUnit = Number.isFinite(cost.perUnit) ? cost.perUnit : 0;
  const perInputUnit = Number.isFinite(cost.perInputUnit) ? cost.perInputUnit : 0;
  const perOutputUnit = Number.isFinite(cost.perOutputUnit) ? cost.perOutputUnit : 0;
  const perGbMonth = Number.isFinite(cost.perGbMonth) ? cost.perGbMonth : 0;
  const perHour = Number.isFinite(cost.perHour) ? cost.perHour : 0;

  const units = Number.isFinite(workload.units) ? Math.max(0, workload.units) : 0;
  const inputUnits = Number.isFinite(workload.inputUnits) ? Math.max(0, workload.inputUnits) : 0;
  const outputUnits = Number.isFinite(workload.outputUnits) ? Math.max(0, workload.outputUnits) : 0;
  const storageGb = Number.isFinite(workload.storageGb) ? Math.max(0, workload.storageGb) : 0;
  const durationHours = Number.isFinite(workload.durationHours) ? Math.max(0, workload.durationHours) : 0;

  const freeTierRemaining = Number.isFinite(cost.freeTierRemaining) ? Math.max(0, cost.freeTierRemaining) : 0;
  const totalBillableUnits = Math.max(0, units - freeTierRemaining);
  const freeTierCoversAll =
    resource.tier === COST_TIERS.FREE ||
    (freeTierRemaining > 0 && units > 0 && totalBillableUnits === 0 && inputUnits === 0 && outputUnits === 0);

  const estimatedCost = freeTierCoversAll
    ? 0
    : Number(
        (
          fixedPerCall +
          totalBillableUnits * perUnit +
          inputUnits * perInputUnit +
          outputUnits * perOutputUnit +
          storageGb * perGbMonth +
          durationHours * perHour
        ).toFixed(8),
      );

  const reasons = [];
  let hardBlocked = false;

  if (budget.requireFreeTier === true && resource.tier !== COST_TIERS.FREE && estimatedCost > 0) {
    hardBlocked = true;
    reasons.push({
      code: EXCLUSION_CODES.FREE_TIER_REQUIRED,
      reason: `Free tier required, but resource "${resource.id}" has tier "${resource.tier}" and estimated cost ${estimatedCost}.`,
      hard: true,
    });
  }

  if (
    typeof budget.maxEstimatedCost === 'number' &&
    Number.isFinite(budget.maxEstimatedCost) &&
    estimatedCost > budget.maxEstimatedCost
  ) {
    hardBlocked = true;
    reasons.push({
      code: EXCLUSION_CODES.COST_BUDGET_EXCEEDED,
      reason: `Estimated cost ${estimatedCost} exceeds hard budget cap ${budget.maxEstimatedCost}.`,
      hard: true,
    });
  }

  const tierRank = COST_TIER_RANK[resource.tier] ?? COST_TIER_RANK[COST_TIERS.STANDARD];
  const tierScore = clampNumber(1 - tierRank / 5, 0, 1, 0.4);

  // Absolute cost score when budget is known, else smooth inverse curve
  const referenceBudget =
    typeof budget.maxEstimatedCost === 'number' && budget.maxEstimatedCost > 0
      ? budget.maxEstimatedCost
      : 1.0;
  const costScore = estimatedCost <= 0
    ? 1.0
    : clampNumber(1 / (1 + estimatedCost / referenceBudget), 0.05, 1, 0.5);

  return {
    eligible: reasons.length === 0,
    hardBlocked,
    estimatedCost,
    currency: typeof cost.currency === 'string' && cost.currency.trim() ? cost.currency.trim().toUpperCase() : 'USD',
    tier: resource.tier,
    tierRank,
    tierScore,
    costScore,
    reasons,
  };
}

/**
 * Evaluate domain-agnostic base eligibility + soft preference alignment.
 */
export function evaluateBaseEligibility(resource, request, options = {}) {
  const relaxSoft = new Set(options.relaxedSoftConstraints || []);
  const req = request?.requirements || {};
  const prefs = request?.preferences || {};
  const reasons = [];
  let hardBlocked = false;

  if (resource.domain !== request.domain) {
    hardBlocked = true;
    reasons.push({
      code: EXCLUSION_CODES.DOMAIN_MISMATCH,
      reason: `Resource domain "${resource.domain}" does not match request domain "${request.domain}".`,
      hard: true,
    });
  }

  if (!resource.enabled) {
    hardBlocked = true;
    reasons.push({
      code: EXCLUSION_CODES.RESOURCE_DISABLED,
      reason: `Resource "${resource.id}" is disabled.`,
      hard: true,
    });
  }

  // Required capabilities (hard)
  const requiredCaps = normalizeStringList(req.capabilities, { lowercase: true });
  const missingCaps = requiredCaps.filter((c) => !resource.capabilities.includes(c));
  if (missingCaps.length > 0) {
    hardBlocked = true;
    reasons.push({
      code: EXCLUSION_CODES.CAPABILITY_MISSING,
      reason: `Missing required capability(s): [${missingCaps.join(', ')}].`,
      hard: true,
    });
  }

  // Required regions (hard)
  const requiredRegions = normalizeStringList(req.regions, { lowercase: true });
  if (
    requiredRegions.length > 0 &&
    !requiredRegions.some((r) => resource.regions.includes(r))
  ) {
    hardBlocked = true;
    reasons.push({
      code: EXCLUSION_CODES.REGION_NOT_ALLOWED,
      reason: `Resource regions [${resource.regions.join(', ')}] do not match required [${requiredRegions.join(', ')}].`,
      hard: true,
    });
  }

  // Max latency SLA (hard if strictLatencySla === true, else soft-relaxable)
  if (
    typeof req.maxLatencyMs === 'number' &&
    Number.isFinite(req.maxLatencyMs) &&
    typeof resource.health?.latencyMs === 'number' &&
    resource.health.latencyMs > req.maxLatencyMs
  ) {
    const isHard = req.strictLatencySla === true;
    if (isHard || !relaxSoft.has(SOFT_CONSTRAINTS.MAX_LATENCY_MS)) {
      if (isHard) hardBlocked = true;
      reasons.push({
        code: EXCLUSION_CODES.LATENCY_SLA_EXCEEDED,
        reason: `Observed latency ${resource.health.latencyMs}ms exceeds maxLatencyMs ${req.maxLatencyMs}ms.`,
        hard: isHard,
        softConstraint: isHard ? undefined : SOFT_CONSTRAINTS.MAX_LATENCY_MS,
      });
    }
  }

  // Soft preferences bonus (0..1)
  let prefHits = 0;
  let prefTotal = 0;
  const preferredProviders = normalizeStringList(prefs.providers, { lowercase: true });
  if (preferredProviders.length > 0 && !relaxSoft.has(SOFT_CONSTRAINTS.PREFERRED_PROVIDERS)) {
    prefTotal += 1;
    if (preferredProviders.includes(resource.provider)) prefHits += 1;
  }
  const preferredRegions = normalizeStringList(prefs.regions, { lowercase: true });
  if (preferredRegions.length > 0 && !relaxSoft.has(SOFT_CONSTRAINTS.PREFERRED_REGIONS)) {
    prefTotal += 1;
    if (resource.regions.some((r) => preferredRegions.includes(r))) prefHits += 1;
  }
  const preferredTags = normalizeStringList(prefs.tags, { lowercase: true });
  if (preferredTags.length > 0 && !relaxSoft.has(SOFT_CONSTRAINTS.PREFERRED_TAGS)) {
    prefTotal += 1;
    const matched = preferredTags.filter((t) => resource.tags.includes(t)).length;
    prefHits += matched / preferredTags.length;
  }

  const resourcePref = typeof resource.preference === 'number' && Number.isFinite(resource.preference)
    ? clampNumber(resource.preference, 0, 1, 0.5)
    : 0.5;
  const preferenceScore = prefTotal > 0
    ? clampNumber((prefHits / prefTotal) * 0.7 + resourcePref * 0.3, 0, 1, 0.5)
    : resourcePref;

  // Deterministic workload spreading factor (higher when fewer active/recent dispatches)
  const activeCount = typeof resource.load?.active === 'number' && Number.isFinite(resource.load.active)
    ? Math.max(0, resource.load.active)
    : 0;
  const dispatchCount = typeof resource.load?.recentDispatches === 'number' && Number.isFinite(resource.load.recentDispatches)
    ? Math.max(0, resource.load.recentDispatches)
    : 0;
  const spreadScore = clampNumber(1 / (1 + dispatchCount * 0.35 + activeCount * 0.5), 0.05, 1, 1);

  return {
    eligible: reasons.length === 0,
    hardBlocked,
    preferenceScore,
    spreadScore,
    reasons,
  };
}
