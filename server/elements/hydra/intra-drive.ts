/**
 * Hydra Cross-Class Intra-Drive Backup Engine.
 *
 * Implements the second, strictly independent backup plane:
 *  - Copies eligible assets to a DIFFERENT normalized shard class WITHIN THE SAME DRIVE.
 *  - Strictly forbids same-class copying (Git->Git, bucket->bucket, database->database).
 *  - Never substitutes for or weakens inter-drive replication (`hydra_asset_lane_placements`).
 *  - Persists auditable eligibility policies (GitHub repos default-eligible; bucket folders/files
 *    and database exports opt-in; generated backup copies excluded from recursion).
 *  - Writes deterministic folder/prefix layout + secret-free JSON manifest, independently
 *    verifies checksum & readability on the target shard, and provides a tested restore path.
 */

import {
  assertIntraDriveCrossClassCompatibility,
  buildIntraDriveBackupManifest,
  buildIntraDriveDestinationMapping,
  evaluateDefaultIntraDriveEligibility,
  getPreferredIntraDriveTargetClasses,
  isGeneratedBackupPath,
  isIntraDriveClassCompatible,
  normalizeHydraShardClass,
  shortDeterministicHash,
  type HydraShardClass,
} from '../../../shared/elements/hydra/inventory-intra-drive-contract.mjs';
import {
  type HydraShardRecord,
} from '../../../shared/elements/hydra/contract.mjs';
import { sha256Hex, type HydraAdapterRegistry } from './adapters.ts';
import type { HydraAssetRecord } from './service.ts';

async function computeSha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return sha256Hex(bytes);
}
import type {
  HydraIntraDrivePlacementRecord,
  HydraIntraDrivePolicyRecord,
  HydraInventoryStore,
} from './inventory.ts';

export interface HydraIntraDriveAssetView extends HydraAssetRecord {
  assetKind?: string;
  parentAssetId?: string | null;
  sourceProviderResourceId?: string | null;
  sourceLocator?: string | null;
  sourceRevision?: string | null;
  isBackupCopy?: boolean;
  intraDriveEligible?: boolean;
}

export interface HydraIntraDriveBridge {
  listAssets(driveId: string): Promise<HydraIntraDriveAssetView[]>;
  getAsset(driveId: string, assetId: string): Promise<HydraIntraDriveAssetView | null>;
  listShards(driveId: string): Promise<HydraShardRecord[]>;
  getAdapterRegistry(): HydraAdapterRegistry;
}

export interface HydraIntraDriveBackupOutcome {
  assetId: string;
  status: 'verified' | 'pending_destination' | 'skipped_ineligible' | 'skipped_backup_copy' | 'dry_run' | 'failed';
  policy: HydraIntraDrivePolicyRecord;
  placement: HydraIntraDrivePlacementRecord | null;
  reason?: string;
  errorCode?: string;
}

export interface HydraIntraDriveBatchSummary {
  driveId: string;
  dryRun: boolean;
  processed: number;
  verified: number;
  pendingDestination: number;
  skipped: number;
  failed: number;
  outcomes: HydraIntraDriveBackupOutcome[];
}

export interface HydraIntraDriveRestoreResult {
  assetId: string;
  intraPlacementId: string;
  sourceClass: HydraShardClass;
  targetClass: HydraShardClass;
  targetShardId: string;
  manifestObjectKey: string;
  payloadObjectKey: string;
  manifest: Record<string, unknown>;
  content: Uint8Array;
  verifiedSha256: string;
  sizeBytes: number;
  restoredAt: string;
}

export class HydraIntraDriveBackupEngine {
  private readonly store: HydraInventoryStore;
  private readonly bridge: HydraIntraDriveBridge;
  private readonly nowFn: () => Date;

  constructor(options: {
    store: HydraInventoryStore;
    bridge: HydraIntraDriveBridge;
    nowFn?: () => Date;
  }) {
    this.store = options.store;
    this.bridge = options.bridge;
    this.nowFn = options.nowFn || (() => new Date());
  }

