/**
 * Multi-Provider CI Allocator and Account-Aware Router (Agent 4).
 *
 * - Builds a canonical inventory of eligible CI execution accounts across all supported providers.
 * - Resolves configured account identities via Agent 2's identity resolver (probeProviderAccount).
 * - Spreads workloads deterministically across eligible accounts instead of exhausting one account.
 * - Tracks rate limits, quota exhaustion, health, and cooldowns, and supports retry/failover.
 * - Strictly enforces the FMRL security boundary and distinguishes the CI execution provider
 *   from the GitHub account used to provision a disposable FMRL workspace.
 */
import { getProviderManifest, resolveAccountCapabilities, resolveServiceTier } from './provider-manifests.mjs';
import {
  evaluateCapabilityEligibility,
  computeCapabilityWeight,
  routeCicdExecution,
  classifyGravityFailure,
  recordGravityAccountOutcome,
  createGravityFailoverState,
  defaultGravityFailoverState,
  resetGravityFailoverState,
  applyGravityFailoverState,
} from './gravity-router.mjs';
import { probeProviderAccount, dispatchRemoteCi } from './provider-adapters.mjs';
import {
  applyRotatorStateToAccounts,
  defaultAccountRotatorState,
  recordEstimatedBurn,
} from './account-rotator.mjs';
import { FMRL_STATUS } from './fmrl-authorization.mjs';

const DEFAULT_CI_DISPATCH_BURN_UNITS = Object.freeze({
  circleci: 100,
  buildkite: 1,
  semaphore: 5,
  appveyor: 5,
  gitlab: 5,
  github: 5,
  gitea: 5,
  azure_devops: 5,
  bitbucket: 5,
  google_cloud: 5,
});

export const SUPPORTED_CI_PROVIDERS = Object.freeze([
  'circleci',
  'buildkite',
  'semaphore',
  'appveyor',
  'azure_devops',
  'gitlab',
  'bitbucket',
  'gitea',
  'github',
  'google_cloud',
]);

const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
const DEFAULT_AUTH_UNHEALTHY_MS = 300_000;
const BASE_OUTAGE_COOLDOWN_MS = 15_000;
const MAX_OUTAGE_COOLDOWN_MS = 300_000;

function randomUuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function keyFor(provider, alias) {
  return `${String(provider || '').trim().toLowerCase()}:${String(alias || '').trim().toUpperCase()}`;
}

export function createCiAllocationState() {
  return {
    accounts: new Map(),
    gravityFailoverState: createGravityFailoverState(),
  };
}

export const defaultCiAllocationState = createCiAllocationState();

function resolveCiGravityState(allocationState, explicitGravityState = null) {
  if (explicitGravityState) return explicitGravityState;
  if (!allocationState || allocationState === defaultCiAllocationState) {
    return defaultGravityFailoverState;
  }
  if (!allocationState.gravityFailoverState) {
    allocationState.gravityFailoverState = createGravityFailoverState();
  }
  return allocationState.gravityFailoverState;
}

export function resetCiAllocationState(state = defaultCiAllocationState) {
  state?.accounts?.clear?.();
  if (state?.gravityFailoverState) {
    resetGravityFailoverState(state.gravityFailoverState);
  }
  if (state === defaultCiAllocationState) {
    resetGravityFailoverState(defaultGravityFailoverState);
  }
}

export function getCiAccountRuntimeState(state = defaultCiAllocationState, provider, alias) {
  const k = keyFor(provider, alias);
  const existing = state?.accounts?.get?.(k);
  if (existing) return { ...existing };
  return {
    dispatchCount: 0,
    activeCount: 0,
    consecutiveErrors: 0,
    lastDispatchedAt: null,
    cooldownUntil: null,
    rateLimitedUntil: null,
    unhealthyUntil: null,
    healthState: 'healthy',
    lastError: null,
    lastStatusCode: null,
    rateLimitRemaining: null,
    rateLimitLimit: null,
    rateLimitResetAt: null,
  };
}

export function acquireCiAccountLease(state = defaultCiAllocationState, provider, alias, nowMs = Date.now()) {
  if (!state?.accounts || !provider || !alias) return null;
  const k = keyFor(provider, alias);
  const prev = getCiAccountRuntimeState(state, provider, alias);
  const next = {
    ...prev,
    activeCount: Math.max(0, Number(prev.activeCount || 0)) + 1,
    lastDispatchedAt: nowMs,
  };
  state.accounts.set(k, next);
  return { ...next };
}

export function releaseCiAccountLease(state = defaultCiAllocationState, provider, alias) {
  if (!state?.accounts || !provider || !alias) return null;
  const k = keyFor(provider, alias);
  const prev = getCiAccountRuntimeState(state, provider, alias);
  const next = {
    ...prev,
    activeCount: Math.max(0, Number(prev.activeCount || 0) - 1),
  };
  state.accounts.set(k, next);
  return { ...next };
}

/**
 * Detects configured GitLab/Bitbucket accounts that can run CI for an external GitHub repo
 * via push-mirror sync (unlocking free GitLab 400 min/mo and Bitbucket 50 min/mo without paid pull-mirroring).
 */
