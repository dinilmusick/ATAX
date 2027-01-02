/**
 * Canonical ATAX Gravity ResourceSource Adapters & Runtime Helpers.
 *
 * Bridges ATAX provider/account inventories, usage telemetry, and Hydra shards
 * into normalized, secret-free `gravity.v1` ResourceDescriptors consumed by
 * `shared/gravity/atax-runtime.mjs`.
 *
 * Credentials are NEVER included in descriptors, routing decisions, or logs.
 * Provider adapters resolve credentials only after Gravity selects a resource.
 */

import {
  ATAX_GRAVITY_DOMAIN_BINDINGS,
  GRAVITY_DOMAINS,
  createAtaxGravityRuntime,
  getGlobalAtaxGravityRuntime,
} from '../../shared/gravity/atax-runtime.mjs';
import {
  GRAVITY_DATABASE_EDGE_LIMITS,
  GRAVITY_DOMAIN_PROFILE_IDS,
  isAtaxRemoteProvider,
  isDatabaseEdgeFunctionProvider,
  isForbiddenComputeProvider,
  isGeneralCiComputeProvider,
  isRepoHostCiProvider,
  isStorageOnlyProvider,
  normalizeGravityProviderKey,
} from '../../shared/gravity-policy.mjs';
import { getAccountUsage } from './resource-telemetry.mjs';
import { getProviderManifest } from './provider-manifests.mjs';
import {
  applyGravityFailoverState,
  classifyGravityFailure,
  defaultGravityFailoverState,
  recordGravityAccountOutcome,
} from './gravity-router.mjs';

const FORBIDDEN_SECRET_KEYS = /^(?:token|api_?key|secret|password|passwd|access_?key|private_?key|client_?secret|service_?role|authorization|cookie|credential|bearer|pat)$/i;

export function assertNoSecretsInDescriptor(descriptor) {
  if (!descriptor || typeof descriptor !== 'object') return descriptor;
  const check = (obj, path = '') => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      obj.forEach((item, i) => check(item, `${path}[${i}]`));
      return;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (FORBIDDEN_SECRET_KEYS.test(k) && v !== null && v !== undefined && String(v).trim() !== '') {
        throw new Error(`Security violation: forbidden secret field "${path}${k}" in Gravity resource descriptor`);
      }
      if (v && typeof v === 'object') check(v, `${path}${k}.`);
    }
  };
  check(descriptor);
  return descriptor;
}

function buildResourceId(domain, provider, alias, extra = null) {
  const base = `${domain}:${String(provider).toLowerCase()}:${String(alias).toUpperCase()}`;
  return extra ? `${base}:${String(extra)}` : base;
}

/**
 * Converts configured AI inference accounts into `ai_inference` ResourceDescriptors.
 * Strips all tokens/keys; preserves weights, quota headroom, cooldowns, and model specs.
 */
export function createInferenceResourceSource({
  id = 'atax-inference-accounts',
  accounts = [],
  providerEndpoints = {},
  requestedModel = null,
  nowMs = Date.now(),
} = {}) {
  return {
    id,
    domains: [GRAVITY_DOMAINS.AI_INFERENCE],
    discover: () => {
      const descriptors = [];
      for (const acc of Array.isArray(accounts) ? accounts : []) {
        const provider = String(acc.providerId || acc.provider || '').toLowerCase();
        const alias = String(acc.alias || acc.account_alias || acc.account || acc.id || '').toUpperCase();
        if (!provider || !alias || acc.enabled === false) continue;
        if (isForbiddenComputeProvider(provider)) continue;

        const manifest = getProviderManifest(provider);
        const caps = Array.isArray(acc.capabilities)
          ? acc.capabilities
          : Array.isArray(manifest?.capabilities)
            ? manifest.capabilities
            : [];
        if (caps.length > 0 && !caps.includes('inference') && !caps.includes('ai_inference')) {
          continue;
        }

        const endpoint = providerEndpoints[provider] || {};
        const stats = getAccountUsage(provider, alias);
        const inCooldown = stats.cooldownUntil > nowMs;
        const remaining =
          typeof acc.remainingFraction === 'number' && Number.isFinite(acc.remainingFraction)
            ? Math.min(1, Math.max(0.05, acc.remainingFraction))
            : stats.remainingFraction !== null
              ? Math.max(0.05, stats.remainingFraction)
              : 1;
        const baseWeight =
          typeof acc.weight === 'number' && Number.isFinite(acc.weight) && acc.weight > 0
            ? acc.weight
            : 1;
        const usageSpread = 1 / (1 + stats.totalCalls * 0.25);
        const errorPenalty = 1 / (1 + stats.consecutiveErrors);
        const preferenceScore = Math.min(1, Math.max(0.01, baseWeight * remaining * usageSpread * errorPenalty));

        const healthState = inCooldown
          ? 'unhealthy'
          : stats.consecutiveErrors >= 2
            ? 'degraded'
            : 'healthy';

        descriptors.push(assertNoSecretsInDescriptor({
          id: buildResourceId('ai_inference', provider, alias),
          domain: GRAVITY_DOMAINS.AI_INFERENCE,
          provider,
          account: alias,
          health: {
            state: healthState,
            cooldownUntil: inCooldown ? new Date(stats.cooldownUntil).toISOString() : null,
            errorRate: stats.totalCalls > 0 ? stats.failedCalls / stats.totalCalls : 0,
            consecutiveFailures: stats.consecutiveErrors,
            lastCheckedAt: new Date(nowMs).toISOString(),
          },
          load: { active: 0, recentDispatches: stats.totalCalls },
          quota: {
            total: 1000,
            used: Math.round((1 - remaining) * 1000),
            remaining: Math.round(remaining * 1000),
            unit: 'ratio_millis',
            activeConcurrency: Math.min(49, stats.totalCalls),
            maxConcurrency: 50,
          },
          cost: {
            tier: endpoint.isFreeTier === false ? 'paid' : 'free',
            freeTierRemaining: endpoint.isFreeTier === false ? 0 : Math.round(remaining * 1000),
          },
          specs: {
            model: requestedModel || endpoint.defaultModel || null,
            contextWindow: endpoint.contextWindow || 131072,
            modalities: endpoint.modalities || ['text'],
            streaming: endpoint.streaming !== false,
            toolCalling: endpoint.toolCalling !== false,
            structuredOutput: endpoint.structuredOutput !== false,
            tokensPerSecond: endpoint.tokensPerSecond || 80,
          },
          preference: preferenceScore,
          tags: [endpoint.isFreeTier === false ? 'paid' : 'free'],
          metadata: {
            providerId: provider,
            alias,
            baseWeight,
            totalCalls: stats.totalCalls,
            successfulCalls: stats.successfulCalls,
            failedCalls: stats.failedCalls,
          },
        }));
      }
      return descriptors;
    },
  };
}

/**
 * Converts unified/compute accounts into `compute` (Ferna) or `hosting` (Terra)
 * ResourceDescriptors with zero credential exposure.
 */
