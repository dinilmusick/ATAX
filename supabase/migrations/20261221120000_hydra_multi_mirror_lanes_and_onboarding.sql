-- Hydra / Hydrive Multi-Mirror Lanes, Routing Policies & Automatic Provider Onboarding
--
-- Evolves Hydra from a fixed primary/mirror/physical_mirror model to an N-lane
-- multi-mirror architecture with durable owner-scoped routing policies, per-lane
-- desired/observed asset placements, account-to-shard lifecycle tracking, and
-- durable idempotent onboarding/reconciliation events.
--
-- Security & Safety Invariants:
--   - Zero raw credential columns (Vault references / account aliases only).
--   - Row Level Security enabled on every Hydra table.
--   - Preserves all existing hydra_* data and migrates primary/mirror/physical_mirror safely.
--   - Never creates a competing asset registry (reuses public.hydra_assets).

BEGIN;

-- 1. Extend public.hydra_shards with lane key, onboarding lifecycle, and verification metadata
ALTER TABLE public.hydra_shards
  ADD COLUMN IF NOT EXISTS lane_key text NOT NULL DEFAULT 'primary',
  ADD COLUMN IF NOT EXISTS onboarding_status text NOT NULL DEFAULT 'manual'
    CHECK (onboarding_status IN (
      'manual',
      'auto_provisioned',
      'pending_verification',
      'awaiting_selection',
      'blocked',
      'revoked',
      'evacuating'
    )),
  ADD COLUMN IF NOT EXISTS onboarding_reason text,
  ADD COLUMN IF NOT EXISTS adapter_supported boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS failure_domain_key text;

-- Backfill lane_key and failure_domain_key on existing shards safely
UPDATE public.hydra_shards
SET
  lane_key = CASE
    WHEN role = 'primary' THEN 'primary'
    WHEN role = 'mirror' THEN 'mirror_1'
    WHEN role = 'physical_mirror' THEN 'mirror_2'
    ELSE 'mirror_1'
  END,
  failure_domain_key = COALESCE(
    failure_domain_key,
    CASE
      WHEN category = 'physical' THEN 'worker:' || COALESCE(worker_id, shard_id)
      ELSE 'provider:' || provider_family
    END
  )
WHERE lane_key = 'primary' AND role <> 'primary'
   OR failure_domain_key IS NULL;

CREATE INDEX IF NOT EXISTS idx_hydra_shards_drive_lane_category
  ON public.hydra_shards (drive_id, lane_key, category, enabled);

CREATE INDEX IF NOT EXISTS idx_hydra_shards_account_lookup
  ON public.hydra_shards (drive_id, provider, account_alias, target_namespace);

-- 2. Named Mirror Lanes (Primary + Mirror 1, Mirror 2, Mirror 3, ...)
CREATE TABLE IF NOT EXISTS public.hydra_lanes (
  lane_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  lane_key text NOT NULL CHECK (lane_key ~ '^(primary|mirror_[1-9][0-9]*)$'),
  lane_role text NOT NULL CHECK (lane_role IN ('primary', 'mirror')),
  lane_index integer NOT NULL DEFAULT 0 CHECK (lane_index >= 0),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
  required boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  min_verified_copies integer NOT NULL DEFAULT 1 CHECK (min_verified_copies >= 1),
  failure_domain_policy jsonb NOT NULL DEFAULT '{"requireProviderIndependence":true,"requireDistinctWorker":true}'::jsonb,
  health_status text NOT NULL DEFAULT 'unknown'
    CHECK (health_status IN ('healthy', 'degraded', 'unconfigured', 'blocked', 'offline', 'unknown')),
  last_verified_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, lane_key)
);

CREATE INDEX IF NOT EXISTS idx_hydra_lanes_drive_order
  ON public.hydra_lanes (drive_id, lane_index ASC, lane_key ASC);

