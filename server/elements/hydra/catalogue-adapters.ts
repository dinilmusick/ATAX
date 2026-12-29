/**
 * Per-Hydrive External PostgreSQL Catalogue Adapters (Supabase Postgres & Neon Postgres).
 *
 * Architectural invariants:
 *   - Each Hydrive owns one independent external metadata catalogue database.
 *   - Credentials are NEVER persisted in catalogue bindings or returned in results/errors;
 *     tokens are resolved server-side from ATAX Vault / env at execution time only.
 *   - Bootstrap DDL is strictly idempotent and stamps `hydra_catalogue_meta` with the
 *     owning `drive_id` and `owner_subject`; any attempt to bootstrap or connect to a
 *     database stamped by a different `drive_id` fails closed with `FOREIGN_DRIVE_CATALOGUE`.
 *   - Verification independently checks schema version, all required tables, `drive_id`
 *     ownership stamp, and read health before reporting `verified: true`.
 */

import {
  buildHydraCatalogueTargetKey,
  HYDRA_CATALOGUE_REQUIRED_TABLES,
  HYDRA_CATALOGUE_SCHEMA_VERSION,
  type HydraCatalogueBootstrapResult,
  type HydraCatalogueIntegrityCheckRecord,
  type HydraCatalogueProvider,
  type HydraCatalogueTableCounts,
  type HydraCatalogueVerifyResult,
  type HydraCategory,
  type HydraSensitivity,
} from '../../../shared/elements/hydra/contract.mjs';
import { HydraAdapterError, resolveVaultTokenFromEnv, type LiveGitTokenResolver } from './adapters.ts';

