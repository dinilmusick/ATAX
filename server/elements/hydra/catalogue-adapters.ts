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

  async listFolders(target: HydraCatalogueTarget, driveId: string): Promise<HydraCatalogueFolderRow[]> {
    const schema = this.resolveSchemaName(target);
    const rows = await this.executeSql(
      target,
      `SELECT * FROM ${schema}.hydra_catalogue_folders WHERE drive_id = ${sqlString(driveId)} ORDER BY logical_path ASC;`,
      { readOnly: true }
    );
    return rows.map(mapSqlFolderRow);
  }

  async upsertFolder(target: HydraCatalogueTarget, folder: HydraCatalogueFolderRow): Promise<HydraCatalogueFolderRow> {
    const schema = this.resolveSchemaName(target);
    const rows = await this.executeSql(
      target,
      `INSERT INTO ${schema}.hydra_catalogue_folders
        (folder_id, drive_id, owner_subject, logical_path, default_category, sensitivity, backend_namespace_map, created_at, updated_at)
       VALUES
        (${sqlString(folder.folderId)}, ${sqlString(folder.driveId)}, ${sqlString(folder.ownerSubject)}, ${sqlString(folder.logicalPath)},
         ${sqlString(folder.defaultCategory)}, ${sqlString(folder.sensitivity)}, ${sqlJsonb(folder.backendNamespaceMap)},
         ${sqlTimestamptz(folder.createdAt)}, ${sqlTimestamptz(folder.updatedAt)})
       ON CONFLICT (drive_id, logical_path) DO UPDATE SET
        default_category = EXCLUDED.default_category,
        sensitivity = EXCLUDED.sensitivity,
        backend_namespace_map = EXCLUDED.backend_namespace_map,
        updated_at = EXCLUDED.updated_at
       RETURNING *;`,
      { readOnly: false }
    );
    return rows[0] ? mapSqlFolderRow(rows[0]) : { ...folder };
  }

  async listAssets(target: HydraCatalogueTarget, driveId: string): Promise<HydraCatalogueAssetRow[]> {
    const schema = this.resolveSchemaName(target);
    const rows = await this.executeSql(
      target,
      `SELECT * FROM ${schema}.hydra_catalogue_assets WHERE drive_id = ${sqlString(driveId)} ORDER BY logical_path ASC;`,
      { readOnly: true }
    );
    return rows.map(mapSqlAssetRow);
  }

  async getAsset(
    target: HydraCatalogueTarget,
    driveId: string,
    assetId: string
  ): Promise<HydraCatalogueAssetRow | null> {
    const schema = this.resolveSchemaName(target);
    const rows = await this.executeSql(
      target,
      `SELECT * FROM ${schema}.hydra_catalogue_assets WHERE drive_id = ${sqlString(driveId)} AND asset_id = ${sqlString(assetId)} LIMIT 1;`,
      { readOnly: true }
    );
    return rows[0] ? mapSqlAssetRow(rows[0]) : null;
  }

  async getAssetByPath(
    target: HydraCatalogueTarget,
    driveId: string,
    logicalPath: string
  ): Promise<HydraCatalogueAssetRow | null> {
    const schema = this.resolveSchemaName(target);
    const rows = await this.executeSql(
      target,
      `SELECT * FROM ${schema}.hydra_catalogue_assets WHERE drive_id = ${sqlString(driveId)} AND logical_path = ${sqlString(logicalPath)} LIMIT 1;`,
      { readOnly: true }
    );
    return rows[0] ? mapSqlAssetRow(rows[0]) : null;
  }

  async upsertAsset(target: HydraCatalogueTarget, asset: HydraCatalogueAssetRow): Promise<HydraCatalogueAssetRow> {
    const schema = this.resolveSchemaName(target);
    const rows = await this.executeSql(
      target,
      `INSERT INTO ${schema}.hydra_catalogue_assets (
        asset_id, drive_id, owner_subject, logical_path, folder_path, filename, mime_type,
        size_bytes, sha256_checksum, classification_category, classification_reason, sensitivity,
        protection_status, primary_shard_id, primary_object_key, primary_verified_at,
        mirror_shard_id, mirror_object_key, mirror_verified_at, desired_mirror_shard_id,
        placement_state, placement_version, placement_updated_at, migration_target_shard_id,
        migration_target_object_key, retry_count, last_error, deleted_at, metadata, created_at, updated_at
      ) VALUES (
        ${sqlString(asset.assetId)}, ${sqlString(asset.driveId)}, ${sqlString(asset.ownerSubject)},
        ${sqlString(asset.logicalPath)}, ${sqlString(asset.folderPath)}, ${sqlString(asset.filename)},
        ${sqlString(asset.mimeType)}, ${sqlInt(asset.sizeBytes, 0)}, ${sqlString(asset.sha256Checksum)},
        ${sqlString(asset.classificationCategory)}, ${sqlString(asset.classificationReason)}, ${sqlString(asset.sensitivity)},
        ${sqlString(asset.protectionStatus)}, ${sqlString(asset.primaryShardId)}, ${sqlString(asset.primaryObjectKey)},
        ${sqlTimestamptz(asset.primaryVerifiedAt)}, ${sqlString(asset.mirrorShardId)}, ${sqlString(asset.mirrorObjectKey)},
        ${sqlTimestamptz(asset.mirrorVerifiedAt)}, ${sqlString(asset.desiredMirrorShardId ?? null)},
        ${sqlString(asset.placementState ?? 'aligned')}, ${sqlInt(asset.placementVersion ?? 1, 1)},
        ${sqlTimestamptz(asset.placementUpdatedAt ?? asset.updatedAt)}, ${sqlString(asset.migrationTargetShardId ?? null)},
        ${sqlString(asset.migrationTargetObjectKey ?? null)}, ${sqlInt(asset.retryCount ?? 0, 0)},
        ${sqlString(asset.lastError ?? null)}, ${sqlTimestamptz(asset.deletedAt)}, ${sqlJsonb(asset.metadata)},
        ${sqlTimestamptz(asset.createdAt)}, ${sqlTimestamptz(asset.updatedAt)}
      )
      ON CONFLICT (asset_id) DO UPDATE SET
        logical_path = EXCLUDED.logical_path,
        folder_path = EXCLUDED.folder_path,
        filename = EXCLUDED.filename,
        mime_type = EXCLUDED.mime_type,
        size_bytes = EXCLUDED.size_bytes,
        sha256_checksum = EXCLUDED.sha256_checksum,
        classification_category = EXCLUDED.classification_category,
        classification_reason = EXCLUDED.classification_reason,
        sensitivity = EXCLUDED.sensitivity,
        protection_status = EXCLUDED.protection_status,
        primary_shard_id = EXCLUDED.primary_shard_id,
        primary_object_key = EXCLUDED.primary_object_key,
        primary_verified_at = EXCLUDED.primary_verified_at,
        mirror_shard_id = EXCLUDED.mirror_shard_id,
        mirror_object_key = EXCLUDED.mirror_object_key,
        mirror_verified_at = EXCLUDED.mirror_verified_at,
        desired_mirror_shard_id = EXCLUDED.desired_mirror_shard_id,
        placement_state = EXCLUDED.placement_state,
        placement_version = EXCLUDED.placement_version,
        placement_updated_at = EXCLUDED.placement_updated_at,
        migration_target_shard_id = EXCLUDED.migration_target_shard_id,
        migration_target_object_key = EXCLUDED.migration_target_object_key,
        retry_count = EXCLUDED.retry_count,
        last_error = EXCLUDED.last_error,
        deleted_at = EXCLUDED.deleted_at,
        metadata = EXCLUDED.metadata,
        updated_at = EXCLUDED.updated_at
      RETURNING *;`,
      { readOnly: false }
    );
    return rows[0] ? mapSqlAssetRow(rows[0]) : { ...asset };
  }

  async upsertPlacements(
    target: HydraCatalogueTarget,
    driveId: string,
    placements: HydraCataloguePlacementRow[]
  ): Promise<number> {
    if (placements.length === 0) return 0;
    const schema = this.resolveSchemaName(target);
    const statements = placements.map(
      (p) => `INSERT INTO ${schema}.hydra_catalogue_placements
        (placement_id, drive_id, asset_id, primary_shard_id, primary_object_key, mirror_shard_id, mirror_object_key, desired_mirror_shard_id, placement_state, placement_version, updated_at)
       VALUES
        (${sqlString(p.placementId)}, ${sqlString(driveId)}, ${sqlString(p.assetId)}, ${sqlString(p.primaryShardId)},
         ${sqlString(p.primaryObjectKey)}, ${sqlString(p.mirrorShardId)}, ${sqlString(p.mirrorObjectKey)},
         ${sqlString(p.desiredMirrorShardId)}, ${sqlString(p.placementState)}, ${sqlInt(p.placementVersion, 1)}, ${sqlTimestamptz(p.updatedAt)})
       ON CONFLICT (placement_id) DO UPDATE SET
        primary_shard_id = EXCLUDED.primary_shard_id,
        primary_object_key = EXCLUDED.primary_object_key,
        mirror_shard_id = EXCLUDED.mirror_shard_id,
        mirror_object_key = EXCLUDED.mirror_object_key,
        desired_mirror_shard_id = EXCLUDED.desired_mirror_shard_id,
        placement_state = EXCLUDED.placement_state,
        placement_version = EXCLUDED.placement_version,
        updated_at = EXCLUDED.updated_at;`
    );
    await this.executeSql(target, statements.join('\n'), { readOnly: false });
    return placements.length;
  }

  async upsertReplicas(
    target: HydraCatalogueTarget,
    driveId: string,
    replicas: HydraCatalogueReplicaRow[]
  ): Promise<number> {
    if (replicas.length === 0) return 0;
    const schema = this.resolveSchemaName(target);
    const statements = replicas.map(
      (r) => `INSERT INTO ${schema}.hydra_catalogue_replicas
        (replica_id, drive_id, asset_id, shard_id, role, provider, object_key, sha256_checksum, size_bytes, verified_at, status, updated_at)
       VALUES
        (${sqlString(r.replicaId)}, ${sqlString(driveId)}, ${sqlString(r.assetId)}, ${sqlString(r.shardId)},
         ${sqlString(r.role)}, ${sqlString(r.provider)}, ${sqlString(r.objectKey)}, ${sqlString(r.sha256Checksum)},
         ${sqlInt(r.sizeBytes, 0)}, ${sqlTimestamptz(r.verifiedAt)}, ${sqlString(r.status)}, ${sqlTimestamptz(r.updatedAt)})
       ON CONFLICT (replica_id) DO UPDATE SET
        shard_id = EXCLUDED.shard_id,
        role = EXCLUDED.role,
        provider = EXCLUDED.provider,
        object_key = EXCLUDED.object_key,
        sha256_checksum = EXCLUDED.sha256_checksum,
        size_bytes = EXCLUDED.size_bytes,
        verified_at = EXCLUDED.verified_at,
        status = EXCLUDED.status,
        updated_at = EXCLUDED.updated_at;`
    );
    await this.executeSql(target, statements.join('\n'), { readOnly: false });
    return replicas.length;
  }

  async upsertPolicies(
    target: HydraCatalogueTarget,
    driveId: string,
    policies: HydraCataloguePolicyRow[]
  ): Promise<number> {
    if (policies.length === 0) return 0;
    const schema = this.resolveSchemaName(target);
    const statements = policies.map(
      (p) => `INSERT INTO ${schema}.hydra_catalogue_policies
        (policy_id, drive_id, policy_kind, scope_key, config, updated_at)
       VALUES
        (${sqlString(p.policyId)}, ${sqlString(driveId)}, ${sqlString(p.policyKind)}, ${sqlString(p.scopeKey)},
         ${sqlJsonb(p.config)}, ${sqlTimestamptz(p.updatedAt)})
       ON CONFLICT (policy_id) DO UPDATE SET
        policy_kind = EXCLUDED.policy_kind,
        scope_key = EXCLUDED.scope_key,
        config = EXCLUDED.config,
        updated_at = EXCLUDED.updated_at;`
    );
    await this.executeSql(target, statements.join('\n'), { readOnly: false });
    return policies.length;
  }

  async recordIntegrityCheck(
    target: HydraCatalogueTarget,
    check: HydraCatalogueIntegrityCheckRecord
  ): Promise<HydraCatalogueIntegrityCheckRecord> {
    const schema = this.resolveSchemaName(target);
    const rows = await this.executeSql(
      target,
      `INSERT INTO ${schema}.hydra_catalogue_integrity_checks
        (check_id, drive_id, check_type, status, detail, counts, checked_at)
       VALUES
        (${sqlString(check.checkId)}, ${sqlString(check.driveId)}, ${sqlString(check.checkType)},
         ${sqlString(check.status)}, ${sqlString(check.detail)}, ${sqlJsonb(check.counts)}, ${sqlTimestamptz(check.checkedAt)})
       ON CONFLICT (check_id) DO UPDATE SET
        status = EXCLUDED.status,
        detail = EXCLUDED.detail,
        counts = EXCLUDED.counts,
        checked_at = EXCLUDED.checked_at
       RETURNING *;`,
      { readOnly: false }
    );
    return rows[0] ? mapSqlIntegrityRow(rows[0]) : { ...check };
  }

  async listIntegrityChecks(
    target: HydraCatalogueTarget,
    driveId: string,
    limit = 20
  ): Promise<HydraCatalogueIntegrityCheckRecord[]> {
    const schema = this.resolveSchemaName(target);
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = await this.executeSql(
      target,
      `SELECT * FROM ${schema}.hydra_catalogue_integrity_checks WHERE drive_id = ${sqlString(driveId)} ORDER BY checked_at DESC LIMIT ${safeLimit};`,
      { readOnly: true }
    );
    return rows.map(mapSqlIntegrityRow);
  }

  async getTableCounts(target: HydraCatalogueTarget, driveId: string): Promise<HydraCatalogueTableCounts> {
    const schema = this.resolveSchemaName(target);
    const d = sqlString(driveId);
    const rows = await this.executeSql(
      target,
      `SELECT
        (SELECT COUNT(*)::int FROM ${schema}.hydra_catalogue_folders WHERE drive_id = ${d}) AS folders,
        (SELECT COUNT(*)::int FROM ${schema}.hydra_catalogue_assets WHERE drive_id = ${d}) AS assets,
        (SELECT COUNT(*)::int FROM ${schema}.hydra_catalogue_placements WHERE drive_id = ${d}) AS placements,
        (SELECT COUNT(*)::int FROM ${schema}.hydra_catalogue_replicas WHERE drive_id = ${d}) AS replicas,
        (SELECT COUNT(*)::int FROM ${schema}.hydra_catalogue_policies WHERE drive_id = ${d}) AS policies,
        (SELECT COUNT(*)::int FROM ${schema}.hydra_catalogue_integrity_checks WHERE drive_id = ${d}) AS integrity_checks;`,
      { readOnly: true }
    );
    const r = rows[0] || {};
    return {
      folders: Number(r.folders ?? 0),
      assets: Number(r.assets ?? 0),
      placements: Number(r.placements ?? 0),
      replicas: Number(r.replicas ?? 0),
      policies: Number(r.policies ?? 0),
      integrityChecks: Number(r.integrity_checks ?? 0),
    };
  }
}

