/**
 * Canonical Gravity Engine Domain Profiles, Hard Exclusions & Registry (ATAX 3.0).
 *
 * Architectural invariant:
 * - `shared/gravity/` (`gravity.v1`) is the standalone, pure, provider-independent
 *   Gravity routing engine and MUST NOT be directly edited with domain or provider
 *   coupling.
 * - All ATAX domain routing — Ferna Furnaces (`ferna.furnace.v1`), Terra Burrows
 *   persistent hosting (`terra.burrow.v1`), Terra transient CLI/backend
 *   (`terra.transient.v1`), Techne workflow node execution (`techne.workflow.v1`),
 *   Hydra sync compute (`hydra.sync.v1`), Hydra storage (`hydra.storage.v1`),
 *   Neura AI Inference (`neura.inference.v1`), and Neura Intelligence
 *   (`neura.intelligence.v1`) — is loaded as profiles ON TOP OF
 *   `shared/gravity/index.mjs`.
 *
 * Enforces:
 * - GitHub Codespaces are categorically forbidden across every compute, hosting,
 *   deployment, and workflow profile at the final Gravity eligibility boundary.
 * - Repository-host CI providers MUST NEVER be used as general Techne workflow compute.
 * - Non-repository CI providers (CircleCI, Semaphore, Buildkite, AppVeyor) are
 *   eligible general compute candidates when their adapters and accounts permit.
 * - ATAX Remote workers are preferred general compute resources through Gravity
 *   when healthy, online, authorized, compatible, and within capacity.
 * - Database-backed edge functions (Supabase Edge Functions, Neon, Firebase, Turso)
 *   are strictly lightweight-only fallback and are hard-excluded from heavy
 *   workflow execution, orchestration, decomposition, and large payloads.
 * - FMRL is retired as a general module/router and retained ONLY as an explicitly
 *   user-approved, strongly fenced last-resort Furnace fallback.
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

export const GRAVITY_ENGINE_VERSION = '3.1.0';

export const GRAVITY_ROUTING_DOMAINS = Object.freeze([
  'ferna_furnace',
  'terra_burrow',
  'terra_transient',
  'techne_workflow',
  'hydra_sync',
  'neura_inference',
  'hydra_storage',
]);

export const GRAVITY_DOMAIN_PROFILE_IDS = Object.freeze({
  ferna_furnace: 'ferna.furnace.v1',
  terra_burrow: 'terra.burrow.v1',
  terra_transient: 'terra.transient.v1',
  techne_workflow: 'techne.workflow.v1',
  hydra_sync: 'hydra.sync.v1',
  neura_inference: 'neura.inference.v1',
  neura_intelligence: 'neura.intelligence.v1',
  neura_indra_decision: 'neura.indra.decision.v1',
  neura_indra_generation: 'neura.indra.generation.v1',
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

export const GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS = Object.freeze([
  'codespaces',
  'github_codespaces',
]);

/**
 * Object-storage-only providers. They can never execute workflow nodes,
 * sandboxes, CI jobs, or hosting workloads — only storage/backup operations.
 */
export const GRAVITY_STORAGE_ONLY_PROVIDERS = Object.freeze([
  'backblaze_b2',
  'tigris',
  'r2',
  's3',
]);

export const GRAVITY_GENERAL_CI_COMPUTE_PROVIDERS = Object.freeze([
  'circleci',
  'buildkite',
  'buildkite_cloud',
  'buildkite_remote_agent',
  'semaphore',
  'semaphore_ci',
  'appveyor',
  'appveyor_ci',
]);

export const GRAVITY_ATAX_REMOTE_PROVIDERS = Object.freeze([
  'atax_remote',
  'local_daemon',
  'local_runtime',
  'remote_device',
]);

/**
 * Database-backed edge function / lightweight serverless compute providers.
 * Strictly lightweight-only fallback; NEVER eligible for heavy workflow
 * execution, decomposition, orchestration, or large payload processing.
 */
export const GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS = Object.freeze([
  'supabase_edge_functions',
  'neon_edge_compute',
  'firebase_functions',
  'turso_edge',
]);

export const GRAVITY_DATABASE_EDGE_LIMITS = Object.freeze({
  maxDurationSeconds: 15,
  maxPayloadBytes: 65536,
});

