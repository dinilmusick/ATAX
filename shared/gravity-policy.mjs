/**
 * Canonical Gravity Engine Domain Profiles, Hard Exclusions & Registry (ATAX 3.0).
 *
 * Architectural invariant:
 * - `shared/gravity/` (`gravity.v1`) is the standalone, pure, provider-independent
 *   Gravity routing engine and MUST NOT be directly edited with domain or provider
 *   coupling.
 * - All ATAX domain routing — Ferna Furnaces (`ferna.furnace.v1`), Terra Burrows
 *   (`terra.burrow.v1`), Neura AI Inference (`neura.inference.v1`), Neura
 *   Intelligence (`neura.intelligence.v1`), and Hydra Storage (`hydra.storage.v1`)
 *   — is loaded as profiles ON TOP OF `shared/gravity/index.mjs`.
 *
 * Enforces:
 * - Repository-host CI providers MUST NEVER be used as general Techne workflow compute.
 * - FMRL is retired as a general module/router and retained ONLY as an explicitly
 *   user-approved, strongly fenced last-resort Furnace fallback.
 * - Dual-use cloud sandbox & deployment platforms (Daytona, E2B, SnapDeploy) are
 *   available to BOTH Ferna Furnaces (dev/compute sandboxes) and Terra Burrows
 *   (deployment/runtime).
 * - Database-backed edge function compute (Supabase Edge Functions, Neon serverless
 *   edge compute, Firebase Functions, Turso Edge) is included in BOTH Ferna and
 *   Terra profiles for lightweight/trivial tasks and low-resource fallback.
 * - GitHub Codespaces are categorically forbidden for deployment and general compute.
 * - CircleCI, Semaphore, Buildkite, and AppVeyor are non-repository CI compute.
 * - Database edge functions are lightweight-only fallback, never default workflow compute.
 * - Preserves weighted multi-account distribution and strict account isolation.
 *
 * Runtime-agnostic (Cloudflare Workers + Node + Browser).
 */

import {
  EXCLUSION_CODES,
  FALLBACK_STRATEGIES,
  GRAVITY_CONTRACT_VERSION,
  GRAVITY_DOMAINS,
  createGravityEngine,
  createProfileRegistry,
} from './gravity/index.mjs';

export { GRAVITY_CONTRACT_VERSION, GRAVITY_DOMAINS };

export const GRAVITY_ENGINE_VERSION = '3.0.0';

export const GRAVITY_ROUTING_DOMAINS = Object.freeze([
  'ferna_furnace',
  'terra_burrow',
  'neura_inference',
  'hydra_storage',
]);

export const GRAVITY_DOMAIN_PROFILE_IDS = Object.freeze({
  ferna_furnace: 'ferna.furnace.v1',
  terra_burrow: 'terra.burrow.v1',
  neura_inference: 'neura.inference.v1',
  neura_intelligence: 'neura.intelligence.v1',
  hydra_storage: 'hydra.storage.v1',
});

export const GRAVITY_REPO_HOST_CI_PROVIDERS = Object.freeze([
  'github_actions',
  'github_actions_direct',
  'gitlab_ci',
  'gitea',
  'gitea_actions',
  'gitea_ci',
  'azure_devops',
  'bitbucket_pipelines',
  'fmrl_bridge',
  'fmrl_disposable_public_bridge',
]);

/**
 * Dual-use cloud sandbox & deployment platforms usable in BOTH Ferna Furnaces
 * (app development, builds, compute sandboxes) and Terra Burrows (app hosting/runtime).
 */
export const GRAVITY_CLOUD_SANDBOX_PROVIDERS = Object.freeze([
  'daytona',
  'e2b',
  'snapdeploy',
  'modal',
  'docker',
]);

export const GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS = Object.freeze(['codespaces', 'github_codespaces']);
export const GRAVITY_GENERAL_CI_COMPUTE_PROVIDERS = Object.freeze([
  'circleci', 'buildkite', 'buildkite_cloud', 'buildkite_remote_agent',
  'semaphore', 'semaphore_ci', 'appveyor', 'appveyor_ci',
]);

/**
 * Database-backed edge function / lightweight serverless compute providers
 * available in BOTH Ferna Furnaces and Terra Burrows for small/trivial tasks
 * or when primary compute/hosting capacity is running low.
 */