// ── Live Supabase Postgres Catalogue Adapter ────────────────────────────────

export interface SupabaseCatalogueTargetRef {
  projectRef: string;
  schema: string;
}

export function parseSupabaseCatalogueRef(externalDatabaseRef: string): SupabaseCatalogueTargetRef {
  const raw = String(externalDatabaseRef || '').trim();
  const [refPart, schemaPart] = raw.split(':');
  const projectRef = (refPart || '').trim();
  if (!/^[a-z0-9_-]{4,64}$/i.test(projectRef)) {
    throw new HydraAdapterError(
      'Invalid Supabase externalDatabaseRef; expected "<project_ref>" or "<project_ref>:<schema>".',
      'INVALID_DATABASE_REF',
      { retryable: false, statusCode: 400 }
    );
  }
  return {
    projectRef,
    schema: assertSafeSchemaName(schemaPart || 'public'),
  };
}

export class SupabaseCatalogueAdapter extends SqlHydraCatalogueAdapter {
  readonly provider = 'supabase_db' as const;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;
  private readonly tokenResolver: LiveGitTokenResolver;
  private readonly apiBase: string;

  constructor(
    env: Record<string, string | undefined>,
    fetchImpl: typeof fetch = fetch,
    tokenResolver: LiveGitTokenResolver = resolveVaultTokenFromEnv,
    apiBase = 'https://api.supabase.com/v1'
  ) {
    super();
    this.env = env;
    this.fetchImpl =
      fetchImpl === globalThis.fetch
        ? (input, init) => globalThis.fetch(input, init)
        : (input, init) => fetchImpl(input, init);
    this.tokenResolver = tokenResolver;
    this.apiBase = apiBase.replace(/\/+$/, '');
  }

