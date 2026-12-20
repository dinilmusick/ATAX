export declare const GRAVITY_CONTRACT_VERSION: 'gravity.v1';

export type GravityDomain = 'compute' | 'ai_inference' | 'intelligence' | 'hosting' | 'storage';

export type HealthState = 'healthy' | 'degraded' | 'rate_limited' | 'circuit_open' | 'unhealthy' | 'unknown';

export type CostTier = 'free' | 'included' | 'low' | 'standard' | 'premium' | 'scarce';

export type FallbackStrategy =
  | 'fail_closed'
  | 'ordered_ranked'
  | 'degraded_allowed'
  | 'relax_soft_constraints'
  | 'cross_tier';

export type RoutingStatus =
  | 'routed'
  | 'fallback_routed'
  | 'no_eligible_resource'
  | 'invalid_request';

export interface QuotaMetricSnapshot {
  limit?: number;
  used?: number;
  remaining?: number;
  resetAt?: string | number | null;
  updatedAt?: string | number | null;
}

export interface ResourceQuotaSnapshot {
  concurrency?: { limit: number; active?: number };
  updatedAt?: string | number | null;
  metrics?: Record<string, QuotaMetricSnapshot>;
  [metricName: string]: unknown;
}

export interface ResourceCostModel {
  currency?: string;
  tier?: CostTier;
  fixedPerCall?: number;
  perUnit?: number;
  perInputUnit?: number;
  perOutputUnit?: number;
  perGbMonth?: number;
  perHour?: number;
  freeTierRemaining?: number;
}

export interface ResourceHealthSnapshot {
  state?: HealthState;
  latencyMs?: number | null;
  errorRate?: number;
  cooldownUntil?: string | number | null;
  updatedAt?: string | number | null;
  lastFailureReason?: string | null;
}

export interface ResourceDescriptor {
  id: string;
  domain: GravityDomain;
  provider: string;
  account?: string | null;
  name?: string;
  enabled?: boolean;
  region?: string | null;
  regions?: string[];
  dataResidency?: string[];
  privacyBoundary?: string;
  capabilities?: string[];
  tags?: string[];
  tier?: CostTier;
  priority?: number;
  specs?: Record<string, unknown>;
  health?: ResourceHealthSnapshot;
  quotas?: ResourceQuotaSnapshot;
  cost?: ResourceCostModel;
  load?: { active?: number; recentDispatches?: number };
  metadata?: Record<string, unknown>;
  discoveredAt?: string | number | null;
  sourceId?: string | null;
}

export interface HardExclusionRule {
  id: string;
  code?: string;
  reason?: string;
  field?: string;
  op?: 'eq' | 'neq' | 'in' | 'not_in' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'exists';
  value?: unknown;
  predicate?: (resource: ResourceDescriptor, request: RouteRequest) => boolean;
}

export interface HardExclusionPolicy {
  excludedResourceIds?: string[];
  excludedProviders?: string[];
  excludedAccounts?: string[];
  excludedRegions?: string[];
  excludedTags?: string[];
  excludedCapabilities?: string[];
  excludedTiers?: CostTier[];
  allowedProviders?: string[];
  allowedAccounts?: string[];
  allowedRegions?: string[];
  allowedTiers?: CostTier[];
  requiredDataResidency?: string[];
  forbiddenPrivacyBoundaries?: string[];
  rules?: HardExclusionRule[];
}

export interface FallbackPolicy {
  strategy?: FallbackStrategy;
  strategies?: FallbackStrategy[];
  maxAttempts?: number;
  maxFallbacks?: number;
  allowUnknownInFallback?: boolean;
}

export interface RouteRequest {
  domain: GravityDomain;
  profileId?: string;
  candidates?: ResourceDescriptor[];
  requirements?: Record<string, unknown>;
  preferences?: {
    providers?: string[];
    regions?: string[];
    tags?: string[];
  };
  workload?: {
    units?: number;
    inputUnits?: number;
    outputUnits?: number;
    storageGb?: number;
    durationHours?: number;
    concurrency?: number;
    quotaDemand?: Record<string, number>;
  };
  budget?: {
    maxEstimatedCost?: number;
    requireFreeTier?: boolean;
  };
  healthPolicy?: {
    allowDegraded?: boolean;
    allowUnknown?: boolean;
    maxStalenessMs?: number;
    failClosedOnStaleHealth?: boolean;
    maxErrorRate?: number;
    targetLatencyMs?: number;
  };
  quotaPolicy?: {
    reserveRatio?: number;
    maxStalenessMs?: number;
    failClosedOnStale?: boolean;
  };
  exclusions?: HardExclusionPolicy;
  pin?: {
    resourceId?: string;
    provider?: string;
    account?: string;
  };
  fallback?: FallbackPolicy;
  refreshDiscovery?: boolean;
}