export const GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS = Object.freeze([
  'supabase_edge_functions',
  'neon_edge_compute',
  'firebase_functions',
  'turso_edge',
]);

export const GRAVITY_LOW_RESOURCE_EDGE_FALLBACK_POLICY = Object.freeze({
  enabled: true,
  providers: GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS,
  applicableDomains: Object.freeze(['ferna_furnace', 'terra_burrow']),
  useCases: Object.freeze(['low_resource_fallback', 'small_trivial_tasks', 'lightweight_http_or_script']),
  preferPrimaryBeforeFallback: true,
});

export const GRAVITY_HARD_EXCLUSIONS = Object.freeze({
  forbidRepoHostCiForGeneralTechneCompute: true,
  forbidCodespacesForAllComputeAndHosting: true,
  forbidFmrlAsGeneralRouter: true,
  requireExplicitUserApprovalForFmrlFallback: true,
  fenceFmrlToFurnaceLastResortOnly: true,
  forbidFmrlForAtaxRepo: true,
  preserveWeightedAccountDistribution: true,
  preserveAccountIsolation: true,
  zeroCredentialExposure: true,
});

export const GRAVITY_RETENTION_PROTECTIONS = Object.freeze({
  fmrlPoolMinRetentionDays: 7,
  fmrlPoolMinRetentionHours: 168,
  fmrlPoolMinPrRunsBeforeDelete: 2000,
  fmrlPoolLifecycleStrategy: 'retain_min_7d_and_2000_pr_runs',
});

export const GRAVITY_DOMAIN_PROFILES = Object.freeze({
  ferna_furnace: Object.freeze({
    domain: 'ferna_furnace',
    gravityDomain: GRAVITY_DOMAINS.COMPUTE,
    gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.ferna_furnace,
    contractVersion: GRAVITY_CONTRACT_VERSION,
    ownerModule: 'ferna',
    unitName: 'Furnace',
    providerPreferenceOrder: Object.freeze([
      'local_runtime',
      'buildkite_remote_agent',
      'circleci',
      'buildkite_cloud',
      'buildkite',
      'semaphore',
      'appveyor',
      'azure_devops',
      'gitlab_ci',
      'gitea_actions',
      'gitea',
      'github_actions_direct',
      'daytona',
      'e2b',
      'snapdeploy',
      'modal',
      'docker',
      'supabase_edge_functions',
      'neon_edge_compute',
      'firebase_functions',
      'turso_edge',
      'fmrl_disposable_public_bridge',
    ]),
    cloudSandboxProviders: GRAVITY_CLOUD_SANDBOX_PROVIDERS,
    databaseEdgeFunctionProviders: GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS,
    lowResourceEdgeFallbackPolicy: GRAVITY_LOW_RESOURCE_EDGE_FALLBACK_POLICY,
    fmrlFallbackPolicy: Object.freeze({
      retiredAsGeneralRouter: true,
      allowedOnlyAsLastResortFurnaceFallback: true,
      requiresExplicitUserApproval: true,
      requiresPrimaryProvidersExhausted: true,
      forbidAtaxRepo: true,
      minRetentionDays: 7,
      minRetentionHours: 168,
      minPrRunsBeforeDelete: 2000,
    }),
    accountDistribution: 'weighted_multi_account_rotation',
  }),
  terra_burrow: Object.freeze({
    domain: 'terra_burrow',
    gravityDomain: GRAVITY_DOMAINS.HOSTING,
    gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.terra_burrow,
    contractVersion: GRAVITY_CONTRACT_VERSION,
    ownerModule: 'terra',
    unitName: 'Burrow',
    providerPreferenceOrder: Object.freeze([
      'cloudflare_workers',
      'cloudflare_pages',
      'vercel',
      'snapdeploy',
      'fly_io',
      'render',
      'railway',
      'deno_deploy',
      'cloud_run',
      'daytona',
      'e2b',
      'docker',
      'atax_remote',
      'vps',
      'supabase_edge_functions',
      'neon_edge_compute',
      'firebase_functions',
      'turso_edge',
    ]),
    cloudSandboxProviders: Object.freeze(['daytona', 'e2b', 'snapdeploy', 'docker']),
    databaseEdgeFunctionProviders: GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS,
    lowResourceEdgeFallbackPolicy: GRAVITY_LOW_RESOURCE_EDGE_FALLBACK_POLICY,
    excludedProviders: Object.freeze([
      ...GRAVITY_REPO_HOST_CI_PROVIDERS,
      ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
    ]),
    accountDistribution: 'weighted_multi_account_rotation',
  }),
  neura_inference: Object.freeze({
    domain: 'neura_inference',
    gravityDomain: GRAVITY_DOMAINS.AI_INFERENCE,
    gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_inference,
    contractVersion: GRAVITY_CONTRACT_VERSION,
    ownerModule: 'neura',
    unitName: 'Intelligence',
    providerPreferenceOrder: Object.freeze([
      'cloudflare',
      'google_ai_studio',
      'groq',
      'openrouter',
      'nvidia',
      'vercel_ai',
      'zai',
      'cerebras',
      'huggingface',
    ]),
    excludedProviders: GRAVITY_REPO_HOST_CI_PROVIDERS,
    accountDistribution: 'weighted_multi_account_rotation',
  }),
  hydra_storage: Object.freeze({
    domain: 'hydra_storage',
    gravityDomain: GRAVITY_DOMAINS.STORAGE,
    gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.hydra_storage,
    contractVersion: GRAVITY_CONTRACT_VERSION,
    ownerModule: 'hydra',
    unitName: 'Hydrive',
    providerPreferenceOrder: Object.freeze([
      'github',
      'gitea',
      'r2',
      's3',
      'supabase',
      'neon',
      'atax_remote',
    ]),
    excludedProviders: Object.freeze(['fmrl_bridge', 'fmrl_disposable_public_bridge']),
    accountDistribution: 'weighted_multi_account_rotation',
  }),
});

