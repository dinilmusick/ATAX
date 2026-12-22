/**
 * tools/atax-mcp/account-rotator.mjs
 * Universal Quota-Aware Account Rotator, Passive Header Harvester,
 * Sliding-Window Usage Ledger, Circuit Breakers, and Resource-to-Account Affinity Cache.
 *
 * Zero external dependencies; Cloudflare Workers & Node.js compatible.
 * Rotates fungible pools (e.g. Google AI Studio, Groq, Cerebras, Cloudflare, GitHub, CircleCI, GitLab, Vercel)
 * strictly by remaining quota headroom, freshness, health, and cooldowns while pinning owned resources.
 */
import {
  selectBestAccountForCapability,
  classifyGravityFailure,
  recordGravityAccountOutcome,
  createGravityFailoverState,
  resetGravityFailoverState,
  defaultGravityFailoverState,
} from './gravity-router.mjs';

const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
const DEFAULT_AUTH_BREAKER_MS = 10 * 60_000;
const DEFAULT_OUTAGE_BASE_MS = 15_000;
const MAX_OUTAGE_BACKOFF_MS = 5 * 60_000;

function accountKey(provider, alias) {
  return `${String(provider || '').trim().toLowerCase()}:${String(alias || '').trim().toUpperCase()}`;
}

function currentCycleKey(nowMs = Date.now(), scope = 'monthly') {
  const iso = new Date(nowMs).toISOString();
  if (scope === 'daily') return iso.slice(0, 10);
  if (scope === 'weekly') {
    const d = new Date(nowMs);
    const startOfYear = Date.UTC(d.getUTCFullYear(), 0, 1);
    const week = Math.floor((nowMs - startOfYear) / (7 * 86_400_000)) + 1;
    return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
  }
  return iso.slice(0, 7);
}

function resourceAffinityKey(provider, resourceKey) {
  return `${String(provider || '').trim().toLowerCase()}::${String(resourceKey || '').trim().toLowerCase()}`;
}

export function createAccountRotatorState() {
  return {
    accounts: new Map(),
    resourceAffinity: new Map(),
    gravityFailoverState: createGravityFailoverState(),
  };
}

export const defaultAccountRotatorState = createAccountRotatorState();

export function resetAccountRotatorState(state = defaultAccountRotatorState) {
  state?.accounts?.clear?.();
  state?.resourceAffinity?.clear?.();
  if (state === defaultAccountRotatorState) {
    resetGravityFailoverState(defaultGravityFailoverState);
  } else if (state?.gravityFailoverState) {
    resetGravityFailoverState(state.gravityFailoverState);
  }
}

function resolveRotatorGravityState(state, explicitGravityState) {
  if (explicitGravityState) return explicitGravityState;
  if (state === defaultAccountRotatorState) return defaultGravityFailoverState;
  if (state && typeof state === 'object') {
    if (!state.gravityFailoverState) state.gravityFailoverState = createGravityFailoverState();
    return state.gravityFailoverState;
  }
  return defaultGravityFailoverState;
}

export function getAccountRotationRecord(state = defaultAccountRotatorState, provider, alias) {
  const k = accountKey(provider, alias);
  const existing = state?.accounts?.get?.(k);
  if (existing) return { ...existing };
  return {
    provider: String(provider || '').trim().toLowerCase(),
    alias: String(alias || '').trim().toUpperCase(),
    dispatchCount: 0,
    activeCount: 0,
    requestsUsed: 0,
    tokensUsed: 0,
    estimatedUnitsUsed: 0,
    cycleKey: currentCycleKey(),
    consecutiveErrors: 0,
    healthState: 'healthy',
    rateLimitRemaining: null,
    rateLimitLimit: null,
    rateLimitResetAt: null,
    quotaRemainingOverride: null,
    quotaTotalOverride: null,
    cooldownUntil: null,
    rateLimitedUntil: null,
    authFailedUntil: null,
    lastStatusCode: null,
    lastError: null,
    lastUsedAt: null,
  };
}

