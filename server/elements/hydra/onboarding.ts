/**
 * Hydra Automatic Provider Onboarding, Multi-Mirror Lane Manager & Backfill Engine.
 *
 * Implements the complete provider-neutral lifecycle:
 *   1. Idempotent Vault account lifecycle events (add / update / enable / disable / revoke).
 *   2. Real provider resource discovery via live adapters (never infers resource from alias).
 *   3. Durable owner-scoped routing policy resolution across N independent mirror lanes
 *      (primary, mirror_1, mirror_2, mirror_3, ...) with cross-lane failure-domain validation.
 *   4. Live connectivity, permission, and capacity probing before marking a shard usable.
 *   5. Automatic shard provisioning/updating and bounded backfill of existing assets.
 *   6. Multi-lane replication, independent verification, tombstone propagation, and safe restore
 *      preserving `Copy -> verify -> persist -> safe retire` and `LAST_VERIFIED_BACKUP_GUARD`.
 */

import {
  assertNoHydraCredentials,
  evaluateMultiLaneFailureDomainDiversity,
  evaluateMultiLaneProtectionStatus,
  getHydraLiveAdapterCapability,
  getHydraProviderMeta,
  HYDRA_DEFAULT_LANES,
  HYDRA_DEFAULT_ROUTING_POLICIES,
  isHydraLiveAdapterSupported,
  isHydraMirrorLaneKey,
  laneKeyToLegacyRole,
  mapVaultProviderToHydraProviders,
  normalizeHydraLaneKey,
  normalizeHydraProvider,
  parseHydraLaneIndex,
  resolveProviderFamily,
  resolveRoutingPolicyLaneForProvider,
  resolveShardFailureDomainKey,
  type HydraAssetLanePlacementRecord,
  type HydraCategory,
  type HydraLaneKey,
  type HydraLaneRecord,
  type HydraMultiLaneDiversityReport,
  type HydraOnboardingBlockReason,
  type HydraOnboardingEventRecord,
  type HydraRoutingPolicyRecord,
  type HydraShardRecord,
} from '../../../shared/elements/hydra/contract.mjs';
import {
  HydraAdapterError,
  type HydraAdapterRegistry,
  type HydraDiscoverableAdapter,
  type HydraDiscoveredResource,
} from './adapters.ts';
import type { HydraAssetRecord, HydraConnectedAccountOption, HydraDriveRecord } from './service.ts';

export interface HydraMultiLaneStore {
  listLanes(driveId: string): Promise<HydraLaneRecord[]>;
  saveLane(lane: HydraLaneRecord): Promise<HydraLaneRecord>;
  listRoutingPolicies(driveId: string): Promise<HydraRoutingPolicyRecord[]>;
  saveRoutingPolicy(policy: HydraRoutingPolicyRecord): Promise<HydraRoutingPolicyRecord>;
  listLanePlacements(driveId: string, filter?: { assetId?: string; laneKey?: string }): Promise<HydraAssetLanePlacementRecord[]>;
  saveLanePlacement(placement: HydraAssetLanePlacementRecord): Promise<HydraAssetLanePlacementRecord>;
  listOnboardingEvents(driveId: string, limit?: number): Promise<HydraOnboardingEventRecord[]>;
  getOnboardingEventByIdempotencyKey(driveId: string, idempotencyKey: string): Promise<HydraOnboardingEventRecord | null>;
  saveOnboardingEvent(event: HydraOnboardingEventRecord): Promise<HydraOnboardingEventRecord>;
}

export class InMemoryHydraMultiLaneStore implements HydraMultiLaneStore {
  private readonly lanes = new Map<string, HydraLaneRecord>();
  private readonly policies = new Map<string, HydraRoutingPolicyRecord>();
  private readonly placements = new Map<string, HydraAssetLanePlacementRecord>();
  private readonly events = new Map<string, HydraOnboardingEventRecord>();

  async listLanes(driveId: string): Promise<HydraLaneRecord[]> {
    return Array.from(this.lanes.values())
      .filter((l) => l.driveId === driveId)
      .sort((a, b) => a.laneIndex - b.laneIndex || a.laneKey.localeCompare(b.laneKey));
  }

  async saveLane(lane: HydraLaneRecord): Promise<HydraLaneRecord> {
    this.lanes.set(`${lane.driveId}::${lane.laneKey}`, { ...lane });
    return { ...lane };
  }

  async listRoutingPolicies(driveId: string): Promise<HydraRoutingPolicyRecord[]> {
    return Array.from(this.policies.values())
      .filter((p) => p.driveId === driveId)
      .sort((a, b) => a.priority - b.priority || a.category.localeCompare(b.category) || a.laneKey.localeCompare(b.laneKey));
  }

  async saveRoutingPolicy(policy: HydraRoutingPolicyRecord): Promise<HydraRoutingPolicyRecord> {
    this.policies.set(`${policy.driveId}::${policy.category}::${policy.laneKey}`, { ...policy });
    return { ...policy };
  }

  async listLanePlacements(driveId: string, filter?: { assetId?: string; laneKey?: string }): Promise<HydraAssetLanePlacementRecord[]> {
    return Array.from(this.placements.values()).filter((p) => {
      if (p.driveId !== driveId) return false;
      if (filter?.assetId && p.assetId !== filter.assetId) return false;
      if (filter?.laneKey && p.laneKey !== filter.laneKey) return false;
      return true;
    });
  }

  async saveLanePlacement(placement: HydraAssetLanePlacementRecord): Promise<HydraAssetLanePlacementRecord> {
    this.placements.set(`${placement.driveId}::${placement.assetId}::${placement.laneKey}`, { ...placement });
    return { ...placement };
  }

  async listOnboardingEvents(driveId: string, limit = 50): Promise<HydraOnboardingEventRecord[]> {
    return Array.from(this.events.values())
      .filter((e) => e.driveId === driveId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async getOnboardingEventByIdempotencyKey(driveId: string, idempotencyKey: string): Promise<HydraOnboardingEventRecord | null> {
    return this.events.get(`${driveId}::${idempotencyKey}`) || null;
  }

  async saveOnboardingEvent(event: HydraOnboardingEventRecord): Promise<HydraOnboardingEventRecord> {
    this.events.set(`${event.driveId}::${event.idempotencyKey}`, { ...event });
    return { ...event };
  }
}

export class SupabaseHydraMultiLaneStore implements HydraMultiLaneStore {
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
      throw new Error(`Supabase multi-lane persistence error on ${table} (HTTP ${resp.status}).`);
    }
    if (resp.status === 204) return [] as unknown as T;
    return (await resp.json()) as T;
  }

