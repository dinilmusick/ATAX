import type {
  GravityContractVersion,
  GravityDomain,
  GravityEngine,
  ProfileRegistry,
} from './gravity/index.mjs';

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

export interface GravityLowResourceEdgeFallbackPolicy {
  readonly enabled: boolean;
  readonly providers: readonly string[];
  readonly applicableDomains: readonly ('ferna_furnace' | 'terra_burrow')[];
  readonly useCases: readonly string[];
  readonly preferPrimaryBeforeFallback: boolean;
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

export declare const GRAVITY_CONTRACT_VERSION: GravityContractVersion;
export declare const GRAVITY_DOMAINS: Readonly<Record<string, GravityDomain>>;
export declare const GRAVITY_ENGINE_VERSION: '3.0.0';
export declare const GRAVITY_ROUTING_DOMAINS: readonly GravityRoutingDomain[];
export declare const GRAVITY_DOMAIN_PROFILE_IDS: Readonly<{
  readonly ferna_furnace: 'ferna.furnace.v1';
  readonly terra_burrow: 'terra.burrow.v1';
  readonly neura_inference: 'neura.inference.v1';
  readonly neura_intelligence: 'neura.intelligence.v1';
  readonly neura_indra_decision: 'neura.indra.decision.v1';
  readonly neura_indra_generation: 'neura.indra.generation.v1';
  readonly hydra_storage: 'hydra.storage.v1';
}>;
export declare const GRAVITY_REPO_HOST_CI_PROVIDERS: readonly string[];
export declare const GRAVITY_CLOUD_SANDBOX_PROVIDERS: readonly string[];
export declare const GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS: readonly string[];
export declare const GRAVITY_LOW_RESOURCE_EDGE_FALLBACK_POLICY: GravityLowResourceEdgeFallbackPolicy;
export declare const GRAVITY_HARD_EXCLUSIONS: GravityHardExclusions;
export declare const GRAVITY_RETENTION_PROTECTIONS: GravityRetentionProtections;
export declare const GRAVITY_DOMAIN_PROFILES: Readonly<Record<GravityRoutingDomain, Record<string, unknown>>>;

export declare function normalizeGravityProviderKey(raw: unknown): string;
export declare function isRepoHostCiProvider(provider: unknown): boolean;
export declare function isFmrlProvider(provider: unknown): boolean;
export declare function isCloudSandboxProvider(provider: unknown): boolean;
export declare function isDatabaseEdgeFunctionProvider(provider: unknown): boolean;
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
export declare function createAtaxGravityProfileRegistry(): ProfileRegistry;
export declare function createAtaxGravityEngine(options?: Record<string, unknown>): GravityEngine;
export declare function resolveGravityRoutingProfile(domain?: GravityRoutingDomain | string): {
  engine: 'gravity';
  contractVersion: GravityContractVersion;
  version: '3.0.0';
  gravityDomain: GravityDomain;
  gravityProfileId: string;
  profile: Record<string, unknown>;
  hardExclusions: GravityHardExclusions;
  retentionProtections: GravityRetentionProtections;
};