export interface PolicyReason {
  code: string;
  reason: string;
  hard: boolean;
  source?: string;
  ruleId?: string;
  softConstraint?: string;
}

export interface CandidateEvaluation {
  resource: ResourceDescriptor;
  eligible: boolean;
  hardExcluded: boolean;
  gravityScore: number;
  scoreBreakdown: {
    health: number;
    quota: number;
    cost: number;
    tier: number;
    quality: number;
    latency: number;
    preference: number;
    spread: number;
  };
  health: {
    effectiveState: HealthState;
    errorRate: number;
    latencyMs: number | null;
  };
  cost: {
    estimatedCost: number;
    currency: string;
    tier: CostTier;
    tierRank: number;
  };
  reasons: PolicyReason[];
}

export interface RouteDecision {
  contractVersion: 'gravity.v1';
  status: RoutingStatus;
  domain: GravityDomain | null;
  profileId: string | null;
  routedAt: string;
  selected: CandidateEvaluation | null;
  rankedCandidates: CandidateEvaluation[];
  excludedCandidates: CandidateEvaluation[];
  fallback: {
    applied: boolean;
    stage: FallbackStrategy | null;
    relaxedConstraints: string[];
    strategiesEvaluated: FallbackStrategy[];
  };
  discovery: {
    totalDiscovered: number;
    invalidCount: number;
    sourceErrors: Array<{ sourceId: string; code: string; message: string }>;
    cacheHit: boolean;
  };
  errors: string[];
}

export interface RoutingProfile {
  id: string;
  domain: GravityDomain;
  version?: string;
  description?: string;
  weights: Partial<Record<'health' | 'quota' | 'cost' | 'tier' | 'quality' | 'latency' | 'preference' | 'spread', number>>;
  healthPolicy?: RouteRequest['healthPolicy'];
  quotaPolicy?: {
    defaultReserveRatio?: number;
    maxStalenessMs?: number;
    failClosedOnStale?: boolean;
  };
  hardExclusions?: HardExclusionPolicy | null;
  defaultFallback?: FallbackPolicy;
  evaluateDomain?: (resource: ResourceDescriptor, request: RouteRequest) => {
    eligible: boolean;
    hardBlocked: boolean;
    qualityScore: number;
    reasons: PolicyReason[];
  };
}

