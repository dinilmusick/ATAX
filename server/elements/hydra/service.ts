/**
 * Hydra / Hydrive Core Service — Persistence, Invariants, Replication & Recovery.
 *
 * Reuses existing ATAX infrastructure:
 *   - Supabase canonical durable state (public.hydra_* tables with RLS).
 *   - Vault provider account discovery (via createVaultService().getComputeEnvironmentSnapshot()).
 *   - ATAX Remote worker discovery (via createSubstrateService().getLocalComputeEnvironments()).
 *   - Shared Hydra contract (H1 provider independence, H2 capacity parity, H3 zero credentials,
 *     deterministic asset classification, logical folder namespace mapping).
 *   - Storage adapters (Git, Bucket, Physical ATAX Remote) with SHA-256 verification.
 */

import {
  assertNoHydraCredentials,
  classifyHydraAsset,
  computeHydraCapacitySummary,
  computeDeterministicAnalogousLinks,
  computeNextSyncAt,
  evaluateMandatoryMirrorCompliance,
  HYDRA_AUTO_BACKUP_POLICY,
  HYDRA_CATEGORIES,
  HYDRA_PROVIDER_CATALOG,
  mapLogicalPathToBackendKey,
  normalizeHydraProvider,
  resolveLinkedMirrorShard,
  buildHydraAssetLinks,
  classifyHydraAssetKind,
  deriveHydraAssetTags,
  evaluateHydraMirrorCapacityParity,
  evaluateMirrorFailureDomainDiversity,
  GRAVITY_STORAGE_PROFILE_ID,
  planAutonomousMirrorDistribution,
  routeStorageOperation,
  routeStoragePlacement,
  selectDeterministicMirrorPlacement,
  searchHydraAssets,
  type HydraAutonomousDistributionPlan,
  type HydraFailureDomainDiversity,
  type HydraMirrorCapacityParityReport,
  type HydraPlacementState,
  resolveProviderFamily,
  resolveScheduleIntervalMinutes,
  validateHydraShardInput,
  validateProviderIndependence,
  type HydraAutoBackupPolicy,
  type HydraCapacitySummary,
  type HydraCategory,
  type HydraIndependenceReport,
  type HydraLayoutRole,
  type HydraMandatoryMirrorCompliance,
  type HydraSensitivity,
  type HydraShardRecord,
  buildHydraCatalogueTargetKey,
  HYDRA_CATALOGUE_SCHEMA_VERSION,
  normalizeHydraCatalogueProvider,
  validateHydraCatalogueBindingInput,
  type HydraCatalogueAccountOption,
  type HydraCatalogueBindingRecord,
  type HydraCatalogueBootstrapResult,
  type HydraCatalogueConnectionStatus,
  type HydraCatalogueMigrationResult,
  type HydraCatalogueProvider,
  type HydraCatalogueRecoveryResult,
  type HydraCatalogueTableCounts,
  type HydraCatalogueVerifyResult,
  type HydraSyncScheduleMode,
} from '../../../shared/elements/hydra/contract.mjs';
import {
  createHydraCatalogueAdapterRegistry,
  createProductionHydraCatalogueAdapterRegistry,
  type HydraCatalogueAdapterRegistry,
  type HydraCataloguePlacementRow,
  type HydraCataloguePolicyRow,
  type HydraCatalogueReplicaRow,
  type HydraCatalogueTarget,
} from './catalogue-adapters.ts';
import { normalizeVolumePath } from '../../../shared/storage-volume-contract.mjs';
import {
  createHydraAdapterRegistry,
  createLocalWorkerJobRemoteVolumeClient,
  createProductionHydraAdapterRegistry,
  HydraAdapterError,
  sha256Hex,
  type HydraAdapterRegistry,
  type RemoteVolumeClient,
} from './adapters.ts';
import { createLocalWorkerStore } from '../../../tools/atax-mcp/local-worker-store.mjs';
import { createD1Fetch } from '../../../tools/atax-mcp/d1-ledger.mjs';
import {
  HydraMultiLaneOnboardingEngine,
  InMemoryHydraMultiLaneStore,
  SupabaseHydraMultiLaneStore,
  type HydraAccountLifecycleEventInput,
  type HydraLaneTileSummary,
  type HydraMultiLaneStore,
  type HydraOnboardingResult,
  type HydraUnusableAccountDiagnostic,
} from './onboarding.ts';
import {
  evaluateTwoPlaneDriveHealth,
  type HydraShardClass,
  type HydraTwoPlaneHealthSummary,
} from '../../../shared/elements/hydra/inventory-intra-drive-contract.mjs';
import {
  HydraAccountInventoryEngine,
  InMemoryHydraInventoryStore,
  SupabaseHydraInventoryStore,
  type HydraAccountInventoryEnumerator,
  type HydraIntraDrivePlacementRecord,
  type HydraIntraDrivePolicyRecord,
  type HydraInventoryCursorRecord,
  type HydraInventoryStore,
  type HydraProviderResourceRecord,
  type HydraSchedulerCheckpointRecord,
} from './inventory.ts';
import {
  HydraIntraDriveBackupEngine,
  type HydraIntraDriveAssetView,
} from './intra-drive.ts';
import {
  HydraDurableScheduler,
  type HydraSchedulerCycleOptions,
  type HydraSchedulerCycleResult,
} from './scheduler.ts';
import type {
  HydraAssetLanePlacementRecord,
  HydraLaneKey,
  HydraLaneRecord,
  HydraMultiLaneDiversityReport,
  HydraOnboardingEventRecord,
  HydraRoutingPolicyRecord,
} from '../../../shared/elements/hydra/contract.mjs';
import { createSubstrateService } from '../../supabaseSubstrate.ts';
import { createVaultService } from '../../supabaseVault.ts';

