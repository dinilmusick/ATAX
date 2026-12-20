export interface NormalizedUsageSnapshot {
  capability: string;
  quota_total: number | null;
  quota_used: number | null;
  quota_remaining: number | null;
  unit: string;
  reset_at: string | null;
  observed_at: string | null;
  source: string;
  confidence: 'fresh' | 'stale' | 'estimated_from_observed' | 'unavailable' | 'error';
  fresh: boolean;
  stale: boolean;
  age_seconds: number | null;
  reset_elapsed: boolean;
  hard_limit: number | null;
  soft_limit: number | null;
  concurrency_remaining: number | null;
  rate_limit_remaining: number | null;
  rate_limit_limit: number | null;
  rate_limit_reset_at: string | null;
  rate_limit_reset_elapsed: boolean;
  health_state: 'healthy' | 'degraded' | 'unhealthy';
  consecutive_errors: number;
  note: string | null;
}

export interface ComputeRequestContract {
  capability?: string;
  runtime?: string;
  os?: string;
  architecture?: string;
  cpu?: number;
  memoryMb?: number;
  diskMb?: number;
  persistentStorageMb?: number;
  network?: string;
  timeoutSeconds?: number;
  persistenceRequired?: boolean;
  secretsRequired?: boolean;
  repositorySourceRequired?: boolean;
  requireNativeRepositoryHost?: boolean;
  artifactsRequired?: boolean;
  concurrency?: number;
  region?: string;
  visibility?: 'public' | 'private';
  sourceProvider?: string;
  repository?: string;
  requiresExternalRepoIntegration?: boolean;
  preferredProviders?: string[];
  explicitAccount?: { provider: string; alias: string };
  fmrlAccount?: { provider: string; alias: string };
  securityConstraints?: { requireIsolatedRunner?: boolean; [k: string]: unknown };
  localRuntimeAvailable?: boolean;
  localRuntimeAuthorized?: boolean;
  localRuntimeSufficient?: boolean;
  requireRemoteEvidence?: boolean;
  allowDirectPrivateGithubActions?: boolean;
  useFmrlForGithubPrivate?: boolean;
  forceFmrl?: boolean;
  mode?: string;
  requiresLocalOnly?: boolean;
  ignoreServiceTier?: boolean;
}

export interface GrossProviderPool {
  provider: string;
  service_tier: string;
  unit: string;
  configured_accounts: number;
  eligible_accounts: number;
  accounts_with_known_remaining: number;
  gross_quota_total: number | null;
  gross_quota_remaining: number | null;
  gross_quota_used: number | null;
  pool_abundance_factor: number;
}

export interface RoutingCandidateResult {
  provider: string;
  providerLabel: string;
  alias: string;
  accountId: string | null;
  identity: string | null;
  capability: string;
  service_tier?: string;
  pool_abundance_factor?: number;
  gross_provider_pool?: GrossProviderPool | null;
  eligible: boolean;
  weight: number;
  fitScore: number;
  reasons: string[];
  reason: string;
  remaining_native_quota: number | null;
  quota_total: number | null;
  quota_used: number | null;
  unit: string;
  reset_at: string | null;
  confidence: string;
  health_state: string;
  dispatch_count?: number;
  contract: Record<string, unknown> | null;
  usage: NormalizedUsageSnapshot | null;
}

export interface FmrlWorkspaceAccountRef {
  provider: string;
  alias: string;
  identity: string | null;
  account_id: string | null;
}

export function normalizeUsageSnapshot(
  raw?: Record<string, unknown>,
  manifest?: Record<string, unknown> | null,
  nowMs?: number
): NormalizedUsageSnapshot;

export function evaluateCapabilityEligibility(
  account: Record<string, unknown>,
  capability: string,
  request?: ComputeRequestContract,
  nowMs?: number
): {
  eligible: boolean;
  reasons: string[];
  fitScore: number;
  contract: Record<string, unknown> | null;
  usage: NormalizedUsageSnapshot | null;
};

export function computeCapabilityWeight(
  account: Record<string, unknown>,
  capability: string,
  eligibility: ReturnType<typeof evaluateCapabilityEligibility>,
  request?: ComputeRequestContract
): number;

export function computeGrossProviderPools(
  candidates?: Array<Record<string, unknown>>,
  capability?: string | null
): Record<string, GrossProviderPool>;

export function selectBestAccountForCapability(
  accounts: Array<Record<string, unknown>>,
  capability: string,
  request?: ComputeRequestContract,
  nowMs?: number
): {
  capability: string;
  selected: RoutingCandidateResult | null;
  candidates: RoutingCandidateResult[];
  service_tier: string | null;
  gross_provider_pool: GrossProviderPool | null;
  gross_provider_pools: Record<string, GrossProviderPool>;
  cloud_first_applied: boolean;
  local_compute_minimized: boolean;
  evaluatedAt: string;
};

export function routeCicdExecution(
  accounts: Array<Record<string, unknown>>,
  request?: ComputeRequestContract,
  nowMs?: number
): {
  tier: string;
  execution_mode: string;
  ci_execution_provider: string;
  fmrl_workspace_account: FmrlWorkspaceAccountRef | null;
  selected: Partial<RoutingCandidateResult> | null;
  ranked_candidates: Array<RoutingCandidateResult & { tier: string; execution_mode: string }>;
  candidates: RoutingCandidateResult[];
  fmrl_used: boolean;
  reason: string;
  evaluatedAt: string;
};