  /**
   * Plan a compatible DIFFERENT-CLASS destination shard within the SAME drive.
   * Same normalized shard class is NEVER eligible, even if no other shard exists.
   */
  planDestinationShard(
    sourceClass: HydraShardClass,
    sameDriveShards: HydraShardRecord[],
    preferredTargetClass?: HydraShardClass | null,
    preferredTargetShardId?: string | null
  ): { shard: HydraShardRecord; targetClass: HydraShardClass } | null {
    const candidateClasses = preferredTargetClass
      ? [preferredTargetClass, ...getPreferredIntraDriveTargetClasses(sourceClass).filter((c: HydraShardClass) => c !== preferredTargetClass)]
      : getPreferredIntraDriveTargetClasses(sourceClass);

    const eligibleShards = sameDriveShards.filter((s) => {
      if (s.enabled === false) return false;
      if (s.healthStatus === 'offline' || s.healthStatus === 'error') return false;
      // Only consider shards that belong to the primary/same drive plane (not remote backup-only mirror shards unless they are explicitly same-drive primary shards)
      const isPrimaryDriveShard = s.role === 'primary' || s.laneKey === 'primary' || !s.laneKey;
      if (!isPrimaryDriveShard) return false;
      const shardClass = normalizeHydraShardClass(s.category || s.provider);
      if (!shardClass) return false;
      return isIntraDriveClassCompatible(sourceClass, shardClass);
    });

    if (preferredTargetShardId) {
      const explicit = eligibleShards.find((s) => s.shardId === preferredTargetShardId);
      if (explicit) {
        const cls = normalizeHydraShardClass(explicit.category || explicit.provider)!;
        assertIntraDriveCrossClassCompatibility(sourceClass, cls);
        return { shard: explicit, targetClass: cls };
      }
    }

    for (const targetClass of candidateClasses) {
      if (!isIntraDriveClassCompatible(sourceClass, targetClass)) continue;
      const matches = eligibleShards
        .filter((s) => normalizeHydraShardClass(s.category || s.provider) === targetClass)
        .sort((a, b) => {
          const availA = typeof a.quotaAvailableBytes === 'number' ? a.quotaAvailableBytes : 0;
          const availB = typeof b.quotaAvailableBytes === 'number' ? b.quotaAvailableBytes : 0;
          if (availB !== availA) return availB - availA;
          return a.shardId.localeCompare(b.shardId);
        });
      if (matches[0]) {
        assertIntraDriveCrossClassCompatibility(sourceClass, targetClass);
        return { shard: matches[0], targetClass };
      }
    }

    return null;
  }