export interface HydraDriveRecord {
  driveId: string;
  ownerSubject: string;
  name: string;
  isPrimary?: boolean;
  isMandatory?: boolean;
  mirrorRequired?: boolean;
  autoBackupEnabled?: boolean;
  autoBackupMode?: 'automatic_deterministic';
  status: 'healthy' | 'degraded' | 'unconfigured' | 'blocked' | 'syncing';
  syncScheduleMode: HydraSyncScheduleMode;
  syncIntervalMinutes: number;
  tombstoneRetentionDays: number;
  lastSyncAt: string | null;
  lastVerifiedAt: string | null;
  nextSyncAt: string | null;
  activeSyncLeaseId: string | null;
  activeSyncLeaseExpiresAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraLayoutRecord {
  layoutId: string;
  driveId: string;
  ownerSubject: string;
  role: HydraLayoutRole;
  label: string;
  createdAt: string;
  updatedAt: string;
}

export interface HydraFolderRecord {
  folderId: string;
  driveId: string;
  ownerSubject: string;
  logicalPath: string;
  defaultCategory: HydraCategory | null;
  sensitivity: HydraSensitivity;
  backendNamespaceMap: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraAssetRecord {
  assetId: string;
  driveId: string;
  ownerSubject: string;
  logicalPath: string;
  folderPath: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  classificationCategory: HydraCategory;
  classificationReason: string;
  sensitivity: HydraSensitivity;
  protectionStatus:
    | 'protected'
    | 'degraded_mirror_pending'
    | 'degraded_primary_only'
    | 'unverified'
    | 'tombstoned'
    | 'deleted'
    | 'error';
  primaryShardId: string | null;
  primaryObjectKey: string | null;
  primaryVerifiedAt: string | null;
  mirrorShardId: string | null;
  mirrorObjectKey: string | null;
  mirrorVerifiedAt: string | null;
  desiredMirrorShardId?: string | null;
  placementState?: HydraPlacementState;
  placementVersion?: number;
  placementUpdatedAt?: string | null;
  migrationTargetShardId?: string | null;
  migrationTargetObjectKey?: string | null;
  retryCount?: number;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
  nextRetryAt?: string | null;
  version: number;
  idempotencyKey: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraReplicationRecord {
  replicationId: string;
  driveId: string;
  assetId: string;
  ownerSubject: string;
  sourceShardId: string | null;
  targetShardId: string | null;
  previousMirrorShardId?: string | null;
  previousMirrorObjectKey?: string | null;
  operation: 'write' | 'sync' | 'verify' | 'restore' | 'tombstone_purge' | 'rebalance' | 'retire';
  status: 'pending' | 'in_progress' | 'verified' | 'failed' | 'retrying' | 'aborted';
  expectedChecksum: string | null;
  verifiedChecksum: string | null;
  verifiedSizeBytes: number | null;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  idempotencyKey: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  checkpoint: Record<string, unknown>;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HydraTombstoneRecord {
  tombstoneId: string;
  driveId: string;
  assetId: string;
  ownerSubject: string;
  logicalPath: string;
  sha256Checksum: string;
  sizeBytes: number;
  primaryShardId: string | null;
  primaryObjectKey: string | null;
  mirrorShardId: string | null;
  mirrorObjectKey: string | null;
  deletedBy: string;
  reason: string | null;
  deletedAt: string;
  retainUntil: string;
  mirrorDeleteStatus: 'retained' | 'ready_to_purge' | 'purged' | 'restored';
  restoredAt: string | null;
  purgedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HydraSyncRunRecord {
  runId: string;
  driveId: string;
  ownerSubject: string;
  triggerType: 'manual' | 'scheduled' | 'recovery';
  status: 'queued' | 'running' | 'completed' | 'completed_with_warnings' | 'failed' | 'interrupted' | 'cancelled';
  leaseId: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  checkpointCursor: string | null;
  assetsScanned: number;
  assetsSynced: number;
  assetsVerified: number;
  assetsFailed: number;
  assetsSkipped: number;
  assetsMigrated?: number;
  assetsRetired?: number;
  placementReconciled?: boolean;
  tombstonesProcessed: number;
  providerIndependenceVerified: boolean;
  capacityParityVerified: boolean;
  warnings: Array<{ code: string; message: string; severity?: string }>;
  outcomes: Array<{ assetId: string; logicalPath: string; outcome: string; detail?: string }>;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HydraConnectedAccountOption {
  provider: string;
  providerFamily: string;
  category: HydraCategory;
  accountAlias: string;
  label: string;
  healthy: boolean;
}

export interface HydraRemoteWorkerOption {
  workerId: string;
  displayName: string;
  platform: string;
  online: boolean;
  lastHeartbeatAt: string | null;
}

export interface HydraShardLinkRecord {
  linkId: string;
  driveId: string;
  ownerSubject: string;
  category: HydraCategory;
  primaryShardId: string;
  mirrorShardId: string;
  autoReplicate: boolean;
  replicationMode: 'automatic_deterministic';
  isMandatory: boolean;
  status: 'active' | 'degraded' | 'pending_mirror';
  lastReplicatedAt: string | null;
  lastVerifiedChecksum: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraOverview {
  drive: HydraDriveRecord;
  layouts: {
    primary: HydraLayoutRecord;
    mirror: HydraLayoutRecord;
    physicalMirror?: HydraLayoutRecord;
  };
  shards: {
    primary: HydraShardRecord[];
    mirror: HydraShardRecord[];
    physicalMirror?: HydraShardRecord[];
  };
  independence: HydraIndependenceReport;
  mandatoryPolicy: HydraMandatoryMirrorCompliance;
  autoBackup: HydraAutoBackupPolicy;
  shardLinks: HydraShardLinkRecord[];
  capacity: HydraCapacitySummary;
  capacityParity?: HydraMirrorCapacityParityReport;
  placementSummary?: {
    algorithm: string;
    totalActiveAssets: number;
    alignedCount: number;
    migrationsNeeded: number;
    unprotectedCount: number;
    distributionByShard: Record<string, number>;
    failureDomainByCategory: Record<HydraCategory, HydraFailureDomainDiversity>;
  };
  folders: HydraFolderRecord[];
  assets: HydraAssetRecord[];
  tombstones: HydraTombstoneRecord[];
  recentSyncRuns: HydraSyncRunRecord[];
  warnings: Array<{ code: string; severity: 'warning' | 'error'; message: string; category?: HydraCategory }>;
  availableProviders: typeof HYDRA_PROVIDER_CATALOG;
  connectedAccounts: HydraConnectedAccountOption[];
  remoteWorkers: HydraRemoteWorkerOption[];
  lanes?: HydraLaneRecord[];
  routingPolicies?: HydraRoutingPolicyRecord[];
  laneTiles?: HydraLaneTileSummary[];
  multiLaneDiversity?: HydraMultiLaneDiversityReport;
  unusableAccounts?: HydraUnusableAccountDiagnostic[];
  recentOnboardingEvents?: HydraOnboardingEventRecord[];
  scheduleHealth?: {
    stale: boolean;
    lastSyncAt: string | null;
    nextSyncAt: string | null;
    detail: string;
  };
  inventorySummary?: {
    resources: HydraProviderResourceRecord[];
    cursors: HydraInventoryCursorRecord[];
    totalResources: number;
    activeResources: number;
    errorResources: number;
  };
  intraDriveSummary?: {
    policies: HydraIntraDrivePolicyRecord[];
    placements: HydraIntraDrivePlacementRecord[];
    eligibleCount: number;
    verifiedCount: number;
    pendingDestinationCount: number;
    failedCount: number;
  };
  schedulerState?: HydraSchedulerCheckpointRecord | null;
  twoPlaneHealth?: HydraTwoPlaneHealthSummary;
  catalogueBinding?: HydraCatalogueBindingRecord | null;
  eligibleCatalogueAccounts?: HydraCatalogueAccountOption[];
  catalogueStatus?: {
    state: HydraCatalogueConnectionStatus;
    routingActive: boolean;
    parityVerified: boolean;
    lastVerifiedAt: string | null;
    source: 'external_catalogue' | 'control_plane';
  };
}

export class HydraServiceError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code = 'HYDRA_ERROR',
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'HydraServiceError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface HydraPersistenceStore {
  getDriveByOwner(ownerSubject: string): Promise<HydraDriveRecord | null>;
  saveDrive(drive: HydraDriveRecord): Promise<HydraDriveRecord>;
  listLayouts(driveId: string): Promise<HydraLayoutRecord[]>;
  saveLayout(layout: HydraLayoutRecord): Promise<HydraLayoutRecord>;
  listShards(driveId: string): Promise<HydraShardRecord[]>;
  saveShard(shard: HydraShardRecord): Promise<HydraShardRecord>;
  deleteShard(driveId: string, shardId: string): Promise<boolean>;
  listFolders(driveId: string): Promise<HydraFolderRecord[]>;
  saveFolder(folder: HydraFolderRecord): Promise<HydraFolderRecord>;
  listAssets(driveId: string): Promise<HydraAssetRecord[]>;
  getAsset(driveId: string, assetId: string): Promise<HydraAssetRecord | null>;
  getAssetByPath(driveId: string, logicalPath: string): Promise<HydraAssetRecord | null>;
  saveAsset(asset: HydraAssetRecord): Promise<HydraAssetRecord>;
  listReplications(driveId: string): Promise<HydraReplicationRecord[]>;
  saveReplication(rep: HydraReplicationRecord): Promise<HydraReplicationRecord>;
  listTombstones(driveId: string): Promise<HydraTombstoneRecord[]>;
  saveTombstone(tombstone: HydraTombstoneRecord): Promise<HydraTombstoneRecord>;
  listSyncRuns(driveId: string, limit?: number): Promise<HydraSyncRunRecord[]>;
  saveSyncRun(run: HydraSyncRunRecord): Promise<HydraSyncRunRecord>;
  listShardLinks?(driveId: string): Promise<HydraShardLinkRecord[]>;
  saveShardLink?(link: HydraShardLinkRecord): Promise<HydraShardLinkRecord>;
  deleteShardLink?(driveId: string, linkId: string): Promise<boolean>;
  getCatalogueBinding?(driveId: string): Promise<HydraCatalogueBindingRecord | null>;
  listCatalogueBindings?(ownerSubject?: string): Promise<HydraCatalogueBindingRecord[]>;
  saveCatalogueBinding?(binding: HydraCatalogueBindingRecord): Promise<HydraCatalogueBindingRecord>;
}

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`;
}

export class InMemoryHydraStore implements HydraPersistenceStore {
  private readonly drives = new Map<string, HydraDriveRecord>();
  private readonly layouts = new Map<string, HydraLayoutRecord>();
  private readonly shards = new Map<string, HydraShardRecord>();
  private readonly folders = new Map<string, HydraFolderRecord>();
  private readonly assets = new Map<string, HydraAssetRecord>();
  private readonly replications = new Map<string, HydraReplicationRecord>();
  private readonly tombstones = new Map<string, HydraTombstoneRecord>();
  private readonly syncRuns = new Map<string, HydraSyncRunRecord>();
  private readonly shardLinks = new Map<string, HydraShardLinkRecord>();
  private readonly catalogueBindings = new Map<string, HydraCatalogueBindingRecord>();

  async getDriveByOwner(ownerSubject: string): Promise<HydraDriveRecord | null> {
    for (const d of this.drives.values()) {
      if (d.ownerSubject === ownerSubject) return { ...d };
    }
    return null;
  }

  async saveDrive(drive: HydraDriveRecord): Promise<HydraDriveRecord> {
    const copy = { ...drive };
    this.drives.set(drive.driveId, copy);
    return { ...copy };
  }

  async listLayouts(driveId: string): Promise<HydraLayoutRecord[]> {
    return [...this.layouts.values()].filter((l) => l.driveId === driveId).map((l) => ({ ...l }));
  }

  async saveLayout(layout: HydraLayoutRecord): Promise<HydraLayoutRecord> {
    const copy = { ...layout };
    this.layouts.set(layout.layoutId, copy);
    return { ...copy };
  }

  async listShards(driveId: string): Promise<HydraShardRecord[]> {
    return [...this.shards.values()]
      .filter((s) => s.driveId === driveId)
      .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt))
      .map((s) => ({ ...s }));
  }

  async saveShard(shard: HydraShardRecord): Promise<HydraShardRecord> {
    const copy = { ...shard };
    this.shards.set(shard.shardId, copy);
    return { ...copy };
  }

  async deleteShard(driveId: string, shardId: string): Promise<boolean> {
    const existing = this.shards.get(shardId);
    if (!existing || existing.driveId !== driveId) return false;
    return this.shards.delete(shardId);
  }

  async listFolders(driveId: string): Promise<HydraFolderRecord[]> {
    return [...this.folders.values()]
      .filter((f) => f.driveId === driveId)
      .sort((a, b) => a.logicalPath.localeCompare(b.logicalPath))
      .map((f) => ({ ...f }));
  }

  async saveFolder(folder: HydraFolderRecord): Promise<HydraFolderRecord> {
    const copy = { ...folder };
    this.folders.set(folder.folderId, copy);
    return { ...copy };
  }

  async listAssets(driveId: string): Promise<HydraAssetRecord[]> {
    return [...this.assets.values()]
      .filter((a) => a.driveId === driveId)
      .sort((a, b) => a.logicalPath.localeCompare(b.logicalPath))
      .map((a) => ({ ...a }));
  }

  async getAsset(driveId: string, assetId: string): Promise<HydraAssetRecord | null> {
    const found = this.assets.get(assetId);
    if (!found || found.driveId !== driveId) return null;
    return { ...found };
  }

  async getAssetByPath(driveId: string, logicalPath: string): Promise<HydraAssetRecord | null> {
    for (const a of this.assets.values()) {
      if (a.driveId === driveId && a.logicalPath === logicalPath) return { ...a };
    }
    return null;
  }

  async saveAsset(asset: HydraAssetRecord): Promise<HydraAssetRecord> {
    const copy = { ...asset };
    this.assets.set(asset.assetId, copy);
    return { ...copy };
  }

  async listReplications(driveId: string): Promise<HydraReplicationRecord[]> {
    return [...this.replications.values()]
      .filter((r) => r.driveId === driveId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => ({ ...r }));
  }

  async saveReplication(rep: HydraReplicationRecord): Promise<HydraReplicationRecord> {
    const copy = { ...rep };
    this.replications.set(rep.replicationId, copy);
    return { ...copy };
  }

  async listTombstones(driveId: string): Promise<HydraTombstoneRecord[]> {
    return [...this.tombstones.values()]
      .filter((t) => t.driveId === driveId)
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
      .map((t) => ({ ...t }));
  }

  async saveTombstone(tombstone: HydraTombstoneRecord): Promise<HydraTombstoneRecord> {
    const copy = { ...tombstone };
    this.tombstones.set(tombstone.tombstoneId, copy);
    return { ...copy };
  }

  async listSyncRuns(driveId: string, limit = 20): Promise<HydraSyncRunRecord[]> {
    return [...this.syncRuns.values()]
      .filter((r) => r.driveId === driveId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async saveSyncRun(run: HydraSyncRunRecord): Promise<HydraSyncRunRecord> {
    const copy = { ...run };
    this.syncRuns.set(run.runId, copy);
    return { ...copy };
  }

  async listShardLinks(driveId: string): Promise<HydraShardLinkRecord[]> {
    return [...this.shardLinks.values()]
      .filter((l) => l.driveId === driveId)
      .sort((a, b) => a.category.localeCompare(b.category) || a.linkId.localeCompare(b.linkId))
      .map((l) => ({ ...l }));
  }

  async saveShardLink(link: HydraShardLinkRecord): Promise<HydraShardLinkRecord> {
    const copy = { ...link };
    this.shardLinks.set(link.linkId, copy);
    return { ...copy };
  }

  async deleteShardLink(driveId: string, linkId: string): Promise<boolean> {
    const existing = this.shardLinks.get(linkId);
    if (!existing || existing.driveId !== driveId) return false;
    return this.shardLinks.delete(linkId);
  }

  async getCatalogueBinding(driveId: string): Promise<HydraCatalogueBindingRecord | null> {
    const found = this.catalogueBindings.get(driveId);
    return found ? { ...found, metadata: { ...found.metadata } } : null;
  }

  async listCatalogueBindings(ownerSubject?: string): Promise<HydraCatalogueBindingRecord[]> {
    return [...this.catalogueBindings.values()]
      .filter((b) => !ownerSubject || b.ownerSubject === ownerSubject)
      .map((b) => ({ ...b, metadata: { ...b.metadata } }));
  }

  async saveCatalogueBinding(binding: HydraCatalogueBindingRecord): Promise<HydraCatalogueBindingRecord> {
    const copy: HydraCatalogueBindingRecord = { ...binding, metadata: { ...binding.metadata } };
    this.catalogueBindings.set(binding.driveId, copy);
    return { ...copy, metadata: { ...copy.metadata } };
  }
}

export class SupabaseHydraStore implements HydraPersistenceStore {
  private readonly baseUrl: string;
  private readonly serviceKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(supabaseUrl: string, serviceKey: string, fetchImpl: typeof fetch = fetch) {
    this.baseUrl = supabaseUrl.replace(/\/+$/, '');
    this.serviceKey = serviceKey;
    this.fetchImpl =
      fetchImpl === globalThis.fetch
        ? (input, init) => globalThis.fetch(input, init)
        : (input, init) => fetchImpl(input, init);
  }

  createMultiLaneStore(): SupabaseHydraMultiLaneStore {
    return new SupabaseHydraMultiLaneStore(this.baseUrl, this.serviceKey, this.fetchImpl);
  }

  createInventoryStore(): SupabaseHydraInventoryStore {
    return new SupabaseHydraInventoryStore(this.baseUrl, this.serviceKey, this.fetchImpl);
  }

  private async request<T>(
    table: string,
    {
      method = 'GET',
      query = '',
      body,
      prefer,
    }: { method?: string; query?: string; body?: unknown; prefer?: string } = {}
  ): Promise<T> {
    const url = `${this.baseUrl}/rest/v1/${table}${query ? `?${query}` : ''}`;
    const headers: Record<string, string> = {
      apikey: this.serviceKey,
      Authorization: `Bearer ${this.serviceKey}`,
      'Content-Type': 'application/json',
    };
    if (prefer) headers.Prefer = prefer;
    const resp = await this.fetchImpl(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!resp.ok) {
      throw new HydraServiceError(
        `Supabase persistence error on ${table} (HTTP ${resp.status}).`,
        'SUPABASE_PERSISTENCE_ERROR',
        502
      );
    }
    if (resp.status === 204) return [] as unknown as T;
    return (await resp.json()) as T;
  }

  async getDriveByOwner(ownerSubject: string): Promise<HydraDriveRecord | null> {
    const rows = await this.request<Record<string, any>[]>('hydra_drives', {
      query: `owner_subject=eq.${encodeURIComponent(ownerSubject)}&order=is_primary.desc,updated_at.desc&limit=1`,
    });
    return rows[0] ? mapDriveRow(rows[0]) : null;
  }

  async saveDrive(drive: HydraDriveRecord): Promise<HydraDriveRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_drives', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        drive_id: drive.driveId,
        owner_subject: drive.ownerSubject,
        name: drive.name,
        is_primary: drive.isPrimary ?? true,
        is_mandatory: drive.isMandatory ?? true,
        mirror_required: drive.mirrorRequired ?? true,
        auto_backup_enabled: drive.autoBackupEnabled ?? true,
        auto_backup_mode: drive.autoBackupMode ?? 'automatic_deterministic',
        status: drive.status,
        sync_schedule_mode: drive.syncScheduleMode,
        sync_interval_minutes: drive.syncIntervalMinutes,
        tombstone_retention_days: drive.tombstoneRetentionDays,
        last_sync_at: drive.lastSyncAt,
        last_verified_at: drive.lastVerifiedAt,
        next_sync_at: drive.nextSyncAt,
        active_sync_lease_id: drive.activeSyncLeaseId,
        active_sync_lease_expires_at: drive.activeSyncLeaseExpiresAt,
        metadata: drive.metadata,
        created_at: drive.createdAt,
        updated_at: drive.updatedAt,
      },
    });
    return rows[0] ? mapDriveRow(rows[0]) : drive;
  }

  async listLayouts(driveId: string): Promise<HydraLayoutRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_layouts', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}`,
    });
    return rows.map(mapLayoutRow);
  }

  async saveLayout(layout: HydraLayoutRecord): Promise<HydraLayoutRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_layouts', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        layout_id: layout.layoutId,
        drive_id: layout.driveId,
        owner_subject: layout.ownerSubject,
        role: layout.role,
        label: layout.label,
        created_at: layout.createdAt,
        updated_at: layout.updatedAt,
      },
    });
    return rows[0] ? mapLayoutRow(rows[0]) : layout;
  }

  async listShards(driveId: string): Promise<HydraShardRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_shards', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=priority.asc,created_at.asc`,
    });
    return rows.map(mapShardRow);
  }

  async saveShard(shard: HydraShardRecord): Promise<HydraShardRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_shards', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        shard_id: shard.shardId,
        drive_id: shard.driveId,
        layout_id: shard.layoutId,
        owner_subject: shard.ownerSubject,
        role: shard.role,
        category: shard.category,
        provider: shard.provider,
        provider_family: shard.providerFamily,
        account_alias: shard.accountAlias,
        provider_account_id: shard.providerAccountId,
        credential_ref: shard.credentialRef,
        worker_id: shard.workerId,
        target_namespace: shard.targetNamespace,
        base_path: shard.basePath,
        enabled: shard.enabled,
        writable: shard.writable,
        health_status: shard.healthStatus,
        quota_total_bytes: shard.quotaTotalBytes,
        quota_used_bytes: shard.quotaUsedBytes,
        quota_available_bytes: shard.quotaAvailableBytes,
        capacity_status: shard.capacityStatus,
        capacity_measured_at: shard.capacityMeasuredAt,
        priority: shard.priority,
        lane_key: shard.laneKey ?? (shard.role === 'primary' ? 'primary' : shard.role === 'physical_mirror' ? 'mirror_2' : 'mirror_1'),
        onboarding_status: shard.onboardingStatus ?? 'manual',
        onboarding_reason: shard.onboardingReason ?? null,
        adapter_supported: shard.adapterSupported ?? false,
        last_verified_at: shard.lastVerifiedAt ?? null,
        failure_domain_key: shard.failureDomainKey ?? null,
        metadata: shard.metadata,
        created_at: shard.createdAt,
        updated_at: shard.updatedAt,
      },
    });
    return rows[0] ? mapShardRow(rows[0]) : shard;
  }

  async deleteShard(driveId: string, shardId: string): Promise<boolean> {
    const rows = await this.request<Record<string, any>[]>('hydra_shards', {
      method: 'DELETE',
      prefer: 'return=representation',
      query: `drive_id=eq.${encodeURIComponent(driveId)}&shard_id=eq.${encodeURIComponent(shardId)}`,
    });
    return rows.length > 0;
  }

  async listFolders(driveId: string): Promise<HydraFolderRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_folders', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=logical_path.asc`,
    });
    return rows.map(mapFolderRow);
  }

  async saveFolder(folder: HydraFolderRecord): Promise<HydraFolderRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_folders', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        folder_id: folder.folderId,
        drive_id: folder.driveId,
        owner_subject: folder.ownerSubject,
        logical_path: folder.logicalPath,
        default_category: folder.defaultCategory,
        sensitivity: folder.sensitivity,
        backend_namespace_map: folder.backendNamespaceMap,
        created_at: folder.createdAt,
        updated_at: folder.updatedAt,
      },
    });
    return rows[0] ? mapFolderRow(rows[0]) : folder;
  }

  async listAssets(driveId: string): Promise<HydraAssetRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_assets', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=logical_path.asc`,
    });
    return rows.map(mapAssetRow);
  }

  async getAsset(driveId: string, assetId: string): Promise<HydraAssetRecord | null> {
    const rows = await this.request<Record<string, any>[]>('hydra_assets', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&asset_id=eq.${encodeURIComponent(assetId)}&limit=1`,
    });
    return rows[0] ? mapAssetRow(rows[0]) : null;
  }

  async getAssetByPath(driveId: string, logicalPath: string): Promise<HydraAssetRecord | null> {
    const rows = await this.request<Record<string, any>[]>('hydra_assets', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&logical_path=eq.${encodeURIComponent(logicalPath)}&limit=1`,
    });
    return rows[0] ? mapAssetRow(rows[0]) : null;
  }

  async saveAsset(asset: HydraAssetRecord): Promise<HydraAssetRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_assets', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        asset_id: asset.assetId,
        drive_id: asset.driveId,
        owner_subject: asset.ownerSubject,
        logical_path: asset.logicalPath,
        folder_path: asset.folderPath,
        filename: asset.filename,
        mime_type: asset.mimeType,
        size_bytes: asset.sizeBytes,
        sha256_checksum: asset.sha256Checksum,
        classification_category: asset.classificationCategory,
        classification_reason: asset.classificationReason,
        sensitivity: asset.sensitivity,
        protection_status: asset.protectionStatus,
        primary_shard_id: asset.primaryShardId,
        primary_object_key: asset.primaryObjectKey,
        primary_verified_at: asset.primaryVerifiedAt,
        mirror_shard_id: asset.mirrorShardId,
        mirror_object_key: asset.mirrorObjectKey,
        mirror_verified_at: asset.mirrorVerifiedAt,
        desired_mirror_shard_id: asset.desiredMirrorShardId ?? asset.mirrorShardId ?? null,
        placement_state: asset.placementState ?? (asset.protectionStatus === 'protected' ? 'aligned' : 'degraded'),
        placement_version: asset.placementVersion ?? 1,
        placement_updated_at: asset.placementUpdatedAt ?? asset.updatedAt,
        migration_target_shard_id: asset.migrationTargetShardId ?? null,
        migration_target_object_key: asset.migrationTargetObjectKey ?? null,
        retry_count: asset.retryCount ?? 0,
        last_error_code: asset.lastErrorCode ?? null,
        last_error_message: asset.lastErrorMessage ?? null,
        next_retry_at: asset.nextRetryAt ?? null,
        version: asset.version,
        idempotency_key: asset.idempotencyKey,
        metadata: asset.metadata,
        created_at: asset.createdAt,
        updated_at: asset.updatedAt,
      },
    });
    return rows[0] ? mapAssetRow(rows[0]) : asset;
  }

  async listReplications(driveId: string): Promise<HydraReplicationRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_replications', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=created_at.desc`,
    });
    return rows.map(mapReplicationRow);
  }

  async saveReplication(rep: HydraReplicationRecord): Promise<HydraReplicationRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_replications', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        replication_id: rep.replicationId,
        drive_id: rep.driveId,
        asset_id: rep.assetId,
        owner_subject: rep.ownerSubject,
        source_shard_id: rep.sourceShardId,
        target_shard_id: rep.targetShardId,
        previous_mirror_shard_id: rep.previousMirrorShardId ?? null,
        previous_mirror_object_key: rep.previousMirrorObjectKey ?? null,
        operation: rep.operation,
        status: rep.status,
        expected_checksum: rep.expectedChecksum,
        verified_checksum: rep.verifiedChecksum,
        verified_size_bytes: rep.verifiedSizeBytes,
        attempt_count: rep.attemptCount,
        max_attempts: rep.maxAttempts,
        next_retry_at: rep.nextRetryAt,
        idempotency_key: rep.idempotencyKey,
        error_code: rep.errorCode,
        error_message: rep.errorMessage,
        checkpoint: rep.checkpoint,
        started_at: rep.startedAt,
        completed_at: rep.completedAt,
        created_at: rep.createdAt,
        updated_at: rep.updatedAt,
      },
    });
    return rows[0] ? mapReplicationRow(rows[0]) : rep;
  }

  async listTombstones(driveId: string): Promise<HydraTombstoneRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_tombstones', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=deleted_at.desc`,
    });
    return rows.map(mapTombstoneRow);
  }

  async saveTombstone(tombstone: HydraTombstoneRecord): Promise<HydraTombstoneRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_tombstones', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        tombstone_id: tombstone.tombstoneId,
        drive_id: tombstone.driveId,
        asset_id: tombstone.assetId,
        owner_subject: tombstone.ownerSubject,
        logical_path: tombstone.logicalPath,
        sha256_checksum: tombstone.sha256Checksum,
        size_bytes: tombstone.sizeBytes,
        primary_shard_id: tombstone.primaryShardId,
        primary_object_key: tombstone.primaryObjectKey,
        mirror_shard_id: tombstone.mirrorShardId,
        mirror_object_key: tombstone.mirrorObjectKey,
        deleted_by: tombstone.deletedBy,
        reason: tombstone.reason,
        deleted_at: tombstone.deletedAt,
        retain_until: tombstone.retainUntil,
        mirror_delete_status: tombstone.mirrorDeleteStatus,
        restored_at: tombstone.restoredAt,
        purged_at: tombstone.purgedAt,
        created_at: tombstone.createdAt,
        updated_at: tombstone.updatedAt,
      },
    });
    return rows[0] ? mapTombstoneRow(rows[0]) : tombstone;
  }

  async listSyncRuns(driveId: string, limit = 20): Promise<HydraSyncRunRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_sync_runs', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=started_at.desc&limit=${limit}`,
    });
    return rows.map(mapSyncRunRow);
  }

  async saveSyncRun(run: HydraSyncRunRecord): Promise<HydraSyncRunRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_sync_runs', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        run_id: run.runId,
        drive_id: run.driveId,
        owner_subject: run.ownerSubject,
        trigger_type: run.triggerType,
        status: run.status,
        lease_id: run.leaseId,
        lease_owner: run.leaseOwner,
        lease_expires_at: run.leaseExpiresAt,
        checkpoint_cursor: run.checkpointCursor,
        assets_scanned: run.assetsScanned,
        assets_synced: run.assetsSynced,
        assets_verified: run.assetsVerified,
        assets_failed: run.assetsFailed,
        assets_skipped: run.assetsSkipped,
        assets_migrated: run.assetsMigrated ?? 0,
        assets_retired: run.assetsRetired ?? 0,
        placement_reconciled: Boolean(run.placementReconciled),
        tombstones_processed: run.tombstonesProcessed,
        provider_independence_verified: run.providerIndependenceVerified,
        capacity_parity_verified: run.capacityParityVerified,
        warnings: run.warnings,
        outcomes: run.outcomes,
        error_message: run.errorMessage,
        started_at: run.startedAt,
        completed_at: run.completedAt,
        created_at: run.createdAt,
        updated_at: run.updatedAt,
      },
    });
    return rows[0] ? mapSyncRunRow(rows[0]) : run;
  }

  async listShardLinks(driveId: string): Promise<HydraShardLinkRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_shard_links', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=category.asc,link_id.asc`,
    });
    return rows.map(mapShardLinkRow);
  }

  async saveShardLink(link: HydraShardLinkRecord): Promise<HydraShardLinkRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_shard_links', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        link_id: link.linkId,
        drive_id: link.driveId,
        owner_subject: link.ownerSubject,
        category: link.category,
        primary_shard_id: link.primaryShardId,
        mirror_shard_id: link.mirrorShardId,
        auto_replicate: true,
        replication_mode: 'automatic_deterministic',
        is_mandatory: true,
        status: link.status,
        last_replicated_at: link.lastReplicatedAt,
        last_verified_checksum: link.lastVerifiedChecksum,
        metadata: link.metadata,
        created_at: link.createdAt,
        updated_at: link.updatedAt,
      },
    });
    return rows[0] ? mapShardLinkRow(rows[0]) : link;
  }

  async deleteShardLink(driveId: string, linkId: string): Promise<boolean> {
    const rows = await this.request<Record<string, any>[]>('hydra_shard_links', {
      method: 'DELETE',
      prefer: 'return=representation',
      query: `drive_id=eq.${encodeURIComponent(driveId)}&link_id=eq.${encodeURIComponent(linkId)}`,
    });
    return rows.length > 0;
  }

  async getCatalogueBinding(driveId: string): Promise<HydraCatalogueBindingRecord | null> {
    const rows = await this.request<Record<string, any>[]>('hydra_catalogue_bindings', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&limit=1`,
    });
    return rows[0] ? mapCatalogueBindingRow(rows[0]) : null;
  }

  async listCatalogueBindings(ownerSubject?: string): Promise<HydraCatalogueBindingRecord[]> {
    const query = ownerSubject
      ? `owner_subject=eq.${encodeURIComponent(ownerSubject)}&order=created_at.asc`
      : 'order=created_at.asc';
    const rows = await this.request<Record<string, any>[]>('hydra_catalogue_bindings', { query });
    return rows.map(mapCatalogueBindingRow);
  }

  async saveCatalogueBinding(binding: HydraCatalogueBindingRecord): Promise<HydraCatalogueBindingRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_catalogue_bindings', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        binding_id: binding.bindingId,
        drive_id: binding.driveId,
        owner_subject: binding.ownerSubject,
        provider: binding.provider,
        account_alias: binding.accountAlias,
        provider_account_id: binding.providerAccountId,
        external_database_ref: binding.externalDatabaseRef,
        schema_version: binding.schemaVersion,
        connection_status: binding.connectionStatus,
        last_verified_at: binding.lastVerifiedAt,
        metadata: binding.metadata,
        created_at: binding.createdAt,
        updated_at: binding.updatedAt,
      },
    });
    return rows[0] ? mapCatalogueBindingRow(rows[0]) : binding;
  }
}

function mapShardLinkRow(r: Record<string, any>): HydraShardLinkRecord {
  return {
    linkId: r.link_id,
    driveId: r.drive_id,
    ownerSubject: r.owner_subject,
    category: r.category,
    primaryShardId: r.primary_shard_id,
    mirrorShardId: r.mirror_shard_id,
    autoReplicate: r.auto_replicate !== undefined ? Boolean(r.auto_replicate) : true,
    replicationMode: 'automatic_deterministic',
    isMandatory: r.is_mandatory !== undefined ? Boolean(r.is_mandatory) : true,
    status: r.status || 'active',
    lastReplicatedAt: r.last_replicated_at ?? null,
    lastVerifiedChecksum: r.last_verified_checksum ?? null,
    metadata: r.metadata || {},
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapDriveRow(r: Record<string, any>): HydraDriveRecord {
  return {
    driveId: r.drive_id,
    ownerSubject: r.owner_subject,
    name: r.name || 'Primary Hydrive',
    isPrimary: r.is_primary !== undefined ? Boolean(r.is_primary) : true,
    isMandatory: r.is_mandatory !== undefined ? Boolean(r.is_mandatory) : true,
    mirrorRequired: r.mirror_required !== undefined ? Boolean(r.mirror_required) : true,
    autoBackupEnabled: r.auto_backup_enabled !== undefined ? Boolean(r.auto_backup_enabled) : true,
    autoBackupMode: 'automatic_deterministic',
    status: r.status,
    syncScheduleMode: r.sync_schedule_mode,
    syncIntervalMinutes: Number(r.sync_interval_minutes ?? 1440),
    tombstoneRetentionDays: Number(r.tombstone_retention_days ?? 30),
    lastSyncAt: r.last_sync_at ?? null,
    lastVerifiedAt: r.last_verified_at ?? null,
    nextSyncAt: r.next_sync_at ?? null,
    activeSyncLeaseId: r.active_sync_lease_id ?? null,
    activeSyncLeaseExpiresAt: r.active_sync_lease_expires_at ?? null,
    metadata: r.metadata || {},
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapLayoutRow(r: Record<string, any>): HydraLayoutRecord {
  return {
    layoutId: r.layout_id,
    driveId: r.drive_id,
    ownerSubject: r.owner_subject,
    role: r.role,
    label: r.label,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapShardRow(r: Record<string, any>): HydraShardRecord {
  const missingCloudCredential =
    r.category !== 'physical' && (!r.credential_ref || !r.account_alias);
  const rawHealth = r.health_status;
  const effectiveHealth =
    missingCloudCredential && rawHealth === 'healthy' ? 'degraded' : rawHealth;
  return {
    shardId: r.shard_id,
    driveId: r.drive_id,
    layoutId: r.layout_id,
    ownerSubject: r.owner_subject,
    role: r.role,
    category: r.category,
    provider: r.provider,
    providerFamily: r.provider_family,
    accountAlias: r.account_alias ?? null,
    providerAccountId: r.provider_account_id ?? null,
    credentialRef: r.credential_ref ?? null,
    workerId: r.worker_id ?? null,
    targetNamespace: r.target_namespace,
    basePath: r.base_path || '',
    enabled: Boolean(r.enabled),
    writable: Boolean(r.writable),
    healthStatus: effectiveHealth,
    quotaTotalBytes: r.quota_total_bytes !== null && r.quota_total_bytes !== undefined ? Number(r.quota_total_bytes) : null,
    quotaUsedBytes: r.quota_used_bytes !== null && r.quota_used_bytes !== undefined ? Number(r.quota_used_bytes) : null,
    quotaAvailableBytes: r.quota_available_bytes !== null && r.quota_available_bytes !== undefined ? Number(r.quota_available_bytes) : null,
    capacityStatus: r.capacity_status,
    capacityMeasuredAt: r.capacity_measured_at ?? null,
    priority: Number(r.priority ?? 100),
    laneKey: r.lane_key ?? (r.role === 'primary' ? 'primary' : r.role === 'physical_mirror' ? 'mirror_2' : 'mirror_1'),
    onboardingStatus: r.onboarding_status ?? 'manual',
    onboardingReason: r.onboarding_reason ?? null,
    adapterSupported: typeof r.adapter_supported === 'boolean' ? r.adapter_supported : undefined,
    lastVerifiedAt: r.last_verified_at ?? null,
    failureDomainKey: r.failure_domain_key ?? null,
    metadata: r.metadata || {},
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapFolderRow(r: Record<string, any>): HydraFolderRecord {
  return {
    folderId: r.folder_id,
    driveId: r.drive_id,
    ownerSubject: r.owner_subject,
    logicalPath: r.logical_path,
    defaultCategory: r.default_category ?? null,
    sensitivity: r.sensitivity,
    backendNamespaceMap: r.backend_namespace_map || {},
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapAssetRow(r: Record<string, any>): HydraAssetRecord {
  return {
    assetId: r.asset_id,
    driveId: r.drive_id,
    ownerSubject: r.owner_subject,
    logicalPath: r.logical_path,
    folderPath: r.folder_path || '',
    filename: r.filename,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes ?? 0),
    sha256Checksum: r.sha256_checksum,
    classificationCategory: r.classification_category,
    classificationReason: r.classification_reason,
    sensitivity: r.sensitivity,
    protectionStatus: r.protection_status,
    primaryShardId: r.primary_shard_id ?? null,
    primaryObjectKey: r.primary_object_key ?? null,
    primaryVerifiedAt: r.primary_verified_at ?? null,
    mirrorShardId: r.mirror_shard_id ?? null,
    mirrorObjectKey: r.mirror_object_key ?? null,
    mirrorVerifiedAt: r.mirror_verified_at ?? null,
    desiredMirrorShardId: r.desired_mirror_shard_id ?? r.mirror_shard_id ?? null,
    placementState: r.placement_state ?? (r.protection_status === 'protected' ? 'aligned' : 'degraded'),
    placementVersion: Number(r.placement_version ?? 1),
    placementUpdatedAt: r.placement_updated_at ?? r.updated_at ?? null,
    migrationTargetShardId: r.migration_target_shard_id ?? null,
    migrationTargetObjectKey: r.migration_target_object_key ?? null,
    retryCount: Number(r.retry_count ?? 0),
    lastErrorCode: r.last_error_code ?? null,
    lastErrorMessage: r.last_error_message ?? null,
    nextRetryAt: r.next_retry_at ?? null,
    version: Number(r.version ?? 1),
    idempotencyKey: r.idempotency_key ?? null,
    metadata: r.metadata || {},
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapReplicationRow(r: Record<string, any>): HydraReplicationRecord {
  return {
    replicationId: r.replication_id,
    driveId: r.drive_id,
    assetId: r.asset_id,
    ownerSubject: r.owner_subject,
    sourceShardId: r.source_shard_id ?? null,
    targetShardId: r.target_shard_id ?? null,
    previousMirrorShardId: r.previous_mirror_shard_id ?? null,
    previousMirrorObjectKey: r.previous_mirror_object_key ?? null,
    operation: r.operation,
    status: r.status,
    expectedChecksum: r.expected_checksum ?? null,
    verifiedChecksum: r.verified_checksum ?? null,
    verifiedSizeBytes: r.verified_size_bytes !== null && r.verified_size_bytes !== undefined ? Number(r.verified_size_bytes) : null,
    attemptCount: Number(r.attempt_count ?? 0),
    maxAttempts: Number(r.max_attempts ?? 5),
    nextRetryAt: r.next_retry_at ?? null,
    idempotencyKey: r.idempotency_key ?? null,
    errorCode: r.error_code ?? null,
    errorMessage: r.error_message ?? null,
    checkpoint: r.checkpoint || {},
    startedAt: r.started_at ?? null,
    completedAt: r.completed_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapTombstoneRow(r: Record<string, any>): HydraTombstoneRecord {
  return {
    tombstoneId: r.tombstone_id,
    driveId: r.drive_id,
    assetId: r.asset_id,
    ownerSubject: r.owner_subject,
    logicalPath: r.logical_path,
    sha256Checksum: r.sha256_checksum,
    sizeBytes: Number(r.size_bytes ?? 0),
    primaryShardId: r.primary_shard_id ?? null,
    primaryObjectKey: r.primary_object_key ?? null,
    mirrorShardId: r.mirror_shard_id ?? null,
    mirrorObjectKey: r.mirror_object_key ?? null,
    deletedBy: r.deleted_by,
    reason: r.reason ?? null,
    deletedAt: r.deleted_at,
    retainUntil: r.retain_until,
    mirrorDeleteStatus: r.mirror_delete_status,
    restoredAt: r.restored_at ?? null,
    purgedAt: r.purged_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapSyncRunRow(r: Record<string, any>): HydraSyncRunRecord {
  return {
    runId: r.run_id,
    driveId: r.drive_id,
    ownerSubject: r.owner_subject,
    triggerType: r.trigger_type,
    status: r.status,
    leaseId: r.lease_id ?? null,
    leaseOwner: r.lease_owner ?? null,
    leaseExpiresAt: r.lease_expires_at ?? null,
    checkpointCursor: r.checkpoint_cursor ?? null,
    assetsScanned: Number(r.assets_scanned ?? 0),
    assetsSynced: Number(r.assets_synced ?? 0),
    assetsVerified: Number(r.assets_verified ?? 0),
    assetsFailed: Number(r.assets_failed ?? 0),
    assetsSkipped: Number(r.assets_skipped ?? 0),
    assetsMigrated: Number(r.assets_migrated ?? 0),
    assetsRetired: Number(r.assets_retired ?? 0),
    placementReconciled: Boolean(r.placement_reconciled),
    tombstonesProcessed: Number(r.tombstones_processed ?? 0),
    providerIndependenceVerified: Boolean(r.provider_independence_verified),
    capacityParityVerified: Boolean(r.capacity_parity_verified),
    warnings: Array.isArray(r.warnings) ? r.warnings : [],
    outcomes: Array.isArray(r.outcomes) ? r.outcomes : [],
    errorMessage: r.error_message ?? null,
    startedAt: r.started_at,
    completedAt: r.completed_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapCatalogueBindingRow(r: Record<string, any>): HydraCatalogueBindingRecord {
  return {
    bindingId: String(r.binding_id),
    driveId: String(r.drive_id),
    ownerSubject: String(r.owner_subject),
    provider: String(r.provider) as HydraCatalogueProvider,
    accountAlias: String(r.account_alias),
    providerAccountId: r.provider_account_id ?? null,
    externalDatabaseRef: r.external_database_ref ?? null,
    schemaVersion: Number(r.schema_version ?? HYDRA_CATALOGUE_SCHEMA_VERSION),
    connectionStatus: (r.connection_status || 'awaiting_account') as HydraCatalogueConnectionStatus,
    lastVerifiedAt: r.last_verified_at ?? null,
    metadata: r.metadata && typeof r.metadata === 'object' ? (r.metadata as Record<string, unknown>) : {},
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export interface HydraServiceOptions {
  store?: HydraPersistenceStore;
  multiLaneStore?: HydraMultiLaneStore;
  inventoryStore?: HydraInventoryStore;
  inventoryEnumerator?: HydraAccountInventoryEnumerator;
  adapters?: HydraAdapterRegistry;
  catalogueAdapters?: HydraCatalogueAdapterRegistry;
  remoteVolumeClient?: RemoteVolumeClient;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  productionMode?: boolean;
  discoverConnectedAccounts?: () => Promise<HydraConnectedAccountOption[]>;
  discoverRemoteWorkers?: () => Promise<HydraRemoteWorkerOption[]>;
}

export interface HydraReplicaEntry {
  shardId: string;
  role: HydraLayoutRole;
  provider: string;
  objectKey: string;
  sha256Checksum: string;
  sizeBytes: number;
  verifiedAt: string;
}

export class HydraService {
  readonly store: HydraPersistenceStore;
  readonly adapters: HydraAdapterRegistry;
  readonly catalogueAdapters: HydraCatalogueAdapterRegistry;
  readonly onboarding: HydraMultiLaneOnboardingEngine;
  readonly inventoryStore: HydraInventoryStore;
  readonly inventory: HydraAccountInventoryEngine;
  readonly intraDrive: HydraIntraDriveBackupEngine;
  readonly scheduler: HydraDurableScheduler;
  private readonly env: Record<string, string | undefined>;
  private readonly nowFn: () => Date;
  private readonly discoverAccountsFn?: () => Promise<HydraConnectedAccountOption[]>;
  private readonly discoverWorkersFn?: () => Promise<HydraRemoteWorkerOption[]>;

  constructor(options: HydraServiceOptions = {}) {
    this.env = options.env || {};
    this.nowFn = options.now || (() => new Date());
    this.discoverAccountsFn = options.discoverConnectedAccounts;
    this.discoverWorkersFn = options.discoverRemoteWorkers;

    if (options.store) {
      this.store = options.store;
    } else {
      const supabaseUrl = (this.env.ATAX_SUPABASE_URL || this.env.SUPABASE_URL || '').trim();
      const serviceKey = (this.env.ATAX_SUPABASE_SECRET_KEY || this.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
      this.store = this.env.ATAX_DB && typeof (this.env.ATAX_DB as any).prepare === 'function'
        ? new SupabaseHydraStore(
            'https://d1.internal',
            'd1-internal',
            createD1Fetch(this.env.ATAX_DB as any, this.env as Record<string, any>),
          )
        : supabaseUrl && serviceKey
          ? new SupabaseHydraStore(supabaseUrl, serviceKey)
          : new InMemoryHydraStore();
    }

    const isProduction =
      options.productionMode === true || this.store instanceof SupabaseHydraStore;
    const defaultRemoteVolumeClient =
      !options.adapters && isProduction && !options.remoteVolumeClient && !this.env.ATAX_REMOTE_VOLUME_BASE_URL
        ? createLocalWorkerJobRemoteVolumeClient({ workerStore: createLocalWorkerStore(this.env) })
        : options.remoteVolumeClient;
    this.adapters =
      options.adapters ||
      (isProduction
        ? createProductionHydraAdapterRegistry({ env: this.env, remoteVolumeClient: defaultRemoteVolumeClient })
        : createHydraAdapterRegistry());
    this.catalogueAdapters =
      options.catalogueAdapters ||
      (isProduction
        ? createProductionHydraCatalogueAdapterRegistry({ env: this.env })
        : createHydraCatalogueAdapterRegistry());

    this.onboarding = new HydraMultiLaneOnboardingEngine(
      {
        ensureDrive: (owner) => this.ensureDrive(owner),
        listShards: (driveId) => this.store.listShards(driveId),
        saveShard: (shard) => this.store.saveShard(shard),
        listAssets: (driveId) => this.store.listAssets(driveId),
        saveAsset: (asset) => this.store.saveAsset(asset),
        upsertShard: (owner, input) => this.upsertShard(owner, input as Parameters<HydraService['upsertShard']>[1]),
        discoverAccounts: () => this.discoverAccounts(),
        adapters: this.adapters,
        nowFn: () => this.nowFn(),
      },
      options.multiLaneStore ||
        (this.store instanceof SupabaseHydraStore
          ? this.store.createMultiLaneStore()
          : new InMemoryHydraMultiLaneStore())
    );

    this.inventoryStore =
      options.inventoryStore ||
      (this.store instanceof SupabaseHydraStore
        ? this.store.createInventoryStore()
        : new InMemoryHydraInventoryStore());

    this.inventory = new HydraAccountInventoryEngine({
      store: this.inventoryStore,
      enumerator: options.inventoryEnumerator || null,
      nowFn: () => this.nowFn(),
      assetBridge: {
        listAssets: (driveId) => this.store.listAssets(driveId),
        listShards: (driveId) => this.store.listShards(driveId),
        upsertDiscoveredLogicalAsset: async (input) => {
          const existing = await this.store.getAsset(input.driveId, input.assetId);
          const nowIso = this.nowFn().toISOString();
          const folderParts = input.logicalPath.split('/').filter(Boolean);
          const folderPath = folderParts.length > 1 ? `/${folderParts.slice(0, -1).join('/')}` : '/';
          const record: HydraAssetRecord = {
            assetId: input.assetId,
            driveId: input.driveId,
            ownerSubject: input.ownerSubject,
            filename: input.name,
            folderPath,
            logicalPath: input.logicalPath,
            classificationCategory: input.category,
            classificationReason: existing?.classificationReason || 'Discovered via account-wide provider inventory',
            mimeType: input.mimeType,
            sizeBytes: input.sizeBytes,
            sha256Checksum: input.sha256Checksum,
            sensitivity: existing?.sensitivity || 'standard',
            protectionStatus: existing?.protectionStatus || 'degraded_mirror_pending',
            primaryShardId: input.primaryShardId ?? existing?.primaryShardId ?? null,
            primaryObjectKey: input.primaryObjectKey ?? existing?.primaryObjectKey ?? null,
            mirrorShardId: existing?.mirrorShardId ?? null,
            desiredMirrorShardId: existing?.desiredMirrorShardId ?? null,
            mirrorObjectKey: existing?.mirrorObjectKey ?? null,
            primaryVerifiedAt: existing?.primaryVerifiedAt ?? nowIso,
            mirrorVerifiedAt: existing?.mirrorVerifiedAt ?? null,
            version: existing?.version ?? 1,
            idempotencyKey: existing?.idempotencyKey ?? `inv:${input.assetId}`,
            metadata: {
              ...(existing?.metadata || {}),
              ...input.metadata,
              assetKind: input.assetKind,
              parentAssetId: input.parentAssetId,
              sourceProviderResourceId: input.sourceProviderResourceId,
              sourceLocator: input.sourceLocator,
              sourceRevision: input.sourceRevision,
              isBackupCopy: input.isBackupCopy,
              intraDriveEligible: input.intraDriveEligible,
            },
            createdAt: existing?.createdAt || nowIso,
            updatedAt: nowIso,
          };
          return this.store.saveAsset(record);
        },
      },
    });

    const enrichAssetView = (asset: HydraAssetRecord): HydraIntraDriveAssetView => {
      const meta = (asset.metadata || {}) as Record<string, unknown>;
      return {
        ...asset,
        assetKind: typeof meta.assetKind === 'string' ? meta.assetKind : asset.classificationCategory === 'git' ? 'repository' : 'file',
        parentAssetId: typeof meta.parentAssetId === 'string' ? meta.parentAssetId : null,
        sourceProviderResourceId: typeof meta.sourceProviderResourceId === 'string' ? meta.sourceProviderResourceId : null,
        sourceLocator: typeof meta.sourceLocator === 'string' ? meta.sourceLocator : asset.primaryObjectKey || asset.logicalPath,
        sourceRevision: typeof meta.sourceRevision === 'string' ? meta.sourceRevision : null,
        isBackupCopy: meta.isBackupCopy === true,
        intraDriveEligible: meta.intraDriveEligible === true,
      };
    };

    this.intraDrive = new HydraIntraDriveBackupEngine({
      store: this.inventoryStore,
      nowFn: () => this.nowFn(),
      bridge: {
        listAssets: async (driveId) => (await this.store.listAssets(driveId)).map(enrichAssetView),
        getAsset: async (driveId, assetId) => {
          const found = await this.store.getAsset(driveId, assetId);
          return found ? enrichAssetView(found) : null;
        },
        listShards: (driveId) => this.store.listShards(driveId),
        getAdapterRegistry: () => this.adapters,
      },
    });

    this.scheduler = new HydraDurableScheduler({
      store: this.inventoryStore,
      nowFn: () => this.nowFn(),
      callbacks: {
        runInventoryStage: async ({ ownerSubject, driveId, dryRun, maxBatchSize }) => {
          const accounts = await this.discoverAccounts();
          const scanned: Array<Record<string, unknown>> = [];
          for (const acct of accounts.slice(0, maxBatchSize)) {
            const res = await this.inventory.discoverAccountResources({
              driveId,
              ownerSubject,
              provider: acct.provider,
              accountAlias: acct.accountAlias,
              dryRun,
              maxPages: 5,
            });
            scanned.push({
              provider: acct.provider,
              accountAlias: acct.accountAlias,
              discoveredCount: res.discoveredCount,
              completed: res.completed,
              errorCode: res.errorCode,
            });
          }
          return { completed: true, summary: { accountsScanned: scanned.length, results: scanned } };
        },
        runReconcileStage: async ({ ownerSubject, driveId, dryRun }) => {
          const assets = await this.store.listAssets(driveId);
          const shards = await this.store.listShards(driveId);
          let policiesEnsured = 0;
          if (!dryRun) {
            for (const asset of assets) {
              await this.intraDrive.ensurePolicyForAsset(driveId, ownerSubject, enrichAssetView(asset), shards);
              policiesEnsured += 1;
            }
          }
          return { completed: true, summary: { assetsChecked: assets.length, policiesEnsured } };
        },
        runInterDriveStage: async ({ ownerSubject, dryRun }) => {
          if (dryRun) {
            return { completed: true, summary: { dryRun: true, interDriveSkipped: true } };
          }
          const run = await this.runSync(ownerSubject, { triggerType: 'scheduled' });
          return {
            completed: true,
            summary: {
              runId: run.runId,
              status: run.status,
              assetsScanned: run.assetsScanned,
              assetsSynced: run.assetsSynced,
            },
          };
        },
        runIntraDriveStage: async ({ ownerSubject, driveId, dryRun, maxBatchSize }) => {
          const batch = await this.intraDrive.runBoundedIntraDriveBatch({
            driveId,
            ownerSubject,
            maxBatchSize,
            dryRun,
          });
          return {
            completed: true,
            summary: {
              processed: batch.processed,
              verified: batch.verified,
              pendingDestination: batch.pendingDestination,
              failed: batch.failed,
            },
          };
        },
        runVerifyStage: async ({ driveId }) => {
          const [allAssets, allShards, interPlacements, intraPolicies, intraPlacements, resources] = await Promise.all([
            this.store.listAssets(driveId),
            this.store.listShards(driveId),
            this.onboarding.store.listLanePlacements(driveId),
            this.inventoryStore.listIntraDrivePolicies(driveId),
            this.inventoryStore.listIntraDrivePlacements(driveId),
            this.inventoryStore.listProviderResources(driveId),
          ]);
          const health = evaluateTwoPlaneDriveHealth({
            logicalAssets: allAssets.map((a) => enrichAssetView(a) as unknown as Record<string, unknown>),
            interDrivePlacements: interPlacements as unknown as Record<string, unknown>[],
            intraDrivePolicies: intraPolicies as unknown as Record<string, unknown>[],
            intraDrivePlacements: intraPlacements as unknown as Record<string, unknown>[],
            providerResources: resources as unknown as Record<string, unknown>[],
            shards: allShards as unknown as Record<string, unknown>[],
          });
          return { completed: true, summary: { twoPlaneHealth: health } };
        },
      },
    });
  }

  private nowIso(): string {
    return this.nowFn().toISOString();
  }

  async ensureDrive(ownerSubject: string): Promise<{
    drive: HydraDriveRecord;
    primaryLayout: HydraLayoutRecord;
    mirrorLayout: HydraLayoutRecord;
    physicalMirrorLayout: HydraLayoutRecord;
  }> {
    const cleanOwner = ownerSubject.trim();
    if (!cleanOwner) {
      throw new HydraServiceError('Authenticated ownerSubject is required.', 'UNAUTHORIZED', 401);
    }
    let drive = await this.store.getDriveByOwner(cleanOwner);
    const now = this.nowIso();
    if (!drive) {
      drive = await this.store.saveDrive({
        driveId: makeId('hdrv'),
        ownerSubject: cleanOwner,
        name: 'Primary Hydrive',
        isPrimary: true,
        isMandatory: true,
        mirrorRequired: true,
        autoBackupEnabled: true,
        autoBackupMode: 'automatic_deterministic',
        status: 'unconfigured',
        syncScheduleMode: 'daily',
        syncIntervalMinutes: 1440,
        tombstoneRetentionDays: 30,
        lastSyncAt: null,
        lastVerifiedAt: null,
        nextSyncAt: computeNextSyncAt('daily', 1440, this.nowFn()),
        activeSyncLeaseId: null,
        activeSyncLeaseExpiresAt: null,
        metadata: {
          mandatory_primary: true,
          mandatory_mirror: true,
          default_workflow_drive: true,
        },
        createdAt: now,
        updatedAt: now,
      });
    } else if (
      drive.isPrimary !== true ||
      drive.isMandatory !== true ||
      drive.mirrorRequired !== true ||
      drive.autoBackupEnabled !== true
    ) {
      drive = await this.store.saveDrive({
        ...drive,
        isPrimary: true,
        isMandatory: true,
        mirrorRequired: true,
        autoBackupEnabled: true,
        autoBackupMode: 'automatic_deterministic',
        metadata: {
          ...(drive.metadata || {}),
          mandatory_primary: true,
          mandatory_mirror: true,
          default_workflow_drive: true,
        },
        updatedAt: now,
      });
    }
    const layouts = await this.store.listLayouts(drive.driveId);
    let primaryLayout = layouts.find((l) => l.role === 'primary') || null;
    let mirrorLayout = layouts.find((l) => l.role === 'mirror') || null;
    if (!primaryLayout) {
      primaryLayout = await this.store.saveLayout({
        layoutId: `${drive.driveId}_primary`,
        driveId: drive.driveId,
        ownerSubject: cleanOwner,
        role: 'primary',
        label: 'Primary Hydrive',
        createdAt: now,
        updatedAt: now,
      });
    }
    if (!mirrorLayout) {
      mirrorLayout = await this.store.saveLayout({
        layoutId: `${drive.driveId}_mirror`,
        driveId: drive.driveId,
        ownerSubject: cleanOwner,
        role: 'mirror',
        label: 'Independent Mirror',
        createdAt: now,
        updatedAt: now,
      });
    }
    let physicalMirrorLayout = layouts.find((l) => l.role === 'physical_mirror') || null;
    if (!physicalMirrorLayout) {
      physicalMirrorLayout = await this.store.saveLayout({
        layoutId: `${drive.driveId}_physical_mirror`,
        driveId: drive.driveId,
        ownerSubject: cleanOwner,
        role: 'physical_mirror',
        label: 'Third Mirror (Physical ATAX Remote Backup)',
        createdAt: now,
        updatedAt: now,
      });
    }
    return { drive, primaryLayout, mirrorLayout, physicalMirrorLayout };
  }

  async maintainPrimaryDrive(ownerSubject: string): Promise<{
    drive: HydraDriveRecord;
    primaryLayout: HydraLayoutRecord;
    mirrorLayout: HydraLayoutRecord;
    mandatoryPolicy: HydraMandatoryMirrorCompliance;
  }> {
    const { drive, primaryLayout, mirrorLayout } = await this.ensureDrive(ownerSubject);
    const shards = await this.store.listShards(drive.driveId);
    const primaryShards = shards.filter((s) => s.role === 'primary');
    const mirrorShards = shards.filter((s) => s.role === 'mirror');
    const mandatoryPolicy = evaluateMandatoryMirrorCompliance(primaryShards, mirrorShards);
    return { drive, primaryLayout, mirrorLayout, mandatoryPolicy };
  }

  async deleteDrive(ownerSubject: string): Promise<never> {
    const { drive } = await this.ensureDrive(ownerSubject);
    throw new HydraServiceError(
      `Cannot delete mandatory Primary Hydrive "${drive.name}" (${drive.driveId}) — ATAX requires a primary Hydrive with a mandatory mirror to be maintained during all operations.`,
      'MANDATORY_PRIMARY_DRIVE',
      409,
      { driveId: drive.driveId, isPrimary: true, isMandatory: true, mirrorRequired: true }
    );
  }

  /**
   * Deterministically reconciles analogous primary -> mirror shard linkages
   * (git <-> git, bucket <-> bucket, database <-> database, physical <-> physical)
   * and persists them so automatic mirror replication is always active and deterministic.
   */
  async syncAnalogousShardLinks(
    ownerSubject: string,
    preloaded?: { drive: HydraDriveRecord; shards: HydraShardRecord[] }
  ): Promise<{
    links: HydraShardLinkRecord[];
    unlinkedPrimaryShards: Array<{ shardId: string; category: HydraCategory; provider: string; accountAlias: string | null; reason: string }>;
    fullyLinked: boolean;
    policy: HydraAutoBackupPolicy;
  }> {
    const drive = preloaded ? preloaded.drive : (await this.ensureDrive(ownerSubject)).drive;
    const allShards = preloaded ? preloaded.shards : await this.store.listShards(drive.driveId);
    const primaryShards = allShards.filter((s) => s.role === 'primary');
    const mirrorShards = allShards.filter((s) => s.role === 'mirror');
    const plan = computeDeterministicAnalogousLinks(primaryShards, mirrorShards, drive.driveId);
    const now = this.nowIso();

    const existingLinks = this.store.listShardLinks ? await this.store.listShardLinks(drive.driveId) : [];
    const existingById = new Map(existingLinks.map((l) => [l.linkId, l]));
    const desiredIds = new Set(plan.links.map((l) => l.linkId));

    const persistedLinks: HydraShardLinkRecord[] = [];
    for (const desired of plan.links) {
      const prev = existingById.get(desired.linkId);
      const record: HydraShardLinkRecord = {
        linkId: desired.linkId,
        driveId: drive.driveId,
        ownerSubject: drive.ownerSubject,
        category: desired.category,
        primaryShardId: desired.primaryShardId,
        mirrorShardId: desired.mirrorShardId,
        autoReplicate: true,
        replicationMode: 'automatic_deterministic',
        isMandatory: true,
        status: desired.status,
        lastReplicatedAt: prev?.lastReplicatedAt ?? null,
        lastVerifiedChecksum: prev?.lastVerifiedChecksum ?? null,
        metadata: {
          ...(prev?.metadata || {}),
          primaryProvider: desired.primaryProvider,
          primaryAccountAlias: desired.primaryAccountAlias,
          mirrorProvider: desired.mirrorProvider,
          mirrorAccountAlias: desired.mirrorAccountAlias,
          deterministicRule: 'category_analogous_round_robin',
        },
        createdAt: prev?.createdAt || now,
        updatedAt: now,
      };
      if (this.store.saveShardLink) {
        persistedLinks.push(await this.store.saveShardLink(record));
      } else {
        persistedLinks.push(record);
      }
    }

    // Remove stale links whose primary or mirror shard was removed or reassigned
    if (this.store.deleteShardLink) {
      for (const old of existingLinks) {
        if (!desiredIds.has(old.linkId)) {
          await this.store.deleteShardLink(drive.driveId, old.linkId);
        }
      }
    }

    return {
      links: persistedLinks,
      unlinkedPrimaryShards: plan.unlinkedPrimaryShards,
      fullyLinked: plan.fullyLinked,
      policy: plan.policy,
    };
  }

  /**
   * Automatically propagates a repository (git) or bucket (bucket) mutation from a
   * primary shard to its deterministically linked analogous mirror shard.
   */
  async getCapacityParity(ownerSubject: string): Promise<HydraMirrorCapacityParityReport> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const allShards = await this.store.listShards(drive.driveId);
    return evaluateHydraMirrorCapacityParity(
      allShards.filter((s) => s.role === 'primary'),
      allShards.filter((s) => s.role === 'mirror'),
      allShards.filter((s) => s.role === 'physical_mirror')
    );
  }

  async replicateLinkedMutation(
    ownerSubject: string,
    input: {
      primaryShardId: string;
      logicalPath: string;
      operation: 'write' | 'delete';
      content?: Uint8Array | string;
      mimeType?: string;
      idempotencyKey?: string;
      reason?: string;
    }
  ): Promise<{
    replicated: boolean;
    operation: 'write' | 'delete';
    link: HydraShardLinkRecord | null;
    primaryShardId: string;
    mirrorShardId: string | null;
    checksum: string | null;
    degraded: boolean;
  }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const shards = await this.store.listShards(drive.driveId);
    const primaryShard = shards.find((s) => s.shardId === input.primaryShardId && s.role === 'primary');
    if (!primaryShard) {
      throw new HydraServiceError(
        `Primary shard "${input.primaryShardId}" not found on Primary Hydrive.`,
        'PRIMARY_SHARD_NOT_FOUND',
        404
      );
    }

    const synced = await this.syncAnalogousShardLinks(ownerSubject, { drive, shards });
    const link = synced.links.find((l) => l.primaryShardId === primaryShard.shardId) || null;
    const mirrorShards = shards.filter((s) => s.role === 'mirror');
    const mirrorShard = resolveLinkedMirrorShard(primaryShard, mirrorShards, synced.links);

    if (input.operation === 'write') {
      if (input.content === undefined) {
        throw new HydraServiceError('content is required for linked write replication.', 'INVALID_INPUT', 400);
      }
      const res = await this.writeAsset(ownerSubject, {
        logicalPath: input.logicalPath,
        content: input.content,
        mimeType: input.mimeType,
        explicitCategory: primaryShard.category,
        targetShardId: primaryShard.shardId,
        idempotencyKey: input.idempotencyKey,
      });
      return {
        replicated: res.protected,
        operation: 'write',
        link,
        primaryShardId: primaryShard.shardId,
        mirrorShardId: res.asset.mirrorShardId,
        checksum: res.asset.sha256Checksum,
        degraded: res.degraded,
      };
    }

    // Delete operation: safely tombstone primary & propagate linked mirror tombstone record
    const existing = await this.store.getAssetByPath(
      drive.driveId,
      normalizeVolumePath(input.logicalPath, { allowEmpty: false })
    );
    if (existing) {
      await this.deleteAsset(ownerSubject, existing.assetId, { reason: input.reason || 'linked_primary_mutation' });
    }
    return {
      replicated: Boolean(mirrorShard),
      operation: 'delete',
      link,
      primaryShardId: primaryShard.shardId,
      mirrorShardId: mirrorShard?.shardId ?? null,
      checksum: existing?.sha256Checksum ?? null,
      degraded: !mirrorShard,
    };
  }

  private async discoverAccounts(): Promise<HydraConnectedAccountOption[]> {
    if (this.discoverAccountsFn) return this.discoverAccountsFn();
    try {
      const vault = createVaultService(this.env, (input, init) => globalThis.fetch(input, init));
      const snap = (await vault.getComputeEnvironmentSnapshot()) as {
        providers?: Array<{ id?: string; label?: string; accounts?: Array<{ alias?: string; healthy?: boolean; status?: string }> }>;
      };
      const out: HydraConnectedAccountOption[] = [];
      for (const p of snap.providers || []) {
        const normalized = normalizeHydraProvider(p.id || '');
        const meta = HYDRA_PROVIDER_CATALOG[normalized];
        if (!meta || meta.category === 'physical') continue;
        for (const acc of p.accounts || []) {
          if (!acc.alias) continue;
          out.push({
            provider: meta.provider,
            providerFamily: meta.family,
            category: meta.category,
            accountAlias: acc.alias,
            label: `${meta.label} (${acc.alias})`,
            healthy: acc.healthy !== false && acc.status !== 'error',
          });
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  private async discoverWorkers(): Promise<HydraRemoteWorkerOption[]> {
    if (this.discoverWorkersFn) return this.discoverWorkersFn();
    try {
      const substrate = createSubstrateService(this.env);
      const envData = (await substrate.getLocalComputeEnvironments()) as {
        workers?: Array<{ worker_id?: string; display_name?: string; platform?: string; status?: string; last_heartbeat_at?: string }>;
      };
      return (envData.workers || [])
        .filter((w) => typeof w.worker_id === 'string' && w.worker_id.trim().length > 0)
        .map((w) => ({
          workerId: String(w.worker_id),
          displayName: String(w.display_name || w.worker_id),
          platform: String(w.platform || 'remote'),
          online: w.status === 'online' || w.status === 'active',
          lastHeartbeatAt: w.last_heartbeat_at || null,
        }));
    } catch {
      return [];
    }
  }

  async getOverview(ownerSubject: string): Promise<HydraOverview> {
    const { drive, primaryLayout, mirrorLayout, physicalMirrorLayout } = await this.ensureDrive(ownerSubject);
    const [allShards, controlPlaneFolders, controlPlaneAssets, tombstones, recentSyncRuns, connectedAccounts, remoteWorkers, existingBinding] =
      await Promise.all([
        this.store.listShards(drive.driveId),
        this.store.listFolders(drive.driveId),
        this.store.listAssets(drive.driveId),
        this.store.listTombstones(drive.driveId),
        this.store.listSyncRuns(drive.driveId, 15),
        this.discoverAccounts(),
        this.discoverWorkers(),
        this.store.getCatalogueBinding ? this.store.getCatalogueBinding(drive.driveId).catch(() => null) : Promise.resolve(null),
      ]);

    let catalogueBinding = existingBinding;
    let folders = controlPlaneFolders;
    let assets = controlPlaneAssets;
    let catalogueSource: 'external_catalogue' | 'control_plane' = 'control_plane';
    const catalogueRoutingActive = Boolean(
      catalogueBinding &&
        catalogueBinding.connectionStatus === 'connected' &&
        catalogueBinding.externalDatabaseRef &&
        catalogueBinding.metadata?.catalogueRoutingActive === true
    );
    if (catalogueRoutingActive && catalogueBinding && catalogueBinding.externalDatabaseRef) {
      try {
        const target = this.buildCatalogueTarget(catalogueBinding);
        const adapter = this.catalogueAdapters.get(catalogueBinding.provider);
        const [extFolders, extAssets] = await Promise.all([
          adapter.listFolders(target, drive.driveId),
          adapter.listAssets(target, drive.driveId),
        ]);
        folders = extFolders as HydraFolderRecord[];
        assets = extAssets as unknown as HydraAssetRecord[];
        catalogueSource = 'external_catalogue';
      } catch (err) {
        catalogueBinding = await this.markCatalogueDegraded(
          catalogueBinding,
          err instanceof Error ? err.message : 'External catalogue read failed; using control-plane fallback.'
        );
      }
    }
    const eligibleCatalogueAccounts = await this.listEligibleCatalogueAccounts(ownerSubject, connectedAccounts);

    const primaryShards = allShards.filter((s) => s.role === 'primary');
    const mirrorShards = allShards.filter((s) => s.role === 'mirror');
    const physicalMirrorShards = allShards.filter((s) => s.role === 'physical_mirror');
    const independence = validateProviderIndependence(primaryShards, mirrorShards);
    const mandatoryPolicy = evaluateMandatoryMirrorCompliance(primaryShards, mirrorShards);
    const linkState = await this.syncAnalogousShardLinks(ownerSubject, { drive, shards: allShards });
    const capacity = computeHydraCapacitySummary(primaryShards, mirrorShards);
    const capacityParity = evaluateHydraMirrorCapacityParity(primaryShards, mirrorShards, physicalMirrorShards);
    const distributionPlan = planAutonomousMirrorDistribution({
      assets,
      primaryShards,
      mirrorShards,
    });

    const warnings: HydraOverview['warnings'] = [];
    for (const v of independence.violations) {
      warnings.push({ code: v.code, severity: 'error', message: v.message });
    }
    for (const mw of mandatoryPolicy.warnings) {
      warnings.push(mw);
    }
    for (const w of capacity.warnings) {
      warnings.push({ code: w.code, severity: w.severity, message: w.message, category: w.category });
    }
    for (const a of capacityParity.alerts) {
      warnings.push({ code: a.code, severity: a.severity, message: a.message, category: a.category });
    }
    for (const s of allShards) {
      if (s.enabled && s.healthStatus === 'offline') {
        warnings.push({
          code: s.category === 'physical' ? 'PHYSICAL_WORKER_OFFLINE' : 'PROVIDER_SHARD_OFFLINE',
          severity: 'error',
          category: s.category,
          message:
            s.category === 'physical'
              ? `${s.role} physical shard on worker "${s.workerId}" is offline.`
              : `${s.role} ${s.provider} shard "${s.targetNamespace}" is offline.`,
        });
      }
    }
    const degradedAssets = assets.filter(
      (a) => a.protectionStatus === 'degraded_mirror_pending' || a.protectionStatus === 'degraded_primary_only'
    );
    if (degradedAssets.length > 0) {
      warnings.push({
        code: 'DEGRADED_ASSETS_PRESENT',
        severity: 'warning',
        message: `${degradedAssets.length} asset(s) are pending mirror verification and are not yet fully protected.`,
      });
    }

    let computedStatus: HydraDriveRecord['status'] = drive.status;
    if (drive.activeSyncLeaseId && drive.activeSyncLeaseExpiresAt && Date.parse(drive.activeSyncLeaseExpiresAt) > this.nowFn().getTime()) {
      computedStatus = 'syncing';
    } else if (!independence.independent) {
      computedStatus = 'blocked';
    } else if (primaryShards.length === 0 || mirrorShards.length === 0) {
      computedStatus = 'unconfigured';
    } else if (warnings.some((w) => w.severity === 'error') || degradedAssets.length > 0) {
      computedStatus = 'degraded';
    } else {
      computedStatus = 'healthy';
    }

    const updatedDrive: HydraDriveRecord = { ...drive, status: computedStatus };
    return {
      drive: updatedDrive,
      layouts: { primary: primaryLayout, mirror: mirrorLayout, physicalMirror: physicalMirrorLayout },
      shards: { primary: primaryShards, mirror: mirrorShards, physicalMirror: physicalMirrorShards },
      independence,
      mandatoryPolicy,
      autoBackup: HYDRA_AUTO_BACKUP_POLICY,
      shardLinks: linkState.links,
      capacity,
      capacityParity,
      placementSummary: {
        algorithm: distributionPlan.algorithm,
        totalActiveAssets: distributionPlan.totalActiveAssets,
        alignedCount: distributionPlan.alignedCount,
        migrationsNeeded: distributionPlan.migrationsNeeded,
        unprotectedCount: distributionPlan.unprotectedCount,
        distributionByShard: distributionPlan.distributionByShard,
        failureDomainByCategory: distributionPlan.failureDomainByCategory,
      },
      folders,
      assets,
      tombstones,
      recentSyncRuns,
      warnings,
      availableProviders: HYDRA_PROVIDER_CATALOG,
      connectedAccounts,
      remoteWorkers,
      ...(await (async () => {
        const snap = await this.onboarding.buildMultiLaneSnapshot(ownerSubject, drive.driveId, connectedAccounts);
        const staleSchedule = Boolean(
          drive.syncScheduleMode !== 'manual' &&
          drive.lastSyncAt &&
          (!drive.nextSyncAt || Date.parse(drive.nextSyncAt) <= Date.parse(drive.lastSyncAt))
        );
        return {
          lanes: snap.lanes,
          routingPolicies: snap.routingPolicies,
          laneTiles: snap.laneTiles,
          multiLaneDiversity: snap.diversity,
          unusableAccounts: snap.unusableAccounts,
          recentOnboardingEvents: snap.recentOnboardingEvents,
          scheduleHealth: {
            stale: staleSchedule,
            lastSyncAt: drive.lastSyncAt,
            nextSyncAt: drive.nextSyncAt,
            detail: staleSchedule
              ? 'Scheduled next_sync_at is stale (<= last_sync_at); next tick will repair timestamp.'
              : 'Sync schedule healthy.',
          },
          ...(await (async () => {
            const [resources, cursors, intraPolicies, intraPlacements, schedulerState, interPlacements] = await Promise.all([
              this.inventoryStore.listProviderResources(drive.driveId).catch(() => []),
              this.inventoryStore.listInventoryCursors(drive.driveId).catch(() => []),
              this.inventoryStore.listIntraDrivePolicies(drive.driveId).catch(() => []),
              this.inventoryStore.listIntraDrivePlacements(drive.driveId).catch(() => []),
              this.inventoryStore.getSchedulerCheckpoint(drive.driveId).catch(() => null),
              this.onboarding.store.listLanePlacements(drive.driveId).catch(() => []),
            ]);
            const twoPlaneHealth = evaluateTwoPlaneDriveHealth({
              logicalAssets: assets.map((a) => ({
                ...a,
                isBackupCopy: Boolean((a.metadata as Record<string, unknown>)?.isBackupCopy),
              })) as unknown as Record<string, unknown>[],
              interDrivePlacements: interPlacements as unknown as Record<string, unknown>[],
              intraDrivePolicies: intraPolicies as unknown as Record<string, unknown>[],
              intraDrivePlacements: intraPlacements as unknown as Record<string, unknown>[],
              providerResources: resources as unknown as Record<string, unknown>[],
              shards: [...primaryShards, ...mirrorShards, ...physicalMirrorShards] as unknown as Record<string, unknown>[],
            });
            return {
              inventorySummary: {
                resources,
                cursors,
                totalResources: resources.length,
                activeResources: resources.filter((r) => r.status === 'active' || r.status === 'renamed').length,
                errorResources: resources.filter((r) =>
                  ['auth_error', 'inaccessible', 'rate_limited', 'suspended', 'unknown'].includes(r.status)
                ).length,
              },
              intraDriveSummary: {
                policies: intraPolicies,
                placements: intraPlacements,
                eligibleCount: intraPolicies.filter((p) => p.eligible).length,
                verifiedCount: intraPlacements.filter(
                  (p) => p.placementState === 'verified' && p.verificationStatus === 'verified'
                ).length,
                pendingDestinationCount: intraPolicies.filter((p) => p.eligible && p.status === 'pending_destination').length,
                failedCount: intraPlacements.filter((p) => p.placementState === 'failed').length,
              },
              schedulerState,
              twoPlaneHealth,
              catalogueBinding,
              eligibleCatalogueAccounts,
              catalogueStatus: {
                state: catalogueBinding?.connectionStatus ?? 'awaiting_account',
                routingActive: catalogueSource === 'external_catalogue',
                parityVerified: Boolean(catalogueBinding?.metadata?.parityVerified),
                lastVerifiedAt: catalogueBinding?.lastVerifiedAt ?? null,
                source: catalogueSource,
              },
            };
          })()),
        };
      })()),
    };
  }

  async updateDriveConfig(
    ownerSubject: string,
    patch: {
      name?: string;
      syncScheduleMode?: HydraSyncScheduleMode;
      syncIntervalMinutes?: number;
      tombstoneRetentionDays?: number;
      autoBackupEnabled?: boolean;
    }
  ): Promise<HydraDriveRecord> {
    assertNoHydraCredentials(patch, 'Hydrive config');
    if (patch.autoBackupEnabled === false) {
      throw new HydraServiceError(
        'Cannot disable automatic backup — mandatory deterministic mirror replication is always active on the Primary Hydrive.',
        'MANDATORY_AUTO_BACKUP',
        409
      );
    }
    const { drive } = await this.ensureDrive(ownerSubject);
    const scheduleMode = patch.syncScheduleMode || drive.syncScheduleMode;
    const interval = resolveScheduleIntervalMinutes(
      scheduleMode,
      patch.syncIntervalMinutes ?? drive.syncIntervalMinutes
    );
    const retention =
      patch.tombstoneRetentionDays !== undefined
        ? Math.max(1, Math.min(3650, Math.round(Number(patch.tombstoneRetentionDays))))
        : drive.tombstoneRetentionDays;
    const now = this.nowIso();
    return this.store.saveDrive({
      ...drive,
      name: patch.name?.trim() ? patch.name.trim().slice(0, 120) : drive.name,
      syncScheduleMode: scheduleMode,
      syncIntervalMinutes: interval ?? 1440,
      tombstoneRetentionDays: retention,
      nextSyncAt: computeNextSyncAt(scheduleMode, interval ?? 1440, this.nowFn()),
      updatedAt: now,
    });
  }

  async upsertShard(
    ownerSubject: string,
    input: {
      shardId?: string;
      role: HydraLayoutRole;
      category: HydraCategory;
      provider: string;
      accountAlias?: string | null;
      providerAccountId?: string | null;
      credentialRef?: string | null;
      workerId?: string | null;
      targetNamespace: string;
      basePath?: string;
      enabled?: boolean;
      writable?: boolean;
      healthStatus?: HydraShardRecord['healthStatus'];
      quotaTotalBytes?: number | null;
      quotaUsedBytes?: number | null;
      quotaAvailableBytes?: number | null;
      capacityStatus?: HydraShardRecord['capacityStatus'];
      priority?: number;
      metadata?: Record<string, unknown>;
    }
  ): Promise<{ shard: HydraShardRecord; independence: HydraIndependenceReport; capacity: HydraCapacitySummary; capacityParity: HydraMirrorCapacityParityReport; placementPlan: HydraAutonomousDistributionPlan }> {
    assertNoHydraCredentials(input, 'Hydra shard');
    const validation = validateHydraShardInput(input);
    if (!validation.valid) {
      throw new HydraServiceError(validation.errors.join(' '), 'INVALID_SHARD', 400, {
        errors: validation.errors,
      });
    }

    const { drive, primaryLayout, mirrorLayout, physicalMirrorLayout } = await this.ensureDrive(ownerSubject);
    const existingShards = await this.store.listShards(drive.driveId);
    const existing = input.shardId ? existingShards.find((s) => s.shardId === input.shardId) : null;

    const normalizedProvider = normalizeHydraProvider(input.provider, input.category ?? null);
    const providerFamily = resolveProviderFamily(normalizedProvider);
    const now = this.nowIso();

    const candidateShard: HydraShardRecord = {
      shardId: existing?.shardId || input.shardId || makeId('hshd'),
      driveId: drive.driveId,
      layoutId:
        input.role === 'primary'
          ? primaryLayout.layoutId
          : input.role === 'physical_mirror'
            ? physicalMirrorLayout.layoutId
            : mirrorLayout.layoutId,
      ownerSubject,
      role: input.role,
      category: input.category,
      provider: normalizedProvider,
      providerFamily,
      accountAlias: input.accountAlias?.trim() || null,
      providerAccountId: input.providerAccountId?.trim() || null,
      credentialRef: input.credentialRef?.trim() || null,
      workerId: input.workerId?.trim() || null,
      targetNamespace: input.targetNamespace.trim(),
      basePath: normalizeVolumePath(input.basePath || '', { allowEmpty: true }),
      enabled: input.enabled ?? existing?.enabled ?? true,
      writable: input.writable ?? existing?.writable ?? true,
      healthStatus: input.healthStatus ?? existing?.healthStatus ?? 'healthy',
      quotaTotalBytes:
        input.quotaTotalBytes !== undefined ? input.quotaTotalBytes : (existing?.quotaTotalBytes ?? null),
      quotaUsedBytes:
        input.quotaUsedBytes !== undefined ? input.quotaUsedBytes : (existing?.quotaUsedBytes ?? null),
      quotaAvailableBytes:
        input.quotaAvailableBytes !== undefined ? input.quotaAvailableBytes : (existing?.quotaAvailableBytes ?? null),
      capacityStatus:
        input.capacityStatus ??
        (input.quotaAvailableBytes !== undefined && input.quotaAvailableBytes !== null
          ? 'verified'
          : existing?.capacityStatus ?? 'unknown'),
      capacityMeasuredAt:
        input.capacityStatus === 'verified' ||
        (input.quotaAvailableBytes !== undefined && input.quotaAvailableBytes !== null)
          ? now
          : existing?.capacityMeasuredAt ?? null,
      priority: input.priority ?? existing?.priority ?? 100,
      metadata: { ...(existing?.metadata || {}), ...(input.metadata || {}) },
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    const nextShards = existingShards.filter((s) => s.shardId !== candidateShard.shardId);
    nextShards.push(candidateShard);
    const primaryShards = nextShards.filter((s) => s.role === 'primary');
    const mirrorShards = nextShards.filter((s) => s.role === 'mirror');
    const independence = validateProviderIndependence(primaryShards, mirrorShards);

    if (!independence.independent) {
      throw new HydraServiceError(
        independence.violations.map((v) => v.message).join(' '),
        'PROVIDER_INDEPENDENCE_VIOLATION',
        409,
        { independence }
      );
    }

    const saved = await this.store.saveShard(candidateShard);
    await this.syncAnalogousShardLinks(ownerSubject, { drive, shards: nextShards });
    const physicalMirrorShards = nextShards.filter((s) => s.role === 'physical_mirror');
    const capacity = computeHydraCapacitySummary(primaryShards, mirrorShards);
    const capacityParity = evaluateHydraMirrorCapacityParity(primaryShards, mirrorShards, physicalMirrorShards);

    // Recalculate autonomous mirror placement whenever mirror topology/capacity/health changes
    const existingAssets = await this.store.listAssets(drive.driveId);
    const placementPlan = planAutonomousMirrorDistribution({
      assets: existingAssets,
      primaryShards,
      mirrorShards,
    });
    if (candidateShard.role === 'mirror' && existingAssets.length > 0) {
      const assetById = new Map(existingAssets.map((a) => [a.assetId, a]));
      for (const entry of placementPlan.placements) {
        const asset = assetById.get(entry.assetId);
        if (!asset) continue;
        const nextDesired = entry.desiredMirrorShardId;
        const nextState: HydraPlacementState = entry.isUnprotected
          ? (asset.mirrorShardId ? 'degraded' : 'unprotected')
          : entry.needsMigration
            ? 'pending_migration'
            : (asset.placementState === 'retiring_old' ? 'retiring_old' : 'aligned');
        if (asset.desiredMirrorShardId !== nextDesired || asset.placementState !== nextState) {
          await this.store.saveAsset({
            ...asset,
            desiredMirrorShardId: nextDesired,
            placementState: nextState,
            placementUpdatedAt: now,
            updatedAt: now,
          });
        }
      }
    }

    return { shard: saved, independence, capacity, capacityParity, placementPlan };
  }

  async deleteShard(
    ownerSubject: string,
    shardId: string,
    options: { force?: boolean } = {}
  ): Promise<{ deleted: boolean; migratedAssets: number }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const allShards = await this.store.listShards(drive.driveId);
    const targetShard = allShards.find((s) => s.shardId === shardId);
    if (!targetShard) {
      throw new HydraServiceError(`Shard "${shardId}" not found.`, 'NOT_FOUND', 404);
    }

    let migratedAssets = 0;
    if (targetShard.role === 'mirror') {
      const assets = await this.store.listAssets(drive.driveId);
      const affected = assets.filter(
        (a) =>
          a.protectionStatus !== 'tombstoned' &&
          a.protectionStatus !== 'deleted' &&
          a.mirrorShardId === shardId
      );
      if (affected.length > 0) {
        const remainingMirrors = allShards.filter(
          (s) => s.role === 'mirror' && s.shardId !== shardId
        );
        const primaryShards = allShards.filter((s) => s.role === 'primary');
        const evacuationPlan = planAutonomousMirrorDistribution({
          assets: affected,
          primaryShards,
          mirrorShards: remainingMirrors,
        });
        if (evacuationPlan.unprotectedCount > 0 && !options.force) {
          throw new HydraServiceError(
            `Cannot remove mirror shard "${shardId}": ${evacuationPlan.unprotectedCount} asset(s) have no alternative compatible mirror shard and this shard holds their last verified backup.`,
            'LAST_VERIFIED_BACKUP_GUARD',
            409,
            { affectedAssetCount: affected.length, unprotectedCount: evacuationPlan.unprotectedCount }
          );
        }
        // Safely migrate affected assets off the departing shard BEFORE removing it
        if (evacuationPlan.migrationsNeeded > 0) {
          const rec = await this.reconcileMirrorPlacement(ownerSubject, {
            excludeShardIds: [shardId],
          });
          migratedAssets = rec.assetsMigrated;
          if (rec.assetsFailed > 0 && !options.force) {
            throw new HydraServiceError(
              `Cannot remove mirror shard "${shardId}": ${rec.assetsFailed} asset(s) failed safe migration to replacement mirror shards.`,
              'LAST_VERIFIED_BACKUP_GUARD',
              409,
              { assetsMigrated: rec.assetsMigrated, assetsFailed: rec.assetsFailed }
            );
          }
        }
        if (options.force) {
          const now = this.nowIso();
          const refreshed = await this.store.listAssets(drive.driveId);
          for (const a of refreshed) {
            if (a.mirrorShardId === shardId && a.protectionStatus !== 'tombstoned' && a.protectionStatus !== 'deleted') {
              await this.store.saveAsset({
                ...a,
                mirrorShardId: null,
                mirrorObjectKey: null,
                mirrorVerifiedAt: null,
                desiredMirrorShardId: null,
                protectionStatus: 'degraded_mirror_pending',
                placementState: 'unprotected',
                placementUpdatedAt: now,
                updatedAt: now,
              });
            }
          }
        }
      }
    }

    const deleted = await this.store.deleteShard(drive.driveId, shardId);
    if (!deleted) {
      throw new HydraServiceError(`Shard "${shardId}" not found.`, 'NOT_FOUND', 404);
    }
    await this.syncAnalogousShardLinks(ownerSubject);
    return { deleted: true, migratedAssets };
  }

  async upsertFolder(
    ownerSubject: string,
    input: {
      logicalPath: string;
      defaultCategory?: HydraCategory | null;
      sensitivity?: HydraSensitivity;
    }
  ): Promise<HydraFolderRecord> {
    assertNoHydraCredentials(input, 'Hydra folder');
    const safePath = normalizeVolumePath(input.logicalPath, { allowEmpty: false });
    const { drive } = await this.ensureDrive(ownerSubject);
    const existing = (await this.store.listFolders(drive.driveId)).find((f) => f.logicalPath === safePath);
    const shards = await this.store.listShards(drive.driveId);
    const effectiveCategory: HydraCategory | null =
      input.sensitivity === 'private_local_only'
        ? 'physical'
        : input.defaultCategory ?? existing?.defaultCategory ?? null;

    const namespaceMap: Record<string, unknown> = {};
    for (const role of ['primary', 'mirror'] as const) {
      const candidate = shards.find(
        (s) => s.role === role && s.enabled && (!effectiveCategory || s.category === effectiveCategory)
      );
      if (candidate) {
        namespaceMap[role] = mapLogicalPathToBackendKey({ logicalPath: safePath, shard: candidate });
      }
    }

    const now = this.nowIso();
    const savedFolder = await this.store.saveFolder({
      folderId: existing?.folderId || makeId('hfld'),
      driveId: drive.driveId,
      ownerSubject,
      logicalPath: safePath,
      defaultCategory: effectiveCategory,
      sensitivity: input.sensitivity ?? existing?.sensitivity ?? 'standard',
      backendNamespaceMap: namespaceMap,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    });
    await this.syncFolderToExternalCatalogueIfActive(drive.driveId, savedFolder);
    return savedFolder;
  }

  private findMatchingFolderRule(logicalPath: string, folders: HydraFolderRecord[]): HydraFolderRecord | null {
    const sorted = [...folders].sort((a, b) => b.logicalPath.length - a.logicalPath.length);
    for (const f of sorted) {
      if (logicalPath === f.logicalPath || logicalPath.startsWith(`${f.logicalPath}/`)) {
        return f;
      }
    }
    return null;
  }

  private selectShardForCategory(
    shards: HydraShardRecord[],
    role: HydraLayoutRole,
    category: HydraCategory,
    requiredBytes: number,
    options: { preferredShardId?: string | null; sensitivity?: HydraSensitivity | null; localOnly?: boolean } = {}
  ): HydraShardRecord | null {
    const decision = routeStoragePlacement<HydraShardRecord>({
      role: role === 'primary' ? 'primary' : 'mirror',
      category,
      shards,
      preferredShardId: options.preferredShardId ?? null,
      sensitivity: options.sensitivity ?? null,
      localOnly: options.localOnly ?? false,
      asset: { sizeBytes: requiredBytes, classificationCategory: category },
    });
    return decision.selectedShard;
  }

  private extractReplicas(asset: HydraAssetRecord): HydraReplicaEntry[] {
    const raw = (asset.metadata as Record<string, unknown> | undefined)?.hydraReplicas;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (r): r is HydraReplicaEntry =>
        Boolean(r) &&
        typeof r === 'object' &&
        typeof (r as any).shardId === 'string' &&
        typeof (r as any).objectKey === 'string' &&
        typeof (r as any).sha256Checksum === 'string'
    );
  }

  async writeAsset(
    ownerSubject: string,
    input: {
      logicalPath: string;
      content: Uint8Array | string;
      mimeType?: string;
      sensitivity?: HydraSensitivity;
      explicitCategory?: HydraCategory | null;
      targetShardId?: string | null;
      structuredRecord?: boolean;
      tableName?: string | null;
      idempotencyKey?: string;
      requireVerifiedCapacity?: boolean;
      tags?: string[];
      description?: string;
    }
  ): Promise<{
    asset: HydraAssetRecord;
    protected: boolean;
    degraded: boolean;
    replication: HydraReplicationRecord;
    idempotentHit: boolean;
    replicas?: HydraReplicaEntry[];
    replicaCount?: number;
  }> {
    const safePath = normalizeVolumePath(input.logicalPath, { allowEmpty: false });
    const bytes =
      typeof input.content === 'string' ? new TextEncoder().encode(input.content) : input.content;
    const sha256 = await sha256Hex(bytes);
    const filename = safePath.split('/').pop() || 'unnamed';
    const folderPath = safePath.includes('/') ? safePath.slice(0, safePath.lastIndexOf('/')) : '';

    const { drive } = await this.ensureDrive(ownerSubject);
    const [shards, folders, existingAsset] = await Promise.all([
      this.store.listShards(drive.driveId),
      this.store.listFolders(drive.driveId),
      this.store.getAssetByPath(drive.driveId, safePath),
    ]);

    if (
      existingAsset &&
      input.idempotencyKey &&
      existingAsset.idempotencyKey === input.idempotencyKey &&
      existingAsset.sha256Checksum === sha256 &&
      existingAsset.protectionStatus === 'protected'
    ) {
      const reps = await this.store.listReplications(drive.driveId);
      const lastRep = reps.find((r) => r.assetId === existingAsset.assetId) || {
        replicationId: makeId('hrep'),
        driveId: drive.driveId,
        assetId: existingAsset.assetId,
        ownerSubject,
        sourceShardId: existingAsset.primaryShardId,
        targetShardId: existingAsset.mirrorShardId,
        operation: 'write' as const,
        status: 'verified' as const,
        expectedChecksum: sha256,
        verifiedChecksum: sha256,
        verifiedSizeBytes: bytes.byteLength,
        attemptCount: 1,
        maxAttempts: 5,
        nextRetryAt: null,
        idempotencyKey: input.idempotencyKey,
        errorCode: null,
        errorMessage: null,
        checkpoint: { idempotentHit: true },
        startedAt: existingAsset.updatedAt,
        completedAt: existingAsset.updatedAt,
        createdAt: existingAsset.updatedAt,
        updatedAt: existingAsset.updatedAt,
      };
      return {
        asset: existingAsset,
        protected: true,
        degraded: false,
        replication: lastRep,
        idempotentHit: true,
      };
    }

    const primaryShards = shards.filter((s) => s.role === 'primary');
    const mirrorShards = shards.filter((s) => s.role === 'mirror');
    const independence = validateProviderIndependence(primaryShards, mirrorShards);
    if (!independence.independent) {
      throw new HydraServiceError(
        `Write blocked: ${independence.violations.map((v) => v.message).join(' ')}`,
        'PROVIDER_INDEPENDENCE_VIOLATION',
        409,
        { independence }
      );
    }

    const folderRule = this.findMatchingFolderRule(safePath, folders);
    let explicitCat = input.explicitCategory ?? null;
    let requestedPrimaryShard: HydraShardRecord | null = null;
    if (input.targetShardId) {
      const found = shards.find((s) => s.shardId === input.targetShardId);
      if (!found || found.role !== 'primary') {
        throw new HydraServiceError(
          `Target primary shard "${input.targetShardId}" was not found on this Hydrive.`,
          'TARGET_SHARD_NOT_FOUND',
          404
        );
      }
      if (!found.enabled || !found.writable || found.healthStatus !== 'healthy') {
        throw new HydraServiceError(
          `Target primary shard "${found.shardId}" is not healthy and writable.`,
          'TARGET_SHARD_UNAVAILABLE',
          503
        );
      }
      requestedPrimaryShard = found;
      if (!explicitCat) explicitCat = found.category;
    }

    const classification = classifyHydraAsset({
      logicalPath: safePath,
      filename,
      mimeType: input.mimeType,
      sizeBytes: bytes.byteLength,
      sensitivity: input.sensitivity,
      explicitCategory: explicitCat,
      folderRule,
      structuredRecord: input.structuredRecord === true,
      tableName: input.tableName ?? null,
    });

    if (requestedPrimaryShard && !classification.cloudAllowed && requestedPrimaryShard.category !== 'physical') {
      throw new HydraServiceError(
        'Private/local-only assets cannot be routed to a non-physical shard.',
        'PRIVATE_ASSET_CLOUD_BLOCKED',
        403
      );
    }

    // Route primary + mirror placement through Gravity's dedicated storage-routing profile (hydra_storage_v1).
    const writeRoute = routeStorageOperation({
      operation: 'write',
      asset: {
        assetId: existingAsset?.assetId,
        logicalPath: safePath,
        sizeBytes: bytes.byteLength,
        classificationCategory: classification.category,
        sensitivity: classification.sensitivity,
        localOnly: !classification.cloudAllowed,
        primaryShardId: existingAsset?.primaryShardId || null,
        mirrorShardId: existingAsset?.mirrorShardId || null,
      },
      category: classification.category,
      sensitivity: classification.sensitivity,
      localOnly: !classification.cloudAllowed,
      preferredPrimaryShardId:
        requestedPrimaryShard && requestedPrimaryShard.category === classification.category
          ? requestedPrimaryShard.shardId
          : existingAsset?.primaryShardId || null,
      primaryShards,
      mirrorShards,
      shards,
      currentMirrorShardId: existingAsset?.mirrorShardId || null,
      requireVerifiedCapacity: Boolean(input.requireVerifiedCapacity),
    }) as {
      primaryShard: HydraShardRecord | null;
      mirror: ReturnType<typeof selectDeterministicMirrorPlacement>;
    };

    const primaryShard =
      requestedPrimaryShard && requestedPrimaryShard.category === classification.category
        ? requestedPrimaryShard
        : writeRoute.primaryShard;
    if (!primaryShard) {
      if (!classification.cloudAllowed) {
        throw new HydraServiceError(
          'No healthy writable primary physical ATAX Remote worker shard is available. Private/offline assets will never fall back to cloud storage.',
          'PHYSICAL_SHARD_UNAVAILABLE',
          503
        );
      }
      throw new HydraServiceError(
        `No healthy writable primary "${classification.category}" shard with sufficient capacity is available.`,
        'PRIMARY_SHARD_UNAVAILABLE',
        507
      );
    }

    await this.syncAnalogousShardLinks(ownerSubject, { drive, shards });

    // Re-evaluate mirror placement with the confirmed primaryShard via Gravity's storage-routing profile
    // (exactly ONE verified backup copy per logical asset; zero extra primary clones).
    const placementDecision =
      writeRoute.primaryShard?.shardId === primaryShard.shardId
        ? writeRoute.mirror
        : selectDeterministicMirrorPlacement({
            asset: {
              assetId: existingAsset?.assetId,
              logicalPath: safePath,
              sizeBytes: bytes.byteLength,
              classificationCategory: classification.category,
              sensitivity: classification.sensitivity,
            },
            category: classification.category,
            primaryShard,
            primaryShards,
            mirrorShards,
            currentMirrorShardId: existingAsset?.mirrorShardId || null,
            requireVerifiedCapacity: Boolean(input.requireVerifiedCapacity),
          });

    const desiredMirrorShard = placementDecision.selectedShard;
    if (
      input.requireVerifiedCapacity &&
      (primaryShard.capacityStatus !== 'verified' || !desiredMirrorShard || !placementDecision.selectedCapacityVerified)
    ) {
      throw new HydraServiceError(
        `Protected write blocked: verified capacity parity is required for category "${classification.category}".`,
        'CAPACITY_UNVERIFIED',
        409
      );
    }

    const adapter = this.adapters.get(classification.category);
    const now = this.nowIso();

    const primaryWrite = await adapter.writeObject({
      shard: primaryShard,
      logicalPath: safePath,
      content: bytes,
      mimeType: input.mimeType,
      expectedSha256: sha256,
      idempotencyKey: input.idempotencyKey,
    });
    const primaryVerify = await adapter.verifyObject(
      primaryShard,
      primaryWrite.objectKey,
      sha256,
      bytes.byteLength
    );
    if (!primaryVerify.exists || !primaryVerify.checksumMatches || !primaryVerify.sizeMatches) {
      throw new HydraServiceError(
        'Primary copy failed independent checksum/size verification after write.',
        'PRIMARY_VERIFICATION_FAILED',
        502
      );
    }

    let effectiveMirrorShard: HydraShardRecord | null = null;
    let mirrorObjectKey: string | null = null;
    let mirrorVerifiedAt: string | null = null;
    let mirrorErrorCode: string | null = null;
    let mirrorErrorMessage: string | null = null;

    if (placementDecision.rankedCandidates.length === 0) {
      const exhausted = placementDecision.ineligibleShards.some((s) => s.reason === 'INSUFFICIENT_CAPACITY');
      mirrorErrorCode = exhausted
        ? 'MIRROR_CAPACITY_EXHAUSTED'
        : classification.cloudAllowed
          ? 'MIRROR_SHARD_UNAVAILABLE'
          : 'MIRROR_PHYSICAL_WORKER_UNAVAILABLE';
      mirrorErrorMessage = exhausted
        ? `All compatible mirror "${classification.category}" shards lack sufficient verified capacity; asset stored on primary only as degraded.`
        : `No healthy writable mirror "${classification.category}" shard available; asset stored on primary only as degraded.`;
    } else {
      // Try deterministically ranked mirror candidates until ONE succeeds and passes independent verification.
      for (const candidate of placementDecision.rankedCandidates) {
        try {
          const mirrorWrite = await adapter.writeObject({
            shard: candidate,
            logicalPath: safePath,
            content: bytes,
            mimeType: input.mimeType,
            expectedSha256: sha256,
            idempotencyKey: input.idempotencyKey,
          });
          const mirrorVerify = await adapter.verifyObject(
            candidate,
            mirrorWrite.objectKey,
            sha256,
            bytes.byteLength
          );
          if (!mirrorVerify.exists || !mirrorVerify.checksumMatches || !mirrorVerify.sizeMatches) {
            mirrorErrorCode = 'MIRROR_CHECKSUM_MISMATCH';
            mirrorErrorMessage = `Mirror copy on "${candidate.shardId}" failed independent checksum/size verification.`;
            continue;
          }
          effectiveMirrorShard = candidate;
          mirrorObjectKey = mirrorWrite.objectKey;
          mirrorVerifiedAt = mirrorVerify.verifiedAt;
          mirrorErrorCode = null;
          mirrorErrorMessage = null;
          break;
        } catch (err) {
          mirrorErrorCode = err instanceof HydraAdapterError ? err.code : 'MIRROR_WRITE_FAILED';
          mirrorErrorMessage = err instanceof Error ? err.message : 'Mirror write failed.';
        }
      }
    }

    const verifiedReplicas: HydraReplicaEntry[] = [
      {
        shardId: primaryShard.shardId,
        role: 'primary',
        provider: primaryShard.provider,
        objectKey: primaryWrite.objectKey,
        sha256Checksum: sha256,
        sizeBytes: bytes.byteLength,
        verifiedAt: primaryVerify.verifiedAt,
      },
    ];
    let effectiveMirrorShardId: string | null = effectiveMirrorShard?.shardId || desiredMirrorShard?.shardId || null;
    if (effectiveMirrorShard && mirrorVerifiedAt && mirrorObjectKey) {
      verifiedReplicas.push({
        shardId: effectiveMirrorShard.shardId,
        role: 'mirror',
        provider: effectiveMirrorShard.provider,
        objectKey: mirrorObjectKey,
        sha256Checksum: sha256,
        sizeBytes: bytes.byteLength,
        verifiedAt: mirrorVerifiedAt,
      });
    }

    // Third Mirror (Physical ATAX Remote Backup): replicate every stored asset to healthy
    // enrolled physical_mirror ATAX Remote workspace directories as an offline-resilient 3rd tier.
    const thirdMirrorTargets = shards
      .filter(
        (s) =>
          s.role === 'physical_mirror' &&
          s.category === 'physical' &&
          s.enabled &&
          s.writable &&
          s.healthStatus === 'healthy' &&
          (s.capacityStatus !== 'verified' ||
            s.quotaAvailableBytes === null ||
            s.quotaAvailableBytes >= bytes.byteLength)
      )
      .sort((a, b) => a.priority - b.priority);

    if (thirdMirrorTargets.length > 0) {
      const physicalAdapter = this.adapters.get('physical');
      for (const physShard of thirdMirrorTargets) {
        try {
          const physWrite = await physicalAdapter.writeObject({
            shard: physShard,
            logicalPath: safePath,
            content: bytes,
            mimeType: input.mimeType,
            expectedSha256: sha256,
            idempotencyKey: input.idempotencyKey,
          });
          const physVerify = await physicalAdapter.verifyObject(
            physShard,
            physWrite.objectKey,
            sha256,
            bytes.byteLength
          );
          if (physVerify.exists && physVerify.checksumMatches && physVerify.sizeMatches) {
            verifiedReplicas.push({
              shardId: physShard.shardId,
              role: 'physical_mirror',
              provider: physShard.provider,
              objectKey: physWrite.objectKey,
              sha256Checksum: sha256,
              sizeBytes: bytes.byteLength,
              verifiedAt: physVerify.verifiedAt,
            });
          }
        } catch {
          // Non-fatal if an ATAX Remote physical worker is temporarily offline
        }
      }
    }

    const isProtected = Boolean(mirrorVerifiedAt && mirrorObjectKey && effectiveMirrorShard);
    const retryAt = isProtected ? null : new Date(this.nowFn().getTime() + 60_000).toISOString();
    const desiredMirrorShardId = desiredMirrorShard?.shardId || null;
    const computedPlacementState: HydraPlacementState = !isProtected
      ? (desiredMirrorShardId ? 'degraded' : 'unprotected')
      : desiredMirrorShardId && effectiveMirrorShard?.shardId !== desiredMirrorShardId
        ? 'pending_migration'
        : 'aligned';

    // Never drop an existing verified mirror reference if this update failed mirror verification;
    // keep protectionStatus degraded so retries are triggered without losing track of the previous copy.
    const previousMirrorShardId = existingAsset?.mirrorShardId || null;
    const previousMirrorObjectKey = existingAsset?.mirrorObjectKey || null;

    const assetRecord = await this.store.saveAsset({
      assetId: existingAsset?.assetId || makeId('hast'),
      driveId: drive.driveId,
      ownerSubject,
      logicalPath: safePath,
      folderPath,
      filename,
      mimeType: input.mimeType || 'application/octet-stream',
      sizeBytes: bytes.byteLength,
      sha256Checksum: sha256,
      classificationCategory: classification.category,
      classificationReason: classification.reason,
      sensitivity: classification.sensitivity,
      protectionStatus: isProtected ? 'protected' : 'degraded_mirror_pending',
      primaryShardId: primaryShard.shardId,
      primaryObjectKey: primaryWrite.objectKey,
      primaryVerifiedAt: primaryVerify.verifiedAt,
      mirrorShardId: isProtected ? effectiveMirrorShardId : (existingAsset?.mirrorShardId ?? effectiveMirrorShardId),
      mirrorObjectKey: isProtected ? mirrorObjectKey : null,
      mirrorVerifiedAt: isProtected ? mirrorVerifiedAt : null,
      desiredMirrorShardId,
      placementState: computedPlacementState,
      placementVersion: (existingAsset?.placementVersion || 0) + 1,
      placementUpdatedAt: now,
      migrationTargetShardId: null,
      migrationTargetObjectKey: null,
      retryCount: isProtected ? 0 : (existingAsset?.retryCount || 0) + 1,
      lastErrorCode: mirrorErrorCode,
      lastErrorMessage: mirrorErrorMessage,
      nextRetryAt: retryAt,
      version: (existingAsset?.version || 0) + 1,
      idempotencyKey: input.idempotencyKey || null,
      metadata: {
        ...(existingAsset?.metadata || {}),
        cloudAllowed: classification.cloudAllowed,
        hydraReplicas: verifiedReplicas,
        hydraReplicaCount: verifiedReplicas.length,
        placementAlgorithm: placementDecision.algorithm,
      },
      createdAt: existingAsset?.createdAt || now,
      updatedAt: now,
    });

    // If an update placed the new verified mirror on a different shard than the old mirror,
    // safely retire the old mirror copy ONLY AFTER the new copy is verified and durably saved.
    if (
      isProtected &&
      previousMirrorShardId &&
      previousMirrorObjectKey &&
      effectiveMirrorShardId &&
      previousMirrorShardId !== effectiveMirrorShardId
    ) {
      const oldMirrorShard = shards.find((s) => s.shardId === previousMirrorShardId);
      if (oldMirrorShard) {
        await adapter.deleteObject(oldMirrorShard, previousMirrorObjectKey).catch(() => ({ deleted: false }));
      }
    }
    const replication = await this.store.saveReplication({
      replicationId: makeId('hrep'),
      driveId: drive.driveId,
      assetId: assetRecord.assetId,
      ownerSubject,
      sourceShardId: primaryShard.shardId,
      targetShardId: effectiveMirrorShardId,
      operation: 'write',
      status: isProtected ? 'verified' : 'retrying',
      expectedChecksum: sha256,
      verifiedChecksum: isProtected ? sha256 : null,
      verifiedSizeBytes: isProtected ? bytes.byteLength : null,
      attemptCount: 1,
      maxAttempts: 5,
      nextRetryAt: retryAt,
      idempotencyKey: input.idempotencyKey || null,
      errorCode: mirrorErrorCode,
      errorMessage: mirrorErrorMessage,
      checkpoint: {
        primaryVerified: true,
        mirrorVerified: isProtected,
        replicaCount: verifiedReplicas.length,
        replicaShardIds: verifiedReplicas.map((r) => r.shardId),
      },
      startedAt: now,
      completedAt: isProtected ? now : null,
      createdAt: now,
      updatedAt: now,
    });

    // Replicate across all configured independent mirror lanes (mirror_1, mirror_2, mirror_3, ...)
    const configuredLanes = await this.onboarding.store.listLanes(drive.driveId);
    const hasMultiLaneMirrors = configuredLanes.some((l) => l.enabled && l.laneKey !== 'primary' && l.laneKey !== 'mirror_1') ||
      shards.some((s) => s.enabled && s.laneKey && s.laneKey !== 'primary' && s.laneKey !== 'mirror_1');
    let finalAsset = assetRecord;
    let finalProtected = isProtected;
    if (hasMultiLaneMirrors) {
      const multiLaneRes = await this.onboarding.replicateAssetAcrossLanes(ownerSubject, assetRecord, bytes, {
        primaryShard,
      });
      const reloaded = await this.store.getAsset(drive.driveId, assetRecord.assetId);
      if (reloaded) finalAsset = reloaded;
      finalProtected = multiLaneRes.protectionStatus === 'protected';
    }

    await this.syncAssetToExternalCatalogueIfActive(drive.driveId, finalAsset, verifiedReplicas);
    return {
      asset: finalAsset,
      protected: finalProtected,
      degraded: !finalProtected,
      replication,
      idempotentHit: false,
      replicas: verifiedReplicas,
      replicaCount: verifiedReplicas.length,
    };
  }

  async listAssets(
    ownerSubject: string,
    filters: {
      category?: HydraCategory | null;
      pathPrefix?: string | null;
      includeDeleted?: boolean;
    } = {}
  ): Promise<{ driveId: string; assets: HydraAssetRecord[] }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    let assets = await this.store.listAssets(drive.driveId);
    if (!filters.includeDeleted) {
      assets = assets.filter((a) => a.protectionStatus !== 'tombstoned');
    }
    if (filters.category) {
      assets = assets.filter((a) => a.classificationCategory === filters.category);
    }
    if (filters.pathPrefix && filters.pathPrefix.trim()) {
      const cleanPrefix = normalizeVolumePath(filters.pathPrefix, { allowEmpty: true });
      if (cleanPrefix) {
        assets = assets.filter(
          (a) => a.logicalPath === cleanPrefix || a.logicalPath.startsWith(`${cleanPrefix}/`)
        );
      }
    }
    return { driveId: drive.driveId, assets };
  }

  async searchAssets(
    ownerSubject: string,
    options: {
      query?: string;
      category?: HydraCategory | null;
      shardId?: string | null;
      tags?: string[];
      includeDeleted?: boolean;
      limit?: number;
      minScore?: number;
    } = {}
  ) {
    const { drive } = await this.ensureDrive(ownerSubject);
    const [assets, shards] = await Promise.all([
      this.store.listAssets(drive.driveId),
      this.store.listShards(drive.driveId),
    ]);
    const hits = searchHydraAssets(assets as any, shards as any, options);
    return {
      driveId: drive.driveId,
      query: String(options.query || '').trim(),
      total: hits.length,
      hits,
    };
  }

  async readAsset(
    ownerSubject: string,
    query: { assetId?: string; logicalPath?: string }
  ): Promise<{
    asset: HydraAssetRecord;
    contentBase64: string;
    contentText: string | null;
    verifiedChecksum: string;
    sizeBytes: number;
    servedFromRole: HydraLayoutRole;
    shardId: string;
    provider: string;
    healedShards: string[];
    links: ReturnType<typeof buildHydraAssetLinks>;
    primaryUrl: string | null;
    mirrorUrl: string | null;
    tags: string[];
    assetKind: ReturnType<typeof classifyHydraAssetKind>;
  }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const [shards, assets] = await Promise.all([
      this.store.listShards(drive.driveId),
      this.store.listAssets(drive.driveId),
    ]);
    let asset: HydraAssetRecord | null = null;
    if (query.assetId) {
      asset = assets.find((a) => a.assetId === query.assetId) || null;
    } else if (query.logicalPath) {
      const safePath = normalizeVolumePath(query.logicalPath, { allowEmpty: false });
      asset = assets.find((a) => a.logicalPath === safePath) || null;
    }
    if (!asset || asset.protectionStatus === 'tombstoned') {
      throw new HydraServiceError('Hydrive asset not found.', 'ASSET_NOT_FOUND', 404);
    }

    const adapter = this.adapters.get(asset.classificationCategory);
    const storedReplicas = this.extractReplicas(asset);
    const readRoute = routeStorageOperation({
      operation: 'read',
      asset,
      shards,
      replicas: storedReplicas,
    }) as {
      orderedSources: Array<{ role: HydraLayoutRole; shardId: string; objectKey: string }>;
      ineligibleSources: Array<{ role: HydraLayoutRole; shardId: string; objectKey: string }>;
    };
    const candidates: Array<{ role: HydraLayoutRole; shardId: string; key: string }> = [
      ...readRoute.orderedSources.map((s) => ({ role: s.role, shardId: s.shardId, key: s.objectKey })),
      ...readRoute.ineligibleSources.map((s) => ({ role: s.role, shardId: s.shardId, key: s.objectKey })),
    ];

    let lastErr: Error | null = null;
    const damagedCandidates: Array<{ role: HydraLayoutRole; shardId: string; key: string }> = [];
    for (const candidate of candidates) {
      const shard = shards.find((s) => s.shardId === candidate.shardId);
      if (!shard || !shard.enabled) {
        damagedCandidates.push(candidate);
        continue;
      }
      try {
        const candAdapter = candidate.role === 'physical_mirror' ? this.adapters.get('physical') : adapter;
        const result = await candAdapter.readObject(shard, candidate.key);
        if (!result) {
          damagedCandidates.push(candidate);
          continue;
        }
        const actualChecksum = await sha256Hex(result.content);
        if (actualChecksum !== asset.sha256Checksum) {
          damagedCandidates.push(candidate);
          throw new HydraServiceError(
            `Checksum mismatch reading "${asset.logicalPath}" from ${candidate.role} shard "${shard.shardId}".`,
            'CHECKSUM_MISMATCH',
            502
          );
        }

        // Hydra Self-Healing ("Regrow a Head"): if an earlier head (e.g. primary) was missing or
        // corrupted and is currently writable/healthy, automatically regrow it from this verified copy.
        const healedShards: string[] = [];
        let updatedAsset = asset;
        if (damagedCandidates.length > 0) {
          const replicasMap = new Map<string, HydraReplicaEntry>(
            this.extractReplicas(updatedAsset).map((r) => [r.shardId, r])
          );
          for (const damaged of damagedCandidates) {
            const targetShard = shards.find((s) => s.shardId === damaged.shardId);
            if (!targetShard || !targetShard.enabled || !targetShard.writable || targetShard.healthStatus !== 'healthy') {
              continue;
            }
            try {
              const healWrite = await adapter.writeObject({
                shard: targetShard,
                logicalPath: updatedAsset.logicalPath,
                content: result.content,
                mimeType: updatedAsset.mimeType,
                expectedSha256: actualChecksum,
              });
              const healVerify = await adapter.verifyObject(
                targetShard,
                healWrite.objectKey,
                actualChecksum,
                result.content.byteLength
              );
              if (healVerify.exists && healVerify.checksumMatches && healVerify.sizeMatches) {
                healedShards.push(targetShard.shardId);
                replicasMap.set(targetShard.shardId, {
                  shardId: targetShard.shardId,
                  role: targetShard.role,
                  provider: targetShard.provider,
                  objectKey: healWrite.objectKey,
                  sha256Checksum: actualChecksum,
                  sizeBytes: result.content.byteLength,
                  verifiedAt: healVerify.verifiedAt,
                });
                const nowIso = this.nowIso();
                updatedAsset = await this.store.saveAsset({
                  ...updatedAsset,
                  primaryObjectKey:
                    targetShard.shardId === updatedAsset.primaryShardId
                      ? healWrite.objectKey
                      : updatedAsset.primaryObjectKey,
                  primaryVerifiedAt:
                    targetShard.shardId === updatedAsset.primaryShardId
                      ? healVerify.verifiedAt
                      : updatedAsset.primaryVerifiedAt,
                  mirrorObjectKey:
                    targetShard.shardId === updatedAsset.mirrorShardId
                      ? healWrite.objectKey
                      : updatedAsset.mirrorObjectKey,
                  mirrorVerifiedAt:
                    targetShard.shardId === updatedAsset.mirrorShardId
                      ? healVerify.verifiedAt
                      : updatedAsset.mirrorVerifiedAt,
                  metadata: {
                    ...(updatedAsset.metadata || {}),
                    hydraReplicas: Array.from(replicasMap.values()),
                    hydraReplicaCount: replicasMap.size,
                    lastHealedAt: nowIso,
                  },
                  updatedAt: nowIso,
                });
                await this.store.saveReplication({
                  replicationId: makeId('hrep'),
                  driveId: drive.driveId,
                  assetId: updatedAsset.assetId,
                  ownerSubject,
                  sourceShardId: shard.shardId,
                  targetShardId: targetShard.shardId,
                  operation: 'restore',
                  status: 'verified',
                  expectedChecksum: actualChecksum,
                  verifiedChecksum: healVerify.sha256Checksum,
                  verifiedSizeBytes: healVerify.sizeBytes,
                  attemptCount: 1,
                  maxAttempts: 5,
                  nextRetryAt: null,
                  idempotencyKey: null,
                  errorCode: null,
                  errorMessage: null,
                  checkpoint: { selfHealedOnRead: true, sourceRole: candidate.role },
                  startedAt: nowIso,
                  completedAt: nowIso,
                  createdAt: nowIso,
                  updatedAt: nowIso,
                });
              }
            } catch {
              // Shard may still be offline/faulted; keep serving from surviving head
            }
          }
        }

        const isText =
          updatedAsset.mimeType.startsWith('text/') ||
          updatedAsset.mimeType === 'application/json' ||
          updatedAsset.mimeType === 'application/sql' ||
          updatedAsset.mimeType === 'application/x-ndjson' ||
          updatedAsset.mimeType === 'application/xml' ||
          updatedAsset.mimeType === 'application/javascript';
        return {
          asset: updatedAsset,
          contentBase64: Buffer.from(result.content).toString('base64'),
          contentText: isText ? new TextDecoder().decode(result.content) : null,
          verifiedChecksum: actualChecksum,
          sizeBytes: result.content.byteLength,
          servedFromRole: candidate.role,
          shardId: shard.shardId,
          provider: shard.provider,
          healedShards,
          links: buildHydraAssetLinks(updatedAsset as any, shards as any),
          primaryUrl: buildHydraAssetLinks(updatedAsset as any, shards as any).primary?.url || null,
          mirrorUrl: buildHydraAssetLinks(updatedAsset as any, shards as any).mirror?.url || null,
          tags: deriveHydraAssetTags(updatedAsset as any),
          assetKind: classifyHydraAssetKind(updatedAsset as any),
        };
      } catch (err) {
        damagedCandidates.push(candidate);
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    throw new HydraServiceError(
      lastErr ? `Unable to read asset "${asset.logicalPath}": ${lastErr.message}` : `Asset "${asset.logicalPath}" could not be read from any Hydra replica shard.`,
      'ASSET_UNREADABLE',
      503
    );
  }

  async healAsset(
    ownerSubject: string,
    assetId: string
  ): Promise<{
    asset: HydraAssetRecord;
    sourceShardId: string;
    verifiedCount: number;
    healedShards: string[];
    failedShards: string[];
    replicaCount: number;
  }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const [shards, asset] = await Promise.all([
      this.store.listShards(drive.driveId),
      this.store.getAsset(drive.driveId, assetId),
    ]);
    if (!asset || asset.protectionStatus === 'tombstoned') {
      throw new HydraServiceError(`Asset "${assetId}" not found.`, 'NOT_FOUND', 404);
    }

    const adapter = this.adapters.get(asset.classificationCategory);
    const healRoute = routeStorageOperation({
      operation: 'heal',
      asset,
      shards,
      replicas: this.extractReplicas(asset),
    }) as {
      orderedSources: Array<{ shardId: string; objectKey: string }>;
    };
    const sourceCandidates: Array<{ shardId: string; key: string }> = healRoute.orderedSources.map((s) => ({
      shardId: s.shardId,
      key: s.objectKey,
    }));

    let intactBytes: Uint8Array | null = null;
    let sourceShardId: string | null = null;
    for (const cand of sourceCandidates) {
      const shard = shards.find((s) => s.shardId === cand.shardId && s.enabled);
      if (!shard) continue;
      try {
        const readRes = await adapter.readObject(shard, cand.key);
        if (!readRes) continue;
        const hash = await sha256Hex(readRes.content);
        if (hash === asset.sha256Checksum && readRes.content.byteLength === asset.sizeBytes) {
          intactBytes = readRes.content;
          sourceShardId = shard.shardId;
          break;
        }
      } catch {
        // Try next surviving head
      }
    }

    if (!intactBytes || !sourceShardId) {
      throw new HydraServiceError(
        `Cannot heal asset "${asset.logicalPath}": no verified intact Hydra replica is currently reachable.`,
        'NO_INTACT_REPLICA',
        503
      );
    }

    // Build deterministic target set: owner primary shard + 1 deterministically selected mirror shard
    // (never extra primary copies and never blanket fan-out to all mirror shards).
    const primaryShardsAll = shards.filter((s) => s.role === 'primary');
    const mirrorShardsAll = shards.filter((s) => s.role === 'mirror');
    const primaryTarget = shards.find(
      (s) => s.shardId === asset.primaryShardId && s.enabled && s.writable && s.healthStatus === 'healthy'
    );
    const healPlacement = selectDeterministicMirrorPlacement({
      asset,
      category: asset.classificationCategory,
      primaryShard: shards.find((s) => s.shardId === asset.primaryShardId) || null,
      primaryShards: primaryShardsAll,
      mirrorShards: mirrorShardsAll,
      currentMirrorShardId: asset.mirrorShardId || null,
    });
    const currentMirrorHealthy = shards.find(
      (s) =>
        s.shardId === asset.mirrorShardId &&
        s.role === 'mirror' &&
        s.enabled &&
        s.writable &&
        s.healthStatus === 'healthy'
    );
    const preferredMirror = currentMirrorHealthy || healPlacement.selectedShard || undefined;
    const desiredShards: HydraShardRecord[] = [];
    const desiredIds = new Set<string>();
    const addDesired = (s: HydraShardRecord | undefined) => {
      if (!s || desiredIds.has(s.shardId)) return;
      desiredIds.add(s.shardId);
      desiredShards.push(s);
    };
    addDesired(primaryTarget);
    addDesired(preferredMirror);

    const existingMap = new Map<string, HydraReplicaEntry>(
      this.extractReplicas(asset).map((r) => [r.shardId, r])
    );
    const healedShards: string[] = [];
    const failedShards: string[] = [];
    const nextReplicas: HydraReplicaEntry[] = [];
    let primaryObjectKey = asset.primaryObjectKey;
    let primaryVerifiedAt = asset.primaryVerifiedAt;
    let mirrorShardId = asset.mirrorShardId;
    let mirrorObjectKey = asset.mirrorObjectKey;
    let mirrorVerifiedAt = asset.mirrorVerifiedAt;

    for (const target of desiredShards) {
      const existingKey =
        target.shardId === asset.primaryShardId
          ? asset.primaryObjectKey
          : target.shardId === asset.mirrorShardId
            ? asset.mirrorObjectKey
            : existingMap.get(target.shardId)?.objectKey || null;

      let alreadyIntact = false;
      if (existingKey) {
        try {
          const check = await adapter.verifyObject(target, existingKey, asset.sha256Checksum, asset.sizeBytes);
          if (check.exists && check.checksumMatches && check.sizeMatches) {
            alreadyIntact = true;
            nextReplicas.push({
              shardId: target.shardId,
              role: target.role,
              provider: target.provider,
              objectKey: existingKey,
              sha256Checksum: asset.sha256Checksum,
              sizeBytes: asset.sizeBytes,
              verifiedAt: check.verifiedAt,
            });
          }
        } catch {
          alreadyIntact = false;
        }
      }

      if (!alreadyIntact) {
        try {
          const writeRes = await adapter.writeObject({
            shard: target,
            logicalPath: asset.logicalPath,
            content: intactBytes,
            mimeType: asset.mimeType,
            expectedSha256: asset.sha256Checksum,
          });
          const verifyRes = await adapter.verifyObject(
            target,
            writeRes.objectKey,
            asset.sha256Checksum,
            asset.sizeBytes
          );
          if (verifyRes.exists && verifyRes.checksumMatches && verifyRes.sizeMatches) {
            healedShards.push(target.shardId);
            nextReplicas.push({
              shardId: target.shardId,
              role: target.role,
              provider: target.provider,
              objectKey: writeRes.objectKey,
              sha256Checksum: asset.sha256Checksum,
              sizeBytes: asset.sizeBytes,
              verifiedAt: verifyRes.verifiedAt,
            });
            if (target.shardId === asset.primaryShardId) {
              primaryObjectKey = writeRes.objectKey;
              primaryVerifiedAt = verifyRes.verifiedAt;
            }
            if (target.role === 'mirror' && (!mirrorVerifiedAt || target.shardId === asset.mirrorShardId)) {
              mirrorShardId = target.shardId;
              mirrorObjectKey = writeRes.objectKey;
              mirrorVerifiedAt = verifyRes.verifiedAt;
            }
          } else {
            failedShards.push(target.shardId);
          }
        } catch {
          failedShards.push(target.shardId);
        }
      }
    }

    const nowIso = this.nowIso();
    const hasVerifiedPrimary = nextReplicas.some((r) => r.role === 'primary');
    const hasVerifiedMirror = nextReplicas.some((r) => r.role === 'mirror');
    const healDesiredMirrorId = healPlacement.selectedShard?.shardId || mirrorShardId || null;
    const healProtected = hasVerifiedPrimary && hasVerifiedMirror;
    const updatedAsset = await this.store.saveAsset({
      ...asset,
      primaryObjectKey,
      primaryVerifiedAt,
      mirrorShardId,
      mirrorObjectKey,
      mirrorVerifiedAt,
      desiredMirrorShardId: healDesiredMirrorId,
      placementState: !healProtected
        ? (healDesiredMirrorId ? 'degraded' : 'unprotected')
        : healDesiredMirrorId && mirrorShardId !== healDesiredMirrorId
          ? 'pending_migration'
          : 'aligned',
      placementUpdatedAt: nowIso,
      retryCount: healProtected ? 0 : (asset.retryCount || 0) + 1,
      lastErrorCode: healProtected ? null : 'HEAL_INCOMPLETE',
      lastErrorMessage: healProtected ? null : 'One or more target copies could not be healed.',
      nextRetryAt: healProtected ? null : new Date(this.nowFn().getTime() + 60_000).toISOString(),
      protectionStatus: healProtected ? 'protected' : 'degraded_mirror_pending',
      metadata: {
        ...(asset.metadata || {}),
        hydraReplicas: nextReplicas,
        hydraReplicaCount: nextReplicas.length,
        lastHealedAt: nowIso,
      },
      updatedAt: nowIso,
    });

    return {
      asset: updatedAsset,
      sourceShardId,
      verifiedCount: nextReplicas.length,
      healedShards,
      failedShards,
      replicaCount: nextReplicas.length,
    };
  }

  async deleteAsset(
    ownerSubject: string,
    assetId: string,
    { reason = null, deletedBy = 'operator' }: { reason?: string | null; deletedBy?: string } = {}
  ): Promise<{ asset: HydraAssetRecord; tombstone: HydraTombstoneRecord }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const asset = await this.store.getAsset(drive.driveId, assetId);
    if (!asset) {
      throw new HydraServiceError(`Asset "${assetId}" not found.`, 'NOT_FOUND', 404);
    }

    const shards = await this.store.listShards(drive.driveId);
    const primaryShard = shards.find((s) => s.shardId === asset.primaryShardId) || null;
    if (primaryShard && asset.primaryObjectKey) {
      const adapter = this.adapters.get(asset.classificationCategory);
      await adapter.deleteObject(primaryShard, asset.primaryObjectKey).catch(() => ({ deleted: false }));
    }

    const now = this.nowFn();
    const nowIso = now.toISOString();
    const retainUntil = new Date(
      now.getTime() + drive.tombstoneRetentionDays * 24 * 60 * 60 * 1000
    ).toISOString();

    const tombstone = await this.store.saveTombstone({
      tombstoneId: makeId('htmb'),
      driveId: drive.driveId,
      assetId: asset.assetId,
      ownerSubject,
      logicalPath: asset.logicalPath,
      sha256Checksum: asset.sha256Checksum,
      sizeBytes: asset.sizeBytes,
      primaryShardId: asset.primaryShardId,
      primaryObjectKey: asset.primaryObjectKey,
      mirrorShardId: asset.mirrorShardId,
      mirrorObjectKey: asset.mirrorObjectKey,
      deletedBy,
      reason,
      deletedAt: nowIso,
      retainUntil,
      mirrorDeleteStatus: 'retained',
      restoredAt: null,
      purgedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const updatedAsset = await this.store.saveAsset({
      ...asset,
      protectionStatus: 'tombstoned',
      primaryVerifiedAt: null,
      updatedAt: nowIso,
    });

    return { asset: updatedAsset, tombstone };
  }

  async restoreAsset(
    ownerSubject: string,
    assetId: string
  ): Promise<{ asset: HydraAssetRecord; verifiedChecksum: string; restoredFrom: 'mirror' | 'primary' }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const asset = await this.store.getAsset(drive.driveId, assetId);
    if (!asset) {
      throw new HydraServiceError(`Asset "${assetId}" not found.`, 'NOT_FOUND', 404);
    }

    const shards = await this.store.listShards(drive.driveId);
    const adapter = this.adapters.get(asset.classificationCategory);

    const restoreRoute = routeStorageOperation({
      operation: 'restore',
      asset,
      shards,
      replicas: this.extractReplicas(asset),
      excludeShardIds: asset.primaryShardId ? [asset.primaryShardId] : [],
    }) as {
      orderedSources: Array<{ shard: HydraShardRecord; objectKey: string }>;
    };
    const restoreCandidates: Array<{ shard: HydraShardRecord; key: string }> = restoreRoute.orderedSources.map((s) => ({
      shard: s.shard,
      key: s.objectKey,
    }));

    if (restoreCandidates.length === 0) {
      throw new HydraServiceError(
        'Cannot restore asset: no verified mirror copy is recorded.',
        'MIRROR_COPY_MISSING',
        409
      );
    }

    let mirrorShard: HydraShardRecord | null = null;
    let mirrorRead: Awaited<ReturnType<typeof adapter.readObject>> | null = null;
    let sawChecksumMismatch = false;
    for (const cand of restoreCandidates) {
      try {
        const candAdapter = cand.shard.role === 'physical_mirror' ? this.adapters.get('physical') : adapter;
        const readRes = await candAdapter.readObject(cand.shard, cand.key);
        if (
          readRes.sha256Checksum === asset.sha256Checksum &&
          readRes.sizeBytes === asset.sizeBytes
        ) {
          mirrorShard = cand.shard;
          mirrorRead = readRes;
          break;
        }
        sawChecksumMismatch = true;
      } catch {
        // Try next surviving Hydra replica
      }
    }

    if (!mirrorShard || !mirrorRead) {
      throw new HydraServiceError(
        sawChecksumMismatch
          ? 'Restore aborted: mirror copy failed SHA-256 checksum or size verification.'
          : 'Restore aborted: no surviving Hydra replica is reachable.',
        sawChecksumMismatch ? 'RESTORE_CHECKSUM_MISMATCH' : 'MIRROR_COPY_MISSING',
        409
      );
    }

    const targetPrimary =
      shards.find((s) => s.shardId === asset.primaryShardId && s.enabled && s.writable && s.healthStatus === 'healthy') ||
      this.selectShardForCategory(shards, 'primary', asset.classificationCategory, asset.sizeBytes);
    if (!targetPrimary) {
      throw new HydraServiceError(
        `Restore blocked: no healthy writable primary "${asset.classificationCategory}" shard available.`,
        'PRIMARY_SHARD_UNAVAILABLE',
        503
      );
    }

    const restoredWrite = await adapter.writeObject({
      shard: targetPrimary,
      logicalPath: asset.logicalPath,
      content: mirrorRead.content,
      mimeType: asset.mimeType,
      expectedSha256: asset.sha256Checksum,
    });
    const restoredVerify = await adapter.verifyObject(
      targetPrimary,
      restoredWrite.objectKey,
      asset.sha256Checksum,
      asset.sizeBytes
    );
    if (!restoredVerify.exists || !restoredVerify.checksumMatches || !restoredVerify.sizeMatches) {
      throw new HydraServiceError(
        'Restore failed verification after writing back to primary shard.',
        'RESTORE_VERIFICATION_FAILED',
        502
      );
    }

    const now = this.nowIso();
    const tombstones = await this.store.listTombstones(drive.driveId);
    for (const t of tombstones) {
      if (t.assetId === asset.assetId && t.mirrorDeleteStatus === 'retained') {
        await this.store.saveTombstone({
          ...t,
          mirrorDeleteStatus: 'restored',
          restoredAt: now,
          updatedAt: now,
        });
      }
    }

    const updatedAsset = await this.store.saveAsset({
      ...asset,
      primaryShardId: targetPrimary.shardId,
      primaryObjectKey: restoredWrite.objectKey,
      primaryVerifiedAt: restoredVerify.verifiedAt,
      protectionStatus: 'protected',
      updatedAt: now,
    });

    await this.store.saveReplication({
      replicationId: makeId('hrep'),
      driveId: drive.driveId,
      assetId: asset.assetId,
      ownerSubject,
      sourceShardId: mirrorShard.shardId,
      targetShardId: targetPrimary.shardId,
      operation: 'restore',
      status: 'verified',
      expectedChecksum: asset.sha256Checksum,
      verifiedChecksum: restoredVerify.sha256Checksum,
      verifiedSizeBytes: restoredVerify.sizeBytes,
      attemptCount: 1,
      maxAttempts: 5,
      nextRetryAt: null,
      idempotencyKey: null,
      errorCode: null,
      errorMessage: null,
      checkpoint: { restoredFrom: 'mirror', primaryVerified: true },
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    return {
      asset: updatedAsset,
      verifiedChecksum: restoredVerify.sha256Checksum || asset.sha256Checksum,
      restoredFrom: 'mirror',
    };
  }

  /**
   * Autonomous, idempotent, resumable mirror placement reconciliation.
   *
   * Safe migration protocol per asset:
   *   1. Compute deterministic desired mirror placement across compatible healthy mirror shards.
   *   2. Verify intact source bytes (prefer primary, fall back to verified current mirror).
   *   3. Persist 'migrating' checkpoint with target shard & object key.
   *   4. Copy bytes to new destination mirror shard.
   *   5. Independently verify new copy (existence, size, SHA-256).
   *   6. Atomically update durable placement record (marking 'retiring_old' if old copy exists).
   *   7. Retire old mirror copy ONLY after the replacement copy is verified and saved.
   *
   * Never reorganizes primary assets and never deletes the last verified backup copy.
   */
  async reconcileMirrorPlacement(
    ownerSubject: string,
    options: {
      dryRun?: boolean;
      interruptAfterCount?: number | null;
      interruptBeforeRetire?: boolean;
      requireVerifiedCapacity?: boolean;
      excludeShardIds?: string[];
    } = {}
  ): Promise<{
    algorithm: string;
    totalScanned: number;
    assetsAligned: number;
    assetsMigrated: number;
    assetsRetired: number;
    assetsFailed: number;
    assetsUnprotected: number;
    interrupted: boolean;
    outcomes: Array<{
      assetId: string;
      logicalPath: string;
      outcome: string;
      fromShardId?: string | null;
      toShardId?: string | null;
      detail?: string;
    }>;
  }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const [allShards, allAssets, tombstones] = await Promise.all([
      this.store.listShards(drive.driveId),
      this.store.listAssets(drive.driveId),
      this.store.listTombstones(drive.driveId),
    ]);
    const excludedSet = new Set(options.excludeShardIds || []);
    const primaryShards = allShards.filter((s) => s.role === 'primary');
    const mirrorShards = allShards.filter((s) => s.role === 'mirror' && !excludedSet.has(s.shardId));
    const shardById = new Map(allShards.map((s) => [s.shardId, s]));
    const retainedTombstoneAssetIds = new Set(
      tombstones.filter((t) => t.mirrorDeleteStatus === 'retained').map((t) => t.assetId)
    );

    const plan = planAutonomousMirrorDistribution({
      assets: allAssets,
      primaryShards,
      mirrorShards,
      requireVerifiedCapacity: Boolean(options.requireVerifiedCapacity),
    });

    const assetById = new Map(allAssets.map((a) => [a.assetId, a]));
    let totalScanned = 0;
    let assetsAligned = 0;
    let assetsMigrated = 0;
    let assetsRetired = 0;
    let assetsFailed = 0;
    let assetsUnprotected = 0;
    let interrupted = false;
    let processedActions = 0;
    const outcomes: Array<{
      assetId: string;
      logicalPath: string;
      outcome: string;
      fromShardId?: string | null;
      toShardId?: string | null;
      detail?: string;
    }> = [];

    for (const entry of plan.placements) {
      const asset = assetById.get(entry.assetId);
      if (!asset) continue;
      totalScanned += 1;

      const desiredShardId = entry.desiredMirrorShardId;
      const pendingRetire = (asset.metadata?.pendingRetireMirror as { shardId?: string; objectKey?: string } | null) || null;
      const adapter = this.adapters.get(asset.classificationCategory);

      // Case 1: Resume interrupted retirement of an old mirror copy after new copy was already verified
      if (
        pendingRetire?.shardId &&
        pendingRetire?.objectKey &&
        asset.mirrorShardId &&
        asset.mirrorObjectKey &&
        asset.mirrorShardId !== pendingRetire.shardId &&
        (!desiredShardId || desiredShardId === asset.mirrorShardId)
      ) {
        if (options.dryRun) {
          outcomes.push({
            assetId: asset.assetId,
            logicalPath: asset.logicalPath,
            outcome: 'would_retire_old',
            fromShardId: pendingRetire.shardId,
            toShardId: asset.mirrorShardId,
          });
          continue;
        }
        const currentMirrorShard = shardById.get(asset.mirrorShardId);
        let newCopyStillVerified = false;
        if (currentMirrorShard) {
          try {
            const check = await adapter.verifyObject(
              currentMirrorShard,
              asset.mirrorObjectKey,
              asset.sha256Checksum,
              asset.sizeBytes
            );
            newCopyStillVerified = Boolean(check.exists && check.checksumMatches && check.sizeMatches);
          } catch {
            newCopyStillVerified = false;
          }
        }
        const retireGate = routeStorageOperation({
          operation: 'retire_mirror',
          oldMirrorShardId: pendingRetire.shardId,
          replacementShardId: asset.mirrorShardId,
          replacementVerified: newCopyStillVerified,
          replacementExists: newCopyStillVerified,
          replacementChecksumMatches: newCopyStillVerified,
          replacementSizeMatches: newCopyStillVerified,
        }) as { allowed: boolean };
        if (retireGate.allowed && newCopyStillVerified && !retainedTombstoneAssetIds.has(asset.assetId)) {
          const oldShard = shardById.get(pendingRetire.shardId);
          if (oldShard) {
            await adapter.deleteObject(oldShard, pendingRetire.objectKey).catch(() => ({ deleted: false }));
          }
          const now = this.nowIso();
          const cleanedReplicas = this.extractReplicas(asset).filter((r) => r.shardId !== pendingRetire.shardId);
          await this.store.saveAsset({
            ...asset,
            desiredMirrorShardId: asset.mirrorShardId,
            placementState: 'aligned',
            placementUpdatedAt: now,
            migrationTargetShardId: null,
            migrationTargetObjectKey: null,
            metadata: {
              ...(asset.metadata || {}),
              hydraReplicas: cleanedReplicas,
              hydraReplicaCount: cleanedReplicas.length,
              pendingRetireMirror: null,
            },
            updatedAt: now,
          });
          await this.store.saveReplication({
            replicationId: makeId('hrep'),
            driveId: drive.driveId,
            assetId: asset.assetId,
            ownerSubject,
            sourceShardId: asset.mirrorShardId,
            targetShardId: pendingRetire.shardId,
            previousMirrorShardId: pendingRetire.shardId,
            previousMirrorObjectKey: pendingRetire.objectKey,
            operation: 'retire',
            status: 'verified',
            expectedChecksum: asset.sha256Checksum,
            verifiedChecksum: asset.sha256Checksum,
            verifiedSizeBytes: asset.sizeBytes,
            attemptCount: 1,
            maxAttempts: 5,
            nextRetryAt: null,
            idempotencyKey: null,
            errorCode: null,
            errorMessage: null,
            checkpoint: { retiredShardId: pendingRetire.shardId, verifiedReplacementShardId: asset.mirrorShardId },
            startedAt: now,
            completedAt: now,
            createdAt: now,
            updatedAt: now,
          });
          assetsRetired += 1;
          assetsAligned += 1;
          processedActions += 1;
          outcomes.push({
            assetId: asset.assetId,
            logicalPath: asset.logicalPath,
            outcome: 'retired_old_copy',
            fromShardId: pendingRetire.shardId,
            toShardId: asset.mirrorShardId,
          });
          if (options.interruptAfterCount && processedActions >= options.interruptAfterCount) {
            interrupted = true;
            break;
          }
          continue;
        }
      }

      // Case 2: No compatible mirror shard exists -> never delete existing mirror, mark unprotected/degraded
      if (!desiredShardId) {
        assetsUnprotected += 1;
        if (!options.dryRun) {
          const now = this.nowIso();
          await this.store.saveAsset({
            ...asset,
            desiredMirrorShardId: null,
            placementState: asset.mirrorShardId ? 'degraded' : 'unprotected',
            placementUpdatedAt: now,
            updatedAt: now,
          });
        }
        outcomes.push({
          assetId: asset.assetId,
          logicalPath: asset.logicalPath,
          outcome: 'unprotected',
          detail: 'No eligible compatible healthy mirror shard available.',
        });
        continue;
      }

      // Case 3: Already aligned on desired mirror shard and protected
      if (asset.mirrorShardId === desiredShardId && asset.protectionStatus === 'protected' && !pendingRetire?.shardId) {
        if (!options.dryRun && (asset.desiredMirrorShardId !== desiredShardId || asset.placementState !== 'aligned')) {
          const now = this.nowIso();
          await this.store.saveAsset({
            ...asset,
            desiredMirrorShardId: desiredShardId,
            placementState: 'aligned',
            placementUpdatedAt: now,
            migrationTargetShardId: null,
            migrationTargetObjectKey: null,
            updatedAt: now,
          });
        }
        assetsAligned += 1;
        outcomes.push({
          assetId: asset.assetId,
          logicalPath: asset.logicalPath,
          outcome: 'aligned',
          toShardId: desiredShardId,
        });
        continue;
      }

      // Case 4: Migration required (observedMirrorShardId !== desiredShardId or degraded mirror needs placement)
      if (options.dryRun) {
        outcomes.push({
          assetId: asset.assetId,
          logicalPath: asset.logicalPath,
          outcome: 'would_migrate',
          fromShardId: asset.mirrorShardId,
          toShardId: desiredShardId,
        });
        continue;
      }

      const targetShard = shardById.get(desiredShardId);
      if (!targetShard) {
        assetsFailed += 1;
        outcomes.push({
          assetId: asset.assetId,
          logicalPath: asset.logicalPath,
          outcome: 'failed',
          detail: `Desired mirror shard "${desiredShardId}" not found.`,
        });
        continue;
      }

      // Step 1: Read & verify intact source bytes via Gravity read routing (prefer primary, fall back to verified mirror)
      let intactBytes: Uint8Array | null = null;
      let sourceShardId: string | null = null;
      const migrationReadRoute = routeStorageOperation({
        operation: 'read',
        asset,
        shards: allShards,
        replicas: this.extractReplicas(asset),
      }) as { orderedSources: Array<{ shardId: string; objectKey: string }> };
      const sourceCandidates: Array<{ shardId: string | null; key: string | null }> =
        migrationReadRoute.orderedSources.map((s) => ({ shardId: s.shardId, key: s.objectKey }));
      for (const cand of sourceCandidates) {
        if (!cand.shardId || !cand.key) continue;
        const srcShard = shardById.get(cand.shardId);
        if (!srcShard || !srcShard.enabled) continue;
        try {
          const readRes = await adapter.readObject(srcShard, cand.key);
          const hash = await sha256Hex(readRes.content);
          if (hash === asset.sha256Checksum && readRes.content.byteLength === asset.sizeBytes) {
            intactBytes = readRes.content;
            sourceShardId = srcShard.shardId;
            break;
          }
        } catch {
          // Try next source candidate
        }
      }

      const nowStart = this.nowIso();
      if (!intactBytes || !sourceShardId) {
        assetsFailed += 1;
        await this.store.saveAsset({
          ...asset,
          desiredMirrorShardId: desiredShardId,
          placementState: 'degraded',
          placementUpdatedAt: nowStart,
          retryCount: (asset.retryCount || 0) + 1,
          lastErrorCode: 'NO_INTACT_SOURCE_FOR_MIGRATION',
          lastErrorMessage: 'No verified intact source copy reachable for mirror redistribution.',
          nextRetryAt: new Date(this.nowFn().getTime() + 60_000).toISOString(),
          updatedAt: nowStart,
        });
        outcomes.push({
          assetId: asset.assetId,
          logicalPath: asset.logicalPath,
          outcome: 'failed',
          fromShardId: asset.mirrorShardId,
          toShardId: desiredShardId,
          detail: 'No verified intact source copy reachable.',
        });
        continue;
      }

      // Step 2: Persist resumable 'migrating' checkpoint BEFORE copying
      const targetMapping = mapLogicalPathToBackendKey({ logicalPath: asset.logicalPath, shard: targetShard });
      const previousMirrorShardId = asset.mirrorShardId;
      const previousMirrorObjectKey = asset.mirrorObjectKey;

      await this.store.saveAsset({
        ...asset,
        desiredMirrorShardId: desiredShardId,
        placementState: 'migrating',
        placementUpdatedAt: nowStart,
        migrationTargetShardId: desiredShardId,
        migrationTargetObjectKey: targetMapping.objectKey,
        updatedAt: nowStart,
      });

      // Step 3 & 4: Copy to new destination and independently verify (existence, size, SHA-256)
      try {
        const writeRes = await adapter.writeObject({
          shard: targetShard,
          logicalPath: asset.logicalPath,
          content: intactBytes,
          mimeType: asset.mimeType,
          expectedSha256: asset.sha256Checksum,
        });
        const verifyRes = await adapter.verifyObject(
          targetShard,
          writeRes.objectKey,
          asset.sha256Checksum,
          asset.sizeBytes
        );
        if (!verifyRes.exists || !verifyRes.checksumMatches || !verifyRes.sizeMatches) {
          throw new HydraAdapterError(
            `Replacement mirror copy on "${targetShard.shardId}" failed independent checksum/size verification.`,
            'MIRROR_MIGRATION_VERIFICATION_FAILED'
          );
        }

        const verifiedAt = verifyRes.verifiedAt || this.nowIso();
        const existingReplicas = this.extractReplicas(asset).filter((r) => r.shardId !== targetShard.shardId);
        const updatedReplicas: HydraReplicaEntry[] = [
          ...existingReplicas,
          {
            shardId: targetShard.shardId,
            role: 'mirror',
            provider: targetShard.provider,
            objectKey: writeRes.objectKey,
            sha256Checksum: asset.sha256Checksum,
            sizeBytes: asset.sizeBytes,
            verifiedAt,
          },
        ];

        const hasOldCopyToRetire = Boolean(
          previousMirrorShardId &&
          previousMirrorObjectKey &&
          previousMirrorShardId !== targetShard.shardId &&
          !retainedTombstoneAssetIds.has(asset.assetId)
        );

        // Step 5: Atomically update durable placement record with verified new mirror
        const afterCopyAsset = await this.store.saveAsset({
          ...asset,
          mirrorShardId: targetShard.shardId,
          mirrorObjectKey: writeRes.objectKey,
          mirrorVerifiedAt: verifiedAt,
          desiredMirrorShardId: targetShard.shardId,
          protectionStatus: 'protected',
          placementState: hasOldCopyToRetire ? 'retiring_old' : 'aligned',
          placementVersion: (asset.placementVersion || 1) + 1,
          placementUpdatedAt: verifiedAt,
          migrationTargetShardId: null,
          migrationTargetObjectKey: null,
          retryCount: 0,
          lastErrorCode: null,
          lastErrorMessage: null,
          nextRetryAt: null,
          metadata: {
            ...(asset.metadata || {}),
            hydraReplicas: updatedReplicas,
            hydraReplicaCount: updatedReplicas.length,
            pendingRetireMirror: hasOldCopyToRetire
              ? { shardId: previousMirrorShardId, objectKey: previousMirrorObjectKey }
              : null,
          },
          updatedAt: verifiedAt,
        });

        await this.store.saveReplication({
          replicationId: makeId('hrep'),
          driveId: drive.driveId,
          assetId: asset.assetId,
          ownerSubject,
          sourceShardId,
          targetShardId: targetShard.shardId,
          previousMirrorShardId,
          previousMirrorObjectKey,
          operation: 'rebalance',
          status: 'verified',
          expectedChecksum: asset.sha256Checksum,
          verifiedChecksum: asset.sha256Checksum,
          verifiedSizeBytes: asset.sizeBytes,
          attemptCount: 1,
          maxAttempts: 5,
          nextRetryAt: null,
          idempotencyKey: null,
          errorCode: null,
          errorMessage: null,
          checkpoint: {
            phase: hasOldCopyToRetire ? 'verified_awaiting_retire' : 'completed',
            fromShardId: previousMirrorShardId,
            toShardId: targetShard.shardId,
            routingEngine: 'gravity',
            routingProfile: GRAVITY_STORAGE_PROFILE_ID,
          },
          startedAt: nowStart,
          completedAt: verifiedAt,
          createdAt: nowStart,
          updatedAt: verifiedAt,
        });

        assetsMigrated += 1;
        processedActions += 1;

        if (options.interruptBeforeRetire && hasOldCopyToRetire) {
          interrupted = true;
          outcomes.push({
            assetId: asset.assetId,
            logicalPath: asset.logicalPath,
            outcome: 'migrated_pending_retire',
            fromShardId: previousMirrorShardId,
            toShardId: targetShard.shardId,
          });
          break;
        }

        // Step 6: Safely retire old mirror copy ONLY AFTER replacement is verified and Gravity retire_mirror guard approves
        const step6RetireGate = hasOldCopyToRetire
          ? (routeStorageOperation({
              operation: 'retire_mirror',
              oldMirrorShardId: previousMirrorShardId,
              replacementShardId: targetShard.shardId,
              replacementVerified: Boolean(verifyRes.exists && verifyRes.checksumMatches && verifyRes.sizeMatches),
              replacementExists: verifyRes.exists,
              replacementChecksumMatches: verifyRes.checksumMatches,
              replacementSizeMatches: verifyRes.sizeMatches,
            }) as { allowed: boolean })
          : { allowed: false };
        if (step6RetireGate.allowed && hasOldCopyToRetire && previousMirrorShardId && previousMirrorObjectKey) {
          const oldShard = shardById.get(previousMirrorShardId);
          if (oldShard) {
            await adapter.deleteObject(oldShard, previousMirrorObjectKey).catch(() => ({ deleted: false }));
          }
          const retiredAt = this.nowIso();
          const finalReplicas = updatedReplicas.filter((r) => r.shardId !== previousMirrorShardId);
          await this.store.saveAsset({
            ...afterCopyAsset,
            placementState: 'aligned',
            placementUpdatedAt: retiredAt,
            metadata: {
              ...(afterCopyAsset.metadata || {}),
              hydraReplicas: finalReplicas,
              hydraReplicaCount: finalReplicas.length,
              pendingRetireMirror: null,
            },
            updatedAt: retiredAt,
          });
          await this.store.saveReplication({
            replicationId: makeId('hrep'),
            driveId: drive.driveId,
            assetId: asset.assetId,
            ownerSubject,
            sourceShardId: targetShard.shardId,
            targetShardId: previousMirrorShardId,
            previousMirrorShardId,
            previousMirrorObjectKey,
            operation: 'retire',
            status: 'verified',
            expectedChecksum: asset.sha256Checksum,
            verifiedChecksum: asset.sha256Checksum,
            verifiedSizeBytes: asset.sizeBytes,
            attemptCount: 1,
            maxAttempts: 5,
            nextRetryAt: null,
            idempotencyKey: null,
            errorCode: null,
            errorMessage: null,
            checkpoint: { retiredShardId: previousMirrorShardId, verifiedReplacementShardId: targetShard.shardId },
            startedAt: retiredAt,
            completedAt: retiredAt,
            createdAt: retiredAt,
            updatedAt: retiredAt,
          });
          assetsRetired += 1;
        }

        outcomes.push({
          assetId: asset.assetId,
          logicalPath: asset.logicalPath,
          outcome: 'migrated',
          fromShardId: previousMirrorShardId,
          toShardId: targetShard.shardId,
        });

        if (options.interruptAfterCount && processedActions >= options.interruptAfterCount) {
          interrupted = true;
          break;
        }
      } catch (err) {
        assetsFailed += 1;
        const failIso = this.nowIso();
        const errCode = err instanceof HydraAdapterError ? err.code : 'MIRROR_MIGRATION_FAILED';
        const errMsg = err instanceof Error ? err.message : 'Mirror redistribution failed.';
        // Old verified mirror copy remains completely untouched!
        await this.store.saveAsset({
          ...asset,
          desiredMirrorShardId: desiredShardId,
          placementState: 'degraded',
          placementUpdatedAt: failIso,
          migrationTargetShardId: desiredShardId,
          migrationTargetObjectKey: targetMapping.objectKey,
          retryCount: (asset.retryCount || 0) + 1,
          lastErrorCode: errCode,
          lastErrorMessage: errMsg,
          nextRetryAt: new Date(this.nowFn().getTime() + 60_000).toISOString(),
          updatedAt: failIso,
        });
        await this.store.saveReplication({
          replicationId: makeId('hrep'),
          driveId: drive.driveId,
          assetId: asset.assetId,
          ownerSubject,
          sourceShardId,
          targetShardId: targetShard.shardId,
          previousMirrorShardId,
          previousMirrorObjectKey,
          operation: 'rebalance',
          status: 'retrying',
          expectedChecksum: asset.sha256Checksum,
          verifiedChecksum: null,
          verifiedSizeBytes: null,
          attemptCount: (asset.retryCount || 0) + 1,
          maxAttempts: 5,
          nextRetryAt: new Date(this.nowFn().getTime() + 60_000).toISOString(),
          idempotencyKey: null,
          errorCode: errCode,
          errorMessage: errMsg,
          checkpoint: { phase: 'failed_copy_or_verify', oldCopyPreserved: true },
          startedAt: nowStart,
          completedAt: null,
          createdAt: nowStart,
          updatedAt: failIso,
        });
        outcomes.push({
          assetId: asset.assetId,
          logicalPath: asset.logicalPath,
          outcome: 'failed',
          fromShardId: previousMirrorShardId,
          toShardId: targetShard.shardId,
          detail: errMsg,
        });
      }
    }

    return {
      algorithm: plan.algorithm,
      totalScanned,
      assetsAligned,
      assetsMigrated,
      assetsRetired,
      assetsFailed,
      assetsUnprotected,
      interrupted,
      outcomes,
    };
  }

  async runSync(
    ownerSubject: string,
    {
      triggerType = 'manual',
      leaseOwner = 'hydra-sync-engine',
      leaseTtlMs = 5 * 60 * 1000,
      interruptAfterCount = null,
    }: {
      triggerType?: 'manual' | 'scheduled' | 'recovery';
      leaseOwner?: string;
      leaseTtlMs?: number;
      interruptAfterCount?: number | null;
    } = {}
  ): Promise<HydraSyncRunRecord> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const now = this.nowFn();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    if (
      drive.activeSyncLeaseId &&
      drive.activeSyncLeaseExpiresAt &&
      Date.parse(drive.activeSyncLeaseExpiresAt) > nowMs
    ) {
      throw new HydraServiceError(
        'A Hydra synchronization run is already active for this Hydrive.',
        'SYNC_ALREADY_RUNNING',
        409,
        { activeLeaseId: drive.activeSyncLeaseId, leaseExpiresAt: drive.activeSyncLeaseExpiresAt }
      );
    }

    const priorRuns = await this.store.listSyncRuns(drive.driveId, 5);
    const interruptedRun = priorRuns.find(
      (r) => r.status === 'interrupted' || (r.status === 'running' && r.leaseExpiresAt && Date.parse(r.leaseExpiresAt) <= nowMs)
    );
    const resumeCursor = interruptedRun?.checkpointCursor || null;

    const leaseId = makeId('hlease');
    const leaseExpiresAt = new Date(nowMs + leaseTtlMs).toISOString();
    await this.store.saveDrive({
      ...drive,
      status: 'syncing',
      activeSyncLeaseId: leaseId,
      activeSyncLeaseExpiresAt: leaseExpiresAt,
      updatedAt: nowIso,
    });

    const shards = await this.store.listShards(drive.driveId);
    const primaryShards = shards.filter((s) => s.role === 'primary');
    const mirrorShards = shards.filter((s) => s.role === 'mirror');
    const independence = validateProviderIndependence(primaryShards, mirrorShards);
    const capacity = computeHydraCapacitySummary(primaryShards, mirrorShards);

    let run: HydraSyncRunRecord = await this.store.saveSyncRun({
      runId: makeId('hsync'),
      driveId: drive.driveId,
      ownerSubject,
      triggerType: interruptedRun && triggerType === 'manual' ? 'recovery' : triggerType,
      status: 'running',
      leaseId,
      leaseOwner,
      leaseExpiresAt,
      checkpointCursor: resumeCursor,
      assetsScanned: 0,
      assetsSynced: 0,
      assetsVerified: 0,
      assetsFailed: 0,
      assetsSkipped: 0,
      assetsMigrated: 0,
      assetsRetired: 0,
      placementReconciled: false,
      tombstonesProcessed: 0,
      providerIndependenceVerified: independence.independent,
      capacityParityVerified: capacity.parityStatus === 'verified',
      warnings: capacity.warnings.map((w) => ({ code: w.code, message: w.message, severity: w.severity })),
      outcomes: [],
      errorMessage: null,
      startedAt: nowIso,
      completedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    if (!independence.independent) {
      const errMsg = independence.violations.map((v) => v.message).join(' ');
      run = await this.store.saveSyncRun({
        ...run,
        status: 'failed',
        errorMessage: errMsg,
        warnings: [
          ...run.warnings,
          ...independence.violations.map((v) => ({ code: v.code, message: v.message, severity: 'error' })),
        ],
        completedAt: this.nowIso(),
        updatedAt: this.nowIso(),
      });
      await this.store.saveDrive({
        ...drive,
        status: 'blocked',
        activeSyncLeaseId: null,
        activeSyncLeaseExpiresAt: null,
        updatedAt: this.nowIso(),
      });
      return run;
    }

    const assets = await this.store.listAssets(drive.driveId);
    let processedInThisRun = 0;

    for (const asset of assets) {
      if (asset.protectionStatus === 'tombstoned' || asset.protectionStatus === 'deleted') {
        continue;
      }
      if (resumeCursor && asset.logicalPath <= resumeCursor && asset.protectionStatus === 'protected') {
        run.assetsSkipped += 1;
        continue;
      }

      run.assetsScanned += 1;
      const adapter = this.adapters.get(asset.classificationCategory);
      const primaryShard = shards.find((s) => s.shardId === asset.primaryShardId) || null;
      const syncPlacement = selectDeterministicMirrorPlacement({
        asset,
        category: asset.classificationCategory,
        primaryShard,
        primaryShards,
        mirrorShards,
        currentMirrorShardId: asset.mirrorShardId || null,
      });
      const mirrorShard =
        shards.find((s) => s.shardId === asset.mirrorShardId && s.enabled && s.writable && s.healthStatus === 'healthy') ||
        syncPlacement.selectedShard;

      if (asset.protectionStatus === 'degraded_mirror_pending' || asset.protectionStatus === 'degraded_primary_only' || asset.protectionStatus === 'unverified') {
        if (!primaryShard || !asset.primaryObjectKey) {
          run.assetsFailed += 1;
          run.outcomes.push({
            assetId: asset.assetId,
            logicalPath: asset.logicalPath,
            outcome: 'failed',
            detail: 'Primary shard or object key missing.',
          });
        } else if (!mirrorShard) {
          run.assetsFailed += 1;
          run.outcomes.push({
            assetId: asset.assetId,
            logicalPath: asset.logicalPath,
            outcome: 'deferred',
            detail: `No healthy writable mirror "${asset.classificationCategory}" shard available.`,
          });
        } else {
          try {
            const primaryRead = await adapter.readObject(primaryShard, asset.primaryObjectKey);
            const mirrorWrite = await adapter.writeObject({
              shard: mirrorShard,
              logicalPath: asset.logicalPath,
              content: primaryRead.content,
              mimeType: asset.mimeType,
              expectedSha256: asset.sha256Checksum,
            });
            const mirrorVerify = await adapter.verifyObject(
              mirrorShard,
              mirrorWrite.objectKey,
              asset.sha256Checksum,
              asset.sizeBytes
            );
            if (!mirrorVerify.exists || !mirrorVerify.checksumMatches || !mirrorVerify.sizeMatches) {
              throw new HydraAdapterError('Mirror verification checksum mismatch during sync.', 'MIRROR_CHECKSUM_MISMATCH');
            }
            const verifiedNow = this.nowIso();
            const syncedReplicas: HydraReplicaEntry[] = [
              ...this.extractReplicas(asset).filter((r) => r.role !== 'mirror'),
              {
                shardId: mirrorShard.shardId,
                role: 'mirror',
                provider: mirrorShard.provider,
                objectKey: mirrorWrite.objectKey,
                sha256Checksum: asset.sha256Checksum,
                sizeBytes: asset.sizeBytes,
                verifiedAt: verifiedNow,
              },
            ];
            await this.store.saveAsset({
              ...asset,
              mirrorShardId: mirrorShard.shardId,
              mirrorObjectKey: mirrorWrite.objectKey,
              mirrorVerifiedAt: verifiedNow,
              desiredMirrorShardId: syncPlacement.selectedShard?.shardId || mirrorShard.shardId,
              placementState:
                syncPlacement.selectedShard && syncPlacement.selectedShard.shardId !== mirrorShard.shardId
                  ? 'pending_migration'
                  : 'aligned',
              placementUpdatedAt: verifiedNow,
              retryCount: 0,
              lastErrorCode: null,
              lastErrorMessage: null,
              nextRetryAt: null,
              protectionStatus: 'protected',
              metadata: {
                ...(asset.metadata || {}),
                hydraReplicas: syncedReplicas,
                hydraReplicaCount: syncedReplicas.length,
              },
              updatedAt: verifiedNow,
            });
            run.assetsSynced += 1;
            run.assetsVerified += 1;
            run.outcomes.push({
              assetId: asset.assetId,
              logicalPath: asset.logicalPath,
              outcome: 'synced_and_verified',
            });
          } catch (err) {
            run.assetsFailed += 1;
            const detail = err instanceof Error ? err.message : 'Sync replication failed.';
            run.outcomes.push({
              assetId: asset.assetId,
              logicalPath: asset.logicalPath,
              outcome: 'failed',
              detail,
            });
          }
        }
      } else if (asset.protectionStatus === 'protected') {
        try {
          if (!primaryShard || !mirrorShard || !asset.primaryObjectKey || !asset.mirrorObjectKey) {
            throw new HydraAdapterError('Shard reference missing for protected asset verification.', 'SHARD_MISSING');
          }
          const [pVer, mVer] = await Promise.all([
            adapter.verifyObject(primaryShard, asset.primaryObjectKey, asset.sha256Checksum, asset.sizeBytes),
            adapter.verifyObject(mirrorShard, asset.mirrorObjectKey, asset.sha256Checksum, asset.sizeBytes),
          ]);
          if (pVer.exists && pVer.checksumMatches && pVer.sizeMatches && mVer.exists && mVer.checksumMatches && mVer.sizeMatches) {
            run.assetsVerified += 1;
            run.outcomes.push({
              assetId: asset.assetId,
              logicalPath: asset.logicalPath,
              outcome: 'verified',
            });
          } else {
            run.assetsFailed += 1;
            await this.store.saveAsset({
              ...asset,
              protectionStatus: 'degraded_mirror_pending',
              updatedAt: this.nowIso(),
            });
            run.outcomes.push({
              assetId: asset.assetId,
              logicalPath: asset.logicalPath,
              outcome: 'verification_failed',
              detail: 'Primary or mirror copy failed integrity verification.',
            });
          }
        } catch (err) {
          run.assetsFailed += 1;
          run.outcomes.push({
            assetId: asset.assetId,
            logicalPath: asset.logicalPath,
            outcome: 'failed',
            detail: err instanceof Error ? err.message : 'Verification error.',
          });
        }
      }

      run.checkpointCursor = asset.logicalPath;
      processedInThisRun += 1;

      if (interruptAfterCount !== null && processedInThisRun >= interruptAfterCount) {
        run = await this.store.saveSyncRun({
          ...run,
          status: 'interrupted',
          errorMessage: 'Sync interrupted; checkpoint preserved for resume.',
          updatedAt: this.nowIso(),
        });
        await this.store.saveDrive({
          ...drive,
          status: 'degraded',
          activeSyncLeaseId: null,
          activeSyncLeaseExpiresAt: null,
          updatedAt: this.nowIso(),
        });
        return run;
      }
    }

    // Reconcile autonomous mirror placement (safe copy -> verify -> update -> retire)
    const reconcileRes = await this.reconcileMirrorPlacement(ownerSubject);
    run.assetsMigrated = (run.assetsMigrated || 0) + reconcileRes.assetsMigrated;
    run.assetsRetired = (run.assetsRetired || 0) + reconcileRes.assetsRetired;
    run.assetsFailed += reconcileRes.assetsFailed;
    run.placementReconciled = true;
    for (const ro of reconcileRes.outcomes) {
      if (ro.outcome === 'migrated' || ro.outcome === 'retired_old_copy' || ro.outcome === 'failed') {
        run.outcomes.push({
          assetId: ro.assetId,
          logicalPath: ro.logicalPath,
          outcome: `rebalance:${ro.outcome}`,
          detail: ro.detail || (ro.toShardId ? `${ro.fromShardId || 'none'} -> ${ro.toShardId}` : undefined),
        });
      }
    }

    const tombstones = await this.store.listTombstones(drive.driveId);
    for (const t of tombstones) {
      if (t.mirrorDeleteStatus === 'retained' && Date.parse(t.retainUntil) <= this.nowFn().getTime()) {
        const mirrorShard = shards.find((s) => s.shardId === t.mirrorShardId) || null;
        if (mirrorShard && t.mirrorObjectKey) {
          const adapter = this.adapters.get(mirrorShard.category);
          await adapter.deleteObject(mirrorShard, t.mirrorObjectKey).catch(() => ({ deleted: false }));
        }
        const purgedAt = this.nowIso();
        await this.store.saveTombstone({
          ...t,
          mirrorDeleteStatus: 'purged',
          purgedAt,
          updatedAt: purgedAt,
        });
        const asset = await this.store.getAsset(drive.driveId, t.assetId);
        if (asset) {
          await this.store.saveAsset({
            ...asset,
            protectionStatus: 'deleted',
            mirrorVerifiedAt: null,
            updatedAt: purgedAt,
          });
        }
        run.tombstonesProcessed += 1;
      }
    }

    const completedAt = this.nowIso();
    const finalStatus: HydraSyncRunRecord['status'] =
      run.assetsFailed > 0 || run.warnings.length > 0 ? 'completed_with_warnings' : 'completed';

    run = await this.store.saveSyncRun({
      ...run,
      status: finalStatus,
      checkpointCursor: null,
      completedAt,
      updatedAt: completedAt,
    });

    await this.store.saveDrive({
      ...drive,
      status: run.assetsFailed > 0 ? 'degraded' : 'healthy',
      lastSyncAt: completedAt,
      lastVerifiedAt: run.assetsFailed === 0 ? completedAt : drive.lastVerifiedAt,
      nextSyncAt: computeNextSyncAt(drive.syncScheduleMode, drive.syncIntervalMinutes, this.nowFn()),
      activeSyncLeaseId: null,
      activeSyncLeaseExpiresAt: null,
      updatedAt: completedAt,
    });

    return run;
  }

  async runScheduledSyncIfDue(ownerSubject: string): Promise<{ triggered: boolean; run?: HydraSyncRunRecord; reason?: string; repairedStaleSchedule?: boolean }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    if (drive.syncScheduleMode === 'manual') {
      return { triggered: false, reason: 'Schedule mode is manual.' };
    }
    const nowMs = this.nowFn().getTime();
    const isStale = Boolean(
      drive.lastSyncAt && (!drive.nextSyncAt || Date.parse(drive.nextSyncAt) <= Date.parse(drive.lastSyncAt))
    );
    if (!isStale && drive.nextSyncAt && Date.parse(drive.nextSyncAt) > nowMs) {
      return { triggered: false, reason: `Next scheduled sync is at ${drive.nextSyncAt}.` };
    }
    const run = await this.runSync(ownerSubject, { triggerType: 'scheduled' });
    return { triggered: true, run, repairedStaleSchedule: isStale };
  }

  async listLanes(ownerSubject: string): Promise<HydraLaneRecord[]> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const { lanes } = await this.onboarding.ensureDefaultLanesAndPolicies(ownerSubject, drive.driveId);
    return lanes;
  }

  async upsertLane(
    ownerSubject: string,
    input: Parameters<HydraMultiLaneOnboardingEngine['upsertLane']>[1]
  ): Promise<HydraLaneRecord> {
    return this.onboarding.upsertLane(ownerSubject, input);
  }

  async listRoutingPolicies(ownerSubject: string): Promise<HydraRoutingPolicyRecord[]> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const { policies } = await this.onboarding.ensureDefaultLanesAndPolicies(ownerSubject, drive.driveId);
    return policies;
  }

  async upsertRoutingPolicy(
    ownerSubject: string,
    input: Parameters<HydraMultiLaneOnboardingEngine['upsertRoutingPolicy']>[1]
  ): Promise<HydraRoutingPolicyRecord> {
    return this.onboarding.upsertRoutingPolicy(ownerSubject, input);
  }

  async handleAccountLifecycleEvent(
    ownerSubject: string,
    input: HydraAccountLifecycleEventInput
  ): Promise<HydraOnboardingResult> {
    return this.onboarding.handleAccountLifecycleEvent(ownerSubject, input);
  }

  async previewOnboarding(ownerSubject: string) {
    return this.onboarding.reconcileConnectedAccounts(ownerSubject, { dryRun: true, autoBackfill: false });
  }

  async reconcileConnectedAccounts(
    ownerSubject: string,
    options?: { dryRun?: boolean; autoBackfill?: boolean; accounts?: HydraConnectedAccountOption[] }
  ) {
    return this.onboarding.reconcileConnectedAccounts(ownerSubject, options);
  }

  async backfillLane(
    ownerSubject: string,
    laneKey: string,
    options?: { category?: HydraCategory; maxBatchSize?: number; interruptAfterCount?: number | null }
  ) {
    return this.onboarding.backfillLane(ownerSubject, laneKey, options);
  }

  async listLanePlacements(
    ownerSubject: string,
    filter?: { assetId?: string; laneKey?: HydraLaneKey | string }
  ): Promise<HydraAssetLanePlacementRecord[]> {
    const { drive } = await this.ensureDrive(ownerSubject);
    return this.onboarding.store.listLanePlacements(drive.driveId, filter);
  }

  async getInventorySnapshot(ownerSubject: string) {
    const { drive } = await this.ensureDrive(ownerSubject);
    const [resources, cursors, assets] = await Promise.all([
      this.inventoryStore.listProviderResources(drive.driveId),
      this.inventoryStore.listInventoryCursors(drive.driveId),
      this.store.listAssets(drive.driveId),
    ]);
    return { driveId: drive.driveId, resources, cursors, logicalAssetCount: assets.length };
  }

  async scanAccountInventory(
    ownerSubject: string,
    params: {
      provider: string;
      accountAlias: string;
      providerAccountId?: string | null;
      enumerator?: HydraAccountInventoryEnumerator;
      dryRun?: boolean;
      maxPages?: number;
      provisionManagedIfEmpty?: boolean;
    }
  ) {
    const { drive } = await this.ensureDrive(ownerSubject);
    return this.inventory.discoverAccountResources({
      driveId: drive.driveId,
      ownerSubject,
      ...params,
    });
  }

  async getIntraDriveSnapshot(ownerSubject: string) {
    const { drive } = await this.ensureDrive(ownerSubject);
    const [policies, placements] = await Promise.all([
      this.inventoryStore.listIntraDrivePolicies(drive.driveId),
      this.inventoryStore.listIntraDrivePlacements(drive.driveId),
    ]);
    return { driveId: drive.driveId, policies, placements };
  }

  async setIntraDrivePolicy(
    ownerSubject: string,
    params: {
      assetId: string;
      eligible: boolean;
      reason: string;
      targetShardClass?: HydraShardClass | null;
      preferredTargetShardId?: string | null;
    }
  ) {
    const { drive } = await this.ensureDrive(ownerSubject);
    return this.intraDrive.setAssetEligibility({
      driveId: drive.driveId,
      ownerSubject,
      ...params,
    });
  }

  async runIntraDriveBackup(
    ownerSubject: string,
    params?: { assetId?: string; dryRun?: boolean; maxBatchSize?: number }
  ) {
    const { drive } = await this.ensureDrive(ownerSubject);
    if (params?.assetId) {
      return this.intraDrive.backupAssetIntraDrive({
        driveId: drive.driveId,
        ownerSubject,
        assetId: params.assetId,
        dryRun: params.dryRun,
      });
    }
    return this.intraDrive.runBoundedIntraDriveBatch({
      driveId: drive.driveId,
      ownerSubject,
      dryRun: params?.dryRun,
      maxBatchSize: params?.maxBatchSize,
    });
  }

  async restoreIntraDriveBackup(ownerSubject: string, assetId: string) {
    const { drive } = await this.ensureDrive(ownerSubject);
    return this.intraDrive.restoreFromIntraDriveBackup({
      driveId: drive.driveId,
      assetId,
    });
  }

  async getSchedulerState(ownerSubject: string) {
    const { drive } = await this.ensureDrive(ownerSubject);
    return this.scheduler.getCheckpoint(drive.driveId, ownerSubject, {
      scheduleMode: drive.syncScheduleMode,
      intervalMinutes: drive.syncIntervalMinutes,
    });
  }


  // ── Per-Hydrive External Database Catalogue Lifecycle ─────────────────────

  private buildCatalogueTarget(binding: HydraCatalogueBindingRecord): HydraCatalogueTarget {
    if (!binding.externalDatabaseRef) {
      throw new HydraServiceError(
        'No external database target is configured on this Hydrive catalogue binding.',
        'CATALOGUE_DATABASE_REF_REQUIRED',
        400
      );
    }
    return {
      provider: binding.provider,
      accountAlias: binding.accountAlias,
      externalDatabaseRef: binding.externalDatabaseRef,
    };
  }

  private async markCatalogueDegraded(
    binding: HydraCatalogueBindingRecord,
    reason: string
  ): Promise<HydraCatalogueBindingRecord> {
    const now = this.nowIso();
    const updated: HydraCatalogueBindingRecord = {
      ...binding,
      connectionStatus: 'degraded',
      metadata: {
        ...binding.metadata,
        lastError: reason.slice(0, 240),
        degradedAt: now,
      },
      updatedAt: now,
    };
    if (this.store.saveCatalogueBinding) {
      return this.store.saveCatalogueBinding(updated);
    }
    return updated;
  }

  private async syncFolderToExternalCatalogueIfActive(driveId: string, folder: HydraFolderRecord): Promise<void> {
    if (!this.store.getCatalogueBinding) return;
    const binding = await this.store.getCatalogueBinding(driveId);
    if (
      !binding ||
      binding.connectionStatus !== 'connected' ||
      !binding.externalDatabaseRef ||
      binding.metadata?.catalogueRoutingActive !== true
    ) {
      return;
    }
    try {
      const adapter = this.catalogueAdapters.get(binding.provider);
      await adapter.upsertFolder(this.buildCatalogueTarget(binding), folder);
    } catch (err) {
      await this.markCatalogueDegraded(
        binding,
        err instanceof Error ? err.message : 'External catalogue folder write failed.'
      );
    }
  }

  private async syncAssetToExternalCatalogueIfActive(
    driveId: string,
    asset: HydraAssetRecord,
    replicas: HydraReplicaEntry[]
  ): Promise<void> {
    if (!this.store.getCatalogueBinding) return;
    const binding = await this.store.getCatalogueBinding(driveId);
    if (
      !binding ||
      binding.connectionStatus !== 'connected' ||
      !binding.externalDatabaseRef ||
      binding.metadata?.catalogueRoutingActive !== true
    ) {
      return;
    }
    try {
      const target = this.buildCatalogueTarget(binding);
      const adapter = this.catalogueAdapters.get(binding.provider);
      const now = this.nowIso();
      await adapter.upsertAsset(target, { ...asset, deletedAt: (asset as any).deletedAt ?? null });
      await adapter.upsertPlacements(target, driveId, [
        {
          placementId: `pl_${asset.assetId}`,
          driveId,
          assetId: asset.assetId,
          primaryShardId: asset.primaryShardId,
          primaryObjectKey: asset.primaryObjectKey,
          mirrorShardId: asset.mirrorShardId,
          mirrorObjectKey: asset.mirrorObjectKey,
          desiredMirrorShardId: asset.desiredMirrorShardId ?? asset.mirrorShardId ?? null,
          placementState: asset.placementState ?? (asset.protectionStatus === 'protected' ? 'aligned' : 'degraded'),
          placementVersion: asset.placementVersion ?? 1,
          updatedAt: now,
        },
      ]);
      if (replicas.length > 0) {
        await adapter.upsertReplicas(
          target,
          driveId,
          replicas.map((r) => ({
            replicaId: `rep_${asset.assetId}_${r.shardId}`,
            driveId,
            assetId: asset.assetId,
            shardId: r.shardId,
            role: r.role,
            provider: r.provider,
            objectKey: r.objectKey,
            sha256Checksum: r.sha256Checksum,
            sizeBytes: r.sizeBytes,
            verifiedAt: r.verifiedAt,
            status: 'verified',
            updatedAt: now,
          }))
        );
      }
    } catch (err) {
      await this.markCatalogueDegraded(
        binding,
        err instanceof Error ? err.message : 'External catalogue asset write failed.'
      );
    }
  }

  async getCatalogueBinding(ownerSubject: string): Promise<{
    driveId: string;
    connectionStatus: HydraCatalogueConnectionStatus;
    binding: HydraCatalogueBindingRecord | null;
    routingActive: boolean;
    parityVerified: boolean;
  }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const binding = this.store.getCatalogueBinding
      ? await this.store.getCatalogueBinding(drive.driveId)
      : null;
    return {
      driveId: drive.driveId,
      connectionStatus: binding?.connectionStatus ?? 'awaiting_account',
      binding,
      routingActive: Boolean(binding?.connectionStatus === 'connected' && binding.metadata?.catalogueRoutingActive === true),
      parityVerified: Boolean(binding?.metadata?.parityVerified),
    };
  }

  async listEligibleCatalogueAccounts(
    ownerSubject: string,
    preloadedConnectedAccounts?: HydraConnectedAccountOption[]
  ): Promise<HydraCatalogueAccountOption[]> {
    const connected = preloadedConnectedAccounts ?? (await this.discoverAccounts());
    const allBindings = this.store.listCatalogueBindings
      ? await this.store.listCatalogueBindings()
      : [];
    const ownerDrive = await this.store.getDriveByOwner(ownerSubject);
    const options: HydraCatalogueAccountOption[] = [];
    const seen = new Set<string>();

    for (const acc of connected) {
      const normProvider = normalizeHydraCatalogueProvider(acc.provider);
      if (!normProvider) continue;
      const alias = String(acc.accountAlias || '').trim();
      if (!alias) continue;
      const key = `${normProvider}::${alias.toUpperCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const bound = allBindings.find(
        (b) =>
          b.provider === normProvider &&
          b.accountAlias.toUpperCase() === alias.toUpperCase() &&
          b.connectionStatus !== 'disabled'
      );
      options.push({
        provider: normProvider,
        vaultProvider: normProvider === 'neon' ? 'neon' : 'supabase',
        accountAlias: alias,
        providerAccountId: (acc as any).providerAccountId ?? null,
        label: acc.label || `${normProvider === 'neon' ? 'Neon' : 'Supabase'} (${alias})`,
        boundToDriveId: bound?.driveId ?? null,
        availableForBinding: !bound || (ownerDrive ? bound.driveId === ownerDrive.driveId : false),
      });
    }
    return options;
  }

  async bindCatalogueAccount(
    ownerSubject: string,
    input: {
      provider: HydraCatalogueProvider | string;
      accountAlias: string;
      providerAccountId?: string | null;
      externalDatabaseRef?: string | null;
    }
  ): Promise<HydraCatalogueBindingRecord> {
    assertNoHydraCredentials(input, 'Hydra catalogue binding');
    const validation = validateHydraCatalogueBindingInput(input);
    if (!validation.valid || !validation.normalized) {
      throw new HydraServiceError(
        validation.errors.join(' '),
        'INVALID_CATALOGUE_BINDING',
        400,
        { errors: validation.errors }
      );
    }

    const { drive } = await this.ensureDrive(ownerSubject);
    const { provider, accountAlias, externalDatabaseRef } = validation.normalized;

    // Validate against connected Vault accounts when account discovery is available
    const connected = await this.discoverAccounts();
    if (connected.length > 0) {
      const matched = connected.find(
        (acc) =>
          normalizeHydraCatalogueProvider(acc.provider) === provider &&
          acc.accountAlias.trim().toUpperCase() === accountAlias.toUpperCase()
      );
      if (!matched) {
        throw new HydraServiceError(
          `No connected ${provider} Vault account found for alias "${accountAlias}". Add the account in Vault first.`,
          'CATALOGUE_ACCOUNT_NOT_FOUND',
          404
        );
      }
    }

    // Enforce strict per-Hydrive isolation: no two Hydrives may share one external DB target
    const allBindings = this.store.listCatalogueBindings
      ? await this.store.listCatalogueBindings()
      : [];
    const targetKey = externalDatabaseRef
      ? buildHydraCatalogueTargetKey(provider, accountAlias, externalDatabaseRef)
      : null;

    for (const other of allBindings) {
      if (other.driveId === drive.driveId) continue;
      if (targetKey && other.externalDatabaseRef) {
        const otherKey = buildHydraCatalogueTargetKey(other.provider, other.accountAlias, other.externalDatabaseRef);
        if (otherKey === targetKey) {
          throw new HydraServiceError(
            `External database "${externalDatabaseRef}" on ${provider} (${accountAlias}) is already bound to another Hydrive. Each Hydrive requires an independent catalogue database.`,
            'CATALOGUE_TARGET_ALREADY_BOUND',
            409
          );
        }
      }
    }

    const existing = this.store.getCatalogueBinding
      ? await this.store.getCatalogueBinding(drive.driveId)
      : null;
    const now = this.nowIso();
    const nextBinding: HydraCatalogueBindingRecord = {
      bindingId: existing?.bindingId || makeId('hcat'),
      driveId: drive.driveId,
      ownerSubject,
      provider,
      accountAlias,
      providerAccountId: input.providerAccountId ?? existing?.providerAccountId ?? null,
      externalDatabaseRef: externalDatabaseRef ?? null,
      schemaVersion: existing?.schemaVersion ?? HYDRA_CATALOGUE_SCHEMA_VERSION,
      // Explicitly advance to awaiting_database; NEVER auto-bootstrap or mark connected on bind!
      connectionStatus: 'awaiting_database',
      lastVerifiedAt: null,
      metadata: {
        ...(existing?.metadata || {}),
        boundAt: now,
        catalogueRoutingActive: false,
        parityVerified: false,
        reboundFrom: existing
          ? {
              provider: existing.provider,
              accountAlias: existing.accountAlias,
              externalDatabaseRef: existing.externalDatabaseRef,
              reboundAt: now,
            }
          : null,
      },
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    if (!this.store.saveCatalogueBinding) {
      throw new HydraServiceError('Persistence store does not support catalogue bindings.', 'STORE_UNSUPPORTED', 501);
    }
    return this.store.saveCatalogueBinding(nextBinding);
  }

  async bootstrapCatalogue(
    ownerSubject: string,
    input: {
      authorized: boolean;
      externalDatabaseRef?: string | null;
      schemaVersion?: number;
    }
  ): Promise<{ binding: HydraCatalogueBindingRecord; bootstrap: HydraCatalogueBootstrapResult }> {
    assertNoHydraCredentials(input, 'Hydra catalogue bootstrap');
    if (input?.authorized !== true) {
      throw new HydraServiceError(
        'Explicit authorization (authorized: true) is required to bootstrap an external Hydrive catalogue database.',
        'CATALOGUE_BOOTSTRAP_AUTHORIZATION_REQUIRED',
        403
      );
    }
    const { drive } = await this.ensureDrive(ownerSubject);
    const existing = this.store.getCatalogueBinding
      ? await this.store.getCatalogueBinding(drive.driveId)
      : null;
    if (!existing) {
      throw new HydraServiceError(
        'Hydrive has no bound catalogue account (status: awaiting_account). Bind a Supabase or Neon account first.',
        'CATALOGUE_AWAITING_ACCOUNT',
        409
      );
    }

    const effectiveRef = (input.externalDatabaseRef ?? existing.externalDatabaseRef ?? '').trim();
    if (!effectiveRef) {
      throw new HydraServiceError(
        'externalDatabaseRef is required before bootstrapping the external Hydrive catalogue.',
        'CATALOGUE_DATABASE_REF_REQUIRED',
        400
      );
    }

    // Re-check uniqueness if externalDatabaseRef was supplied on bootstrap
    const allBindings = this.store.listCatalogueBindings
      ? await this.store.listCatalogueBindings()
      : [];
    const targetKey = buildHydraCatalogueTargetKey(existing.provider, existing.accountAlias, effectiveRef);
    for (const other of allBindings) {
      if (other.driveId === drive.driveId || !other.externalDatabaseRef) continue;
      const otherKey = buildHydraCatalogueTargetKey(other.provider, other.accountAlias, other.externalDatabaseRef);
      if (targetKey && otherKey === targetKey) {
        throw new HydraServiceError(
          `External database "${effectiveRef}" is already bound to another Hydrive.`,
          'CATALOGUE_TARGET_ALREADY_BOUND',
          409
        );
      }
    }

    const target: HydraCatalogueTarget = {
      provider: existing.provider,
      accountAlias: existing.accountAlias,
      externalDatabaseRef: effectiveRef,
    };
    const adapter = this.catalogueAdapters.get(existing.provider);
    let bootstrap: HydraCatalogueBootstrapResult;
    try {
      bootstrap = await adapter.bootstrapSchema(target, drive.driveId, ownerSubject, {
        schemaVersion: input.schemaVersion ?? existing.schemaVersion ?? HYDRA_CATALOGUE_SCHEMA_VERSION,
      });
      await adapter.recordIntegrityCheck(target, {
        checkId: makeId('hcik'),
        driveId: drive.driveId,
        checkType: 'bootstrap',
        status: 'passed',
        detail: 'Explicitly authorized schema bootstrap and independent verification succeeded.',
        counts: await adapter.getTableCounts(target, drive.driveId),
        checkedAt: bootstrap.verifiedAt,
      });
    } catch (err) {
      const code = (err as any)?.code || 'CATALOGUE_BOOTSTRAP_FAILED';
      const statusCode = (err as any)?.statusCode || 502;
      throw new HydraServiceError(
        err instanceof Error ? err.message : 'External catalogue bootstrap failed.',
        code,
        statusCode
      );
    }

    const now = this.nowIso();
    const updated: HydraCatalogueBindingRecord = {
      ...existing,
      externalDatabaseRef: effectiveRef,
      schemaVersion: bootstrap.schemaVersion,
      connectionStatus: 'connected',
      lastVerifiedAt: bootstrap.verifiedAt,
      metadata: {
        ...existing.metadata,
        bootstrappedAt: now,
        lastError: null,
      },
      updatedAt: now,
    };
    const saved = this.store.saveCatalogueBinding
      ? await this.store.saveCatalogueBinding(updated)
      : updated;
    return { binding: saved, bootstrap };
  }

  async verifyCatalogue(ownerSubject: string): Promise<{
    binding: HydraCatalogueBindingRecord;
    verification: HydraCatalogueVerifyResult;
  }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const existing = this.store.getCatalogueBinding
      ? await this.store.getCatalogueBinding(drive.driveId)
      : null;
    if (!existing) {
      throw new HydraServiceError(
        'Hydrive has no bound catalogue account (status: awaiting_account).',
        'CATALOGUE_AWAITING_ACCOUNT',
        409
      );
    }
    if (!existing.externalDatabaseRef) {
      throw new HydraServiceError(
        'Hydrive catalogue binding has no externalDatabaseRef yet (status: awaiting_database).',
        'CATALOGUE_DATABASE_REF_REQUIRED',
        409
      );
    }

    const target = this.buildCatalogueTarget(existing);
    const adapter = this.catalogueAdapters.get(existing.provider);
    let verification: HydraCatalogueVerifyResult;
    try {
      verification = await adapter.verifyCatalogue(target, drive.driveId, ownerSubject);
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'External catalogue unreachable during verification.';
      const degraded = await this.markCatalogueDegraded(existing, detail);
      return {
        binding: degraded,
        verification: {
          verified: false,
          driveId: drive.driveId,
          provider: existing.provider,
          accountAlias: existing.accountAlias,
          externalDatabaseRef: existing.externalDatabaseRef,
          schemaVersion: null,
          driveIdMatches: false,
          ownerMatches: false,
          missingTables: [],
          counts: { folders: 0, assets: 0, placements: 0, replicas: 0, policies: 0, integrityChecks: 0 },
          verifiedAt: this.nowIso(),
          errorCode: (err as any)?.code || 'PROVIDER_OUTAGE',
          detail,
        },
      };
    }

    const now = this.nowIso();
    if (!verification.verified) {
      const degraded = await this.markCatalogueDegraded(
        existing,
        verification.detail || 'Catalogue verification failed.'
      );
      return { binding: degraded, verification };
    }

    await adapter.recordIntegrityCheck(target, {
      checkId: makeId('hcik'),
      driveId: drive.driveId,
      checkType: 'verify',
      status: 'passed',
      detail: verification.detail || 'Independent catalogue verification passed.',
      counts: verification.counts,
      checkedAt: verification.verifiedAt,
    }).catch(() => {});

    const updated: HydraCatalogueBindingRecord = {
      ...existing,
      schemaVersion: verification.schemaVersion ?? existing.schemaVersion,
      connectionStatus: 'connected',
      lastVerifiedAt: verification.verifiedAt,
      metadata: {
        ...existing.metadata,
        lastError: null,
      },
      updatedAt: now,
    };
    const saved = this.store.saveCatalogueBinding
      ? await this.store.saveCatalogueBinding(updated)
      : updated;
    return { binding: saved, verification };
  }

  private async collectControlPlaneCatalogueEntities(driveId: string): Promise<{
    folders: HydraFolderRecord[];
    assets: HydraAssetRecord[];
    placements: HydraCataloguePlacementRow[];
    replicas: HydraCatalogueReplicaRow[];
    policies: HydraCataloguePolicyRow[];
  }> {
    const [folders, assets, shards] = await Promise.all([
      this.store.listFolders(driveId),
      this.store.listAssets(driveId),
      this.store.listShards(driveId),
    ]);
    const now = this.nowIso();
    const placements: HydraCataloguePlacementRow[] = assets.map((a) => ({
      placementId: `pl_${a.assetId}`,
      driveId,
      assetId: a.assetId,
      primaryShardId: a.primaryShardId,
      primaryObjectKey: a.primaryObjectKey,
      mirrorShardId: a.mirrorShardId,
      mirrorObjectKey: a.mirrorObjectKey,
      desiredMirrorShardId: a.desiredMirrorShardId ?? a.mirrorShardId ?? null,
      placementState: a.placementState ?? (a.protectionStatus === 'protected' ? 'aligned' : 'degraded'),
      placementVersion: a.placementVersion ?? 1,
      updatedAt: a.placementUpdatedAt ?? a.updatedAt ?? now,
    }));

    const replicas: HydraCatalogueReplicaRow[] = [];
    for (const a of assets) {
      const extracted = this.extractReplicas(a);
      if (extracted.length > 0) {
        for (const r of extracted) {
          replicas.push({
            replicaId: `rep_${a.assetId}_${r.shardId}`,
            driveId,
            assetId: a.assetId,
            shardId: r.shardId,
            role: r.role,
            provider: r.provider,
            objectKey: r.objectKey,
            sha256Checksum: r.sha256Checksum,
            sizeBytes: r.sizeBytes,
            verifiedAt: r.verifiedAt,
            status: 'verified',
            updatedAt: a.updatedAt ?? now,
          });
        }
      } else {
        if (a.primaryShardId && a.primaryObjectKey) {
          const shard = shards.find((s) => s.shardId === a.primaryShardId);
          replicas.push({
            replicaId: `rep_${a.assetId}_${a.primaryShardId}`,
            driveId,
            assetId: a.assetId,
            shardId: a.primaryShardId,
            role: 'primary',
            provider: shard?.provider || 'unknown',
            objectKey: a.primaryObjectKey,
            sha256Checksum: a.sha256Checksum,
            sizeBytes: a.sizeBytes,
            verifiedAt: a.primaryVerifiedAt,
            status: a.primaryVerifiedAt ? 'verified' : 'pending',
            updatedAt: a.updatedAt ?? now,
          });
        }
        if (a.mirrorShardId && a.mirrorObjectKey) {
          const shard = shards.find((s) => s.shardId === a.mirrorShardId);
          replicas.push({
            replicaId: `rep_${a.assetId}_${a.mirrorShardId}`,
            driveId,
            assetId: a.assetId,
            shardId: a.mirrorShardId,
            role: 'mirror',
            provider: shard?.provider || 'unknown',
            objectKey: a.mirrorObjectKey,
            sha256Checksum: a.sha256Checksum,
            sizeBytes: a.sizeBytes,
            verifiedAt: a.mirrorVerifiedAt,
            status: a.mirrorVerifiedAt ? 'verified' : 'pending',
            updatedAt: a.updatedAt ?? now,
          });
        }
      }
    }

    const policies: HydraCataloguePolicyRow[] = folders.map((f) => ({
      policyId: `pol_folder_${f.folderId}`,
      driveId,
      policyKind: 'folder_default',
      scopeKey: f.logicalPath,
      config: {
        defaultCategory: f.defaultCategory,
        sensitivity: f.sensitivity,
      },
      updatedAt: f.updatedAt ?? now,
    }));

    return { folders, assets, placements, replicas, policies };
  }

  async migrateCatalogueMetadata(
    ownerSubject: string,
    options: { activateRouting?: boolean } = {}
  ): Promise<{ binding: HydraCatalogueBindingRecord; migration: HydraCatalogueMigrationResult }> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const verifyRes = await this.verifyCatalogue(ownerSubject);
    if (!verifyRes.verification.verified || verifyRes.binding.connectionStatus !== 'connected') {
      throw new HydraServiceError(
        verifyRes.verification.detail ||
          'External catalogue must be bootstrapped and verified before migrating metadata.',
        verifyRes.verification.errorCode || 'CATALOGUE_NOT_VERIFIED',
        409
      );
    }

    const binding = verifyRes.binding;
    const target = this.buildCatalogueTarget(binding);
    const adapter = this.catalogueAdapters.get(binding.provider);
    const entities = await this.collectControlPlaneCatalogueEntities(drive.driveId);

    for (const folder of entities.folders) {
      await adapter.upsertFolder(target, folder);
    }
    for (const asset of entities.assets) {
      await adapter.upsertAsset(target, { ...asset, deletedAt: (asset as any).deletedAt ?? null });
    }
    await adapter.upsertPlacements(target, drive.driveId, entities.placements);
    await adapter.upsertReplicas(target, drive.driveId, entities.replicas);
    await adapter.upsertPolicies(target, drive.driveId, entities.policies);

    const catalogueCounts = await adapter.getTableCounts(target, drive.driveId);
    const controlPlaneCounts: HydraCatalogueTableCounts = {
      folders: entities.folders.length,
      assets: entities.assets.length,
      placements: entities.placements.length,
      replicas: entities.replicas.length,
      policies: entities.policies.length,
      integrityChecks: catalogueCounts.integrityChecks,
    };
    const parityVerified =
      catalogueCounts.folders >= controlPlaneCounts.folders &&
      catalogueCounts.assets >= controlPlaneCounts.assets &&
      catalogueCounts.placements >= controlPlaneCounts.placements &&
      catalogueCounts.replicas >= controlPlaneCounts.replicas &&
      catalogueCounts.policies >= controlPlaneCounts.policies;

    const now = this.nowIso();
    await adapter.recordIntegrityCheck(target, {
      checkId: makeId('hcik'),
      driveId: drive.driveId,
      checkType: 'migration',
      status: parityVerified ? 'passed' : 'degraded',
      detail: parityVerified
        ? 'Control-plane metadata migrated and row-count parity verified.'
        : 'Metadata migrated with parity discrepancy.',
      counts: catalogueCounts,
      checkedAt: now,
    });

    const routingActivated = parityVerified && options.activateRouting !== false;
    const updated: HydraCatalogueBindingRecord = {
      ...binding,
      connectionStatus: parityVerified ? 'connected' : 'degraded',
      lastVerifiedAt: now,
      metadata: {
        ...binding.metadata,
        migratedAt: now,
        parityVerified,
        catalogueRoutingActive: routingActivated,
        lastMigrationCounts: catalogueCounts,
        lastError: parityVerified ? null : 'Parity mismatch after migration.',
      },
      updatedAt: now,
    };
    const saved = this.store.saveCatalogueBinding
      ? await this.store.saveCatalogueBinding(updated)
      : updated;

    return {
      binding: saved,
      migration: {
        migrated: true,
        driveId: drive.driveId,
        bindingId: saved.bindingId,
        provider: saved.provider,
        accountAlias: saved.accountAlias,
        externalDatabaseRef: saved.externalDatabaseRef || '',
        controlPlaneCounts,
        catalogueCounts,
        parityVerified,
        routingActivated,
        migratedAt: now,
      },
    };
  }

  async recoverCatalogueFromControlPlane(
    ownerSubject: string,
    input: {
      mode?: 'replay_to_catalogue' | 'fallback_control_plane';
      authorized?: boolean;
    } = {}
  ): Promise<{ binding: HydraCatalogueBindingRecord; recovery: HydraCatalogueRecoveryResult }> {
    const mode = input.mode || 'replay_to_catalogue';
    const { drive } = await this.ensureDrive(ownerSubject);
    const existing = this.store.getCatalogueBinding
      ? await this.store.getCatalogueBinding(drive.driveId)
      : null;
    if (!existing) {
      throw new HydraServiceError(
        'No catalogue binding exists for this Hydrive.',
        'CATALOGUE_AWAITING_ACCOUNT',
        409
      );
    }

    const now = this.nowIso();
    if (mode === 'fallback_control_plane') {
      const updated: HydraCatalogueBindingRecord = {
        ...existing,
        connectionStatus: existing.connectionStatus === 'disabled' ? 'disabled' : 'degraded',
        metadata: {
          ...existing.metadata,
          catalogueRoutingActive: false,
          fallbackToControlPlaneAt: now,
        },
        updatedAt: now,
      };
      const saved = this.store.saveCatalogueBinding
        ? await this.store.saveCatalogueBinding(updated)
        : updated;
      return {
        binding: saved,
        recovery: {
          recovered: true,
          mode,
          driveId: drive.driveId,
          connectionStatus: saved.connectionStatus,
          detail: 'Safely switched catalogue reads/writes back to control-plane metadata while preserving binding reference.',
          recoveredAt: now,
        },
      };
    }

    // Replay control-plane metadata into the bound external catalogue (optionally re-bootstrapping if authorized)
    if (input.authorized === true) {
      await this.bootstrapCatalogue(ownerSubject, {
        authorized: true,
        externalDatabaseRef: existing.externalDatabaseRef,
      });
    }
    const { binding, migration } = await this.migrateCatalogueMetadata(ownerSubject, { activateRouting: true });
    return {
      binding,
      recovery: {
        recovered: migration.parityVerified,
        mode,
        driveId: drive.driveId,
        connectionStatus: binding.connectionStatus,
        replayedCounts: migration.catalogueCounts,
        parityVerified: migration.parityVerified,
        detail: migration.parityVerified
          ? 'Replayed control-plane metadata into external catalogue and restored verified connected routing.'
          : 'Replay completed with parity warning.',
        recoveredAt: now,
      },
    };
  }

  async disableCatalogueBinding(
    ownerSubject: string,
    input: { reason?: string } = {}
  ): Promise<HydraCatalogueBindingRecord> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const existing = this.store.getCatalogueBinding
      ? await this.store.getCatalogueBinding(drive.driveId)
      : null;
    if (!existing) {
      throw new HydraServiceError(
        'No catalogue binding exists for this Hydrive.',
        'CATALOGUE_AWAITING_ACCOUNT',
        404
      );
    }
    const now = this.nowIso();
    const updated: HydraCatalogueBindingRecord = {
      ...existing,
      connectionStatus: 'disabled',
      metadata: {
        ...existing.metadata,
        catalogueRoutingActive: false,
        disabledAt: now,
        disabledReason: input.reason ? String(input.reason).slice(0, 200) : 'Disabled by owner',
      },
      updatedAt: now,
    };
    return this.store.saveCatalogueBinding
      ? this.store.saveCatalogueBinding(updated)
      : updated;
  }

  async runDurableScheduledCycle(
    ownerSubject: string,
    options?: Partial<Omit<HydraSchedulerCycleOptions, 'driveId' | 'ownerSubject'>>
  ): Promise<HydraSchedulerCycleResult> {
    const { drive } = await this.ensureDrive(ownerSubject);
    const existing = await this.inventoryStore.getSchedulerCheckpoint(drive.driveId);
    return this.scheduler.runTickIfDue({
      driveId: drive.driveId,
      ownerSubject,
      scheduleMode: options?.scheduleMode ?? existing?.scheduleMode ?? drive.syncScheduleMode,
      intervalMinutes: options?.intervalMinutes ?? existing?.intervalMinutes ?? drive.syncIntervalMinutes,
      force: options?.force,
      dryRun: options?.dryRun,
      maxBatchSize: options?.maxBatchSize,
      maxStagesThisTick: options?.maxStagesThisTick,
    });
  }
}

export function createHydraService(options: HydraServiceOptions = {}): HydraService {
  return new HydraService(options);
}
