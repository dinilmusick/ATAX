/**
 * Canonical Gravity Engine Routing Policy & Hard Exclusions (ATAX 3.0).
 *
 * Gravity is the standalone shared provider-routing engine for ATAX across
 * Ferna Furnaces (dev/CI/container/worker), Terra Burrows (edge/hosting/runtime),
 * Neura inference, and Hydra storage.
 *
 * Enforces:
 * - Repository-host CI providers MUST NEVER be used as general Techne workflow compute.
 * - FMRL is retired as a general module/router and retained ONLY as an explicitly
 *   user-approved, strongly fenced last-resort Furnace fallback.
 * - Preserves 3-day (72h / 4,320 min) Codespace deletion retention protection and
 *   7-day (168h) AND 2,000-PR-run FMRL pool retention lock.
 * - Preserves weighted multi-account distribution and strict account isolation.
 *
 * Runtime-agnostic (Cloudflare Workers + Node + Browser).
 */

export const GRAVITY_ENGINE_VERSION = '3.0.0';

export const GRAVITY_ROUTING_DOMAINS = Object.freeze([
  'ferna_furnace',
  'terra_burrow',
  'neura_inference',
  'hydra_storage',
]);

export const GRAVITY_REPO_HOST_CI_PROVIDERS = Object.freeze([
  'github_actions',
  'github_actions_direct',
  'gitlab_ci',
  'circleci',
  'buildkite',
  'buildkite_cloud',
  'buildkite_remote_agent',
  'azure_devops',
  'bitbucket_pipelines',
  'external_ci',
  'fmrl_bridge',
  'fmrl_disposable_public_bridge',
]);

export const GRAVITY_HARD_EXCLUSIONS = Object.freeze({
  forbidRepoHostCiForGeneralTechneCompute: true,
  forbidFmrlAsGeneralRouter: true,
  requireExplicitUserApprovalForFmrlFallback: true,
  fenceFmrlToFurnaceLastResortOnly: true,
  forbidFmrlForAtaxRepo: true,
  preserveWeightedAccountDistribution: true,
  preserveAccountIsolation: true,
  zeroCredentialExposure: true,
});

export const GRAVITY_RETENTION_PROTECTIONS = Object.freeze({
  codespaceMinDeleteAgeDays: 3,
  codespaceMinDeleteAgeHours: 72,
  codespaceMinDeleteAgeMinutes: 4320,
  codespaceLifecycleStrategy: 'stop_after_work_delete_after_72h',
  fmrlPoolMinRetentionDays: 7,
  fmrlPoolMinRetentionHours: 168,
  fmrlPoolMinPrRunsBeforeDelete: 2000,
  fmrlPoolLifecycleStrategy: 'retain_min_7d_and_2000_pr_runs',
});

export const GRAVITY_DOMAIN_PROFILES = Object.freeze({
  ferna_furnace: Object.freeze({
    domain: 'ferna_furnace',
    ownerModule: 'ferna',
    unitName: 'Furnace',
    providerPreferenceOrder: Object.freeze([
      'local_runtime',
      'buildkite_remote_agent',
      'circleci',
      'buildkite_cloud',
      'gitlab_ci',
      'github_actions_direct',
      'fmrl_disposable_public_bridge',
    ]),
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
    ownerModule: 'terra',
    unitName: 'Burrow',
    providerPreferenceOrder: Object.freeze([
      'cloudflare_workers',
      'cloudflare_pages',
      'vercel',
      'fly_io',
      'render',
      'railway',
      'deno_deploy',
      'cloud_run',
      'docker',
      'atax_remote',
      'vps',
    ]),
    excludedProviders: GRAVITY_REPO_HOST_CI_PROVIDERS,
    accountDistribution: 'weighted_multi_account_rotation',
  }),
  neura_inference: Object.freeze({
    domain: 'neura_inference',
    ownerModule: 'neura',
    unitName: 'Intelligence',
    providerPreferenceOrder: Object.freeze([
      'google_ai_studio',
      'groq',
      'cerebras',
      'huggingface',
    ]),
    excludedProviders: GRAVITY_REPO_HOST_CI_PROVIDERS,
    accountDistribution: 'weighted_multi_account_rotation',
  }),
  hydra_storage: Object.freeze({
    domain: 'hydra_storage',
    ownerModule: 'hydra',
    unitName: 'Hydrive',
    providerPreferenceOrder: Object.freeze([
      'github',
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

  return {
    allowed: true,
    code: null,
    reason: null,
    requiresExplicitUserApproval: false,
    retentionPolicy: null,
  };
}

export function resolveGravityRoutingProfile(domain = 'ferna_furnace') {
  const key = String(domain || 'ferna_furnace').trim().toLowerCase();
  const profile = GRAVITY_DOMAIN_PROFILES[key] || GRAVITY_DOMAIN_PROFILES.ferna_furnace;
  return {
    engine: 'gravity',
    version: GRAVITY_ENGINE_VERSION,
    profile,
    hardExclusions: GRAVITY_HARD_EXCLUSIONS,
    retentionProtections: GRAVITY_RETENTION_PROTECTIONS,
  };
}
