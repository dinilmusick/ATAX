export type HydraCategory = 'git' | 'bucket' | 'database' | 'physical';
export type HydraDriveOperation = 'overview' | 'read' | 'write' | 'list' | 'search' | 'delete' | 'restore' | 'sync' | 'preview_onboarding' | 'reconcile_accounts' | 'backfill' | 'rebalance' | 'verify' | 'lane_health';
export type HydraLayoutRole = 'primary' | 'mirror' | 'physical_mirror';
export type HydraSyncScheduleMode = 'manual' | 'daily' | 'three_times_daily' | 'custom';
export type HydraHealthStatus = 'healthy' | 'degraded' | 'offline' | 'error' | 'unknown';
export type HydraCapacityStatus = 'verified' | 'unknown' | 'stale' | 'error';
export type HydraSensitivity = 'standard' | 'private_local_only';

export interface HydraProviderMeta {
  provider: string;
  family: string;
  category: HydraCategory;
  label: string;
  supportsChecksum: boolean;
  requiresAccountAlias: boolean;
  requiresWorkerId: boolean;
}

export interface HydraShardRecord {
  shardId: string;
  driveId: string;
  layoutId: string;
  ownerSubject: string;
  role: HydraLayoutRole;
  laneKey?: string;
  onboardingStatus?: 'manual' | 'auto_provisioned' | 'pending_verification' | 'awaiting_selection' | 'blocked' | 'revoked' | 'evacuating';
  onboardingReason?: string | null;
  adapterSupported?: boolean;
  lastVerifiedAt?: string | null;
  failureDomainKey?: string | null;
  category: HydraCategory;
  provider: string;
  providerFamily: string;
  accountAlias: string | null;
  providerAccountId: string | null;
  credentialRef: string | null;
  workerId: string | null;
  targetNamespace: string;
  basePath: string;
  enabled: boolean;
  writable: boolean;
  healthStatus: HydraHealthStatus;
  quotaTotalBytes: number | null;
  quotaUsedBytes: number | null;
  quotaAvailableBytes: number | null;
  capacityStatus: HydraCapacityStatus;
  capacityMeasuredAt: string | null;
  priority: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraIndependenceViolation {
  code: 'PROVIDER_FAMILY_OVERLAP' | 'PHYSICAL_WORKER_OVERLAP';
  providerFamily?: string;
  workerId?: string;
  primaryShardIds: string[];
  mirrorShardIds: string[];
  message: string;
}

export interface HydraIndependenceReport {
  independent: boolean;
  primaryProviderFamilies: string[];
  mirrorProviderFamilies: string[];
  primaryWorkerIds: string[];
  mirrorWorkerIds: string[];
  overlappingProviders: string[];
  overlappingWorkers: string[];
  violations: HydraIndependenceViolation[];
}

export interface HydraCategorySummary {
  totalShards: number;
  enabledShards: number;
  healthyWritableShards: number;
  verifiedCapacityShards: number;
  unknownCapacityShards: number;
  verifiedTotalBytes: number | null;
  verifiedUsedBytes: number | null;
  verifiedAvailableBytes: number | null;
  capacityVerified: boolean;
}

export interface HydraLayoutCapacitySummary {
  totalShards: number;
  enabledShards: number;
  healthyWritableShards: number;
  connectedAccountCount: number;
  verifiedCapacityShards: number;
  unknownCapacityShards: number;
  staleCapacityShards: number;
  unhealthyShards: number;
  capacityVerified: boolean;
  verifiedTotalBytes: number | null;
  verifiedUsedBytes: number | null;
  verifiedAvailableBytes: number | null;
  byCategory: Record<HydraCategory, HydraCategorySummary>;
}

export interface HydraCategoryParity {
  category: HydraCategory;
  status: 'verified' | 'mismatch' | 'unknown' | 'missing_mirror' | 'missing_primary' | 'unconfigured';
  primaryAvailableBytes: number | null;
  mirrorAvailableBytes: number | null;
  usableAvailableBytes: number | null;
  primaryShards: number;
  mirrorShards: number;
  primaryHealthyShards: number;
  mirrorHealthyShards: number;
  capacityVerified: boolean;
}

export interface HydraCapacityWarning {
  code: string;
  severity: 'warning' | 'error';
  category?: HydraCategory;
  limitingSide?: HydraLayoutRole;
  imbalanceRatio?: number;
  message: string;
}

export interface HydraCapacitySummary {
  parityStatus: 'verified' | 'mismatch' | 'unknown' | 'unconfigured';
  aggregateVerified: boolean;
  usableTotalBytes: number | null;
  usableAvailableBytes: number | null;
  imbalanceRatio: number | null;
  primary: HydraLayoutCapacitySummary;
  mirror: HydraLayoutCapacitySummary;
  categoryParity: Record<HydraCategory, HydraCategoryParity>;
  missingCategories: Array<{ category: HydraCategory; missingOn: HydraLayoutRole }>;
  warnings: HydraCapacityWarning[];
}

export interface HydraAssetClassification {
  category: HydraCategory;
  sensitivity: HydraSensitivity;
  cloudAllowed: boolean;
  reason: string;
}

export interface HydraBackendKeyMapping {
  category: HydraCategory;
  namespace?: string;
  workerId?: string;
  rootDir?: string;
  objectKey: string;
  resolvedAbsolutePath?: string;
  displayUri: string;
}

export const HYDRA_CATEGORIES: readonly HydraCategory[];
export const HYDRA_DRIVE_NODE_KIND: 'hydra_drive';
export const HYDRA_DRIVE_OPERATIONS: readonly HydraDriveOperation[];
export function validateHydraDriveNode(node: unknown): { valid: boolean; errors: string[] };
export function mapVaultProviderToHydraProviders(vaultProviderId: unknown): HydraProviderMeta[];
export const HYDRA_LAYOUT_ROLES: readonly HydraLayoutRole[];
export const HYDRA_SYNC_SCHEDULE_MODES: readonly HydraSyncScheduleMode[];
export const HYDRA_DEFAULT_GIT_SIZE_LIMIT_BYTES: number;
export const HYDRA_DEFAULT_CAPACITY_IMBALANCE_THRESHOLD: number;
export const HYDRA_PROVIDER_CATALOG: Record<string, HydraProviderMeta>;

export function normalizeHydraProvider(rawProvider: unknown, categoryHint?: HydraCategory | null): string;
export function resolveProviderFamily(rawProvider: unknown): string;
export function getHydraProviderMeta(rawProvider: unknown): HydraProviderMeta | null;
export function hasForbiddenHydraCredentials(value: unknown): boolean;
export function assertNoHydraCredentials(value: unknown, contextLabel?: string): void;
export function validateHydraShardInput(shard: unknown): { valid: boolean; errors: string[] };
export function validateProviderIndependence(
  primaryShards?: Partial<HydraShardRecord>[],
  mirrorShards?: Partial<HydraShardRecord>[]
): HydraIndependenceReport;
export function computeHydraCapacitySummary(
  primaryShards?: Partial<HydraShardRecord>[],
  mirrorShards?: Partial<HydraShardRecord>[],
  options?: { imbalanceThreshold?: number }
): HydraCapacitySummary;
export function classifyHydraAsset(input?: {
  logicalPath?: string;
  filename?: string;
  mimeType?: string;
  sizeBytes?: number;
  sensitivity?: HydraSensitivity;
  explicitCategory?: HydraCategory | null;
  folderRule?: { logicalPath: string; defaultCategory?: HydraCategory | null; sensitivity?: HydraSensitivity } | null;
  gitSizeLimitBytes?: number;
  structuredRecord?: boolean;
  tableName?: string | null;
}): HydraAssetClassification;
export function mapLogicalPathToBackendKey(input: {
  logicalPath: string;
  shard: Pick<HydraShardRecord, 'category' | 'provider' | 'targetNamespace' | 'basePath' | 'workerId'>;
}): HydraBackendKeyMapping;
export function resolveScheduleIntervalMinutes(scheduleMode: HydraSyncScheduleMode, customMinutes?: number): number | null;
export function computeNextSyncAt(scheduleMode: HydraSyncScheduleMode, customMinutes?: number, fromDate?: Date): string | null;

export interface HydraMandatoryMirrorCompliance {
  primaryDriveRequired: boolean;
  primaryDriveDeletable: boolean;
  mirrorRequired: boolean;
  hasPrimaryShards: boolean;
  hasMirrorShards: boolean;
  providerIndependent: boolean;
  primaryCategories: HydraCategory[];
  coveredMirrorCategories: HydraCategory[];
  missingMirrorCategories: HydraCategory[];
  compliant: boolean;
  warnings: Array<{ code: string; severity: 'warning' | 'error'; message: string; category?: HydraCategory }>;
}

export const HYDRA_PRIMARY_DRIVE_ALIAS: 'primary';
export const HYDRA_MANDATORY_INVARIANTS: {
  readonly primaryDriveRequired: true;
  readonly primaryDriveDeletable: false;
  readonly mirrorRequired: true;
  readonly workflowDefaultDrive: 'primary';
};
export function resolveMandatoryDriveAlias(driveId?: string | null): string;
export function evaluateMandatoryMirrorCompliance(
  primaryShards?: Partial<HydraShardRecord>[],
  mirrorShards?: Partial<HydraShardRecord>[]
): HydraMandatoryMirrorCompliance;

export interface HydraAutoBackupPolicy {
  readonly enabled: true;
  readonly mandatory: true;
  readonly default: true;
  readonly deterministic: true;
  readonly mode: 'automatic_deterministic';
  readonly direction: 'primary_to_mirror_analogous';
}

export interface HydraAnalogousShardLink {
  linkId: string;
  driveId: string;
  category: HydraCategory;
  primaryShardId: string;
  primaryProvider: string;
  primaryAccountAlias: string | null;
  mirrorShardId: string;
  mirrorProvider: string;
  mirrorAccountAlias: string | null;
  autoReplicate: true;
  replicationMode: 'automatic_deterministic';
  isMandatory: true;
  status: 'active' | 'degraded' | 'pending_mirror';
}

export interface HydraDeterministicLinkageReport {
  policy: HydraAutoBackupPolicy;
  links: HydraAnalogousShardLink[];
  unlinkedPrimaryShards: Array<{
    shardId: string;
    category: HydraCategory;
    provider: string;
    accountAlias: string | null;
    reason: string;
  }>;
  fullyLinked: boolean;
}

export const HYDRA_AUTO_BACKUP_POLICY: HydraAutoBackupPolicy;
export function computeDeterministicAnalogousLinks(
  primaryShards?: Partial<HydraShardRecord>[],
  mirrorShards?: Partial<HydraShardRecord>[],
  driveId?: string
): HydraDeterministicLinkageReport;
export function resolveLinkedMirrorShard(
  primaryShard: Partial<HydraShardRecord> | null | undefined,
  mirrorShards?: Partial<HydraShardRecord>[],
  existingLinks?: Array<{ primaryShardId: string; mirrorShardId: string; category: HydraCategory }>
): HydraShardRecord | null;


export interface HydraMirrorAccountRecommendation {
  provider: string;
  label: string;
  freeTierGb: number;
  freeTierBytes: number;
  accountsNeeded: number;
  addedCapacityGb: number;
}

export interface HydraCapacityParityAlert {
  code: string;
  severity: 'warning' | 'error';
  category?: HydraCategory;
  shardIds?: string[];
  primaryCapacityGb?: number;
  mirrorCapacityGb?: number;
  deficitGb?: number;
  deficitBytes?: number;
  recommendedAccountAdditions?: HydraMirrorAccountRecommendation[];
  message: string;
}

export interface HydraCategoryCapacityParity {
  category: HydraCategory;
  primaryShardCount: number;
  mirrorShardCount: number;
  primaryCapacityBytes: number;
  primaryCapacityGb: number;
  mirrorCapacityBytes: number;
  mirrorCapacityGb: number;
  deficitBytes: number;
  deficitGb: number;
  parityMet: boolean;
  capacitySource: string;
  recommendedAccountAdditions: HydraMirrorAccountRecommendation[];
}

export interface HydraMirrorCapacityParityReport {
  parityMet: boolean;
  totalPrimaryBytes: number;
  totalPrimaryGb: number;
  totalMirrorBytes: number;
  totalMirrorGb: number;
  totalDeficitBytes: number;
  totalDeficitGb: number;
  categories: Record<string, HydraCategoryCapacityParity>;
  thirdMirror: {
    role: 'physical_mirror';
    configured: boolean;
    shardCount: number;
    workerIds: string[];
    capacityBytes: number | null;
    capacityGb: number | null;
  };
  alerts: HydraCapacityParityAlert[];
}

export function getHydraProviderFreeTierBytes(rawProvider: string): number | null;
export function evaluateHydraMirrorCapacityParity(
  primaryShards?: HydraShardRecord[],
  mirrorShards?: HydraShardRecord[],
  physicalMirrorShards?: HydraShardRecord[]
): HydraMirrorCapacityParityReport;

export declare const HYDRA_ASSET_KINDS: readonly ['folder_repo', 'document', 'script', 'media', 'database', 'file'];
export type HydraAssetKind = (typeof HYDRA_ASSET_KINDS)[number];
export interface HydraShardObjectLink {
  role: HydraLayoutRole;
  shardId: string;
  provider: string | null;
  label: string;
  targetNamespace?: string;
  workerId?: string | null;
  objectKey: string | null;
  url: string | null;
}
export interface HydraAssetLinks {
  primary: HydraShardObjectLink | null;
  mirror: HydraShardObjectLink | null;
  physicalMirrors: HydraShardObjectLink[];
}
export interface HydraAssetSearchHit {
  asset: Record<string, unknown>;
  assetId: string;
  logicalPath: string;
  classificationCategory: HydraCategory;
  assetKind: HydraAssetKind;
  tags: string[];
  score: number;
  matchReasons: string[];
  links: HydraAssetLinks;
  primaryUrl: string | null;
  mirrorUrl: string | null;
}
export declare function classifyHydraAssetKind(asset?: Record<string, unknown>): HydraAssetKind;
export declare function deriveHydraAssetTags(asset?: Record<string, unknown>): string[];
export declare function buildHydraShardObjectUrl(shard: Record<string, unknown> | null, objectKey?: string): string | null;
export declare function buildHydraAssetLinks(asset: Record<string, unknown>, shards?: Record<string, unknown>[]): HydraAssetLinks;
export declare function scoreHydraAssetSearchMatch(asset: Record<string, unknown>, rawQuery: string, options?: Record<string, unknown>): {
  score: number;
  matchReasons: string[];
  tags: string[];
  assetKind: HydraAssetKind;
};
export declare function searchHydraAssets(
  assets?: Record<string, unknown>[],
  shards?: Record<string, unknown>[],
  options?: { query?: string; category?: string | null; shardId?: string | null; tags?: string[]; includeDeleted?: boolean; minScore?: number; limit?: number }
): HydraAssetSearchHit[];
export type HydraPlacementState =
  | 'aligned'
  | 'pending_migration'
  | 'migrating'
  | 'verifying'
  | 'retiring_old'
  | 'degraded'
  | 'unprotected';

export declare const HYDRA_PLACEMENT_ALGORITHM: 'weighted_rendezvous_v1';
export declare const HYDRA_PLACEMENT_STATES: readonly HydraPlacementState[];

export interface HydraFailureDomainDiversity {
  eligibleMirrorShardCount: number;
  mirrorAccountCount: number;
  mirrorProviderFamilyCount: number;
  sameProviderMultiAccount: boolean;
  level: 'cross_provider' | 'multi_account_same_provider' | 'single_account' | 'none';
  providerFamilies: string[];
  accounts: string[];
}

export interface HydraIneligibleMirrorShard {
  shardId: string;
  provider: string;
  providerFamily: string;
  accountAlias: string | null;
  reason: string;
}

export interface HydraMirrorPlacementDecision {
  engine: 'gravity';
  profileId: 'hydra_storage_v1';
  algorithm: 'weighted_rendezvous_v1';
  role?: 'primary' | 'mirror';
  assetIdentity: string;
  category: string;
  selectedShard: HydraShardRecord | null;
  selectedCapacityVerified: boolean;
  selectedScore: number | null;
  rankedCandidates: HydraShardRecord[];
  ineligibleShards: HydraIneligibleMirrorShard[];
  failureDomainDiversity: HydraFailureDomainDiversity;
}

export interface HydraAssetPlacementPlanEntry {
  assetId: string;
  logicalPath: string;
  category: HydraCategory;
  sizeBytes: number;
  observedMirrorShardId: string | null;
  desiredMirrorShardId: string | null;
  needsMigration: boolean;
  isUnprotected: boolean;
  rankedCandidateShardIds: string[];
  ineligibleShards: HydraIneligibleMirrorShard[];
  capacityVerified: boolean;
  score: number | null;
}

export interface HydraAutonomousDistributionPlan {
  engine: 'gravity';
  profileId: 'hydra_storage_v1';
  algorithm: 'weighted_rendezvous_v1';
  totalActiveAssets: number;
  alignedCount: number;
  migrationsNeeded: number;
  unprotectedCount: number;
  distributionByShard: Record<string, number>;
  failureDomainByCategory: Record<HydraCategory, HydraFailureDomainDiversity>;
  placements: HydraAssetPlacementPlanEntry[];
}

export declare function evaluateMirrorFailureDomainDiversity(
  mirrorShards?: Partial<HydraShardRecord>[]
): HydraFailureDomainDiversity;

export declare function selectDeterministicMirrorPlacement(input?: {
  asset?: { assetId?: string; logicalPath?: string; sizeBytes?: number; classificationCategory?: HydraCategory; sensitivity?: HydraSensitivity; localOnly?: boolean };
  category?: HydraCategory | null;
  primaryShard?: Partial<HydraShardRecord> | null;
  primaryShards?: Partial<HydraShardRecord>[];
  mirrorShards?: Partial<HydraShardRecord>[];
  currentMirrorShardId?: string | null;
  projectedUsageByShard?: Record<string, number>;
  requireVerifiedCapacity?: boolean;
  gitSizeLimitBytes?: number;
  excludeShardIds?: string[];
}): HydraMirrorPlacementDecision;

export declare function planAutonomousMirrorDistribution(input?: {
  assets?: Array<{
    assetId: string;
    logicalPath: string;
    classificationCategory: HydraCategory;
    sizeBytes?: number;
    protectionStatus?: string;
    primaryShardId?: string | null;
    mirrorShardId?: string | null;
  }>;
  primaryShards?: Partial<HydraShardRecord>[];
  mirrorShards?: Partial<HydraShardRecord>[];
  requireVerifiedCapacity?: boolean;
  gitSizeLimitBytes?: number;
}): HydraAutonomousDistributionPlan;

export {
  GRAVITY_STORAGE_PROFILE_ID,
  GRAVITY_STORAGE_PLACEMENT_ALGORITHM,
  GRAVITY_STORAGE_ROUTING_PROFILE,
  evaluateStorageFailureDomainDiversity,
  evaluateStorageCandidateEligibility,
  routeStoragePlacement,
  planStorageDistribution,
  routeStorageOperation,
} from '../../../tools/atax-mcp/gravity-router.mjs';
export declare const HYDRA_ROUTING_ENGINE: 'gravity';
export declare const HYDRA_ROUTING_PROFILE_ID: 'hydra_storage_v1';

export * from './multi-lane-contract.d.ts';

export type HydraCatalogueProvider = 'supabase_db' | 'neon';
export type HydraCatalogueConnectionStatus =
  | 'awaiting_account'
  | 'awaiting_database'
  | 'connected'
  | 'degraded'
  | 'disabled';

export interface HydraCatalogueBindingRecord {
  bindingId: string;
  driveId: string;
  ownerSubject: string;
  provider: HydraCatalogueProvider;
  accountAlias: string;
  providerAccountId: string | null;
  externalDatabaseRef: string | null;
  schemaVersion: number;
  connectionStatus: HydraCatalogueConnectionStatus;
  lastVerifiedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraCatalogueAccountOption {
  provider: HydraCatalogueProvider;
  vaultProvider: 'supabase' | 'neon';
  accountAlias: string;
  providerAccountId: string | null;
  label: string;
  boundToDriveId: string | null;
  availableForBinding: boolean;
}

export interface HydraCatalogueTableCounts {
  folders: number;
  assets: number;
  placements: number;
  replicas: number;
  policies: number;
  integrityChecks: number;
}

export interface HydraCatalogueBootstrapResult {
  bootstrapped: boolean;
  driveId: string;
  provider: HydraCatalogueProvider;
  accountAlias: string;
  externalDatabaseRef: string;
  schemaVersion: number;
  tablesEnsured: string[];
  alreadyInitialized: boolean;
  verified: boolean;
  verifiedAt: string;
}

export interface HydraCatalogueVerifyResult {
  verified: boolean;
  driveId: string;
  provider: HydraCatalogueProvider;
  accountAlias: string;
  externalDatabaseRef: string;
  schemaVersion: number | null;
  driveIdMatches: boolean;
  ownerMatches: boolean;
  missingTables: string[];
  counts: HydraCatalogueTableCounts;
  verifiedAt: string;
  errorCode?: string | null;
  detail?: string | null;
}

export interface HydraCatalogueMigrationResult {
  migrated: boolean;
  driveId: string;
  bindingId: string;
  provider: HydraCatalogueProvider;
  accountAlias: string;
  externalDatabaseRef: string;
  controlPlaneCounts: HydraCatalogueTableCounts;
  catalogueCounts: HydraCatalogueTableCounts;
  parityVerified: boolean;
  routingActivated: boolean;
  migratedAt: string;
}

export interface HydraCatalogueRecoveryResult {
  recovered: boolean;
  mode: 'replay_to_catalogue' | 'fallback_control_plane';
  driveId: string;
  connectionStatus: HydraCatalogueConnectionStatus;
  replayedCounts?: HydraCatalogueTableCounts;
  parityVerified?: boolean;
  detail: string;
  recoveredAt: string;
}

export interface HydraCatalogueIntegrityCheckRecord {
  checkId: string;
  driveId: string;
  checkType: 'bootstrap' | 'verify' | 'migration' | 'recovery' | 'periodic';
  status: 'passed' | 'degraded' | 'failed';
  detail: string;
  counts: HydraCatalogueTableCounts;
  checkedAt: string;
}

export declare const HYDRA_CATALOGUE_PROVIDERS: readonly HydraCatalogueProvider[];
export declare const HYDRA_CATALOGUE_CONNECTION_STATUSES: readonly HydraCatalogueConnectionStatus[];
export declare const HYDRA_CATALOGUE_SCHEMA_VERSION: number;
export declare const HYDRA_CATALOGUE_REQUIRED_TABLES: readonly string[];
export declare function normalizeHydraCatalogueProvider(rawProvider: unknown): HydraCatalogueProvider | '';
export declare function buildHydraCatalogueTargetKey(
  provider: unknown,
  accountAlias: unknown,
  externalDatabaseRef: unknown
): string | null;
export declare function validateHydraCatalogueBindingInput(input: unknown): {
  valid: boolean;
  errors: string[];
  normalized?: {
    provider: HydraCatalogueProvider;
    accountAlias: string;
    externalDatabaseRef: string | null;
  } | null;
};

export * from './folder-head-shard-contract.mjs';