  /**
   * Ensure a persisted auditable intra-drive policy exists for an asset.
   */
  async ensurePolicyForAsset(
    driveId: string,
    ownerSubject: string,
    asset: HydraIntraDriveAssetView,
    sameDriveShards?: HydraShardRecord[]
  ): Promise<HydraIntraDrivePolicyRecord> {
    const existing = await this.store.getIntraDrivePolicy(driveId, asset.assetId);
    const shards = sameDriveShards || (await this.bridge.listShards(driveId));
    const nowIso = this.nowFn().toISOString();

    const isBackupCopy = Boolean(
      asset.isBackupCopy ||
        isGeneratedBackupPath(asset.logicalPath) ||
        isGeneratedBackupPath(asset.primaryObjectKey) ||
        isGeneratedBackupPath(asset.sourceLocator)
    );

    if (existing) {
      if (isBackupCopy && existing.status !== 'excluded_backup_copy') {
        return this.store.upsertIntraDrivePolicy({
          ...existing,
          eligible: false,
          policySource: 'system_excluded',
          policyReason: 'Generated backup copies are excluded from recursive intra-drive backup.',
          status: 'excluded_backup_copy',
          statusReason: 'Anti-recursion guard active.',
          updatedAt: nowIso,
        });
      }
      if (existing.eligible) {
        const planned = this.planDestinationShard(
          existing.sourceShardClass,
          shards,
          existing.targetShardClass,
          existing.preferredTargetShardId
        );
        const nextStatus = planned ? 'active' : 'pending_destination';
        const nextReason = planned
          ? `Cross-class destination ready: ${existing.sourceShardClass} -> ${planned.targetClass} (${planned.shard.shardId}).`
          : `No compatible different-class shard available in drive for source class "${existing.sourceShardClass}". Same-class copying is prohibited.`;
        if (
          existing.status !== nextStatus ||
          existing.targetShardClass !== (planned?.targetClass ?? existing.targetShardClass)
        ) {
          return this.store.upsertIntraDrivePolicy({
            ...existing,
            targetShardClass: planned?.targetClass ?? existing.targetShardClass,
            status: nextStatus,
            statusReason: nextReason,
            updatedAt: nowIso,
          });
        }
      }
      return existing;
    }

    const defaultEval = evaluateDefaultIntraDriveEligibility({
      sourceShardClass: asset.classificationCategory,
      category: asset.classificationCategory,
      assetKind: asset.assetKind,
      isBackupCopy,
      logicalPath: asset.logicalPath,
      sourceLocator: asset.sourceLocator,
    });

    const planned = defaultEval.eligible
      ? this.planDestinationShard(defaultEval.sourceShardClass, shards)
      : null;

    const status = isBackupCopy
      ? 'excluded_backup_copy'
      : !defaultEval.eligible
        ? 'disabled'
        : planned
          ? 'active'
          : 'pending_destination';

    const statusReason = isBackupCopy
      ? 'Anti-recursion guard: generated backup copies are excluded by default.'
      : !defaultEval.eligible
        ? defaultEval.policyReason
        : planned
          ? `Cross-class destination ready: ${defaultEval.sourceShardClass} -> ${planned.targetClass} (${planned.shard.shardId}).`
          : `No compatible different-class shard available in drive for source class "${defaultEval.sourceShardClass}". Same-class copying is prohibited.`;

    const record: HydraIntraDrivePolicyRecord = {
      policyId: `hidpol_${shortDeterministicHash(`${driveId}:${asset.assetId}`)}`,
      driveId,
      assetId: asset.assetId,
      ownerSubject,
      eligible: defaultEval.eligible,
      policySource: defaultEval.policySource,
      policyReason: defaultEval.policyReason,
      sourceShardClass: defaultEval.sourceShardClass,
      targetShardClass: planned?.targetClass ?? null,
      preferredTargetShardId: planned?.shard.shardId ?? null,
      status,
      statusReason,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    return this.store.upsertIntraDrivePolicy(record);
  }

  /**
   * Explicitly configure intra-drive eligibility for an asset (opt-in bucket/DB assets,
   * or disable default-eligible GitHub repos with an auditable reason).
   * Strictly enforces cross-class compatibility if targetShardClass is supplied.
   */
  async setAssetEligibility(params: {
    driveId: string;
    ownerSubject: string;
    assetId: string;
    eligible: boolean;
    reason: string;
    targetShardClass?: HydraShardClass | null;
    preferredTargetShardId?: string | null;
  }): Promise<HydraIntraDrivePolicyRecord> {
    const asset = await this.bridge.getAsset(params.driveId, params.assetId);
    if (!asset) {
      throw new Error(`Hydra asset "${params.assetId}" not found in drive "${params.driveId}".`);
    }
    if (asset.isBackupCopy || isGeneratedBackupPath(asset.logicalPath)) {
      const err: any = new Error(
        `Asset "${params.assetId}" is a generated backup copy and cannot be enrolled in recursive intra-drive backup.`
      );
      err.code = 'INTRA_DRIVE_RECURSION_FORBIDDEN';
      throw err;
    }

    const sourceClass = normalizeHydraShardClass(asset.classificationCategory) || 'bucket';
    if (params.targetShardClass) {
      assertIntraDriveCrossClassCompatibility(sourceClass, params.targetShardClass);
    }

    const shards = await this.bridge.listShards(params.driveId);
    const nowIso = this.nowFn().toISOString();
    const planned = params.eligible
      ? this.planDestinationShard(sourceClass, shards, params.targetShardClass ?? null, params.preferredTargetShardId ?? null)
      : null;

    if (params.preferredTargetShardId) {
      const explicitShard = shards.find((s) => s.shardId === params.preferredTargetShardId);
      if (explicitShard) {
        const explicitClass = normalizeHydraShardClass(explicitShard.category || explicitShard.provider);
        assertIntraDriveCrossClassCompatibility(sourceClass, explicitClass);
      }
    }

    const existing = await this.store.getIntraDrivePolicy(params.driveId, params.assetId);
    const record: HydraIntraDrivePolicyRecord = {
      policyId: existing?.policyId || `hidpol_${shortDeterministicHash(`${params.driveId}:${params.assetId}`)}`,
      driveId: params.driveId,
      assetId: params.assetId,
      ownerSubject: params.ownerSubject,
      eligible: params.eligible,
      policySource: params.eligible ? 'user_opt_in' : 'user_disabled',
      policyReason: String(params.reason || (params.eligible ? 'Explicit user opt-in.' : 'Disabled by operator.')),
      sourceShardClass: sourceClass,
      targetShardClass: params.eligible ? (params.targetShardClass ?? planned?.targetClass ?? null) : null,
      preferredTargetShardId: params.eligible ? (params.preferredTargetShardId ?? planned?.shard.shardId ?? null) : null,
      status: !params.eligible ? 'disabled' : planned ? 'active' : 'pending_destination',
      statusReason: !params.eligible
        ? `Disabled: ${params.reason || 'operator policy'}`
        : planned
          ? `Cross-class destination ready: ${sourceClass} -> ${planned.targetClass} (${planned.shard.shardId}).`
          : `No compatible different-class shard available in drive for source class "${sourceClass}". Same-class copying is prohibited.`,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    return this.store.upsertIntraDrivePolicy(record);
  }

  /**
   * Execute cross-class intra-drive backup for a single logical asset:
   *  1. Verify eligibility & anti-recursion guard.
   *  2. Plan compatible DIFFERENT-CLASS shard within the same drive (never same-class).
   *  3. Build deterministic destination prefix + manifest.
   *  4. Copy payload + write manifest to target shard.
   *  5. Independently read back & verify SHA-256 of payload and manifest.
   *  6. Persist independent `hydra_intra_drive_placements` record.
   */
  async backupAssetIntraDrive(params: {
    driveId: string;
    ownerSubject: string;
    assetId: string;
    dryRun?: boolean;
    overrideSourcePayload?: Uint8Array;
  }): Promise<HydraIntraDriveBackupOutcome> {
    const asset = await this.bridge.getAsset(params.driveId, params.assetId);
    if (!asset) {
      throw new Error(`Hydra asset "${params.assetId}" not found.`);
    }

    const shards = await this.bridge.listShards(params.driveId);
    const policy = await this.ensurePolicyForAsset(params.driveId, params.ownerSubject, asset, shards);
    const nowIso = this.nowFn().toISOString();

    if (policy.status === 'excluded_backup_copy' || asset.isBackupCopy || isGeneratedBackupPath(asset.logicalPath)) {
      return {
        assetId: asset.assetId,
        status: 'skipped_backup_copy',
        policy,
        placement: null,
        reason: 'Excluded by anti-recursion guard (generated backup copy).',
      };
    }

    if (!policy.eligible) {
      return {
        assetId: asset.assetId,
        status: 'skipped_ineligible',
        policy,
        placement: null,
        reason: policy.policyReason || 'Asset is not eligible for intra-drive backup.',
      };
    }

    const planned = this.planDestinationShard(
      policy.sourceShardClass,
      shards,
      policy.targetShardClass,
      policy.preferredTargetShardId
    );

    if (!planned) {
      const pendingPolicy = await this.store.upsertIntraDrivePolicy({
        ...policy,
        status: 'pending_destination',
        statusReason: `No compatible different-class shard in drive for "${policy.sourceShardClass}". Same-class copying is forbidden.`,
        updatedAt: nowIso,
      });
      return {
        assetId: asset.assetId,
        status: 'pending_destination',
        policy: pendingPolicy,
        placement: null,
        reason: pendingPolicy.statusReason || 'No compatible different-class shard available.',
      };
    }

    // Strict runtime assertion against same-class copy
    assertIntraDriveCrossClassCompatibility(policy.sourceShardClass, planned.targetClass);

    const sourceShard = shards.find((s) => s.shardId === asset.primaryShardId) || null;
    const mapping = buildIntraDriveDestinationMapping({
      sourceClass: policy.sourceShardClass,
      targetClass: planned.targetClass,
      accountAlias: sourceShard?.accountAlias || String(asset.metadata?.accountAlias || 'default'),
      logicalAssetId: asset.assetId,
      sourceLocator: asset.sourceLocator || asset.primaryObjectKey || asset.logicalPath,
      sourceProvider: sourceShard?.provider || String(asset.metadata?.provider || policy.sourceShardClass),
      assetName: asset.filename,
      logicalPath: asset.logicalPath,
    });

    if (params.dryRun) {
      return {
        assetId: asset.assetId,
        status: 'dry_run',
        policy,
        placement: null,
        reason: `Dry-run: would copy ${policy.sourceShardClass} asset "${asset.filename}" -> ${planned.targetClass} shard "${planned.shard.shardId}" at ${mapping.destinationPrefix}.`,
      };
    }

    const registry = this.bridge.getAdapterRegistry();
    const targetAdapter = registry.get(planned.shard.category);

    // Resolve source content (from override, from source shard adapter, or deterministic snapshot envelope)
    let payloadBytes: Uint8Array;
    try {
      if (params.overrideSourcePayload) {
        payloadBytes = params.overrideSourcePayload;
      } else if (sourceShard && asset.primaryObjectKey) {
        const sourceAdapter = registry.get(sourceShard.category);
        const readRes = await sourceAdapter.readObject(sourceShard, asset.primaryObjectKey);
        payloadBytes = readRes.content;
      } else {
        const fallbackSnapshot = JSON.stringify({
          logicalAssetId: asset.assetId,
          assetKind: asset.assetKind || 'file',
          name: asset.filename,
          logicalPath: asset.logicalPath,
          sourceLocator: asset.sourceLocator || null,
          sourceRevision: asset.sourceRevision || null,
          sha256Checksum: asset.sha256Checksum,
          capturedAt: nowIso,
        });
        payloadBytes = new TextEncoder().encode(fallbackSnapshot);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to read source asset payload.';
      const failedPlacement = await this.store.upsertIntraDrivePlacement({
        intraPlacementId: `hidplc_${shortDeterministicHash(`${params.driveId}:${asset.assetId}:${planned.targetClass}`)}`,
        driveId: params.driveId,
        assetId: asset.assetId,
        ownerSubject: params.ownerSubject,
        sourceShardId: sourceShard?.shardId ?? null,
        sourceShardClass: policy.sourceShardClass,
        targetShardId: planned.shard.shardId,
        targetShardClass: planned.targetClass,
        destinationPrefix: mapping.destinationPrefix,
        manifestObjectKey: mapping.manifestObjectKey,
        payloadObjectKey: mapping.payloadObjectKey,
        manifestSha256: null,
        contentSha256: null,
        sourceRevision: asset.sourceRevision ?? null,
        sizeBytes: null,
        verifiedAt: null,
        verificationStatus: 'failed',
        placementState: 'failed',
        restoreInstructions: {},
        retryCount: 1,
        lastErrorCode: 'SOURCE_READ_FAILED',
        lastErrorMessage: msg.slice(0, 300),
        nextRetryAt: new Date(this.nowFn().getTime() + 15 * 60_000).toISOString(),
        checkpoint: { stage: 'read_source' },
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      return {
        assetId: asset.assetId,
        status: 'failed',
        policy,
        placement: failedPlacement,
        errorCode: 'SOURCE_READ_FAILED',
        reason: msg,
      };
    }

    const contentSha256 = await computeSha256Hex(payloadBytes);
    const manifestObj = buildIntraDriveBackupManifest({
      driveId: params.driveId,
      logicalAssetId: asset.assetId,
      assetKind: asset.assetKind || (policy.sourceShardClass === 'git' ? 'repository' : 'file'),
      assetName: asset.filename,
      logicalPath: asset.logicalPath,
      parentAssetId: asset.parentAssetId ?? null,
      sourceClass: policy.sourceShardClass,
      targetClass: planned.targetClass,
      sourceShardId: sourceShard?.shardId ?? null,
      sourceProvider: sourceShard?.provider || String(asset.metadata?.provider || policy.sourceShardClass),
      sourceAccountAlias: sourceShard?.accountAlias || String(asset.metadata?.accountAlias || 'default'),
      sourceProviderResourceId: asset.sourceProviderResourceId ?? null,
      sourceLocator: asset.sourceLocator || asset.primaryObjectKey || asset.logicalPath,
      sourceRevision: asset.sourceRevision ?? null,
      targetShardId: planned.shard.shardId,
      targetProvider: planned.shard.provider,
      targetAccountAlias: planned.shard.accountAlias ?? undefined,
      destinationPrefix: mapping.destinationPrefix,
      manifestObjectKey: mapping.manifestObjectKey,
      payloadObjectKey: mapping.payloadObjectKey,
      contentSha256,
      sizeBytes: payloadBytes.byteLength,
      mimeType: asset.mimeType || 'application/octet-stream',
      capturedAt: nowIso,
    });
    const manifestBytes = new TextEncoder().encode(JSON.stringify(manifestObj, null, 2));
    const manifestSha256 = await computeSha256Hex(manifestBytes);

    try {
      // 1. Write payload
      const writtenPayload = await targetAdapter.writeObject({
        shard: planned.shard,
        logicalPath: `/${mapping.payloadObjectKey}`,
        content: payloadBytes,
        mimeType: asset.mimeType || 'application/octet-stream',
        expectedSha256: contentSha256,
        idempotencyKey: `intra_payload:${asset.assetId}:${contentSha256}`,
      });

      // 2. Write manifest
      const writtenManifest = await targetAdapter.writeObject({
        shard: planned.shard,
        logicalPath: `/${mapping.manifestObjectKey}`,
        content: manifestBytes,
        mimeType: 'application/json',
        expectedSha256: manifestSha256,
        idempotencyKey: `intra_manifest:${asset.assetId}:${manifestSha256}`,
      });

      const actualPayloadKey = writtenPayload.objectKey || mapping.payloadObjectKey;
      const actualManifestKey = writtenManifest.objectKey || mapping.manifestObjectKey;

      // 3. Independently read back & verify checksum + readability of both payload & manifest
      const readPayload = await targetAdapter.readObject(planned.shard, actualPayloadKey);
      const readManifest = await targetAdapter.readObject(planned.shard, actualManifestKey);
      const observedPayloadSha = await computeSha256Hex(readPayload.content);
      const observedManifestSha = await computeSha256Hex(readManifest.content);

      if (observedPayloadSha !== contentSha256 || observedManifestSha !== manifestSha256) {
        throw new Error(
          `Independent checksum verification mismatch (payload ok=${observedPayloadSha === contentSha256}, manifest ok=${observedManifestSha === manifestSha256}).`
        );
      }

      // Ensure manifest parses cleanly
      JSON.parse(new TextDecoder().decode(readManifest.content));

      const verifiedAt = this.nowFn().toISOString();
      const placement = await this.store.upsertIntraDrivePlacement({
        intraPlacementId: `hidplc_${shortDeterministicHash(`${params.driveId}:${asset.assetId}:${planned.targetClass}`)}`,
        driveId: params.driveId,
        assetId: asset.assetId,
        ownerSubject: params.ownerSubject,
        sourceShardId: sourceShard?.shardId ?? null,
        sourceShardClass: policy.sourceShardClass,
        targetShardId: planned.shard.shardId,
        targetShardClass: planned.targetClass,
        destinationPrefix: mapping.destinationPrefix,
        manifestObjectKey: actualManifestKey,
        payloadObjectKey: actualPayloadKey,
        manifestSha256: observedManifestSha,
        contentSha256: observedPayloadSha,
        sourceRevision: asset.sourceRevision ?? null,
        sizeBytes: payloadBytes.byteLength,
        verifiedAt,
        verificationStatus: 'verified',
        placementState: 'verified',
        restoreInstructions: (manifestObj.restoreInstructions as Record<string, unknown>) || {},
        retryCount: 0,
        lastErrorCode: null,
        lastErrorMessage: null,
        nextRetryAt: null,
        checkpoint: { stage: 'verified', verifiedAt },
        createdAt: nowIso,
        updatedAt: verifiedAt,
      });

      return {
        assetId: asset.assetId,
        status: 'verified',
        policy,
        placement,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Intra-drive backup failed.';
      const isMismatch = msg.toLowerCase().includes('checksum');
      const placement = await this.store.upsertIntraDrivePlacement({
        intraPlacementId: `hidplc_${shortDeterministicHash(`${params.driveId}:${asset.assetId}:${planned.targetClass}`)}`,
        driveId: params.driveId,
        assetId: asset.assetId,
        ownerSubject: params.ownerSubject,
        sourceShardId: sourceShard?.shardId ?? null,
        sourceShardClass: policy.sourceShardClass,
        targetShardId: planned.shard.shardId,
        targetShardClass: planned.targetClass,
        destinationPrefix: mapping.destinationPrefix,
        manifestObjectKey: mapping.manifestObjectKey,
        payloadObjectKey: mapping.payloadObjectKey,
        manifestSha256: null,
        contentSha256: null,
        sourceRevision: asset.sourceRevision ?? null,
        sizeBytes: payloadBytes.byteLength,
        verifiedAt: null,
        verificationStatus: isMismatch ? 'mismatch' : 'failed',
        placementState: 'failed',
        restoreInstructions: (manifestObj.restoreInstructions as Record<string, unknown>) || {},
        retryCount: 1,
        lastErrorCode: isMismatch ? 'CHECKSUM_MISMATCH' : 'INTRA_DRIVE_WRITE_FAILED',
        lastErrorMessage: msg.slice(0, 300),
        nextRetryAt: new Date(this.nowFn().getTime() + 15 * 60_000).toISOString(),
        checkpoint: { stage: isMismatch ? 'verify' : 'write' },
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      return {
        assetId: asset.assetId,
        status: 'failed',
        policy,
        placement,
        errorCode: placement.lastErrorCode || 'INTRA_DRIVE_WRITE_FAILED',
        reason: msg,
      };
    }
  }

  /**
   * Run a bounded batch of intra-drive backups for all eligible assets in a drive.
   */
  async runBoundedIntraDriveBatch(params: {
    driveId: string;
    ownerSubject: string;
    maxBatchSize?: number;
    dryRun?: boolean;
  }): Promise<HydraIntraDriveBatchSummary> {
    const assets = await this.bridge.listAssets(params.driveId);
    const shards = await this.bridge.listShards(params.driveId);
    const maxBatch = Math.max(1, Math.min(200, params.maxBatchSize ?? 50));

    const outcomes: HydraIntraDriveBackupOutcome[] = [];
    let verified = 0;
    let pendingDestination = 0;
    let skipped = 0;
    let failed = 0;

    for (const asset of assets) {
      if (outcomes.length >= maxBatch) break;
      if (asset.protectionStatus === 'deleted' || asset.protectionStatus === 'tombstoned') continue;

      const policy = await this.ensurePolicyForAsset(params.driveId, params.ownerSubject, asset, shards);
      if (!policy.eligible) {
        skipped += 1;
        continue;
      }

      const outcome = await this.backupAssetIntraDrive({
        driveId: params.driveId,
        ownerSubject: params.ownerSubject,
        assetId: asset.assetId,
        dryRun: params.dryRun,
      });
      outcomes.push(outcome);
      if (outcome.status === 'verified') verified += 1;
      else if (outcome.status === 'pending_destination') pendingDestination += 1;
      else if (outcome.status === 'failed') failed += 1;
      else skipped += 1;
    }

    return {
      driveId: params.driveId,
      dryRun: Boolean(params.dryRun),
      processed: outcomes.length,
      verified,
      pendingDestination,
      skipped,
      failed,
      outcomes,
    };
  }

  /**
   * Independently restore and verify an asset from its cross-class intra-drive backup.
   */
  async restoreFromIntraDriveBackup(params: {
    driveId: string;
    assetId: string;
  }): Promise<HydraIntraDriveRestoreResult> {
    const placements = await this.store.listIntraDrivePlacements(params.driveId, {
      assetId: params.assetId,
    });
    const verifiedPlacement = placements.find(
      (p) => p.placementState === 'verified' && p.verificationStatus === 'verified' && p.targetShardId && p.payloadObjectKey
    );
    if (!verifiedPlacement || !verifiedPlacement.targetShardId || !verifiedPlacement.payloadObjectKey) {
      throw new Error(`No verified intra-drive backup placement found for asset "${params.assetId}".`);
    }

    assertIntraDriveCrossClassCompatibility(
      verifiedPlacement.sourceShardClass,
      verifiedPlacement.targetShardClass
    );

    const shards = await this.bridge.listShards(params.driveId);
    const targetShard = shards.find((s) => s.shardId === verifiedPlacement.targetShardId);
    if (!targetShard) {
      throw new Error(`Intra-drive target shard "${verifiedPlacement.targetShardId}" is not available.`);
    }

    const adapter = this.bridge.getAdapterRegistry().get(targetShard.category);
    const manifestRead = await adapter.readObject(targetShard, verifiedPlacement.manifestObjectKey);
    const payloadRead = await adapter.readObject(targetShard, verifiedPlacement.payloadObjectKey);

    const manifest = JSON.parse(new TextDecoder().decode(manifestRead.content)) as Record<string, unknown>;
    const observedSha = await computeSha256Hex(payloadRead.content);
    const expectedSha = String(
      (manifest.integrity as Record<string, unknown> | undefined)?.contentSha256 ||
        verifiedPlacement.contentSha256 ||
        ''
    );

    if (expectedSha && observedSha !== expectedSha) {
      throw new Error(
        `Intra-drive restore checksum mismatch for asset "${params.assetId}": expected ${expectedSha}, observed ${observedSha}.`
      );
    }

    return {
      assetId: params.assetId,
      intraPlacementId: verifiedPlacement.intraPlacementId,
      sourceClass: verifiedPlacement.sourceShardClass,
      targetClass: verifiedPlacement.targetShardClass,
      targetShardId: targetShard.shardId,
      manifestObjectKey: verifiedPlacement.manifestObjectKey,
      payloadObjectKey: verifiedPlacement.payloadObjectKey,
      manifest,
      content: payloadRead.content,
      verifiedSha256: observedSha,
      sizeBytes: payloadRead.content.byteLength,
      restoredAt: this.nowFn().toISOString(),
    };
  }
}
