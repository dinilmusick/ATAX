-- Hydra / Hydrive Account-Wide Inventory, Logical Asset Hierarchy,
-- Cross-Class Intra-Drive Backup Plane & Durable Scheduler Checkpoints
--
-- Extends the existing Hydra schema (reusing public.hydra_drives, hydra_shards,
-- hydra_assets, hydra_lanes, hydra_routing_policies, hydra_asset_lane_placements)
-- without creating any parallel asset registry or workflow node surface.
--
-- Security & Safety Invariants:
--   - Zero raw credential columns (Vault references / account aliases only).
--   - Row Level Security enabled on every new Hydra table.
--   - Strict DB-level cross-class invariant for intra-drive backups:
--     target_shard_class <> source_shard_class.
--   - Preserves all existing hydra_* data safely and non-destructively.

BEGIN;

-- 1. Extend public.hydra_assets with canonical logical hierarchy & anti-recursion metadata
ALTER TABLE public.hydra_assets
  ADD COLUMN IF NOT EXISTS asset_kind text NOT NULL DEFAULT 'file'
    CHECK (asset_kind IN (
      'repository',
      'folder',
      'file',
      'database_export',
      'bucket',
      'backup_manifest'
    )),
  ADD COLUMN IF NOT EXISTS parent_asset_id text REFERENCES public.hydra_assets(asset_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source_provider_resource_id text,
  ADD COLUMN IF NOT EXISTS source_locator text,
  ADD COLUMN IF NOT EXISTS source_revision text,
  ADD COLUMN IF NOT EXISTS is_backup_copy boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS backup_lineage jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS intra_drive_eligible boolean NOT NULL DEFAULT false;

-- Backfill asset_kind & default intra_drive_eligible for existing git repositories
UPDATE public.hydra_assets
SET
  asset_kind = CASE
    WHEN classification_category = 'git' THEN 'repository'
    WHEN classification_category = 'database' THEN 'database_export'
    ELSE asset_kind
  END,
  intra_drive_eligible = CASE
    WHEN classification_category = 'git' AND is_backup_copy = false THEN true
    ELSE intra_drive_eligible
  END
WHERE (classification_category = 'git' AND asset_kind = 'file')
   OR (classification_category = 'database' AND asset_kind = 'file');

CREATE INDEX IF NOT EXISTS idx_hydra_assets_parent
  ON public.hydra_assets (drive_id, parent_asset_id);

CREATE INDEX IF NOT EXISTS idx_hydra_assets_kind_eligible
  ON public.hydra_assets (drive_id, asset_kind, is_backup_copy, intra_drive_eligible);

CREATE INDEX IF NOT EXISTS idx_hydra_assets_source_resource
  ON public.hydra_assets (drive_id, source_provider_resource_id);

-- 2. Account-Wide Discovered Provider Resources (Buckets, Repos, Databases, Volumes)
CREATE TABLE IF NOT EXISTS public.hydra_provider_resources (
  resource_record_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 64),
  account_alias text NOT NULL CHECK (char_length(account_alias) BETWEEN 1 AND 128),
  provider_account_id uuid REFERENCES atax_private.provider_accounts(id) ON DELETE SET NULL,
  provider_resource_id text NOT NULL CHECK (char_length(provider_resource_id) BETWEEN 1 AND 256),
  resource_kind text NOT NULL CHECK (resource_kind IN ('bucket', 'repository', 'database', 'volume')),
  resource_name text NOT NULL CHECK (char_length(resource_name) BETWEEN 1 AND 256),
  target_namespace text NOT NULL CHECK (char_length(target_namespace) BETWEEN 1 AND 512),
  region text,
  managed_by_hydrive boolean NOT NULL DEFAULT false,
  linked_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN (
    'active',
    'renamed',
    'missing_unconfirmed',
    'tombstoned',
    'inaccessible',
    'auth_error',
    'rate_limited',
    'suspended',
    'unknown'
  )),
  missing_confirmations integer NOT NULL DEFAULT 0 CHECK (missing_confirmations >= 0),
  error_code text,
  error_detail text,
  object_count integer NOT NULL DEFAULT 0 CHECK (object_count >= 0),
  total_bytes bigint NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  last_seen_at timestamptz,
  last_scanned_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, provider, account_alias, provider_resource_id)
);

CREATE INDEX IF NOT EXISTS idx_hydra_provider_resources_drive_provider
  ON public.hydra_provider_resources (drive_id, provider, account_alias, status);