export function detectPushMirrorCiBridge(accounts = [], { sourceProvider = 'github', repository = null } = {}) {
  const src = String(sourceProvider || 'github').trim().toLowerCase();
  const candidates = (Array.isArray(accounts) ? accounts : [])
    .filter((acc) => {
      if (!acc || acc.enabled === false) return false;
      if (acc.provider !== 'gitlab' && acc.provider !== 'bitbucket' && acc.provider !== 'gitea') return false;
      return acc.provider !== src;
    })
    .map((acc) => ({
      provider: acc.provider,
      alias: acc.alias,
      accountId: acc.accountId ?? null,
      quotaUnit: acc.provider === 'gitlab' ? 'compute_minutes' : acc.provider === 'gitea' ? 'minutes' : 'build_minutes',
      freeMonthlyBaseline: acc.provider === 'gitlab' ? 400 : acc.provider === 'gitea' ? 2000 : 50,
      mirrorWorkflow: [
        {
          step: '1_push_mirror_sync',
          operation: 'atax_backup_sync',
          note: `Push-mirror target commit from ${src}${repository ? ` (${repository})` : ''} to private ${acc.provider} mirror under ${acc.alias}.`,
        },
        {
          step: '2_dispatch_native_ci',
          operation: 'atax_ci_run',
          input: {
            source_provider: acc.provider,
            explicit_account: { provider: acc.provider, alias: acc.alias },
          },
        },
      ],
    }));

  return {
    available: candidates.length > 0,
    sourceProvider: src,
    repository,
    bridgeTargets: candidates,
  };
}

export function recordCiAllocationOutcome(
  state = defaultCiAllocationState,
  provider,
  alias,
  outcome = {},
  nowMs = Date.now()
) {
  if (!state?.accounts) return null;
  const k = keyFor(provider, alias);
  const prev = getCiAccountRuntimeState(state, provider, alias);

  if (outcome.ok) {
    const next = {
      ...prev,
      dispatchCount: prev.dispatchCount + 1,
      activeCount: outcome.active === true ? prev.activeCount + 1 : Math.max(0, prev.activeCount),
      consecutiveErrors: 0,
      lastDispatchedAt: nowMs,
      cooldownUntil: null,
      rateLimitedUntil: null,
      unhealthyUntil: null,
      healthState: 'healthy',
      lastError: null,
      lastStatusCode: outcome.statusCode ?? 200,
      rateLimitRemaining:
        typeof outcome.rateLimitRemaining === 'number' && Number.isFinite(outcome.rateLimitRemaining)
          ? Math.max(0, outcome.rateLimitRemaining)
          : prev.rateLimitRemaining,
      rateLimitLimit:
        typeof outcome.rateLimitLimit === 'number' && Number.isFinite(outcome.rateLimitLimit)
          ? Math.max(0, outcome.rateLimitLimit)
          : prev.rateLimitLimit,
      rateLimitResetAt: outcome.rateLimitResetAt ? String(outcome.rateLimitResetAt) : prev.rateLimitResetAt,
    };
    state.accounts.set(k, next);
    return { ...next };
  }

  const consecutiveErrors = prev.consecutiveErrors + 1;
  const statusCode = typeof outcome.statusCode === 'number' ? outcome.statusCode : null;
  const retryAfterMs =
    typeof outcome.retryAfterSeconds === 'number' && Number.isFinite(outcome.retryAfterSeconds) && outcome.retryAfterSeconds > 0
      ? outcome.retryAfterSeconds * 1000
      : DEFAULT_RATE_LIMIT_COOLDOWN_MS;

  let cooldownUntil = prev.cooldownUntil;
  let rateLimitedUntil = prev.rateLimitedUntil;
  let unhealthyUntil = prev.unhealthyUntil;
  let healthState = 'degraded';
  let rateLimitRemaining = prev.rateLimitRemaining;

  if (outcome.rateLimited || statusCode === 429) {
    healthState = 'rate_limited';
    rateLimitedUntil = nowMs + retryAfterMs;
    cooldownUntil = rateLimitedUntil;
    rateLimitRemaining = 0;
  } else if (outcome.authFailed || statusCode === 401 || statusCode === 403) {
    healthState = 'unhealthy';
    unhealthyUntil = nowMs + DEFAULT_AUTH_UNHEALTHY_MS;
    cooldownUntil = unhealthyUntil;
  } else {
    const backoffMs = Math.min(
      MAX_OUTAGE_COOLDOWN_MS,
      BASE_OUTAGE_COOLDOWN_MS * Math.pow(2, Math.min(4, consecutiveErrors - 1))
    );
    cooldownUntil = nowMs + backoffMs;
    if (consecutiveErrors >= 3) {
      healthState = 'unhealthy';
      unhealthyUntil = nowMs + DEFAULT_AUTH_UNHEALTHY_MS;
    } else {
      healthState = 'degraded';
    }
  }

  const next = {
    ...prev,
    consecutiveErrors,
    cooldownUntil,
    rateLimitedUntil,
    unhealthyUntil,
    healthState,
    lastError: outcome.error ? String(outcome.error).slice(0, 240) : 'dispatch_failed',
    lastStatusCode: statusCode,
    rateLimitRemaining,
    rateLimitResetAt:
      rateLimitedUntil && !prev.rateLimitResetAt
        ? new Date(rateLimitedUntil).toISOString()
        : prev.rateLimitResetAt,
  };
  state.accounts.set(k, next);
  return { ...next };
}

