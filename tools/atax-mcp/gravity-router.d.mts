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
