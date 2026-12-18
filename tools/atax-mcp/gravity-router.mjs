/**
 * Pure Capacity Gravity Router, CI/CD Router (external CI before FMRL),
 * Compute Router, and Native-Unit Usage Normalization.
 * Private source is routed only through isolated FMRL execution, never public CI.
 */
import { getProviderManifest, resolveAccountCapabilities, SERVICE_TIERS, resolveServiceTier } from './provider-manifests.mjs';

const DEFAULT_MAX_AGE_SECONDS = 900;

export function normalizeUsageSnapshot(raw = {}, manifest = null, nowMs = Date.now()) {
  const unit = String(raw.unit || manifest?.quota_unit || 'units');
  const quotaTotal = typeof raw.quota_total === 'number' && Number.isFinite(raw.quota_total) ? raw.quota_total : null;
  const quotaUsed = typeof raw.quota_used === 'number' && Number.isFinite(raw.quota_used) ? raw.quota_used : null;
  let quotaRemaining =
    typeof raw.quota_remaining === 'number' && Number.isFinite(raw.quota_remaining)
      ? raw.quota_remaining
      : quotaTotal !== null && quotaUsed !== null
        ? Math.max(0, quotaTotal - quotaUsed)
        : null;

  const observedAt = raw.observed_at ? String(raw.observed_at) : null;
  const resetAt = raw.reset_at ? String(raw.reset_at) : null;
  const maxAgeSeconds =
    typeof raw.max_age_seconds === 'number' && raw.max_age_seconds > 0
      ? raw.max_age_seconds
      : manifest?.usage_freshness_rule?.max_age_seconds ?? DEFAULT_MAX_AGE_SECONDS;

  const observedMs = observedAt ? Date.parse(observedAt) : NaN;
  const ageSeconds = Number.isFinite(observedMs) ? Math.max(0, (nowMs - observedMs) / 1000) : Infinity;
  const resetMs = resetAt ? Date.parse(resetAt) : NaN;
  const resetPassed = Number.isFinite(resetMs) && resetMs <= nowMs;

  let confidence = raw.confidence || 'unavailable';
  if (confidence !== 'unavailable' && confidence !== 'error') {
    if (!Number.isFinite(observedMs) || ageSeconds > maxAgeSeconds || resetPassed) {
      confidence = 'stale';
    } else if (confidence !== 'estimated_from_observed') {
      confidence = 'fresh';
    }
  }

  // Never treat reset-elapsed snapshot as confirmed unconsumed without refresh; mark stale
  if (quotaRemaining !== null && quotaRemaining < 0) quotaRemaining = 0;

  const rateLimitRemaining =
    typeof raw.rate_limit_remaining === 'number' && Number.isFinite(raw.rate_limit_remaining)
      ? Math.max(0, raw.rate_limit_remaining)
      : null;
  const rateLimitLimit =
    typeof raw.rate_limit_limit === 'number' && Number.isFinite(raw.rate_limit_limit)
      ? Math.max(0, raw.rate_limit_limit)
      : null;
  const rateLimitResetAt = raw.rate_limit_reset_at ? String(raw.rate_limit_reset_at) : null;
  const rateLimitResetMs = rateLimitResetAt ? Date.parse(rateLimitResetAt) : NaN;
  const rateLimitResetElapsed = Number.isFinite(rateLimitResetMs) && rateLimitResetMs <= nowMs;

  return {
    capability: raw.capability || 'usage',
    quota_total: quotaTotal,
    quota_used: quotaUsed,
    quota_remaining: quotaRemaining,
    unit,
    reset_at: resetAt,
    observed_at: observedAt,
    source: raw.source || (confidence === 'unavailable' ? 'unavailable' : 'provider_api'),
    confidence,
    fresh: confidence === 'fresh',
    stale: confidence === 'stale',
    age_seconds: Number.isFinite(ageSeconds) ? Math.round(ageSeconds) : null,
    reset_elapsed: resetPassed,
    hard_limit: typeof raw.hard_limit === 'number' && Number.isFinite(raw.hard_limit) ? raw.hard_limit : quotaTotal,
    soft_limit: typeof raw.soft_limit === 'number' && Number.isFinite(raw.soft_limit) ? raw.soft_limit : null,
    concurrency_remaining:
      typeof raw.concurrency_remaining === 'number' && Number.isFinite(raw.concurrency_remaining)
        ? raw.concurrency_remaining
        : null,
    rate_limit_remaining: rateLimitRemaining,
    rate_limit_limit: rateLimitLimit,
    rate_limit_reset_at: rateLimitResetAt,
    rate_limit_reset_elapsed: rateLimitResetElapsed,
    health_state: raw.health_state || (confidence === 'error' ? 'degraded' : 'healthy'),
    consecutive_errors:
      typeof raw.consecutive_errors === 'number' && Number.isFinite(raw.consecutive_errors) ? raw.consecutive_errors : 0,
    note: raw.note || null,
  };
}