export function applyAllocationStateToAccounts(accounts = [], state = defaultCiAllocationState, nowMs = Date.now()) {
  if (!Array.isArray(accounts)) return [];
  return accounts.map((account) => {
    if (!account || !account.provider || !account.alias) return account;
    const runtime = getCiAccountRuntimeState(state, account.provider, account.alias);
    const existingHealth = account.health || {};
    const rateLimitedActive = typeof runtime.rateLimitedUntil === 'number' && runtime.rateLimitedUntil > nowMs;
    const unhealthyActive = typeof runtime.unhealthyUntil === 'number' && runtime.unhealthyUntil > nowMs;
    const cooldownActive = typeof runtime.cooldownUntil === 'number' && runtime.cooldownUntil > nowMs;

    const mergedHealthState =
      existingHealth.authVerified === false || existingHealth.state === 'auth_failed'
        ? 'auth_failed'
        : existingHealth.ok === false || existingHealth.state === 'unhealthy' || unhealthyActive
          ? 'unhealthy'
          : rateLimitedActive
            ? 'rate_limited'
            : cooldownActive
              ? 'degraded'
              : runtime.healthState !== 'healthy'
                ? runtime.healthState
                : existingHealth.state || 'healthy';

    const existingCiSnap = account.usageSnapshots?.ci_cd;
    const mergedCiSnap =
      runtime.rateLimitRemaining !== null || runtime.rateLimitLimit !== null
        ? {
            ...(existingCiSnap || { capability: 'ci_cd' }),
            ...(runtime.rateLimitRemaining !== null ? { rate_limit_remaining: runtime.rateLimitRemaining } : {}),
            ...(runtime.rateLimitLimit !== null ? { rate_limit_limit: runtime.rateLimitLimit } : {}),
            ...(runtime.rateLimitResetAt ? { rate_limit_reset_at: runtime.rateLimitResetAt } : {}),
          }
        : existingCiSnap;

    return {
      ...account,
      allocationStats: {
        dispatchCount: runtime.dispatchCount,
        activeCount: runtime.activeCount,
        consecutiveErrors: runtime.consecutiveErrors,
        lastDispatchedAt: runtime.lastDispatchedAt,
      },
      health: {
        ...existingHealth,
        state: mergedHealthState,
        ok: existingHealth.ok === false || unhealthyActive ? false : existingHealth.ok ?? true,
        consecutiveErrors: Math.max(existingHealth.consecutiveErrors || 0, runtime.consecutiveErrors),
        cooldownUntil: runtime.cooldownUntil,
        rateLimitedUntil: runtime.rateLimitedUntil,
        unhealthyUntil: runtime.unhealthyUntil,
      },
      ...(mergedCiSnap
        ? {
            usageSnapshots: {
              ...(account.usageSnapshots || {}),
              ci_cd: mergedCiSnap,
            },
          }
        : {}),
    };
  });
}

/**
 * Resolve configured CI accounts through Agent 2's identity resolver (probeProviderAccount).
 * Never exposes raw credentials in the returned account records.
 */