export function createAccountPoolResourceSource({
  id = 'atax-account-pool',
  domain = GRAVITY_DOMAINS.COMPUTE,
  accounts = [],
  capability = 'compute',
  nowMs = Date.now(),
} = {}) {
  return {
    id,
    domains: [domain],
    discover: () => {
      const descriptors = [];
      for (const acc of Array.isArray(accounts) ? accounts : []) {
        const provider = String(acc.providerId || acc.provider || '').toLowerCase();
        const alias = String(acc.alias || acc.account_alias || acc.account || acc.id || '').toUpperCase();
        if (!provider || !alias || acc.enabled === false) continue;
        if (isForbiddenComputeProvider(provider)) continue;

        const manifest = getProviderManifest(provider);
        const caps = Array.isArray(acc.capabilities)
          ? acc.capabilities
          : Array.isArray(manifest?.capabilities)
            ? manifest.capabilities
            : [];

        if (capability === 'cloud_shell' && !caps.includes('cloud_shell') && !caps.includes('interactive_shell') && provider !== 'google_cloud' && provider !== 'daytona') {
          continue;
        }
        if (capability === 'compute' && !caps.includes('compute') && !caps.includes('containers') && !caps.includes('sandbox')) {
          continue;
        }
        if (capability === 'functions' && !caps.includes('functions') && !caps.includes('edge_functions') && !caps.includes('serverless')) {
          continue;
        }
        if (capability === 'ci_cd' && !caps.includes('ci_cd')) {
          continue;
        }

        const stats = getAccountUsage(provider, alias);
        const inCooldown = stats.cooldownUntil > nowMs;

        const snap = acc.usageSnapshots?.[capability] || acc.usage || null;
        const quotaTotal =
          typeof snap?.quota_total === 'number' && Number.isFinite(snap.quota_total)
            ? snap.quota_total
            : typeof manifest?.capability_contracts?.[capability]?.default_monthly_quota === 'number'
              ? manifest.capability_contracts[capability].default_monthly_quota
              : 1000;
        const quotaUsed =
          typeof snap?.quota_used === 'number' && Number.isFinite(snap.quota_used)
            ? snap.quota_used
            : 0;
        const isExhausted =
          typeof snap?.quota_total === 'number' &&
          snap.quota_total > 0 &&
          typeof snap?.quota_remaining === 'number' &&
          snap.quota_remaining <= 0;
        if (isExhausted) continue;
        const quotaRemaining =
          typeof snap?.quota_remaining === 'number' && Number.isFinite(snap.quota_remaining)
            ? snap.quota_remaining
            : Math.max(0, quotaTotal - quotaUsed);

        const baseWeight =
          typeof acc.weight === 'number' && Number.isFinite(acc.weight) && acc.weight > 0
            ? acc.weight
            : 1;
        const remFrac =
          typeof acc.remainingFraction === 'number' && Number.isFinite(acc.remainingFraction)
            ? Math.min(1, Math.max(0.05, acc.remainingFraction))
            : quotaTotal > 0
              ? Math.max(0.05, quotaRemaining / quotaTotal)
              : 1;
        const usageSpread = 1 / (1 + stats.totalCalls * 0.25);
        const errorPenalty = 1 / (1 + stats.consecutiveErrors);

        const effectiveServiceTier =
          manifest?.service_tier ||
          (provider === 'local_daemon'
            ? 'local_compute'
            : (provider === 'google_cloud' || provider === 'oracle_cloud')
              ? 'scarce_interactive_cloud'
              : null);
        const isFree =
          effectiveServiceTier === 'abundant_serverless' ||
          effectiveServiceTier === 'cloud_sandbox' ||
          effectiveServiceTier === 'local_compute' ||
          true;

        const isLowResourceEdge =
          provider === 'supabase' ||
          provider === 'supabase_edge_functions' ||
          provider === 'neon' ||
          provider === 'neon_edge_compute' ||
          provider === 'firebase' ||
          provider === 'firebase_functions' ||
          provider === 'turso' ||
          provider === 'turso_edge';

        const runtimes =
          manifest?.compute_runtime_environments ||
          (provider === 'render'
            ? ['node', 'python', 'go', 'docker']
            : provider === 'fly'
              ? ['docker', 'microvm', 'node']
              : ['linux', 'docker']);

        const specs =
          domain === GRAVITY_DOMAINS.HOSTING
            ? {
                runtimes,
                customDomain: provider !== 'e2b',
                edge: isLowResourceEdge || provider === 'cloudflare' || provider === 'deno',
              }
            : {
                platforms: ['linux'],
                architectures: ['x64', 'arm64'],
                cpuCores: isLowResourceEdge ? 1 : provider === 'daytona' ? 4 : 2,
                memoryGb: isLowResourceEdge ? 0.5 : provider === 'daytona' ? 8 : 4,
                ephemeral: true,
                gpu: false,
                ...(manifest?.service_tier ? { scarcityTier: manifest.service_tier } : {}),
              };

        descriptors.push(assertNoSecretsInDescriptor({
          id: buildResourceId(domain, provider, alias),
          domain,
          provider,
          account: alias,
          capabilities: caps,
          health: {
            state: inCooldown ? 'unhealthy' : stats.consecutiveErrors >= 2 ? 'degraded' : 'healthy',
            cooldownUntil: inCooldown ? new Date(stats.cooldownUntil).toISOString() : null,
            consecutiveFailures: stats.consecutiveErrors,
            lastCheckedAt: snap?.observed_at || new Date(nowMs).toISOString(),
          },
          load: { active: 0, recentDispatches: stats.totalCalls },
          quota: {
            total: quotaTotal,
            used: quotaUsed,
            remaining: quotaRemaining,
            unit: snap?.unit || manifest?.capability_contracts?.[capability]?.quota_unit || manifest?.quota_unit || (capability === 'cloud_shell' ? 'hours_per_week' : 'units'),
            resetAt: snap?.reset_at || null,
          },
          tier:
            effectiveServiceTier === 'abundant_serverless'
              ? 'free'
              : (effectiveServiceTier === 'cloud_sandbox' || provider === 'daytona')
                ? 'included'
                : effectiveServiceTier === 'scarce_interactive_cloud'
                  ? 'low'
                  : effectiveServiceTier === 'local_compute'
                    ? 'scarce'
                    : isFree ? 'free' : 'standard',
          cost: {
            freeTierRemaining: isFree ? quotaRemaining : 0,
          },
          specs,
          preference: Math.min(1, Math.max(0.01, baseWeight * remFrac * usageSpread * errorPenalty)),
          tags: [
            ...(isLowResourceEdge ? ['low_resource_edge_fallback'] : []),
            ...(effectiveServiceTier ? [effectiveServiceTier] : []),
          ],
          metadata: {
            providerId: provider,
            alias,
            serviceTier: effectiveServiceTier,
            quotaRemaining,
            capability,
            unit: snap?.unit || manifest?.capability_contracts?.[capability]?.quota_unit || manifest?.quota_unit || (capability === 'cloud_shell' ? 'hours_per_week' : 'units'),
            totalCalls: stats.totalCalls,
            consecutiveErrors: stats.consecutiveErrors,
          },
        }));
      }
      return descriptors;
    },
  };
}

