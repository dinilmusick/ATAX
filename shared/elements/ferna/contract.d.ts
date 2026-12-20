export type FernaShardCategory = 'ci' | 'container' | 'worker';
export type FernaFurnaceStatus = 'ready' | 'building' | 'active' | 'degraded' | 'paused' | 'archived';

export interface FernaStackProfile {
  readonly id: string;
  readonly label: string;
  readonly language: string;
  readonly framework: string;
}

export interface FernaProviderSpec {
  readonly id: string;
  readonly label: string;
  readonly category: FernaShardCategory;
  readonly vaultProviders: readonly string[];
  readonly defaultUnit: string;
  readonly supportsDualUse: boolean;
  readonly lastResortOnly?: boolean;
  readonly preferenceRank?: number;
  readonly description: string;
}

export interface FernaFmrlPolicy {
  readonly element: 'ferna';
  readonly unitName: 'Furnace';
  readonly routingEngine: 'gravity';
  readonly fmrlIncludedInFurnace: boolean;
  readonly fmrlRetiredAsGeneralRouter: boolean;
  readonly fmrlRequiresExplicitUserApproval: boolean;
  readonly fmrlStronglyFencedFurnaceFallbackOnly: boolean;
  readonly disposablePublicBridgePolicy: 'last_resort_only';
  readonly disposablePublicRepoLastDitchOnly: boolean;
  readonly fmrlPoolMinRetentionDays: number;
  readonly fmrlPoolMinRetentionHours: number;
  readonly fmrlPoolMinPrRunsBeforeDelete: number;
  readonly fmrlPoolLifecycleStrategy: string;
  readonly preferredCiProviders: readonly string[];
  readonly ciPreferenceOrder: readonly string[];
  readonly codespaceMinDeleteAgeDays: number;
  readonly codespaceMinDeleteAgeHours: number;
  readonly codespaceMinDeleteAgeMinutes: number;
  readonly codespaceLifecycleStrategy: 'stop_after_work_delete_after_72h';
}

export interface FernaShardRecord {
  id: string;
  furnaceId: string;
  category: FernaShardCategory;
  provider: string;
  providerAccountId: string | null;
  remoteWorkerId: string | null;
  label: string;
  enabled: boolean;
  quotaUsed: number | null;
  quotaTotal: number | null;
  quotaUnit: string | null;
  healthStatus: 'healthy' | 'degraded' | 'offline' | 'unknown';
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface FernaFurnaceUsage {
  totalShards: number;
  activeShards: number;
  connectedAccounts: number;
  healthyShards: number;
  byCategory: Record<FernaShardCategory, number>;
  usagePercent: number | null;
  usageState: 'measured' | 'unavailable';
}

export interface FernaFurnaceRecord {
  id: string;
  ownerKey: string;
  slug: string;
  name: string;
  description: string;
  stackProfile: string;
  language: string;
  framework: string;
  attachedRepoUrl: string | null;
  attachedRepoBranch: string | null;
  status: FernaFurnaceStatus;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
  shards: FernaShardRecord[];
  usage: FernaFurnaceUsage;
}

export declare const FERNA_SHARD_CATEGORIES: readonly FernaShardCategory[];
export declare const FERNA_FURNACE_STATUSES: readonly FernaFurnaceStatus[];
export declare const FERNA_STACK_PROFILES: readonly FernaStackProfile[];
export declare const FERNA_PROVIDER_CATALOG: Readonly<Record<string, FernaProviderSpec>>;
export declare const FERNA_GRAVITY_ROUTING_POLICY: Readonly<Record<string, unknown>>;
export declare const FERNA_FMRL_POLICY: FernaFmrlPolicy;
export declare const FERNA_DEV_CAPABILITY_PATTERNS: readonly RegExp[];
export declare function isSoftwareDevelopmentCapability(capability: Record<string, unknown> | null | undefined): boolean;

export declare function normalizeFernaSlug(raw: unknown, fallback?: string): string;
export declare function normalizeFernaProvider(rawProvider: unknown, categoryHint?: string | null): string | null;
export declare function mapVaultProviderToFernaProviders(vaultProviderId: unknown): FernaProviderSpec[];
export declare function validateFurnaceInput(input?: Record<string, unknown>): { ok: boolean; errors: string[] };
export declare function validateFernaShardInput(input?: Record<string, unknown>): {
  ok: boolean;
  errors: string[];
  normalizedProvider: string | null;
};
export declare function calculateFurnaceUsage(shards?: FernaShardRecord[]): FernaFurnaceUsage;

export declare const FERNA_FURNACE_NODE_KIND = 'ferna_furnace';
export declare const FERNA_FURNACE_NODE_OPERATIONS: readonly ['run', 'build', 'attach_repo', 'exec_script', 'inspect'];
export declare const FERNA_COMPATIBLE_INPUT_TYPES: readonly ['hydra_repo', 'hydra_folder', 'hydra_file', 'hydra_script', 'brain_context', 'repo_url'];
export declare function validateFernaFurnaceNode(node: Record<string, unknown>): { valid: boolean; errors: string[] };