function getEffectiveUsage(account, capability, manifest, nowMs) {
  const snapshots = account?.usageSnapshots || {};
  const caps = resolveAccountCapabilities(account.provider, account);
  const capContract = caps[capability] || {};
  const expectedUnit = capContract.quota_unit || manifest?.quota_unit || 'units';
  const unitMatch =
    Object.values(snapshots).find(
      (s) => s && typeof s === 'object' && s.unit === expectedUnit && s.confidence && s.confidence !== 'unavailable'
    ) || null;
  const specific = snapshots[capability] || snapshots[manifest?.provider_id] || unitMatch || account?.usageSnapshot || null;
  if (specific) {
    return normalizeUsageSnapshot({ capability, ...specific }, manifest, nowMs);
  }
  const defaultQuota =
    typeof capContract.default_monthly_quota === 'number'
      ? capContract.default_monthly_quota
      : typeof capContract.default_weekly_quota === 'number'
        ? capContract.default_weekly_quota
        : null;
  return normalizeUsageSnapshot(
    {
      capability,
      quota_total: defaultQuota,
      quota_used: null,
      quota_remaining: null,
      unit: capContract.quota_unit || manifest?.quota_unit || 'units',
      confidence: 'unavailable',
      health_state: account?.health?.ok === false ? 'unhealthy' : 'healthy',
      note: 'No live usage probe recorded yet; remaining capacity is unknown and will receive bounded degraded weight.',
    },
    manifest,
    nowMs
  );
}

/**
 * Step 2-5: Evaluate whether an account + capability satisfies request constraints
 * BEFORE computing any routing weight.
 */