CREATE INDEX IF NOT EXISTS idx_hydra_lanes_owner
  ON public.hydra_lanes (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_lanes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_lanes_service_all" ON public.hydra_lanes;
CREATE POLICY "hydra_lanes_service_all"
  ON public.hydra_lanes FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_lanes_owner_access" ON public.hydra_lanes;
CREATE POLICY "hydra_lanes_owner_access"
  ON public.hydra_lanes FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

-- 3. Durable Owner-Scoped Routing Policies (Category x Lane -> Provider Priority & Constraints)
CREATE TABLE IF NOT EXISTS public.hydra_routing_policies (
  policy_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  category text NOT NULL CHECK (category IN ('git', 'bucket', 'database', 'physical')),
  lane_key text NOT NULL CHECK (lane_key ~ '^(primary|mirror_[1-9][0-9]*)$'),
  preferred_providers jsonb NOT NULL DEFAULT '[]'::jsonb,
  allowed_providers jsonb NOT NULL DEFAULT '[]'::jsonb,
  required_replica_coverage integer NOT NULL DEFAULT 1 CHECK (required_replica_coverage >= 0),
  require_provider_independence boolean NOT NULL DEFAULT true,
  require_distinct_failure_domain boolean NOT NULL DEFAULT true,
  auto_onboard boolean NOT NULL DEFAULT true,
  auto_backfill boolean NOT NULL DEFAULT true,
  priority integer NOT NULL DEFAULT 100,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, category, lane_key)
);

CREATE INDEX IF NOT EXISTS idx_hydra_routing_policies_drive_cat
  ON public.hydra_routing_policies (drive_id, category, priority ASC);