export function normalizeGravityProviderKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

export function isRepoHostCiProvider(provider) {
  const key = normalizeGravityProviderKey(provider);
  return Boolean(key) && GRAVITY_REPO_HOST_CI_PROVIDERS.includes(key);
}

export function isFmrlProvider(provider) {
  const key = normalizeGravityProviderKey(provider);
  return key === 'fmrl' || key === 'github_fmrl' || key === 'fmrl_bridge' || key === 'fmrl_disposable_public_bridge';
}

export function isCloudSandboxProvider(provider) {
  const key = normalizeGravityProviderKey(provider);
  return Boolean(key) && GRAVITY_CLOUD_SANDBOX_PROVIDERS.includes(key);
}

export function isDatabaseEdgeFunctionProvider(provider) {
  const key = normalizeGravityProviderKey(provider);
  return (
    Boolean(key) &&
    (GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS.includes(key) ||
      key === 'supabase' ||
      key === 'neon' ||
      key === 'firebase' ||
      key === 'turso')
  );
}

/**
 * Evaluates canonical Gravity hard exclusions before dispatching a provider.
 */
export function evaluateGravityHardExclusions({
  domain = 'ferna_furnace',
  provider = '',
  isGeneralTechneCompute = false,
  furnaceContext = false,
  userApprovedFmrlFallback = false,
  explicitUserApproval = false,
  primaryProvidersExhausted = false,
  repository = '',
} = {}) {
  const normalizedDomain = String(domain || 'ferna_furnace').trim().toLowerCase();
  const normalizedProvider = normalizeGravityProviderKey(provider);
  const approvedFmrl = userApprovedFmrlFallback === true || explicitUserApproval === true;
  const isAtaxRepo = String(repository || '').trim().toLowerCase() === 'dinilmusick/atax';

  if (GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS.includes(normalizedProvider)) {
    return {
      allowed: false,
      code: 'GRAVITY_HARD_EXCLUSION_CODESPACES',
      reason: 'GitHub Codespaces is categorically forbidden for ATAX compute, deployment, Burrow runtime, and general application endpoint hosting.',
      requiresExplicitUserApproval: false,
      retentionPolicy: null,
    };
  }

  if (isGeneralTechneCompute && isRepoHostCiProvider(normalizedProvider)) {
    return {
      allowed: false,
      code: 'GRAVITY_HARD_EXCLUSION_REPO_HOST_CI',
      reason: `Gravity hard exclusion: repository-host CI provider "${normalizedProvider}" must never be used as general Techne workflow compute.`,
      requiresExplicitUserApproval: false,
      retentionPolicy: null,
    };
  }

  if (isFmrlProvider(normalizedProvider)) {
    if (normalizedDomain !== 'ferna_furnace' || !furnaceContext) {
      return {
        allowed: false,
        code: 'FMRL_RETIRED_GENERAL_ROUTER',
        reason: 'FMRL is retired as a general module/router and is strictly fenced to Ferna Furnace last-resort fallback.',
        requiresExplicitUserApproval: false,
        retentionPolicy: null,
      };
    }

    if (isAtaxRepo) {
      return {
        allowed: false,
        code: 'FMRL_FORBIDDEN_FOR_ATAX_REPO',
        reason: 'FMRL disposable public bridge is strictly forbidden for the core dinilmusick/ATAX repository.',
        requiresExplicitUserApproval: false,
        retentionPolicy: null,
      };
    }

    if (!primaryProvidersExhausted) {
      return {
        allowed: false,
        code: 'FMRL_NOT_LAST_RESORT',
        reason: 'FMRL public-repository bridge is last-resort only; all eligible Gravity-routed primary CI providers must be exhausted first.',
        requiresExplicitUserApproval: true,
        retentionPolicy: null,
      };
    }

    if (!approvedFmrl) {
      return {
        allowed: false,
        code: 'FMRL_EXPLICIT_USER_APPROVAL_REQUIRED',
        reason: 'FMRL public-repository bridge requires explicit user approval (userApprovedFmrlFallback: true) as a strongly fenced last-resort Furnace fallback.',
        requiresExplicitUserApproval: true,
        retentionPolicy: null,
      };
    }

    return {
      allowed: true,
      code: null,
      reason: 'Explicitly user-approved last-resort Ferna Furnace FMRL bridge permitted with 7-day AND 2,000-PR-run retention lock.',
      requiresExplicitUserApproval: false,
      retentionPolicy: {
        minRetentionDays: GRAVITY_RETENTION_PROTECTIONS.fmrlPoolMinRetentionDays,
        minRetentionHours: GRAVITY_RETENTION_PROTECTIONS.fmrlPoolMinRetentionHours,
        minPrRunsBeforeDelete: GRAVITY_RETENTION_PROTECTIONS.fmrlPoolMinPrRunsBeforeDelete,
        lifecycleStrategy: GRAVITY_RETENTION_PROTECTIONS.fmrlPoolLifecycleStrategy,
      },
    };
  }

  const domainProfile = GRAVITY_DOMAIN_PROFILES[normalizedDomain];
  if (
    domainProfile &&
    Array.isArray(domainProfile.excludedProviders) &&
    domainProfile.excludedProviders.includes(normalizedProvider)
  ) {
    return {
      allowed: false,
      code: 'GRAVITY_HARD_EXCLUSION_DOMAIN_PROVIDER',
      reason: `Gravity hard exclusion: provider "${normalizedProvider}" is excluded from domain "${normalizedDomain}".`,
      requiresExplicitUserApproval: false,
      retentionPolicy: null,
    };
  }

  return {
    allowed: true,
    code: null,
    reason: null,
    requiresExplicitUserApproval: false,
    retentionPolicy: null,
  };
}