/**
 * Convenience helper to route a Ferna Furnace / compute request strictly
 * through the canonical Gravity Engine runtime (`shared/gravity/atax-runtime.mjs`).
 */
export async function routeFernaComputeViaGravity(accounts = [], request = {}, nowMs = Date.now()) {
  const capability = request.capability || 'compute';
  const runtime = createAtaxGravityRuntime();
  runtime.discovery.registerSource(
    createAccountPoolResourceSource({
      id: 'atax-ferna-compute-source',
      domain: GRAVITY_DOMAINS.COMPUTE,
      accounts,
      capability,
      nowMs,
    }),
  );

  const buildGravityRequest = (cap) => ({
    requirements: {
      ...(request.platform ? { platform: request.platform } : {}),
      ...(request.arch ? { arch: request.arch } : {}),
      ...(typeof request.cpu === 'number' ? { minCpuCores: request.cpu } : {}),
      ...(typeof request.memoryMb === 'number' ? { minMemoryGb: request.memoryMb / 1024 } : {}),
      ...(request.gpuRequired === true ? { gpuRequired: true } : {}),
      ...(request.requiresLocalOnly === true ? { requiredProviders: ['local_daemon'] } : {}),
      isGeneralTechneCompute: request.isGeneralTechneCompute === true,
      furnaceContext: request.isGeneralTechneCompute !== true,
      capability: cap,
    },
    ...(request.explicitAccount
      ? {
          pin: {
            provider: String(request.explicitAccount.provider || '').toLowerCase(),
            account: String(request.explicitAccount.alias || '').toUpperCase(),
          },
        }
      : request.requiresLocalOnly === true
        ? { pin: { provider: 'local_daemon' } }
        : {}),
  });

  let decision = await runtime.route('ferna_furnace', buildGravityRequest(capability), { nowMs });
  let lowResourceEdgeFallbackUsed = false;

  if (
    decision.status !== 'routed' &&
    capability === 'compute' &&
    request.allowLowResourceEdgeFallback !== false &&
    !request.gpuRequired &&
    !request.requiresLocalOnly
  ) {
    const edgeRuntime = createAtaxGravityRuntime();
    edgeRuntime.discovery.registerSource(
      createAccountPoolResourceSource({
        id: 'atax-ferna-edge-fallback-source',
        domain: GRAVITY_DOMAINS.COMPUTE,
        accounts,
        capability: 'functions',
        nowMs,
      }),
    );
    const edgeDecision = await edgeRuntime.route('ferna_furnace', buildGravityRequest('functions'), { nowMs });
    if (edgeDecision.status === 'routed') {
      decision = edgeDecision;
      lowResourceEdgeFallbackUsed = true;
    }
  }

  const selectedRes = decision.selected?.resource || null;
  return {
    engine: 'gravity',
    contractVersion: runtime.contractVersion,
    gravityContractVersion: runtime.contractVersion,
    profileId: 'ferna.furnace.v1',
    gravityProfileId: 'ferna.furnace.v1',
    capability,
    status: decision.status,
    lowResourceEdgeFallbackUsed,
    selected: selectedRes
      ? {
          resourceId: selectedRes.id,
          provider: selectedRes.provider,
          alias: selectedRes.account,
          capability,
          eligible: true,
          weight: Number((decision.selected.gravityScore * 100).toFixed(2)),
          remaining_native_quota: selectedRes.metadata?.quotaRemaining ?? selectedRes.quota?.remaining ?? null,
          unit: selectedRes.metadata?.unit || selectedRes.quota?.unit || 'units',
          reset_at: selectedRes.quota?.resetAt || null,
          service_tier: selectedRes.metadata?.serviceTier || null,
          reason: lowResourceEdgeFallbackUsed
            ? `Gravity ferna.furnace.v1 selected low-resource database edge fallback ${selectedRes.provider}:${selectedRes.account}.`
            : `Gravity ferna.furnace.v1 selected ${selectedRes.provider}:${selectedRes.account} (score ${decision.selected.gravityScore.toFixed(3)}).`,
        }
      : null,
    candidates: (decision.rankedCandidates || []).map((rc) => ({
      resourceId: rc.resource.id,
      provider: rc.resource.provider,
      alias: rc.resource.account,
      eligible: true,
      weight: Number((rc.gravityScore * 100).toFixed(2)),
      remaining_native_quota: rc.resource.metadata?.quotaRemaining ?? rc.resource.quota?.remaining ?? null,
      unit: rc.resource.metadata?.unit || rc.resource.quota?.unit || 'units',
      service_tier: rc.resource.metadata?.serviceTier || null,
    })),
    excludedCandidates: decision.excludedCandidates || [],
    reason: decision.reason || null,
    evaluatedAt: new Date(nowMs).toISOString(),
  };
}

/**
 * Routes any canonical ATAX capability (inference, deploy/hosting, storage/repository,
 * compute/containers/functions/cloud_shell/ci_cd) through the canonical Gravity Engine
 * runtime (\`shared/gravity/atax-runtime.mjs\`), returning an ordered failover chain
 * and sanitized ineligible reasons without exposing credentials.
 */
