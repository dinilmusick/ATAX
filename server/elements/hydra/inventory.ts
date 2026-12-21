/**
 * Hydra Account-Wide Provider Inventory, Durable Incremental Cursors,
 * Logical Asset & Folder Hierarchy Reconciliation, and Persistence Store.
 *
 * Covers:
 *  - Account-wide Backblaze B2 / S3-compatible bucket enumeration (all visible buckets,
 *    pagination, stable provider bucket IDs, independent persistence per bucket).
 *  - Safe managed-bucket provisioning ONLY when an account has zero usable buckets
 *    (deterministic, idempotent, verified before recording; never duplicates or overwrites).
 *  - Paginated object & folder-prefix enumeration with durable resumable cursors and
 *    cursor-expiry recovery.
 *  - Account-wide GitHub repository enumeration with pagination & provider-total reconciliation.
 *  - Non-destructive reconciliation distinguishing renames, repeatable-confirmation tombstones,
 *    auth errors, permission denials, rate limits, suspensions, and transient failures.
 *  - Canonical logical asset & parent-child folder hierarchy with anti-recursion protection.
 */

import {
  buildManagedHydriveBucketName,
  classifyProviderInventoryFailure,
  evaluateDefaultIntraDriveEligibility,
  isGeneratedBackupPath,
  normalizeDeterministicLogicalPath,
  normalizeHydraShardClass,
  shortDeterministicHash,
  type HydraAssetKind,
  type HydraIntraDrivePlacementState,
  type HydraIntraDrivePolicySource,
  type HydraIntraDrivePolicyStatus,
  type HydraIntraDriveVerificationStatus,
  type HydraProviderResourceStatus,
  type HydraShardClass,
} from '../../../shared/elements/hydra/inventory-intra-drive-contract.mjs';
import {
  type HydraCategory,
  type HydraShardRecord,
  type HydraSyncScheduleMode,
} from '../../../shared/elements/hydra/contract.mjs';
import { sha256Hex } from './adapters.ts';
import type { HydraAssetRecord } from './service.ts';

async function computeSha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return sha256Hex(bytes);
}

export type HydraResourceKind = 'bucket' | 'repository' | 'database' | 'volume';
export type HydraCursorKind =
  | 'account_buckets'
  | 'bucket_objects'
  | 'account_repositories'
  | 'database_exports';