CREATE INDEX IF NOT EXISTS idx_hydra_provider_resources_owner
  ON public.hydra_provider_resources (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_provider_resources ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_provider_resources_service_all" ON public.hydra_provider_resources;
CREATE POLICY "hydra_provider_resources_service_all"
  ON public.hydra_provider_resources FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_provider_resources_owner_access" ON public.hydra_provider_resources;
CREATE POLICY "hydra_provider_resources_owner_access"
  ON public.hydra_provider_resources FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

-- 3. Durable Incremental Inventory Cursors (Resumable Pagination & Expiry Recovery)
CREATE TABLE IF NOT EXISTS public.hydra_inventory_cursors (
  cursor_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 64),
  account_alias text NOT NULL CHECK (char_length(account_alias) BETWEEN 1 AND 128),
  resource_scope text NOT NULL CHECK (char_length(resource_scope) BETWEEN 1 AND 256),
  cursor_kind text NOT NULL CHECK (cursor_kind IN ('account_buckets', 'bucket_objects', 'account_repositories', 'database_exports')),
  cursor_token text,
  page_index integer NOT NULL DEFAULT 0 CHECK (page_index >= 0),
  items_scanned integer NOT NULL DEFAULT 0 CHECK (items_scanned >= 0),
  provider_total_hint integer CHECK (provider_total_hint IS NULL OR provider_total_hint >= 0),
  status text NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'in_progress', 'completed', 'expired', 'error')),
  last_error_code text,
  last_error_detail text,
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, provider, account_alias, resource_scope, cursor_kind)
);

CREATE INDEX IF NOT EXISTS idx_hydra_inventory_cursors_drive
  ON public.hydra_inventory_cursors (drive_id, provider, status);

CREATE INDEX IF NOT EXISTS idx_hydra_inventory_cursors_owner
  ON public.hydra_inventory_cursors (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_inventory_cursors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_inventory_cursors_service_all" ON public.hydra_inventory_cursors;
CREATE POLICY "hydra_inventory_cursors_service_all"
  ON public.hydra_inventory_cursors FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_inventory_cursors_owner_access" ON public.hydra_inventory_cursors;
CREATE POLICY "hydra_inventory_cursors_owner_access"
  ON public.hydra_inventory_cursors FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

-- 4. Persisted Auditable Intra-Drive Backup Eligibility Policies (Cross-Class Only)
CREATE TABLE IF NOT EXISTS public.hydra_intra_drive_policies (
  policy_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  asset_id text NOT NULL REFERENCES public.hydra_assets(asset_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  eligible boolean NOT NULL DEFAULT false,
  policy_source text NOT NULL DEFAULT 'default_policy' CHECK (policy_source IN (
    'default_policy',
    'user_opt_in',
    'user_disabled',
    'system_excluded'
  )),
  policy_reason text,
  source_shard_class text NOT NULL CHECK (source_shard_class IN ('git', 'bucket', 'database', 'physical')),
  target_shard_class text CHECK (
    target_shard_class IS NULL
    OR (target_shard_class IN ('git', 'bucket', 'database', 'physical') AND target_shard_class <> source_shard_class)
  ),
  preferred_target_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending_destination' CHECK (status IN (
    'active',
    'pending_destination',
    'disabled',
    'excluded_backup_copy',
    'error'
  )),
  status_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, asset_id)
);

CREATE INDEX IF NOT EXISTS idx_hydra_intra_drive_policies_drive_status
  ON public.hydra_intra_drive_policies (drive_id, eligible, status);

