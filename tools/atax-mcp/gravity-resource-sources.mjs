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
  GRAVITY_DOMAINS,
  createAtaxGravityRuntime,
} from '../../shared/gravity/atax-runtime.mjs';
import { getAccountUsage } from './resource-telemetry.mjs';
import { getProviderManifest } from './provider-manifests.mjs';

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
        const alias = String(acc.alias || '').toUpperCase();
        if (!provider || !alias) continue;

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
        const alias = String(acc.alias || '').toUpperCase();
        if (!provider || !alias || acc.enabled === false) continue;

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