export interface HydraProviderResourceRecord {
  resourceRecordId: string;
  driveId: string;
  ownerSubject: string;
  provider: string;
  accountAlias: string;
  providerAccountId: string | null;
  providerResourceId: string;
  resourceKind: HydraResourceKind;
  resourceName: string;
  targetNamespace: string;
  region: string | null;
  managedByHydrive: boolean;
  linkedShardId: string | null;
  status: HydraProviderResourceStatus;
  missingConfirmations: number;
  errorCode: string | null;
  errorDetail: string | null;
  objectCount: number;
  totalBytes: number;
  lastSeenAt: string | null;
  lastScannedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraInventoryCursorRecord {
  cursorId: string;
  driveId: string;
  ownerSubject: string;
  provider: string;
  accountAlias: string;
  resourceScope: string;
  cursorKind: HydraCursorKind;
  cursorToken: string | null;
  pageIndex: number;
  itemsScanned: number;
  providerTotalHint: number | null;
  status: 'idle' | 'in_progress' | 'completed' | 'expired' | 'error';
  lastErrorCode: string | null;
  lastErrorDetail: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface HydraIntraDrivePolicyRecord {
  policyId: string;
  driveId: string;
  assetId: string;
  ownerSubject: string;
  eligible: boolean;
  policySource: HydraIntraDrivePolicySource;
  policyReason: string | null;
  sourceShardClass: HydraShardClass;
  targetShardClass: HydraShardClass | null;
  preferredTargetShardId: string | null;
  status: HydraIntraDrivePolicyStatus;
  statusReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HydraIntraDrivePlacementRecord {
  intraPlacementId: string;
  driveId: string;
  assetId: string;
  ownerSubject: string;
  sourceShardId: string | null;
  sourceShardClass: HydraShardClass;
  targetShardId: string | null;
  targetShardClass: HydraShardClass;
  destinationPrefix: string;
  manifestObjectKey: string;
  payloadObjectKey: string | null;
  manifestSha256: string | null;
  contentSha256: string | null;
  sourceRevision: string | null;
  sizeBytes: number | null;
  verifiedAt: string | null;
  verificationStatus: HydraIntraDriveVerificationStatus;
  placementState: HydraIntraDrivePlacementState;
  restoreInstructions: Record<string, unknown>;
  retryCount: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  nextRetryAt: string | null;
  checkpoint: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type HydraSchedulerStage =
  | 'idle'
  | 'inventory'
  | 'reconcile'
  | 'inter_drive'
  | 'intra_drive'
  | 'verify';

export interface HydraSchedulerCheckpointRecord {
  driveId: string;
  ownerSubject: string;
  scheduleMode: HydraSyncScheduleMode | 'hourly' | 'every_6h';
  intervalMinutes: number;
  lastRunId: string | null;
  lastRunStartedAt: string | null;
  lastRunCompletedAt: string | null;
  nextDueAt: string | null;
  cycleCount: number;
  activeStage: HydraSchedulerStage;
  stageCheckpoint: Record<string, unknown>;
  leaseId: string | null;
  leaseExpiresAt: string | null;
  consecutiveFailures: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  updatedAt: string;
}

export interface HydraInventoryStore {
  listProviderResources(
    driveId: string,
    filter?: { provider?: string; accountAlias?: string }
  ): Promise<HydraProviderResourceRecord[]>;
  upsertProviderResource(record: HydraProviderResourceRecord): Promise<HydraProviderResourceRecord>;

  getInventoryCursor(
    driveId: string,
    provider: string,
    accountAlias: string,
    resourceScope: string,
    cursorKind: HydraCursorKind
  ): Promise<HydraInventoryCursorRecord | null>;
  listInventoryCursors(driveId: string): Promise<HydraInventoryCursorRecord[]>;
  upsertInventoryCursor(record: HydraInventoryCursorRecord): Promise<HydraInventoryCursorRecord>;

  listIntraDrivePolicies(driveId: string): Promise<HydraIntraDrivePolicyRecord[]>;
  getIntraDrivePolicy(driveId: string, assetId: string): Promise<HydraIntraDrivePolicyRecord | null>;
  upsertIntraDrivePolicy(record: HydraIntraDrivePolicyRecord): Promise<HydraIntraDrivePolicyRecord>;

  listIntraDrivePlacements(
    driveId: string,
    filter?: { assetId?: string }
  ): Promise<HydraIntraDrivePlacementRecord[]>;
  upsertIntraDrivePlacement(
    record: HydraIntraDrivePlacementRecord
  ): Promise<HydraIntraDrivePlacementRecord>;

  getSchedulerCheckpoint(driveId: string): Promise<HydraSchedulerCheckpointRecord | null>;
  upsertSchedulerCheckpoint(
    record: HydraSchedulerCheckpointRecord
  ): Promise<HydraSchedulerCheckpointRecord>;
}

export class InMemoryHydraInventoryStore implements HydraInventoryStore {
  private readonly resources = new Map<string, HydraProviderResourceRecord>();
  private readonly cursors = new Map<string, HydraInventoryCursorRecord>();
  private readonly policies = new Map<string, HydraIntraDrivePolicyRecord>();
  private readonly placements = new Map<string, HydraIntraDrivePlacementRecord>();
  private readonly schedulerCheckpoints = new Map<string, HydraSchedulerCheckpointRecord>();

  async listProviderResources(
    driveId: string,
    filter?: { provider?: string; accountAlias?: string }
  ): Promise<HydraProviderResourceRecord[]> {
    return Array.from(this.resources.values()).filter((r) => {
      if (r.driveId !== driveId) return false;
      if (filter?.provider && r.provider !== filter.provider) return false;
      if (filter?.accountAlias && r.accountAlias !== filter.accountAlias) return false;
      return true;
    });
  }

  async upsertProviderResource(record: HydraProviderResourceRecord): Promise<HydraProviderResourceRecord> {
    const key = `${record.driveId}::${record.provider}::${record.accountAlias}::${record.providerResourceId}`;
    const existing = this.resources.get(key);
    const saved: HydraProviderResourceRecord = {
      ...record,
      resourceRecordId: existing?.resourceRecordId || record.resourceRecordId,
      createdAt: existing?.createdAt || record.createdAt,
    };
    this.resources.set(key, saved);
    return saved;
  }

  async getInventoryCursor(
    driveId: string,
    provider: string,
    accountAlias: string,
    resourceScope: string,
    cursorKind: HydraCursorKind
  ): Promise<HydraInventoryCursorRecord | null> {
    const key = `${driveId}::${provider}::${accountAlias}::${resourceScope}::${cursorKind}`;
    return this.cursors.get(key) || null;
  }

  async listInventoryCursors(driveId: string): Promise<HydraInventoryCursorRecord[]> {
    return Array.from(this.cursors.values()).filter((c) => c.driveId === driveId);
  }

  async upsertInventoryCursor(record: HydraInventoryCursorRecord): Promise<HydraInventoryCursorRecord> {
    const key = `${record.driveId}::${record.provider}::${record.accountAlias}::${record.resourceScope}::${record.cursorKind}`;
    const existing = this.cursors.get(key);
    const saved = { ...record, cursorId: existing?.cursorId || record.cursorId };
    this.cursors.set(key, saved);
    return saved;
  }

  async listIntraDrivePolicies(driveId: string): Promise<HydraIntraDrivePolicyRecord[]> {
    return Array.from(this.policies.values()).filter((p) => p.driveId === driveId);
  }

  async getIntraDrivePolicy(driveId: string, assetId: string): Promise<HydraIntraDrivePolicyRecord | null> {
    return this.policies.get(`${driveId}::${assetId}`) || null;
  }

  async upsertIntraDrivePolicy(record: HydraIntraDrivePolicyRecord): Promise<HydraIntraDrivePolicyRecord> {
    const key = `${record.driveId}::${record.assetId}`;
    const existing = this.policies.get(key);
    const saved = {
      ...record,
      policyId: existing?.policyId || record.policyId,
      createdAt: existing?.createdAt || record.createdAt,
    };
    this.policies.set(key, saved);
    return saved;
  }

  async listIntraDrivePlacements(
    driveId: string,
    filter?: { assetId?: string }
  ): Promise<HydraIntraDrivePlacementRecord[]> {
    return Array.from(this.placements.values()).filter((p) => {
      if (p.driveId !== driveId) return false;
      if (filter?.assetId && p.assetId !== filter.assetId) return false;
      return true;
    });
  }

  async upsertIntraDrivePlacement(
    record: HydraIntraDrivePlacementRecord
  ): Promise<HydraIntraDrivePlacementRecord> {
    const key = `${record.driveId}::${record.assetId}::${record.targetShardClass}`;
    const existing = this.placements.get(key);
    const saved = {
      ...record,
      intraPlacementId: existing?.intraPlacementId || record.intraPlacementId,
      createdAt: existing?.createdAt || record.createdAt,
    };
    this.placements.set(key, saved);
    return saved;
  }

  async getSchedulerCheckpoint(driveId: string): Promise<HydraSchedulerCheckpointRecord | null> {
    return this.schedulerCheckpoints.get(driveId) || null;
  }

  async upsertSchedulerCheckpoint(
    record: HydraSchedulerCheckpointRecord
  ): Promise<HydraSchedulerCheckpointRecord> {
    this.schedulerCheckpoints.set(record.driveId, record);
    return record;
  }
}

export class SupabaseHydraInventoryStore implements HydraInventoryStore {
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

  private async request<T>(
    table: string,
    {
      method = 'GET',
      query = '',
      body,
      prefer,
      allowMissingTable = false,
    }: {
      method?: string;
      query?: string;
      body?: unknown;
      prefer?: string;
      allowMissingTable?: boolean;
    } = {}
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
      if (allowMissingTable && (resp.status === 404 || resp.status === 400)) {
        return [] as unknown as T;
      }
      throw new Error(`Supabase inventory persistence error on ${table} (HTTP ${resp.status}).`);
    }
    if (resp.status === 204) return [] as unknown as T;
    return (await resp.json()) as T;
  }

  private static mapResource(r: Record<string, any>): HydraProviderResourceRecord {
    return {
      resourceRecordId: String(r.resource_record_id),
      driveId: String(r.drive_id),
      ownerSubject: String(r.owner_subject),
      provider: String(r.provider),
      accountAlias: String(r.account_alias),
      providerAccountId: r.provider_account_id ? String(r.provider_account_id) : null,
      providerResourceId: String(r.provider_resource_id),
      resourceKind: r.resource_kind as HydraResourceKind,
      resourceName: String(r.resource_name),
      targetNamespace: String(r.target_namespace),
      region: r.region ? String(r.region) : null,
      managedByHydrive: Boolean(r.managed_by_hydrive),
      linkedShardId: r.linked_shard_id ? String(r.linked_shard_id) : null,
      status: (r.status || 'active') as HydraProviderResourceStatus,
      missingConfirmations: Number(r.missing_confirmations ?? 0),
      errorCode: r.error_code ? String(r.error_code) : null,
      errorDetail: r.error_detail ? String(r.error_detail) : null,
      objectCount: Number(r.object_count ?? 0),
      totalBytes: Number(r.total_bytes ?? 0),
      lastSeenAt: r.last_seen_at ? String(r.last_seen_at) : null,
      lastScannedAt: r.last_scanned_at ? String(r.last_scanned_at) : null,
      metadata: (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, unknown>,
      createdAt: String(r.created_at || new Date().toISOString()),
      updatedAt: String(r.updated_at || new Date().toISOString()),
    };
  }

  async listProviderResources(
    driveId: string,
    filter?: { provider?: string; accountAlias?: string }
  ): Promise<HydraProviderResourceRecord[]> {
    const params = [`drive_id=eq.${encodeURIComponent(driveId)}`, 'order=provider.asc,resource_name.asc'];
    if (filter?.provider) params.push(`provider=eq.${encodeURIComponent(filter.provider)}`);
    if (filter?.accountAlias) params.push(`account_alias=eq.${encodeURIComponent(filter.accountAlias)}`);
    const rows = await this.request<Record<string, any>[]>('hydra_provider_resources', {
      query: params.join('&'),
      allowMissingTable: true,
    });
    return rows.map(SupabaseHydraInventoryStore.mapResource);
  }

  async upsertProviderResource(record: HydraProviderResourceRecord): Promise<HydraProviderResourceRecord> {
    const payload = {
      resource_record_id: record.resourceRecordId,
      drive_id: record.driveId,
      owner_subject: record.ownerSubject,
      provider: record.provider,
      account_alias: record.accountAlias,
      provider_account_id: record.providerAccountId,
      provider_resource_id: record.providerResourceId,
      resource_kind: record.resourceKind,
      resource_name: record.resourceName,
      target_namespace: record.targetNamespace,
      region: record.region,
      managed_by_hydrive: record.managedByHydrive,
      linked_shard_id: record.linkedShardId,
      status: record.status,
      missing_confirmations: record.missingConfirmations,
      error_code: record.errorCode,
      error_detail: record.errorDetail,
      object_count: record.objectCount,
      total_bytes: record.totalBytes,
      last_seen_at: record.lastSeenAt,
      last_scanned_at: record.lastScannedAt,
      metadata: record.metadata,
      updated_at: record.updatedAt,
    };
    const rows = await this.request<Record<string, any>[]>('hydra_provider_resources', {
      method: 'POST',
      query: 'on_conflict=drive_id,provider,account_alias,provider_resource_id',
      body: payload,
      prefer: 'resolution=merge-duplicates,return=representation',
    });
    return rows[0] ? SupabaseHydraInventoryStore.mapResource(rows[0]) : record;
  }

  private static mapCursor(r: Record<string, any>): HydraInventoryCursorRecord {
    return {
      cursorId: String(r.cursor_id),
      driveId: String(r.drive_id),
      ownerSubject: String(r.owner_subject),
      provider: String(r.provider),
      accountAlias: String(r.account_alias),
      resourceScope: String(r.resource_scope),
      cursorKind: r.cursor_kind as HydraCursorKind,
      cursorToken: r.cursor_token ? String(r.cursor_token) : null,
      pageIndex: Number(r.page_index ?? 0),
      itemsScanned: Number(r.items_scanned ?? 0),
      providerTotalHint: typeof r.provider_total_hint === 'number' ? r.provider_total_hint : null,
      status: (r.status || 'idle') as HydraInventoryCursorRecord['status'],
      lastErrorCode: r.last_error_code ? String(r.last_error_code) : null,
      lastErrorDetail: r.last_error_detail ? String(r.last_error_detail) : null,
      startedAt: r.started_at ? String(r.started_at) : null,
      completedAt: r.completed_at ? String(r.completed_at) : null,
      updatedAt: String(r.updated_at || new Date().toISOString()),
    };
  }

  async getInventoryCursor(
    driveId: string,
    provider: string,
    accountAlias: string,
    resourceScope: string,
    cursorKind: HydraCursorKind
  ): Promise<HydraInventoryCursorRecord | null> {
    const query = [
      `drive_id=eq.${encodeURIComponent(driveId)}`,
      `provider=eq.${encodeURIComponent(provider)}`,
      `account_alias=eq.${encodeURIComponent(accountAlias)}`,
      `resource_scope=eq.${encodeURIComponent(resourceScope)}`,
      `cursor_kind=eq.${encodeURIComponent(cursorKind)}`,
      'limit=1',
    ].join('&');
    const rows = await this.request<Record<string, any>[]>('hydra_inventory_cursors', {
      query,
      allowMissingTable: true,
    });
    return rows[0] ? SupabaseHydraInventoryStore.mapCursor(rows[0]) : null;
  }

  async listInventoryCursors(driveId: string): Promise<HydraInventoryCursorRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_inventory_cursors', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=updated_at.desc`,
      allowMissingTable: true,
    });
    return rows.map(SupabaseHydraInventoryStore.mapCursor);
  }

  async upsertInventoryCursor(record: HydraInventoryCursorRecord): Promise<HydraInventoryCursorRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_inventory_cursors', {
      method: 'POST',
      query: 'on_conflict=drive_id,provider,account_alias,resource_scope,cursor_kind',
      body: {
        cursor_id: record.cursorId,
        drive_id: record.driveId,
        owner_subject: record.ownerSubject,
        provider: record.provider,
        account_alias: record.accountAlias,
        resource_scope: record.resourceScope,
        cursor_kind: record.cursorKind,
        cursor_token: record.cursorToken,
        page_index: record.pageIndex,
        items_scanned: record.itemsScanned,
        provider_total_hint: record.providerTotalHint,
        status: record.status,
        last_error_code: record.lastErrorCode,
        last_error_detail: record.lastErrorDetail,
        started_at: record.startedAt,
        completed_at: record.completedAt,
        updated_at: record.updatedAt,
      },
      prefer: 'resolution=merge-duplicates,return=representation',
    });
    return rows[0] ? SupabaseHydraInventoryStore.mapCursor(rows[0]) : record;
  }

  private static mapPolicy(r: Record<string, any>): HydraIntraDrivePolicyRecord {
    return {
      policyId: String(r.policy_id),
      driveId: String(r.drive_id),
      assetId: String(r.asset_id),
      ownerSubject: String(r.owner_subject),
      eligible: Boolean(r.eligible),
      policySource: (r.policy_source || 'default_policy') as HydraIntraDrivePolicySource,
      policyReason: r.policy_reason ? String(r.policy_reason) : null,
      sourceShardClass: r.source_shard_class as HydraShardClass,
      targetShardClass: r.target_shard_class ? (r.target_shard_class as HydraShardClass) : null,
      preferredTargetShardId: r.preferred_target_shard_id ? String(r.preferred_target_shard_id) : null,
      status: (r.status || 'pending_destination') as HydraIntraDrivePolicyStatus,
      statusReason: r.status_reason ? String(r.status_reason) : null,
      createdAt: String(r.created_at || new Date().toISOString()),
      updatedAt: String(r.updated_at || new Date().toISOString()),
    };
  }

  async listIntraDrivePolicies(driveId: string): Promise<HydraIntraDrivePolicyRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_intra_drive_policies', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=updated_at.desc`,
      allowMissingTable: true,
    });
    return rows.map(SupabaseHydraInventoryStore.mapPolicy);
  }

  async getIntraDrivePolicy(driveId: string, assetId: string): Promise<HydraIntraDrivePolicyRecord | null> {
    const rows = await this.request<Record<string, any>[]>('hydra_intra_drive_policies', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&asset_id=eq.${encodeURIComponent(assetId)}&limit=1`,
      allowMissingTable: true,
    });
    return rows[0] ? SupabaseHydraInventoryStore.mapPolicy(rows[0]) : null;
  }

  async upsertIntraDrivePolicy(record: HydraIntraDrivePolicyRecord): Promise<HydraIntraDrivePolicyRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_intra_drive_policies', {
      method: 'POST',
      query: 'on_conflict=drive_id,asset_id',
      body: {
        policy_id: record.policyId,
        drive_id: record.driveId,
        asset_id: record.assetId,
        owner_subject: record.ownerSubject,
        eligible: record.eligible,
        policy_source: record.policySource,
        policy_reason: record.policyReason,
        source_shard_class: record.sourceShardClass,
        target_shard_class: record.targetShardClass,
        preferred_target_shard_id: record.preferredTargetShardId,
        status: record.status,
        status_reason: record.statusReason,
        updated_at: record.updatedAt,
      },
      prefer: 'resolution=merge-duplicates,return=representation',
    });
    return rows[0] ? SupabaseHydraInventoryStore.mapPolicy(rows[0]) : record;
  }

  private static mapPlacement(r: Record<string, any>): HydraIntraDrivePlacementRecord {
    return {
      intraPlacementId: String(r.intra_placement_id),
      driveId: String(r.drive_id),
      assetId: String(r.asset_id),
      ownerSubject: String(r.owner_subject),
      sourceShardId: r.source_shard_id ? String(r.source_shard_id) : null,
      sourceShardClass: r.source_shard_class as HydraShardClass,
      targetShardId: r.target_shard_id ? String(r.target_shard_id) : null,
      targetShardClass: r.target_shard_class as HydraShardClass,
      destinationPrefix: String(r.destination_prefix),
      manifestObjectKey: String(r.manifest_object_key),
      payloadObjectKey: r.payload_object_key ? String(r.payload_object_key) : null,
      manifestSha256: r.manifest_sha256 ? String(r.manifest_sha256) : null,
      contentSha256: r.content_sha256 ? String(r.content_sha256) : null,
      sourceRevision: r.source_revision ? String(r.source_revision) : null,
      sizeBytes: typeof r.size_bytes === 'number' ? r.size_bytes : null,
      verifiedAt: r.verified_at ? String(r.verified_at) : null,
      verificationStatus: (r.verification_status || 'pending') as HydraIntraDriveVerificationStatus,
      placementState: (r.placement_state || 'pending_backup') as HydraIntraDrivePlacementState,
      restoreInstructions: (r.restore_instructions && typeof r.restore_instructions === 'object'
        ? r.restore_instructions
        : {}) as Record<string, unknown>,
      retryCount: Number(r.retry_count ?? 0),
      lastErrorCode: r.last_error_code ? String(r.last_error_code) : null,
      lastErrorMessage: r.last_error_message ? String(r.last_error_message) : null,
      nextRetryAt: r.next_retry_at ? String(r.next_retry_at) : null,
      checkpoint: (r.checkpoint && typeof r.checkpoint === 'object' ? r.checkpoint : {}) as Record<string, unknown>,
      createdAt: String(r.created_at || new Date().toISOString()),
      updatedAt: String(r.updated_at || new Date().toISOString()),
    };
  }

  async listIntraDrivePlacements(
    driveId: string,
    filter?: { assetId?: string }
  ): Promise<HydraIntraDrivePlacementRecord[]> {
    const params = [`drive_id=eq.${encodeURIComponent(driveId)}`, 'order=updated_at.desc'];
    if (filter?.assetId) params.push(`asset_id=eq.${encodeURIComponent(filter.assetId)}`);
    const rows = await this.request<Record<string, any>[]>('hydra_intra_drive_placements', {
      query: params.join('&'),
      allowMissingTable: true,
    });
    return rows.map(SupabaseHydraInventoryStore.mapPlacement);
  }

  async upsertIntraDrivePlacement(
    record: HydraIntraDrivePlacementRecord
  ): Promise<HydraIntraDrivePlacementRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_intra_drive_placements', {
      method: 'POST',
      query: 'on_conflict=drive_id,asset_id,target_shard_class',
      body: {
        intra_placement_id: record.intraPlacementId,
        drive_id: record.driveId,
        asset_id: record.assetId,
        owner_subject: record.ownerSubject,
        source_shard_id: record.sourceShardId,
        source_shard_class: record.sourceShardClass,
        target_shard_id: record.targetShardId,
        target_shard_class: record.targetShardClass,
        destination_prefix: record.destinationPrefix,
        manifest_object_key: record.manifestObjectKey,
        payload_object_key: record.payloadObjectKey,
        manifest_sha256: record.manifestSha256,
        content_sha256: record.contentSha256,
        source_revision: record.sourceRevision,
        size_bytes: record.sizeBytes,
        verified_at: record.verifiedAt,
        verification_status: record.verificationStatus,
        placement_state: record.placementState,
        restore_instructions: record.restoreInstructions,
        retry_count: record.retryCount,
        last_error_code: record.lastErrorCode,
        last_error_message: record.lastErrorMessage,
        next_retry_at: record.nextRetryAt,
        checkpoint: record.checkpoint,
        updated_at: record.updatedAt,
      },
      prefer: 'resolution=merge-duplicates,return=representation',
    });
    return rows[0] ? SupabaseHydraInventoryStore.mapPlacement(rows[0]) : record;
  }

  private static mapScheduler(r: Record<string, any>): HydraSchedulerCheckpointRecord {
    return {
      driveId: String(r.drive_id),
      ownerSubject: String(r.owner_subject),
      scheduleMode: (r.schedule_mode || 'daily') as HydraSchedulerCheckpointRecord['scheduleMode'],
      intervalMinutes: Number(r.interval_minutes ?? 1440),
      lastRunId: r.last_run_id ? String(r.last_run_id) : null,
      lastRunStartedAt: r.last_run_started_at ? String(r.last_run_started_at) : null,
      lastRunCompletedAt: r.last_run_completed_at ? String(r.last_run_completed_at) : null,
      nextDueAt: r.next_due_at ? String(r.next_due_at) : null,
      cycleCount: Number(r.cycle_count ?? 0),
      activeStage: (r.active_stage || 'idle') as HydraSchedulerStage,
      stageCheckpoint: (r.stage_checkpoint && typeof r.stage_checkpoint === 'object'
        ? r.stage_checkpoint
        : {}) as Record<string, unknown>,
      leaseId: r.lease_id ? String(r.lease_id) : null,
      leaseExpiresAt: r.lease_expires_at ? String(r.lease_expires_at) : null,
      consecutiveFailures: Number(r.consecutive_failures ?? 0),
      lastErrorCode: r.last_error_code ? String(r.last_error_code) : null,
      lastErrorMessage: r.last_error_message ? String(r.last_error_message) : null,
      updatedAt: String(r.updated_at || new Date().toISOString()),
    };
  }

  async getSchedulerCheckpoint(driveId: string): Promise<HydraSchedulerCheckpointRecord | null> {
    const rows = await this.request<Record<string, any>[]>('hydra_scheduler_checkpoints', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&limit=1`,
      allowMissingTable: true,
    });
    return rows[0] ? SupabaseHydraInventoryStore.mapScheduler(rows[0]) : null;
  }

  async upsertSchedulerCheckpoint(
    record: HydraSchedulerCheckpointRecord
  ): Promise<HydraSchedulerCheckpointRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_scheduler_checkpoints', {
      method: 'POST',
      query: 'on_conflict=drive_id',
      body: {
        drive_id: record.driveId,
        owner_subject: record.ownerSubject,
        schedule_mode: record.scheduleMode,
        interval_minutes: record.intervalMinutes,
        last_run_id: record.lastRunId,
        last_run_started_at: record.lastRunStartedAt,
        last_run_completed_at: record.lastRunCompletedAt,
        next_due_at: record.nextDueAt,
        cycle_count: record.cycleCount,
        active_stage: record.activeStage,
        stage_checkpoint: record.stageCheckpoint,
        lease_id: record.leaseId,
        lease_expires_at: record.leaseExpiresAt,
        consecutive_failures: record.consecutiveFailures,
        last_error_code: record.lastErrorCode,
        last_error_message: record.lastErrorMessage,
        updated_at: record.updatedAt,
      },
      prefer: 'resolution=merge-duplicates,return=representation',
    });
    return rows[0] ? SupabaseHydraInventoryStore.mapScheduler(rows[0]) : record;
  }
}