export function evaluateCapabilityEligibility(account, capability, request = {}, nowMs = Date.now()) {
  const reasons = [];
  if (!account || !account.provider || !account.alias) {
    return { eligible: false, reasons: ['invalid_account_record'], fitScore: 0, usage: null };
  }

  const manifest = getProviderManifest(account.provider);
  if (!manifest) {
    return { eligible: false, reasons: ['unknown_provider_manifest'], fitScore: 0, usage: null };
  }

  if (account.enabled === false) {
    reasons.push('account_disabled');
  }

  const capabilities = resolveAccountCapabilities(account.provider, account);
  const contract = capabilities[capability];
  if (!contract || contract.supported === false) {
    reasons.push(contract?.reason ? `capability_unsupported:${contract.reason}` : `capability_unsupported:${capability}`);
  }

  // Health, rate-limit, and probe state checks
  const health = account.health || {};
  if (health.authVerified === false || health.state === 'auth_failed') {
    reasons.push('auth_verification_failed');
  } else if (health.state === 'unhealthy' || health.ok === false) {
    reasons.push('account_unhealthy');
  } else if (typeof health.unhealthyUntil === 'number' && health.unhealthyUntil > nowMs) {
    reasons.push('account_unhealthy');
  }

  if (typeof health.rateLimitedUntil === 'number' && health.rateLimitedUntil > nowMs) {
    reasons.push('rate_limited');
  } else if (typeof health.cooldownUntil === 'number' && health.cooldownUntil > nowMs) {
    reasons.push('in_cooldown');
  }

  const policy = account.policyConstraints || {};
  if (policy.blocked === true) {
    reasons.push('blocked_by_account_policy');
  }
  if (Array.isArray(policy.blockedCapabilities) && policy.blockedCapabilities.includes(capability)) {
    reasons.push(`capability_blocked_by_policy:${capability}`);
  }

  const usage = getEffectiveUsage(account, capability, manifest, nowMs);
  if (usage.health_state === 'unhealthy' || usage.health_state === 'not_working') {
    reasons.push(usage.health_state === 'not_working' ? 'key_not_working' : 'usage_health_unhealthy');
  }

  // Exhaustion / hard limit / concurrency / rate-limit checks
  const isOperateOnly = request.operationClass === 'operate';
  if (usage.quota_remaining !== null && usage.quota_remaining <= 0 && !usage.reset_elapsed) {
    reasons.push('quota_exhausted');
  }
  if (usage.hard_limit !== null && usage.quota_used !== null && usage.quota_used >= usage.hard_limit && !usage.reset_elapsed) {
    reasons.push('hard_limit_reached');
  }
  if (!isOperateOnly && usage.concurrency_remaining !== null && usage.concurrency_remaining <= 0) {
    reasons.push('no_concurrency_remaining');
  }
  if (usage.rate_limit_remaining !== null && usage.rate_limit_remaining <= 0 && !usage.rate_limit_reset_elapsed) {
    reasons.push('rate_limit_exhausted');
  }

  // Request-level constraints
  if (request.requiresLocalOnly === true && account.provider !== 'local_daemon') {
    reasons.push('excluded_by_requires_local_only');
  }
  if (request.explicitAccount) {
    const reqProvider = String(request.explicitAccount.provider || '').toLowerCase();
    const reqAlias = String(request.explicitAccount.alias || '').toUpperCase();
    if (reqProvider !== account.provider || reqAlias !== account.alias.toUpperCase()) {
      reasons.push('excluded_by_explicit_account_pin');
    }
  }

  const visibility = request.visibility || 'private';
  if (visibility === 'private' && capability === 'repository' && contract?.private === false) {
    reasons.push('private_repository_unsupported');
  }
  if (visibility === 'public' && capability === 'repository' && contract?.public === false) {
    reasons.push('public_repository_unsupported');
  }

  // Source / external repository integration constraints for CI/CD & Deploy
  const sourceProvider = request.sourceProvider ? String(request.sourceProvider).toLowerCase() : null;
  if (capability === 'ci_cd' && contract?.supported !== false) {
    const isExternalSource = Boolean(request.requiresExternalRepoIntegration) || (sourceProvider && sourceProvider !== account.provider);
    if (isExternalSource) {
      if (account.provider === 'gitlab' && !contract.external_repo_supported) {
        reasons.push('gitlab_free_external_repo_ci_unsupported');
      }
      if (account.provider === 'bitbucket') {
        reasons.push('bitbucket_pipelines_requires_native_bitbucket_repo');
      }
      if (account.provider === 'circleci') {
        const supportedVcs = Array.isArray(contract.supported_vcs) ? contract.supported_vcs : ['github', 'gitlab', 'bitbucket'];
        if (sourceProvider && !supportedVcs.includes(sourceProvider)) {
          reasons.push(`circleci_source_unsupported:${sourceProvider}`);
        }
      }
      if (account.provider === 'azure_devops') {
        const supportedSources = manifest.source_integrations || [];
        if (sourceProvider && !supportedSources.includes(sourceProvider) && !supportedSources.includes('external_git')) {
          reasons.push(`azure_devops_source_unsupported:${sourceProvider}`);
        }
      }
    }
    if (account.provider === 'azure_devops' && !contract.ms_hosted_eligible && Number(contract.self_hosted_agents || 0) <= 0) {
      reasons.push('azure_devops_requires_billing_or_self_hosted_agent');
    }
    if (account.provider === 'github' && visibility === 'private' && request.forbidDirectPrivateGithubActions && !request.allowFmrl) {
      reasons.push('direct_private_github_actions_disallowed');
    }
    if (
      request.mode === 'fmrl' &&
      account.provider === 'github' &&
      typeof request.repository === 'string' &&
      /\/ATAX$/i.test(request.repository.trim())
    ) {
      reasons.push('atax_repo_never_ci_target');
    }
  }

  // Compute / Runtime / Resource contract constraints
  let fitScore = 1.0;
  if (request.runtime) {
    const reqRuntime = String(request.runtime).toLowerCase();
    const envs = (manifest.compute_runtime_environments || []).map((x) => x.toLowerCase());
    if (envs.length > 0 && !envs.some((e) => e.includes(reqRuntime) || reqRuntime.includes(e) || e === 'docker')) {
      reasons.push(`runtime_unsupported:${request.runtime}`);
    }
  }

  if (request.os) {
    const reqOs = String(request.os).toLowerCase();
    const classes = (manifest.os_runtime_resource_classes || []).concat(manifest.compute_runtime_environments || []).join(' ').toLowerCase();
    if (reqOs !== 'any' && !classes.includes(reqOs) && !(reqOs === 'linux' && (classes.includes('docker') || classes.includes('ubuntu') || classes.includes('debian') || classes.includes('microvm')))) {
      reasons.push(`os_unsupported:${request.os}`);
    }
  }

  if (request.architecture) {
    const reqArch = String(request.architecture).toLowerCase();
    const classes = (manifest.os_runtime_resource_classes || []).join(' ').toLowerCase();
    if (reqArch === 'arm64' && !classes.includes('arm') && account.provider !== 'github' && account.provider !== 'circleci' && account.provider !== 'google_cloud') {
      reasons.push(`architecture_unsupported:${request.architecture}`);
    }
  }

  if (typeof request.memoryMb === 'number' && request.memoryMb > 0) {
    const limits = manifest.network_storage_limits || {};
    if (account.provider === 'render' && (account.metadata?.plan_tier || 'free') === 'free' && request.memoryMb > 512) {
      reasons.push('memory_exceeds_render_free_512mb');
    } else if (account.provider === 'koyeb' && (account.metadata?.plan_tier || 'starter') === 'starter' && request.memoryMb > 512) {
      reasons.push('memory_exceeds_koyeb_free_512mb');
    } else if (limits.free_sandbox_ram_mb && (account.metadata?.plan_tier || 'developer') === 'developer' && request.memoryMb > Number(limits.free_sandbox_ram_mb)) {
      reasons.push('memory_exceeds_sandbox_limit');
    }
  }

  if (typeof request.persistentStorageMb === 'number' && request.persistentStorageMb > 0) {
    if (capability === 'cloud_shell' && request.persistentStorageMb > 5120) {
      reasons.push('exceeds_cloud_shell_5gb_home_limit');
    }
    if (request.persistenceRequired && (account.provider === 'koyeb' || (account.provider === 'render' && (account.metadata?.plan_tier || 'free') === 'free'))) {
      reasons.push('persistent_disk_unsupported_on_free_tier');
    }
  }

  if (request.repositorySourceRequired && (capability === 'cloud_shell' || manifest.repository_model === 'none')) {
    if (capability === 'repository' || capability === 'backup_mirror') {
      reasons.push('provider_does_not_support_repository_storage');
    } else if (request.requireNativeRepositoryHost) {
      reasons.push('provider_lacks_native_repository_storage');
    }
  }

  if (typeof request.timeoutSeconds === 'number' && request.timeoutSeconds > 0) {
    const maxJobSec =
      manifest.timeout_job_limits?.max_timeout_seconds ??
      manifest.timeout_job_limits?.max_job_seconds ??
      (manifest.timeout_job_limits?.max_job_minutes ? Number(manifest.timeout_job_limits.max_job_minutes) * 60 : null) ??
      (manifest.timeout_job_limits?.private_ms_hosted_job_minutes ? Number(manifest.timeout_job_limits.private_ms_hosted_job_minutes) * 60 : null);
    if (typeof maxJobSec === 'number' && request.timeoutSeconds > maxJobSec) {
      reasons.push(`timeout_exceeds_provider_limit:${maxJobSec}s`);
    }
  }

  if (request.artifactsRequired && !capabilities.artifacts_packages?.supported && capability === 'ci_cd' && !manifest.artifact_storage_behavior) {
    reasons.push('artifacts_unsupported');
  }

  if (request.region && Array.isArray(policy.allowedRegions) && policy.allowedRegions.length > 0 && !policy.allowedRegions.includes(request.region)) {
    reasons.push(`region_disallowed:${request.region}`);
  }

  if (request.securityConstraints?.requireIsolatedRunner && capability === 'cloud_shell') {
    reasons.push('cloud_shell_not_isolated_ci_runner');
  }

  // Fit scoring (prevents raw remaining quota from overriding better architectural fit)
  if (reasons.length === 0) {
    if (capability === 'ci_cd') {
      if (sourceProvider && sourceProvider === account.provider) fitScore += 0.12;
      else if (account.provider === 'circleci') fitScore += 0.1;
      else if (account.provider === 'gitlab' && contract?.external_repo_supported) fitScore += 0.04;
      if (request.mode === 'fmrl' && account.provider === 'github') fitScore -= 0.25;
    }
    if (typeof request.preferredProviders === 'object' && Array.isArray(request.preferredProviders)) {
      const idx = request.preferredProviders.indexOf(account.provider);
      if (idx === 0) fitScore += 0.15;
      else if (idx > 0) fitScore += Math.max(0.02, 0.1 - idx * 0.03);
    }
    if (request.persistenceRequired && capability === 'cloud_shell') {
      fitScore += 0.08;
    }
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    fitScore: Number(fitScore.toFixed(4)),
    contract: contract || null,
    usage,
  };
}

