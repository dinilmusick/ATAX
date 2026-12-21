import type { HydraCategory, HydraLayoutRole, HydraShardRecord } from './contract.d.ts';

export type HydraLaneKey = 'primary' | `mirror_${number}`;
export type HydraLaneRole = 'primary' | 'mirror';
export type HydraOnboardingBlockReason =
  | 'missing_resource'
  | 'insufficient_permission'
  | 'invalid_credentials'
  | 'unsupported_adapter'
  | 'insufficient_capacity'
  | 'no_matching_lane_policy'
  | 'provider_unavailable'
  | 'failure_domain_conflict'
  | 'awaiting_resource_selection'
  | 'account_disabled'
  | 'account_revoked';

export type HydraAdapterTransportKind =
  | 's3_compatible'
  | 'postgres_backup'
  | 'git_api'
  | 'atax_remote_volume'
  | 'unsupported';

export interface HydraLiveAdapterCapability {
  readonly liveAdapterSupported: boolean;
  readonly transportKind: HydraAdapterTransportKind;
  readonly supportsDiscovery: boolean;
  readonly supportsMultipart: boolean;
  readonly supportsChecksumVerify: boolean;
  readonly supportsDeleteRestore: boolean;
}

export interface HydraLaneRecord {
  laneId: string;
  driveId: string;
  ownerSubject: string;
  laneKey: HydraLaneKey;
  laneRole: HydraLaneRole;
  laneIndex: number;
  label: string;
  required: boolean;
  enabled: boolean;
  minVerifiedCopies: number;
  failureDomainPolicy: {
    requireProviderIndependence?: boolean;
    requireDistinctWorker?: boolean;
  };
  healthStatus: 'healthy' | 'degraded' | 'unconfigured' | 'blocked' | 'offline' | 'unknown';
  lastVerifiedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraRoutingPolicyRecord {
  policyId: string;
  driveId: string;
  ownerSubject: string;
  category: HydraCategory;
  laneKey: HydraLaneKey;
  preferredProviders: string[];
  allowedProviders: string[];
  requiredReplicaCoverage: number;
  requireProviderIndependence: boolean;
  requireDistinctFailureDomain: boolean;
  autoOnboard: boolean;
  autoBackfill: boolean;
  priority: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraAssetLanePlacementRecord {
  placementId: string;
  driveId: string;
  assetId: string;
  ownerSubject: string;
  laneKey: HydraLaneKey;
  desiredShardId: string | null;
  observedShardId: string | null;
  observedObjectKey: string | null;
  observedSha256: string | null;
  observedSizeBytes: number | null;
  verifiedAt: string | null;
  placementState:
    | 'aligned'
    | 'pending_backfill'
    | 'pending_migration'
    | 'migrating'
    | 'verifying'
    | 'retiring_old'
    | 'degraded'
    | 'unprotected'
    | 'tombstoned'
    | 'purged';
  migrationTargetShardId: string | null;
  migrationTargetObjectKey: string | null;
  retryCount: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  nextRetryAt: string | null;
  checkpoint: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraOnboardingEventRecord {
  eventId: string;
  driveId: string;
  ownerSubject: string;
  idempotencyKey: string;
  eventType:
    | 'account_added'
    | 'account_updated'
    | 'account_revoked'
    | 'account_enabled'
    | 'account_disabled'
    | 'periodic_reconcile'
    | 'manual_reconcile';
  provider: string;
  accountAlias: string;
  providerAccountId: string | null;
  status: 'pending' | 'processing' | 'completed' | 'awaiting_selection' | 'blocked' | 'failed' | 'skipped';
  reasonCode: HydraOnboardingBlockReason | string | null;
  reasonDetail: string | null;
  discoveredResources: Array<{
    resourceId: string;
    targetNamespace: string;
    label: string;
    region?: string | null;
    endpoint?: string | null;
    quotaTotalBytes?: number | null;
    quotaUsedBytes?: number | null;
    quotaAvailableBytes?: number | null;
    metadata?: Record<string, unknown>;
  }>;
  assignedLaneKey: HydraLaneKey | null;
  provisionedShardId: string | null;
  attemptCount: number;
  nextRetryAt: string | null;
  leaseId: string | null;
  leaseExpiresAt: string | null;
  checkpoint: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export const HYDRA_LANE_KEY_PATTERN: RegExp;
export const HYDRA_ONBOARDING_BLOCK_REASONS: readonly HydraOnboardingBlockReason[];
export const HYDRA_LIVE_ADAPTER_CAPABILITIES: Record<string, HydraLiveAdapterCapability>;
export const HYDRA_DEFAULT_LANES: ReadonlyArray<Omit<HydraLaneRecord, 'laneId' | 'driveId' | 'ownerSubject' | 'healthStatus' | 'lastVerifiedAt' | 'metadata' | 'createdAt' | 'updatedAt'>>;
export const HYDRA_DEFAULT_ROUTING_POLICIES: ReadonlyArray<Omit<HydraRoutingPolicyRecord, 'policyId' | 'driveId' | 'ownerSubject' | 'metadata' | 'createdAt' | 'updatedAt'>>;

export function getHydraLiveAdapterCapability(provider: string): HydraLiveAdapterCapability;
export function isHydraLiveAdapterSupported(provider: string): boolean;
export function normalizeHydraLaneKey(rawLaneKey?: string | null, fallbackRole?: HydraLayoutRole): HydraLaneKey;
export function isHydraMirrorLaneKey(laneKey?: string | null): boolean;
export function parseHydraLaneIndex(laneKey?: string | null): number;
export function laneKeyToLegacyRole(laneKey: string, category?: HydraCategory): HydraLayoutRole;
export function resolveShardFailureDomainKey(shard: Partial<HydraShardRecord> & { failureDomainKey?: string | null }): string;

export interface HydraMultiLaneDiversityReport {
  diverse: boolean;
  distinctFailureDomains: number;
  byLane: Record<string, {
    laneKey: string;
    label: string;
    shardCount: number;
    failureDomains: string[];
    providerFamilies: string[];
    distinctFailureDomains: number;
  }>;
  violations: Array<{
    code: 'CROSS_LANE_WORKER_OVERLAP' | 'CROSS_LANE_PROVIDER_OVERLAP';
    failureDomain: string;
    lanes: string[];
    message: string;
  }>;
}

export function evaluateMultiLaneFailureDomainDiversity(
  lanes?: Array<Partial<HydraLaneRecord>>,
  shards?: Array<Partial<HydraShardRecord> & { laneKey?: string; failureDomainKey?: string | null }>
): HydraMultiLaneDiversityReport;

export function resolveRoutingPolicyLaneForProvider(input: {
  policies?: Array<Partial<HydraRoutingPolicyRecord>>;
  lanes?: Array<Partial<HydraLaneRecord>>;
  category: HydraCategory;
  provider: string;
  providerFamily?: string;
  workerId?: string | null;
  existingShards?: Array<Partial<HydraShardRecord> & { laneKey?: string; failureDomainKey?: string | null }>;
}): {
  matched: boolean;
  laneKey: HydraLaneKey | null;
  policyId: string | null;
  matchType?: 'preferred' | 'allowed';
  reasonCode: HydraOnboardingBlockReason | null;
  reasonDetail: string;
};

export function evaluateMultiLaneProtectionStatus(input: {
  lanes?: Array<Partial<HydraLaneRecord>>;
  placements?: Array<Partial<HydraAssetLanePlacementRecord>>;
  expectedSha256?: string | null;
}): {
  protectionStatus: 'protected' | 'degraded_mirror_pending' | 'degraded_primary_only' | 'unverified';
  primaryVerified: boolean;
  verifiedMirrorLanes: HydraLaneKey[];
  missingRequiredMirrorLanes: HydraLaneKey[];
  pendingOptionalMirrorLanes: HydraLaneKey[];
  totalVerifiedCopies: number;
};