/**
 * Provider-agnostic paginated account & resource enumerator interface.
 * Implemented by live provider adapters and disposable/simulated test harnesses.
 */
export interface HydraEnumeratedAccountResource {
  providerResourceId: string;
  resourceKind: HydraResourceKind;
  resourceName: string;
  targetNamespace: string;
  region?: string | null;
  managedByHydrive?: boolean;
  metadata?: Record<string, unknown>;
}

export interface HydraEnumeratedResourceObject {
  key: string;
  isFolderPrefix?: boolean;
  sizeBytes?: number;
  sha256?: string | null;
  revision?: string | null;
  mimeType?: string | null;
  lastModifiedAt?: string | null;
  metadata?: Record<string, unknown>;
}

export interface HydraAccountInventoryEnumerator {
  listAccountResourcesPage(params: {
    provider: string;
    accountAlias: string;
    cursorToken: string | null;
    pageSize: number;
  }): Promise<{
    items: HydraEnumeratedAccountResource[];
    nextCursorToken: string | null;
    totalHint?: number | null;
  }>;

  listResourceObjectsPage?(params: {
    provider: string;
    accountAlias: string;
    resource: HydraProviderResourceRecord;
    cursorToken: string | null;
    pageSize: number;
  }): Promise<{
    items: HydraEnumeratedResourceObject[];
    nextCursorToken: string | null;
    totalHint?: number | null;
  }>;