export async function routeCapabilityViaGravity(accounts = [], capability = 'compute', request = {}, nowMs = Date.now()) {
  const cap = String(capability || 'compute').trim().toLowerCase();
  const domainKey =
    cap === 'inference' || cap === 'ai_inference'
      ? 'neura_inference'
      : cap === 'deploy' || cap === 'hosting' || cap === 'burrow'
        ? 'terra_burrow'
        : cap === 'storage' || cap === 'repository' || cap === 'backup'
          ? 'hydra_storage'
          : 'ferna_furnace';
  const gravityDomain =
    domainKey === 'neura_inference'
      ? GRAVITY_DOMAINS.AI_INFERENCE
      : domainKey === 'terra_burrow'
        ? GRAVITY_DOMAINS.HOSTING
        : domainKey === 'hydra_storage'
          ? GRAVITY_DOMAINS.STORAGE
          : GRAVITY_DOMAINS.COMPUTE;

  let filtered = Array.isArray(accounts) ? accounts : [];
  if (request.provider) {
    const targetProv = String(request.provider).trim().toLowerCase();
    filtered = filtered.filter((a) => String(a.providerId || a.provider || '').toLowerCase() === targetProv);
  }
  if (Array.isArray(request.allowedProviders) && request.allowedProviders.length > 0) {
    const allowed = new Set(request.allowedProviders.map((p) => String(p).trim().toLowerCase()));
    filtered = filtered.filter((a) => allowed.has(String(a.providerId || a.provider || '').toLowerCase()));
  }

  const runtime = createAtaxGravityRuntime();
  if (domainKey === 'neura_inference') {
    runtime.discovery.registerSource(
      createInferenceResourceSource({
        id: 'atax-capability-inference-source',
        accounts: filtered,
        nowMs,
      }),
    );
  } else {
    runtime.discovery.registerSource(
      createAccountPoolResourceSource({
        id: `atax-capability-${cap}-source`,
        domain: gravityDomain,
        accounts: filtered,
        capability: cap,
        nowMs,
      }),
    );
  }

  const gravityReq = {
    requirements: {
      capability: cap,
      ...(Array.isArray(request.preferredProviders) && request.preferredProviders.length > 0
        ? { preferredProviders: request.preferredProviders }
        : {}),
      ...(domainKey === 'ferna_furnace' ? { furnaceContext: true } : {}),
    },
    ...(request.explicitAccount
      ? {
          pin: {
            provider: String(request.explicitAccount.provider || '').toLowerCase(),
            account: String(request.explicitAccount.alias || '').toUpperCase(),
          },
        }
      : {}),
  };

  const decision = await runtime.route(domainKey, gravityReq, { nowMs });
  const toCandidate = (rc) => {
    const res = rc.resource;
    const manifest = getProviderManifest(res.provider);
    return {
      resourceId: res.id,
      provider: res.provider,
      providerLabel: manifest?.display_name || res.provider,
      alias: res.account,
      identity: res.metadata?.identity ?? null,
      capability: cap,
      eligible: true,
      remaining_native_quota: res.metadata?.quotaRemaining ?? res.quota?.remaining ?? null,
      quota_total: res.quota?.total ?? null,
      quota_used: res.quota?.used ?? null,
      unit: res.metadata?.unit || res.quota?.unit || 'units',
      reset_at: res.quota?.resetAt || null,
      confidence: res.metadata?.confidence || 'observed',
      health_state: res.health?.state || 'healthy',
      weight: Number((rc.gravityScore * 100).toFixed(2)),
      reason: `Gravity ${domainKey} selected ${res.provider}:${res.account} (score ${rc.gravityScore.toFixed(3)}).`,
    };
  };

  const failoverChain = (decision.rankedCandidates || []).map(toCandidate);
  return {
    engine: 'gravity',
    contractVersion: runtime.contractVersion,
    domainKey,
    capability: cap,
    operationClass: request.operationClass || 'operate',
    affinityHit: null,
    selected: decision.selected ? toCandidate(decision.selected) : null,
    failoverChain,
    ineligibleAccounts: (decision.excludedCandidates || []).map((ex) => ({
      provider: ex.resource?.provider || null,
      alias: ex.resource?.account || null,
      reasons: ex.reasons || [ex.reason || 'excluded_by_gravity'],
      remaining_native_quota: ex.resource?.quota?.remaining ?? null,
      unit: ex.resource?.quota?.unit || 'units',
    })),
    evaluatedAt: new Date(nowMs).toISOString(),
  };
}

const PERSISTENT_HOSTING_PROVIDERS = new Set([
  'cloudflare_workers',
  'cloudflare_pages',
  'cloudflare',
  'vercel',
  'railway',
  'fly_io',
  'fly',
  'render',
  'deno_deploy',
  'cloud_run',
  'snapdeploy',
]);

const PERSISTENT_HOSTING_ONLY_PROVIDERS = new Set([
  'vercel',
  'cloudflare_pages',
  'render',
  'railway',
]);

const DEFAULT_HEARTBEAT_STALE_SECONDS = 90;

/**
 * Normalizes Vault/provider accounts, live ATAX Remote workers, and peer ATAX
 * deployments into ONE canonical secret-free Gravity ResourceSource catalogue.
 *
 * Consumer profiles (Ferna Furnace, Terra Burrow persistent hosting, Terra
 * transient CLI/backend, Techne workflow nodes, Hydra sync, Neura inference)
 * query this same pool with their own workload requirements.
 */
