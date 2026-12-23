/**
 * ATAX Gravity Engine — Standalone, Provider-Independent Routing Core
 *
 * Orchestrates resource discovery, hard exclusions, domain-profile eligibility,
 * health/circuit tracking, quota headroom, cost estimation, deterministic
 * gravity scoring, and guarded fallback execution across:
 *   compute | ai_inference | intelligence | hosting | storage
 */

import {
  FALLBACK_STRATEGIES,
  GRAVITY_CONTRACT_VERSION,
  HEALTH_RANK,
  ROUTING_STATUS,
  SOFT_CONSTRAINTS,
  clampNumber,
  validateExclusionPolicy,
  validateFallbackPolicy,
  validateRouteRequest,
} from './contract.mjs';
import { createResourceDiscoveryRegistry } from './discovery.mjs';
import {
  createHealthTracker,
  evaluateBaseEligibility,
  evaluateCost,
  evaluateHardExclusions,
  evaluateHealth,
  evaluateQuota,
} from './policies.mjs';
import { createProfileRegistry } from './profiles.mjs';

function computeGravityScore(components, weights) {
  let weightedSum = 0;
  let totalWeight = 0;
  for (const [key, rawWeight] of Object.entries(weights || {})) {
    if (typeof rawWeight !== 'number' || !Number.isFinite(rawWeight) || rawWeight <= 0) continue;
    const value = clampNumber(components[key] ?? 0.5, 0, 1, 0.5);
    weightedSum += value * rawWeight;
    totalWeight += rawWeight;
  }
  if (totalWeight <= 0) return 0;
  return Number((weightedSum / totalWeight).toFixed(6));
}

function compareEvaluations(a, b) {
  if (b.gravityScore !== a.gravityScore) return b.gravityScore - a.gravityScore;
  if (b.resource.priority !== a.resource.priority) return b.resource.priority - a.resource.priority;
  if (a.cost.tierRank !== b.cost.tierRank) return a.cost.tierRank - b.cost.tierRank;
  const healthA = HEALTH_RANK[a.health.effectiveState] ?? 99;
  const healthB = HEALTH_RANK[b.health.effectiveState] ?? 99;
  if (healthA !== healthB) return healthA - healthB;
  if (a.cost.estimatedCost !== b.cost.estimatedCost) return a.cost.estimatedCost - b.cost.estimatedCost;
  return a.resource.id.localeCompare(b.resource.id);
}

function resolveFallbackStrategies(requestFallback, profileFallback, engineFallback) {
  const merged = {
    ...(engineFallback || {}),
    ...(profileFallback || {}),
    ...(requestFallback || {}),
  };
  let strategies;
  if (Array.isArray(requestFallback?.strategies)) {
    strategies = [...requestFallback.strategies];
  } else if (requestFallback?.strategy) {
    strategies = [requestFallback.strategy];
  } else if (Array.isArray(profileFallback?.strategies)) {
    strategies = [...profileFallback.strategies];
  } else if (profileFallback?.strategy) {
    strategies = [profileFallback.strategy];
  } else if (Array.isArray(engineFallback?.strategies)) {
    strategies = [...engineFallback.strategies];
  } else if (engineFallback?.strategy) {
    strategies = [engineFallback.strategy];
  } else {
    strategies = [FALLBACK_STRATEGIES.FAIL_CLOSED];
  }

  return {
    strategies,
    maxAttempts: Number.isInteger(merged.maxAttempts) ? merged.maxAttempts : 3,
    allowUnknownInFallback: merged.allowUnknownInFallback !== false,
  };
}