export interface ResourceSource {
  id: string;
  domains?: Array<GravityDomain | '*'>;
  priority?: number;
  timeoutMs?: number;
  discover: (
    query: { domain?: GravityDomain | null; [key: string]: unknown },
    context: { now: number; [key: string]: unknown },
  ) => Promise<ResourceDescriptor[]> | ResourceDescriptor[];
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export declare const GRAVITY_DOMAINS: Readonly<Record<'COMPUTE' | 'AI_INFERENCE' | 'INTELLIGENCE' | 'HOSTING' | 'STORAGE', GravityDomain>>;
export declare const GRAVITY_DOMAIN_LIST: readonly GravityDomain[];
export declare const HEALTH_STATES: Readonly<Record<string, HealthState>>;
export declare const HEALTH_STATE_LIST: readonly HealthState[];
export declare const HEALTH_RANK: Readonly<Record<HealthState, number>>;
export declare const COST_TIERS: Readonly<Record<string, CostTier>>;
export declare const COST_TIER_RANK: Readonly<Record<CostTier, number>>;
export declare const FALLBACK_STRATEGIES: Readonly<Record<string, FallbackStrategy>>;
export declare const FALLBACK_STRATEGY_LIST: readonly FallbackStrategy[];
export declare const ROUTING_STATUS: Readonly<Record<string, RoutingStatus>>;
export declare const EXCLUSION_CODES: Readonly<Record<string, string>>;
export declare const SOFT_CONSTRAINTS: Readonly<Record<string, string>>;
export declare const BUILTIN_ROUTING_PROFILES: Readonly<Record<GravityDomain, RoutingProfile>>;

export declare function validateResourceDescriptor(resource: unknown): ValidationResult;
export declare function validateExclusionPolicy(policy: unknown): ValidationResult;
export declare function validateFallbackPolicy(policy: unknown): ValidationResult;
export declare function validateRouteRequest(request: unknown): ValidationResult;
export declare function validateRoutingProfile(profile: unknown): ValidationResult;
export declare function normalizeResourceDescriptor(raw: ResourceDescriptor): ResourceDescriptor;

export declare function createResourceDiscoveryRegistry(options?: {
  clock?: () => number;
  sources?: ResourceSource[];
  defaultTimeoutMs?: number;
  cacheTtlMs?: number;
}): {
  registerSource(source: ResourceSource): ResourceSource;
  unregisterSource(sourceId: string): boolean;
  listSources(): Array<Omit<ResourceSource, 'discover'>>;
  clearCache(): void;
  discover(query?: Record<string, unknown>, context?: Record<string, unknown>): Promise<{
    discoveredAt: string;
    domain: GravityDomain | null;
    cacheHit: boolean;
    totalDiscovered: number;
    resources: ResourceDescriptor[];
    invalidResources: Array<{ sourceId: string; id: string | null; errors: string[] }>;
    sourcesQueried: Array<Record<string, unknown>>;
    sourceErrors: Array<{ sourceId: string; code: string; message: string }>;
  }>;
};

export declare function createHealthTracker(options?: {
  clock?: () => number;
  circuitFailureThreshold?: number;
  baseCooldownMs?: number;
  maxCooldownMs?: number;
  defaultRateLimitCooldownMs?: number;
}): {
  recordSuccess(resourceId: string, opts?: { latencyMs?: number | null }): Record<string, unknown>;
  recordFailure(resourceId: string, failure?: {
    statusCode?: number | null;
    retryAfterSeconds?: number;
    authFailed?: boolean;
    rateLimited?: boolean;
    code?: string;
    reason?: string;
    message?: string;
    retryable?: boolean;
  }): Record<string, unknown>;
  getState(resourceId: string): Record<string, unknown> | null;
  reset(resourceId?: string): void;
  snapshot(): Record<string, Record<string, unknown>>;
};

export declare function createProfileRegistry(initialProfiles?: RoutingProfile[]): {
  register(profile: RoutingProfile, opts?: { setAsDomainDefault?: boolean }): RoutingProfile;
  extend(baseProfileId: string, overrides?: Partial<RoutingProfile>, opts?: { setAsDomainDefault?: boolean }): RoutingProfile;
  get(profileId: string): RoutingProfile | null;
  getDefaultForDomain(domain: GravityDomain): RoutingProfile | null;
  list(domain?: GravityDomain | null): RoutingProfile[];
};

export declare function createGravityEngine(options?: {
  clock?: () => number;
  discovery?: ReturnType<typeof createResourceDiscoveryRegistry>;
  sources?: ResourceSource[];
  discoveryTimeoutMs?: number;
  discoveryCacheTtlMs?: number;
  profiles?: ReturnType<typeof createProfileRegistry>;
  customProfiles?: RoutingProfile[];
  healthTracker?: ReturnType<typeof createHealthTracker>;
  healthTrackerOptions?: Parameters<typeof createHealthTracker>[0];
  globalHardExclusions?: HardExclusionPolicy;
  defaultFallbackPolicy?: FallbackPolicy;
}): {
  readonly contractVersion: 'gravity.v1';
  readonly discovery: ReturnType<typeof createResourceDiscoveryRegistry>;
  readonly profiles: ReturnType<typeof createProfileRegistry>;
  readonly healthTracker: ReturnType<typeof createHealthTracker>;
  route(request: RouteRequest, options?: { refreshDiscovery?: boolean; bypassCache?: boolean }): Promise<RouteDecision>;
  executeWithFallback<TResult = unknown>(
    request: RouteRequest,
    executor: (
      resource: ResourceDescriptor,
      context: { attempt: number; maxAttempts: number; candidate: CandidateEvaluation; decision: RouteDecision },
    ) => Promise<TResult> | TResult,
    options?: { refreshDiscovery?: boolean; bypassCache?: boolean },
  ): Promise<{
    contractVersion: 'gravity.v1';
    ok: boolean;
    status: RoutingStatus;
    selected: CandidateEvaluation | null;
    result: TResult | null;
    attempts: Array<Record<string, unknown>>;
    decision: RouteDecision;
    error: string | null;
  }>;
};
