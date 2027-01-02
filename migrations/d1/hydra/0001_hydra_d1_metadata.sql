-- Hydra Standalone Metadata Database Schema (Cloudflare D1 / SQLite)
-- Target Account: DEXTRO1N1LAEVO (38bdf043bc4cb132cfc22b13d597ca2e)
-- Database Name:  hydra-metadata
--
-- Three-Database Isolation:
--   1. ATAX Cold DB (Supabase): Auth, Vault/owner policy, low-volume canonical metadata.
--   2. ATAX Hot DB (Cloudflare D1 `atax-state` on TODADJP): workflow runs, dispatches, outbox, heartbeats.
--   3. Hydra DB (this schema, Cloudflare D1 `hydra-metadata` on DEXTRO1N1LAEVO):
--      Hydra's own independent folder, shard, mirror, and object metadata catalog.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS hydra_drives (
  drive_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_subject TEXT NOT NULL DEFAULT 'atax-operator',
  status TEXT NOT NULL DEFAULT 'healthy',
  sync_schedule_mode TEXT NOT NULL DEFAULT 'daily',
  last_sync_at TEXT,
  next_sync_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS hydra_lanes (
  lane_id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES hydra_drives(drive_id) ON DELETE CASCADE,
  lane_key TEXT NOT NULL,
  label TEXT NOT NULL,
  lane_role TEXT NOT NULL DEFAULT 'primary',
  lane_index INTEGER NOT NULL DEFAULT 0,
  required INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  health_status TEXT NOT NULL DEFAULT 'unknown',
  last_verified_at TEXT,
  UNIQUE(drive_id, lane_key)
);

CREATE TABLE IF NOT EXISTS hydra_shards (
  shard_id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES hydra_drives(drive_id) ON DELETE CASCADE,
  layout_id TEXT NOT NULL,
  lane_key TEXT NOT NULL,
  owner_subject TEXT NOT NULL DEFAULT 'atax-operator',
  role TEXT NOT NULL DEFAULT 'primary',
  category TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_family TEXT NOT NULL,
  account_alias TEXT NOT NULL,
  provider_account_id TEXT,
  credential_ref TEXT,
  target_namespace TEXT NOT NULL DEFAULT '',
  base_path TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 100,
  enabled INTEGER NOT NULL DEFAULT 1,
  writable INTEGER NOT NULL DEFAULT 1,
  health_status TEXT NOT NULL DEFAULT 'unknown',
  capacity_status TEXT NOT NULL DEFAULT 'unknown',
  quota_used_bytes INTEGER,
  quota_total_bytes INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_hydra_shards_drive_cat ON hydra_shards(drive_id, category, lane_key, enabled);

CREATE TABLE IF NOT EXISTS hydra_shard_links (
  link_id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES hydra_drives(drive_id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  primary_shard_id TEXT NOT NULL REFERENCES hydra_shards(shard_id) ON DELETE CASCADE,
  mirror_shard_id TEXT NOT NULL REFERENCES hydra_shards(shard_id) ON DELETE CASCADE,
  replication_mode TEXT NOT NULL DEFAULT 'automatic_deterministic',
  is_mandatory INTEGER NOT NULL DEFAULT 1,
  auto_replicate INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS hydra_routing_policies (
  policy_id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES hydra_drives(drive_id) ON DELETE CASCADE,
  lane_key TEXT NOT NULL,
  category TEXT NOT NULL,
  auto_onboard INTEGER NOT NULL DEFAULT 1,
  auto_backfill INTEGER NOT NULL DEFAULT 1,
  required_replica_coverage INTEGER NOT NULL DEFAULT 1,
  allowed_providers_json TEXT NOT NULL DEFAULT '[]',
  preferred_providers_json TEXT NOT NULL DEFAULT '[]',
  UNIQUE(drive_id, lane_key, category)
);

CREATE TABLE IF NOT EXISTS hydra_assets (
  asset_id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES hydra_drives(drive_id) ON DELETE CASCADE,
  logical_path TEXT NOT NULL,
  folder_path TEXT NOT NULL DEFAULT '/',
  category TEXT NOT NULL DEFAULT 'bucket',
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  byte_size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  primary_shard_id TEXT REFERENCES hydra_shards(shard_id) ON DELETE SET NULL,
  primary_object_key TEXT,
  mirror_replicas_json TEXT NOT NULL DEFAULT '[]',
  owner_subject TEXT NOT NULL DEFAULT 'atax-operator',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(drive_id, logical_path)
);
CREATE INDEX IF NOT EXISTS idx_hydra_assets_folder ON hydra_assets(drive_id, folder_path);
CREATE INDEX IF NOT EXISTS idx_hydra_assets_sha ON hydra_assets(sha256);

CREATE TABLE IF NOT EXISTS hydra_sync_runs (
  sync_run_id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES hydra_drives(drive_id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'running',
  items_scanned INTEGER NOT NULL DEFAULT 0,
  items_replicated INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_hydra_sync_runs_drive ON hydra_sync_runs(drive_id, started_at DESC);