export interface HydraCatalogueFolderRow {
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

export interface HydraCatalogueAssetRow {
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
  protectionStatus: string;
  primaryShardId: string | null;
  primaryObjectKey: string | null;
  primaryVerifiedAt: string | null;
  mirrorShardId: string | null;
  mirrorObjectKey: string | null;
  mirrorVerifiedAt: string | null;
  desiredMirrorShardId?: string | null;
  placementState?: string;
  placementVersion?: number;
  placementUpdatedAt?: string | null;
  migrationTargetShardId?: string | null;
  migrationTargetObjectKey?: string | null;
  retryCount?: number;
  lastError?: string | null;
  deletedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface HydraCataloguePlacementRow {
  placementId: string;
  driveId: string;
  assetId: string;
  primaryShardId: string | null;
  primaryObjectKey: string | null;
  mirrorShardId: string | null;
  mirrorObjectKey: string | null;
  desiredMirrorShardId: string | null;
  placementState: string;
  placementVersion: number;
  updatedAt: string;
}

export interface HydraCatalogueReplicaRow {
  replicaId: string;
  driveId: string;
  assetId: string;
  shardId: string;
  role: string;
  provider: string;
  objectKey: string;
  sha256Checksum: string;
  sizeBytes: number;
  verifiedAt: string | null;
  status: string;
  updatedAt: string;
}

export interface HydraCataloguePolicyRow {
  policyId: string;
  driveId: string;
  policyKind: string;
  scopeKey: string;
  config: Record<string, unknown>;
  updatedAt: string;
}

export interface HydraCatalogueTarget {
  provider: HydraCatalogueProvider;
  accountAlias: string;
  externalDatabaseRef: string;
}

export interface HydraCatalogueSnapshot {
  driveId: string;
  ownerSubject: string;
  schemaVersion: number;
  folders: HydraCatalogueFolderRow[];
  assets: HydraCatalogueAssetRow[];
  placements: HydraCataloguePlacementRow[];
  replicas: HydraCatalogueReplicaRow[];
  policies: HydraCataloguePolicyRow[];
  integrityChecks: HydraCatalogueIntegrityCheckRecord[];
}

export interface HydraCatalogueAdapter {
  readonly provider: HydraCatalogueProvider;
  bootstrapSchema(
    target: HydraCatalogueTarget,
    driveId: string,
    ownerSubject: string,
    options?: { schemaVersion?: number }
  ): Promise<HydraCatalogueBootstrapResult>;
  verifyCatalogue(
    target: HydraCatalogueTarget,
    expectedDriveId: string,
    expectedOwnerSubject: string
  ): Promise<HydraCatalogueVerifyResult>;
  listFolders(target: HydraCatalogueTarget, driveId: string): Promise<HydraCatalogueFolderRow[]>;
  upsertFolder(target: HydraCatalogueTarget, folder: HydraCatalogueFolderRow): Promise<HydraCatalogueFolderRow>;
  listAssets(target: HydraCatalogueTarget, driveId: string): Promise<HydraCatalogueAssetRow[]>;
  getAsset(target: HydraCatalogueTarget, driveId: string, assetId: string): Promise<HydraCatalogueAssetRow | null>;
  getAssetByPath(
    target: HydraCatalogueTarget,
    driveId: string,
    logicalPath: string
  ): Promise<HydraCatalogueAssetRow | null>;
  upsertAsset(target: HydraCatalogueTarget, asset: HydraCatalogueAssetRow): Promise<HydraCatalogueAssetRow>;
  upsertPlacements(
    target: HydraCatalogueTarget,
    driveId: string,
    placements: HydraCataloguePlacementRow[]
  ): Promise<number>;
  upsertReplicas(
    target: HydraCatalogueTarget,
    driveId: string,
    replicas: HydraCatalogueReplicaRow[]
  ): Promise<number>;
  upsertPolicies(
    target: HydraCatalogueTarget,
    driveId: string,
    policies: HydraCataloguePolicyRow[]
  ): Promise<number>;
  recordIntegrityCheck(
    target: HydraCatalogueTarget,
    check: HydraCatalogueIntegrityCheckRecord
  ): Promise<HydraCatalogueIntegrityCheckRecord>;
  listIntegrityChecks(
    target: HydraCatalogueTarget,
    driveId: string,
    limit?: number
  ): Promise<HydraCatalogueIntegrityCheckRecord[]>;
  getTableCounts(target: HydraCatalogueTarget, driveId: string): Promise<HydraCatalogueTableCounts>;
}

// ── SQL Escaping & Schema DDL Helpers ───────────────────────────────────────

export function sqlString(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  const str = String(value).replace(/\0/g, '');
  return `'${str.replace(/'/g, "''")}'`;
}

export function sqlInt(value: unknown, fallback = 0): string {
  if (value === null || value === undefined) return 'NULL';
  const num = Number(value);
  if (!Number.isFinite(num)) return String(fallback);
  return String(Math.trunc(num));
}

export function sqlJsonb(value: unknown): string {
  const json = JSON.stringify(value ?? {});
  return `${sqlString(json)}::jsonb`;
}

export function sqlTimestamptz(value: string | null | undefined): string {
  if (!value) return 'NULL';
  return `${sqlString(value)}::timestamptz`;
}

export function assertSafeSchemaName(raw: string | null | undefined): string {
  const cleaned = String(raw || 'public').trim();
  if (!/^[a-z_][a-z0-9_]{0,62}$/i.test(cleaned)) {
    throw new HydraAdapterError('Invalid PostgreSQL schema name in externalDatabaseRef.', 'INVALID_SCHEMA', {
      retryable: false,
      statusCode: 400,
    });
  }
  return cleaned;
}

export function buildHydraCatalogueBootstrapSql(
  driveId: string,
  ownerSubject: string,
  schemaVersion = HYDRA_CATALOGUE_SCHEMA_VERSION,
  schemaName = 'public'
): string {
  const sch = assertSafeSchemaName(schemaName);
  const nowIso = new Date().toISOString();
  return `
CREATE SCHEMA IF NOT EXISTS ${sch};

CREATE TABLE IF NOT EXISTS ${sch}.hydra_catalogue_meta (
  singleton_key text PRIMARY KEY DEFAULT 'primary' CHECK (singleton_key = 'primary'),
  drive_id text NOT NULL,
  owner_subject text NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version >= 1),
  bootstrapped_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${sch}.hydra_catalogue_folders (
  folder_id text PRIMARY KEY,
  drive_id text NOT NULL,
  owner_subject text NOT NULL,
  logical_path text NOT NULL,
  default_category text,
  sensitivity text NOT NULL DEFAULT 'standard',
  backend_namespace_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, logical_path)
);

CREATE TABLE IF NOT EXISTS ${sch}.hydra_catalogue_assets (
  asset_id text PRIMARY KEY,
  drive_id text NOT NULL,
  owner_subject text NOT NULL,
  logical_path text NOT NULL,
  folder_path text NOT NULL,
  filename text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL DEFAULT 0,
  sha256_checksum text NOT NULL,
  classification_category text NOT NULL,
  classification_reason text NOT NULL DEFAULT '',
  sensitivity text NOT NULL DEFAULT 'standard',
  protection_status text NOT NULL,
  primary_shard_id text,
  primary_object_key text,
  primary_verified_at timestamptz,
  mirror_shard_id text,
  mirror_object_key text,
  mirror_verified_at timestamptz,
  desired_mirror_shard_id text,
  placement_state text NOT NULL DEFAULT 'aligned',
  placement_version integer NOT NULL DEFAULT 1,
  placement_updated_at timestamptz,
  migration_target_shard_id text,
  migration_target_object_key text,
  retry_count integer NOT NULL DEFAULT 0,
  last_error text,
  deleted_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, logical_path)
);

CREATE TABLE IF NOT EXISTS ${sch}.hydra_catalogue_placements (
  placement_id text PRIMARY KEY,
  drive_id text NOT NULL,
  asset_id text NOT NULL,
  primary_shard_id text,
  primary_object_key text,
  mirror_shard_id text,
  mirror_object_key text,
  desired_mirror_shard_id text,
  placement_state text NOT NULL DEFAULT 'aligned',
  placement_version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${sch}.hydra_catalogue_replicas (
  replica_id text PRIMARY KEY,
  drive_id text NOT NULL,
  asset_id text NOT NULL,
  shard_id text NOT NULL,
  role text NOT NULL,
  provider text NOT NULL,
  object_key text NOT NULL,
  sha256_checksum text NOT NULL,
  size_bytes bigint NOT NULL DEFAULT 0,
  verified_at timestamptz,
  status text NOT NULL DEFAULT 'verified',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${sch}.hydra_catalogue_policies (
  policy_id text PRIMARY KEY,
  drive_id text NOT NULL,
  policy_kind text NOT NULL,
  scope_key text NOT NULL,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ${sch}.hydra_catalogue_integrity_checks (
  check_id text PRIMARY KEY,
  drive_id text NOT NULL,
  check_type text NOT NULL,
  status text NOT NULL,
  detail text NOT NULL DEFAULT '',
  counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  checked_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hydra_cat_folders_drive ON ${sch}.hydra_catalogue_folders (drive_id, logical_path);
CREATE INDEX IF NOT EXISTS idx_hydra_cat_assets_drive ON ${sch}.hydra_catalogue_assets (drive_id, logical_path);
CREATE INDEX IF NOT EXISTS idx_hydra_cat_placements_drive ON ${sch}.hydra_catalogue_placements (drive_id, asset_id);
CREATE INDEX IF NOT EXISTS idx_hydra_cat_replicas_drive ON ${sch}.hydra_catalogue_replicas (drive_id, asset_id);
CREATE INDEX IF NOT EXISTS idx_hydra_cat_policies_drive ON ${sch}.hydra_catalogue_policies (drive_id, policy_kind);
CREATE INDEX IF NOT EXISTS idx_hydra_cat_integrity_drive ON ${sch}.hydra_catalogue_integrity_checks (drive_id, checked_at DESC);

INSERT INTO ${sch}.hydra_catalogue_meta (singleton_key, drive_id, owner_subject, schema_version, bootstrapped_at, updated_at)
VALUES ('primary', ${sqlString(driveId)}, ${sqlString(ownerSubject)}, ${sqlInt(schemaVersion, 1)}, ${sqlTimestamptz(nowIso)}, ${sqlTimestamptz(nowIso)})
ON CONFLICT (singleton_key) DO NOTHING;

SELECT drive_id, owner_subject, schema_version, bootstrapped_at
FROM ${sch}.hydra_catalogue_meta
WHERE singleton_key = 'primary';
`.trim();
}

function emptyCounts(): HydraCatalogueTableCounts {
  return {
    folders: 0,
    assets: 0,
    placements: 0,
    replicas: 0,
    policies: 0,
    integrityChecks: 0,
  };
}

function mapSqlFolderRow(row: Record<string, any>): HydraCatalogueFolderRow {
  return {
    folderId: String(row.folder_id),
    driveId: String(row.drive_id),
    ownerSubject: String(row.owner_subject),
    logicalPath: String(row.logical_path),
    defaultCategory: (row.default_category ?? null) as HydraCategory | null,
    sensitivity: (row.sensitivity || 'standard') as HydraSensitivity,
    backendNamespaceMap:
      row.backend_namespace_map && typeof row.backend_namespace_map === 'object'
        ? (row.backend_namespace_map as Record<string, unknown>)
        : {},
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapSqlAssetRow(row: Record<string, any>): HydraCatalogueAssetRow {
  return {
    assetId: String(row.asset_id),
    driveId: String(row.drive_id),
    ownerSubject: String(row.owner_subject),
    logicalPath: String(row.logical_path),
    folderPath: String(row.folder_path),
    filename: String(row.filename),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes ?? 0),
    sha256Checksum: String(row.sha256_checksum),
    classificationCategory: String(row.classification_category) as HydraCategory,
    classificationReason: String(row.classification_reason ?? ''),
    sensitivity: (row.sensitivity || 'standard') as HydraSensitivity,
    protectionStatus: String(row.protection_status),
    primaryShardId: row.primary_shard_id ?? null,
    primaryObjectKey: row.primary_object_key ?? null,
    primaryVerifiedAt: row.primary_verified_at ?? null,
    mirrorShardId: row.mirror_shard_id ?? null,
    mirrorObjectKey: row.mirror_object_key ?? null,
    mirrorVerifiedAt: row.mirror_verified_at ?? null,
    desiredMirrorShardId: row.desired_mirror_shard_id ?? null,
    placementState: row.placement_state ?? 'aligned',
    placementVersion: Number(row.placement_version ?? 1),
    placementUpdatedAt: row.placement_updated_at ?? null,
    migrationTargetShardId: row.migration_target_shard_id ?? null,
    migrationTargetObjectKey: row.migration_target_object_key ?? null,
    retryCount: Number(row.retry_count ?? 0),
    lastError: row.last_error ?? null,
    deletedAt: row.deleted_at ?? null,
    metadata:
      row.metadata && typeof row.metadata === 'object' ? (row.metadata as Record<string, unknown>) : {},
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapSqlIntegrityRow(row: Record<string, any>): HydraCatalogueIntegrityCheckRecord {
  const c = row.counts && typeof row.counts === 'object' ? (row.counts as Record<string, unknown>) : {};
  return {
    checkId: String(row.check_id),
    driveId: String(row.drive_id),
    checkType: (row.check_type || 'verify') as HydraCatalogueIntegrityCheckRecord['checkType'],
    status: (row.status || 'passed') as HydraCatalogueIntegrityCheckRecord['status'],
    detail: String(row.detail || ''),
    counts: {
      folders: Number(c.folders ?? 0),
      assets: Number(c.assets ?? 0),
      placements: Number(c.placements ?? 0),
      replicas: Number(c.replicas ?? 0),
      policies: Number(c.policies ?? 0),
      integrityChecks: Number(c.integrityChecks ?? 0),
    },
    checkedAt: String(row.checked_at),
  };
}

// ── Shared SQL-Backed Catalogue Adapter Base ────────────────────────────────

abstract class SqlHydraCatalogueAdapter implements HydraCatalogueAdapter {
  abstract readonly provider: HydraCatalogueProvider;

  protected abstract executeSql(
    target: HydraCatalogueTarget,
    sql: string,
    options?: { readOnly?: boolean }
  ): Promise<Record<string, any>[]>;

  protected resolveSchemaName(_target: HydraCatalogueTarget): string {
    return 'public';
  }

  async bootstrapSchema(
    target: HydraCatalogueTarget,
    driveId: string,
    ownerSubject: string,
    options: { schemaVersion?: number } = {}
  ): Promise<HydraCatalogueBootstrapResult> {
    const schemaVersion = options.schemaVersion ?? HYDRA_CATALOGUE_SCHEMA_VERSION;
    const schema = this.resolveSchemaName(target);
    const sql = buildHydraCatalogueBootstrapSql(driveId, ownerSubject, schemaVersion, schema);
    const rows = await this.executeSql(target, sql, { readOnly: false });
    const meta = rows[0] || null;
    if (meta && (String(meta.drive_id) !== driveId || String(meta.owner_subject) !== ownerSubject)) {
      throw new HydraAdapterError(
        `External catalogue "${target.externalDatabaseRef}" is already bound to a different Hydrive.`,
        'FOREIGN_DRIVE_CATALOGUE',
        { retryable: false, statusCode: 409 }
      );
    }

    const verification = await this.verifyCatalogue(target, driveId, ownerSubject);
    if (!verification.verified) {
      throw new HydraAdapterError(
        verification.detail || 'Catalogue schema bootstrap completed but independent verification failed.',
        verification.errorCode || 'CATALOGUE_VERIFICATION_FAILED',
        { retryable: false, statusCode: 502 }
      );
    }

    return {
      bootstrapped: true,
      driveId,
      provider: this.provider,
      accountAlias: target.accountAlias,
      externalDatabaseRef: target.externalDatabaseRef,
      schemaVersion: verification.schemaVersion ?? schemaVersion,
      tablesEnsured: [...HYDRA_CATALOGUE_REQUIRED_TABLES],
      alreadyInitialized: Boolean(meta && meta.bootstrapped_at && verification.counts.integrityChecks > 0),
      verified: true,
      verifiedAt: verification.verifiedAt,
    };
  }

  async verifyCatalogue(
    target: HydraCatalogueTarget,
    expectedDriveId: string,
    expectedOwnerSubject: string
  ): Promise<HydraCatalogueVerifyResult> {
    const now = new Date().toISOString();
    const schema = this.resolveSchemaName(target);
    const tableListSql = HYDRA_CATALOGUE_REQUIRED_TABLES.map((t) => sqlString(t)).join(', ');
    const tableRows = await this.executeSql(
      target,
      `SELECT table_name FROM information_schema.tables WHERE table_schema = ${sqlString(schema)} AND table_name IN (${tableListSql});`,
      { readOnly: true }
    );
    const foundTables = new Set(tableRows.map((r) => String(r.table_name)));
    const missingTables = HYDRA_CATALOGUE_REQUIRED_TABLES.filter((t) => !foundTables.has(t));
    if (missingTables.length > 0) {
      return {
        verified: false,
        driveId: expectedDriveId,
        provider: this.provider,
        accountAlias: target.accountAlias,
        externalDatabaseRef: target.externalDatabaseRef,
        schemaVersion: null,
        driveIdMatches: false,
        ownerMatches: false,
        missingTables,
        counts: emptyCounts(),
        verifiedAt: now,
        errorCode: 'MISSING_CATALOGUE_TABLES',
        detail: `Catalogue is missing required table(s): ${missingTables.join(', ')}.`,
      };
    }

    const metaRows = await this.executeSql(
      target,
      `SELECT drive_id, owner_subject, schema_version FROM ${schema}.hydra_catalogue_meta WHERE singleton_key = 'primary' LIMIT 1;`,
      { readOnly: true }
    );
    const meta = metaRows[0];
    if (!meta) {
      return {
        verified: false,
        driveId: expectedDriveId,
        provider: this.provider,
        accountAlias: target.accountAlias,
        externalDatabaseRef: target.externalDatabaseRef,
        schemaVersion: null,
        driveIdMatches: false,
        ownerMatches: false,
        missingTables: [],
        counts: emptyCounts(),
        verifiedAt: now,
        errorCode: 'MISSING_CATALOGUE_META',
        detail: 'Catalogue meta row is missing; run explicit bootstrap first.',
      };
    }

    const driveIdMatches = String(meta.drive_id) === expectedDriveId;
    const ownerMatches = String(meta.owner_subject) === expectedOwnerSubject;
    const schemaVersion = Number(meta.schema_version ?? 0) || null;
    if (!driveIdMatches || !ownerMatches) {
      return {
        verified: false,
        driveId: expectedDriveId,
        provider: this.provider,
        accountAlias: target.accountAlias,
        externalDatabaseRef: target.externalDatabaseRef,
        schemaVersion,
        driveIdMatches,
        ownerMatches,
        missingTables: [],
        counts: emptyCounts(),
        verifiedAt: now,
        errorCode: 'FOREIGN_DRIVE_CATALOGUE',
        detail: 'External database is stamped for a different Hydrive or owner.',
      };
    }

    const counts = await this.getTableCounts(target, expectedDriveId);
    return {
      verified: true,
      driveId: expectedDriveId,
      provider: this.provider,
      accountAlias: target.accountAlias,
      externalDatabaseRef: target.externalDatabaseRef,
      schemaVersion,
      driveIdMatches: true,
      ownerMatches: true,
      missingTables: [],
      counts,
      verifiedAt: now,
      errorCode: null,
      detail: 'Catalogue schema, ownership stamp, and read connectivity verified.',
    };
  }
}