export function routeComputeExecution(
  accounts: Array<Record<string, unknown>>,
  request?: ComputeRequestContract,
  nowMs?: number
): {
  capability: string;
  selected: RoutingCandidateResult | null;
  candidates: RoutingCandidateResult[];
  service_tier: string | null;
  gross_provider_pool: GrossProviderPool | null;
  gross_provider_pools: Record<string, GrossProviderPool>;
  cloud_first_applied: boolean;
  local_compute_minimized: boolean;
  evaluatedAt: string;
  contractValidated: Record<string, unknown>;
};

export declare const GRAVITY_STORAGE_PROFILE_ID: 'hydra_storage_v1';
export declare const GRAVITY_STORAGE_PLACEMENT_ALGORITHM: 'weighted_rendezvous_v1';
export declare const GRAVITY_STORAGE_DEFAULT_GIT_SIZE_LIMIT_BYTES: number;
export declare const GRAVITY_STORAGE_CATEGORIES: readonly ['git', 'bucket', 'database', 'physical'];
export declare const GRAVITY_STORAGE_OPERATIONS: readonly [
  'write',
  'read',
  'verify',
  'replicate',
  'heal',
  'restore',
  'delete',
  'retire_mirror',
  'redistribute',
  'sync',
];
export declare const GRAVITY_STORAGE_EXCLUDED_PROVIDERS: readonly string[];

export interface GravityStorageRoutingProfile {
  readonly engine: 'gravity';
  readonly profileId: 'hydra_storage_v1';
  readonly domain: 'storage';
  readonly placementAlgorithm: 'weighted_rendezvous_v1';
  readonly categories: readonly string[];
  readonly operations: readonly string[];
  readonly hardExclusions: {
    readonly nonStorageProviders: readonly string[];
    readonly rejectEphemeralShards: boolean;
    readonly rejectDisabledShards: boolean;
    readonly rejectUnhealthyShardsForWrites: boolean;
    readonly rejectReadOnlyShardsForWrites: boolean;
    readonly enforceH1MirrorIndependence: boolean;
    readonly enforceH2PrivatePhysicalOnly: boolean;
    readonly rejectFabricatedCapacity: boolean;
    readonly enforceLastVerifiedBackupGuard: boolean;
  };
  readonly invariants: {
    readonly mandatoryPrimaryHydrive: boolean;
    readonly noExtraPrimaryClones: boolean;
    readonly independentMirrorRequired: boolean;
    readonly deterministicOrderIndependentPlacement: boolean;
    readonly sha256VerificationRequired: boolean;
    readonly copyAndVerifyBeforeRetire: boolean;
    readonly lastVerifiedBackupProtected: boolean;
  };
}

export declare const GRAVITY_STORAGE_ROUTING_PROFILE: GravityStorageRoutingProfile;

export interface GravityStorageFailureDomainDiversity {
  eligibleMirrorShardCount: number;
  mirrorAccountCount: number;
  mirrorProviderFamilyCount: number;
  sameProviderMultiAccount: boolean;
  level: 'cross_provider' | 'multi_account_same_provider' | 'single_account' | 'none';
  providerFamilies: string[];
  accounts: string[];
}

export interface GravityStorageIneligibleShard {
  shardId: string;
  provider: string;
  providerFamily: string;
  accountAlias: string | null;
  reason: string;
}

export interface GravityStoragePlacementDecision<TShard = Record<string, unknown>> {
  engine: 'gravity';
  profileId: 'hydra_storage_v1';
  algorithm: 'weighted_rendezvous_v1';
  role: 'primary' | 'mirror';
  assetIdentity: string;
  category: string;
  selectedShard: TShard | null;
  selectedCapacityVerified: boolean;
  selectedScore: number | null;
  rankedCandidates: TShard[];
  ineligibleShards: GravityStorageIneligibleShard[];
  failureDomainDiversity: GravityStorageFailureDomainDiversity;
}

export interface GravityStorageDistributionPlan {
  engine: 'gravity';
  profileId: 'hydra_storage_v1';
  algorithm: 'weighted_rendezvous_v1';
  totalActiveAssets: number;
  alignedCount: number;
  migrationsNeeded: number;
  unprotectedCount: number;
  distributionByShard: Record<string, number>;
  failureDomainByCategory: Record<string, GravityStorageFailureDomainDiversity>;
  placements: Array<{
    assetId: string;
    logicalPath: string;
    category: string;
    sizeBytes: number;
    observedMirrorShardId: string | null;
    desiredMirrorShardId: string | null;
    needsMigration: boolean;
    isUnprotected: boolean;
    rankedCandidateShardIds: string[];
    ineligibleShards: GravityStorageIneligibleShard[];
    capacityVerified: boolean;
    score: number | null;
  }>;
}

export function resolveStorageProviderFamily(rawProvider: unknown): string;

export function evaluateStorageFailureDomainDiversity(
  mirrorShards?: Array<Record<string, unknown>>
): GravityStorageFailureDomainDiversity;

export function evaluateStorageCandidateEligibility(
  shard: Record<string, unknown>,
  request?: Record<string, unknown>
): {
  eligible: boolean;
  reason: string | null;
  diag: { shardId: string; provider: string; providerFamily: string; accountAlias: string | null };
  tier?: number;
  weight?: number;
  capacityVerified?: boolean;
  effectiveAvailableBytes?: number | null;
};

export function routeStoragePlacement<TShard = Record<string, unknown>>(
  input?: Record<string, unknown>
): GravityStoragePlacementDecision<TShard>;

export function planStorageDistribution(
  input?: Record<string, unknown>
): GravityStorageDistributionPlan;

export function routeStorageOperation(
  input?: Record<string, unknown>
): Record<string, unknown>;