CREATE INDEX IF NOT EXISTS idx_hydra_intra_drive_policies_owner
  ON public.hydra_intra_drive_policies (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_intra_drive_policies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_intra_drive_policies_service_all" ON public.hydra_intra_drive_policies;
CREATE POLICY "hydra_intra_drive_policies_service_all"
  ON public.hydra_intra_drive_policies FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_intra_drive_policies_owner_access" ON public.hydra_intra_drive_policies;
CREATE POLICY "hydra_intra_drive_policies_owner_access"
  ON public.hydra_intra_drive_policies FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

-- 5. Independent Intra-Drive Backup Placements (Strictly Separate from Inter-Drive Placements)
CREATE TABLE IF NOT EXISTS public.hydra_intra_drive_placements (
  intra_placement_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  asset_id text NOT NULL REFERENCES public.hydra_assets(asset_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  source_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  source_shard_class text NOT NULL CHECK (source_shard_class IN ('git', 'bucket', 'database', 'physical')),
  target_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  target_shard_class text NOT NULL CHECK (
    target_shard_class IN ('git', 'bucket', 'database', 'physical')
    AND target_shard_class <> source_shard_class
  ),
  destination_prefix text NOT NULL CHECK (char_length(destination_prefix) BETWEEN 1 AND 512),
  manifest_object_key text NOT NULL CHECK (char_length(manifest_object_key) BETWEEN 1 AND 512),
  payload_object_key text,
  manifest_sha256 text,
  content_sha256 text,
  source_revision text,
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  verified_at timestamptz,
  verification_status text NOT NULL DEFAULT 'pending' CHECK (verification_status IN (
    'pending',
    'verified',
    'mismatch',
    'failed',
    'stale'
  )),
  placement_state text NOT NULL DEFAULT 'pending_backup' CHECK (placement_state IN (
    'pending_destination',
    'pending_backup',
    'backing_up',
    'verifying',
    'verified',
    'degraded',
    'failed',
    'disabled'
  )),
  restore_instructions jsonb NOT NULL DEFAULT '{}'::jsonb,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_error_code text,
  last_error_message text,
  next_retry_at timestamptz,
  checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, asset_id, target_shard_class)
);

CREATE INDEX IF NOT EXISTS idx_hydra_intra_drive_placements_drive_state
  ON public.hydra_intra_drive_placements (drive_id, placement_state, verification_status);

CREATE INDEX IF NOT EXISTS idx_hydra_intra_drive_placements_asset
  ON public.hydra_intra_drive_placements (asset_id);

CREATE INDEX IF NOT EXISTS idx_hydra_intra_drive_placements_owner
  ON public.hydra_intra_drive_placements (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_intra_drive_placements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_intra_drive_placements_service_all" ON public.hydra_intra_drive_placements;
CREATE POLICY "hydra_intra_drive_placements_service_all"
  ON public.hydra_intra_drive_placements FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_intra_drive_placements_owner_access" ON public.hydra_intra_drive_placements;
CREATE POLICY "hydra_intra_drive_placements_owner_access"
  ON public.hydra_intra_drive_placements FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

-- 6. Durable Bounded Scheduler Checkpoints (Resumable Automatic Execution)
CREATE TABLE IF NOT EXISTS public.hydra_scheduler_checkpoints (
  drive_id text PRIMARY KEY REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  schedule_mode text NOT NULL DEFAULT 'daily' CHECK (schedule_mode IN ('manual', 'hourly', 'every_6h', 'daily', 'custom')),
  interval_minutes integer NOT NULL DEFAULT 1440 CHECK (interval_minutes >= 5),
  last_run_id text,
  last_run_started_at timestamptz,
  last_run_completed_at timestamptz,
  next_due_at timestamptz,
  cycle_count integer NOT NULL DEFAULT 0 CHECK (cycle_count >= 0),
  active_stage text NOT NULL DEFAULT 'idle' CHECK (active_stage IN (
    'idle',
    'inventory',
    'reconcile',
    'inter_drive',
    'intra_drive',
    'verify'
  )),
  stage_checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
  lease_id text,
  lease_expires_at timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_error_code text,
  last_error_message text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hydra_scheduler_checkpoints_due
  ON public.hydra_scheduler_checkpoints (next_due_at ASC)
  WHERE schedule_mode <> 'manual';

CREATE INDEX IF NOT EXISTS idx_hydra_scheduler_checkpoints_owner
  ON public.hydra_scheduler_checkpoints (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_scheduler_checkpoints ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_scheduler_checkpoints_service_all" ON public.hydra_scheduler_checkpoints;
CREATE POLICY "hydra_scheduler_checkpoints_service_all"
  ON public.hydra_scheduler_checkpoints FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_scheduler_checkpoints_owner_access" ON public.hydra_scheduler_checkpoints;
CREATE POLICY "hydra_scheduler_checkpoints_owner_access"
  ON public.hydra_scheduler_checkpoints FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

-- Seed scheduler checkpoints for existing drives safely
INSERT INTO public.hydra_scheduler_checkpoints (
  drive_id, owner_subject, schedule_mode, interval_minutes, last_run_completed_at, next_due_at
)
SELECT
  d.drive_id,
  d.owner_subject,
  COALESCE(d.sync_schedule_mode, 'daily'),
  GREATEST(5, COALESCE(d.sync_interval_minutes, 1440)),
  d.last_sync_at,
  COALESCE(d.next_sync_at, now())
FROM public.hydra_drives d
ON CONFLICT (drive_id) DO NOTHING;

COMMIT;