/**
 * Step 7: Capability-specific routing weight.
 * Formula: eligible ? f(remaining_capacity, freshness, health, fit, policy, reliability, spread) : 0
 */
export function computeCapabilityWeight(account, capability, eligibility, request = {}) {
  if (!eligibility || !eligibility.eligible) return 0;

  const usage = eligibility.usage;
  if (usage && usage.quota_remaining !== null && usage.quota_remaining <= 0 && !usage.reset_elapsed) return 0;

  let capacityFactor;
  if (usage && usage.reset_elapsed && usage.quota_total && usage.quota_total > 0) {
    // Periodic quota window has elapsed; assume conservative post-reset headroom until next live probe
    capacityFactor = 0.85;
  } else if (usage && usage.quota_remaining !== null && usage.quota_total && usage.quota_total > 0) {
    const ratio = Math.max(0, Math.min(1, usage.quota_remaining / usage.quota_total));
    capacityFactor = 0.2 + 0.8 * ratio;
  } else if (usage && usage.quota_remaining !== null && usage.quota_remaining > 0) {
    // Remaining known without hard total (e.g. credits balance): log-bounded in [0.4, 1.0]
    capacityFactor = Math.min(1, 0.4 + Math.log10(1 + usage.quota_remaining) / 8);
  } else {
    // Unknown/unavailable capacity: bounded degraded factor — never fabricate 1.0!
    capacityFactor = 0.35;
  }

  let freshnessFactor = 1.0;
  if (usage?.confidence === 'stale') freshnessFactor = 0.55;
  else if (usage?.confidence === 'estimated_from_observed') freshnessFactor = 0.78;
  else if (usage?.confidence === 'unavailable') freshnessFactor = 0.45;
  else if (usage?.confidence === 'error') freshnessFactor = 0.25;

  let healthFactor = 1.0;
  if (usage?.health_state === 'degraded' || account?.health?.state === 'degraded') healthFactor = 0.5;
  const totalErrors = Math.max(
    usage?.consecutive_errors || 0,
    account?.health?.consecutiveErrors || 0,
    account?.allocationStats?.consecutiveErrors || 0
  );
  const reliabilityFactor = 1 / (1 + Math.max(0, totalErrors) * 0.5);

  // Deterministic workload spreading across eligible accounts
  const dispatchCount = Math.max(0, Number(account?.allocationStats?.dispatchCount || 0));
  const activeCount = Math.max(0, Number(account?.allocationStats?.activeCount || 0));
  const spreadFactor = 1 / (1 + dispatchCount * 0.35 + activeCount * 0.5);

  const policy = account.policyConstraints || {};
  let policyFactor =
    typeof policy.weightMultiplier === 'number' && Number.isFinite(policy.weightMultiplier) && policy.weightMultiplier > 0
      ? Math.min(3, Math.max(0.1, policy.weightMultiplier))
      : 1.0;

  if (request.explicitAccount) {
    const reqP = String(request.explicitAccount.provider || '').toLowerCase();
    const reqA = String(request.explicitAccount.alias || '').toUpperCase();
    if (reqP === account.provider && reqA === account.alias.toUpperCase()) {
      policyFactor *= 2.0;
    }
  } else if (policy.pinnedForCapability === capability) {
    policyFactor *= 1.5;
  }

  const serviceTier = resolveServiceTier(account.provider, capability);
  let serviceTierFactor = 1.0;
  if (!request.ignoreServiceTier && !request.explicitAccount) {
    if (request.requiresLocalOnly === true && account.provider === 'local_daemon') {
      serviceTierFactor = 1.0;
    } else {
      serviceTierFactor = SERVICE_TIERS[serviceTier]?.default_weight_multiplier ?? 1.0;
    }
  }

  const rawWeight =
    100 *
    capacityFactor *
    freshnessFactor *
    healthFactor *
    reliabilityFactor *
    spreadFactor *
    (eligibility.fitScore || 1.0) *
    policyFactor *
    serviceTierFactor;

  return Math.max(0, Number(rawWeight.toFixed(4)));
}

/**
 * Aggregate gross service-level capacity across all configured eligible accounts
 * of each provider. Providers with 0 configured accounts are naturally absent.
 */
