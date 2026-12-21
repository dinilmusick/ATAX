export type HydraShardClass = 'git' | 'bucket' | 'database' | 'physical';

export type HydraAssetKind =
  | 'repository'
  | 'folder'
  | 'file'
  | 'database_export'
  | 'bucket'
  | 'backup_manifest';

export type HydraProviderResourceStatus =
  | 'active'
  | 'renamed'
  | 'missing_unconfirmed'
  | 'tombstoned'
  | 'inaccessible'
  | 'auth_error'
  | 'rate_limited'
  | 'suspended'
  | 'unknown';

export type HydraIntraDrivePolicySource =
  | 'default_policy'
  | 'user_opt_in'
  | 'user_disabled'
  | 'system_excluded';

export type HydraIntraDrivePolicyStatus =
  | 'active'
  | 'pending_destination'
  | 'disabled'
  | 'excluded_backup_copy'
  | 'error';

export type HydraIntraDrivePlacementState =
  | 'pending_destination'
  | 'pending_backup'
  | 'backing_up'
  | 'verifying'
  | 'verified'
  | 'degraded'
  | 'failed'
  | 'disabled';

export type HydraIntraDriveVerificationStatus =
  | 'pending'
  | 'verified'
  | 'mismatch'
  | 'failed'
  | 'stale';

export declare const HYDRA_SHARD_CLASSES: readonly HydraShardClass[];
export declare const HYDRA_ASSET_KINDS: readonly HydraAssetKind[];
export declare const HYDRA_INTRA_BACKUP_ROOT_PREFIX: string;
export declare const HYDRA_INTER_MIRROR_ROOT_PREFIX: string;
export declare const HYDRA_INTRA_DRIVE_COMPATIBILITY_MATRIX: Readonly<
  Record<HydraShardClass, readonly HydraShardClass[]>
>;

export declare function normalizeHydraShardClass(input: unknown): HydraShardClass | null;
export declare function isIntraDriveClassCompatible(sourceClass: unknown, targetClass: unknown): boolean;
export declare function assertIntraDriveCrossClassCompatibility(
  sourceClass: unknown,
  targetClass: unknown
): { sourceClass: HydraShardClass; targetClass: HydraShardClass };
export declare function getPreferredIntraDriveTargetClasses(sourceClass: unknown): HydraShardClass[];
export declare function shortDeterministicHash(input: unknown): string;
export declare function isGeneratedBackupPath(pathOrKey: unknown): boolean;

export declare function evaluateDefaultIntraDriveEligibility(asset: {
  sourceShardClass?: string | null;
  category?: string | null;
  provider?: string | null;
  assetKind?: string | null;
  isBackupCopy?: boolean;
  logicalPath?: string | null;
  sourceLocator?: string | null;
}): {
  eligible: boolean;
  policySource: HydraIntraDrivePolicySource;
  policyReason: string;
  sourceShardClass: HydraShardClass;
  defaultTargetClasses: HydraShardClass[];
};

export declare function sanitizeHydraPathSegment(segment: unknown, fallback?: string): string;
export declare function normalizeDeterministicLogicalPath(rawPath: unknown): string;

export declare function buildIntraDriveDestinationMapping(params: {
  sourceClass: string;
  targetClass: string;
  accountAlias?: string;
  logicalAssetId?: string;
  sourceLocator?: string;
  sourceProvider?: string;
  assetName?: string;
  logicalPath?: string;
}): {
  sourceClass: HydraShardClass;
  targetClass: HydraShardClass;
  destinationPrefix: string;
  manifestObjectKey: string;
  payloadObjectKey: string;
};

export declare function buildIntraDriveBackupManifest(params: {
  driveId: string;
  logicalAssetId: string;
  assetKind?: string;
  assetName?: string;
  logicalPath?: string;
  parentAssetId?: string | null;
  sourceClass: string;
  targetClass: string;
  sourceShardId?: string | null;
  sourceProvider?: string;
  sourceAccountAlias?: string;
  sourceProviderResourceId?: string | null;
  sourceLocator?: string;
  sourceRevision?: string | null;
  targetShardId?: string | null;
  targetProvider?: string;
  targetAccountAlias?: string;
  destinationPrefix: string;
  manifestObjectKey: string;
  payloadObjectKey: string;
  contentSha256: string;
  sizeBytes: number;
  mimeType?: string;
  capturedAt?: string;
}): Record<string, unknown>;

export declare function buildManagedHydriveBucketName(
  provider: string,
  accountAlias: string,
  driveId?: string
): string;

export declare function classifyProviderInventoryFailure(
  statusCode: number,
  errorCode?: string,
  message?: string
): {
  resourceStatus: HydraProviderResourceStatus;
  retryable: boolean;
  isDeletionSignal: boolean;
  errorCode: string;
};

export interface HydraTwoPlaneHealthSummary {
  topLevelStatus: 'healthy' | 'degraded' | 'unconfigured';
  blockers: string[];
  interDrive: {
    status: 'healthy' | 'degraded' | 'unconfigured';
    totalAssets: number;
    verifiedAssets: number;
    uncoveredAssets: number;
  };
  intraDrive: {
    status: 'healthy' | 'degraded' | 'pending' | 'not_applicable';
    eligibleAssets: number;
    verifiedAssets: number;
    pendingDestinationAssets: number;
    pendingBackupAssets: number;
    failedAssets: number;
  };
  inventory: {
    totalResources: number;
    activeResources: number;
    errorResources: number;
    unknownCapacityShards: number;
    unsupportedAdapterShards: number;
  };
}

export declare function evaluateTwoPlaneDriveHealth(input: {
  logicalAssets?: Array<Record<string, unknown>>;
  interDrivePlacements?: Array<Record<string, unknown>>;
  intraDrivePolicies?: Array<Record<string, unknown>>;
  intraDrivePlacements?: Array<Record<string, unknown>>;
  providerResources?: Array<Record<string, unknown>>;
  shards?: Array<Record<string, unknown>>;
}): HydraTwoPlaneHealthSummary;