export function createUnifiedComputePoolResourceSource({
  id = 'atax-unified-compute-pool',
  domain = GRAVITY_DOMAINS.COMPUTE,
  accounts = [],
  remoteWorkers = [],
  localWorkers = [],
  deployments = [],
  originDeploymentId = null,
  capability = 'compute',
  heartbeatStaleSeconds = DEFAULT_HEARTBEAT_STALE_SECONDS,
  nowMs = Date.now(),
} = {}) {
  const targetDomain = domain || GRAVITY_DOMAINS.COMPUTE;
  return {
    id,
    domains: [targetDomain],
    discover: () => {
      const descriptors = [];

      // 1. Live ATAX Remote workers (preferred general compute through Gravity when healthy & available)
      const allRemoteWorkers = [
        ...(Array.isArray(remoteWorkers) ? remoteWorkers : []),
        ...(Array.isArray(localWorkers) ? localWorkers : []),
      ];
      for (const rawWorker of allRemoteWorkers) {
        const workerId = String(rawWorker.workerId || rawWorker.worker_id || rawWorker.id || '').trim();
        if (!workerId) continue;

        const provider = 'atax_remote';
        const availabilityState = String(rawWorker.availabilityState || rawWorker.availability_state || rawWorker.status || 'available').toLowerCase();
        const lastHb = rawWorker.lastHeartbeatAt || rawWorker.last_heartbeat_at || rawWorker.last_seen_at || null;
        const hbMs = lastHb ? Date.parse(lastHb) : nowMs;
        const hbAgeSec = Number.isFinite(hbMs) ? Math.max(0, (nowMs - hbMs) / 1000) : Infinity;
        const isStale = hbAgeSec > heartbeatStaleSeconds;
        const isDrainingOrSuspended =
          availabilityState === 'offline' ||
          availabilityState === 'draining' ||
          availabilityState === 'suspended' ||
          availabilityState === 'paused' ||
          rawWorker.enabled === false ||
          rawWorker.backgroundRestricted === true ||
          rawWorker.background_restricted === true;

        const maxConcurrency = Math.max(1, Number(rawWorker.maxConcurrency ?? rawWorker.max_concurrency ?? 2));
        const activeInvocations = Math.max(0, Number(rawWorker.activeInvocations ?? rawWorker.active_invocations ?? 0));
        const remainingConcurrency = Math.max(0, maxConcurrency - activeInvocations);

        const healthState = (isStale || isDrainingOrSuspended)
          ? 'unhealthy'
          : availabilityState === 'degraded'
            ? 'degraded'
            : 'healthy';

        const platform = String(rawWorker.platform || rawWorker.os || 'linux').toLowerCase();
        const arch = String(rawWorker.arch || rawWorker.architecture || 'x64').toLowerCase();
        const caps = Array.isArray(rawWorker.capabilities) && rawWorker.capabilities.length > 0
          ? rawWorker.capabilities
          : ['compute', 'shell', 'git', 'workflow_node', 'hydra_sync'];

        const loadRatio = maxConcurrency > 0 ? activeInvocations / maxConcurrency : 1;
        const preferenceScore = healthState === 'healthy' && remainingConcurrency > 0
          ? Math.max(0.85, Math.min(0.99, 0.98 - loadRatio * 0.1))
          : 0.01;

        descriptors.push(assertNoSecretsInDescriptor({
          id: buildResourceId(targetDomain, provider, workerId),
          domain: targetDomain,
          provider,
          account: String(rawWorker.ownerId || rawWorker.owner_subject || workerId).toUpperCase(),
          capabilities: caps,
          health: {
            state: healthState,
            lastCheckedAt: lastHb || new Date(nowMs).toISOString(),
            stale: isStale,
            reason: isStale
              ? 'heartbeat_stale'
              : isDrainingOrSuspended
                ? `worker_${availabilityState}`
                : null,
          },
          load: {
            active: activeInvocations,
            recentDispatches: activeInvocations,
          },
          quota: {
            total: maxConcurrency,
            used: activeInvocations,
            remaining: remainingConcurrency,
            unit: 'concurrent_slots',
            activeConcurrency: activeInvocations,
            maxConcurrency,
          },
          tier: 'free',
          cost: {
            tier: 'free',
            freeTierRemaining: remainingConcurrency,
          },
          specs: targetDomain === GRAVITY_DOMAINS.HOSTING
            ? {
                runtimes: [String(rawWorker.runtime || 'node'), 'linux', 'docker'],
                customDomain: false,
                edge: false,
                persistence: (rawWorker.persistentHosting === true || caps.includes('persistent_hosting')) ? 'persistent' : 'ephemeral',
                executionClass: 'atax_remote',
                targetClass: rawWorker.targetClass || rawWorker.target_class || 'remote_device',
                workerId,
              }
            : {
                platforms: [platform, 'linux'],
                architectures: [arch, 'x64', 'arm64'],
                cpuCores: Number(rawWorker.cpuCores ?? rawWorker.cpu_cores ?? 4),
                memoryGb: Number(rawWorker.memoryGb ?? rawWorker.memory_gb ?? 8),
                ephemeral: false,
                persistence: 'persistent_worker',
                persistentHostingOnly: false,
                gpu: Boolean(rawWorker.gpu),
                executionClass: 'atax_remote',
                targetClass: rawWorker.targetClass || rawWorker.target_class || 'remote_device',
                workerId,
              },
          preference: preferenceScore,
          tags: ['atax_remote', 'preferred_general_compute', platform],
          metadata: {
            providerId: provider,
            workerId,
            alias: workerId.toUpperCase(),
            ownerSubject: rawWorker.ownerId || rawWorker.owner_subject || null,
            availabilityState,
            targetClass: rawWorker.targetClass || rawWorker.target_class || 'remote_device',
            runtime: rawWorker.runtime || 'node',
            maxPayloadBytes: Number(rawWorker.maxPayloadBytes ?? rawWorker.max_payload_bytes ?? 32768),
            supportsSubWorkflows: Boolean(rawWorker.supportsSubWorkflows ?? rawWorker.supports_sub_workflows ?? false),
            heartbeatAgeSeconds: Number.isFinite(hbAgeSec) ? Math.round(hbAgeSec) : null,
          },
        }));
      }

      // 2. Registered ATAX deployment replicas (both originating and peer Cloudflare Workers are eligible bounded cloud-remote workers).
      const normalizedOriginId = String(originDeploymentId || '').trim();
      for (const dep of Array.isArray(deployments) ? deployments : []) {
        const depId = String(dep.workerId || dep.worker_id || dep.id || dep.scriptId || '').trim();
        if (!depId) continue;
        const provider = normalizeGravityProviderKey(dep.provider || 'cloudflare_workers');
        if (isForbiddenComputeProvider(provider)) continue;

        const healthState = dep.healthy === false || dep.status === 'offline' ? 'unhealthy' : 'healthy';
        const maxConcurrency = Math.max(1, Number(dep.maxConcurrency ?? dep.metadata?.max_concurrency ?? 8));
        const active = Math.max(0, Number(dep.activeInvocations ?? dep.active_invocations ?? 0));
        const isOriginDeployment = Boolean(normalizedOriginId && depId === normalizedOriginId);

        descriptors.push(assertNoSecretsInDescriptor({
          id: buildResourceId(targetDomain, provider, depId),
          domain: targetDomain,
          provider,
          account: String(dep.account || dep.alias || depId).toUpperCase(),
          capabilities: Array.isArray(dep.capabilities) ? dep.capabilities : ['hosting', 'bounded_workflow_node', 'atax_capability_endpoint', 'http'],
          health: {
            state: healthState,
            lastCheckedAt: dep.lastCheckedAt || dep.last_heartbeat_at || new Date(nowMs).toISOString(),
          },
          load: { active, recentDispatches: active },
          quota: {
            total: maxConcurrency,
            used: active,
            remaining: Math.max(0, maxConcurrency - active),
            unit: 'concurrent_slots',
            activeConcurrency: active,
            maxConcurrency,
          },
          tier: 'free',
          cost: { tier: 'free', freeTierRemaining: 1000 },
          specs: targetDomain === GRAVITY_DOMAINS.HOSTING
            ? {
                runtimes: ['cloudflare_worker', 'node', 'edge'],
                customDomain: true,
                edge: true,
                persistence: 'persistent',
                executionClass: 'persistent_hosting',
                targetClass: dep.targetClass || 'cloud_remote',
                workerId: depId,
              }
            : {
                platforms: ['linux', 'edge'],
                architectures: ['x64', 'arm64'],
                cpuCores: 1,
                memoryGb: 0.5,
                ephemeral: true,
                persistence: 'ephemeral',
                persistentHostingOnly: false,
                boundedWorkflowOnly: true,
                maxDurationSeconds: 25,
                executionClass: 'cloud_remote',
                targetClass: dep.targetClass || 'cloud_remote',
                workerId: depId,
              },
          preference: targetDomain === GRAVITY_DOMAINS.HOSTING ? 0.92 : (isOriginDeployment && active < maxConcurrency ? 0.94 : 0.91),
          tags: ['atax_deployment', 'cloud_remote', 'bounded_compute'],
          metadata: {
            providerId: provider,
            workerId: depId,
            alias: String(dep.account || dep.alias || depId).toUpperCase(),
            appUrl: dep.appUrl || dep.app_url || dep.endpointUrl || null,
            targetClass: dep.targetClass || (targetDomain === GRAVITY_DOMAINS.HOSTING ? 'persistent_hosting' : 'cloud_remote'),
          },
        }));
      }

      // 3. Vault/provider accounts (non-repo CI, cloud sandboxes, persistent hosting, database edge, etc.)
      for (const acc of Array.isArray(accounts) ? accounts : []) {
        const providerRaw = String(acc.providerId || acc.provider || '').toLowerCase();
        const provider = normalizeGravityProviderKey(providerRaw);
        const alias = String(acc.alias || acc.account_alias || acc.account || acc.id || '').toUpperCase();
        if (!provider || !alias || acc.enabled === false) continue;
        // Categorically exclude Codespaces from even entering the pool (Gravity also hard-excludes at final eligibility)
        if (isForbiddenComputeProvider(provider)) continue;
        // Object-storage-only providers never enter the compute/hosting pool
        if (isStorageOnlyProvider(provider)) continue;

        const manifest = getProviderManifest(providerRaw) || getProviderManifest(provider);
        const caps = Array.isArray(acc.capabilities)
          ? acc.capabilities
          : Array.isArray(manifest?.capabilities)
            ? manifest.capabilities
            : [];

        const isNonRepoCi = isGeneralCiComputeProvider(provider);
        const isRepoCi = isRepoHostCiProvider(provider);
        const isDbEdge = isDatabaseEdgeFunctionProvider(provider);
        const isPersistentHost = PERSISTENT_HOSTING_PROVIDERS.has(provider) || caps.includes('deploy') || caps.includes('hosting');
        const isPersistentOnly = PERSISTENT_HOSTING_ONLY_PROVIDERS.has(provider) && !caps.includes('compute') && !caps.includes('sandbox');

        // Keep descriptors aligned with domain semantics
        if (targetDomain === GRAVITY_DOMAINS.HOSTING && !isPersistentHost && !isDbEdge && !isAtaxRemoteProvider(provider) && !caps.includes('containers') && !caps.includes('sandbox')) {
          continue;
        }

        const stats = getAccountUsage(provider, alias);
        const inCooldown = stats.cooldownUntil > nowMs;
        const snap = acc.usageSnapshots?.[capability] || acc.usageSnapshots?.ci_cd || acc.usageSnapshots?.compute || acc.usage || null;
        const quotaTotal = typeof snap?.quota_total === 'number' && Number.isFinite(snap.quota_total) ? snap.quota_total : 1000;
        const quotaUsed = typeof snap?.quota_used === 'number' && Number.isFinite(snap.quota_used) ? snap.quota_used : 0;
        const quotaRemaining = typeof snap?.quota_remaining === 'number' && Number.isFinite(snap.quota_remaining)
          ? snap.quota_remaining
          : Math.max(0, quotaTotal - quotaUsed);

        if (quotaTotal > 0 && quotaRemaining <= 0) continue;

        const healthState =
          acc.health?.ok === false || acc.health?.state === 'unhealthy' || inCooldown
            ? 'unhealthy'
            : stats.consecutiveErrors >= 2 || acc.health?.state === 'degraded'
              ? 'degraded'
              : 'healthy';

        const baseWeight = typeof acc.weight === 'number' && Number.isFinite(acc.weight) && acc.weight > 0 ? acc.weight : 1;
        const remFrac = quotaTotal > 0 ? Math.max(0.05, quotaRemaining / quotaTotal) : 1;
        const usageSpread = 1 / (1 + stats.totalCalls * 0.25);
        const errorPenalty = 1 / (1 + stats.consecutiveErrors);

        let roleBoost = 0.72;
        if (targetDomain === GRAVITY_DOMAINS.HOSTING && isPersistentHost) roleBoost = 0.9;
        else if (isAtaxRemoteProvider(provider)) roleBoost = 0.96;
        else if (isNonRepoCi) roleBoost = 0.8;
        else if (isDbEdge) roleBoost = 0.25;

        const executionClass = isAtaxRemoteProvider(provider)
          ? 'atax_remote'
          : isNonRepoCi
            ? 'non_repo_ci'
            : isRepoCi
              ? 'repo_host_ci'
              : isDbEdge
                ? 'database_edge_function'
                : isPersistentHost && targetDomain === GRAVITY_DOMAINS.HOSTING
                  ? 'persistent_hosting'
                  : 'cloud_sandbox';

        const targetClass = isAtaxRemoteProvider(provider)
          ? 'remote_device'
          : isNonRepoCi
            ? 'non_repo_ci'
            : targetDomain === GRAVITY_DOMAINS.HOSTING
              ? 'persistent_hosting'
              : 'cloud_sandbox';

        descriptors.push(assertNoSecretsInDescriptor({
          id: buildResourceId(targetDomain, provider, alias),
          domain: targetDomain,
          provider,
          account: alias,
          capabilities: caps.length > 0 ? caps : [executionClass],
          health: {
            state: healthState,
            cooldownUntil: inCooldown ? new Date(stats.cooldownUntil).toISOString() : null,
            consecutiveFailures: stats.consecutiveErrors,
            lastCheckedAt: snap?.observed_at || new Date(nowMs).toISOString(),
          },
          load: { active: 0, recentDispatches: stats.totalCalls },
          quota: {
            total: quotaTotal,
            used: quotaUsed,
            remaining: quotaRemaining,
            unit: snap?.unit || manifest?.quota_unit || 'units',
            resetAt: snap?.reset_at || null,
            maxConcurrency: Number(acc.maxConcurrency ?? 4),
            activeConcurrency: Number(acc.activeConcurrency ?? 0),
          },
          tier: isDbEdge ? 'low' : 'free',
          cost: { tier: 'free', freeTierRemaining: quotaRemaining },
          specs: targetDomain === GRAVITY_DOMAINS.HOSTING
            ? {
                runtimes: manifest?.compute_runtime_environments || ['node', 'docker', 'edge'],
                customDomain: provider !== 'e2b',
                edge: isDbEdge || provider === 'cloudflare' || provider === 'cloudflare_workers' || provider === 'deno_deploy',
                persistence: isPersistentHost ? 'persistent' : 'ephemeral',
                persistentHostingOnly: isPersistentOnly,
                executionClass,
                targetClass,
              }
            : {
                platforms: ['linux'],
                architectures: ['x64', 'arm64'],
                cpuCores: isDbEdge ? 1 : provider === 'daytona' ? 4 : 2,
                memoryGb: isDbEdge ? 0.5 : provider === 'daytona' ? 8 : 4,
                ephemeral: !isPersistentOnly,
                persistence: isPersistentOnly ? 'persistent' : 'ephemeral',
                persistentHostingOnly: isPersistentOnly,
                gpu: Boolean(acc.gpu),
                executionClass,
                targetClass,
                ...(isDbEdge ? {
                  maxDurationSeconds: GRAVITY_DATABASE_EDGE_LIMITS.maxDurationSeconds,
                  maxPayloadBytes: GRAVITY_DATABASE_EDGE_LIMITS.maxPayloadBytes,
                } : {}),
              },
          preference: Math.min(0.95, Math.max(0.05, roleBoost * baseWeight * remFrac * usageSpread * errorPenalty)),
          tags: [
            executionClass,
            ...(isNonRepoCi ? ['non_repo_ci'] : []),
            ...(isRepoCi ? ['repo_host_ci'] : []),
            ...(isDbEdge ? ['low_resource_edge_fallback', 'database_edge_function'] : []),
            ...(isPersistentHost ? ['persistent_hosting'] : []),
          ],
          metadata: {
            providerId: provider,
            alias,
            identity: acc.identity ?? null,
            targetClass,
            executionClass,
            quotaRemaining,
            unit: snap?.unit || manifest?.quota_unit || 'units',
            totalCalls: stats.totalCalls,
            consecutiveErrors: stats.consecutiveErrors,
          },
        }));
      }

      return descriptors;
    },
  };
}