  protected override resolveSchemaName(target: HydraCatalogueTarget): string {
    return parseSupabaseCatalogueRef(target.externalDatabaseRef).schema;
  }

  private requireToken(accountAlias: string): string {
    const token = this.tokenResolver('supabase_db', accountAlias, this.env);
    if (!token) {
      throw new HydraAdapterError(
        `No Vault credential available for Supabase account "${accountAlias}".`,
        'CREDENTIAL_UNAVAILABLE',
        { retryable: false, statusCode: 401 }
      );
    }
    return token;
  }

  protected async executeSql(
    target: HydraCatalogueTarget,
    sql: string,
    options: { readOnly?: boolean } = {}
  ): Promise<Record<string, any>[]> {
    const token = this.requireToken(target.accountAlias);
    const { projectRef } = parseSupabaseCatalogueRef(target.externalDatabaseRef);
    const endpoint = options.readOnly ? 'database/query/read-only' : 'database/query';
    const url = `${this.apiBase}/projects/${encodeURIComponent(projectRef)}/${endpoint}`;

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'ATAX-Hydra-Catalogue/1.0',
      },
      body: JSON.stringify({ query: sql }),
    });

    if (!resp.ok) {
      const code =
        resp.status === 401 || resp.status === 403
          ? 'CREDENTIAL_UNAUTHORIZED'
          : resp.status === 404
            ? 'DATABASE_NOT_FOUND'
            : resp.status >= 500
              ? 'PROVIDER_OUTAGE'
              : 'CATALOGUE_QUERY_FAILED';
      throw new HydraAdapterError(
        `Supabase catalogue query failed with HTTP ${resp.status} for project "${projectRef}".`,
        code,
        { retryable: resp.status >= 500 || resp.status === 429, statusCode: resp.status }
      );
    }

    const parsed = await resp.json().catch(() => []);
    if (Array.isArray(parsed)) return parsed as Record<string, any>[];
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as any).rows)) {
      return (parsed as any).rows as Record<string, any>[];
    }
    return [];
  }
}