/**
 * Registers ATAX domain profiles (`ferna.furnace.v1`, `terra.burrow.v1`,
 * `neura.inference.v1`, `neura.intelligence.v1`, `hydra.storage.v1`) on top of
 * the pure `shared/gravity/` (`gravity.v1`) ProfileRegistry without modifying
 * the Gravity Engine core.
 */
export function createAtaxGravityProfileRegistry() {
  const registry = createProfileRegistry();

  registry.extend('compute.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.ferna_furnace,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Ferna Furnace profile loaded on Gravity Engine: eligible non-repository CI, dual-use cloud sandboxes (Daytona, E2B, SnapDeploy, Modal, Docker), and explicitly lightweight database edge functions, with fenced last-resort FMRL.',
    hardExclusions: {
      customRules: [
        {
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Blocked by canonical Ferna Furnace Gravity hard exclusion (repo-host CI for general Techne compute or unfenced FMRL).',
          predicate: (resource, request) => {
            const req = request?.requirements || {};
            const providerKey = normalizeGravityProviderKey(resource.provider);
            const gate = evaluateGravityHardExclusions({
              domain: 'ferna_furnace',
              provider: providerKey,
              isGeneralTechneCompute: req.isGeneralTechneCompute === true,
              furnaceContext: req.furnaceContext !== false,
              userApprovedFmrlFallback: req.userApprovedFmrlFallback === true,
              explicitUserApproval: req.explicitUserApproval === true,
              primaryProvidersExhausted: req.primaryProvidersExhausted === true,
              repository: String(req.repository || ''),
            });
            return !gate.allowed;
          },
        },
        {
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Database edge function provider excluded because disallowLowResourceEdgeFallback=true.',
          predicate: (resource, request) => {
            const req = request?.requirements || {};
            const providerKey = normalizeGravityProviderKey(resource.provider);
            return req.disallowLowResourceEdgeFallback === true && isDatabaseEdgeFunctionProvider(providerKey);
          },
        },
      ],
    },
    defaultFallback: {
      strategies: [
        FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS,
        FALLBACK_STRATEGIES.DEGRADED_ALLOWED,
      ],
      maxAttempts: 4,
    },
  });

  registry.extend('hosting.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.terra_burrow,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Terra Burrow profile loaded on Gravity Engine: edge/hosting platforms, dual-use cloud sandboxes (Daytona, E2B, SnapDeploy, Docker), remote workers, and low-resource database edge functions (Supabase, Neon, Firebase, Turso).',
    hardExclusions: {
      excludedProviders: [...GRAVITY_REPO_HOST_CI_PROVIDERS],
      customRules: [
        {
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Database edge function provider excluded because disallowLowResourceEdgeFallback=true.',
          predicate: (resource, request) => {
            const req = request?.requirements || {};
            const providerKey = normalizeGravityProviderKey(resource.provider);
            return req.disallowLowResourceEdgeFallback === true && isDatabaseEdgeFunctionProvider(providerKey);
          },
        },
      ],
    },
    defaultFallback: {
      strategies: [
        FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS,
        FALLBACK_STRATEGIES.DEGRADED_ALLOWED,
      ],
      maxAttempts: 4,
    },
  });

  registry.extend('ai_inference.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.neura_inference,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Neura AI Inference profile loaded on Gravity Engine: routes LLM inference across configured AI providers with health, quota, cost, and latency scoring.',
    hardExclusions: {
      excludedProviders: [...GRAVITY_REPO_HOST_CI_PROVIDERS],
    },
  });

  registry.extend('intelligence.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.neura_intelligence,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Neura Intelligence Spec profile loaded on Gravity Engine: enforces minimum intelligence thresholds and multi-dimensional reasoning/coding/planning floors.',
    hardExclusions: {
      excludedProviders: [...GRAVITY_REPO_HOST_CI_PROVIDERS],
    },
  });

  registry.extend('storage.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.hydra_storage,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Hydra Storage profile loaded on Gravity Engine: durable git/bucket/database/physical storage routing with CI/ephemeral/FMRL providers hard-excluded.',
    hardExclusions: {
      excludedProviders: [
        ...GRAVITY_REPO_HOST_CI_PROVIDERS,
        'fmrl',
        'fmrl_disposable_workspace',
        'cloud_shell',
        'ephemeral_ci',
      ],
    },
  });

  return registry;
}

/**
 * Instantiates the pure `shared/gravity/` engine pre-loaded with all ATAX
 * domain profiles (Ferna, Terra, Neura AI Inference, Neura Intelligence, Hydra).
 */
export function createAtaxGravityEngine(options = {}) {
  const profiles = options.profiles ?? createAtaxGravityProfileRegistry();
  return createGravityEngine({
    ...options,
    profiles,
  });
}

export function resolveGravityRoutingProfile(domain = 'ferna_furnace') {
  const key = String(domain || 'ferna_furnace').trim().toLowerCase();
  const profile = GRAVITY_DOMAIN_PROFILES[key] || GRAVITY_DOMAIN_PROFILES.ferna_furnace;
  return {
    engine: 'gravity',
    contractVersion: GRAVITY_CONTRACT_VERSION,
    version: GRAVITY_ENGINE_VERSION,
    gravityDomain: profile.gravityDomain,
    gravityProfileId: profile.gravityProfileId,
    profile,
    hardExclusions: GRAVITY_HARD_EXCLUSIONS,
    retentionProtections: GRAVITY_RETENTION_PROTECTIONS,
  };
}
