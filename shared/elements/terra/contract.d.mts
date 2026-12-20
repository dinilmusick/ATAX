export type TerraShardCategory = 'edge' | 'hosting' | 'container' | 'worker';
export type TerraBurrowStatus = 'draft' | 'deploying' | 'active' | 'degraded' | 'paused' | 'offline' | 'archived';
export type TerraBurrowLinkMode = 'endpoint' | 'mcp' | 'ui_embed' | 'webhook';
export type TerraBurrowAction = 'health_check' | 'redeploy' | 'restart' | 'pause' | 'resume';

export interface TerraProviderSpec {
  readonly id: string;
  readonly label: string;
  readonly category: TerraShardCategory;
  readonly vaultProviders: readonly string[];
  readonly defaultUnit: string;
  readonly supportsDualUse: boolean;
  readonly description: string;
}

export interface TerraShardRecord {
  id: string;
  burrowId: string;
  category: TerraShardCategory;
  provider: string;
  providerAccountId: string | null;
  remoteWorkerId: string | null;
  label: string;
  region: string | null;
  enabled: boolean;
  quotaUsed: number | null;
  quotaTotal: number | null;
  quotaUnit: string | null;
  healthStatus: 'healthy' | 'degraded' | 'offline' | 'unknown';
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface TerraBurrowCapabilityLink {
  id: string;
  burrowId: string;
  capabilityId: string;
  capabilitySlug: string;
  capabilityName: string;
  linkMode: TerraBurrowLinkMode;
  endpointPath: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
}

export interface TerraBurrowUsage {
  totalShards: number;
  activeShards: number;
  connectedAccounts: number;
  healthyShards: number;
  byCategory: Record<TerraShardCategory, number>;
  usagePercent: number | null;
  usageState: 'measured' | 'unavailable';
}

export interface TerraBurrowRecord {
  id: string;
  ownerKey: string;
  slug: string;
  name: string;
  description: string;
  appUrl: string | null;
  uiEnabled: boolean;
  coreRepoUrl: string | null;
  furnaceId: string | null;
  status: TerraBurrowStatus;
  healthStatus: 'healthy' | 'degraded' | 'offline' | 'unknown';
  lastDeployedAt: string | null;
  controls: {
    canRedeploy?: boolean;
    canRestart?: boolean;
    canPause?: boolean;
    canOpenUi?: boolean;
  };
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
  shards: TerraShardRecord[];
  linkedCapabilities: TerraBurrowCapabilityLink[];
  usage: TerraBurrowUsage;
}

export declare const TERRA_SHARD_CATEGORIES: readonly TerraShardCategory[];
export declare const TERRA_BURROW_STATUSES: readonly TerraBurrowStatus[];
export declare const TERRA_BURROW_LINK_MODES: readonly TerraBurrowLinkMode[];
export declare const TERRA_BURROW_ACTIONS: readonly TerraBurrowAction[];
export declare const TERRA_PROVIDER_CATALOG: Readonly<Record<string, TerraProviderSpec>>;
export declare const TERRA_GRAVITY_ROUTING_POLICY: Readonly<Record<string, unknown>>;
export declare const TECHNE_WORKFLOW_BURROW_SPEC: Readonly<{
  slug: 'techne-workflow-runtime';
  name: string;
  description: string;
  role: 'canonical_workflow_executor';
  managedBy: 'terra';
  canonicalExecutor: 'techne';
  routingEngine: 'gravity';
  persistent: true;
  systemManaged: true;
  protectedFromDeletion: true;
  protectedFromPause: true;
  uiEnabled: true;
  capabilitySlug: string;
  capabilityName: string;
  capabilityEndpointPath: string;
  capabilityEndpointMethod: string;
  linkMode: TerraBurrowLinkMode;
}>;
export declare const TERRA_BURROW_LIFECYCLE_POLICY: Readonly<{
  ownerElement: 'terra';
  unitName: 'Burrow';
  routingEngine: 'gravity';
  canonicalWorkflowExecutor: 'techne';
  managedLifecycleActions: readonly TerraBurrowAction[];
  persistentSystemBurrows: readonly string[];
}>;
export declare function isPersistentProtectedBurrow(burrow: Record<string, unknown> | null | undefined): boolean;
export declare function buildTechneBurrowSeedInput(options?: {
  appUrl?: string | null;
  coreRepoUrl?: string | null;
  furnaceId?: string | null;
}): Record<string, unknown>;

export declare function normalizeTerraSlug(raw: unknown, fallback?: string): string;
export declare function normalizeTerraProvider(rawProvider: unknown, categoryHint?: string | null): string | null;
export declare function mapVaultProviderToTerraProviders(vaultProviderId: unknown): TerraProviderSpec[];
export declare function validateBurrowInput(input?: Record<string, unknown>): { ok: boolean; errors: string[] };
export declare function validateTerraShardInput(input?: Record<string, unknown>): {
  ok: boolean;
  errors: string[];
  normalizedProvider: string | null;
};
export declare function validateBurrowCapabilityLinkInput(input?: Record<string, unknown>): {
  ok: boolean;
  errors: string[];
  capabilityId: string;
  linkMode: TerraBurrowLinkMode;
};
export declare function calculateBurrowUsage(shards?: TerraShardRecord[]): TerraBurrowUsage;

export declare const TERRA_BURROW_NODE_KIND = 'terra_burrow';
export declare const TERRA_BURROW_NODE_OPERATIONS: readonly ['deploy', 'redeploy', 'health_check', 'invoke', 'restart', 'pause', 'resume', 'inspect'];
export declare const TERRA_COMPATIBLE_INPUT_TYPES: readonly ['hydra_repo', 'hydra_folder', 'furnace_artifact', 'repo_url', 'brain_context'];
export declare function validateTerraBurrowNode(node: Record<string, unknown>): { valid: boolean; errors: string[] };
