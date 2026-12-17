-- Hydra / Hydrive Canonical Durable State Migration
-- Establishes Hydrive configuration, single-primary + single-mirror v1 layouts,
-- categorized shards (git, bucket, physical), logical folders, assets,
-- replication records, recoverable tombstones, and resumable sync runs.
--
-- Security invariants:
--   - Zero raw credential columns (Vault references / account aliases only).
--   - Row Level Security enabled on every Hydra table.
--   - Strict v1 topology constraint: at most one primary and one mirror layout per Hydrive.

BEGIN;

CREATE TABLE IF NOT EXISTS public.hydra_drives (
  drive_id text PRIMARY KEY,
  owner_subject text NOT NULL,
  name text NOT NULL DEFAULT 'Hydrive' CHECK (char_length(name) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'unconfigured'
    CHECK (status IN ('healthy', 'degraded', 'unconfigured', 'blocked', 'syncing')),
  sync_schedule_mode text NOT NULL DEFAULT 'daily'
    CHECK (sync_schedule_mode IN ('manual', 'daily', 'three_times_daily', 'custom')),
  sync_interval_minutes integer NOT NULL DEFAULT 1440 CHECK (sync_interval_minutes BETWEEN 15 AND 43200),
  tombstone_retention_days integer NOT NULL DEFAULT 30 CHECK (tombstone_retention_days BETWEEN 1 AND 3650),
  last_sync_at timestamptz,
  last_verified_at timestamptz,
  next_sync_at timestamptz,
  active_sync_lease_id text,
  active_sync_lease_expires_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hydra_drives_owner
  ON public.hydra_drives (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_drives ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_drives_service_all" ON public.hydra_drives;
CREATE POLICY "hydra_drives_service_all"
  ON public.hydra_drives FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_drives_owner_access" ON public.hydra_drives;
CREATE POLICY "hydra_drives_owner_access"
  ON public.hydra_drives FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

CREATE TABLE IF NOT EXISTS public.hydra_layouts (
  layout_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  role text NOT NULL CHECK (role IN ('primary', 'mirror')),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, role)
);

CREATE INDEX IF NOT EXISTS idx_hydra_layouts_drive
  ON public.hydra_layouts (drive_id, role);

ALTER TABLE public.hydra_layouts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_layouts_service_all" ON public.hydra_layouts;
CREATE POLICY "hydra_layouts_service_all"
  ON public.hydra_layouts FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_layouts_owner_access" ON public.hydra_layouts;
CREATE POLICY "hydra_layouts_owner_access"
  ON public.hydra_layouts FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

CREATE TABLE IF NOT EXISTS public.hydra_shards (
  shard_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  layout_id text NOT NULL REFERENCES public.hydra_layouts(layout_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  role text NOT NULL CHECK (role IN ('primary', 'mirror')),
  category text NOT NULL CHECK (category IN ('git', 'bucket', 'physical')),
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 64),
  provider_family text NOT NULL CHECK (char_length(provider_family) BETWEEN 1 AND 64),
  account_alias text,
  provider_account_id uuid REFERENCES atax_private.provider_accounts(id) ON DELETE SET NULL,
  credential_ref text,
  worker_id text,
  target_namespace text NOT NULL CHECK (char_length(target_namespace) BETWEEN 1 AND 256),
  base_path text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT true,
  writable boolean NOT NULL DEFAULT true,
  health_status text NOT NULL DEFAULT 'unknown'
    CHECK (health_status IN ('healthy', 'degraded', 'offline', 'error', 'unknown')),
  quota_total_bytes bigint CHECK (quota_total_bytes IS NULL OR quota_total_bytes >= 0),
  quota_used_bytes bigint CHECK (quota_used_bytes IS NULL OR quota_used_bytes >= 0),
  quota_available_bytes bigint CHECK (quota_available_bytes IS NULL OR quota_available_bytes >= 0),
  capacity_status text NOT NULL DEFAULT 'unknown'
    CHECK (capacity_status IN ('verified', 'unknown', 'stale', 'error')),
  capacity_measured_at timestamptz,
  priority integer NOT NULL DEFAULT 100,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (category <> 'physical' OR (worker_id IS NOT NULL AND char_length(trim(worker_id)) > 0))
);

CREATE INDEX IF NOT EXISTS idx_hydra_shards_drive_role_category
  ON public.hydra_shards (drive_id, role, category, enabled);

CREATE INDEX IF NOT EXISTS idx_hydra_shards_owner
  ON public.hydra_shards (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_shards ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_shards_service_all" ON public.hydra_shards;
CREATE POLICY "hydra_shards_service_all"
  ON public.hydra_shards FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_shards_owner_access" ON public.hydra_shards;
CREATE POLICY "hydra_shards_owner_access"
  ON public.hydra_shards FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

CREATE TABLE IF NOT EXISTS public.hydra_folders (
  folder_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  logical_path text NOT NULL CHECK (char_length(logical_path) BETWEEN 1 AND 512),
  default_category text CHECK (default_category IS NULL OR default_category IN ('git', 'bucket', 'physical')),
  sensitivity text NOT NULL DEFAULT 'standard'
    CHECK (sensitivity IN ('standard', 'private_local_only')),
  backend_namespace_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, logical_path)
);

CREATE INDEX IF NOT EXISTS idx_hydra_folders_drive
  ON public.hydra_folders (drive_id, logical_path);

ALTER TABLE public.hydra_folders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_folders_service_all" ON public.hydra_folders;
CREATE POLICY "hydra_folders_service_all"
  ON public.hydra_folders FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_folders_owner_access" ON public.hydra_folders;
CREATE POLICY "hydra_folders_owner_access"
  ON public.hydra_folders FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

CREATE TABLE IF NOT EXISTS public.hydra_assets (
  asset_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  logical_path text NOT NULL CHECK (char_length(logical_path) BETWEEN 1 AND 1024),
  folder_path text NOT NULL DEFAULT '',
  filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 256),
  mime_type text NOT NULL DEFAULT 'application/octet-stream',
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  sha256_checksum text NOT NULL CHECK (char_length(sha256_checksum) BETWEEN 16 AND 128),
  classification_category text NOT NULL CHECK (classification_category IN ('git', 'bucket', 'physical')),
  classification_reason text NOT NULL,
  sensitivity text NOT NULL DEFAULT 'standard'
    CHECK (sensitivity IN ('standard', 'private_local_only')),
  protection_status text NOT NULL DEFAULT 'unverified'
    CHECK (protection_status IN (
      'protected', 'degraded_mirror_pending', 'degraded_primary_only',
      'unverified', 'tombstoned', 'deleted', 'error'
    )),
  primary_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  primary_object_key text,
  primary_verified_at timestamptz,
  mirror_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  mirror_object_key text,
  mirror_verified_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  idempotency_key text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, logical_path)
);

