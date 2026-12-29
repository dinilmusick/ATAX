-- Per-Hydrive metadata catalogue bindings. This records references only.
-- It does not connect accounts, provision databases, or initialize Hydrives.
BEGIN;

-- The shared Hydra contract already defines database as a storage category.
-- Bring the durable shard/folder/asset constraints into alignment. This adds
-- support for database assets/shards; it does not provision a catalogue.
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

CREATE TABLE IF NOT EXISTS public.hydra_catalogue_bindings (
  binding_id text PRIMARY KEY,
  drive_id text NOT NULL UNIQUE REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('supabase_db', 'neon')),
  account_alias text NOT NULL CHECK (char_length(trim(account_alias)) BETWEEN 1 AND 120),
  provider_account_id uuid REFERENCES atax_private.provider_accounts(id) ON DELETE SET NULL,
  external_database_ref text,
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  connection_status text NOT NULL DEFAULT 'awaiting_account'
    CHECK (connection_status IN ('awaiting_account', 'awaiting_database', 'connected', 'degraded', 'disabled')),
  last_verified_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (external_database_ref IS NULL OR char_length(trim(external_database_ref)) BETWEEN 1 AND 512)
);
CREATE INDEX IF NOT EXISTS idx_hydra_catalogue_bindings_owner
  ON public.hydra_catalogue_bindings (owner_subject, updated_at DESC);
ALTER TABLE public.hydra_catalogue_bindings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "hydra_catalogue_bindings_service_all" ON public.hydra_catalogue_bindings;
CREATE POLICY "hydra_catalogue_bindings_service_all"
  ON public.hydra_catalogue_bindings FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "hydra_catalogue_bindings_owner_access" ON public.hydra_catalogue_bindings;
CREATE POLICY "hydra_catalogue_bindings_owner_access"
  ON public.hydra_catalogue_bindings FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);
COMMENT ON TABLE public.hydra_catalogue_bindings IS
  'Control-plane references for one external metadata catalogue database per Hydrive; no credentials and no provisioning.';
COMMIT;