// ── Live Neon Postgres Catalogue Adapter ────────────────────────────────────

export interface NeonCatalogueTargetRef {
  projectId: string;
  branchId: string | null;
  databaseName: string;
  roleName: string;
  schema: string;
}

export function parseNeonCatalogueRef(externalDatabaseRef: string): NeonCatalogueTargetRef {
  const raw = String(externalDatabaseRef || '').trim();
  // Supports:
  //   "<project_id>"
  //   "<project_id>/<branch_id>/<database_name>"
  //   "<project_id>/<branch_id>/<database_name>:<role_name>"
  //   "<project_id>:<database_name>:<role_name>"
  let projectId = '';
  let branchId: string | null = null;
  let databaseName = 'neondb';
  let roleName = 'neondb_owner';
  const schema = 'public';

  if (raw.includes('/')) {
    const [p, b, dbAndRole] = raw.split('/');
    projectId = (p || '').trim();
    branchId = (b || '').trim() || null;
    if (dbAndRole) {
      const [db, role] = dbAndRole.split(':');
      if (db?.trim()) databaseName = db.trim();
      if (role?.trim()) roleName = role.trim();
    }
  } else if (raw.includes(':')) {
    const [p, db, role] = raw.split(':');
    projectId = (p || '').trim();
    if (db?.trim()) databaseName = db.trim();
    if (role?.trim()) roleName = role.trim();
  } else {
    projectId = raw;
  }

  if (!/^[A-Za-z0-9_-]{2,128}$/.test(projectId)) {
    throw new HydraAdapterError(
      'Invalid Neon externalDatabaseRef; expected "<project_id>" or "<project_id>/<branch_id>/<database>".',
      'INVALID_DATABASE_REF',
      { retryable: false, statusCode: 400 }
    );
  }
  return { projectId, branchId, databaseName, roleName, schema };
}

export class NeonCatalogueAdapter extends SqlHydraCatalogueAdapter {
  readonly provider = 'neon' as const;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;
  private readonly tokenResolver: LiveGitTokenResolver;
  private readonly apiBase: string;
  // Ephemeral in-memory cache of resolved connection host/URI (never persisted or serialized).
  private readonly resolvedEndpoints = new Map<string, { host: string; connectionString: string; expiresAt: number }>();

