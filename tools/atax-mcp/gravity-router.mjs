/**
 * Pure Capacity Gravity Router, CI/CD Router (external CI before FMRL),
 * Compute Router, and Native-Unit Usage Normalization.
 */
import { getProviderManifest, resolveAccountCapabilities } from './provider-manifests.mjs';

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

  // Health & probe state checks
  const health = account.health || {};
  if (health.authVerified === false || health.state === 'auth_failed') {
    reasons.push('auth_verification_failed');
  } else if (health.state === 'unhealthy' || health.ok === false) {
    reasons.push('account_unhealthy');
  }

  const policy = account.policyConstraints || {};
  if (policy.blocked === true) {
    reasons.push('blocked_by_account_policy');
  }
  if (Array.isArray(policy.blockedCapabilities) && policy.blockedCapabilities.includes(capability)) {
    reasons.push(`capability_blocked_by_policy:${capability}`);
  }

  const usage = getEffectiveUsage(account, capability, manifest, nowMs);
  if (usage.health_state === 'unhealthy') {
    reasons.push('usage_health_unhealthy');
  }

  // Exhaustion / hard limit / concurrency checks
  if (usage.quota_remaining !== null && usage.quota_remaining <= 0) {
    reasons.push('quota_exhausted');
  }
  if (usage.hard_limit !== null && usage.quota_used !== null && usage.quota_used >= usage.hard_limit) {
    reasons.push('hard_limit_reached');
  }
  if (usage.concurrency_remaining !== null && usage.concurrency_remaining <= 0) {
    reasons.push('no_concurrency_remaining');
  }

  // Request-level constraints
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
 * Formula: eligible ? f(remaining_capacity, freshness, health, fit, policy, reliability) : 0
 */
