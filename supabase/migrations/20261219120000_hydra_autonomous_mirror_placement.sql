-- ============================================================================
-- Hydra / Hydrive — Autonomous Mirror Placement, Redistribution & Retry State
--
-- Extends the canonical Hydrive tables (hydra_assets, hydra_replications,
-- hydra_sync_runs) to durably persist:
--   - Deterministic desired vs. observed mirror placement per logical asset
--   - Resumable, idempotent migration state & target checkpoints
--   - Persisted retry counters, error diagnostics, and next retry timestamps
--   - Rebalance / retirement audit trail on hydra_replications
--
-- Invariants preserved:
--   - No parallel asset registry
--   - No extra drives or partitions
--   - Zero raw credential columns (H3)
--   - Row Level Security remains enabled on all Hydra tables
-- ============================================================================

BEGIN;

-- 1. Extend public.hydra_assets with durable placement, migration checkpoint, and retry state
ALTER TABLE public.hydra_assets
  ADD COLUMN IF NOT EXISTS desired_mirror_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS placement_state text NOT NULL DEFAULT 'aligned',
  ADD COLUMN IF NOT EXISTS placement_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS placement_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS migration_target_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS migration_target_object_key text,
  ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error_code text,
  ADD COLUMN IF NOT EXISTS last_error_message text,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz;

ALTER TABLE public.hydra_assets
  DROP CONSTRAINT IF EXISTS hydra_assets_placement_state_check;

ALTER TABLE public.hydra_assets
  ADD CONSTRAINT hydra_assets_placement_state_check
  CHECK (placement_state IN (
    'aligned',
    'pending_migration',
    'migrating',
    'verifying',
    'retiring_old',
    'degraded',
    'unprotected'
  ));

ALTER TABLE public.hydra_assets
  DROP CONSTRAINT IF EXISTS hydra_assets_placement_version_check;

ALTER TABLE public.hydra_assets
  ADD CONSTRAINT hydra_assets_placement_version_check
  CHECK (placement_version >= 1);

ALTER TABLE public.hydra_assets
  DROP CONSTRAINT IF EXISTS hydra_assets_retry_count_check;

ALTER TABLE public.hydra_assets
  ADD CONSTRAINT hydra_assets_retry_count_check
  CHECK (retry_count >= 0);

-- Backfill existing assets so desired_mirror_shard_id matches current observed mirror
UPDATE public.hydra_assets
SET
  desired_mirror_shard_id = mirror_shard_id,
  placement_state = CASE
    WHEN protection_status = 'protected' AND mirror_shard_id IS NOT NULL THEN 'aligned'
    WHEN protection_status IN ('tombstoned', 'deleted') THEN 'aligned'
    WHEN mirror_shard_id IS NULL THEN 'unprotected'
    ELSE 'degraded'
  END,
  placement_updated_at = COALESCE(placement_updated_at, updated_at)
WHERE desired_mirror_shard_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_hydra_assets_placement_state
  ON public.hydra_assets (drive_id, placement_state);

CREATE INDEX IF NOT EXISTS idx_hydra_assets_desired_mirror
  ON public.hydra_assets (drive_id, desired_mirror_shard_id);

CREATE INDEX IF NOT EXISTS idx_hydra_assets_next_retry
  ON public.hydra_assets (drive_id, next_retry_at)
  WHERE next_retry_at IS NOT NULL;

-- 2. Extend public.hydra_replications with rebalance/retire operations & previous-mirror audit fields
ALTER TABLE public.hydra_replications
  DROP CONSTRAINT IF EXISTS hydra_replications_operation_check;

ALTER TABLE public.hydra_replications
  ADD CONSTRAINT hydra_replications_operation_check
  CHECK (operation IN (
    'write',
    'sync',
    'verify',
    'restore',
    'tombstone_purge',
    'rebalance',
    'retire'
  ));

ALTER TABLE public.hydra_replications
  ADD COLUMN IF NOT EXISTS previous_mirror_shard_id text REFERENCES public.hydra_shards(shard_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS previous_mirror_object_key text;

-- 3. Extend public.hydra_sync_runs with redistribution metrics
ALTER TABLE public.hydra_sync_runs
  ADD COLUMN IF NOT EXISTS assets_migrated integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS assets_retired integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS placement_reconciled boolean NOT NULL DEFAULT false;

-- Ensure RLS remains explicitly enabled on all modified tables
ALTER TABLE public.hydra_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hydra_replications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hydra_sync_runs ENABLE ROW LEVEL SECURITY;

COMMIT;