  provisionManagedBucket?(params: {
    provider: string;
    accountAlias: string;
    bucketName: string;
  }): Promise<HydraEnumeratedAccountResource>;
}

export interface HydraInventoryAssetBridge {
  listAssets(driveId: string): Promise<HydraAssetRecord[]>;
  upsertDiscoveredLogicalAsset(input: {
    driveId: string;
    ownerSubject: string;
    assetId: string;
    assetKind: HydraAssetKind;
    parentAssetId: string | null;
    category: HydraCategory;
    name: string;
    logicalPath: string;
    mimeType: string;
    sizeBytes: number;
    sha256Checksum: string;
    primaryShardId: string | null;
    primaryObjectKey: string | null;
    sourceProviderResourceId: string;
    sourceLocator: string;
    sourceRevision: string | null;
    isBackupCopy: boolean;
    intraDriveEligible: boolean;
    metadata: Record<string, unknown>;
  }): Promise<HydraAssetRecord>;
  listShards(driveId: string): Promise<HydraShardRecord[]>;
}

export interface HydraAccountDiscoveryResult {
  provider: string;
  accountAlias: string;
  discoveredCount: number;
  newResources: number;
  renamedResources: number;
  tombstonedResources: number;
  provisionedManagedBucket: HydraProviderResourceRecord | null;
  providerTotalHint: number | null;
  completed: boolean;
  pagesScanned: number;
  errorCode: string | null;
  errorDetail: string | null;
  resources: HydraProviderResourceRecord[];
}