export function computeCapabilityWeight(account, capability, eligibility, request = {}) {
  if (!eligibility || !eligibility.eligible) return 0;

  const usage = eligibility.usage;
  if (usage && usage.quota_remaining !== null && usage.quota_remaining <= 0) return 0;

  let capacityFactor;
  if (usage && usage.quota_remaining !== null && usage.quota_total && usage.quota_total > 0) {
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
  if (usage?.health_state === 'degraded') healthFactor = 0.5;
  const reliabilityFactor = 1 / (1 + Math.max(0, usage?.consecutive_errors || 0) * 0.5);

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

  const rawWeight =
    100 *
    capacityFactor *
    freshnessFactor *
    healthFactor *
    reliabilityFactor *
    (eligibility.fitScore || 1.0) *
    policyFactor;

  return Math.max(0, Number(rawWeight.toFixed(4)));
}

export function selectBestAccountForCapability(accounts = [], capability, request = {}, nowMs = Date.now()) {
  const candidates = (Array.isArray(accounts) ? accounts : []).map((account) => {
    const eligibility = evaluateCapabilityEligibility(account, capability, request, nowMs);
    const weight = computeCapabilityWeight(account, capability, eligibility, request);
    const manifest = getProviderManifest(account.provider);
    return {
      provider: account.provider,
      providerLabel: manifest?.label || account.provider,
      alias: account.alias,
      accountId: account.accountId ?? null,
      identity: account.identity ?? account.accountId ?? null,
      capability,
      eligible: eligibility.eligible,
      weight,
      fitScore: eligibility.fitScore,
      reasons: eligibility.reasons,
      reason: eligibility.eligible ? 'eligible' : eligibility.reasons.join('; '),
      remaining_native_quota: eligibility.usage?.quota_remaining ?? null,
      quota_total: eligibility.usage?.quota_total ?? null,
      quota_used: eligibility.usage?.quota_used ?? null,
      unit: eligibility.usage?.unit ?? manifest?.quota_unit ?? 'units',
      reset_at: eligibility.usage?.reset_at ?? null,
      confidence: eligibility.usage?.confidence ?? 'unavailable',
      health_state: eligibility.usage?.health_state ?? 'healthy',
      contract: eligibility.contract,
      usage: eligibility.usage,
    };
  });

  // Deterministic tie-break: higher weight, then fresh > stale > unavailable, then alphabetical provider/alias
  const rankConfidence = { fresh: 3, estimated_from_observed: 2, stale: 1, unavailable: 0, error: 0 };
  const sorted = [...candidates].sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    const confDiff = (rankConfidence[b.confidence] || 0) - (rankConfidence[a.confidence] || 0);
    if (confDiff !== 0) return confDiff;
    const provDiff = a.provider.localeCompare(b.provider);
    if (provDiff !== 0) return provDiff;
    return a.alias.localeCompare(b.alias);
  });

  const selected = sorted.find((c) => c.eligible && c.weight > 0) || null;
  if (selected) {
    selected.reason = `Selected highest eligible ${capability} weight (${selected.weight}) with ${selected.remaining_native_quota ?? 'unknown'} ${selected.unit} (${selected.confidence}).`;
  }

  return {
    capability,
    selected,
    candidates: sorted,
    evaluatedAt: new Date(nowMs).toISOString(),
  };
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
    const explicitResult = selectBestAccountForCapability(
      accounts,
      'ci_cd',
      { ...request, allowFmrl: false },
      nowMs
    );
    if (explicitResult.selected) {
      const sel = explicitResult.selected;
      const isFmrl = sel.provider === 'github' && visibility === 'private' && request.useFmrlForGithubPrivate !== false;
      return {
        tier: isFmrl ? 'D_FMRL_LAST_RESORT' : sel.provider === 'github' ? 'C_GITHUB_ACTIONS' : 'B_EXTERNAL_CI',
        execution_mode: isFmrl ? 'fmrl_disposable_public_bridge' : `${sel.provider}_native_or_integrated`,
        selected: sel,
        candidates: explicitResult.candidates,
        fmrl_used: isFmrl,
        reason: `Explicitly requested account ${sel.provider}:${sel.alias} selected (${sel.reason}).`,
        evaluatedAt,
      };
    }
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

  if (!request.forceFmrl && externalEval.selected && externalEval.selected.weight > 0) {
    const sel = externalEval.selected;
    const isMirrorMode = sel.provider === 'gitlab' && sel.contract?.external_repo_mode === 'lightweight_pull_mirror_project';
    return {
      tier: 'B_EXTERNAL_CI',
      execution_mode: isMirrorMode ? 'gitlab_premium_lightweight_pull_mirror_ci' : `${sel.provider}_ci`,
      selected: sel,
      candidates: externalEval.candidates,
      fmrl_used: false,
      reason: `Tier B selected: external CI ${sel.provider}:${sel.alias} evaluated ahead of FMRL (${sel.reason}).`,
      evaluatedAt,
    };
  }

  // Tier C: GitHub Actions directly when eligible & policy permits (public repos, or explicit direct private allowance)
  const githubAccounts = (Array.isArray(accounts) ? accounts : []).filter((a) => a.provider === 'github');
  const directGithubAllowed = visibility === 'public' || request.allowDirectPrivateGithubActions === true;
  let githubEval = { selected: null, candidates: [] };
  if (!request.forceFmrl && directGithubAllowed && githubAccounts.length > 0) {
    githubEval = selectBestAccountForCapability(
      githubAccounts,
      'ci_cd',
      { ...request, forbidDirectPrivateGithubActions: !request.allowDirectPrivateGithubActions },
      nowMs
    );
    if (githubEval.selected && githubEval.selected.weight > 0) {
      const sel = githubEval.selected;
      return {
        tier: 'C_GITHUB_ACTIONS',
        execution_mode: 'github_actions_direct',
        selected: sel,
        candidates: [...externalEval.candidates, ...githubEval.candidates],
        fmrl_used: false,
        reason: `Tier C selected: GitHub Actions ${sel.provider}:${sel.alias} (${visibility} repo, no eligible external CI preferred).`,
        evaluatedAt,
      };
    }
  }

  // Tier D: Disposable public FMRL-* GitHub repository as LAST RESORT
  if (visibility === 'private' || request.forceFmrl) {
    const fmrlEval = selectBestAccountForCapability(
      githubAccounts,
      'ci_cd',
      { ...request, allowFmrl: true, mode: 'fmrl' },
      nowMs
    );
    const allCandidates = [...externalEval.candidates, ...githubEval.candidates, ...fmrlEval.candidates];
    if (fmrlEval.selected && fmrlEval.selected.contract?.supports_fmrl_controller !== false) {
      return {
        tier: 'D_FMRL_LAST_RESORT',
        execution_mode: 'fmrl_disposable_public_bridge',
        selected: {
          ...fmrlEval.selected,
          capability: 'ci_cd',
          reason: `Tier D (LAST RESORT): no eligible external CI available; routing via disposable FMRL-* public bridge on GitHub ${fmrlEval.selected.alias} with mandatory 404 teardown verification.`,
        },
        candidates: allCandidates,
        fmrl_used: true,
        reason: 'Tier D (LAST RESORT) selected: no eligible Tier A/B/C CI candidate available.',
        evaluatedAt,
      };
    }
    return {
      tier: 'NONE_ELIGIBLE',
      execution_mode: 'blocked',
      selected: null,
      candidates: allCandidates,
      fmrl_used: false,
      reason: 'No eligible local, external CI, GitHub Actions, or FMRL controller account available.',
      evaluatedAt,
    };
  }

  return {
    tier: 'NONE_ELIGIBLE',
    execution_mode: 'blocked',
    selected: null,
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