/**
 * Routes any ATAX consumer profile through the canonical unified Gravity compute pool.
 */
function prepareUnifiedComputePoolContext({
  profile = 'techne_workflow',
  accounts = [],
  remoteWorkers = [],
  localWorkers = [],
  deployments = [],
  request = {},
  nowMs = Date.now(),
  healthTracker = null,
  failoverState = defaultGravityFailoverState,
  useGlobalHealth = true,
} = {}) {
  const profileKey = String(profile || 'techne_workflow').trim().toLowerCase();
  const binding = ATAX_GRAVITY_DOMAIN_BINDINGS[profileKey];
  if (!binding) {
    throw new Error(`Unknown unified Gravity consumer profile: "${profileKey}"`);
  }

  const resolvedHealthTracker = healthTracker || (useGlobalHealth !== false ? getGlobalAtaxGravityRuntime().healthTracker : undefined);
  const runtime = createAtaxGravityRuntime({
    clock: () => nowMs,
    ...(resolvedHealthTracker ? { healthTracker: resolvedHealthTracker } : {}),
  });
  const effectiveAccounts = failoverState
    ? applyGravityFailoverState(Array.isArray(accounts) ? accounts : [], failoverState, nowMs)
    : (Array.isArray(accounts) ? accounts : []);

  runtime.discovery.registerSource(
    createUnifiedComputePoolResourceSource({
      id: `atax-unified-pool-${profileKey}`,
      domain: binding.domain,
      accounts: effectiveAccounts,
      remoteWorkers: [...(Array.isArray(remoteWorkers) ? remoteWorkers : []), ...(Array.isArray(localWorkers) ? localWorkers : [])],
      deployments,
      originDeploymentId: request?.originDeploymentId || null,
      capability: request.capability || (binding.domain === GRAVITY_DOMAINS.HOSTING ? 'deploy' : 'compute'),
      nowMs,
    }),
  );

  const req = request && typeof request === 'object' ? request : {};
  const excludedIds = Array.isArray(req.excludeResourceIds) ? req.excludeResourceIds : [];
  const excludedProviders = Array.isArray(req.excludeProviders) ? req.excludeProviders : [];

  const gravityReq = {
    requirements: {
      ...(req.platform ? { platform: req.platform } : {}),
      ...(req.arch ? { arch: req.arch } : {}),
      ...(typeof req.minCpuCores === 'number' ? { minCpuCores: req.minCpuCores } : {}),
      ...(typeof req.minMemoryGb === 'number' ? { minMemoryGb: req.minMemoryGb } : {}),
      ...(req.gpuRequired === true ? { gpuRequired: true } : {}),
      ...(typeof req.estimatedDurationSeconds === 'number' ? { estimatedDurationSeconds: req.estimatedDurationSeconds } : {}),
      ...(typeof req.payloadBytes === 'number' ? { payloadBytes: req.payloadBytes } : {}),
      ...(req.workloadKind ? { workloadKind: String(req.workloadKind) } : {}),
      ...(req.originDeploymentId ? { originDeploymentId: String(req.originDeploymentId) } : {}),
      ...(req.targetClass ? { targetClass: String(req.targetClass) } : {}),
      ...(Array.isArray(req.requiredCapabilities) && req.requiredCapabilities.length > 0 ? { requiredCapabilities: req.requiredCapabilities } : {}),
      ...(req.heavyExecution === true ? { heavyExecution: true } : {}),
      ...(req.isWorkflowOrchestration === true ? { isWorkflowOrchestration: true } : {}),
      ...(req.lightweightOnly === true ? { lightweightOnly: true } : {}),
      ...(req.allowLowResourceEdgeFallback === true ? { allowLowResourceEdgeFallback: true } : {}),
      ...(req.disallowLowResourceEdgeFallback === true ? { disallowLowResourceEdgeFallback: true } : {}),
      ...(req.requireShellOrRepoCheckout === true ? { requireShellOrRepoCheckout: true } : {}),
      ...(req.isGeneralTechneCompute === true || profileKey === 'techne_workflow' ? { isGeneralTechneCompute: true } : {}),
      ...(Array.isArray(req.preferredProviders) && req.preferredProviders.length > 0 ? { preferredProviders: req.preferredProviders } : {}),
      ...(profileKey === 'techne_workflow' &&
          !req.targetClass &&
          req.requireShellOrRepoCheckout !== true &&
          req.heavyExecution !== true &&
          ['capability_endpoint', 'eval', 'branch', 'transform'].includes(String(req.workloadKind || '').trim().toLowerCase()) &&
          (Array.isArray(deployments) ? deployments : []).some((d) => {
            const healthy = d?.healthy !== false && d?.status !== 'offline';
            const maxC = Math.max(1, Number(d?.maxConcurrency ?? d?.metadata?.max_concurrency ?? 8));
            const act = Math.max(0, Number(d?.activeInvocations ?? d?.active_invocations ?? 0));
            return healthy && act < maxC;
          })
        ? { excludeNonRepoCiForBoundedTechne: true }
        : {}),
    },
    ...(excludedProviders.length > 0 || excludedIds.length > 0
      ? {
          exclusions: {
            ...(excludedProviders.length > 0 ? { excludedProviders } : {}),
            ...(excludedIds.length > 0 ? { excludedResourceIds: excludedIds } : {}),
          },
        }
      : {}),
    ...(req.explicitAccount
      ? {
          pin: {
            provider: normalizeGravityProviderKey(req.explicitAccount.provider),
            account: String(req.explicitAccount.alias || req.explicitAccount.account || '').toUpperCase(),
          },
        }
      : {}),
    ...(req.fallback ? { fallback: req.fallback } : {}),
  };

  return { profileKey, binding, runtime, gravityReq };
}