  private static mapLane(r: Record<string, any>): HydraLaneRecord {
    return {
      laneId: String(r.lane_id),
      driveId: String(r.drive_id),
      ownerSubject: String(r.owner_subject),
      laneKey: normalizeHydraLaneKey(r.lane_key) as HydraLaneKey,
      laneRole: r.lane_role === 'primary' ? 'primary' : 'mirror',
      laneIndex: Number(r.lane_index ?? 0),
      label: String(r.label || r.lane_key),
      required: Boolean(r.required),
      enabled: Boolean(r.enabled),
      minVerifiedCopies: Number(r.min_verified_copies ?? 1),
      failureDomainPolicy: (r.failure_domain_policy && typeof r.failure_domain_policy === 'object')
        ? r.failure_domain_policy
        : { requireProviderIndependence: true, requireDistinctWorker: true },
      healthStatus: r.health_status || 'unknown',
      lastVerifiedAt: r.last_verified_at ?? null,
      metadata: (r.metadata && typeof r.metadata === 'object') ? r.metadata : {},
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private static mapPolicy(r: Record<string, any>): HydraRoutingPolicyRecord {
    return {
      policyId: String(r.policy_id),
      driveId: String(r.drive_id),
      ownerSubject: String(r.owner_subject),
      category: r.category as HydraCategory,
      laneKey: normalizeHydraLaneKey(r.lane_key) as HydraLaneKey,
      preferredProviders: Array.isArray(r.preferred_providers) ? r.preferred_providers : [],
      allowedProviders: Array.isArray(r.allowed_providers) ? r.allowed_providers : [],
      requiredReplicaCoverage: Number(r.required_replica_coverage ?? 1),
      requireProviderIndependence: Boolean(r.require_provider_independence),
      requireDistinctFailureDomain: Boolean(r.require_distinct_failure_domain),
      autoOnboard: Boolean(r.auto_onboard),
      autoBackfill: Boolean(r.auto_backfill),
      priority: Number(r.priority ?? 100),
      metadata: (r.metadata && typeof r.metadata === 'object') ? r.metadata : {},
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private static mapPlacement(r: Record<string, any>): HydraAssetLanePlacementRecord {
    return {
      placementId: String(r.placement_id),
      driveId: String(r.drive_id),
      assetId: String(r.asset_id),
      ownerSubject: String(r.owner_subject),
      laneKey: normalizeHydraLaneKey(r.lane_key) as HydraLaneKey,
      desiredShardId: r.desired_shard_id ?? null,
      observedShardId: r.observed_shard_id ?? null,
      observedObjectKey: r.observed_object_key ?? null,
      observedSha256: r.observed_sha256 ?? null,
      observedSizeBytes: r.observed_size_bytes !== null && r.observed_size_bytes !== undefined ? Number(r.observed_size_bytes) : null,
      verifiedAt: r.verified_at ?? null,
      placementState: r.placement_state || 'unprotected',
      migrationTargetShardId: r.migration_target_shard_id ?? null,
      migrationTargetObjectKey: r.migration_target_object_key ?? null,
      retryCount: Number(r.retry_count ?? 0),
      lastErrorCode: r.last_error_code ?? null,
      lastErrorMessage: r.last_error_message ?? null,
      nextRetryAt: r.next_retry_at ?? null,
      checkpoint: (r.checkpoint && typeof r.checkpoint === 'object') ? r.checkpoint : {},
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private static mapEvent(r: Record<string, any>): HydraOnboardingEventRecord {
    return {
      eventId: String(r.event_id),
      driveId: String(r.drive_id),
      ownerSubject: String(r.owner_subject),
      idempotencyKey: String(r.idempotency_key),
      eventType: r.event_type,
      provider: String(r.provider),
      accountAlias: String(r.account_alias),
      providerAccountId: r.provider_account_id ?? null,
      status: r.status || 'pending',
      reasonCode: r.reason_code ?? null,
      reasonDetail: r.reason_detail ?? null,
      discoveredResources: Array.isArray(r.discovered_resources) ? r.discovered_resources : [],
      assignedLaneKey: r.assigned_lane_key ? (normalizeHydraLaneKey(r.assigned_lane_key) as HydraLaneKey) : null,
      provisionedShardId: r.provisioned_shard_id ?? null,
      attemptCount: Number(r.attempt_count ?? 0),
      nextRetryAt: r.next_retry_at ?? null,
      leaseId: r.lease_id ?? null,
      leaseExpiresAt: r.lease_expires_at ?? null,
      checkpoint: (r.checkpoint && typeof r.checkpoint === 'object') ? r.checkpoint : {},
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      completedAt: r.completed_at ?? null,
    };
  }

  async listLanes(driveId: string): Promise<HydraLaneRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_lanes', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=lane_index.asc,lane_key.asc`,
    });
    return rows.map(SupabaseHydraMultiLaneStore.mapLane);
  }

  async saveLane(lane: HydraLaneRecord): Promise<HydraLaneRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_lanes', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      query: 'on_conflict=drive_id,lane_key',
      body: {
        lane_id: lane.laneId,
        drive_id: lane.driveId,
        owner_subject: lane.ownerSubject,
        lane_key: lane.laneKey,
        lane_role: lane.laneRole,
        lane_index: lane.laneIndex,
        label: lane.label,
        required: lane.required,
        enabled: lane.enabled,
        min_verified_copies: lane.minVerifiedCopies,
        failure_domain_policy: lane.failureDomainPolicy,
        health_status: lane.healthStatus,
        last_verified_at: lane.lastVerifiedAt,
        metadata: lane.metadata,
        created_at: lane.createdAt,
        updated_at: lane.updatedAt,
      },
    });
    return rows[0] ? SupabaseHydraMultiLaneStore.mapLane(rows[0]) : lane;
  }