export async function resolveCiAccountIdentities(
  accounts = [],
  {
    fetcher = fetch,
    probeFn = probeProviderAccount,
    resolveCredentialFn = null,
    resolveMissing = true,
    timeoutMs = 6000,
  } = {}
) {
  if (!Array.isArray(accounts)) return [];
  const boundedFetcher = (url, init = {}) => {
    if (init?.signal || typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') {
      return fetcher(url, init);
    }
    return fetcher(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  };
  const settled = await Promise.allSettled(
    accounts.map(async (account) => {
      if (!account || !account.provider || !account.alias) return account;
      const manifest = getProviderManifest(account.provider);
      const isCiProvider =
        SUPPORTED_CI_PROVIDERS.includes(account.provider) ||
        Boolean(manifest?.capabilities?.includes('ci_cd'));

      if (!isCiProvider || account.enabled === false) {
        return account;
      }

      const alreadyResolved =
        Boolean(account.verifiedIdentity) &&
        account.lastProbeOk !== null &&
        account.lastProbeOk !== undefined;

      const { token: _dropToken, credential: _dropCred, secret: _dropSecret, ...safeBase } = account;
      if (alreadyResolved || !resolveMissing) {
        const health = account.health || {
          ok: account.lastProbeOk !== false,
          authVerified: account.lastProbeOk !== false,
          state: account.lastProbeOk === false ? 'auth_failed' : 'healthy',
        };
        return { ...safeBase, health };
      }

      let credToken = typeof account.token === 'string' && account.token.trim() ? account.token : null;
      let credAccountId = account.accountId ?? null;
      let credMeta = account.metadata ?? {};
      if (!credToken && typeof resolveCredentialFn === 'function') {
        try {
          const entry = resolveCredentialFn(account.provider, account.alias);
          if (entry?.token) {
            credToken = entry.token;
            credAccountId = entry.accountId ?? credAccountId;
            credMeta = entry.metadata ?? credMeta;
          }
        } catch {
          // Leave unresolved if credential lookup fails
        }
      }

      if (!credToken) {
        return safeBase;
      }

      try {
        const probe = await probeFn(
          {
            provider: account.provider,
            alias: account.alias,
            token: credToken,
            accountId: credAccountId,
            metadata: credMeta,
          },
          boundedFetcher
        );
        return {
          ...safeBase,
          verifiedIdentity: probe.verifiedIdentity ?? account.verifiedIdentity ?? null,
          lastProbeOk: Boolean(probe.ok),
          lastProbeAt: probe.checkedAt || new Date().toISOString(),
          health: {
            ...(account.health || {}),
            ok: Boolean(probe.ok),
            authVerified: Boolean(probe.authVerified),
            state: probe.authVerified === false ? 'auth_failed' : probe.ok ? 'healthy' : 'unhealthy',
            lastSummary: probe.summary || null,
          },
        };
      } catch {
        return {
          ...safeBase,
          lastProbeOk: false,
          lastProbeAt: new Date().toISOString(),
          health: {
            ...(account.health || {}),
            ok: false,
            authVerified: false,
            state: 'unhealthy',
          },
        };
      }
    })
  );
  return settled.map((entry, idx) =>
    entry.status === 'fulfilled'
      ? entry.value
      : {
          ...(accounts[idx] || {}),
          lastProbeOk: false,
          lastProbeAt: new Date().toISOString(),
          health: {
            ...((accounts[idx] && accounts[idx].health) || {}),
            ok: false,
            authVerified: false,
            state: 'unhealthy',
          },
        }
  );
}

function supportedOperationsForProvider(provider, contract = {}, manifest = null) {
  const ops = [];
  if (contract?.supported !== false) {
    ops.push('ci_cd_execute');
    if (provider === 'github') {
      ops.push('workflow_dispatch', 'workflow_runs_list');
      if (contract?.supports_fmrl_controller !== false) {
        ops.push('fmrl_create_run_dispose', 'fmrl_get_status');
      }
    } else if (provider === 'circleci') {
      ops.push('pipeline_dispatch', 'pipeline_workflow_inspect');
    } else if (provider === 'azure_devops') {
      ops.push('pipeline_run_dispatch', 'pipeline_run_inspect');
    } else if (provider === 'gitlab') {
      ops.push('pipeline_dispatch', 'pipeline_inspect');
      if (contract?.external_repo_supported) ops.push('pull_mirror_sync');
    } else if (provider === 'bitbucket') {
      ops.push('pipeline_dispatch', 'pipeline_inspect');
    } else if (provider === 'buildkite') {
      ops.push('build_dispatch', 'build_inspect', 'remote_agent_queue');
    } else if (provider === 'semaphore') {
      ops.push('workflow_dispatch', 'pipeline_inspect');
    } else if (provider === 'appveyor') {
      ops.push('build_dispatch', 'build_inspect');
    } else if (provider === 'gitea') {
      ops.push('workflow_dispatch', 'workflow_runs_list');
    } else if (provider === 'google_cloud') {
      ops.push('cloud_build_inspect');
    }
  }
  if (manifest?.capabilities?.includes('artifacts_packages')) {
    ops.push('artifacts_packages');
  }
  return ops;
}

/**
 * Build a canonical inventory of all CI execution accounts and provider readiness.
 * Providers with 0 configured accounts are marked unavailable while keeping their integration ready.
 */
export function buildCiAccountInventory(
  accounts = [],
  request = {},
  {
    allocationState = defaultCiAllocationState,
    nowMs = Date.now(),
  } = {}
) {
  const enrichedAccounts = applyAllocationStateToAccounts(accounts, allocationState, nowMs);
  const ciAccounts = [];

  for (const account of enrichedAccounts) {
    if (!account || !account.provider || !account.alias) continue;
    const manifest = getProviderManifest(account.provider);
    if (!manifest) continue;
    const caps = resolveAccountCapabilities(account.provider, account);
    if (!caps.ci_cd && !SUPPORTED_CI_PROVIDERS.includes(account.provider)) continue;

    const eligibility = evaluateCapabilityEligibility(account, 'ci_cd', request, nowMs);
    const weight = computeCapabilityWeight(account, 'ci_cd', eligibility, request);
    const runtime = getCiAccountRuntimeState(allocationState, account.provider, account.alias);
    const health = account.health || {};
    const available =
      account.enabled !== false &&
      health.authVerified !== false &&
      health.state !== 'auth_failed' &&
      health.state !== 'unhealthy' &&
      health.ok !== false;

    ciAccounts.push({
      provider: account.provider,
      provider_label: manifest.label || account.provider,
      canonical_identity: account.verifiedIdentity ?? account.identity ?? account.accountId ?? null,
      credential_alias: account.alias,
      account_id: account.accountId ?? null,
      enabled: account.enabled !== false,
      available,
      eligible: eligibility.eligible,
      weight,
      fit_score: eligibility.fitScore,
      reasons: eligibility.reasons,
      health: {
        state: health.state || (available ? 'healthy' : 'unhealthy'),
        ok: health.ok ?? available,
        auth_verified: health.authVerified ?? (account.lastProbeOk !== false),
        consecutive_errors: Math.max(health.consecutiveErrors || 0, runtime.consecutiveErrors),
        cooldown_until: runtime.cooldownUntil ? new Date(runtime.cooldownUntil).toISOString() : null,
        rate_limited_until: runtime.rateLimitedUntil ? new Date(runtime.rateLimitedUntil).toISOString() : null,
        last_probe_at: account.lastProbeAt ?? null,
      },
      supported_operations: supportedOperationsForProvider(account.provider, eligibility.contract, manifest),
      quotas: {
        unit: eligibility.usage?.unit ?? manifest.quota_unit ?? 'units',
        quota_total: eligibility.usage?.quota_total ?? null,
        quota_used: eligibility.usage?.quota_used ?? null,
        quota_remaining: eligibility.usage?.quota_remaining ?? null,
        reset_at: eligibility.usage?.reset_at ?? null,
        confidence: eligibility.usage?.confidence ?? 'unavailable',
        fresh: Boolean(eligibility.usage?.fresh),
        stale: Boolean(eligibility.usage?.stale),
      },
      execution_limits: {
        concurrency: manifest.concurrency || {},
        timeout_job_limits: manifest.timeout_job_limits || {},
        network_storage_limits: manifest.network_storage_limits || {},
        rate_limit_remaining: eligibility.usage?.rate_limit_remaining ?? runtime.rateLimitRemaining ?? null,
        rate_limit_limit: eligibility.usage?.rate_limit_limit ?? runtime.rateLimitLimit ?? null,
        rate_limit_reset_at: eligibility.usage?.rate_limit_reset_at ?? runtime.rateLimitResetAt ?? null,
      },
      allocation_stats: {
        dispatch_count: runtime.dispatchCount,
        active_count: runtime.activeCount,
        last_dispatched_at: runtime.lastDispatchedAt ? new Date(runtime.lastDispatchedAt).toISOString() : null,
      },
    });
  }

  const providersStatus = SUPPORTED_CI_PROVIDERS.map((providerId) => {
    const manifest = getProviderManifest(providerId);
    const matching = ciAccounts.filter((a) => a.provider === providerId);
    const eligibleCount = matching.filter((a) => a.eligible && a.weight > 0).length;
    const availableCount = matching.filter((a) => a.available).length;
    return {
      provider: providerId,
      label: manifest?.label || providerId,
      configured_accounts: matching.length,
      available_accounts: availableCount,
      eligible_accounts: eligibleCount,
      available: availableCount > 0,
      status:
        matching.length === 0
          ? 'unavailable_no_credentials'
          : eligibleCount > 0
            ? 'available'
            : 'configured_but_ineligible',
      integration_ready: true,
      supported_operations: supportedOperationsForProvider(
        providerId,
        manifest?.capability_contracts?.ci_cd || {},
        manifest
      ),
      capability_gaps:
        providerId === 'google_cloud'
          ? ['cloud_build_remote_dispatch_not_implemented_inspect_only']
          : manifest?.unsupported_operations || [],
    };
  });

  return {
    evaluated_at: new Date(nowMs).toISOString(),
    accounts: ciAccounts,
    providers_status: providersStatus,
    summary: {
      total_configured_accounts: ciAccounts.length,
      available_accounts: ciAccounts.filter((a) => a.available).length,
      eligible_accounts: ciAccounts.filter((a) => a.eligible && a.weight > 0).length,
      available_providers: providersStatus.filter((p) => p.available).map((p) => p.provider),
      unavailable_providers: providersStatus.filter((p) => !p.available).map((p) => p.provider),
    },
  };
}

/**
 * Build a unified native-unit quota and load-balancing map across all configured CI accounts
 * (GitHub, GitLab, CircleCI, Azure DevOps, Bitbucket, Google Cloud) without fabricating
 * unknown totals or artificially converting between native units (credits vs. minutes).
 */
export function buildCiQuotaMap(
  accounts = [],
  request = {},
  {
    allocationState = defaultCiAllocationState,
    rotatorState = defaultAccountRotatorState,
    nowMs = Date.now(),
  } = {}
) {
  const withRotator = applyRotatorStateToAccounts(accounts, rotatorState, 'ci_cd', nowMs);
  const inventory = buildCiAccountInventory(withRotator, request, { allocationState, nowMs });

  const totalEligibleWeight = inventory.accounts.reduce(
    (sum, acc) => sum + (acc.eligible && acc.weight > 0 ? acc.weight : 0),
    0
  );

  const entries = inventory.accounts.map((acc) => {
    const total = typeof acc.quotas?.quota_total === 'number' && acc.quotas.quota_total > 0 ? acc.quotas.quota_total : null;
    const remaining = typeof acc.quotas?.quota_remaining === 'number' ? acc.quotas.quota_remaining : null;
    const used = typeof acc.quotas?.quota_used === 'number' ? acc.quotas.quota_used : null;
    const headroomRatio =
      total !== null && remaining !== null ? Number(Math.max(0, Math.min(1, remaining / total)).toFixed(4)) : null;
    const effectiveSharePct =
      acc.eligible && acc.weight > 0 && totalEligibleWeight > 0
        ? Number(((acc.weight / totalEligibleWeight) * 100).toFixed(2))
        : 0;
    return {
      provider: acc.provider,
      provider_label: acc.provider_label,
      alias: acc.credential_alias,
      identity: acc.canonical_identity,
      eligible: acc.eligible,
      reasons: acc.reasons,
      unit: acc.quotas?.unit || 'units',
      quota_total: total,
      quota_used: used,
      quota_remaining: remaining,
      headroom_ratio: headroomRatio,
      confidence: acc.quotas?.confidence || 'unavailable',
      rate_limit_remaining: acc.execution_limits?.rate_limit_remaining ?? null,
      rate_limit_limit: acc.execution_limits?.rate_limit_limit ?? null,
      dispatch_count: acc.allocation_stats?.dispatch_count || 0,
      active_count: acc.allocation_stats?.active_count || 0,
      weight: acc.weight,
      effective_share_pct: effectiveSharePct,
    };
  });

  const byProviderMap = new Map();
  for (const entry of entries) {
    const cur = byProviderMap.get(entry.provider) || {
      provider: entry.provider,
      provider_label: entry.provider_label,
      service_tier: resolveServiceTier(entry.provider, 'ci_cd'),
      unit: entry.unit,
      configured_accounts: 0,
      eligible_accounts: 0,
      accounts_with_known_remaining: 0,
      total_baseline_quota: 0,
      known_used_quota: 0,
      known_remaining_quota: 0,
      gross_quota_total: 0,
      gross_quota_remaining: 0,
      gross_quota_used: 0,
      pool_abundance_factor: 1.0,
      total_dispatches: 0,
      total_active_jobs: 0,
      combined_share_pct: 0,
    };
    cur.configured_accounts += 1;
    if (entry.eligible && entry.weight > 0) cur.eligible_accounts += 1;
    if (typeof entry.quota_total === 'number') cur.total_baseline_quota += entry.quota_total;
    if (typeof entry.quota_remaining === 'number') {
      cur.accounts_with_known_remaining += 1;
      cur.known_remaining_quota = Number((cur.known_remaining_quota + entry.quota_remaining).toFixed(4));
    }
    if (typeof entry.quota_used === 'number') {
      cur.known_used_quota = Number((cur.known_used_quota + entry.quota_used).toFixed(4));
    }
    cur.total_dispatches += entry.dispatch_count;
    cur.total_active_jobs += entry.active_count;
    cur.combined_share_pct = Number((cur.combined_share_pct + entry.effective_share_pct).toFixed(2));
    byProviderMap.set(entry.provider, cur);
  }
  for (const cur of byProviderMap.values()) {
    cur.gross_quota_total = cur.total_baseline_quota;
    cur.gross_quota_remaining = cur.known_remaining_quota;
    cur.gross_quota_used = cur.known_used_quota;
    if (cur.eligible_accounts > 1) {
      const ratioBonus =
        cur.total_baseline_quota > 0 && cur.accounts_with_known_remaining > 0
          ? 0.05 * Math.max(0, Math.min(1, cur.known_remaining_quota / cur.total_baseline_quota))
          : 0;
      cur.pool_abundance_factor = Math.min(
        1.6,
        Number((1 + 0.18 * Math.log2(cur.eligible_accounts) + ratioBonus).toFixed(4))
      );
    }
  }

  const eligibleEntries = entries.filter((e) => e.eligible && e.weight > 0);
  const distinctWeights = new Set(eligibleEntries.map((e) => e.weight));
  const accountsWithKnownRemaining = entries.filter((e) => typeof e.quota_remaining === 'number').length;

  return {
    evaluated_at: new Date(nowMs).toISOString(),
    accounts: entries,
    by_provider: Array.from(byProviderMap.values()),
    balancing_summary: {
      total_accounts: entries.length,
      eligible_accounts: eligibleEntries.length,
      accounts_with_known_remaining: accountsWithKnownRemaining,
      accounts_with_unknown_remaining: entries.length - accountsWithKnownRemaining,
      weights_differentiated: distinctWeights.size > 1,
      flat_tie_detected: eligibleEntries.length > 1 && distinctWeights.size <= 1,
    },
  };
}

/**
 * Deterministic account-aware CI allocation using current allocation & health state.
 */
export function allocateCiExecution(
  accounts = [],
  request = {},
  {
    allocationState = defaultCiAllocationState,
    rotatorState = defaultAccountRotatorState,
    gravityFailoverState = null,
    nowMs = Date.now(),
  } = {}
) {
  const resolvedGravityState = resolveCiGravityState(
    allocationState,
    gravityFailoverState || request?.gravityFailoverState || null
  );
  const withRotator = applyRotatorStateToAccounts(accounts, rotatorState, 'ci_cd', nowMs);
  const enriched = applyAllocationStateToAccounts(withRotator, allocationState, nowMs);
  return routeCicdExecution(enriched, { ...request, gravityFailoverState: resolvedGravityState }, nowMs);
}

function classifyDispatchError(err) {
  const status = typeof err?.status === 'number' ? err.status : null;
  const msg = err instanceof Error ? err.message : String(err || 'CI dispatch failed');
  const lower = msg.toLowerCase();
  const rateLimited = status === 429 || lower.includes('rate limit') || lower.includes('http 429');
  const authFailed =
    status === 401 ||
    status === 403 ||
    lower.includes('http 401') ||
    lower.includes('http 403') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden');
  return {
    statusCode: status,
    rateLimited,
    authFailed,
    outage: !rateLimited && !authFailed,
    retryAfterSeconds: typeof err?.retryAfterSeconds === 'number' ? err.retryAfterSeconds : null,
    error: msg,
  };
}

/**
 * Allocate and dispatch CI execution with automatic retry and failover across eligible accounts.
 * Explicit account pins never silently fail over to another account.
 */
export async function executeCiWithFailover({
  accounts = [],
  request = {},
  resolveCredential,
  dispatchFn = dispatchRemoteCi,
  allocationState = defaultCiAllocationState,
  rotatorState = defaultAccountRotatorState,
  gravityFailoverState = null,
  fetcher = fetch,
  nowMs = Date.now(),
  maxAttempts = 5,
} = {}) {
  const resolvedGravityState = resolveCiGravityState(allocationState, gravityFailoverState);
  const gravityAccounts = applyGravityFailoverState(accounts, resolvedGravityState, nowMs);
  const decision = allocateCiExecution(
    gravityAccounts,
    { ...request, gravityFailoverState: resolvedGravityState },
    { allocationState, rotatorState, gravityFailoverState: resolvedGravityState, nowMs }
  );

  if (decision.tier === 'A_LOCAL_RUNTIME') {
    return {
      ok: true,
      tier: decision.tier,
      execution_mode: decision.execution_mode,
      ci_execution_provider: 'local_runtime',
      fmrl_status: decision.fmrl_status || FMRL_STATUS.NORMAL_PROVIDER_EXECUTION,
      requires_user_decision: false,
      fmrl_workspace_account: null,
      fmrl_used: false,
      provider: 'local_runtime',
      account: null,
      selected: decision.selected,
      candidates: decision.candidates,
      attempts: [],
      failover_used: false,
      reason: decision.reason,
      execution: {
        execution_id: `local-${randomUuid()}`,
        tier: 'A_LOCAL_RUNTIME',
        provider: 'local_runtime',
        alias: 'LOCAL',
        capability: 'ci_cd',
        status: 'ready_for_local_container',
      },
    };
  }

  // Structured FMRL authorization stop: zero FMRL dispatch side effects.
  if (decision.tier === 'D_FMRL_LAST_RESORT' && !decision.selected) {
    return {
      ok: false,
      error: decision.fmrl_authorization?.code || 'FMRL_AUTHORIZATION_REQUIRED',
      tier: decision.tier,
      execution_mode: decision.execution_mode || 'fmrl_authorization_required',
      ci_execution_provider: 'none',
      fmrl_status: decision.fmrl_status || FMRL_STATUS.FMRL_DECISION_REQUIRED,
      fmrl_authorization: decision.fmrl_authorization || null,
      requires_user_decision: Boolean(decision.requires_user_decision),
      fmrl_prompt: decision.fmrl_prompt || null,
      eligible_fmrl_host_accounts: decision.eligible_fmrl_host_accounts || [],
      fmrl_workspace_account: null,
      fmrl_used: false,
      provider: null,
      account: null,
      selected: null,
      candidates: decision.candidates || [],
      attempts: [],
      failover_used: false,
      reason: decision.reason || 'Explicit user authorization is required before FMRL can be dispatched.',
    };
  }

  if (!decision.selected || !Array.isArray(decision.ranked_candidates) || decision.ranked_candidates.length === 0) {
    return {
      ok: false,
      error: decision.hard_exclusion_code || 'NO_ELIGIBLE_CI_PROVIDER',
      tier: decision.tier || 'NONE_ELIGIBLE',
      execution_mode: 'blocked',
      ci_execution_provider: 'none',
      fmrl_status: decision.fmrl_status || FMRL_STATUS.NORMAL_PROVIDER_EXECUTION,
      fmrl_authorization: decision.fmrl_authorization || null,
      requires_user_decision: Boolean(decision.requires_user_decision),
      fmrl_workspace_account: null,
      fmrl_used: false,
      provider: null,
      account: null,
      selected: null,
      candidates: decision.candidates || [],
      attempts: [],
      failover_used: false,
      reason: decision.reason || 'No eligible CI provider account available.',
    };
  }

  // Failover invariants:
  // 1. Non-FMRL tiers NEVER fail over into D_FMRL_LAST_RESORT.
  // 2. D_FMRL_LAST_RESORT NEVER rotates or substitutes another FMRL host account after failure.
  const isAuthorizedFmrlRun = decision.tier === 'D_FMRL_LAST_RESORT';
  const eligibleQueue = isAuthorizedFmrlRun
    ? decision.ranked_candidates.filter((c) => c.tier === 'D_FMRL_LAST_RESORT').slice(0, 1)
    : decision.ranked_candidates.filter((c) => c.tier !== 'D_FMRL_LAST_RESORT');

  const candidateQueue = request.explicitAccount || isAuthorizedFmrlRun
    ? eligibleQueue.slice(0, 1)
    : eligibleQueue.slice(0, Math.max(1, maxAttempts));

  const attempts = [];
  let lastError = null;
  let lastErrorCode = null;
  let lastFmrlAuthorization = decision.fmrl_authorization || null;

  for (const candidate of candidateQueue) {
    const isFmrl = candidate.tier === 'D_FMRL_LAST_RESORT';
    const candidateDecision = {
      ...decision,
      tier: candidate.tier,
      execution_mode: candidate.execution_mode,
      ci_execution_provider: isFmrl
        ? 'fmrl_disposable_workspace'
        : candidate.provider === 'github'
          ? 'github_actions'
          : candidate.provider,
      fmrl_workspace_account: isFmrl
        ? {
            provider: 'github',
            alias: candidate.alias,
            identity: candidate.identity ?? null,
            account_id: candidate.accountId ?? null,
          }
        : null,
      fmrl_used: isFmrl,
      selected: candidate,
    };

    let cred;
    try {
      cred = resolveCredential(candidate.provider, candidate.alias);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Credential unavailable';
      recordCiAllocationOutcome(
        allocationState,
        candidate.provider,
        candidate.alias,
        { ok: false, authFailed: true, error: msg },
        nowMs
      );
      recordGravityAccountOutcome(
        resolvedGravityState,
        candidate.provider,
        candidate.alias,
        classifyGravityFailure({ status: 401, message: msg }, { nowMs }),
        nowMs
      );
      attempts.push({
        provider: candidate.provider,
        alias: candidate.alias,
        tier: candidate.tier,
        ok: false,
        error: msg,
      });
      lastError = msg;
      continue;
    }

    acquireCiAccountLease(allocationState, candidate.provider, candidate.alias, nowMs);
    try {
      const dispatchResult = await dispatchFn(
        candidateDecision,
        cred,
        { ...request, nowMs, resolveCredential: request.resolveCredential || resolveCredential },
        fetcher
      );
      recordCiAllocationOutcome(
        allocationState,
        candidate.provider,
        candidate.alias,
        {
          ok: true,
          statusCode: 200,
          rateLimitRemaining: dispatchResult?.rate_limit_remaining ?? null,
          rateLimitLimit: dispatchResult?.rate_limit_limit ?? null,
          rateLimitResetAt: dispatchResult?.rate_limit_reset_at ?? null,
        },
        nowMs
      );
      recordGravityAccountOutcome(
        resolvedGravityState,
        candidate.provider,
        candidate.alias,
        { ok: true, statusCode: 200 },
        nowMs
      );
      recordEstimatedBurn(rotatorState, candidate.provider, candidate.alias, {
        units:
          typeof dispatchResult?.estimated_units_burned === 'number' && dispatchResult.estimated_units_burned > 0
            ? dispatchResult.estimated_units_burned
            : DEFAULT_CI_DISPATCH_BURN_UNITS[candidate.provider] ?? 5,
        scope: 'monthly',
        nowMs,
      });
      attempts.push({
        provider: candidate.provider,
        alias: candidate.alias,
        tier: candidate.tier,
        ok: true,
        execution_id: dispatchResult?.execution_id || dispatchResult?.request_id || null,
      });
      return {
        ok: true,
        tier: candidateDecision.tier,
        execution_mode: candidateDecision.execution_mode,
        ci_execution_provider: candidateDecision.ci_execution_provider,
        fmrl_status: isFmrl ? FMRL_STATUS.FMRL_DISPATCH_PERMITTED : FMRL_STATUS.NORMAL_PROVIDER_EXECUTION,
        fmrl_authorization: decision.fmrl_authorization || null,
        requires_user_decision: false,
        fmrl_workspace_account: candidateDecision.fmrl_workspace_account,
        fmrl_used: isFmrl,
        provider: candidate.provider,
        account: candidate.alias,
        selected: candidate,
        candidates: decision.candidates,
        attempts,
        failover_used: attempts.length > 1,
        reason: decision.reason,
        execution: dispatchResult,
      };
    } catch (err) {
      const classified = classifyDispatchError(err);
      const gravityClassified = classifyGravityFailure(err, { nowMs });
      recordCiAllocationOutcome(allocationState, candidate.provider, candidate.alias, classified, nowMs);
      recordGravityAccountOutcome(resolvedGravityState, candidate.provider, candidate.alias, gravityClassified, nowMs);
      attempts.push({
        provider: candidate.provider,
        alias: candidate.alias,
        tier: candidate.tier,
        ok: false,
        status_code: classified.statusCode ?? gravityClassified.statusCode,
        failure_kind: gravityClassified.kind,
        rate_limited: classified.rateLimited || gravityClassified.rateLimited,
        auth_failed: classified.authFailed || gravityClassified.authFailed,
        suspended: gravityClassified.suspended,
        error: classified.error,
      });
      lastError = classified.error;
      if (err && typeof err === 'object') {
        if (err.code) lastErrorCode = err.code;
        if (err.fmrlAuthorization) lastFmrlAuthorization = err.fmrlAuthorization;
      }
    } finally {
      releaseCiAccountLease(allocationState, candidate.provider, candidate.alias);
    }
  }

  return {
    ok: false,
    error: lastErrorCode || 'CI_DISPATCH_FAILED',
    tier: decision.tier,
    execution_mode: decision.execution_mode,
    ci_execution_provider: decision.ci_execution_provider,
    fmrl_status: lastFmrlAuthorization?.status || (isAuthorizedFmrlRun ? FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED : FMRL_STATUS.NORMAL_PROVIDER_EXECUTION),
    fmrl_authorization: lastFmrlAuthorization,
    requires_user_decision: Boolean(lastFmrlAuthorization?.requires_user_decision),
    fmrl_workspace_account: decision.fmrl_workspace_account,
    fmrl_used: false,
    provider: null,
    account: null,
    selected: null,
    candidates: decision.candidates,
    attempts,
    failover_used: attempts.length > 1,
    reason: lastError || 'All eligible CI candidates failed.',
  };
}