export function computeGrossProviderPools(candidates = [], capability = null) {
  const byProvider = new Map();
  for (const cand of Array.isArray(candidates) ? candidates : []) {
    if (!cand || !cand.provider) continue;
    const prov = String(cand.provider).toLowerCase();
    const serviceTier = cand.service_tier || resolveServiceTier(prov, capability || cand.capability || null);
    let pool = byProvider.get(prov);
    if (!pool) {
      pool = {
        provider: prov,
        service_tier: serviceTier,
        unit: cand.unit || 'units',
        configured_accounts: 0,
        eligible_accounts: 0,
        accounts_with_known_remaining: 0,
        gross_quota_total: 0,
        gross_quota_remaining: 0,
        gross_quota_used: 0,
        _hasTotal: false,
        _hasRemaining: false,
        _hasUsed: false,
      };
      byProvider.set(prov, pool);
    }
    pool.configured_accounts += 1;
    if (cand.eligible && cand.weight > 0) {
      pool.eligible_accounts += 1;
      if (typeof cand.quota_total === 'number' && Number.isFinite(cand.quota_total)) {
        pool.gross_quota_total = Number((pool.gross_quota_total + cand.quota_total).toFixed(4));
        pool._hasTotal = true;
      }
      if (typeof cand.remaining_native_quota === 'number' && Number.isFinite(cand.remaining_native_quota)) {
        pool.gross_quota_remaining = Number((pool.gross_quota_remaining + cand.remaining_native_quota).toFixed(4));
        pool.accounts_with_known_remaining += 1;
        pool._hasRemaining = true;
      }
      if (typeof cand.quota_used === 'number' && Number.isFinite(cand.quota_used)) {
        pool.gross_quota_used = Number((pool.gross_quota_used + cand.quota_used).toFixed(4));
        pool._hasUsed = true;
      }
    }
  }

  const pools = {};
  for (const [prov, pool] of byProvider.entries()) {
    const eligibleCount = pool.eligible_accounts;
    const grossTotal = pool._hasTotal ? pool.gross_quota_total : null;
    const grossRemaining = pool._hasRemaining ? pool.gross_quota_remaining : null;
    const grossUsed = pool._hasUsed ? pool.gross_quota_used : null;
    let abundanceFactor = 1.0;
    if (eligibleCount > 1) {
      const ratioBonus =
        grossTotal !== null && grossTotal > 0 && grossRemaining !== null
          ? 0.05 * Math.max(0, Math.min(1, grossRemaining / grossTotal))
          : 0;
      abundanceFactor = Math.min(1.6, Number((1 + 0.18 * Math.log2(eligibleCount) + ratioBonus).toFixed(4)));
    }
    pools[prov] = {
      provider: prov,
      service_tier: pool.service_tier,
      unit: pool.unit,
      configured_accounts: pool.configured_accounts,
      eligible_accounts: eligibleCount,
      accounts_with_known_remaining: pool.accounts_with_known_remaining,
      gross_quota_total: grossTotal,
      gross_quota_remaining: grossRemaining,
      gross_quota_used: grossUsed,
      pool_abundance_factor: abundanceFactor,
    };
  }
  return pools;
}

export function selectBestAccountForCapability(accounts = [], capability, request = {}, nowMs = Date.now()) {
  const baseCandidates = (Array.isArray(accounts) ? accounts : [])
    .filter((account) => account && account.provider && account.alias)
    .map((account) => {
      const eligibility = evaluateCapabilityEligibility(account, capability, request, nowMs);
      const baseWeight = computeCapabilityWeight(account, capability, eligibility, request);
      const manifest = getProviderManifest(account.provider);
      const serviceTier = resolveServiceTier(account.provider, capability);
      return {
        provider: account.provider,
        providerLabel: manifest?.label || account.provider,
        alias: account.alias,
        accountId: account.accountId ?? null,
        identity: account.verifiedIdentity ?? account.identity ?? account.accountId ?? null,
        capability,
        service_tier: serviceTier,
        eligible: eligibility.eligible,
        base_weight: baseWeight,
        weight: baseWeight,
        fitScore: eligibility.fitScore,
        reasons: eligibility.reasons,
        reason: eligibility.eligible ? 'eligible' : eligibility.reasons.join('; '),
        remaining_native_quota: eligibility.usage?.quota_remaining ?? null,
        quota_total: eligibility.usage?.quota_total ?? null,
        quota_used: eligibility.usage?.quota_used ?? null,
        unit: eligibility.usage?.unit ?? manifest?.quota_unit ?? 'units',
        reset_at: eligibility.usage?.reset_at ?? null,
        confidence: eligibility.usage?.confidence ?? 'unavailable',
        health_state: account?.health?.state || eligibility.usage?.health_state || 'healthy',
        dispatch_count: Number(account?.allocationStats?.dispatchCount || 0),
        contract: eligibility.contract,
        usage: eligibility.usage,
      };
    });

  const grossProviderPools = computeGrossProviderPools(baseCandidates, capability);
  const candidates = baseCandidates.map((cand) => {
    const pool = grossProviderPools[String(cand.provider).toLowerCase()] || null;
    const abundanceFactor = !request.explicitAccount && pool ? pool.pool_abundance_factor : 1.0;
    const finalWeight =
      cand.eligible && cand.base_weight > 0
        ? Math.max(0, Number((cand.base_weight * abundanceFactor).toFixed(4)))
        : 0;
    return {
      ...cand,
      weight: finalWeight,
      pool_abundance_factor: abundanceFactor,
      gross_provider_pool: pool,
    };
  });

  // Deterministic tie-break: higher weight, then fewer dispatches, then fresh > stale > unavailable, then alphabetical provider/alias
  const rankConfidence = { fresh: 3, estimated_from_observed: 2, stale: 1, unavailable: 0, error: 0 };
  const sorted = [...candidates].sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    if (a.dispatch_count !== b.dispatch_count) return a.dispatch_count - b.dispatch_count;
    const confDiff = (rankConfidence[b.confidence] || 0) - (rankConfidence[a.confidence] || 0);
    if (confDiff !== 0) return confDiff;
    const provDiff = a.provider.localeCompare(b.provider);
    if (provDiff !== 0) return provDiff;
    return a.alias.localeCompare(b.alias);
  });

  const selected = sorted.find((c) => c.eligible && c.weight > 0) || null;
  if (selected) {
    selected.reason = `Selected highest eligible ${capability} weight (${selected.weight}, tier=${selected.service_tier}, pool_abundance=${selected.pool_abundance_factor}x) with ${selected.remaining_native_quota ?? 'unknown'} ${selected.unit} (${selected.confidence}).`;
  }

  return {
    capability,
    selected,
    candidates: sorted,
    service_tier: selected?.service_tier ?? null,
    gross_provider_pool: selected?.gross_provider_pool ?? null,
    gross_provider_pools: grossProviderPools,
    cloud_first_applied: request.requiresLocalOnly !== true,
    local_compute_minimized: request.requiresLocalOnly !== true && selected?.provider !== 'local_daemon',
    evaluatedAt: new Date(nowMs).toISOString(),
  };
}