function isRetryableFailure(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.retryable === true) return true;
  if (err.retryable === false) return false;
  const status = typeof err.statusCode === 'number'
    ? err.statusCode
    : (typeof err.status === 'number' ? err.status : null);
  const code = typeof err.code === 'string' ? err.code.toUpperCase() : '';
  const failureKind = typeof err.failureKind === 'string' ? err.failureKind.toLowerCase() : '';
  const msg = typeof err.message === 'string' ? err.message : '';
  if (status === 401) return false;
  if (status === 429 || status === 408 || status === 402) return true;
  if (status !== null && status >= 500 && status <= 599) return true;
  if (status === 403) {
    if ([
      'QUOTA_EXCEEDED',
      'BILLING_REQUIRED',
      'RATE_LIMITED',
      'ACCOUNT_SUSPENDED',
      'RUNNER_UNAVAILABLE',
      'CAPACITY_EXHAUSTED',
      'PROVIDER_UNAVAILABLE',
    ].includes(code)) return true;
    if ([
      'rate_limited',
      'quota_exhausted',
      'billing_required',
      'suspended',
      'runner_unavailable',
      'service_unavailable',
    ].includes(failureKind)) return true;
    if (/quota|billing|payment|spend\s*limit|rate[\s-]?limit|suspended|runner\s*unavailable|minutes\s*exhausted|actions.*disabled/i.test(msg)) {
      return true;
    }
    return false;
  }
  if (status !== null && status >= 400 && status < 500) return false;
  if ([
    'rate_limited',
    'quota_exhausted',
    'billing_required',
    'suspended',
    'runner_unavailable',
    'transient_5xx',
    'timeout',
    'network_error',
    'service_unavailable',
    'build_cancelled',
  ].includes(failureKind)) return true;
  return [
    'ETIMEDOUT',
    'ECONNRESET',
    'ECONNREFUSED',
    'EAI_AGAIN',
    'RATE_LIMITED',
    'TEMPORARY_UNAVAILABLE',
    'QUOTA_EXCEEDED',
    'BILLING_REQUIRED',
    'RUNNER_UNAVAILABLE',
    'BUILD_CANCELLED',
    'ACTIONS_CANCELLED_ZERO_STEPS',
    'PROVIDER_UNAVAILABLE',
    'ACCOUNT_SUSPENDED',
    'CAPACITY_EXHAUSTED',
    'SERVICE_UNAVAILABLE',
    'DISPATCH_FAILED',
  ].includes(code);
}

/**
 * Create a standalone, provider-independent Gravity Engine instance.
 */