export const GRAVITY_LOW_RESOURCE_EDGE_FALLBACK_POLICY = Object.freeze({
  enabled: true,
  providers: GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS,
  applicableDomains: Object.freeze(['ferna_furnace', 'terra_burrow']),
  useCases: Object.freeze(['low_resource_fallback', 'small_trivial_tasks', 'lightweight_http_or_script']),
  preferPrimaryBeforeFallback: true,
  forbidHeavyWorkflowExecution: true,
  maxDurationSeconds: GRAVITY_DATABASE_EDGE_LIMITS.maxDurationSeconds,
  maxPayloadBytes: GRAVITY_DATABASE_EDGE_LIMITS.maxPayloadBytes,
});

export const GRAVITY_HARD_EXCLUSIONS = Object.freeze({
  forbidRepoHostCiForGeneralTechneCompute: true,
  forbidCodespacesForAllComputeAndHosting: true,
  forbidSupabaseEdgeFunctionsForHeavyWorkflowExecution: true,
  forbidCiAsPersistentAppHosting: true,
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
      'atax_remote',
      'local_daemon',
      'local_runtime',
      'buildkite_remote_agent',
      'circleci',
      'buildkite_cloud',
      'buildkite',
      'semaphore',
      'appveyor',
      'daytona',
      'e2b',
      'snapdeploy',
      'modal',
      'docker',
      'azure_devops',
      'gitlab_ci',
      'gitea_actions',
      'gitea',
      'github_actions_direct',
      'supabase_edge_functions',
      'neon_edge_compute',
      'firebase_functions',
      'turso_edge',
      'fmrl_disposable_public_bridge',
    ]),
    cloudSandboxProviders: GRAVITY_CLOUD_SANDBOX_PROVIDERS,
    databaseEdgeFunctionProviders: GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS,
    lowResourceEdgeFallbackPolicy: GRAVITY_LOW_RESOURCE_EDGE_FALLBACK_POLICY,
    excludedProviders: Object.freeze([...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS, ...GRAVITY_STORAGE_ONLY_PROVIDERS]),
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
      'cloudflare',
      'vercel',
      'snapdeploy',
      'fly_io',
      'fly',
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
      ...GRAVITY_GENERAL_CI_COMPUTE_PROVIDERS,
      ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
    ]),
    accountDistribution: 'weighted_multi_account_rotation',
  }),
  terra_transient: Object.freeze({
    domain: 'terra_transient',
    gravityDomain: GRAVITY_DOMAINS.COMPUTE,
    gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.terra_transient,
    contractVersion: GRAVITY_CONTRACT_VERSION,
    ownerModule: 'terra',
    unitName: 'BurrowTransientJob',
    providerPreferenceOrder: Object.freeze([
      'atax_remote',
      'local_daemon',
      'local_runtime',
      'circleci',
      'semaphore',
      'buildkite',
      'buildkite_cloud',
      'buildkite_remote_agent',
      'appveyor',
      'daytona',
      'e2b',
      'modal',
      'fly_io',
      'fly',
      'docker',
      'cloudflare_workers',
    ]),
    excludedProviders: Object.freeze([
      ...GRAVITY_REPO_HOST_CI_PROVIDERS,
      ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
      ...GRAVITY_STORAGE_ONLY_PROVIDERS,
    ]),
    accountDistribution: 'weighted_multi_account_rotation',
  }),
  techne_workflow: Object.freeze({
    domain: 'techne_workflow',
    gravityDomain: GRAVITY_DOMAINS.COMPUTE,
    gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.techne_workflow,
    contractVersion: GRAVITY_CONTRACT_VERSION,
    ownerModule: 'techne',
    unitName: 'WorkflowNode',
    providerPreferenceOrder: Object.freeze([
      'atax_remote',
      'local_daemon',
      'local_runtime',
      'circleci',
      'semaphore',
      'buildkite',
      'buildkite_cloud',
      'buildkite_remote_agent',
      'appveyor',
      'daytona',
      'e2b',
      'modal',
      'docker',
    ]),
    excludedProviders: Object.freeze([
      ...GRAVITY_REPO_HOST_CI_PROVIDERS,
      ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
      ...GRAVITY_STORAGE_ONLY_PROVIDERS,
    ]),
    accountDistribution: 'weighted_multi_account_rotation',
  }),
  hydra_sync: Object.freeze({
    domain: 'hydra_sync',
    gravityDomain: GRAVITY_DOMAINS.COMPUTE,
    gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.hydra_sync,
    contractVersion: GRAVITY_CONTRACT_VERSION,
    ownerModule: 'hydra',
    unitName: 'HydriveSync',
    providerPreferenceOrder: Object.freeze([
      'atax_remote',
      'local_daemon',
      'local_runtime',
      'circleci',
      'semaphore',
      'buildkite',
      'buildkite_cloud',
      'appveyor',
      'daytona',
      'e2b',
      'modal',
      'docker',
    ]),
    excludedProviders: Object.freeze([
      ...GRAVITY_REPO_HOST_CI_PROVIDERS,
      ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
      ...GRAVITY_STORAGE_ONLY_PROVIDERS,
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
    excludedProviders: Object.freeze([
      ...GRAVITY_REPO_HOST_CI_PROVIDERS,
      ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
    ]),
    accountDistribution: 'weighted_multi_account_rotation',
  }),
  neura_indra_decision: Object.freeze({
    domain: 'neura_indra_decision',
    gravityDomain: GRAVITY_DOMAINS.INTELLIGENCE,
    gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_indra_decision,
    contractVersion: GRAVITY_CONTRACT_VERSION,
    ownerModule: 'neura',
    unitName: 'IndraDecision',
    operationClass: 'decision',
    providerPreferenceOrder: Object.freeze(['gemini_decisions']),
    excludedProviders: Object.freeze([
      ...GRAVITY_REPO_HOST_CI_PROVIDERS,
      ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
    ]),
    accountDistribution: 'weighted_multi_account_rotation',
  }),
  neura_indra_generation: Object.freeze({
    domain: 'neura_indra_generation',
    gravityDomain: GRAVITY_DOMAINS.AI_INFERENCE,
    gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_indra_generation,
    contractVersion: GRAVITY_CONTRACT_VERSION,
    ownerModule: 'neura',
    unitName: 'IndraGeneration',
    operationClass: 'generation',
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
      'anthropic',
      'openai',
    ]),
    excludedProviders: Object.freeze([
      'gemini_decisions',
      ...GRAVITY_REPO_HOST_CI_PROVIDERS,
      ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
    ]),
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
    excludedProviders: Object.freeze([
      'fmrl_bridge',
      'fmrl_disposable_public_bridge',
      ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
    ]),
    accountDistribution: 'weighted_multi_account_rotation',
  }),
});