  constructor(
    env: Record<string, string | undefined>,
    fetchImpl: typeof fetch = fetch,
    tokenResolver: LiveGitTokenResolver = resolveVaultTokenFromEnv,
    apiBase = 'https://console.neon.tech/api/v2'
  ) {
    super();
    this.env = env;
    this.fetchImpl =
      fetchImpl === globalThis.fetch
        ? (input, init) => globalThis.fetch(input, init)
        : (input, init) => fetchImpl(input, init);
    this.tokenResolver = tokenResolver;
    this.apiBase = apiBase.replace(/\/+$/, '');
  }

  private requireToken(accountAlias: string): string {
    const token = this.tokenResolver('neon', accountAlias, this.env);
    if (!token) {
      throw new HydraAdapterError(
        `No Vault credential available for Neon account "${accountAlias}".`,
        'CREDENTIAL_UNAVAILABLE',
        { retryable: false, statusCode: 401 }
      );
    }
    return token;
  }

  private async resolveNeonSqlEndpoint(
    target: HydraCatalogueTarget,
    token: string
  ): Promise<{ host: string; connectionString: string }> {
    const cacheKey = `${target.accountAlias}::${target.externalDatabaseRef}`;
    const cached = this.resolvedEndpoints.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { host: cached.host, connectionString: cached.connectionString };
    }

    const parsed = parseNeonCatalogueRef(target.externalDatabaseRef);
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'User-Agent': 'ATAX-Hydra-Catalogue/1.0',
    };

    const qs = new URLSearchParams({
      database_name: parsed.databaseName,
      role_name: parsed.roleName,
    });
    if (parsed.branchId) qs.set('branch_id', parsed.branchId);

    const uriResp = await this.fetchImpl(
      `${this.apiBase}/projects/${encodeURIComponent(parsed.projectId)}/connection_uri?${qs.toString()}`,
      { method: 'GET', headers }
    );
    if (!uriResp.ok) {
      throw new HydraAdapterError(
        `Neon connection resolution failed with HTTP ${uriResp.status} for project "${parsed.projectId}".`,
        uriResp.status === 401 || uriResp.status === 403 ? 'CREDENTIAL_UNAUTHORIZED' : 'PROVIDER_OUTAGE',
        { retryable: uriResp.status >= 500, statusCode: uriResp.status }
      );
    }
    const uriPayload = (await uriResp.json().catch(() => ({}))) as { uri?: string };
    const connectionString = String(uriPayload.uri || '').trim();
    if (!connectionString || !/^postgres(?:ql)?:\/\//i.test(connectionString)) {
      throw new HydraAdapterError(
        `Neon API did not return a valid connection target for project "${parsed.projectId}".`,
        'DATABASE_NOT_FOUND',
        { retryable: false, statusCode: 502 }
      );
    }

    let host = '';
    try {
      const u = new URL(connectionString);
      host = u.hostname;
    } catch {
      throw new HydraAdapterError(
        `Neon returned an unparseable endpoint host for project "${parsed.projectId}".`,
        'CATALOGUE_QUERY_FAILED',
        { retryable: false, statusCode: 502 }
      );
    }

    this.resolvedEndpoints.set(cacheKey, {
      host,
      connectionString,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });
    return { host, connectionString };
  }

  protected async executeSql(
    target: HydraCatalogueTarget,
    sql: string,
    _options: { readOnly?: boolean } = {}
  ): Promise<Record<string, any>[]> {
    const token = this.requireToken(target.accountAlias);
    const { host, connectionString } = await this.resolveNeonSqlEndpoint(target, token);

    const resp = await this.fetchImpl(`https://${host}/sql`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Neon-Connection-String': connectionString,
        'User-Agent': 'ATAX-Hydra-Catalogue/1.0',
      },
      body: JSON.stringify({ query: sql, params: [] }),
    });

    if (!resp.ok) {
      const code =
        resp.status === 401 || resp.status === 403
          ? 'CREDENTIAL_UNAUTHORIZED'
          : resp.status >= 500
            ? 'PROVIDER_OUTAGE'
            : 'CATALOGUE_QUERY_FAILED';
      throw new HydraAdapterError(
        `Neon SQL-over-HTTP query failed with HTTP ${resp.status} for "${target.externalDatabaseRef}".`,
        code,
        { retryable: resp.status >= 500 || resp.status === 429, statusCode: resp.status }
      );
    }

    const parsed = (await resp.json().catch(() => ({}))) as { rows?: Record<string, any>[] } | Record<string, any>[];
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.rows)) return parsed.rows;
    return [];
  }
}

// ── Deterministic In-Memory External Catalogue Cluster (Tests & Local Dev) ──

export interface InMemoryCatalogueFaultConfig {
  offline?: boolean;
  failRead?: boolean;
  failWrite?: boolean;
  authError?: boolean;
  missingTables?: string[];
  corruptDriveId?: string;
  corruptOwnerSubject?: string;
}

interface InMemoryCatalogueDatabase {
  meta: {
    driveId: string;
    ownerSubject: string;
    schemaVersion: number;
    bootstrappedAt: string;
  } | null;
  tables: Set<string>;
  folders: Map<string, HydraCatalogueFolderRow>;
  assets: Map<string, HydraCatalogueAssetRow>;
  placements: Map<string, HydraCataloguePlacementRow>;
  replicas: Map<string, HydraCatalogueReplicaRow>;
  policies: Map<string, HydraCataloguePolicyRow>;
  integrityChecks: Map<string, HydraCatalogueIntegrityCheckRecord>;
}