export function createGravityEngine(options = {}) {
  const clock = typeof options.clock === 'function' ? options.clock : () => Date.now();

  if (options.globalHardExclusions !== undefined) {
    const check = validateExclusionPolicy(options.globalHardExclusions);
    if (!check.valid) {
      throw new Error(`Invalid globalHardExclusions: ${check.errors.join(' ')}`);
    }
  }
  if (options.defaultFallbackPolicy !== undefined) {
    const check = validateFallbackPolicy(options.defaultFallbackPolicy);
    if (!check.valid) {
      throw new Error(`Invalid defaultFallbackPolicy: ${check.errors.join(' ')}`);
    }
  }

  const discovery = options.discovery || createResourceDiscoveryRegistry({
    clock,
    sources: options.sources || [],
    defaultTimeoutMs: options.discoveryTimeoutMs,
    cacheTtlMs: options.discoveryCacheTtlMs,
  });

  const profiles = options.profiles || createProfileRegistry(options.customProfiles || []);
  const healthTracker = options.healthTracker || createHealthTracker({
    clock,
    ...(options.healthTrackerOptions || {}),
  });
  const globalHardExclusions = options.globalHardExclusions || null;
  const defaultFallbackPolicy = options.defaultFallbackPolicy || null;

  function evaluateCandidate(resource, request, profile, stageOptions = {}) {
    const now = stageOptions.now;
    const relaxedSoftConstraints = stageOptions.relaxedSoftConstraints || [];
    const policyLayers = [
      { source: 'global', policy: globalHardExclusions },
      { source: `profile:${profile.id}`, policy: profile.hardExclusions },
      { source: 'request', policy: request.exclusions },
    ];

    const hardEx = evaluateHardExclusions(resource, request, policyLayers);
    const base = evaluateBaseEligibility(resource, request, { relaxedSoftConstraints });
    const domainEval = typeof profile.evaluateDomain === 'function'
      ? profile.evaluateDomain(resource, request)
      : { eligible: true, hardBlocked: false, qualityScore: 0.7, reasons: [] };

    const healthPolicy = {
      ...(profile.healthPolicy || {}),
      ...(request.healthPolicy || {}),
      ...(stageOptions.healthOverrides || {}),
    };
    const health = evaluateHealth(resource, healthPolicy, { now, healthTracker });

    const quota = evaluateQuota(resource, request, {
      now,
      defaultReserveRatio: profile.quotaPolicy?.defaultReserveRatio ?? 0.05,
      maxQuotaStalenessMs: profile.quotaPolicy?.maxStalenessMs,
      failClosedOnStale: profile.quotaPolicy?.failClosedOnStale,
      relaxReserve: relaxedSoftConstraints.includes(SOFT_CONSTRAINTS.QUOTA_RESERVE_RATIO),
    });

    const cost = evaluateCost(resource, request);

    const reasons = [
      ...hardEx.reasons,
      ...base.reasons,
      ...domainEval.reasons,
      ...health.reasons,
      ...quota.reasons,
      ...cost.reasons,
    ];

    const hardExcluded =
      hardEx.excluded ||
      base.hardBlocked ||
      domainEval.hardBlocked ||
      health.hardBlocked ||
      quota.hardBlocked ||
      cost.hardBlocked ||
      reasons.some((r) => r.hard === true);

    const eligible = reasons.length === 0;

    const scoreBreakdown = {
      health: health.healthScore,
      quota: quota.quotaScore,
      cost: cost.costScore,
      tier: cost.tierScore,
      quality: domainEval.qualityScore,
      latency: health.latencyScore,
      preference: base.preferenceScore,
      spread: base.spreadScore,
    };

    const gravityScore = computeGravityScore(scoreBreakdown, profile.weights);

    return {
      resource,
      eligible,
      hardExcluded,
      gravityScore,
      scoreBreakdown,
      health: {
        effectiveState: health.effectiveState,
        errorRate: health.errorRate,
        latencyMs: health.latencyMs,
      },
      cost: {
        estimatedCost: cost.estimatedCost,
        currency: cost.currency,
        tier: cost.tier,
        tierRank: cost.tierRank,
      },
      reasons,
    };
  }

  /**
   * Deterministically route a request across discovered/supplied candidates.
   */
  async function route(request, options = {}) {
    const now = clock();
    const routedAt = new Date(now).toISOString();

    const validation = validateRouteRequest(request);
    if (!validation.valid) {
      return {
        contractVersion: GRAVITY_CONTRACT_VERSION,
        status: ROUTING_STATUS.INVALID_REQUEST,
        domain: request?.domain ?? null,
        profileId: request?.profileId ?? null,
        routedAt,
        selected: null,
        rankedCandidates: [],
        excludedCandidates: [],
        fallback: {
          applied: false,
          stage: null,
          relaxedConstraints: [],
          strategiesEvaluated: [],
        },
        discovery: {
          totalDiscovered: 0,
          invalidCount: 0,
          sourceErrors: [],
          cacheHit: false,
        },
        errors: validation.errors,
      };
    }

    // Resolve profile
    const profile = request.profileId
      ? profiles.get(request.profileId)
      : profiles.getDefaultForDomain(request.domain);

    if (!profile) {
      return {
        contractVersion: GRAVITY_CONTRACT_VERSION,
        status: ROUTING_STATUS.INVALID_REQUEST,
        domain: request.domain,
        profileId: request.profileId ?? null,
        routedAt,
        selected: null,
        rankedCandidates: [],
        excludedCandidates: [],
        fallback: {
          applied: false,
          stage: null,
          relaxedConstraints: [],
          strategiesEvaluated: [],
        },
        discovery: {
          totalDiscovered: 0,
          invalidCount: 0,
          sourceErrors: [],
          cacheHit: false,
        },
        errors: [`Unknown routing profile "${request.profileId}" for domain "${request.domain}".`],
      };
    }

    if (profile.domain !== request.domain) {
      return {
        contractVersion: GRAVITY_CONTRACT_VERSION,
        status: ROUTING_STATUS.INVALID_REQUEST,
        domain: request.domain,
        profileId: profile.id,
        routedAt,
        selected: null,
        rankedCandidates: [],
        excludedCandidates: [],
        fallback: {
          applied: false,
          stage: null,
          relaxedConstraints: [],
          strategiesEvaluated: [],
        },
        discovery: {
          totalDiscovered: 0,
          invalidCount: 0,
          sourceErrors: [],
          cacheHit: false,
        },
        errors: [`Profile "${profile.id}" belongs to domain "${profile.domain}", not "${request.domain}".`],
      };
    }

    // Discover candidates (registered sources + inline candidates)
    const discoveryReport = await discovery.discover(
      {
        domain: request.domain,
        inlineCandidates: request.candidates || [],
        refresh: options.refreshDiscovery === true || request.refreshDiscovery === true,
      },
      { bypassCache: options.bypassCache === true },
    );

    // Primary evaluation pass
    const primaryEvals = discoveryReport.resources.map((res) =>
      evaluateCandidate(res, request, profile, { now }),
    );

    const primaryEligible = primaryEvals.filter((e) => e.eligible).sort(compareEvaluations);
    const primaryExcluded = primaryEvals.filter((e) => !e.eligible).sort(compareEvaluations);

    if (primaryEligible.length > 0) {
      return {
        contractVersion: GRAVITY_CONTRACT_VERSION,
        status: ROUTING_STATUS.ROUTED,
        domain: request.domain,
        profileId: profile.id,
        routedAt,
        selected: primaryEligible[0],
        rankedCandidates: primaryEligible,
        excludedCandidates: primaryExcluded,
        fallback: {
          applied: false,
          stage: null,
          relaxedConstraints: [],
          strategiesEvaluated: [],
        },
        discovery: {
          totalDiscovered: discoveryReport.totalDiscovered,
          invalidCount: discoveryReport.invalidResources.length,
          sourceErrors: discoveryReport.sourceErrors,
          cacheHit: discoveryReport.cacheHit,
        },
        errors: [],
      };
    }

    // Primary pool empty — run configured fallback strategies while strictly preserving hard exclusions & pins
    const fallbackCfg = resolveFallbackStrategies(request.fallback, profile.defaultFallback, defaultFallbackPolicy);
    const strategiesEvaluated = [];
    const relaxedSoftSet = new Set();
    const healthOverrides = {};

    for (const strategy of fallbackCfg.strategies) {
      strategiesEvaluated.push(strategy);

      if (strategy === FALLBACK_STRATEGIES.FAIL_CLOSED) {
        break;
      }

      if (strategy === FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS) {
        relaxedSoftSet.add(SOFT_CONSTRAINTS.QUOTA_RESERVE_RATIO);
        relaxedSoftSet.add(SOFT_CONSTRAINTS.MAX_LATENCY_MS);
        relaxedSoftSet.add(SOFT_CONSTRAINTS.PREFERRED_PROVIDERS);
        relaxedSoftSet.add(SOFT_CONSTRAINTS.PREFERRED_REGIONS);
        relaxedSoftSet.add(SOFT_CONSTRAINTS.PREFERRED_TAGS);
      } else if (strategy === FALLBACK_STRATEGIES.DEGRADED_ALLOWED) {
        healthOverrides.allowDegraded = true;
        if (fallbackCfg.allowUnknownInFallback) {
          healthOverrides.allowUnknown = true;
        }
      } else if (strategy === FALLBACK_STRATEGIES.CROSS_TIER) {
        relaxedSoftSet.add(SOFT_CONSTRAINTS.QUOTA_RESERVE_RATIO);
        relaxedSoftSet.add(SOFT_CONSTRAINTS.PREFERRED_PROVIDERS);
      } else if (strategy === FALLBACK_STRATEGIES.ORDERED_RANKED) {
        // Re-evaluate without relaxing hard exclusions; if only soft constraints blocked, allow ranked fallback
        relaxedSoftSet.add(SOFT_CONSTRAINTS.QUOTA_RESERVE_RATIO);
        relaxedSoftSet.add(SOFT_CONSTRAINTS.MAX_LATENCY_MS);
        healthOverrides.allowDegraded = true;
      }

      const fallbackEvals = discoveryReport.resources.map((res) =>
        evaluateCandidate(res, request, profile, {
          now,
          relaxedSoftConstraints: Array.from(relaxedSoftSet),
          healthOverrides,
        }),
      );

      // Inviolable guard: hardExcluded candidates can NEVER enter the eligible fallback pool
      const fallbackEligible = fallbackEvals
        .filter((e) => e.eligible && !e.hardExcluded)
        .sort(compareEvaluations);

      if (fallbackEligible.length > 0) {
        const fallbackExcluded = fallbackEvals
          .filter((e) => !e.eligible || e.hardExcluded)
          .sort(compareEvaluations);
        return {
          contractVersion: GRAVITY_CONTRACT_VERSION,
          status: ROUTING_STATUS.FALLBACK_ROUTED,
          domain: request.domain,
          profileId: profile.id,
          routedAt,
          selected: fallbackEligible[0],
          rankedCandidates: fallbackEligible,
          excludedCandidates: fallbackExcluded,
          fallback: {
            applied: true,
            stage: strategy,
            relaxedConstraints: Array.from(relaxedSoftSet),
            strategiesEvaluated,
          },
          discovery: {
            totalDiscovered: discoveryReport.totalDiscovered,
            invalidCount: discoveryReport.invalidResources.length,
            sourceErrors: discoveryReport.sourceErrors,
            cacheHit: discoveryReport.cacheHit,
          },
          errors: [],
        };
      }
    }

    return {
      contractVersion: GRAVITY_CONTRACT_VERSION,
      status: ROUTING_STATUS.NO_ELIGIBLE_RESOURCE,
      domain: request.domain,
      profileId: profile.id,
      routedAt,
      selected: null,
      rankedCandidates: [],
      excludedCandidates: primaryExcluded,
      fallback: {
        applied: false,
        stage: null,
        relaxedConstraints: Array.from(relaxedSoftSet),
        strategiesEvaluated,
      },
      discovery: {
        totalDiscovered: discoveryReport.totalDiscovered,
        invalidCount: discoveryReport.invalidResources.length,
        sourceErrors: discoveryReport.sourceErrors,
        cacheHit: discoveryReport.cacheHit,
      },
      errors: [],
    };
  }

  /**
   * Route and execute with policy-bounded runtime failover and live HealthTracker updates.
   */
  async function executeWithFallback(request, executor, options = {}) {
    if (typeof executor !== 'function') {
      throw new TypeError('executeWithFallback requires an executor(resource, context) function.');
    }

    const decision = await route(request, options);
    if (!decision.selected) {
      return {
        contractVersion: GRAVITY_CONTRACT_VERSION,
        ok: false,
        status: decision.status,
        selected: null,
        result: null,
        attempts: [],
        decision,
        error: decision.errors[0] || 'No eligible resource available for routing.',
      };
    }

    const profile = decision.profileId ? profiles.get(decision.profileId) : null;
    const fallbackCfg = resolveFallbackStrategies(request.fallback, profile?.defaultFallback, defaultFallbackPolicy);
    const isFailClosed =
      fallbackCfg.strategies.length === 1 && fallbackCfg.strategies[0] === FALLBACK_STRATEGIES.FAIL_CLOSED;
    const isPinnedResource = Boolean(request.pin?.resourceId);
    const maxAttempts = isFailClosed || isPinnedResource
      ? 1
      : Math.min(fallbackCfg.maxAttempts, decision.rankedCandidates.length);

    const attempts = [];
    let lastError = null;

    for (let i = 0; i < maxAttempts; i += 1) {
      const candidate = decision.rankedCandidates[i];
      const startedAt = clock();
      try {
        const result = await executor(candidate.resource, {
          attempt: i + 1,
          maxAttempts,
          candidate,
          decision,
        });
        const latencyMs = Math.max(0, clock() - startedAt);
        healthTracker.recordSuccess(candidate.resource.id, { latencyMs });
        attempts.push({
          attempt: i + 1,
          resourceId: candidate.resource.id,
          provider: candidate.resource.provider,
          ok: true,
          latencyMs,
        });
        return {
          contractVersion: GRAVITY_CONTRACT_VERSION,
          ok: true,
          status: i === 0 ? decision.status : ROUTING_STATUS.FALLBACK_ROUTED,
          selected: candidate,
          result,
          attempts,
          decision,
          error: null,
        };
      } catch (err) {
        const latencyMs = Math.max(0, clock() - startedAt);
        const statusCode = typeof err?.statusCode === 'number'
          ? err.statusCode
          : (typeof err?.status === 'number' ? err.status : null);
        const retryable = isRetryableFailure(err);

        healthTracker.recordFailure(candidate.resource.id, {
          statusCode,
          retryAfterSeconds: err?.retryAfterSeconds,
          code: err?.code,
          reason: err instanceof Error ? err.message : String(err),
          retryable,
        });

        attempts.push({
          attempt: i + 1,
          resourceId: candidate.resource.id,
          provider: candidate.resource.provider,
          ok: false,
          latencyMs,
          statusCode,
          retryable,
          error: err instanceof Error ? err.message : String(err),
        });
        lastError = err;

        if (!retryable) {
          break;
        }
      }
    }

    return {
      contractVersion: GRAVITY_CONTRACT_VERSION,
      ok: false,
      status: ROUTING_STATUS.NO_ELIGIBLE_RESOURCE,
      selected: null,
      result: null,
      attempts,
      decision,
      error: lastError instanceof Error ? lastError.message : String(lastError ?? 'Execution failed.'),
    };
  }

  return {
    contractVersion: GRAVITY_CONTRACT_VERSION,
    discovery,
    profiles,
    healthTracker,
    route,
    executeWithFallback,
  };
}