export interface HydraResourceContentScanResult {
  resourceRecordId: string;
  targetNamespace: string;
  foldersCreated: number;
  filesReconciled: number;
  excludedBackupCopies: number;
  pagesScanned: number;
  completed: boolean;
  cursorExpiredRecovered: boolean;
  providerTotalHint: number | null;
  errorCode: string | null;
  errorDetail: string | null;
}

const MISSING_CONFIRMATIONS_FOR_TOMBSTONE = 2;

export class HydraAccountInventoryEngine {
  readonly store: HydraInventoryStore;
  private readonly assetBridge: HydraInventoryAssetBridge;
  private readonly enumerator: HydraAccountInventoryEnumerator | null;
  private readonly nowFn: () => Date;

  constructor(options: {
    store?: HydraInventoryStore;
    assetBridge: HydraInventoryAssetBridge;
    enumerator?: HydraAccountInventoryEnumerator | null;
    nowFn?: () => Date;
  }) {
    this.store = options.store || new InMemoryHydraInventoryStore();
    this.assetBridge = options.assetBridge;
    this.enumerator = options.enumerator || null;
    this.nowFn = options.nowFn || (() => new Date());
  }

  /**
   * Enumerate ALL visible resources (e.g. every Backblaze B2 bucket or GitHub repo)
   * for a connected provider account using paginated, cursor-backed reconciliation.
   * Provisions a deterministic Hydrive-managed bucket ONLY when a bucket account has
   * zero usable buckets (never duplicates, never overwrites/renames existing buckets).
   */
  async discoverAccountResources(params: {
    driveId: string;
    ownerSubject: string;
    provider: string;
    accountAlias: string;
    providerAccountId?: string | null;
    enumerator?: HydraAccountInventoryEnumerator;
    maxPages?: number;
    pageSize?: number;
    dryRun?: boolean;
    provisionManagedIfEmpty?: boolean;
  }): Promise<HydraAccountDiscoveryResult> {
    const enumerator = params.enumerator || this.enumerator;
    const nowIso = this.nowFn().toISOString();
    const normProvider = String(params.provider || '').trim().toLowerCase();
    const alias = String(params.accountAlias || '').trim();
    const shardClass = normalizeHydraShardClass(normProvider) || 'bucket';
    const cursorKind: HydraCursorKind =
      shardClass === 'git'
        ? 'account_repositories'
        : shardClass === 'database'
          ? 'database_exports'
          : 'account_buckets';

    if (!enumerator) {
      const existing = await this.store.listProviderResources(params.driveId, {
        provider: normProvider,
        accountAlias: alias,
      });
      return {
        provider: normProvider,
        accountAlias: alias,
        discoveredCount: existing.length,
        newResources: 0,
        renamedResources: 0,
        tombstonedResources: 0,
        provisionedManagedBucket: null,
        providerTotalHint: null,
        completed: true,
        pagesScanned: 0,
        errorCode: null,
        errorDetail: null,
        resources: existing,
      };
    }

    const maxPages = Math.max(1, Math.min(50, params.maxPages ?? 20));
    const pageSize = Math.max(1, Math.min(200, params.pageSize ?? 100));
    const existingList = await this.store.listProviderResources(params.driveId, {
      provider: normProvider,
      accountAlias: alias,
    });
    const existingById = new Map(existingList.map((r) => [r.providerResourceId, r]));

    let cursor = await this.store.getInventoryCursor(
      params.driveId,
      normProvider,
      alias,
      '__account__',
      cursorKind
    );
    let cursorToken = cursor?.status === 'in_progress' ? cursor.cursorToken : null;
    let pageIndex = cursor?.status === 'in_progress' ? cursor.pageIndex : 0;
    let itemsScanned = cursor?.status === 'in_progress' ? cursor.itemsScanned : 0;
    let providerTotalHint: number | null = cursor?.providerTotalHint ?? null;

    const seenIds = new Set<string>();
    const discoveredItems: HydraEnumeratedAccountResource[] = [];
    let pagesScanned = 0;
    let completed = false;
    let errorCode: string | null = null;
    let errorDetail: string | null = null;

    for (let p = 0; p < maxPages; p += 1) {
      try {
        const page = await enumerator.listAccountResourcesPage({
          provider: normProvider,
          accountAlias: alias,
          cursorToken,
          pageSize,
        });
        pagesScanned += 1;
        pageIndex += 1;
        for (const item of page.items) {
          discoveredItems.push(item);
          seenIds.add(item.providerResourceId);
        }
        itemsScanned += page.items.length;
        if (typeof page.totalHint === 'number') providerTotalHint = page.totalHint;

        if (!page.nextCursorToken) {
          completed = true;
          cursorToken = null;
          break;
        }
        cursorToken = page.nextCursorToken;
      } catch (err: any) {
        const statusCode = Number(err?.statusCode || err?.status || 0);
        const rawCode = String(err?.code || '');
        const rawMsg = err instanceof Error ? err.message : String(err);

        // Cursor expiry recovery: reset cursor and retry from page 0 once
        if (
          cursorToken !== null &&
          (rawCode.toUpperCase().includes('CURSOR') || rawMsg.toLowerCase().includes('cursor expired'))
        ) {
          cursorToken = null;
          pageIndex = 0;
          itemsScanned = 0;
          continue;
        }

        const classified = classifyProviderInventoryFailure(statusCode, rawCode, rawMsg);
        errorCode = classified.errorCode;
        errorDetail = rawMsg.slice(0, 300);

        // Non-destructive: mark existing resources with distinct auth/rate-limit/inaccessible state, NEVER tombstone
        if (!params.dryRun) {
          for (const existing of existingList) {
            await this.store.upsertProviderResource({
              ...existing,
              status: classified.resourceStatus,
              errorCode: classified.errorCode,
              errorDetail,
              updatedAt: nowIso,
            });
          }
          await this.store.upsertInventoryCursor({
            cursorId: cursor?.cursorId || `hcur_${shortDeterministicHash(`${params.driveId}:${normProvider}:${alias}:${cursorKind}`)}`,
            driveId: params.driveId,
            ownerSubject: params.ownerSubject,
            provider: normProvider,
            accountAlias: alias,
            resourceScope: '__account__',
            cursorKind,
            cursorToken,
            pageIndex,
            itemsScanned,
            providerTotalHint,
            status: 'error',
            lastErrorCode: classified.errorCode,
            lastErrorDetail: errorDetail,
            startedAt: cursor?.startedAt || nowIso,
            completedAt: null,
            updatedAt: nowIso,
          });
        }

        const updatedResources = await this.store.listProviderResources(params.driveId, {
          provider: normProvider,
          accountAlias: alias,
        });
        return {
          provider: normProvider,
          accountAlias: alias,
          discoveredCount: discoveredItems.length,
          newResources: 0,
          renamedResources: 0,
          tombstonedResources: 0,
          provisionedManagedBucket: null,
          providerTotalHint,
          completed: false,
          pagesScanned,
          errorCode,
          errorDetail,
          resources: updatedResources,
        };
      }
    }

    let newResources = 0;
    let renamedResources = 0;
    let tombstonedResources = 0;
    let provisionedManagedBucket: HydraProviderResourceRecord | null = null;
    const allShards = await this.assetBridge.listShards(params.driveId);

    // Reconcile every discovered resource independently
    for (const item of discoveredItems) {
      const prev = existingById.get(item.providerResourceId);
      const isRenamed = Boolean(prev && prev.resourceName !== item.resourceName);
      if (!prev) newResources += 1;
      if (isRenamed) renamedResources += 1;

      const matchingShard = allShards.find(
        (s) =>
          s.provider === normProvider &&
          s.accountAlias === alias &&
          (s.targetNamespace === item.targetNamespace || s.targetNamespace === item.resourceName)
      );

      const record: HydraProviderResourceRecord = {
        resourceRecordId:
          prev?.resourceRecordId ||
          `hres_${shortDeterministicHash(`${params.driveId}:${normProvider}:${alias}:${item.providerResourceId}`)}`,
        driveId: params.driveId,
        ownerSubject: params.ownerSubject,
        provider: normProvider,
        accountAlias: alias,
        providerAccountId: params.providerAccountId ?? prev?.providerAccountId ?? null,
        providerResourceId: item.providerResourceId,
        resourceKind: item.resourceKind,
        resourceName: item.resourceName,
        targetNamespace: item.targetNamespace,
        region: item.region ?? prev?.region ?? null,
        managedByHydrive: Boolean(item.managedByHydrive ?? prev?.managedByHydrive ?? false),
        linkedShardId: matchingShard?.shardId ?? prev?.linkedShardId ?? null,
        status: isRenamed ? 'renamed' : 'active',
        missingConfirmations: 0,
        errorCode: null,
        errorDetail: null,
        objectCount: prev?.objectCount ?? 0,
        totalBytes: prev?.totalBytes ?? 0,
        lastSeenAt: nowIso,
        lastScannedAt: prev?.lastScannedAt ?? null,
        metadata: {
          ...(prev?.metadata || {}),
          ...(item.metadata || {}),
          ...(isRenamed ? { previousName: prev?.resourceName } : {}),
        },
        createdAt: prev?.createdAt || nowIso,
        updatedAt: nowIso,
      };

      if (!params.dryRun) {
        await this.store.upsertProviderResource(record);

        // Also register GitHub repositories / top-level containers as canonical logical assets
        if (item.resourceKind === 'repository') {
          const assetId = `hasset_repo_${shortDeterministicHash(`${params.driveId}:${normProvider}:${alias}:${item.providerResourceId}`)}`;
          const defaultElig = evaluateDefaultIntraDriveEligibility({
            sourceShardClass: 'git',
            assetKind: 'repository',
            isBackupCopy: false,
            logicalPath: item.targetNamespace,
            sourceLocator: `${normProvider}:${alias}:${item.targetNamespace}`,
          });
          await this.assetBridge.upsertDiscoveredLogicalAsset({
            driveId: params.driveId,
            ownerSubject: params.ownerSubject,
            assetId,
            assetKind: 'repository',
            parentAssetId: null,
            category: 'git',
            name: item.resourceName,
            logicalPath: `/${normalizeDeterministicLogicalPath(item.targetNamespace)}`,
            mimeType: 'application/vnd.hydra.repository+json',
            sizeBytes: Number(item.metadata?.sizeBytes ?? 0),
            sha256Checksum: String(
              item.metadata?.headSha ||
                (await computeSha256Hex(`${item.providerResourceId}:${item.targetNamespace}`))
            ),
            primaryShardId: matchingShard?.shardId ?? null,
            primaryObjectKey: item.targetNamespace,
            sourceProviderResourceId: item.providerResourceId,
            sourceLocator: `${normProvider}:${alias}:${item.targetNamespace}`,
            sourceRevision: item.metadata?.headSha ? String(item.metadata.headSha) : null,
            isBackupCopy: false,
            intraDriveEligible: defaultElig.eligible,
            metadata: {
              ...(item.metadata || {}),
              provider: normProvider,
              accountAlias: alias,
              providerResourceId: item.providerResourceId,
            },
          });
        }
      }
    }

    // Handle resources absent from a COMPLETE account-wide scan safely (repeatable confirmation before tombstoning)
    if (completed && !params.dryRun) {
      for (const existing of existingList) {
        if (seenIds.has(existing.providerResourceId)) continue;
        const confirmations = existing.missingConfirmations + 1;
        const nextStatus: HydraProviderResourceStatus =
          confirmations >= MISSING_CONFIRMATIONS_FOR_TOMBSTONE ? 'tombstoned' : 'missing_unconfirmed';
        if (nextStatus === 'tombstoned' && existing.status !== 'tombstoned') {
          tombstonedResources += 1;
        }
        await this.store.upsertProviderResource({
          ...existing,
          status: nextStatus,
          missingConfirmations: confirmations,
          errorCode: nextStatus === 'tombstoned' ? 'RESOURCE_TOMBSTONED' : 'MISSING_UNCONFIRMED',
          errorDetail:
            nextStatus === 'tombstoned'
              ? `Confirmed absent across ${confirmations} complete account scans (non-destructive tombstone).`
              : `Absent on scan #${confirmations}; awaiting repeatable confirmation before tombstoning.`,
          updatedAt: nowIso,
        });
      }
    }

    // Safe managed-bucket provisioning ONLY when bucket account has zero usable buckets
    const usableCount = discoveredItems.length;
    if (
      completed &&
      shardClass === 'bucket' &&
      usableCount === 0 &&
      params.provisionManagedIfEmpty !== false &&
      typeof enumerator.provisionManagedBucket === 'function'
    ) {
      const deterministicName = buildManagedHydriveBucketName(normProvider, alias, params.driveId);
      const alreadyTracked = existingList.find(
        (r) => r.managedByHydrive && r.targetNamespace === deterministicName && r.status !== 'tombstoned'
      );
      if (!alreadyTracked && !params.dryRun) {
        const created = await enumerator.provisionManagedBucket({
          provider: normProvider,
          accountAlias: alias,
          bucketName: deterministicName,
        });
        const managedRecord: HydraProviderResourceRecord = {
          resourceRecordId: `hres_${shortDeterministicHash(`${params.driveId}:${normProvider}:${alias}:${created.providerResourceId}`)}`,
          driveId: params.driveId,
          ownerSubject: params.ownerSubject,
          provider: normProvider,
          accountAlias: alias,
          providerAccountId: params.providerAccountId ?? null,
          providerResourceId: created.providerResourceId,
          resourceKind: 'bucket',
          resourceName: created.resourceName,
          targetNamespace: created.targetNamespace,
          region: created.region ?? null,
          managedByHydrive: true,
          linkedShardId: null,
          status: 'active',
          missingConfirmations: 0,
          errorCode: null,
          errorDetail: null,
          objectCount: 0,
          totalBytes: 0,
          lastSeenAt: nowIso,
          lastScannedAt: null,
          metadata: { ...(created.metadata || {}), provisionedByHydrive: true },
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        provisionedManagedBucket = await this.store.upsertProviderResource(managedRecord);
        newResources += 1;
      }
    }

    // Persist durable cursor state
    if (!params.dryRun) {
      await this.store.upsertInventoryCursor({
        cursorId:
          cursor?.cursorId ||
          `hcur_${shortDeterministicHash(`${params.driveId}:${normProvider}:${alias}:${cursorKind}`)}`,
        driveId: params.driveId,
        ownerSubject: params.ownerSubject,
        provider: normProvider,
        accountAlias: alias,
        resourceScope: '__account__',
        cursorKind,
        cursorToken: completed ? null : cursorToken,
        pageIndex: completed ? 0 : pageIndex,
        itemsScanned,
        providerTotalHint,
        status: completed ? 'completed' : 'in_progress',
        lastErrorCode: null,
        lastErrorDetail: null,
        startedAt: cursor?.startedAt || nowIso,
        completedAt: completed ? nowIso : null,
        updatedAt: nowIso,
      });
    }

    const finalResources = await this.store.listProviderResources(params.driveId, {
      provider: normProvider,
      accountAlias: alias,
    });

    return {
      provider: normProvider,
      accountAlias: alias,
      discoveredCount: discoveredItems.length + (provisionedManagedBucket ? 1 : 0),
      newResources,
      renamedResources,
      tombstonedResources,
      provisionedManagedBucket,
      providerTotalHint,
      completed,
      pagesScanned,
      errorCode: null,
      errorDetail: null,
      resources: finalResources,
    };
  }

  /**
   * Scan objects and folder-like prefixes inside a discovered bucket (or resource)
   * using durable incremental cursors, building explicit parent-child logical assets
   * and marking any generated backup prefixes (`_hydrive_intra_backup/`, `_hydrive_mirror/`)
   * as `isBackupCopy: true` for anti-recursion protection.
   */
  async scanResourceContents(params: {
    driveId: string;
    ownerSubject: string;
    resource: HydraProviderResourceRecord;
    enumerator?: HydraAccountInventoryEnumerator;
    maxPages?: number;
    pageSize?: number;
    dryRun?: boolean;
  }): Promise<HydraResourceContentScanResult> {
    const enumerator = params.enumerator || this.enumerator;
    const nowIso = this.nowFn().toISOString();
    const { resource } = params;

    if (!enumerator?.listResourceObjectsPage) {
      return {
        resourceRecordId: resource.resourceRecordId,
        targetNamespace: resource.targetNamespace,
        foldersCreated: 0,
        filesReconciled: 0,
        excludedBackupCopies: 0,
        pagesScanned: 0,
        completed: true,
        cursorExpiredRecovered: false,
        providerTotalHint: null,
        errorCode: null,
        errorDetail: null,
      };
    }

    const maxPages = Math.max(1, Math.min(50, params.maxPages ?? 10));
    const pageSize = Math.max(1, Math.min(500, params.pageSize ?? 100));
    const cursorKind: HydraCursorKind = 'bucket_objects';

    let cursor = await this.store.getInventoryCursor(
      params.driveId,
      resource.provider,
      resource.accountAlias,
      resource.providerResourceId,
      cursorKind
    );
    let cursorToken = cursor?.status === 'in_progress' ? cursor.cursorToken : null;
    let pageIndex = cursor?.status === 'in_progress' ? cursor.pageIndex : 0;
    let itemsScanned = cursor?.status === 'in_progress' ? cursor.itemsScanned : 0;
    let providerTotalHint: number | null = cursor?.providerTotalHint ?? null;

    let pagesScanned = 0;
    let completed = false;
    let cursorExpiredRecovered = false;
    let foldersCreated = 0;
    let filesReconciled = 0;
    let excludedBackupCopies = 0;
    let scannedBytes = 0;

    // Ensure root bucket logical container asset exists
    const bucketRootAssetId = `hasset_bucket_${shortDeterministicHash(
      `${params.driveId}:${resource.provider}:${resource.accountAlias}:${resource.providerResourceId}`
    )}`;
    const createdFolderIds = new Map<string, string>();

    if (!params.dryRun) {
      await this.assetBridge.upsertDiscoveredLogicalAsset({
        driveId: params.driveId,
        ownerSubject: params.ownerSubject,
        assetId: bucketRootAssetId,
        assetKind: 'bucket',
        parentAssetId: null,
        category: 'bucket',
        name: resource.resourceName,
        logicalPath: `/${normalizeDeterministicLogicalPath(resource.targetNamespace)}`,
        mimeType: 'application/vnd.hydra.bucket+json',
        sizeBytes: resource.totalBytes,
        sha256Checksum: await computeSha256Hex(`${resource.providerResourceId}:${resource.targetNamespace}`),
        primaryShardId: resource.linkedShardId,
        primaryObjectKey: resource.targetNamespace,
        sourceProviderResourceId: resource.providerResourceId,
        sourceLocator: `${resource.provider}:${resource.accountAlias}:${resource.targetNamespace}`,
        sourceRevision: null,
        isBackupCopy: false,
        intraDriveEligible: false,
        metadata: {
          provider: resource.provider,
          accountAlias: resource.accountAlias,
          bucketName: resource.resourceName,
          providerResourceId: resource.providerResourceId,
        },
      });
    }

    const ensureFolderChain = async (relativeDirPath: string, isBackupCopy: boolean): Promise<string> => {
      if (!relativeDirPath) return bucketRootAssetId;
      const parts = relativeDirPath.split('/').filter(Boolean);
      let currentParent = bucketRootAssetId;
      let acc = '';
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        const existingId = createdFolderIds.get(acc);
        if (existingId) {
          currentParent = existingId;
          continue;
        }
        const folderAssetId = `hasset_dir_${shortDeterministicHash(
          `${params.driveId}:${resource.providerResourceId}:${acc}`
        )}`;
        if (!params.dryRun) {
          await this.assetBridge.upsertDiscoveredLogicalAsset({
            driveId: params.driveId,
            ownerSubject: params.ownerSubject,
            assetId: folderAssetId,
            assetKind: 'folder',
            parentAssetId: currentParent,
            category: 'bucket',
            name: part,
            logicalPath: `/${normalizeDeterministicLogicalPath(resource.targetNamespace)}/${normalizeDeterministicLogicalPath(acc)}`,
            mimeType: 'application/vnd.hydra.folder+json',
            sizeBytes: 0,
            sha256Checksum: await computeSha256Hex(`${resource.providerResourceId}:dir:${acc}`),
            primaryShardId: resource.linkedShardId,
            primaryObjectKey: `${acc}/`,
            sourceProviderResourceId: resource.providerResourceId,
            sourceLocator: `${resource.provider}:${resource.accountAlias}:${resource.targetNamespace}/${acc}/`,
            sourceRevision: null,
            isBackupCopy,
            intraDriveEligible: false,
            metadata: {
              provider: resource.provider,
              accountAlias: resource.accountAlias,
              bucketName: resource.resourceName,
              prefix: `${acc}/`,
            },
          });
        }
        createdFolderIds.set(acc, folderAssetId);
        foldersCreated += 1;
        currentParent = folderAssetId;
      }
      return currentParent;
    };

    for (let p = 0; p < maxPages; p += 1) {
      try {
        const page = await enumerator.listResourceObjectsPage({
          provider: resource.provider,
          accountAlias: resource.accountAlias,
          resource,
          cursorToken,
          pageSize,
        });
        pagesScanned += 1;
        pageIndex += 1;
        if (typeof page.totalHint === 'number') providerTotalHint = page.totalHint;

        for (const obj of page.items) {
          const cleanKey = String(obj.key || '').replace(/^\/+/, '');
          if (!cleanKey) continue;
          const isBackup = isGeneratedBackupPath(cleanKey);
          if (isBackup) excludedBackupCopies += 1;

          const isFolder = Boolean(obj.isFolderPrefix || cleanKey.endsWith('/'));
          if (isFolder) {
            await ensureFolderChain(cleanKey.replace(/\/+$/, ''), isBackup);
            continue;
          }

          const segments = cleanKey.split('/').filter(Boolean);
          const fileName = segments[segments.length - 1] || cleanKey;
          const dirPath = segments.slice(0, -1).join('/');
          const parentAssetId = await ensureFolderChain(dirPath, isBackup);
          const sizeBytes = Math.max(0, Number(obj.sizeBytes ?? 0));
          scannedBytes += sizeBytes;

          const fileAssetId = `hasset_obj_${shortDeterministicHash(
            `${params.driveId}:${resource.providerResourceId}:${cleanKey}`
          )}`;
          const checksum = obj.sha256 || (await computeSha256Hex(`${resource.providerResourceId}:${cleanKey}:${obj.revision || sizeBytes}`));

          if (!params.dryRun) {
            await this.assetBridge.upsertDiscoveredLogicalAsset({
              driveId: params.driveId,
              ownerSubject: params.ownerSubject,
              assetId: fileAssetId,
              assetKind: 'file',
              parentAssetId,
              category: 'bucket',
              name: fileName,
              logicalPath: `/${normalizeDeterministicLogicalPath(resource.targetNamespace)}/${normalizeDeterministicLogicalPath(cleanKey)}`,
              mimeType: obj.mimeType || 'application/octet-stream',
              sizeBytes,
              sha256Checksum: checksum,
              primaryShardId: resource.linkedShardId,
              primaryObjectKey: cleanKey,
              sourceProviderResourceId: resource.providerResourceId,
              sourceLocator: `${resource.provider}:${resource.accountAlias}:${resource.targetNamespace}/${cleanKey}`,
              sourceRevision: obj.revision ?? null,
              isBackupCopy: isBackup,
              intraDriveEligible: false,
              metadata: {
                ...(obj.metadata || {}),
                provider: resource.provider,
                accountAlias: resource.accountAlias,
                bucketName: resource.resourceName,
                objectKey: cleanKey,
                lastModifiedAt: obj.lastModifiedAt ?? null,
              },
            });
          }
          filesReconciled += 1;
        }

        itemsScanned += page.items.length;
        if (!page.nextCursorToken) {
          completed = true;
          cursorToken = null;
          break;
        }
        cursorToken = page.nextCursorToken;
      } catch (err: any) {
        const rawCode = String(err?.code || '');
        const rawMsg = err instanceof Error ? err.message : String(err);
        if (
          cursorToken !== null &&
          (rawCode.toUpperCase().includes('CURSOR') || rawMsg.toLowerCase().includes('cursor expired'))
        ) {
          cursorToken = null;
          pageIndex = 0;
          itemsScanned = 0;
          cursorExpiredRecovered = true;
          continue;
        }

        const classified = classifyProviderInventoryFailure(
          Number(err?.statusCode || err?.status || 0),
          rawCode,
          rawMsg
        );
        if (!params.dryRun) {
          await this.store.upsertInventoryCursor({
            cursorId:
              cursor?.cursorId ||
              `hcur_${shortDeterministicHash(`${params.driveId}:${resource.providerResourceId}:${cursorKind}`)}`,
            driveId: params.driveId,
            ownerSubject: params.ownerSubject,
            provider: resource.provider,
            accountAlias: resource.accountAlias,
            resourceScope: resource.providerResourceId,
            cursorKind,
            cursorToken,
            pageIndex,
            itemsScanned,
            providerTotalHint,
            status: 'error',
            lastErrorCode: classified.errorCode,
            lastErrorDetail: rawMsg.slice(0, 300),
            startedAt: cursor?.startedAt || nowIso,
            completedAt: null,
            updatedAt: nowIso,
          });
        }
        return {
          resourceRecordId: resource.resourceRecordId,
          targetNamespace: resource.targetNamespace,
          foldersCreated,
          filesReconciled,
          excludedBackupCopies,
          pagesScanned,
          completed: false,
          cursorExpiredRecovered,
          providerTotalHint,
          errorCode: classified.errorCode,
          errorDetail: rawMsg.slice(0, 300),
        };
      }
    }

    if (!params.dryRun) {
      await this.store.upsertInventoryCursor({
        cursorId:
          cursor?.cursorId ||
          `hcur_${shortDeterministicHash(`${params.driveId}:${resource.providerResourceId}:${cursorKind}`)}`,
        driveId: params.driveId,
        ownerSubject: params.ownerSubject,
        provider: resource.provider,
        accountAlias: resource.accountAlias,
        resourceScope: resource.providerResourceId,
        cursorKind,
        cursorToken: completed ? null : cursorToken,
        pageIndex: completed ? 0 : pageIndex,
        itemsScanned,
        providerTotalHint,
        status: completed ? 'completed' : 'in_progress',
        lastErrorCode: null,
        lastErrorDetail: null,
        startedAt: cursor?.startedAt || nowIso,
        completedAt: completed ? nowIso : null,
        updatedAt: nowIso,
      });

      await this.store.upsertProviderResource({
        ...resource,
        objectCount: completed ? itemsScanned : Math.max(resource.objectCount, itemsScanned),
        totalBytes: completed ? scannedBytes : Math.max(resource.totalBytes, scannedBytes),
        lastScannedAt: nowIso,
        updatedAt: nowIso,
      });
    }

    return {
      resourceRecordId: resource.resourceRecordId,
      targetNamespace: resource.targetNamespace,
      foldersCreated,
      filesReconciled,
      excludedBackupCopies,
      pagesScanned,
      completed,
      cursorExpiredRecovered,
      providerTotalHint,
      errorCode: null,
      errorDetail: null,
    };
  }
}