export class InMemoryHydraCatalogueCluster {
  private readonly databases = new Map<string, InMemoryCatalogueDatabase>();
  private readonly faults = new Map<string, InMemoryCatalogueFaultConfig>();
  readonly operationLog: Array<{ op: string; targetKey: string; driveId?: string; at: string }> = [];

  keyFor(target: HydraCatalogueTarget): string {
    const k = buildHydraCatalogueTargetKey(target.provider, target.accountAlias, target.externalDatabaseRef);
    if (!k) {
      throw new HydraAdapterError('Invalid external catalogue target.', 'INVALID_DATABASE_REF', {
        retryable: false,
        statusCode: 400,
      });
    }
    return k;
  }

  setFault(target: HydraCatalogueTarget, fault: InMemoryCatalogueFaultConfig | null): void {
    const k = this.keyFor(target);
    if (!fault) this.faults.delete(k);
    else this.faults.set(k, fault);
  }

  getFault(target: HydraCatalogueTarget): InMemoryCatalogueFaultConfig {
    return this.faults.get(this.keyFor(target)) || {};
  }

  getOrCreateDb(target: HydraCatalogueTarget): InMemoryCatalogueDatabase {
    const k = this.keyFor(target);
    let db = this.databases.get(k);
    if (!db) {
      db = {
        meta: null,
        tables: new Set<string>(),
        folders: new Map(),
        assets: new Map(),
        placements: new Map(),
        replicas: new Map(),
        policies: new Map(),
        integrityChecks: new Map(),
      };
      this.databases.set(k, db);
    }
    return db;
  }

  getDb(target: HydraCatalogueTarget): InMemoryCatalogueDatabase | null {
    return this.databases.get(this.keyFor(target)) || null;
  }

  recordOp(op: string, target: HydraCatalogueTarget, driveId?: string): void {
    this.operationLog.push({ op, targetKey: this.keyFor(target), driveId, at: new Date().toISOString() });
  }
}

export class InMemoryHydraCatalogueAdapter implements HydraCatalogueAdapter {
  readonly provider: HydraCatalogueProvider;
  readonly cluster: InMemoryHydraCatalogueCluster;

  constructor(provider: HydraCatalogueProvider, cluster: InMemoryHydraCatalogueCluster = new InMemoryHydraCatalogueCluster()) {
    this.provider = provider;
    this.cluster = cluster;
  }

  private assertAvailable(target: HydraCatalogueTarget, mode: 'read' | 'write'): void {
    const fault = this.cluster.getFault(target);
    if (fault.authError) {
      throw new HydraAdapterError(
        `Authentication rejected for ${this.provider} account "${target.accountAlias}".`,
        'CREDENTIAL_UNAUTHORIZED',
        { retryable: false, statusCode: 401 }
      );
    }
    if (fault.offline) {
      throw new HydraAdapterError(
        `External ${this.provider} catalogue "${target.externalDatabaseRef}" is unreachable.`,
        'PROVIDER_OUTAGE',
        { retryable: true, statusCode: 503 }
      );
    }
    if (mode === 'read' && fault.failRead) {
      throw new HydraAdapterError(
        `Read failed on external ${this.provider} catalogue "${target.externalDatabaseRef}".`,
        'CATALOGUE_READ_FAILED',
        { retryable: true, statusCode: 502 }
      );
    }
    if (mode === 'write' && fault.failWrite) {
      throw new HydraAdapterError(
        `Write failed on external ${this.provider} catalogue "${target.externalDatabaseRef}".`,
        'CATALOGUE_WRITE_FAILED',
        { retryable: true, statusCode: 502 }
      );
    }
  }