export async function routeUnifiedComputeViaGravity({
  profile = 'techne_workflow',
  accounts = [],
  remoteWorkers = [],
  localWorkers = [],
  deployments = [],
  request = {},
  nowMs = Date.now(),
  healthTracker = null,
  failoverState = defaultGravityFailoverState,
  useGlobalHealth = true,
} = {}) {
  const { profileKey, binding, runtime, gravityReq } = prepareUnifiedComputePoolContext({
    profile,
    accounts,
    remoteWorkers,
    localWorkers,
    deployments,
    request,
    nowMs,
    healthTracker,
    failoverState,
    useGlobalHealth,
  });

  const decision = await runtime.route(profileKey, gravityReq, { nowMs });
  const selectedRes = decision.selected?.resource || null;

  return {
    ok: Boolean(selectedRes),
    engine: 'gravity',
    contractVersion: runtime.contractVersion,
    domain: binding.domain,
    profileKey,
    profileId: binding.profileId,
    status: decision.status,
    selected: selectedRes
      ? {
          resourceId: selectedRes.id,
          provider: selectedRes.provider,
          account: selectedRes.account,
          workerId: selectedRes.metadata?.workerId || selectedRes.specs?.workerId || null,
          appUrl: selectedRes.metadata?.appUrl || null,
          targetClass: selectedRes.metadata?.targetClass || selectedRes.specs?.targetClass || 'cloud_sandbox',
          executionClass: selectedRes.metadata?.executionClass || selectedRes.specs?.executionClass || 'compute',
          gravityScore: decision.selected.gravityScore,
          reason: `Gravity ${binding.profileId} selected ${selectedRes.provider}:${selectedRes.account} (score ${decision.selected.gravityScore.toFixed(3)}).`,
        }
      : null,
    rankedCandidates: (decision.rankedCandidates || []).map((rc) => ({
      resourceId: rc.resource.id,
      provider: rc.resource.provider,
      account: rc.resource.account,
      workerId: rc.resource.metadata?.workerId || rc.resource.specs?.workerId || null,
      appUrl: rc.resource.metadata?.appUrl || null,
      targetClass: rc.resource.metadata?.targetClass || rc.resource.specs?.targetClass || 'cloud_sandbox',
      executionClass: rc.resource.metadata?.executionClass || rc.resource.specs?.executionClass || 'compute',
      gravityScore: rc.gravityScore,
    })),
    excludedCandidates: decision.excludedCandidates || [],
    reason: decision.reason || null,
    evaluatedAt: new Date(nowMs).toISOString(),
  };
}