CREATE INDEX IF NOT EXISTS idx_hydra_routing_policies_owner
  ON public.hydra_routing_policies (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_routing_policies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_routing_policies_service_all" ON public.hydra_routing_policies;
CREATE POLICY "hydra_routing_policies_service_all"
  ON public.hydra_routing_policies FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_routing_policies_owner_access" ON public.hydra_routing_policies;
CREATE POLICY "hydra_routing_policies_owner_access"
  ON public.hydra_routing_policies FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

-- 4. Per-Lane Desired & Observed Asset Placement + Independent Verification State
CREATE TABLE IF NOT EXISTS public.hydra_asset_lane_placements (
  placement_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  asset_id text NOT NULL REFERENCES public.hydra_assets(asset_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  lane_key text NOT NULL CHECK (lane_key ~ '^(primary|mirror_[1-9][0-9]*)$'),
  desired_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  observed_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  observed_object_key text,
  observed_sha256 text,
  observed_size_bytes bigint CHECK (observed_size_bytes IS NULL OR observed_size_bytes >= 0),
  verified_at timestamptz,
  placement_state text NOT NULL DEFAULT 'unprotected'
    CHECK (placement_state IN (
      'aligned',
      'pending_backfill',
      'pending_migration',
      'migrating',
      'verifying',
      'retiring_old',
      'degraded',
      'unprotected',
      'tombstoned',
      'purged'
    )),
  migration_target_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  migration_target_object_key text,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_error_code text,
  last_error_message text,
  next_retry_at timestamptz,
  checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, asset_id, lane_key)
);

CREATE INDEX IF NOT EXISTS idx_hydra_lane_placements_drive_lane_state
  ON public.hydra_asset_lane_placements (drive_id, lane_key, placement_state);

CREATE INDEX IF NOT EXISTS idx_hydra_lane_placements_asset
  ON public.hydra_asset_lane_placements (asset_id, lane_key);

CREATE INDEX IF NOT EXISTS idx_hydra_lane_placements_owner
  ON public.hydra_asset_lane_placements (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_asset_lane_placements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_lane_placements_service_all" ON public.hydra_asset_lane_placements;
CREATE POLICY "hydra_lane_placements_service_all"
  ON public.hydra_asset_lane_placements FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_lane_placements_owner_access" ON public.hydra_asset_lane_placements;
CREATE POLICY "hydra_lane_placements_owner_access"
  ON public.hydra_asset_lane_placements FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

-- 5. Durable Idempotent Provider Onboarding & Reconciliation Events
CREATE TABLE IF NOT EXISTS public.hydra_onboarding_events (
  event_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 256),
  event_type text NOT NULL CHECK (event_type IN (
    'account_added',
    'account_updated',
    'account_revoked',
    'account_enabled',
    'account_disabled',
    'periodic_reconcile',
    'manual_reconcile'
  )),
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 64),
  account_alias text NOT NULL CHECK (char_length(account_alias) BETWEEN 1 AND 128),
  provider_account_id uuid REFERENCES atax_private.provider_accounts(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending',
    'processing',
    'completed',
    'awaiting_selection',
    'blocked',
    'failed',
    'skipped'
  )),
  reason_code text,
  reason_detail text,
  discovered_resources jsonb NOT NULL DEFAULT '[]'::jsonb,
  assigned_lane_key text,
  provisioned_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_retry_at timestamptz,
  lease_id text,
  lease_expires_at timestamptz,
  checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (drive_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_hydra_onboarding_events_drive_status
  ON public.hydra_onboarding_events (drive_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_hydra_onboarding_events_owner
  ON public.hydra_onboarding_events (owner_subject, updated_at DESC);

ALTER TABLE public.hydra_onboarding_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_onboarding_events_service_all" ON public.hydra_onboarding_events;
CREATE POLICY "hydra_onboarding_events_service_all"
  ON public.hydra_onboarding_events FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_onboarding_events_owner_access" ON public.hydra_onboarding_events;
CREATE POLICY "hydra_onboarding_events_owner_access"
  ON public.hydra_onboarding_events FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

-- 6. Safe data migration for existing Hydrives: seed default lanes (primary, mirror_1, mirror_2)
INSERT INTO public.hydra_lanes (lane_id, drive_id, owner_subject, lane_key, lane_role, lane_index, label, required, enabled)
SELECT 'hlane_' || d.drive_id || '_primary', d.drive_id, d.owner_subject, 'primary', 'primary', 0, 'Primary Hydrive', true, true
FROM public.hydra_drives d
ON CONFLICT (drive_id, lane_key) DO NOTHING;

INSERT INTO public.hydra_lanes (lane_id, drive_id, owner_subject, lane_key, lane_role, lane_index, label, required, enabled)
SELECT 'hlane_' || d.drive_id || '_mirror_1', d.drive_id, d.owner_subject, 'mirror_1', 'mirror', 1, 'Mirror 1', true, true
FROM public.hydra_drives d
ON CONFLICT (drive_id, lane_key) DO NOTHING;

INSERT INTO public.hydra_lanes (lane_id, drive_id, owner_subject, lane_key, lane_role, lane_index, label, required, enabled)
SELECT 'hlane_' || d.drive_id || '_mirror_2', d.drive_id, d.owner_subject, 'mirror_2', 'mirror', 2, 'Mirror 2', false, true
FROM public.hydra_drives d
ON CONFLICT (drive_id, lane_key) DO NOTHING;

-- 7. Seed default editable routing policies for existing Hydrives (does not overwrite existing policies)
INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_bucket_primary', d.drive_id, d.owner_subject, 'bucket', 'primary', '["backblaze_b2"]'::jsonb, '["backblaze_b2","cloudflare_r2","tigris"]'::jsonb, 10
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_bucket_mirror_1', d.drive_id, d.owner_subject, 'bucket', 'mirror_1', '["cloudflare_r2"]'::jsonb, '["cloudflare_r2","tigris","backblaze_b2"]'::jsonb, 20
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_bucket_mirror_2', d.drive_id, d.owner_subject, 'bucket', 'mirror_2', '["tigris"]'::jsonb, '["tigris","cloudflare_r2","backblaze_b2"]'::jsonb, 30
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_database_primary', d.drive_id, d.owner_subject, 'database', 'primary', '["supabase_db"]'::jsonb, '["supabase_db","neon","postgres"]'::jsonb, 10
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_database_mirror_1', d.drive_id, d.owner_subject, 'database', 'mirror_1', '["neon"]'::jsonb, '["neon","postgres","supabase_db"]'::jsonb, 20
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_database_mirror_2', d.drive_id, d.owner_subject, 'database', 'mirror_2', '["postgres"]'::jsonb, '["postgres","neon","supabase_db"]'::jsonb, 30
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_git_primary', d.drive_id, d.owner_subject, 'git', 'primary', '["github"]'::jsonb, '["github","gitlab"]'::jsonb, 10
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_git_mirror_1', d.drive_id, d.owner_subject, 'git', 'mirror_1', '["gitlab"]'::jsonb, '["gitlab","github"]'::jsonb, 20
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_git_mirror_2', d.drive_id, d.owner_subject, 'git', 'mirror_2', '["bitbucket","gitea"]'::jsonb, '["bitbucket","gitea","gitlab","github"]'::jsonb, 30
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_physical_primary', d.drive_id, d.owner_subject, 'physical', 'primary', '["atax_remote"]'::jsonb, '["atax_remote"]'::jsonb, 10
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_physical_mirror_1', d.drive_id, d.owner_subject, 'physical', 'mirror_1', '["atax_remote"]'::jsonb, '["atax_remote"]'::jsonb, 20
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

INSERT INTO public.hydra_routing_policies (policy_id, drive_id, owner_subject, category, lane_key, preferred_providers, allowed_providers, priority)
SELECT 'hpol_' || d.drive_id || '_physical_mirror_2', d.drive_id, d.owner_subject, 'physical', 'mirror_2', '["atax_remote"]'::jsonb, '["atax_remote"]'::jsonb, 30
FROM public.hydra_drives d ON CONFLICT (drive_id, category, lane_key) DO NOTHING;

-- 8. Safely backfill existing asset placements into hydra_asset_lane_placements
INSERT INTO public.hydra_asset_lane_placements (
  placement_id, drive_id, asset_id, owner_subject, lane_key,
  desired_shard_id, observed_shard_id, observed_object_key, observed_sha256,
  observed_size_bytes, verified_at, placement_state
)
SELECT
  'hplc_' || a.asset_id || '_primary',
  a.drive_id,
  a.asset_id,
  a.owner_subject,
  'primary',
  a.primary_shard_id,
  a.primary_shard_id,
  a.primary_object_key,
  CASE WHEN a.primary_verified_at IS NOT NULL THEN a.sha256_checksum ELSE NULL END,
  CASE WHEN a.primary_verified_at IS NOT NULL THEN a.size_bytes ELSE NULL END,
  a.primary_verified_at,
  CASE
    WHEN a.protection_status = 'tombstoned' THEN 'tombstoned'
    WHEN a.protection_status = 'deleted' THEN 'purged'
    WHEN a.primary_verified_at IS NOT NULL THEN 'aligned'
    ELSE 'unprotected'
  END
FROM public.hydra_assets a
WHERE a.primary_shard_id IS NOT NULL
ON CONFLICT (drive_id, asset_id, lane_key) DO NOTHING;

INSERT INTO public.hydra_asset_lane_placements (
  placement_id, drive_id, asset_id, owner_subject, lane_key,
  desired_shard_id, observed_shard_id, observed_object_key, observed_sha256,
  observed_size_bytes, verified_at, placement_state
)
SELECT
  'hplc_' || a.asset_id || '_mirror_1',
  a.drive_id,
  a.asset_id,
  a.owner_subject,
  'mirror_1',
  COALESCE(a.desired_mirror_shard_id, a.mirror_shard_id),
  a.mirror_shard_id,
  a.mirror_object_key,
  CASE WHEN a.mirror_verified_at IS NOT NULL THEN a.sha256_checksum ELSE NULL END,
  CASE WHEN a.mirror_verified_at IS NOT NULL THEN a.size_bytes ELSE NULL END,
  a.mirror_verified_at,
  CASE
    WHEN a.protection_status = 'tombstoned' THEN 'tombstoned'
    WHEN a.protection_status = 'deleted' THEN 'purged'
    WHEN a.mirror_verified_at IS NOT NULL THEN 'aligned'
    ELSE 'pending_backfill'
  END
FROM public.hydra_assets a
WHERE a.mirror_shard_id IS NOT NULL OR a.desired_mirror_shard_id IS NOT NULL
ON CONFLICT (drive_id, asset_id, lane_key) DO NOTHING;

-- 9. Fix stale next_sync_at values where next_sync_at <= last_sync_at
UPDATE public.hydra_drives
SET next_sync_at = last_sync_at + (sync_interval_minutes * interval '1 minute')
WHERE sync_schedule_mode <> 'manual'
  AND last_sync_at IS NOT NULL
  AND (next_sync_at IS NULL OR next_sync_at <= last_sync_at);

COMMIT;