function executionProviderForTier(tier, provider) {
  if (tier === 'A_LOCAL_RUNTIME') return 'local_runtime';
  if (tier === 'D_FMRL_LAST_RESORT') return 'fmrl_disposable_workspace';
  if (provider === 'github') return 'github_actions';
  return provider || 'none';
}

/**
 * Section 7 CI/CD Router:
 * Strictly enforces:
 *   A. Local agent runtime (when sufficient and authorized)
 *   B. Eligible external CI providers (circleci, azure_devops, gitlab, bitbucket)
 *   C. GitHub Actions (when eligible and policy permits)
 *   D. Disposable public FMRL-* GitHub repository as LAST RESORT
 */
export function routeCicdExecution(accounts = [], request = {}, nowMs = Date.now()) {
  const evaluatedAt = new Date(nowMs).toISOString();
  const visibility = request.visibility || 'private';

  // Explicit account override by user
  if (request.explicitAccount && !request.forceFmrl) {
    const reqProvider = String(request.explicitAccount.provider || '').toLowerCase();
    const forbidDirectPrivate = request.allowDirectPrivateGithubActions === false;
    const isPrivateGithubFmrl = reqProvider === 'github' && visibility === 'private' && (forbidDirectPrivate || request.useFmrlForGithubPrivate === true);
    const explicitResult = selectBestAccountForCapability(
      accounts,
      'ci_cd',
      {
        ...request,
        forbidDirectPrivateGithubActions: isPrivateGithubFmrl,
        allowFmrl: isPrivateGithubFmrl && request.useFmrlForGithubPrivate !== false,
        mode: isPrivateGithubFmrl ? 'fmrl' : request.mode,
      },
      nowMs
    );
    if (explicitResult.selected) {
      const sel = explicitResult.selected;
      const isFmrl = sel.provider === 'github' && visibility === 'private' && isPrivateGithubFmrl && request.useFmrlForGithubPrivate !== false;
      const tier = isFmrl ? 'D_FMRL_LAST_RESORT' : sel.provider === 'github' ? 'C_GITHUB_ACTIONS' : 'B_EXTERNAL_CI';
      return {
        tier,
        execution_mode: isFmrl ? 'fmrl_disposable_public_bridge' : `${sel.provider}_native_or_integrated`,
        ci_execution_provider: executionProviderForTier(tier, sel.provider),
        fmrl_workspace_account: isFmrl
          ? { provider: 'github', alias: sel.alias, identity: sel.identity ?? null, account_id: sel.accountId ?? null }
          : null,
        selected: sel,
        ranked_candidates: [{ ...sel, tier, execution_mode: isFmrl ? 'fmrl_disposable_public_bridge' : `${sel.provider}_native_or_integrated` }],
        candidates: explicitResult.candidates,
        fmrl_used: isFmrl,
        reason: `Explicitly requested account ${sel.provider}:${sel.alias} selected (${sel.reason}).`,
        evaluatedAt,
      };
    }
    return {
      tier: 'NONE_ELIGIBLE',
      execution_mode: 'blocked',
      ci_execution_provider: 'none',
      fmrl_workspace_account: null,
      selected: null,
      ranked_candidates: [],
      candidates: explicitResult.candidates,
      fmrl_used: false,
      reason: `Explicitly requested account ${request.explicitAccount.provider}:${request.explicitAccount.alias} is unavailable or ineligible.`,
      evaluatedAt,
    };
  }

  // Tier A: Local agent runtime
  if (
    !request.requireRemoteEvidence &&
    !request.forceFmrl &&
    request.localRuntimeAvailable &&
    request.localRuntimeAuthorized &&
    request.localRuntimeSufficient !== false
  ) {
    return {
      tier: 'A_LOCAL_RUNTIME',
      execution_mode: 'local_agent_container',
      ci_execution_provider: 'local_runtime',
      fmrl_workspace_account: null,
      selected: {
        provider: 'local_runtime',
        providerLabel: 'Local Agent Runtime',
        alias: 'LOCAL',
        capability: 'ci_cd',
        eligible: true,
        weight: 1000,
        remaining_native_quota: null,
        unit: 'local',
        reset_at: null,
        reason: 'Tier A: local agent container runtime is available, sufficient, and authorized.',
      },
      ranked_candidates: [],
      candidates: [],
      fmrl_used: false,
      reason: 'Tier A selected: local agent container/runtime before remote CI.',
      evaluatedAt,
    };
  }

  // Tier B: Eligible external CI providers (CircleCI, Azure DevOps, GitLab, Bitbucket)
  const externalProviders = new Set(['circleci', 'azure_devops', 'gitlab', 'bitbucket']);
  const externalAccounts = (Array.isArray(accounts) ? accounts : []).filter((a) => externalProviders.has(a.provider));
  const externalEval = selectBestAccountForCapability(
    externalAccounts,
    'ci_cd',
    {
      ...request,
      requiresExternalRepoIntegration:
        request.requiresExternalRepoIntegration ?? Boolean(request.sourceProvider && !externalProviders.has(request.sourceProvider)),
    },
    nowMs
  );

  // Tier C: GitHub Actions directly across eligible accounts BEFORE disposable public FMRL bridge.
  // Creating/cloning/deleting public FMRL-* repos risks GitHub account flags, so direct GitHub Actions
  // is allowed by default for private repos unless explicitly disabled (allowDirectPrivateGithubActions === false).
  const githubAccounts = (Array.isArray(accounts) ? accounts : []).filter((a) => a.provider === 'github');
  const directGithubAllowed = visibility === 'public' || request.allowDirectPrivateGithubActions !== false;
  const repoOwner = typeof request.repository === 'string' && request.repository.includes('/')
    ? request.repository.trim().split('/')[0].toLowerCase()
    : '';
  const normOwnerKey = (v) => String(v || '').trim().toLowerCase().replace(/^@/, '').replace(/[^a-z0-9]/g, '');
  const repoOwnerNorm = normOwnerKey(repoOwner);
  let githubEval = { selected: null, candidates: [] };
  if (!request.forceFmrl && directGithubAllowed && githubAccounts.length > 0) {
    githubEval = selectBestAccountForCapability(
      githubAccounts,
      'ci_cd',
      { ...request, forbidDirectPrivateGithubActions: request.allowDirectPrivateGithubActions === false },
      nowMs
    );
    if (repoOwnerNorm && Array.isArray(githubEval.candidates) && githubEval.candidates.length > 1) {
      const accountByAlias = new Map(githubAccounts.map((a) => [String(a.alias || '').toUpperCase(), a]));
      const ownerMatchScore = (cand) => {
        if (!cand?.eligible || !(cand.weight > 0)) return 0;
        const raw = accountByAlias.get(String(cand.alias || '').toUpperCase()) || {};
        const idNorm = normOwnerKey(cand.identity || raw.verifiedIdentity || raw.identity || raw.accountId);
        const aliasNorm = normOwnerKey(cand.alias);
        if (idNorm && idNorm === repoOwnerNorm) return 2;
        if (aliasNorm && aliasNorm === repoOwnerNorm) return 1;
        return 0;
      };
      githubEval.candidates = [...githubEval.candidates].sort((a, b) => {
        const matchDiff = ownerMatchScore(b) - ownerMatchScore(a);
        if (matchDiff !== 0) return matchDiff;
        return 0;
      });
      const boosted = githubEval.candidates.find((c) => c.eligible && c.weight > 0) || null;
      if (boosted) {
        githubEval.selected = boosted;
        if (ownerMatchScore(boosted) > 0) {
          boosted.reason = `Selected owner-matched GitHub account ${boosted.alias} for repository owner ${repoOwner} (weight ${boosted.weight}).`;
        }
      }
    }
  }

  // Tier D: Disposable public FMRL-* GitHub repository as LAST RESORT
  let fmrlEval = { selected: null, candidates: [] };
  if (visibility === 'private' || request.forceFmrl) {
    const fmrlAccountAlias =
      typeof request.fmrlAccount === 'string'
        ? request.fmrlAccount.trim().toUpperCase()
        : String(request.fmrlAccount?.alias || '').trim().toUpperCase();
    const fmrlAccounts = fmrlAccountAlias
      ? githubAccounts.filter((a) => a.alias.toUpperCase() === fmrlAccountAlias)
      : githubAccounts;
    fmrlEval = selectBestAccountForCapability(
      fmrlAccounts,
      'ci_cd',
      { ...request, allowFmrl: true, mode: 'fmrl' },
      nowMs
    );
  }

  // Build ordered failover list strictly respecting B -> C -> D
  const rankedCandidates = [
    ...externalEval.candidates
      .filter((c) => !request.forceFmrl && c.eligible && c.weight > 0)
      .map((c) => ({
        ...c,
        tier: 'B_EXTERNAL_CI',
        execution_mode:
          c.provider === 'gitlab' && c.contract?.external_repo_mode === 'lightweight_pull_mirror_project'
            ? 'gitlab_premium_lightweight_pull_mirror_ci'
            : `${c.provider}_ci`,
      })),
    ...githubEval.candidates
      .filter((c) => !request.forceFmrl && c.eligible && c.weight > 0)
      .map((c) => ({
        ...c,
        tier: 'C_GITHUB_ACTIONS',
        execution_mode: 'github_actions_direct',
      })),
    ...fmrlEval.candidates
      .filter((c) => c.eligible && c.weight > 0 && c.contract?.supports_fmrl_controller !== false)
      .map((c) => ({
        ...c,
        tier: 'D_FMRL_LAST_RESORT',
        execution_mode: 'fmrl_disposable_public_bridge',
      })),
  ];

  if (!request.forceFmrl && externalEval.selected && externalEval.selected.weight > 0) {
    const sel = externalEval.selected;
    const isMirrorMode = sel.provider === 'gitlab' && sel.contract?.external_repo_mode === 'lightweight_pull_mirror_project';
    return {
      tier: 'B_EXTERNAL_CI',
      execution_mode: isMirrorMode ? 'gitlab_premium_lightweight_pull_mirror_ci' : `${sel.provider}_ci`,
      ci_execution_provider: sel.provider,
      service_tier: sel.service_tier || resolveServiceTier(sel.provider, 'ci_cd'),
      gross_provider_pool: sel.gross_provider_pool || null,
      cloud_first_applied: true,
      local_compute_minimized: true,
      fmrl_workspace_account: null,
      selected: sel,
      ranked_candidates: rankedCandidates,
      candidates: [...externalEval.candidates, ...githubEval.candidates],
      fmrl_used: false,
      reason: `Tier B selected: external CI ${sel.provider}:${sel.alias} evaluated ahead of FMRL (${sel.reason}).`,
      evaluatedAt,
    };
  }

  if (!request.forceFmrl && directGithubAllowed && githubEval.selected && githubEval.selected.weight > 0) {
    const sel = githubEval.selected;
    return {
      tier: 'C_GITHUB_ACTIONS',
      execution_mode: 'github_actions_direct',
      ci_execution_provider: 'github_actions',
      service_tier: sel.service_tier || 'abundant_ci',
      gross_provider_pool: sel.gross_provider_pool || null,
      cloud_first_applied: true,
      local_compute_minimized: true,
      fmrl_workspace_account: null,
      selected: sel,
      ranked_candidates: rankedCandidates,
      candidates: [...externalEval.candidates, ...githubEval.candidates],
      fmrl_used: false,
      reason: `Tier C selected: GitHub Actions ${sel.provider}:${sel.alias} (${visibility} repo, no eligible external CI preferred).`,
      evaluatedAt,
    };
  }

  if (visibility === 'private' || request.forceFmrl) {
    const allCandidates = [...externalEval.candidates, ...githubEval.candidates, ...fmrlEval.candidates];
    if (fmrlEval.selected && fmrlEval.selected.contract?.supports_fmrl_controller !== false) {
      const sel = fmrlEval.selected;
      return {
        tier: 'D_FMRL_LAST_RESORT',
        execution_mode: 'fmrl_disposable_public_bridge',
        ci_execution_provider: 'fmrl_disposable_workspace',
        service_tier: sel.service_tier || 'abundant_ci',
        gross_provider_pool: sel.gross_provider_pool || null,
        cloud_first_applied: true,
        local_compute_minimized: true,
        fmrl_workspace_account: {
          provider: 'github',
          alias: sel.alias,
          identity: sel.identity ?? null,
          account_id: sel.accountId ?? null,
        },
        selected: {
          ...sel,
          capability: 'ci_cd',
          reason: `Tier D (LAST-DITCH EFFORT / LOWEST PREFERENCE): all local, external CI, and direct GitHub Actions options unavailable or exhausted; routing via disposable FMRL-* public bridge on GitHub ${sel.alias} with mandatory 404 teardown verification.`,
        },
        ranked_candidates: rankedCandidates,
        candidates: allCandidates,
        fmrl_used: true,
        reason: 'Tier D (LAST-DITCH EFFORT / LOWEST PREFERENCE) selected: no eligible Tier A (local), Tier B (external CI), or Tier C (direct GitHub Actions) candidate available.',
        evaluatedAt,
      };
    }
    return {
      tier: 'NONE_ELIGIBLE',
      execution_mode: 'blocked',
      ci_execution_provider: 'none',
      fmrl_workspace_account: null,
      selected: null,
      ranked_candidates: [],
      candidates: allCandidates,
      fmrl_used: false,
      reason: 'No eligible local, external CI, GitHub Actions, or FMRL controller account available.',
      evaluatedAt,
    };
  }

  return {
    tier: 'NONE_ELIGIBLE',
    execution_mode: 'blocked',
    ci_execution_provider: 'none',
    fmrl_workspace_account: null,
    selected: null,
    ranked_candidates: [],
    candidates: [...externalEval.candidates, ...githubEval.candidates],
    fmrl_used: false,
    reason: 'No eligible CI/CD account satisfies the request constraints.',
    evaluatedAt,
  };
}

/**
 * Section 8 Compute Router: evaluates full ComputeRequestContract across compute-capable accounts.
 */
export function routeComputeExecution(accounts = [], request = {}, nowMs = Date.now()) {
  const targetCapability = request.capability || 'compute';
  const result = selectBestAccountForCapability(accounts, targetCapability, request, nowMs);
  return {
    ...result,
    contractValidated: {
      runtime: request.runtime ?? 'any',
      os: request.os ?? 'linux',
      architecture: request.architecture ?? 'x64',
      cpu: request.cpu ?? null,
      memoryMb: request.memoryMb ?? null,
      diskMb: request.diskMb ?? null,
      network: request.network ?? 'outbound',
      timeoutSeconds: request.timeoutSeconds ?? null,
      persistenceRequired: Boolean(request.persistenceRequired),
      secretsRequired: Boolean(request.secretsRequired),
      repositorySourceRequired: Boolean(request.repositorySourceRequired),
      artifactsRequired: Boolean(request.artifactsRequired),
      concurrency: request.concurrency ?? 1,
      securityConstraints: request.securityConstraints ?? {},
    },
  };
}