export function normalizeGravityProviderKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

export function isForbiddenComputeProvider(provider) {
  const key = normalizeGravityProviderKey(provider);
  return Boolean(key) && (GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS.includes(key) || key === 'gh_codespaces');
}

export function isStorageOnlyProvider(provider) {
  const key = normalizeGravityProviderKey(provider);
  return Boolean(key) && GRAVITY_STORAGE_ONLY_PROVIDERS.includes(key);
}

export function isRepoHostCiProvider(provider) {
  const key = normalizeGravityProviderKey(provider);
  return Boolean(key) && GRAVITY_REPO_HOST_CI_PROVIDERS.includes(key);
}

export function isGeneralCiComputeProvider(provider) {
  const key = normalizeGravityProviderKey(provider);
  return Boolean(key) && GRAVITY_GENERAL_CI_COMPUTE_PROVIDERS.includes(key);
}

export function isAtaxRemoteProvider(provider) {
  const key = normalizeGravityProviderKey(provider);
  return Boolean(key) && GRAVITY_ATAX_REMOTE_PROVIDERS.includes(key);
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
 * Returns true if a workload request disqualifies database-backed edge functions
 * (such as Supabase Edge Functions) from executing it.
 */
export function isHeavyDatabaseEdgeWorkload(req = {}, { strictLightweightOptIn = false } = {}) {
  const r = req && typeof req === 'object' ? req : {};
  if (r.disallowLowResourceEdgeFallback === true) return true;
  if (r.heavyExecution === true || r.isWorkflowOrchestration === true || r.isDecomposition === true) return true;
  if (typeof r.estimatedDurationSeconds === 'number' && r.estimatedDurationSeconds > GRAVITY_DATABASE_EDGE_LIMITS.maxDurationSeconds) {
    return true;
  }
  if (typeof r.timeoutSeconds === 'number' && r.timeoutSeconds > GRAVITY_DATABASE_EDGE_LIMITS.maxDurationSeconds) {
    return true;
  }
  if (typeof r.payloadBytes === 'number' && r.payloadBytes > GRAVITY_DATABASE_EDGE_LIMITS.maxPayloadBytes) {
    return true;
  }
  if (strictLightweightOptIn) {
    return !(r.lightweightOnly === true && r.allowLowResourceEdgeFallback === true);
  }
  return false;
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
  heavyExecution = false,
  isWorkflowOrchestration = false,
  estimatedDurationSeconds = null,
  payloadBytes = null,
  lightweightOnly = false,
  allowLowResourceEdgeFallback = false,
} = {}) {
  const normalizedDomain = String(domain || 'ferna_furnace').trim().toLowerCase();
  const normalizedProvider = normalizeGravityProviderKey(provider);
  const approvedFmrl = userApprovedFmrlFallback === true || explicitUserApproval === true;
  const isAtaxRepo = String(repository || '').trim().toLowerCase() === 'dinilmusick/atax';

  if (isForbiddenComputeProvider(normalizedProvider)) {
    return {
      allowed: false,
      code: 'GRAVITY_HARD_EXCLUSION_CODESPACES',
      reason: 'GitHub Codespaces is categorically forbidden for ATAX compute, deployment, Burrow runtime, workflow execution, and general application endpoint hosting.',
      requiresExplicitUserApproval: false,
      retentionPolicy: null,
    };
  }

  const strictTechneDomain =
    isGeneralTechneCompute ||
    normalizedDomain === 'techne_workflow' ||
    normalizedDomain === 'terra_transient' ||
    normalizedDomain === 'hydra_sync';

  if (strictTechneDomain && isRepoHostCiProvider(normalizedProvider)) {
    return {
      allowed: false,
      code: 'GRAVITY_HARD_EXCLUSION_REPO_HOST_CI',
      reason: `Gravity hard exclusion: repository-host CI provider "${normalizedProvider}" must never be used as general Techne workflow or transient compute.`,
      requiresExplicitUserApproval: false,
      retentionPolicy: null,
    };
  }

  if (
    isDatabaseEdgeFunctionProvider(normalizedProvider) &&
    normalizedDomain !== 'hydra_storage' &&
    isHeavyDatabaseEdgeWorkload(
      {
        heavyExecution,
        isWorkflowOrchestration,
        estimatedDurationSeconds,
        payloadBytes,
        lightweightOnly,
        allowLowResourceEdgeFallback,
      },
      {
        strictLightweightOptIn:
          normalizedDomain === 'techne_workflow' ||
          normalizedDomain === 'hydra_sync' ||
          normalizedDomain === 'terra_transient',
      },
    )
  ) {
    return {
      allowed: false,
      code: 'GRAVITY_HARD_EXCLUSION_DATABASE_EDGE_HEAVY',
      reason: `Gravity hard exclusion: database edge function provider "${normalizedProvider}" cannot be used for heavy or general workflow execution.`,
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
 * Registers all canonical ATAX consumer profiles on top of the pure
 * `shared/gravity/` (`gravity.v1`) ProfileRegistry without modifying the
 * Gravity Engine core.
 */
export function createAtaxGravityProfileRegistry() {
  const registry = createProfileRegistry();

  const codespacesHardRule = {
    id: 'forbid-codespaces-global',
    code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
    reason: 'GitHub Codespaces is categorically forbidden across all ATAX compute, hosting, deployment, and workflow profiles.',
    predicate: (resource) => isForbiddenComputeProvider(resource?.provider),
  };

  const storageOnlyHardRule = {
    id: 'forbid-storage-only-compute-global',
    code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
    reason: 'Object-storage-only providers (Backblaze B2, Tigris, R2, S3) can never execute compute, sandbox, CI, or workflow workloads.',
    predicate: (resource) => isStorageOnlyProvider(resource?.provider),
  };

  registry.extend('compute.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.ferna_furnace,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Ferna Furnace profile loaded on Gravity Engine: ATAX Remote, eligible non-repository CI, dual-use cloud sandboxes (Daytona, E2B, SnapDeploy, Modal, Docker), and explicitly lightweight database edge functions, with fenced last-resort FMRL.',
    hardExclusions: {
      excludedProviders: [...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS, ...GRAVITY_STORAGE_ONLY_PROVIDERS],
      rules: [
        codespacesHardRule,
        storageOnlyHardRule,
        {
          id: 'atax-policy-rule-1',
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
          id: 'atax-policy-rule-2',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Database edge function provider excluded for heavy workload or disallowLowResourceEdgeFallback=true.',
          predicate: (resource, request) => {
            const req = request?.requirements || {};
            const providerKey = normalizeGravityProviderKey(resource.provider);
            return isDatabaseEdgeFunctionProvider(providerKey) && isHeavyDatabaseEdgeWorkload(req, { strictLightweightOptIn: false });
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
      'Terra Burrow persistent hosting profile loaded on Gravity Engine: edge/hosting platforms (Cloudflare, Vercel, Railway, Fly, Render), dual-use cloud sandboxes, and remote hosts. Hard-excludes Codespaces and CI-only runners.',
    hardExclusions: {
      excludedProviders: [
        ...GRAVITY_REPO_HOST_CI_PROVIDERS,
        ...GRAVITY_GENERAL_CI_COMPUTE_PROVIDERS,
        ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
      ],
      rules: [
        codespacesHardRule,
        {
          id: 'terra-burrow-no-ephemeral-ci',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Ephemeral CI-only resources cannot serve as persistent Terra Burrow application hosting.',
          predicate: (resource) => resource?.specs?.executionClass === 'non_repo_ci' || resource?.specs?.executionClass === 'repo_host_ci',
        },
        {
          id: 'terra-burrow-require-persistent-hosting',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Ephemeral compute resources (sandboxes, transient remote workers) cannot serve as persistent Terra Burrow full-stack hosting.',
          predicate: (resource, request) => {
            const req = request?.requirements || {};
            if (req.allowEphemeralSandbox === true) return false;
            const execClass = resource?.specs?.executionClass;
            if (execClass === 'cloud_sandbox' && resource?.specs?.persistence === 'ephemeral') return true;
            if (isAtaxRemoteProvider(resource?.provider) && resource?.specs?.persistence !== 'persistent') return true;
            return false;
          },
        },
        {
          id: 'atax-policy-rule-3',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Database edge function provider excluded because disallowLowResourceEdgeFallback=true or heavy workload.',
          predicate: (resource, request) => {
            const req = request?.requirements || {};
            const providerKey = normalizeGravityProviderKey(resource.provider);
            return isDatabaseEdgeFunctionProvider(providerKey) && isHeavyDatabaseEdgeWorkload(req, { strictLightweightOptIn: false });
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

  registry.extend('compute.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.terra_transient,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Terra transient CLI/backend execution profile: prefers healthy available ATAX Remote workers, non-repository CI (CircleCI, Semaphore, Buildkite, AppVeyor), and eligible transient sandboxes/VMs. Hard-excludes Codespaces, repo-hosted CI, persistent-hosting-only resources, and heavy database edge functions.',
    hardExclusions: {
      excludedProviders: [
        ...GRAVITY_REPO_HOST_CI_PROVIDERS,
        ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
        ...GRAVITY_STORAGE_ONLY_PROVIDERS,
      ],
      rules: [
        codespacesHardRule,
        storageOnlyHardRule,
        {
          id: 'atax-policy-rule-4',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Persistent-hosting-only resource is ineligible for transient CLI/backend execution.',
          predicate: (resource) => resource?.specs?.persistentHostingOnly === true,
        },
        {
          id: 'atax-policy-rule-5',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Database edge function provider excluded for transient CLI/backend execution unless explicitly lightweight.',
          predicate: (resource, request) => {
            const req = request?.requirements || {};
            const providerKey = normalizeGravityProviderKey(resource.provider);
            return isDatabaseEdgeFunctionProvider(providerKey) && isHeavyDatabaseEdgeWorkload(req, { strictLightweightOptIn: true });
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

  registry.extend('compute.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.techne_workflow,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Techne workflow node execution profile: prefers healthy available ATAX Remote workers, non-repository CI (CircleCI, Semaphore, Buildkite, AppVeyor), and verified external cloud sandboxes. The originating ATAX deployment is excluded from its own workflow; peer ATAX deployments may execute compatible bounded chunks.',
    hardExclusions: {
      excludedProviders: [
        ...GRAVITY_REPO_HOST_CI_PROVIDERS,
        ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
        ...GRAVITY_STORAGE_ONLY_PROVIDERS,
        'fmrl',
        'github_fmrl',
      ],
      rules: [
        codespacesHardRule,
        storageOnlyHardRule,
        {
          id: 'atax-policy-rule-6',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Repository-hosted CI is categorically forbidden for general Techne workflow compute.',
          predicate: (resource) => isRepoHostCiProvider(resource?.provider) || resource?.specs?.executionClass === 'repo_host_ci',
        },
        {
          id: 'atax-policy-rule-7',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Persistent-hosting-only resource is ineligible for Techne workflow node compute.',
          predicate: (resource) => resource?.specs?.persistentHostingOnly === true,
        },
        {
          id: 'atax-policy-rule-8',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Supabase / database Edge Functions must not be used for general or heavy Techne workflow execution.',
          predicate: (resource, request) => {
            const req = request?.requirements || {};
            const providerKey = normalizeGravityProviderKey(resource.provider);
            return isDatabaseEdgeFunctionProvider(providerKey) && isHeavyDatabaseEdgeWorkload(req, { strictLightweightOptIn: true });
          },
        },
        {
          id: 'atax-policy-rule-9',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Non-repository CI is skipped for bounded Techne capability/eval nodes when an eligible Cloudflare deployment has capacity.',
          predicate: (resource, request) => {
            if (request?.requirements?.excludeNonRepoCiForBoundedTechne !== true) return false;
            const execClass = String(resource?.specs?.executionClass || resource?.metadata?.targetClass || '').trim();
            return execClass === 'non_repo_ci';
          },
        },
        {
          id: 'atax-policy-rule-10',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Resource targetClass does not match the explicitly requested workflow node placement targetClass.',
          predicate: (resource, request) => {
            const requiredTargetClass = String(request?.requirements?.targetClass || '').trim();
            if (!requiredTargetClass) return false;
            const resTargetClass = String(resource?.metadata?.targetClass || resource?.specs?.targetClass || '').trim();
            return Boolean(resTargetClass && resTargetClass !== requiredTargetClass);
          },
        },
        {
          id: 'atax-policy-rule-11',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Resource does not advertise all required capabilities for this workflow node.',
          predicate: (resource, request) => {
            const requiredCaps = Array.isArray(request?.requirements?.requiredCapabilities)
              ? request.requirements.requiredCapabilities.map((c) => String(c || '').trim()).filter(Boolean)
              : [];
            if (requiredCaps.length === 0) return false;
            const resCaps = new Set((Array.isArray(resource?.capabilities) ? resource.capabilities : []).map((c) => String(c || '').trim()));
            return requiredCaps.some((cap) => !resCaps.has(cap));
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

  registry.extend('compute.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.hydra_sync,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Hydra synchronization and integrity compute profile: prefers healthy available ATAX Remote workers, non-repository CI (CircleCI, Semaphore, Buildkite, AppVeyor), and eligible transient compute. Hard-excludes Codespaces, repo-hosted CI, FMRL, persistent-hosting-only, and heavy database edge functions.',
    hardExclusions: {
      excludedProviders: [
        ...GRAVITY_REPO_HOST_CI_PROVIDERS,
        ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
        ...GRAVITY_STORAGE_ONLY_PROVIDERS,
        'fmrl',
        'github_fmrl',
      ],
      rules: [
        codespacesHardRule,
        storageOnlyHardRule,
        {
          id: 'atax-policy-rule-10',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Persistent-hosting-only resource is ineligible for Hydra synchronization workloads.',
          predicate: (resource) => resource?.specs?.persistentHostingOnly === true,
        },
        {
          id: 'atax-policy-rule-11',
          code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
          reason: 'Database edge functions cannot execute Hydra synchronization or integrity verification jobs.',
          predicate: (resource, request) => {
            const req = request?.requirements || {};
            const providerKey = normalizeGravityProviderKey(resource.provider);
            return isDatabaseEdgeFunctionProvider(providerKey) && isHeavyDatabaseEdgeWorkload(req, { strictLightweightOptIn: true });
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
      excludedProviders: [
        ...GRAVITY_REPO_HOST_CI_PROVIDERS,
        ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
      ],
      rules: [codespacesHardRule],
    },
  });

  registry.extend('intelligence.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.neura_intelligence,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Neura Intelligence Spec profile loaded on Gravity Engine: enforces minimum intelligence thresholds and multi-dimensional reasoning/coding/planning floors.',
    hardExclusions: {
      excludedProviders: [
        ...GRAVITY_REPO_HOST_CI_PROVIDERS,
        ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
      ],
      rules: [codespacesHardRule],
    },
  });

  const indraDecisionOnlyRule = {
    id: 'indra-decision-forbid-generation-only',
    code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
    reason: 'Indra decision profile forbids generation-only providers.',
    predicate: (resource) => {
      const caps = Array.isArray(resource?.capabilities) ? resource.capabilities.map((c) => String(c).toLowerCase()) : [];
      const opClass = String(resource?.metadata?.operationClass || '').toLowerCase();
      const role = String(resource?.metadata?.providerRole || '').toLowerCase();
      return opClass === 'generation' || role === 'generation_only' || caps.includes('generation_only');
    },
  };

  const indraGenerationOnlyRule = {
    id: 'indra-generation-forbid-decision-only',
    code: EXCLUSION_CODES.CUSTOM_EXCLUSION,
    reason: 'Indra generation profile forbids decision-only providers.',
    predicate: (resource) => {
      const caps = Array.isArray(resource?.capabilities) ? resource.capabilities.map((c) => String(c).toLowerCase()) : [];
      const opClass = String(resource?.metadata?.operationClass || '').toLowerCase();
      const role = String(resource?.metadata?.providerRole || '').toLowerCase();
      const providerKey = normalizeGravityProviderKey(resource?.provider);
      return (
        opClass === 'decision'
        || role === 'decision_only'
        || caps.includes('decision_only')
        || providerKey === 'gemini_decisions'
        || providerKey === 'google_decisions'
      );
    },
  };

  registry.extend('intelligence.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.neura_indra_decision,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Neura Indra Decision profile loaded on Gravity Engine: routes structured decision operations exclusively to verified decision-capable providers; never fails over to generation-only endpoints.',
    hardExclusions: {
      excludedProviders: [
        ...GRAVITY_REPO_HOST_CI_PROVIDERS,
        ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
      ],
      rules: [codespacesHardRule, indraDecisionOnlyRule],
    },
  });

  registry.extend('ai_inference.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.neura_indra_generation,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Neura Indra Generation profile loaded on Gravity Engine: routes token-generation operations across Intelligence-Spec-ranked generative providers; never routes to decision-only providers.',
    hardExclusions: {
      excludedProviders: [
        'gemini_decisions',
        'google_decisions',
        ...GRAVITY_REPO_HOST_CI_PROVIDERS,
        ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
      ],
      rules: [codespacesHardRule, indraGenerationOnlyRule],
    },
  });

    registry.extend('storage.default', {
    id: GRAVITY_DOMAIN_PROFILE_IDS.hydra_storage,
    version: GRAVITY_ENGINE_VERSION,
    description:
      'Hydra Storage profile loaded on Gravity Engine: durable git/bucket/database/physical storage routing with CI/ephemeral/FMRL/Codespaces providers hard-excluded.',
    hardExclusions: {
      excludedProviders: [
        ...GRAVITY_REPO_HOST_CI_PROVIDERS,
        ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
        'fmrl',
        'fmrl_disposable_workspace',
        'cloud_shell',
        'ephemeral_ci',
      ],
      rules: [codespacesHardRule],
    },
  });

  return registry;
}

/**
 * Instantiates the pure `shared/gravity/` engine pre-loaded with all ATAX
 * consumer profiles (Ferna, Terra Burrow, Terra Transient, Techne Workflow,
 * Hydra Sync, Hydra Storage, Neura AI Inference, Neura Intelligence).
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