export async function executeUnifiedComputeWithFallback({
  profile = 'techne_workflow',
  accounts = [],
  remoteWorkers = [],
  localWorkers = [],
  deployments = [],
  request = {},
  executor,
  nowMs = Date.now(),
  healthTracker = null,
  failoverState = defaultGravityFailoverState,
  useGlobalHealth = true,
} = {}) {
  if (typeof executor !== 'function') {
    throw new TypeError('executeUnifiedComputeWithFallback requires an executor(resource, context) function.');
  }
  const { profileKey, binding, runtime, gravityReq } = prepareUnifiedComputePoolContext({
    profile,
    accounts,
    remoteWorkers,
    localWorkers,
    deployments,
    request,
    nowMs,
    healthTracker,
    failoverState,
    useGlobalHealth,
  });

  const wrappedExecutor = async (resource, execCtx) => {
    try {
      const value = await executor(resource, execCtx);
      if (failoverState && resource?.provider && !isAtaxRemoteProvider(resource.provider) && resource?.account) {
        recordGravityAccountOutcome(failoverState, resource.provider, resource.account, { ok: true }, nowMs);
      }
      return value;
    } catch (err) {
      if (failoverState && resource?.provider && !isAtaxRemoteProvider(resource.provider) && resource?.account) {
        const classified = classifyGravityFailure(err, { nowMs });
        recordGravityAccountOutcome(failoverState, resource.provider, resource.account, classified, nowMs);
      }
      throw err;
    }
  };

  const execResult = await runtime.executeWithFallback(profileKey, gravityReq, wrappedExecutor, { nowMs });
  const selectedRes = execResult.selected?.resource || null;

  return {
    ok: execResult.ok === true,
    engine: 'gravity',
    contractVersion: runtime.contractVersion,
    domain: binding.domain,
    profileKey,
    profileId: binding.profileId,
    status: execResult.status,
    selected: selectedRes
      ? {
          resourceId: selectedRes.id,
          provider: selectedRes.provider,
          account: selectedRes.account,
          workerId: selectedRes.metadata?.workerId || selectedRes.specs?.workerId || null,
          appUrl: selectedRes.metadata?.appUrl || null,
          targetClass: selectedRes.metadata?.targetClass || selectedRes.specs?.targetClass || 'cloud_sandbox',
          executionClass: selectedRes.metadata?.executionClass || selectedRes.specs?.executionClass || 'compute',
          gravityScore: execResult.selected.gravityScore,
          reason: `Gravity ${binding.profileId} executed on ${selectedRes.provider}:${selectedRes.account} (score ${execResult.selected.gravityScore.toFixed(3)}).`,
        }
      : null,
    result: execResult.result ?? null,
    attempts: Array.isArray(execResult.attempts) ? execResult.attempts : [],
    failoverUsed: execResult.ok === true && Array.isArray(execResult.attempts) && execResult.attempts.length > 1,
    rankedCandidates: (execResult.decision?.rankedCandidates || []).map((rc) => ({
      resourceId: rc.resource.id,
      provider: rc.resource.provider,
      account: rc.resource.account,
      workerId: rc.resource.metadata?.workerId || rc.resource.specs?.workerId || null,
      appUrl: rc.resource.metadata?.appUrl || null,
      targetClass: rc.resource.metadata?.targetClass || rc.resource.specs?.targetClass || 'cloud_sandbox',
      executionClass: rc.resource.metadata?.executionClass || rc.resource.specs?.executionClass || 'compute',
      gravityScore: rc.gravityScore,
    })),
    excludedCandidates: execResult.decision?.excludedCandidates || [],
    error: execResult.error || null,
    evaluatedAt: new Date(nowMs).toISOString(),
  };
}

export function routeTechneWorkflowNodeViaGravity(pool = {}, request = {}, nowMs = Date.now()) {
  return routeUnifiedComputeViaGravity({
    profile: 'techne_workflow',
    accounts: pool.accounts || [],
    remoteWorkers: [...(pool.remoteWorkers || []), ...(pool.localWorkers || [])],
    deployments: pool.deployments || [],
    request: { isGeneralTechneCompute: true, ...request },
    nowMs,
  });
}

export function routeTerraBurrowViaGravity(pool = {}, request = {}, nowMs = Date.now()) {
  return routeUnifiedComputeViaGravity({
    profile: 'terra_burrow',
    accounts: pool.accounts || [],
    remoteWorkers: [...(pool.remoteWorkers || []), ...(pool.localWorkers || [])],
    deployments: pool.deployments || [],
    request,
    nowMs,
  });
}

export function routeTerraTransientViaGravity(pool = {}, request = {}, nowMs = Date.now()) {
  return routeUnifiedComputeViaGravity({
    profile: 'terra_transient',
    accounts: pool.accounts || [],
    remoteWorkers: [...(pool.remoteWorkers || []), ...(pool.localWorkers || [])],
    deployments: pool.deployments || [],
    request,
    nowMs,
  });
}

export function routeHydraSyncViaGravity(pool = {}, request = {}, nowMs = Date.now()) {
  return routeUnifiedComputeViaGravity({
    profile: 'hydra_sync',
    accounts: pool.accounts || [],
    remoteWorkers: [...(pool.remoteWorkers || []), ...(pool.localWorkers || [])],
    deployments: pool.deployments || [],
    request,
    nowMs,
  });
}
