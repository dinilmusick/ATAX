-- ============================================================================
-- Hydra / Hydrive — Add `database` as 4th Canonical Shard Category
--
-- Extends Hydra shard, folder, and asset category constraints from
-- ('git', 'bucket', 'physical') to ('git', 'bucket', 'database', 'physical')
-- so managed user database accounts (Supabase, Neon, Turso, PostgreSQL,
-- PlanetScale, MongoDB — distinct from ATAX's own internal backend) are
-- unified into Hydrive primary/mirror layouts with full H1-H6 guarantees.
-- ============================================================================

ALTER TABLE public.hydra_shards
  DROP CONSTRAINT IF EXISTS hydra_shards_category_check;

ALTER TABLE public.hydra_shards
  ADD CONSTRAINT hydra_shards_category_check
  CHECK (category IN ('git', 'bucket', 'database', 'physical'));

ALTER TABLE public.hydra_folders
  DROP CONSTRAINT IF EXISTS hydra_folders_default_category_check;

ALTER TABLE public.hydra_folders
  ADD CONSTRAINT hydra_folders_default_category_check
  CHECK (default_category IS NULL OR default_category IN ('git', 'bucket', 'database', 'physical'));

ALTER TABLE public.hydra_assets
  DROP CONSTRAINT IF EXISTS hydra_assets_classification_category_check;

ALTER TABLE public.hydra_assets
  ADD CONSTRAINT hydra_assets_classification_category_check
  CHECK (classification_category IN ('git', 'bucket', 'database', 'physical'));