  async listRoutingPolicies(driveId: string): Promise<HydraRoutingPolicyRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_routing_policies', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=priority.asc,category.asc,lane_key.asc`,
    });
    return rows.map(SupabaseHydraMultiLaneStore.mapPolicy);
  }

  async saveRoutingPolicy(policy: HydraRoutingPolicyRecord): Promise<HydraRoutingPolicyRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_routing_policies', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      query: 'on_conflict=drive_id,category,lane_key',
      body: {
        policy_id: policy.policyId,
        drive_id: policy.driveId,
        owner_subject: policy.ownerSubject,
        category: policy.category,
        lane_key: policy.laneKey,
        preferred_providers: policy.preferredProviders,
        allowed_providers: policy.allowedProviders,
        required_replica_coverage: policy.requiredReplicaCoverage,
        require_provider_independence: policy.requireProviderIndependence,
        require_distinct_failure_domain: policy.requireDistinctFailureDomain,
        auto_onboard: policy.autoOnboard,
        auto_backfill: policy.autoBackfill,
        priority: policy.priority,
        metadata: policy.metadata,
        created_at: policy.createdAt,
        updated_at: policy.updatedAt,
      },
    });
    return rows[0] ? SupabaseHydraMultiLaneStore.mapPolicy(rows[0]) : policy;
  }

  async listLanePlacements(driveId: string, filter?: { assetId?: string; laneKey?: string }): Promise<HydraAssetLanePlacementRecord[]> {
    let query = `drive_id=eq.${encodeURIComponent(driveId)}&order=updated_at.desc`;
    if (filter?.assetId) query += `&asset_id=eq.${encodeURIComponent(filter.assetId)}`;
    if (filter?.laneKey) query += `&lane_key=eq.${encodeURIComponent(filter.laneKey)}`;
    const rows = await this.request<Record<string, any>[]>('hydra_asset_lane_placements', { query });
    return rows.map(SupabaseHydraMultiLaneStore.mapPlacement);
  }

  async saveLanePlacement(placement: HydraAssetLanePlacementRecord): Promise<HydraAssetLanePlacementRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_asset_lane_placements', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      query: 'on_conflict=drive_id,asset_id,lane_key',
      body: {
        placement_id: placement.placementId,
        drive_id: placement.driveId,
        asset_id: placement.assetId,
        owner_subject: placement.ownerSubject,
        lane_key: placement.laneKey,
        desired_shard_id: placement.desiredShardId,
        observed_shard_id: placement.observedShardId,
        observed_object_key: placement.observedObjectKey,
        observed_sha256: placement.observedSha256,
        observed_size_bytes: placement.observedSizeBytes,
        verified_at: placement.verifiedAt,
        placement_state: placement.placementState,
        migration_target_shard_id: placement.migrationTargetShardId,
        migration_target_object_key: placement.migrationTargetObjectKey,
        retry_count: placement.retryCount,
        last_error_code: placement.lastErrorCode,
        last_error_message: placement.lastErrorMessage,
        next_retry_at: placement.nextRetryAt,
        checkpoint: placement.checkpoint,
        created_at: placement.createdAt,
        updated_at: placement.updatedAt,
      },
    });
    return rows[0] ? SupabaseHydraMultiLaneStore.mapPlacement(rows[0]) : placement;
  }

  async listOnboardingEvents(driveId: string, limit = 50): Promise<HydraOnboardingEventRecord[]> {
    const rows = await this.request<Record<string, any>[]>('hydra_onboarding_events', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&order=created_at.desc&limit=${Math.max(1, Math.min(200, Math.floor(limit)))}`,
    });
    return rows.map(SupabaseHydraMultiLaneStore.mapEvent);
  }

  async getOnboardingEventByIdempotencyKey(driveId: string, idempotencyKey: string): Promise<HydraOnboardingEventRecord | null> {
    const rows = await this.request<Record<string, any>[]>('hydra_onboarding_events', {
      query: `drive_id=eq.${encodeURIComponent(driveId)}&idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&limit=1`,
    });
    return rows[0] ? SupabaseHydraMultiLaneStore.mapEvent(rows[0]) : null;
  }

  async saveOnboardingEvent(event: HydraOnboardingEventRecord): Promise<HydraOnboardingEventRecord> {
    const rows = await this.request<Record<string, any>[]>('hydra_onboarding_events', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      query: 'on_conflict=drive_id,idempotency_key',
      body: {
        event_id: event.eventId,
        drive_id: event.driveId,
        owner_subject: event.ownerSubject,
        idempotency_key: event.idempotencyKey,
        event_type: event.eventType,
        provider: event.provider,
        account_alias: event.accountAlias,
        provider_account_id: event.providerAccountId,
        status: event.status,
        reason_code: event.reasonCode,
        reason_detail: event.reasonDetail,
        discovered_resources: event.discoveredResources,
        assigned_lane_key: event.assignedLaneKey,
        provisioned_shard_id: event.provisionedShardId,
        attempt_count: event.attemptCount,
        next_retry_at: event.nextRetryAt,
        lease_id: event.leaseId,
        lease_expires_at: event.leaseExpiresAt,
        checkpoint: event.checkpoint,
        created_at: event.createdAt,
        updated_at: event.updatedAt,
        completed_at: event.completedAt,
      },
    });
    return rows[0] ? SupabaseHydraMultiLaneStore.mapEvent(rows[0]) : event;
  }
}

export interface HydraUnusableAccountDiagnostic {
  provider: string;
  category: HydraCategory;
  accountAlias: string;
  label: string;
  status: 'blocked' | 'awaiting_selection' | 'revoked' | 'disabled';
  reasonCode: HydraOnboardingBlockReason | string;
  reasonDetail: string;
  adapterSupported: boolean;
  discoveredResources: HydraDiscoveredResource[];
}

export interface HydraLaneTileSummary {
  laneId: string;
  laneKey: HydraLaneKey;
  laneRole: 'primary' | 'mirror';
  laneIndex: number;
  label: string;
  required: boolean;
  enabled: boolean;
  healthStatus: 'healthy' | 'degraded' | 'unconfigured' | 'blocked' | 'offline' | 'unknown';
  protectionStatus: 'protected' | 'degraded' | 'unconfigured' | 'pending';
  shardCount: number;
  healthyShardCount: number;
  adapterSupportedCount: number;
  capacityTotalBytes: number | null;
  capacityUsedBytes: number | null;
  capacityAvailableBytes: number | null;
  utilizationPercent: number | null;
  lastVerifiedAt: string | null;
  verifiedAssetsCount: number;
  pendingReplicationCount: number;
  failedOperationsCount: number;
  failureDomains: string[];
  shards: HydraShardRecord[];
}

export interface HydraAccountLifecycleEventInput {
  eventType: HydraOnboardingEventRecord['eventType'];
  provider: string;
  accountAlias: string;
  providerAccountId?: string | null;
  idempotencyKey?: string;
  preferredResourceNamespace?: string | null;
  preferredLaneKey?: HydraLaneKey | null;
  workerId?: string | null;
  metadata?: Record<string, unknown>;
  dryRun?: boolean;
  autoBackfill?: boolean;
}

export interface HydraOnboardingResult {
  event: HydraOnboardingEventRecord;
  deduplicated: boolean;
  shard: HydraShardRecord | null;
  backfillSummary?: {
    laneKey: HydraLaneKey;
    scanned: number;
    backfilled: number;
    verified: number;
    failed: number;
  } | null;
}

export interface HydraOnboardingHost {
  ensureDrive(ownerSubject: string): Promise<{ drive: HydraDriveRecord }>;
  listShards(driveId: string): Promise<HydraShardRecord[]>;
  saveShard(shard: HydraShardRecord): Promise<HydraShardRecord>;
  listAssets(driveId: string): Promise<HydraAssetRecord[]>;
  saveAsset(asset: HydraAssetRecord): Promise<HydraAssetRecord>;
  upsertShard(ownerSubject: string, input: Record<string, unknown>): Promise<{ shard: HydraShardRecord }>;
  discoverAccounts(): Promise<HydraConnectedAccountOption[]>;
  adapters: HydraAdapterRegistry;
  nowFn(): Date;
}

function makeOnboardingId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function mapAdapterErrorToBlockReason(err: unknown): { reasonCode: HydraOnboardingBlockReason; reasonDetail: string } {
  const code = err instanceof HydraAdapterError ? err.code : '';
  const msg = err instanceof Error ? err.message : String(err || 'Provider error');
  if (code === 'INVALID_CREDENTIALS') return { reasonCode: 'invalid_credentials', reasonDetail: msg };
  if (code === 'INSUFFICIENT_PERMISSION') return { reasonCode: 'insufficient_permission', reasonDetail: msg };
  if (code === 'MISSING_RESOURCE' || code === 'OBJECT_NOT_FOUND') return { reasonCode: 'missing_resource', reasonDetail: msg };
  if (code === 'UNSUPPORTED_ADAPTER') return { reasonCode: 'unsupported_adapter', reasonDetail: msg };
  if (code === 'INSUFFICIENT_CAPACITY') return { reasonCode: 'insufficient_capacity', reasonDetail: msg };
  return { reasonCode: 'provider_unavailable', reasonDetail: msg };
}

function parseProbeDetailToReason(detail?: string): HydraOnboardingBlockReason {
  const d = String(detail || '').toUpperCase();
  if (d.includes('INVALID_CREDENTIALS') || d.includes('401')) return 'invalid_credentials';
  if (d.includes('INSUFFICIENT_PERMISSION') || d.includes('403')) return 'insufficient_permission';
  if (d.includes('MISSING_RESOURCE') || d.includes('404')) return 'missing_resource';
  if (d.includes('UNSUPPORTED_ADAPTER')) return 'unsupported_adapter';
  if (d.includes('INSUFFICIENT_CAPACITY')) return 'insufficient_capacity';
  return 'provider_unavailable';
}

export class HydraMultiLaneOnboardingEngine {
  readonly store: HydraMultiLaneStore;
  private readonly host: HydraOnboardingHost;

  constructor(host: HydraOnboardingHost, store: HydraMultiLaneStore = new InMemoryHydraMultiLaneStore()) {
    this.host = host;
    this.store = store;
  }

  private nowIso(): string {
    return this.host.nowFn().toISOString();
  }

  async ensureDefaultLanesAndPolicies(ownerSubject: string, driveId: string): Promise<{
    lanes: HydraLaneRecord[];
    policies: HydraRoutingPolicyRecord[];
  }> {
    let lanes = await this.store.listLanes(driveId);
    const now = this.nowIso();
    if (lanes.length === 0) {
      for (const def of HYDRA_DEFAULT_LANES) {
        await this.store.saveLane({
          laneId: `hlane_${driveId}_${def.laneKey}`,
          driveId,
          ownerSubject,
          laneKey: def.laneKey,
          laneRole: def.laneRole,
          laneIndex: def.laneIndex,
          label: def.label,
          required: def.required,
          enabled: def.enabled,
          minVerifiedCopies: def.minVerifiedCopies,
          failureDomainPolicy: { ...def.failureDomainPolicy },
          healthStatus: 'unconfigured',
          lastVerifiedAt: null,
          metadata: {},
          createdAt: now,
          updatedAt: now,
        });
      }
      lanes = await this.store.listLanes(driveId);
    }

    let policies = await this.store.listRoutingPolicies(driveId);
    if (policies.length === 0) {
      for (const def of HYDRA_DEFAULT_ROUTING_POLICIES) {
        await this.store.saveRoutingPolicy({
          policyId: `hpol_${driveId}_${def.category}_${def.laneKey}`,
          driveId,
          ownerSubject,
          category: def.category,
          laneKey: def.laneKey,
          preferredProviders: [...def.preferredProviders],
          allowedProviders: [...def.allowedProviders],
          requiredReplicaCoverage: def.requiredReplicaCoverage,
          requireProviderIndependence: def.requireProviderIndependence,
          requireDistinctFailureDomain: def.requireDistinctFailureDomain,
          autoOnboard: def.autoOnboard,
          autoBackfill: def.autoBackfill,
          priority: def.priority,
          metadata: {},
          createdAt: now,
          updatedAt: now,
        });
      }
      policies = await this.store.listRoutingPolicies(driveId);
    }

    return { lanes, policies };
  }

  async upsertLane(
    ownerSubject: string,
    input: {
      laneKey: string;
      label?: string;
      required?: boolean;
      enabled?: boolean;
      minVerifiedCopies?: number;
      failureDomainPolicy?: { requireProviderIndependence?: boolean; requireDistinctWorker?: boolean };
      metadata?: Record<string, unknown>;
    }
  ): Promise<HydraLaneRecord> {
    assertNoHydraCredentials(input, 'Hydra lane');
    const { drive } = await this.host.ensureDrive(ownerSubject);
    await this.ensureDefaultLanesAndPolicies(ownerSubject, drive.driveId);
    const laneKey = normalizeHydraLaneKey(input.laneKey);
    const existing = (await this.store.listLanes(drive.driveId)).find((l) => l.laneKey === laneKey);
    const now = this.nowIso();
    const laneIndex = parseHydraLaneIndex(laneKey);
    const lane: HydraLaneRecord = {
      laneId: existing?.laneId || `hlane_${drive.driveId}_${laneKey}`,
      driveId: drive.driveId,
      ownerSubject,
      laneKey,
      laneRole: laneKey === 'primary' ? 'primary' : 'mirror',
      laneIndex,
      label: input.label?.trim() || existing?.label || (laneKey === 'primary' ? 'Primary Hydrive' : `Mirror ${laneIndex}`),
      required: laneKey === 'primary' ? true : (input.required ?? existing?.required ?? false),
      enabled: laneKey === 'primary' ? true : (input.enabled ?? existing?.enabled ?? true),
      minVerifiedCopies: Math.max(1, Number(input.minVerifiedCopies ?? existing?.minVerifiedCopies ?? 1)),
      failureDomainPolicy: {
        requireProviderIndependence: true,
        requireDistinctWorker: true,
        ...(existing?.failureDomainPolicy || {}),
        ...(input.failureDomainPolicy || {}),
      },
      healthStatus: existing?.healthStatus || 'unconfigured',
      lastVerifiedAt: existing?.lastVerifiedAt || null,
      metadata: { ...(existing?.metadata || {}), ...(input.metadata || {}) },
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    return this.store.saveLane(lane);
  }

  async upsertRoutingPolicy(
    ownerSubject: string,
    input: {
      category: HydraCategory;
      laneKey: string;
      preferredProviders: string[];
      allowedProviders?: string[];
      requiredReplicaCoverage?: number;
      requireProviderIndependence?: boolean;
      requireDistinctFailureDomain?: boolean;
      autoOnboard?: boolean;
      autoBackfill?: boolean;
      priority?: number;
    }
  ): Promise<HydraRoutingPolicyRecord> {
    assertNoHydraCredentials(input, 'Hydra routing policy');
    const { drive } = await this.host.ensureDrive(ownerSubject);
    await this.ensureDefaultLanesAndPolicies(ownerSubject, drive.driveId);
    const laneKey = normalizeHydraLaneKey(input.laneKey);
    // Ensure the target lane exists when creating policy for Mirror 3+
    const lanes = await this.store.listLanes(drive.driveId);
    if (!lanes.some((l) => l.laneKey === laneKey)) {
      await this.upsertLane(ownerSubject, { laneKey });
    }
    const existing = (await this.store.listRoutingPolicies(drive.driveId)).find(
      (p) => p.category === input.category && p.laneKey === laneKey
    );
    const preferred = input.preferredProviders.map((p) => normalizeHydraProvider(p, input.category));
    const allowed = Array.from(
      new Set([...preferred, ...(input.allowedProviders || []).map((p) => normalizeHydraProvider(p, input.category))])
    );
    const now = this.nowIso();
    const policy: HydraRoutingPolicyRecord = {
      policyId: existing?.policyId || `hpol_${drive.driveId}_${input.category}_${laneKey}`,
      driveId: drive.driveId,
      ownerSubject,
      category: input.category,
      laneKey,
      preferredProviders: preferred,
      allowedProviders: allowed,
      requiredReplicaCoverage: Math.max(0, Number(input.requiredReplicaCoverage ?? existing?.requiredReplicaCoverage ?? 1)),
      requireProviderIndependence: input.requireProviderIndependence ?? existing?.requireProviderIndependence ?? true,
      requireDistinctFailureDomain: input.requireDistinctFailureDomain ?? existing?.requireDistinctFailureDomain ?? true,
      autoOnboard: input.autoOnboard ?? existing?.autoOnboard ?? true,
      autoBackfill: input.autoBackfill ?? existing?.autoBackfill ?? true,
      priority: Number(input.priority ?? existing?.priority ?? (parseHydraLaneIndex(laneKey) + 1) * 10),
      metadata: existing?.metadata || {},
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    return this.store.saveRoutingPolicy(policy);
  }

  /**
   * Core provider-neutral onboarding pipeline triggered by Vault account lifecycle events
   * or periodic/manual reconciliation.
   */
  async handleAccountLifecycleEvent(
    ownerSubject: string,
    input: HydraAccountLifecycleEventInput
  ): Promise<HydraOnboardingResult> {
    assertNoHydraCredentials(input, 'Hydra onboarding event');
    const { drive } = await this.host.ensureDrive(ownerSubject);
    const { lanes, policies } = await this.ensureDefaultLanesAndPolicies(ownerSubject, drive.driveId);

    const mapped = mapVaultProviderToHydraProviders(input.provider);
    const resolvedProvider =
      mapped.length > 0 ? mapped[0].provider : normalizeHydraProvider(input.provider);
    const meta = getHydraProviderMeta(resolvedProvider);
    const alias = String(input.accountAlias || '').trim();
    const now = this.nowIso();

    const idempotencyKey =
      input.idempotencyKey?.trim() ||
      `${input.eventType}:${resolvedProvider}:${alias}:${input.preferredResourceNamespace || 'auto'}`;

    // Idempotency check: repeated events with the same key must not create duplicate shards
    if (!input.dryRun) {
      const prior = await this.store.getOnboardingEventByIdempotencyKey(drive.driveId, idempotencyKey);
      if (prior && (prior.status === 'completed' || prior.status === 'skipped')) {
        const shards = await this.host.listShards(drive.driveId);
        const existingShard = prior.provisionedShardId
          ? shards.find((s) => s.shardId === prior.provisionedShardId) || null
          : null;
        return { event: prior, deduplicated: true, shard: existingShard, backfillSummary: null };
      }
    }

    const baseEvent: HydraOnboardingEventRecord = {
      eventId: makeOnboardingId('honb'),
      driveId: drive.driveId,
      ownerSubject,
      idempotencyKey,
      eventType: input.eventType,
      provider: resolvedProvider,
      accountAlias: alias,
      providerAccountId: input.providerAccountId ?? null,
      status: 'processing',
      reasonCode: null,
      reasonDetail: null,
      discoveredResources: [],
      assignedLaneKey: null,
      provisionedShardId: null,
      attemptCount: 1,
      nextRetryAt: null,
      leaseId: null,
      leaseExpiresAt: null,
      checkpoint: {},
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };

    const persistEvent = async (ev: HydraOnboardingEventRecord): Promise<HydraOnboardingEventRecord> => {
      if (input.dryRun) return ev;
      return this.store.saveOnboardingEvent(ev);
    };

    // Handle account_revoked or account_disabled safely (preserving last-verified-backup guard)
    if (input.eventType === 'account_revoked' || input.eventType === 'account_disabled') {
      const shards = await this.host.listShards(drive.driveId);
      const matchingShards = shards.filter(
        (s) => s.provider === resolvedProvider && (s.accountAlias || '').toLowerCase() === alias.toLowerCase()
      );
      let affectedShard: HydraShardRecord | null = null;
      if (!input.dryRun) {
        for (const s of matchingShards) {
          const updated: HydraShardRecord = {
            ...s,
            enabled: false,
            writable: false,
            healthStatus: 'offline',
            onboardingStatus: input.eventType === 'account_revoked' ? 'revoked' : 'blocked',
            onboardingReason:
              input.eventType === 'account_revoked'
                ? 'Vault account revoked; shard disabled without destroying last verified copies.'
                : 'Vault account disabled.',
            updatedAt: this.nowIso(),
          };
          affectedShard = await this.host.saveShard(updated);
        }
      }
      const ev = await persistEvent({
        ...baseEvent,
        status: 'completed',
        reasonCode: input.eventType === 'account_revoked' ? 'account_revoked' : 'account_disabled',
        reasonDetail:
          matchingShards.length > 0
            ? `Disabled ${matchingShards.length} shard(s) for ${resolvedProvider}/${alias} safely.`
            : `No active shards found for ${resolvedProvider}/${alias}.`,
        provisionedShardId: affectedShard?.shardId || null,
        completedAt: this.nowIso(),
        updatedAt: this.nowIso(),
      });
      return { event: ev, deduplicated: false, shard: affectedShard, backfillSummary: null };
    }

    // Step 1: Verify provider exists in catalog and has a live adapter implementation
    if (!meta || !isHydraLiveAdapterSupported(resolvedProvider)) {
      const ev = await persistEvent({
        ...baseEvent,
        status: 'blocked',
        reasonCode: 'unsupported_adapter',
        reasonDetail: `Provider "${resolvedProvider}" does not have a live production storage adapter implemented.`,
        completedAt: this.nowIso(),
        updatedAt: this.nowIso(),
      });
      return { event: ev, deduplicated: false, shard: null, backfillSummary: null };
    }

    const adapter = this.host.adapters.get(meta.category) as HydraDiscoverableAdapter;

    // Step 2: Discover actual storage resources via provider API (never infer from alias!)
    let discovered: HydraDiscoveredResource[] = [];
    try {
      if (typeof adapter.discoverResources === 'function') {
        discovered = await adapter.discoverResources(resolvedProvider, alias, {
          metadata: input.metadata,
          workerId: input.workerId,
        });
      }
    } catch (err) {
      const mappedErr = mapAdapterErrorToBlockReason(err);
      const ev = await persistEvent({
        ...baseEvent,
        status: 'blocked',
        reasonCode: mappedErr.reasonCode,
        reasonDetail: mappedErr.reasonDetail,
        completedAt: this.nowIso(),
        updatedAt: this.nowIso(),
      });
      return { event: ev, deduplicated: false, shard: null, backfillSummary: null };
    }

    if (discovered.length === 0) {
      const ev = await persistEvent({
        ...baseEvent,
        status: 'blocked',
        reasonCode: 'missing_resource',
        reasonDetail: `No storage resource (bucket/database/repository/volume) discovered for ${resolvedProvider} account "${alias}".`,
        discoveredResources: [],
        completedAt: this.nowIso(),
        updatedAt: this.nowIso(),
      });
      return { event: ev, deduplicated: false, shard: null, backfillSummary: null };
    }

    // Select discovered resource (auto if 1 or explicitly selected; otherwise expose choices cleanly)
    let selectedResource: HydraDiscoveredResource | null = null;
    if (input.preferredResourceNamespace) {
      selectedResource =
        discovered.find((r) => r.targetNamespace === input.preferredResourceNamespace) || null;
      if (!selectedResource) {
        const ev = await persistEvent({
          ...baseEvent,
          status: 'blocked',
          reasonCode: 'missing_resource',
          reasonDetail: `Requested resource "${input.preferredResourceNamespace}" was not found among discovered resources for ${resolvedProvider}/${alias}.`,
          discoveredResources: discovered,
          completedAt: this.nowIso(),
          updatedAt: this.nowIso(),
        });
        return { event: ev, deduplicated: false, shard: null, backfillSummary: null };
      }
    } else if (discovered.length === 1) {
      selectedResource = discovered[0];
    } else {
      const ev = await persistEvent({
        ...baseEvent,
        status: 'awaiting_selection',
        reasonCode: 'awaiting_resource_selection',
        reasonDetail: `Discovered ${discovered.length} storage resources for ${resolvedProvider}/${alias}; owner selection required.`,
        discoveredResources: discovered,
        completedAt: null,
        updatedAt: this.nowIso(),
      });
      return { event: ev, deduplicated: false, shard: null, backfillSummary: null };
    }

    // Step 3: Resolve target lane from durable owner-scoped routing policy + failure-domain check
    const existingShards = await this.host.listShards(drive.driveId);
    const existingMatchingShard = existingShards.find(
      (s) =>
        s.provider === resolvedProvider &&
        (s.accountAlias || '').toLowerCase() === alias.toLowerCase() &&
        s.targetNamespace === selectedResource!.targetNamespace
    );

    let assignedLaneKey: HydraLaneKey | null = null;
    if (input.preferredLaneKey) {
      assignedLaneKey = normalizeHydraLaneKey(input.preferredLaneKey);
      // Validate cross-lane failure-domain diversity for explicit lane choice
      const fdKey =
        meta.category === 'physical'
          ? `worker:${input.workerId || selectedResource.metadata?.workerId || 'unknown'}`
          : `provider:${resolveProviderFamily(resolvedProvider)}`;
      const conflict = existingShards.find(
        (s) =>
          s.enabled &&
          s.category === meta.category &&
          s.shardId !== existingMatchingShard?.shardId &&
          normalizeHydraLaneKey(s.laneKey, s.role) !== assignedLaneKey &&
          resolveShardFailureDomainKey(s) === fdKey
      );
      if (conflict) {
        const ev = await persistEvent({
          ...baseEvent,
          status: 'blocked',
          reasonCode: 'failure_domain_conflict',
          reasonDetail: `Failure domain "${fdKey}" already occupies lane "${normalizeHydraLaneKey(conflict.laneKey, conflict.role)}".`,
          discoveredResources: discovered,
          completedAt: this.nowIso(),
          updatedAt: this.nowIso(),
        });
        return { event: ev, deduplicated: false, shard: null, backfillSummary: null };
      }
    } else if (existingMatchingShard) {
      assignedLaneKey = normalizeHydraLaneKey(existingMatchingShard.laneKey, existingMatchingShard.role);
    } else {
      const policyMatch = resolveRoutingPolicyLaneForProvider({
        policies,
        lanes,
        category: meta.category,
        provider: resolvedProvider,
        providerFamily: meta.family,
        workerId: input.workerId || (selectedResource.metadata?.workerId as string | undefined) || null,
        existingShards,
      });
      if (!policyMatch.matched || !policyMatch.laneKey) {
        const ev = await persistEvent({
          ...baseEvent,
          status: 'blocked',
          reasonCode: policyMatch.reasonCode || 'no_matching_lane_policy',
          reasonDetail: policyMatch.reasonDetail,
          discoveredResources: discovered,
          completedAt: this.nowIso(),
          updatedAt: this.nowIso(),
        });
        return { event: ev, deduplicated: false, shard: null, backfillSummary: null };
      }
      assignedLaneKey = policyMatch.laneKey;
    }

    // Step 4: Validate live connectivity, permissions & capacity BEFORE marking shard usable
    const legacyRole = laneKeyToLegacyRole(assignedLaneKey, meta.category);
    const workerId =
      meta.category === 'physical'
        ? String(input.workerId || selectedResource.metadata?.workerId || '').trim() || null
        : null;
    const failureDomainKey =
      meta.category === 'physical' ? `worker:${workerId || 'unknown'}` : `provider:${meta.family}`;

    const candidateShard: HydraShardRecord = {
      shardId: existingMatchingShard?.shardId || makeOnboardingId('hshrd'),
      driveId: drive.driveId,
      layoutId: existingMatchingShard?.layoutId || `hlay_${drive.driveId}_${legacyRole}`,
      ownerSubject,
      role: legacyRole,
      laneKey: assignedLaneKey,
      category: meta.category,
      provider: resolvedProvider,
      providerFamily: meta.family,
      accountAlias: meta.requiresAccountAlias ? alias : null,
      providerAccountId: input.providerAccountId ?? existingMatchingShard?.providerAccountId ?? null,
      credentialRef: meta.requiresAccountAlias ? `vault:${resolvedProvider}:${alias}` : null,
      workerId,
      targetNamespace: selectedResource.targetNamespace,
      basePath: existingMatchingShard?.basePath || '',
      enabled: true,
      writable: true,
      healthStatus: 'unknown',
      quotaTotalBytes: selectedResource.quotaTotalBytes ?? existingMatchingShard?.quotaTotalBytes ?? null,
      quotaUsedBytes: selectedResource.quotaUsedBytes ?? existingMatchingShard?.quotaUsedBytes ?? null,
      quotaAvailableBytes: selectedResource.quotaAvailableBytes ?? existingMatchingShard?.quotaAvailableBytes ?? null,
      capacityStatus:
        typeof selectedResource.quotaTotalBytes === 'number' ? 'verified' : 'unknown',
      capacityMeasuredAt: now,
      priority: existingMatchingShard?.priority ?? 100,
      onboardingStatus: 'pending_verification',
      onboardingReason: null,
      adapterSupported: true,
      lastVerifiedAt: null,
      failureDomainKey,
      metadata: {
        ...(existingMatchingShard?.metadata || {}),
        ...(selectedResource.metadata || {}),
        ...(input.metadata || {}),
        laneKey: assignedLaneKey,
        discoveredResourceId: selectedResource.resourceId,
      },
      createdAt: existingMatchingShard?.createdAt || now,
      updatedAt: now,
    };

    const probe = await adapter.probeCapacity(candidateShard);
    if (probe.healthStatus !== 'healthy' || !probe.writable) {
      const reasonCode = parseProbeDetailToReason(probe.detail);
      const ev = await persistEvent({
        ...baseEvent,
        status: 'blocked',
        reasonCode,
        reasonDetail: probe.detail || `Live probe failed for ${resolvedProvider}/${selectedResource.targetNamespace}.`,
        discoveredResources: discovered,
        assignedLaneKey,
        completedAt: this.nowIso(),
        updatedAt: this.nowIso(),
      });
      return { event: ev, deduplicated: false, shard: null, backfillSummary: null };
    }

    if (
      typeof probe.quotaAvailableBytes === 'number' &&
      probe.quotaAvailableBytes <= 0
    ) {
      const ev = await persistEvent({
        ...baseEvent,
        status: 'blocked',
        reasonCode: 'insufficient_capacity',
        reasonDetail: `Discovered resource "${selectedResource.targetNamespace}" reports 0 bytes available capacity.`,
        discoveredResources: discovered,
        assignedLaneKey,
        completedAt: this.nowIso(),
        updatedAt: this.nowIso(),
      });
      return { event: ev, deduplicated: false, shard: null, backfillSummary: null };
    }

    if (input.dryRun) {
      return {
        event: {
          ...baseEvent,
          status: 'completed',
          reasonDetail: `Dry-run preview: would provision ${resolvedProvider}/${selectedResource.targetNamespace} onto lane "${assignedLaneKey}".`,
          discoveredResources: discovered,
          assignedLaneKey,
          provisionedShardId: candidateShard.shardId,
          completedAt: this.nowIso(),
          updatedAt: this.nowIso(),
        },
        deduplicated: false,
        shard: {
          ...candidateShard,
          healthStatus: probe.healthStatus,
          writable: probe.writable,
          onboardingStatus: 'auto_provisioned',
          lastVerifiedAt: probe.measuredAt,
        },
        backfillSummary: null,
      };
    }

    // Step 5: Idempotently provision or update the shard
    const savedShard = await this.host.saveShard({
      ...candidateShard,
      healthStatus: probe.healthStatus,
      writable: probe.writable,
      capacityStatus: probe.capacityStatus,
      quotaTotalBytes: probe.quotaTotalBytes ?? candidateShard.quotaTotalBytes,
      quotaUsedBytes: probe.quotaUsedBytes ?? candidateShard.quotaUsedBytes,
      quotaAvailableBytes: probe.quotaAvailableBytes ?? candidateShard.quotaAvailableBytes,
      capacityMeasuredAt: probe.measuredAt,
      onboardingStatus: 'auto_provisioned',
      onboardingReason: null,
      adapterSupported: true,
      lastVerifiedAt: probe.measuredAt,
      updatedAt: this.nowIso(),
    });

    // Ensure lane exists and mark healthy
    const lane = lanes.find((l) => l.laneKey === assignedLaneKey);
    if (lane) {
      await this.store.saveLane({
        ...lane,
        healthStatus: 'healthy',
        lastVerifiedAt: probe.measuredAt,
        updatedAt: this.nowIso(),
      });
    } else {
      await this.upsertLane(ownerSubject, { laneKey: assignedLaneKey });
    }

    // Step 6: Automatically backfill existing assets when a mirror lane becomes available
    let backfillSummary: HydraOnboardingResult['backfillSummary'] = null;
    if (input.autoBackfill !== false && isHydraMirrorLaneKey(assignedLaneKey)) {
      backfillSummary = await this.backfillLane(ownerSubject, assignedLaneKey, {
        category: meta.category,
        maxBatchSize: 100,
      });
    }

    const completedEvent = await persistEvent({
      ...baseEvent,
      status: 'completed',
      reasonCode: null,
      reasonDetail: `Provisioned ${resolvedProvider}/${savedShard.targetNamespace} on lane "${assignedLaneKey}".`,
      discoveredResources: discovered,
      assignedLaneKey,
      provisionedShardId: savedShard.shardId,
      completedAt: this.nowIso(),
      updatedAt: this.nowIso(),
    });

    return {
      event: completedEvent,
      deduplicated: false,
      shard: savedShard,
      backfillSummary,
    };
  }

  /**
   * Reconciles all connected Vault accounts (or previews without mutating when dryRun=true).
   */
  async reconcileConnectedAccounts(
    ownerSubject: string,
    options: { dryRun?: boolean; autoBackfill?: boolean; accounts?: HydraConnectedAccountOption[] } = {}
  ): Promise<{
    results: HydraOnboardingResult[];
    unusableAccounts: HydraUnusableAccountDiagnostic[];
    lanes: HydraLaneTileSummary[];
    diversity: HydraMultiLaneDiversityReport;
  }> {
    const accounts = options.accounts || (await this.host.discoverAccounts());
    const results: HydraOnboardingResult[] = [];
    for (const acc of accounts) {
      const eventType = acc.healthy === false ? 'account_disabled' : 'manual_reconcile';
      const idempotencyKey = options.dryRun
        ? `preview:${acc.provider}:${acc.accountAlias}`
        : `reconcile:${acc.provider}:${acc.accountAlias}:${this.nowIso().slice(0, 16)}`;
      const res = await this.handleAccountLifecycleEvent(ownerSubject, {
        eventType,
        provider: acc.provider,
        accountAlias: acc.accountAlias,
        idempotencyKey,
        dryRun: options.dryRun,
        autoBackfill: options.autoBackfill,
      });
      results.push(res);
    }
    const { drive } = await this.host.ensureDrive(ownerSubject);
    const snapshot = await this.buildMultiLaneSnapshot(ownerSubject, drive.driveId, accounts);
    return {
      results,
      unusableAccounts: snapshot.unusableAccounts,
      lanes: snapshot.laneTiles,
      diversity: snapshot.diversity,
    };
  }

  /**
   * Replicates an already-written Primary asset across every enabled mirror lane
   * independently, verifying each lane copy and persisting per-lane placements.
   * Never marks the asset `protected` if any required mirror lane is missing or unverified.
   */
  async replicateAssetAcrossLanes(
    ownerSubject: string,
    asset: HydraAssetRecord,
    content: Uint8Array,
    options: { primaryShard: HydraShardRecord }
  ): Promise<{
    placements: HydraAssetLanePlacementRecord[];
    protectionStatus: HydraAssetRecord['protectionStatus'];
    verifiedMirrorLanes: HydraLaneKey[];
    missingRequiredMirrorLanes: HydraLaneKey[];
  }> {
    const { drive } = await this.host.ensureDrive(ownerSubject);
    const { lanes } = await this.ensureDefaultLanesAndPolicies(ownerSubject, drive.driveId);
    const allShards = await this.host.listShards(drive.driveId);
    const adapter = this.host.adapters.get(asset.classificationCategory);
    const now = this.nowIso();

    // Persist primary lane placement
    const primaryPlacement = await this.store.saveLanePlacement({
      placementId: `hplc_${asset.assetId}_primary`,
      driveId: drive.driveId,
      assetId: asset.assetId,
      ownerSubject,
      laneKey: 'primary',
      desiredShardId: options.primaryShard.shardId,
      observedShardId: options.primaryShard.shardId,
      observedObjectKey: asset.primaryObjectKey,
      observedSha256: asset.primaryVerifiedAt ? asset.sha256Checksum : null,
      observedSizeBytes: asset.primaryVerifiedAt ? asset.sizeBytes : null,
      verifiedAt: asset.primaryVerifiedAt,
      placementState: asset.primaryVerifiedAt ? 'aligned' : 'unprotected',
      migrationTargetShardId: null,
      migrationTargetObjectKey: null,
      retryCount: 0,
      lastErrorCode: null,
      lastErrorMessage: null,
      nextRetryAt: null,
      checkpoint: {},
      createdAt: now,
      updatedAt: now,
    });

    const placements: HydraAssetLanePlacementRecord[] = [primaryPlacement];
    const mirrorLanes = lanes
      .filter((l) => l.enabled && isHydraMirrorLaneKey(l.laneKey))
      .sort((a, b) => a.laneIndex - b.laneIndex);

    const primaryDomain = resolveShardFailureDomainKey(options.primaryShard);

    for (const lane of mirrorLanes) {
      const candidateShards = allShards
        .filter(
          (s) =>
            s.enabled &&
            s.writable &&
            s.healthStatus === 'healthy' &&
            s.category === asset.classificationCategory &&
            normalizeHydraLaneKey(s.laneKey, s.role) === lane.laneKey &&
            resolveShardFailureDomainKey(s) !== primaryDomain
        )
        .sort((a, b) => a.priority - b.priority || a.shardId.localeCompare(b.shardId));

      const targetShard = candidateShards[0] || null;
      if (!targetShard) {
        const pending = await this.store.saveLanePlacement({
          placementId: `hplc_${asset.assetId}_${lane.laneKey}`,
          driveId: drive.driveId,
          assetId: asset.assetId,
          ownerSubject,
          laneKey: lane.laneKey,
          desiredShardId: null,
          observedShardId: null,
          observedObjectKey: null,
          observedSha256: null,
          observedSizeBytes: null,
          verifiedAt: null,
          placementState: 'pending_backfill',
          migrationTargetShardId: null,
          migrationTargetObjectKey: null,
          retryCount: 0,
          lastErrorCode: 'NO_HEALTHY_LANE_SHARD',
          lastErrorMessage: `No healthy independent ${asset.classificationCategory} shard configured in lane "${lane.laneKey}".`,
          nextRetryAt: null,
          checkpoint: {},
          createdAt: now,
          updatedAt: now,
        });
        placements.push(pending);
        continue;
      }

      try {
        const wr = await adapter.writeObject({
          shard: targetShard,
          logicalPath: asset.logicalPath,
          content,
          mimeType: asset.mimeType,
          expectedSha256: asset.sha256Checksum,
        });
        const ver = await adapter.verifyObject(targetShard, wr.objectKey, asset.sha256Checksum, asset.sizeBytes);
        if (!ver.exists || !ver.checksumMatches || !ver.sizeMatches) {
          throw new HydraAdapterError(
            `Independent verification failed on lane "${lane.laneKey}" (${targetShard.provider}).`,
            'MIRROR_CHECKSUM_MISMATCH',
            { retryable: true, statusCode: 502 }
          );
        }
        const verifiedAt = this.nowIso();
        const aligned = await this.store.saveLanePlacement({
          placementId: `hplc_${asset.assetId}_${lane.laneKey}`,
          driveId: drive.driveId,
          assetId: asset.assetId,
          ownerSubject,
          laneKey: lane.laneKey,
          desiredShardId: targetShard.shardId,
          observedShardId: targetShard.shardId,
          observedObjectKey: wr.objectKey,
          observedSha256: ver.sha256Checksum || asset.sha256Checksum,
          observedSizeBytes: ver.sizeBytes ?? asset.sizeBytes,
          verifiedAt,
          placementState: 'aligned',
          migrationTargetShardId: null,
          migrationTargetObjectKey: null,
          retryCount: 0,
          lastErrorCode: null,
          lastErrorMessage: null,
          nextRetryAt: null,
          checkpoint: { step: 'verified', provider: targetShard.provider },
          createdAt: now,
          updatedAt: verifiedAt,
        });
        placements.push(aligned);
      } catch (err) {
        const failedAt = this.nowIso();
        const failed = await this.store.saveLanePlacement({
          placementId: `hplc_${asset.assetId}_${lane.laneKey}`,
          driveId: drive.driveId,
          assetId: asset.assetId,
          ownerSubject,
          laneKey: lane.laneKey,
          desiredShardId: targetShard.shardId,
          observedShardId: null,
          observedObjectKey: null,
          observedSha256: null,
          observedSizeBytes: null,
          verifiedAt: null,
          placementState: 'degraded',
          migrationTargetShardId: null,
          migrationTargetObjectKey: null,
          retryCount: 1,
          lastErrorCode: err instanceof HydraAdapterError ? err.code : 'REPLICATION_FAILED',
          lastErrorMessage: err instanceof Error ? err.message : 'Mirror lane write failed.',
          nextRetryAt: new Date(this.host.nowFn().getTime() + 60_000).toISOString(),
          checkpoint: { step: 'write_failed', provider: targetShard.provider },
          createdAt: now,
          updatedAt: failedAt,
        });
        placements.push(failed);
      }
    }

    const evalRes = evaluateMultiLaneProtectionStatus({
      lanes,
      placements,
      expectedSha256: asset.sha256Checksum,
    });

    // Update asset's legacy mirror_1 columns + aggregate protectionStatus safely
    const mirror1Placement = placements.find((p) => p.laneKey === 'mirror_1' && p.placementState === 'aligned') || null;
    const lanePlacementSummary = placements.map((p) => ({
      laneKey: p.laneKey,
      shardId: p.observedShardId,
      objectKey: p.observedObjectKey,
      verifiedAt: p.verifiedAt,
      placementState: p.placementState,
    }));

    await this.host.saveAsset({
      ...asset,
      mirrorShardId: mirror1Placement?.observedShardId ?? asset.mirrorShardId,
      mirrorObjectKey: mirror1Placement?.observedObjectKey ?? asset.mirrorObjectKey,
      mirrorVerifiedAt: mirror1Placement?.verifiedAt ?? asset.mirrorVerifiedAt,
      protectionStatus: evalRes.protectionStatus,
      metadata: {
        ...(asset.metadata || {}),
        lanePlacements: lanePlacementSummary,
        verifiedMirrorLanes: evalRes.verifiedMirrorLanes,
      },
      updatedAt: this.nowIso(),
    });

    return {
      placements,
      protectionStatus: evalRes.protectionStatus,
      verifiedMirrorLanes: evalRes.verifiedMirrorLanes,
      missingRequiredMirrorLanes: evalRes.missingRequiredMirrorLanes,
    };
  }

  /**
   * Backfills existing active assets onto a newly available mirror lane (bounded batch,
   * checkpointed, Copy -> independent verify -> durable state update).
   */
  async backfillLane(
    ownerSubject: string,
    rawLaneKey: string,
    options: { category?: HydraCategory; maxBatchSize?: number; interruptAfterCount?: number | null } = {}
  ): Promise<{
    laneKey: HydraLaneKey;
    scanned: number;
    backfilled: number;
    verified: number;
    failed: number;
    interrupted: boolean;
  }> {
    const laneKey = normalizeHydraLaneKey(rawLaneKey);
    const { drive } = await this.host.ensureDrive(ownerSubject);
    const { lanes } = await this.ensureDefaultLanesAndPolicies(ownerSubject, drive.driveId);
    const shards = await this.host.listShards(drive.driveId);
    const assets = await this.host.listAssets(drive.driveId);
    const maxBatch = Math.max(1, options.maxBatchSize ?? 100);

    let scanned = 0;
    let backfilled = 0;
    let verified = 0;
    let failed = 0;
    let interrupted = false;

    for (const asset of assets) {
      if (asset.protectionStatus === 'tombstoned' || asset.protectionStatus === 'deleted') continue;
      if (options.category && asset.classificationCategory !== options.category) continue;
      if (scanned >= maxBatch) break;

      const existingPlacements = await this.store.listLanePlacements(drive.driveId, { assetId: asset.assetId });
      const lanePlacement = existingPlacements.find((p) => p.laneKey === laneKey);
      if (
        lanePlacement &&
        lanePlacement.placementState === 'aligned' &&
        lanePlacement.verifiedAt &&
        lanePlacement.observedSha256 === asset.sha256Checksum
      ) {
        continue;
      }

      scanned += 1;
      const primaryShard = shards.find((s) => s.shardId === asset.primaryShardId) || null;
      const primaryDomain = primaryShard ? resolveShardFailureDomainKey(primaryShard) : null;
      const targetShard =
        shards
          .filter(
            (s) =>
              s.enabled &&
              s.writable &&
              s.healthStatus === 'healthy' &&
              s.category === asset.classificationCategory &&
              normalizeHydraLaneKey(s.laneKey, s.role) === laneKey &&
              (!primaryDomain || resolveShardFailureDomainKey(s) !== primaryDomain)
          )
          .sort((a, b) => a.priority - b.priority || a.shardId.localeCompare(b.shardId))[0] || null;

      if (!primaryShard || !asset.primaryObjectKey || !targetShard) {
        failed += 1;
        continue;
      }

      const adapter = this.host.adapters.get(asset.classificationCategory);
      try {
        const sourceRead = await adapter.readObject(primaryShard, asset.primaryObjectKey);
        const wr = await adapter.writeObject({
          shard: targetShard,
          logicalPath: asset.logicalPath,
          content: sourceRead.content,
          mimeType: asset.mimeType,
          expectedSha256: asset.sha256Checksum,
        });
        const ver = await adapter.verifyObject(targetShard, wr.objectKey, asset.sha256Checksum, asset.sizeBytes);
        if (!ver.exists || !ver.checksumMatches || !ver.sizeMatches) {
          throw new HydraAdapterError('Backfill copy failed independent verification.', 'MIRROR_CHECKSUM_MISMATCH', { retryable: true });
        }
        const verifiedAt = this.nowIso();
        await this.store.saveLanePlacement({
          placementId: `hplc_${asset.assetId}_${laneKey}`,
          driveId: drive.driveId,
          assetId: asset.assetId,
          ownerSubject,
          laneKey,
          desiredShardId: targetShard.shardId,
          observedShardId: targetShard.shardId,
          observedObjectKey: wr.objectKey,
          observedSha256: ver.sha256Checksum || asset.sha256Checksum,
          observedSizeBytes: ver.sizeBytes ?? asset.sizeBytes,
          verifiedAt,
          placementState: 'aligned',
          migrationTargetShardId: null,
          migrationTargetObjectKey: null,
          retryCount: 0,
          lastErrorCode: null,
          lastErrorMessage: null,
          nextRetryAt: null,
          checkpoint: { step: 'backfilled_and_verified', provider: targetShard.provider },
          createdAt: lanePlacement?.createdAt || verifiedAt,
          updatedAt: verifiedAt,
        });

        // Re-evaluate aggregate protection status across all lanes
        const updatedPlacements = await this.store.listLanePlacements(drive.driveId, { assetId: asset.assetId });
        const hasPrimaryPlacement = updatedPlacements.some((p) => p.laneKey === 'primary');
        const allForEval = hasPrimaryPlacement
          ? updatedPlacements
          : [
              ...updatedPlacements,
              {
                laneKey: 'primary' as HydraLaneKey,
                placementState: asset.primaryVerifiedAt ? ('aligned' as const) : ('unprotected' as const),
                verifiedAt: asset.primaryVerifiedAt,
                observedSha256: asset.sha256Checksum,
              },
            ];
        const evalRes = evaluateMultiLaneProtectionStatus({
          lanes,
          placements: allForEval,
          expectedSha256: asset.sha256Checksum,
        });
        const mirror1 = updatedPlacements.find((p) => p.laneKey === 'mirror_1' && p.placementState === 'aligned') || null;
        await this.host.saveAsset({
          ...asset,
          mirrorShardId: mirror1?.observedShardId ?? asset.mirrorShardId,
          mirrorObjectKey: mirror1?.observedObjectKey ?? asset.mirrorObjectKey,
          mirrorVerifiedAt: mirror1?.verifiedAt ?? asset.mirrorVerifiedAt,
          protectionStatus: evalRes.protectionStatus,
          metadata: {
            ...(asset.metadata || {}),
            verifiedMirrorLanes: evalRes.verifiedMirrorLanes,
          },
          updatedAt: verifiedAt,
        });
        backfilled += 1;
        verified += 1;
      } catch (err) {
        failed += 1;
        await this.store.saveLanePlacement({
          placementId: `hplc_${asset.assetId}_${laneKey}`,
          driveId: drive.driveId,
          assetId: asset.assetId,
          ownerSubject,
          laneKey,
          desiredShardId: targetShard.shardId,
          observedShardId: lanePlacement?.observedShardId ?? null,
          observedObjectKey: lanePlacement?.observedObjectKey ?? null,
          observedSha256: lanePlacement?.observedSha256 ?? null,
          observedSizeBytes: lanePlacement?.observedSizeBytes ?? null,
          verifiedAt: lanePlacement?.verifiedAt ?? null,
          placementState: 'degraded',
          migrationTargetShardId: null,
          migrationTargetObjectKey: null,
          retryCount: (lanePlacement?.retryCount || 0) + 1,
          lastErrorCode: err instanceof HydraAdapterError ? err.code : 'BACKFILL_FAILED',
          lastErrorMessage: err instanceof Error ? err.message : 'Backfill failed.',
          nextRetryAt: new Date(this.host.nowFn().getTime() + 60_000).toISOString(),
          checkpoint: { step: 'backfill_failed' },
          createdAt: lanePlacement?.createdAt || this.nowIso(),
          updatedAt: this.nowIso(),
        });
      }

      if (options.interruptAfterCount && scanned >= options.interruptAfterCount) {
        interrupted = true;
        break;
      }
    }

    return { laneKey, scanned, backfilled, verified, failed, interrupted };
  }

  /**
   * Builds per-lane tile summaries, failure-domain diversity report, and unusable account diagnostics
   * for Hydra overview and UI rendering.
   */
  async buildMultiLaneSnapshot(
    ownerSubject: string,
    driveId: string,
    connectedAccounts: HydraConnectedAccountOption[]
  ): Promise<{
    lanes: HydraLaneRecord[];
    routingPolicies: HydraRoutingPolicyRecord[];
    laneTiles: HydraLaneTileSummary[];
    diversity: HydraMultiLaneDiversityReport;
    unusableAccounts: HydraUnusableAccountDiagnostic[];
    recentOnboardingEvents: HydraOnboardingEventRecord[];
  }> {
    const { lanes, policies } = await this.ensureDefaultLanesAndPolicies(ownerSubject, driveId);
    const [shards, placements, events] = await Promise.all([
      this.host.listShards(driveId),
      this.store.listLanePlacements(driveId),
      this.store.listOnboardingEvents(driveId, 50),
    ]);

    const diversity = evaluateMultiLaneFailureDomainDiversity(lanes, shards);
    const laneTiles: HydraLaneTileSummary[] = lanes.map((lane) => {
      const laneShards = shards.filter((s) => normalizeHydraLaneKey(s.laneKey, s.role) === lane.laneKey);
      const healthyShards = laneShards.filter((s) => s.enabled && s.healthStatus === 'healthy');
      const adapterSupportedCount = laneShards.filter((s) => isHydraLiveAdapterSupported(s.provider)).length;
      const lanePlacements = placements.filter((p) => p.laneKey === lane.laneKey);
      const verifiedCount = lanePlacements.filter((p) => p.placementState === 'aligned' && p.verifiedAt).length;
      const pendingCount = lanePlacements.filter(
        (p) => p.placementState === 'pending_backfill' || p.placementState === 'pending_migration' || p.placementState === 'migrating'
      ).length;
      const failedCount = lanePlacements.filter((p) => p.placementState === 'degraded' || Boolean(p.lastErrorCode)).length;

      let totalBytes: number | null = null;
      let usedBytes: number | null = null;
      let availBytes: number | null = null;
      for (const s of laneShards) {
        if (typeof s.quotaTotalBytes === 'number') totalBytes = (totalBytes ?? 0) + s.quotaTotalBytes;
        if (typeof s.quotaUsedBytes === 'number') usedBytes = (usedBytes ?? 0) + s.quotaUsedBytes;
        if (typeof s.quotaAvailableBytes === 'number') availBytes = (availBytes ?? 0) + s.quotaAvailableBytes;
      }
      const utilizationPercent =
        totalBytes && totalBytes > 0 && usedBytes !== null
          ? Number(((usedBytes / totalBytes) * 100).toFixed(1))
          : null;

      const verifiedTimestamps = [
        ...laneShards.map((s) => s.lastVerifiedAt).filter(Boolean),
        ...lanePlacements.map((p) => p.verifiedAt).filter(Boolean),
      ] as string[];
      verifiedTimestamps.sort();
      const lastVerifiedAt = verifiedTimestamps.length > 0 ? verifiedTimestamps[verifiedTimestamps.length - 1] : lane.lastVerifiedAt;

      let healthStatus: HydraLaneTileSummary['healthStatus'] = 'unconfigured';
      if (laneShards.length === 0) healthStatus = 'unconfigured';
      else if (healthyShards.length === laneShards.length && failedCount === 0) healthStatus = 'healthy';
      else if (healthyShards.length > 0) healthStatus = 'degraded';
      else healthStatus = 'offline';

      const protectionStatus: HydraLaneTileSummary['protectionStatus'] =
        laneShards.length === 0
          ? 'unconfigured'
          : failedCount > 0
            ? 'degraded'
            : pendingCount > 0
              ? 'pending'
              : 'protected';

      return {
        laneId: lane.laneId,
        laneKey: lane.laneKey,
        laneRole: lane.laneRole,
        laneIndex: lane.laneIndex,
        label: lane.label,
        required: lane.required,
        enabled: lane.enabled,
        healthStatus,
        protectionStatus,
        shardCount: laneShards.length,
        healthyShardCount: healthyShards.length,
        adapterSupportedCount,
        capacityTotalBytes: totalBytes,
        capacityUsedBytes: usedBytes,
        capacityAvailableBytes: availBytes,
        utilizationPercent,
        lastVerifiedAt,
        verifiedAssetsCount: verifiedCount,
        pendingReplicationCount: pendingCount,
        failedOperationsCount: failedCount,
        failureDomains: diversity.byLane[lane.laneKey]?.failureDomains || [],
        shards: laneShards,
      };
    });

    // Identify connected accounts that have NOT become usable shards with specific reasons
    const unusableAccounts: HydraUnusableAccountDiagnostic[] = [];
    for (const acc of connectedAccounts) {
      const hasActiveShard = shards.some(
        (s) =>
          s.enabled &&
          s.healthStatus === 'healthy' &&
          s.provider === acc.provider &&
          (s.accountAlias || '').toLowerCase() === acc.accountAlias.toLowerCase()
      );
      if (hasActiveShard) continue;

      const latestEvent = events.find(
        (e) => e.provider === acc.provider && e.accountAlias.toLowerCase() === acc.accountAlias.toLowerCase()
      );
      const cap = getHydraLiveAdapterCapability(acc.provider);

      let reasonCode: HydraOnboardingBlockReason | string = latestEvent?.reasonCode || 'no_matching_lane_policy';
      let reasonDetail = latestEvent?.reasonDetail || '';
      let status: HydraUnusableAccountDiagnostic['status'] = 'blocked';

      if (!cap.liveAdapterSupported) {
        reasonCode = 'unsupported_adapter';
        reasonDetail = `No live production adapter is implemented for "${acc.provider}".`;
      } else if (!acc.healthy) {
        reasonCode = 'provider_unavailable';
        reasonDetail = `Connected account "${acc.accountAlias}" is currently unhealthy or disabled in Vault.`;
        status = 'disabled';
      } else if (latestEvent?.status === 'awaiting_selection') {
        status = 'awaiting_selection';
        reasonCode = 'awaiting_resource_selection';
        reasonDetail = latestEvent.reasonDetail || 'Multiple storage resources discovered; owner selection needed.';
      } else if (!latestEvent) {
        reasonCode = 'missing_resource';
        reasonDetail = `Account "${acc.accountAlias}" has not been reconciled yet; run onboarding reconciliation to discover resources.`;
      }

      unusableAccounts.push({
        provider: acc.provider,
        category: acc.category,
        accountAlias: acc.accountAlias,
        label: acc.label,
        status,
        reasonCode,
        reasonDetail,
        adapterSupported: cap.liveAdapterSupported,
        discoveredResources: latestEvent?.discoveredResources || [],
      });
    }

    return {
      lanes,
      routingPolicies: policies,
      laneTiles,
      diversity,
      unusableAccounts,
      recentOnboardingEvents: events,
    };
  }
}