export function pinResourceAccountAffinity(
  state = defaultAccountRotatorState,
  provider,
  resourceKey,
  alias,
  nowMs = Date.now(),
) {
  if (!state?.resourceAffinity || !provider || !resourceKey || !alias) return null;
  const key = resourceAffinityKey(provider, resourceKey);
  const record = {
    provider: String(provider).trim().toLowerCase(),
    resourceKey: String(resourceKey).trim(),
    alias: String(alias).trim().toUpperCase(),
    updatedAt: new Date(nowMs).toISOString(),
  };
  state.resourceAffinity.set(key, record);
  return { ...record };
}

export function getResourceAccountAffinity(state = defaultAccountRotatorState, provider, resourceKey) {
  if (!state?.resourceAffinity || !provider || !resourceKey) return null;
  const hit = state.resourceAffinity.get(resourceAffinityKey(provider, resourceKey));
  return hit ? { ...hit } : null;
}

export function acquireAccountLease(
  state = defaultAccountRotatorState,
  provider,
  alias,
  nowMs = Date.now(),
) {
  if (!state?.accounts || !provider || !alias) return null;
  const k = accountKey(provider, alias);
  const prev = getAccountRotationRecord(state, provider, alias);
  const next = {
    ...prev,
    activeCount: Math.max(0, Number(prev.activeCount || 0)) + 1,
    lastUsedAt: new Date(nowMs).toISOString(),
  };
  state.accounts.set(k, next);
  return { ...next };
}

export function releaseAccountLease(
  state = defaultAccountRotatorState,
  provider,
  alias,
) {
  if (!state?.accounts || !provider || !alias) return null;
  const k = accountKey(provider, alias);
  const prev = getAccountRotationRecord(state, provider, alias);
  const next = {
    ...prev,
    activeCount: Math.max(0, Number(prev.activeCount || 0) - 1),
  };
  state.accounts.set(k, next);
  return { ...next };
}

/**
 * Records estimated native-unit consumption for providers without a live GET balance endpoint
 * (e.g. GitHub personal Actions minutes, CircleCI credits, AI Studio RPM, Render instance-hours).
 * Automatically resets when the billing cycle rolls over.
 */
export function recordEstimatedBurn(
  state = defaultAccountRotatorState,
  provider,
  alias,
  { units = 1, scope = 'monthly', nowMs = Date.now() } = {},
) {
  if (!state?.accounts || !provider || !alias) return null;
  const k = accountKey(provider, alias);
  const prev = getAccountRotationRecord(state, provider, alias);
  const cycleKey = currentCycleKey(nowMs, scope);
  const rolledOver = prev.cycleKey && prev.cycleKey !== cycleKey;
  const delta = typeof units === 'number' && Number.isFinite(units) && units > 0 ? units : 0;
  const next = {
    ...prev,
    cycleKey,
    estimatedUnitsUsed: Number(((rolledOver ? 0 : Number(prev.estimatedUnitsUsed || 0)) + delta).toFixed(4)),
    lastUsedAt: new Date(nowMs).toISOString(),
  };
  state.accounts.set(k, next);
  return { ...next };
}

