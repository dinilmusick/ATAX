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
import { getProviderManifest, resolveAccountCapabilities } from './provider-manifests.mjs';
import {
  evaluateCapabilityEligibility,
  computeCapabilityWeight,
  routeCicdExecution,
} from './gravity-router.mjs';
import { probeProviderAccount, dispatchRemoteCi } from './provider-adapters.mjs';

export const SUPPORTED_CI_PROVIDERS = Object.freeze([
  'circleci',
  'azure_devops',
  'gitlab',
  'bitbucket',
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
  return { accounts: new Map() };
}

export const defaultCiAllocationState = createCiAllocationState();

export function resetCiAllocationState(state = defaultCiAllocationState) {
  state?.accounts?.clear?.();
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
      if (acc.provider !== 'gitlab' && acc.provider !== 'bitbucket') return false;
      return acc.provider !== src;
    })
    .map((acc) => ({
      provider: acc.provider,
      alias: acc.alias,
      accountId: acc.accountId ?? null,
      quotaUnit: acc.provider === 'gitlab' ? 'compute_minutes' : 'build_minutes',
      freeMonthlyBaseline: acc.provider === 'gitlab' ? 400 : 50,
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
  } = {}
) {
  if (!Array.isArray(accounts)) return [];
  const results = await Promise.all(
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
          fetcher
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
  return results;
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
 * Deterministic account-aware CI allocation using current allocation & health state.
 */
export function allocateCiExecution(
  accounts = [],
  request = {},
  { allocationState = defaultCiAllocationState, nowMs = Date.now() } = {}
) {
  const enriched = applyAllocationStateToAccounts(accounts, allocationState, nowMs);
  return routeCicdExecution(enriched, request, nowMs);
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
  fetcher = fetch,
  nowMs = Date.now(),
  maxAttempts = 3,
} = {}) {
  const decision = allocateCiExecution(accounts, request, { allocationState, nowMs });

  if (decision.tier === 'A_LOCAL_RUNTIME') {
    return {
      ok: true,
      tier: decision.tier,
      execution_mode: decision.execution_mode,
      ci_execution_provider: 'local_runtime',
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

  if (!decision.selected || !Array.isArray(decision.ranked_candidates) || decision.ranked_candidates.length === 0) {
    return {
      ok: false,
      error: 'NO_ELIGIBLE_CI_PROVIDER',
      tier: decision.tier || 'NONE_ELIGIBLE',
      execution_mode: 'blocked',
      ci_execution_provider: 'none',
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

  const candidateQueue = request.explicitAccount
    ? decision.ranked_candidates.slice(0, 1)
    : decision.ranked_candidates.slice(0, Math.max(1, maxAttempts));

  const attempts = [];
  let lastError = null;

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
      const dispatchResult = await dispatchFn(candidateDecision, cred, request, fetcher);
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
      recordCiAllocationOutcome(allocationState, candidate.provider, candidate.alias, classified, nowMs);
      attempts.push({
        provider: candidate.provider,
        alias: candidate.alias,
        tier: candidate.tier,
        ok: false,
        status_code: classified.statusCode,
        rate_limited: classified.rateLimited,
        auth_failed: classified.authFailed,
        error: classified.error,
      });
      lastError = classified.error;
    } finally {
      releaseCiAccountLease(allocationState, candidate.provider, candidate.alias);
    }
  }

  return {
    ok: false,
    error: 'CI_DISPATCH_FAILED',
    tier: decision.tier,
    execution_mode: decision.execution_mode,
    ci_execution_provider: decision.ci_execution_provider,
    fmrl_workspace_account: decision.fmrl_workspace_account,
    fmrl_used: decision.fmrl_used,
    provider: null,
    account: null,
    selected: null,
    candidates: decision.candidates,
    attempts,
    failover_used: attempts.length > 1,
    reason: lastError || 'All eligible CI candidates failed.',
  };
}
