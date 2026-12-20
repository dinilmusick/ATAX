export type GravityRoutingDomain = 'ferna_furnace' | 'terra_burrow' | 'neura_inference' | 'hydra_storage';

export interface GravityHardExclusions {
  readonly forbidRepoHostCiForGeneralTechneCompute: true;
  readonly forbidFmrlAsGeneralRouter: true;
  readonly requireExplicitUserApprovalForFmrlFallback: true;
  readonly fenceFmrlToFurnaceLastResortOnly: true;
  readonly forbidFmrlForAtaxRepo: true;
  readonly preserveWeightedAccountDistribution: true;
  readonly preserveAccountIsolation: true;
  readonly zeroCredentialExposure: true;
}

export interface GravityRetentionProtections {
  readonly codespaceMinDeleteAgeDays: number;
  readonly codespaceMinDeleteAgeHours: number;
  readonly codespaceMinDeleteAgeMinutes: number;
  readonly codespaceLifecycleStrategy: 'stop_after_work_delete_after_72h';
  readonly fmrlPoolMinRetentionDays: number;
  readonly fmrlPoolMinRetentionHours: number;
  readonly fmrlPoolMinPrRunsBeforeDelete: number;
  readonly fmrlPoolLifecycleStrategy: 'retain_min_7d_and_2000_pr_runs';
}

export interface GravityHardExclusionResult {
  allowed: boolean;
  code: string | null;
  reason: string | null;
  requiresExplicitUserApproval: boolean;
  retentionPolicy: {
    minRetentionDays: number;
    minRetentionHours: number;
    minPrRunsBeforeDelete: number;
    lifecycleStrategy: string;
  } | null;
}

export declare const GRAVITY_ENGINE_VERSION: '3.0.0';
export declare const GRAVITY_ROUTING_DOMAINS: readonly GravityRoutingDomain[];
export declare const GRAVITY_REPO_HOST_CI_PROVIDERS: readonly string[];
export declare const GRAVITY_HARD_EXCLUSIONS: GravityHardExclusions;
export declare const GRAVITY_RETENTION_PROTECTIONS: GravityRetentionProtections;
export declare const GRAVITY_DOMAIN_PROFILES: Readonly<Record<GravityRoutingDomain, Record<string, unknown>>>;

export declare function normalizeGravityProviderKey(raw: unknown): string;
export declare function isRepoHostCiProvider(provider: unknown): boolean;
export declare function isFmrlProvider(provider: unknown): boolean;
export declare function evaluateGravityHardExclusions(input?: {
  domain?: GravityRoutingDomain | string;
  provider?: string;
  isGeneralTechneCompute?: boolean;
  furnaceContext?: boolean;
  userApprovedFmrlFallback?: boolean;
  explicitUserApproval?: boolean;
  primaryProvidersExhausted?: boolean;
  repository?: string;
}): GravityHardExclusionResult;
export declare function resolveGravityRoutingProfile(domain?: GravityRoutingDomain | string): {
  engine: 'gravity';
  version: '3.0.0';
  profile: Record<string, unknown>;
  hardExclusions: GravityHardExclusions;
  retentionProtections: GravityRetentionProtections;
};