  async bootstrapSchema(
    target: HydraCatalogueTarget,
    driveId: string,
    ownerSubject: string,
    options: { schemaVersion?: number } = {}
  ): Promise<HydraCatalogueBootstrapResult> {
    this.assertAvailable(target, 'write');
    this.cluster.recordOp('bootstrapSchema', target, driveId);
    const db = this.cluster.getOrCreateDb(target);
    const schemaVersion = options.schemaVersion ?? HYDRA_CATALOGUE_SCHEMA_VERSION;
    const alreadyInitialized = Boolean(db.meta);

    if (db.meta && (db.meta.driveId !== driveId || db.meta.ownerSubject !== ownerSubject)) {
      throw new HydraAdapterError(
        `External catalogue "${target.externalDatabaseRef}" is already bound to Hydrive "${db.meta.driveId}".`,
        'FOREIGN_DRIVE_CATALOGUE',
        { retryable: false, statusCode: 409 }
      );
    }

    for (const table of HYDRA_CATALOGUE_REQUIRED_TABLES) {
      db.tables.add(table);
    }
    if (!db.meta) {
      db.meta = {
        driveId,
        ownerSubject,
        schemaVersion,
        bootstrappedAt: new Date().toISOString(),
      };
    }

    const verification = await this.verifyCatalogue(target, driveId, ownerSubject);
    if (!verification.verified) {
      throw new HydraAdapterError(
        verification.detail || 'Catalogue bootstrap verification failed.',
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
      schemaVersion: db.meta.schemaVersion,
      tablesEnsured: [...HYDRA_CATALOGUE_REQUIRED_TABLES],
      alreadyInitialized,
      verified: true,
      verifiedAt: verification.verifiedAt,
    };
  }

  async verifyCatalogue(
    target: HydraCatalogueTarget,
    expectedDriveId: string,
    expectedOwnerSubject: string
  ): Promise<HydraCatalogueVerifyResult> {
    this.assertAvailable(target, 'read');
    this.cluster.recordOp('verifyCatalogue', target, expectedDriveId);
    const now = new Date().toISOString();
    const db = this.cluster.getDb(target);
    const fault = this.cluster.getFault(target);

    const missingTables = HYDRA_CATALOGUE_REQUIRED_TABLES.filter(
      (t) => !db?.tables.has(t) || fault.missingTables?.includes(t)
    );
    if (!db || missingTables.length > 0) {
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
    if (!db.meta) {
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
        detail: 'Catalogue meta record missing.',
      };
    }

    const stampedDriveId = fault.corruptDriveId || db.meta.driveId;
    const stampedOwner = fault.corruptOwnerSubject || db.meta.ownerSubject;
    const driveIdMatches = stampedDriveId === expectedDriveId;
    const ownerMatches = stampedOwner === expectedOwnerSubject;
    if (!driveIdMatches || !ownerMatches) {
      return {
        verified: false,
        driveId: expectedDriveId,
        provider: this.provider,
        accountAlias: target.accountAlias,
        externalDatabaseRef: target.externalDatabaseRef,
        schemaVersion: db.meta.schemaVersion,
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
      schemaVersion: db.meta.schemaVersion,
      driveIdMatches: true,
      ownerMatches: true,
      missingTables: [],
      counts,
      verifiedAt: now,
      errorCode: null,
      detail: 'Catalogue schema, ownership stamp, and read connectivity verified.',
    };
  }

  private requireBootstrappedDb(target: HydraCatalogueTarget, driveId: string): InMemoryCatalogueDatabase {
    const db = this.cluster.getDb(target);
    if (!db || !db.meta) {
      throw new HydraAdapterError(
        `External catalogue "${target.externalDatabaseRef}" is not bootstrapped.`,
        'CATALOGUE_NOT_BOOTSTRAPPED',
        { retryable: false, statusCode: 409 }
      );
    }
    if (db.meta.driveId !== driveId) {
      throw new HydraAdapterError(
        `External catalogue "${target.externalDatabaseRef}" belongs to a different Hydrive.`,
        'FOREIGN_DRIVE_CATALOGUE',
        { retryable: false, statusCode: 409 }
      );
    }
    return db;
  }

  async listFolders(target: HydraCatalogueTarget, driveId: string): Promise<HydraCatalogueFolderRow[]> {
    this.assertAvailable(target, 'read');
    this.cluster.recordOp('listFolders', target, driveId);
    const db = this.requireBootstrappedDb(target, driveId);
    return [...db.folders.values()]
      .filter((f) => f.driveId === driveId)
      .sort((a, b) => a.logicalPath.localeCompare(b.logicalPath))
      .map((f) => ({ ...f, backendNamespaceMap: { ...f.backendNamespaceMap } }));
  }

  async upsertFolder(target: HydraCatalogueTarget, folder: HydraCatalogueFolderRow): Promise<HydraCatalogueFolderRow> {
    this.assertAvailable(target, 'write');
    this.cluster.recordOp('upsertFolder', target, folder.driveId);
    const db = this.requireBootstrappedDb(target, folder.driveId);
    const key = `${folder.driveId}::${folder.logicalPath}`;
    const existing = db.folders.get(key);
    const saved: HydraCatalogueFolderRow = {
      ...folder,
      folderId: existing?.folderId || folder.folderId,
      createdAt: existing?.createdAt || folder.createdAt,
      backendNamespaceMap: { ...folder.backendNamespaceMap },
    };
    db.folders.set(key, saved);
    return { ...saved };
  }

  async listAssets(target: HydraCatalogueTarget, driveId: string): Promise<HydraCatalogueAssetRow[]> {
    this.assertAvailable(target, 'read');
    this.cluster.recordOp('listAssets', target, driveId);
    const db = this.requireBootstrappedDb(target, driveId);
    return [...db.assets.values()]
      .filter((a) => a.driveId === driveId)
      .sort((a, b) => a.logicalPath.localeCompare(b.logicalPath))
      .map((a) => ({ ...a, metadata: { ...a.metadata } }));
  }

  async getAsset(
    target: HydraCatalogueTarget,
    driveId: string,
    assetId: string
  ): Promise<HydraCatalogueAssetRow | null> {
    this.assertAvailable(target, 'read');
    const db = this.requireBootstrappedDb(target, driveId);
    const found = db.assets.get(assetId);
    if (!found || found.driveId !== driveId) return null;
    return { ...found, metadata: { ...found.metadata } };
  }

  async getAssetByPath(
    target: HydraCatalogueTarget,
    driveId: string,
    logicalPath: string
  ): Promise<HydraCatalogueAssetRow | null> {
    this.assertAvailable(target, 'read');
    const db = this.requireBootstrappedDb(target, driveId);
    for (const a of db.assets.values()) {
      if (a.driveId === driveId && a.logicalPath === logicalPath) {
        return { ...a, metadata: { ...a.metadata } };
      }
    }
    return null;
  }

  async upsertAsset(target: HydraCatalogueTarget, asset: HydraCatalogueAssetRow): Promise<HydraCatalogueAssetRow> {
    this.assertAvailable(target, 'write');
    this.cluster.recordOp('upsertAsset', target, asset.driveId);
    const db = this.requireBootstrappedDb(target, asset.driveId);
    const saved: HydraCatalogueAssetRow = { ...asset, metadata: { ...asset.metadata } };
    db.assets.set(asset.assetId, saved);
    return { ...saved };
  }

  async upsertPlacements(
    target: HydraCatalogueTarget,
    driveId: string,
    placements: HydraCataloguePlacementRow[]
  ): Promise<number> {
    this.assertAvailable(target, 'write');
    this.cluster.recordOp('upsertPlacements', target, driveId);
    const db = this.requireBootstrappedDb(target, driveId);
    for (const p of placements) {
      db.placements.set(p.placementId, { ...p, driveId });
    }
    return placements.length;
  }

  async upsertReplicas(
    target: HydraCatalogueTarget,
    driveId: string,
    replicas: HydraCatalogueReplicaRow[]
  ): Promise<number> {
    this.assertAvailable(target, 'write');
    this.cluster.recordOp('upsertReplicas', target, driveId);
    const db = this.requireBootstrappedDb(target, driveId);
    for (const r of replicas) {
      db.replicas.set(r.replicaId, { ...r, driveId });
    }
    return replicas.length;
  }

  async upsertPolicies(
    target: HydraCatalogueTarget,
    driveId: string,
    policies: HydraCataloguePolicyRow[]
  ): Promise<number> {
    this.assertAvailable(target, 'write');
    this.cluster.recordOp('upsertPolicies', target, driveId);
    const db = this.requireBootstrappedDb(target, driveId);
    for (const p of policies) {
      db.policies.set(p.policyId, { ...p, driveId, config: { ...p.config } });
    }
    return policies.length;
  }

  async recordIntegrityCheck(
    target: HydraCatalogueTarget,
    check: HydraCatalogueIntegrityCheckRecord
  ): Promise<HydraCatalogueIntegrityCheckRecord> {
    this.assertAvailable(target, 'write');
    this.cluster.recordOp('recordIntegrityCheck', target, check.driveId);
    const db = this.requireBootstrappedDb(target, check.driveId);
    const saved = { ...check, counts: { ...check.counts } };
    db.integrityChecks.set(check.checkId, saved);
    return { ...saved };
  }

  async listIntegrityChecks(
    target: HydraCatalogueTarget,
    driveId: string,
    limit = 20
  ): Promise<HydraCatalogueIntegrityCheckRecord[]> {
    this.assertAvailable(target, 'read');
    const db = this.requireBootstrappedDb(target, driveId);
    return [...db.integrityChecks.values()]
      .filter((c) => c.driveId === driveId)
      .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))
      .slice(0, limit)
      .map((c) => ({ ...c, counts: { ...c.counts } }));
  }