function readHeader(headers, ...names) {
  if (!headers) return null;
  const isHeadersObj = typeof headers.get === 'function';
  for (const name of names) {
    const val = isHeadersObj
      ? headers.get(name)
      : headers[name] ?? headers[name.toLowerCase()] ?? headers[name.toUpperCase()];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return null;
}

function parseOptionalNumber(raw) {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseResetIso(raw, nowMs) {
  if (!raw) return null;
  const num = Number(raw);
  if (Number.isFinite(num)) {
    // Unix epoch seconds (> 1e9) vs relative seconds
    if (num > 1_000_000_000) return new Date(num * 1000).toISOString();
    if (num > 0) return new Date(nowMs + num * 1000).toISOString();
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/**
 * Passively harvests rate-limit / quota / health telemetry from any live provider HTTP response
 * without spending extra probe calls.
 */
export function harvestProviderResponseHeaders(
  state = defaultAccountRotatorState,
  provider,
  alias,
  {
    headers = null,
    statusCode = 200,
    tokensConsumed = 0,
    requestsConsumed = 1,
    error = null,
    nowMs = Date.now(),
  } = {},
) {
  if (!state?.accounts || !provider || !alias) return null;
  const k = accountKey(provider, alias);
  const prev = getAccountRotationRecord(state, provider, alias);

  const remReq = parseOptionalNumber(
    readHeader(
      headers,
      'x-ratelimit-remaining-requests',
      'x-ratelimit-remaining',
      'ratelimit-remaining',
      'x-github-ratelimit-remaining',
    ),
  );
  const limReq = parseOptionalNumber(
    readHeader(
      headers,
      'x-ratelimit-limit-requests',
      'x-ratelimit-limit',
      'ratelimit-limit',
      'x-github-ratelimit-limit',
    ),
  );
  const remTok = parseOptionalNumber(readHeader(headers, 'x-ratelimit-remaining-tokens'));
  const limTok = parseOptionalNumber(readHeader(headers, 'x-ratelimit-limit-tokens'));
  const resetRaw = readHeader(
    headers,
    'x-ratelimit-reset-requests',
    'x-ratelimit-reset',
    'ratelimit-reset',
    'x-ratelimit-reset-tokens',
  );
  const retryAfterSec = parseOptionalNumber(readHeader(headers, 'retry-after'));

  const rateLimitRemaining = remReq !== null ? Math.max(0, remReq) : remTok !== null ? Math.max(0, remTok) : prev.rateLimitRemaining;
  const rateLimitLimit = limReq !== null ? Math.max(1, limReq) : limTok !== null ? Math.max(1, limTok) : prev.rateLimitLimit;
  const rateLimitResetAt = parseResetIso(resetRaw, nowMs) || prev.rateLimitResetAt;

  const ok = statusCode >= 200 && statusCode < 400 && !error;
  if (ok) {
    const next = {
      ...prev,
      dispatchCount: prev.dispatchCount + 1,
      requestsUsed: prev.requestsUsed + Math.max(0, Number(requestsConsumed) || 0),
      tokensUsed: prev.tokensUsed + Math.max(0, Number(tokensConsumed) || 0),
      consecutiveErrors: 0,
      healthState: 'healthy',
      rateLimitRemaining,
      rateLimitLimit,
      rateLimitResetAt,
      quotaRemainingOverride: rateLimitRemaining !== null ? rateLimitRemaining : prev.quotaRemainingOverride,
      quotaTotalOverride: rateLimitLimit !== null ? rateLimitLimit : prev.quotaTotalOverride,
      cooldownUntil: null,
      rateLimitedUntil: null,
      authFailedUntil: null,
      lastStatusCode: statusCode,
      lastError: null,
      lastUsedAt: new Date(nowMs).toISOString(),
    };
    state.accounts.set(k, next);
    return { ...next };
  }

  const consecutiveErrors = prev.consecutiveErrors + 1;
  let healthState = 'degraded';
  let cooldownUntil = prev.cooldownUntil;
  let rateLimitedUntil = prev.rateLimitedUntil;
  let authFailedUntil = prev.authFailedUntil;
  let nextRem = rateLimitRemaining;

  if (statusCode === 429) {
    const waitMs = retryAfterSec && retryAfterSec > 0 ? retryAfterSec * 1000 : DEFAULT_RATE_LIMIT_COOLDOWN_MS;
    healthState = 'rate_limited';
    rateLimitedUntil = nowMs + waitMs;
    cooldownUntil = rateLimitedUntil;
    nextRem = 0;
  } else if (statusCode === 401 || statusCode === 403) {
    healthState = 'auth_failed';
    authFailedUntil = nowMs + DEFAULT_AUTH_BREAKER_MS;
    cooldownUntil = authFailedUntil;
  } else {
    const backoff = Math.min(
      MAX_OUTAGE_BACKOFF_MS,
      DEFAULT_OUTAGE_BASE_MS * Math.pow(2, Math.min(4, consecutiveErrors - 1)),
    );
    cooldownUntil = nowMs + backoff;
    healthState = consecutiveErrors >= 3 ? 'unhealthy' : 'degraded';
  }

  const next = {
    ...prev,
    consecutiveErrors,
    healthState,
    rateLimitRemaining: nextRem,
    rateLimitLimit,
    rateLimitResetAt: rateLimitResetAt || (rateLimitedUntil ? new Date(rateLimitedUntil).toISOString() : null),
    cooldownUntil,
    rateLimitedUntil,
    authFailedUntil,
    lastStatusCode: statusCode,
    lastError: error ? String(error).slice(0, 240) : `HTTP ${statusCode}`,
    lastUsedAt: new Date(nowMs).toISOString(),
  };
  state.accounts.set(k, next);
  return { ...next };
}

export function applyRotatorStateToAccounts(
  accounts = [],
  state = defaultAccountRotatorState,
  capability = null,
  nowMs = Date.now(),
) {
  if (!Array.isArray(accounts)) return [];
  return accounts.map((acc) => {
    if (!acc || !acc.provider || !acc.alias) return acc;
    const rec = getAccountRotationRecord(state, acc.provider, acc.alias);
    const rateLimitedActive = typeof rec.rateLimitedUntil === 'number' && rec.rateLimitedUntil > nowMs;
    const authFailedActive = typeof rec.authFailedUntil === 'number' && rec.authFailedUntil > nowMs;
    const cooldownActive = typeof rec.cooldownUntil === 'number' && rec.cooldownUntil > nowMs;

    const existingHealth = acc.health || {};
    const mergedHealth = {
      ...existingHealth,
      consecutiveErrors: Math.max(existingHealth.consecutiveErrors || 0, rec.consecutiveErrors),
      cooldownUntil: cooldownActive ? rec.cooldownUntil : existingHealth.cooldownUntil ?? null,
      rateLimitedUntil: rateLimitedActive ? rec.rateLimitedUntil : existingHealth.rateLimitedUntil ?? null,
      ...(authFailedActive ? { authVerified: false, state: 'auth_failed', ok: false } : {}),
      ...(!authFailedActive && rateLimitedActive ? { state: 'rate_limited' } : {}),
      ...(!authFailedActive && !rateLimitedActive && rec.healthState === 'unhealthy' ? { state: 'unhealthy', ok: false } : {}),
    };

    const nextSnapshots = { ...(acc.usageSnapshots || {}) };
    if (capability && (rec.rateLimitRemaining !== null || rec.quotaRemainingOverride !== null)) {
      const baseSnap = nextSnapshots[capability] || Object.values(nextSnapshots)[0] || { capability };
      nextSnapshots[capability] = {
        ...baseSnap,
        capability,
        ...(rec.quotaTotalOverride !== null ? { quota_total: rec.quotaTotalOverride } : {}),
        ...(rec.quotaRemainingOverride !== null ? { quota_remaining: rec.quotaRemainingOverride } : {}),
        ...(rec.rateLimitRemaining !== null ? { rate_limit_remaining: rec.rateLimitRemaining } : {}),
        ...(rec.rateLimitLimit !== null ? { rate_limit_limit: rec.rateLimitLimit } : {}),
        ...(rec.rateLimitResetAt ? { rate_limit_reset_at: rec.rateLimitResetAt } : {}),
        observed_at: rec.lastUsedAt || baseSnap.observed_at || new Date(nowMs).toISOString(),
        confidence: 'fresh',
      };
    } else if (capability && rec.estimatedUnitsUsed > 0) {
      const baseSnap = nextSnapshots[capability] || Object.values(nextSnapshots)[0] || { capability };
      const hasFreshLive = baseSnap.confidence === 'fresh' && typeof baseSnap.quota_remaining === 'number';
      if (!hasFreshLive) {
        const baselineTotal =
          typeof baseSnap.quota_total === 'number' && baseSnap.quota_total > 0
            ? baseSnap.quota_total
            : typeof acc.capabilities?.[capability]?.default_monthly_quota === 'number'
              ? acc.capabilities[capability].default_monthly_quota
              : typeof acc.capabilities?.[capability]?.default_weekly_quota === 'number'
                ? acc.capabilities[capability].default_weekly_quota
                : null;
        if (baselineTotal !== null && baselineTotal > 0) {
          const priorUsed = typeof baseSnap.quota_used === 'number' && Number.isFinite(baseSnap.quota_used) ? baseSnap.quota_used : 0;
          const totalUsed = Number((priorUsed + rec.estimatedUnitsUsed).toFixed(4));
          nextSnapshots[capability] = {
            ...baseSnap,
            capability,
            quota_total: baselineTotal,
            quota_used: totalUsed,
            quota_remaining: Math.max(0, Number((baselineTotal - totalUsed).toFixed(4))),
            observed_at: rec.lastUsedAt || new Date(nowMs).toISOString(),
            source: baseSnap.source && baseSnap.source !== 'unavailable' ? `${baseSnap.source}+burn_ledger` : 'rotator_burn_ledger',
            confidence: 'estimated_from_observed',
          };
        }
      }
    }

    return {
      ...acc,
      allocationStats: {
        dispatchCount: (acc.allocationStats?.dispatchCount || 0) + rec.dispatchCount,
        activeCount: (acc.allocationStats?.activeCount || 0) + rec.activeCount,
        consecutiveErrors: Math.max(acc.allocationStats?.consecutiveErrors || 0, rec.consecutiveErrors),
        lastDispatchedAt: rec.lastUsedAt ? Date.parse(rec.lastUsedAt) : acc.allocationStats?.lastDispatchedAt ?? null,
      },
      health: mergedHealth,
      usageSnapshots: nextSnapshots,
    };
  });
}

/**
 * Selects the optimal account for a capability using quota-remaining headroom,
 * operation-class eligibility (operate vs provision), circuit breakers, and resource affinity.
 */
export function selectRotatedAccount(
  accounts = [],
  capability,
  request = {},
  { state = defaultAccountRotatorState, gravityFailoverState = null, nowMs = Date.now() } = {},
) {
  const resolvedGravityState = resolveRotatorGravityState(state, gravityFailoverState);
  let effectiveRequest = { ...request, gravityFailoverState: resolvedGravityState };
  let affinityHit = null;

  if (!effectiveRequest.explicitAccount && effectiveRequest.resourceKey && effectiveRequest.provider) {
    const pinned = getResourceAccountAffinity(state, effectiveRequest.provider, effectiveRequest.resourceKey);
    if (pinned) {
      affinityHit = pinned;
      effectiveRequest.explicitAccount = { provider: pinned.provider, alias: pinned.alias };
    }
  }

  let filteredAccounts = applyRotatorStateToAccounts(accounts, state, capability, nowMs);
  if (effectiveRequest.provider) {
    const targetProv = String(effectiveRequest.provider).trim().toLowerCase();
    filteredAccounts = filteredAccounts.filter((a) => a.provider === targetProv);
  }
  if (Array.isArray(effectiveRequest.allowedProviders) && effectiveRequest.allowedProviders.length > 0) {
    const allowed = new Set(effectiveRequest.allowedProviders.map((p) => String(p).trim().toLowerCase()));
    filteredAccounts = filteredAccounts.filter((a) => allowed.has(a.provider));
  }

  const evalRes = selectBestAccountForCapability(filteredAccounts, capability, effectiveRequest, nowMs);
  const failoverChain = evalRes.candidates.filter((c) => c.eligible && c.weight > 0);

  return {
    capability,
    operationClass: effectiveRequest.operationClass || 'operate',
    affinityHit,
    selected: evalRes.selected,
    service_tier: evalRes.service_tier ?? null,
    gross_provider_pool: evalRes.gross_provider_pool ?? null,
    gross_provider_pools: evalRes.gross_provider_pools ?? {},
    cloud_first_applied: evalRes.cloud_first_applied ?? true,
    local_compute_minimized: evalRes.local_compute_minimized ?? true,
    failoverChain,
    ineligibleAccounts: evalRes.candidates
      .filter((c) => !c.eligible || c.weight <= 0)
      .map((c) => ({
        provider: c.provider,
        alias: c.alias,
        reasons: c.reasons,
        remaining_native_quota: c.remaining_native_quota,
        unit: c.unit,
      })),
    evaluatedAt: evalRes.evaluatedAt,
  };
}

/**
 * Executes an operation across a rotated account pool with automatic mid-call failover on 429/503/auth errors.
 */
export async function executeWithAccountRotation({
  accounts = [],
  capability,
  request = {},
  resolveCredential,
  invokeFn,
  state = defaultAccountRotatorState,
  gravityFailoverState = null,
  nowMs = Date.now(),
  maxAttempts = 4,
} = {}) {
  const resolvedGravityState = resolveRotatorGravityState(state, gravityFailoverState);
  const plan = selectRotatedAccount(accounts, capability, request, { state, gravityFailoverState: resolvedGravityState, nowMs });
  if (!plan.selected || plan.failoverChain.length === 0) {
    return {
      ok: false,
      error: 'NO_ELIGIBLE_ACCOUNT_IN_POOL',
      capability,
      routedAccount: null,
      failoverUsed: false,
      attempts: [],
      ineligibleAccounts: plan.ineligibleAccounts,
    };
  }

  const queue = request.explicitAccount
    ? plan.failoverChain.slice(0, 1)
    : plan.failoverChain.slice(0, Math.max(1, maxAttempts));

  const attempts = [];
  let lastError = null;

  for (const candidate of queue) {
    let cred;
    try {
      cred = resolveCredential(candidate.provider, candidate.alias);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Credential unavailable';
      harvestProviderResponseHeaders(state, candidate.provider, candidate.alias, {
        statusCode: 401,
        error: msg,
        nowMs,
      });
      const credClassified = classifyGravityFailure({ status: 401, message: msg }, { nowMs });
      recordGravityAccountOutcome(resolvedGravityState, candidate.provider, candidate.alias, credClassified, nowMs);
      attempts.push({ provider: candidate.provider, alias: candidate.alias, ok: false, statusCode: 401, error: msg, failureKind: credClassified.kind });
      lastError = msg;
      continue;
    }

    acquireAccountLease(state, candidate.provider, candidate.alias, nowMs);
    try {
      const response = await invokeFn(candidate, cred);
      const statusCode = typeof response?.statusCode === 'number' ? response.statusCode : 200;
      harvestProviderResponseHeaders(state, candidate.provider, candidate.alias, {
        headers: response?.headers || null,
        statusCode,
        tokensConsumed: response?.tokensConsumed || 0,
        requestsConsumed: response?.requestsConsumed || 1,
        nowMs,
      });
      recordGravityAccountOutcome(resolvedGravityState, candidate.provider, candidate.alias, {
        ok: true,
        statusCode,
      }, nowMs);
      const unitsConsumed =
        typeof response?.unitsConsumed === 'number' && response.unitsConsumed > 0
          ? response.unitsConsumed
          : typeof response?.requestsConsumed === 'number' && response.requestsConsumed > 0
            ? response.requestsConsumed
            : 1;
      recordEstimatedBurn(state, candidate.provider, candidate.alias, {
        units: unitsConsumed,
        scope: candidate.provider === 'cloudflare' ? 'daily' : candidate.provider === 'google_cloud' ? 'weekly' : 'monthly',
        nowMs,
      });
      if (request.resourceKey) {
        pinResourceAccountAffinity(state, candidate.provider, request.resourceKey, candidate.alias, nowMs);
      }
      attempts.push({
        provider: candidate.provider,
        alias: candidate.alias,
        ok: true,
        statusCode,
      });
      return {
        ok: true,
        capability,
        routedAccount: {
          provider: candidate.provider,
          alias: candidate.alias,
          weight: candidate.weight,
          remaining_native_quota: candidate.remaining_native_quota,
          unit: candidate.unit,
        },
        failoverUsed: attempts.length > 1,
        attempts,
        result: response?.data !== undefined ? response.data : response,
      };
    } catch (err) {
      const statusCode = typeof err?.status === 'number' ? err.status : typeof err?.statusCode === 'number' ? err.statusCode : 503;
      const msg = err instanceof Error ? err.message : String(err || 'Provider execution failed');
      const classification = classifyGravityFailure(
        { status: statusCode, message: msg, headers: err?.headers || null },
        { nowMs },
      );
      harvestProviderResponseHeaders(state, candidate.provider, candidate.alias, {
        headers: err?.headers || null,
        statusCode,
        error: msg,
        nowMs,
      });
      recordGravityAccountOutcome(resolvedGravityState, candidate.provider, candidate.alias, classification, nowMs);
      attempts.push({
        provider: candidate.provider,
        alias: candidate.alias,
        ok: false,
        statusCode,
        error: msg,
        failureKind: classification.kind,
      });
      lastError = msg;
      if (!classification.failoverEligible) break;
    } finally {
      releaseAccountLease(state, candidate.provider, candidate.alias);
    }
  }

  return {
    ok: false,
    error: lastError || 'ALL_ROTATED_ACCOUNTS_FAILED',
    capability,
    routedAccount: null,
    failoverUsed: attempts.length > 1,
    attempts,
  };
}