CREATE INDEX IF NOT EXISTS idx_hydra_assets_drive_status
  ON public.hydra_assets (drive_id, protection_status, classification_category);

CREATE INDEX IF NOT EXISTS idx_hydra_assets_owner
  ON public.hydra_assets (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_assets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_assets_service_all" ON public.hydra_assets;
CREATE POLICY "hydra_assets_service_all"
  ON public.hydra_assets FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_assets_owner_access" ON public.hydra_assets;
CREATE POLICY "hydra_assets_owner_access"
  ON public.hydra_assets FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

CREATE TABLE IF NOT EXISTS public.hydra_replications (
  replication_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  asset_id text NOT NULL REFERENCES public.hydra_assets(asset_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  source_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  target_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  operation text NOT NULL CHECK (operation IN ('write', 'sync', 'verify', 'restore', 'tombstone_purge')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'in_progress', 'verified', 'failed', 'retrying', 'aborted')),
  expected_checksum text,
  verified_checksum text,
  verified_size_bytes bigint,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  next_retry_at timestamptz,
  idempotency_key text,
  error_code text,
  error_message text,
  checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hydra_replications_drive_status
  ON public.hydra_replications (drive_id, status, next_retry_at);

CREATE INDEX IF NOT EXISTS idx_hydra_replications_asset
  ON public.hydra_replications (asset_id, created_at DESC);

ALTER TABLE public.hydra_replications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_replications_service_all" ON public.hydra_replications;
CREATE POLICY "hydra_replications_service_all"
  ON public.hydra_replications FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_replications_owner_access" ON public.hydra_replications;
CREATE POLICY "hydra_replications_owner_access"
  ON public.hydra_replications FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

CREATE TABLE IF NOT EXISTS public.hydra_tombstones (
  tombstone_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  asset_id text NOT NULL REFERENCES public.hydra_assets(asset_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  logical_path text NOT NULL,
  sha256_checksum text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  primary_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  primary_object_key text,
  mirror_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  mirror_object_key text,
  deleted_by text NOT NULL DEFAULT 'operator',
  reason text,
  deleted_at timestamptz NOT NULL DEFAULT now(),
  retain_until timestamptz NOT NULL,
  mirror_delete_status text NOT NULL DEFAULT 'retained'
    CHECK (mirror_delete_status IN ('retained', 'ready_to_purge', 'purged', 'restored')),
  restored_at timestamptz,
  purged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hydra_tombstones_drive_status
  ON public.hydra_tombstones (drive_id, mirror_delete_status, retain_until);

ALTER TABLE public.hydra_tombstones ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_tombstones_service_all" ON public.hydra_tombstones;
CREATE POLICY "hydra_tombstones_service_all"
  ON public.hydra_tombstones FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_tombstones_owner_access" ON public.hydra_tombstones;
CREATE POLICY "hydra_tombstones_owner_access"
  ON public.hydra_tombstones FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

CREATE TABLE IF NOT EXISTS public.hydra_sync_runs (
  run_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  trigger_type text NOT NULL CHECK (trigger_type IN ('manual', 'scheduled', 'recovery')),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'completed', 'completed_with_warnings', 'failed', 'interrupted', 'cancelled')),
  lease_id text,
  lease_owner text,
  lease_expires_at timestamptz,
  checkpoint_cursor text,
  assets_scanned integer NOT NULL DEFAULT 0,
  assets_synced integer NOT NULL DEFAULT 0,
  assets_verified integer NOT NULL DEFAULT 0,
  assets_failed integer NOT NULL DEFAULT 0,
  assets_skipped integer NOT NULL DEFAULT 0,
  tombstones_processed integer NOT NULL DEFAULT 0,
  provider_independence_verified boolean NOT NULL DEFAULT false,
  capacity_parity_verified boolean NOT NULL DEFAULT false,
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  outcomes jsonb NOT NULL DEFAULT '[]'::jsonb,
  error_message text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hydra_sync_runs_drive_started
  ON public.hydra_sync_runs (drive_id, started_at DESC);

ALTER TABLE public.hydra_sync_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_sync_runs_service_all" ON public.hydra_sync_runs;
CREATE POLICY "hydra_sync_runs_service_all"
  ON public.hydra_sync_runs FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_sync_runs_owner_access" ON public.hydra_sync_runs;
CREATE POLICY "hydra_sync_runs_owner_access"
  ON public.hydra_sync_runs FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

COMMIT;