  async getTableCounts(target: HydraCatalogueTarget, driveId: string): Promise<HydraCatalogueTableCounts> {
    this.assertAvailable(target, 'read');
    const db = this.requireBootstrappedDb(target, driveId);
    return {
      folders: [...db.folders.values()].filter((r) => r.driveId === driveId).length,
      assets: [...db.assets.values()].filter((r) => r.driveId === driveId).length,
      placements: [...db.placements.values()].filter((r) => r.driveId === driveId).length,
      replicas: [...db.replicas.values()].filter((r) => r.driveId === driveId).length,
      policies: [...db.policies.values()].filter((r) => r.driveId === driveId).length,
      integrityChecks: [...db.integrityChecks.values()].filter((r) => r.driveId === driveId).length,
    };
  }
}

// ── Catalogue Adapter Registry ──────────────────────────────────────────────

export interface HydraCatalogueAdapterRegistry {
  supabase_db: HydraCatalogueAdapter;
  neon: HydraCatalogueAdapter;
  get(provider: HydraCatalogueProvider): HydraCatalogueAdapter;
}

export function createHydraCatalogueAdapterRegistry(
  overrides: Partial<Record<HydraCatalogueProvider, HydraCatalogueAdapter>> = {},
  sharedCluster?: InMemoryHydraCatalogueCluster
): HydraCatalogueAdapterRegistry {
  const cluster = sharedCluster || new InMemoryHydraCatalogueCluster();
  const supabase_db = overrides.supabase_db || new InMemoryHydraCatalogueAdapter('supabase_db', cluster);
  const neon = overrides.neon || new InMemoryHydraCatalogueAdapter('neon', cluster);
  return {
    supabase_db,
    neon,
    get(provider: HydraCatalogueProvider) {
      return provider === 'neon' ? neon : supabase_db;
    },
  };
}

export function createProductionHydraCatalogueAdapterRegistry(options: {
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  tokenResolver?: LiveGitTokenResolver;
}): HydraCatalogueAdapterRegistry {
  const supabase_db = new SupabaseCatalogueAdapter(
    options.env,
    options.fetchImpl || fetch,
    options.tokenResolver || resolveVaultTokenFromEnv
  );
  const neon = new NeonCatalogueAdapter(
    options.env,
    options.fetchImpl || fetch,
    options.tokenResolver || resolveVaultTokenFromEnv
  );
  return {
    supabase_db,
    neon,
    get(provider: HydraCatalogueProvider) {
      return provider === 'neon' ? neon : supabase_db;
    },
  };
}
