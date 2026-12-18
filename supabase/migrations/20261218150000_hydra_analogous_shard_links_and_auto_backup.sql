-- Hydra / Hydrive Mandatory Analogous Shard Linkages & Automatic Deterministic Backup
-- Links every primary shard to its analogous provider-independent mirror shard of the
-- same category (git <-> git, bucket <-> bucket, database <-> database, physical <-> physical)
-- and enforces mandatory automatic deterministic backup on every primary Hydrive.

BEGIN;

-- 1. Enforce mandatory automatic deterministic backup flags on public.hydra_drives
ALTER TABLE public.hydra_drives
  ADD COLUMN IF NOT EXISTS auto_backup_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS auto_backup_mode text NOT NULL DEFAULT 'automatic_deterministic'
    CHECK (auto_backup_mode IN ('automatic_deterministic'));

UPDATE public.hydra_drives
SET
  auto_backup_enabled = true,
  auto_backup_mode = 'automatic_deterministic'
WHERE auto_backup_enabled IS DISTINCT FROM true
   OR auto_backup_mode IS DISTINCT FROM 'automatic_deterministic';

-- Extend demotion trigger so mandatory primary drives can never disable automatic backup
CREATE OR REPLACE FUNCTION public.prevent_mandatory_hydra_drive_demotion()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  other_primary_count integer;
BEGIN
  IF OLD.is_primary = true AND NEW.is_primary = false THEN
    SELECT count(*) INTO other_primary_count
    FROM public.hydra_drives
    WHERE owner_subject = OLD.owner_subject
      AND drive_id <> OLD.drive_id
      AND is_primary = true;
    IF other_primary_count = 0 THEN
      RAISE EXCEPTION 'Cannot unset primary flag on Hydrive (%) without another primary Hydrive for owner %.', OLD.drive_id, OLD.owner_subject
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.is_primary = true OR NEW.is_mandatory = true THEN
    NEW.is_mandatory := true;
    NEW.mirror_required := true;
    NEW.auto_backup_enabled := true;
    NEW.auto_backup_mode := 'automatic_deterministic';
  END IF;

  RETURN NEW;
END;
$$;

-- 2. Create public.hydra_shard_links for deterministic analogous primary -> mirror shard linkages
CREATE TABLE IF NOT EXISTS public.hydra_shard_links (
  link_id text PRIMARY KEY,
  drive_id text NOT NULL REFERENCES public.hydra_drives(drive_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  category text NOT NULL CHECK (category IN ('git', 'bucket', 'database', 'physical')),
  primary_shard_id text NOT NULL REFERENCES public.hydra_shards(shard_id) ON DELETE CASCADE,
  mirror_shard_id text NOT NULL REFERENCES public.hydra_shards(shard_id) ON DELETE CASCADE,
  auto_replicate boolean NOT NULL DEFAULT true,
  replication_mode text NOT NULL DEFAULT 'automatic_deterministic'
    CHECK (replication_mode IN ('automatic_deterministic')),
  is_mandatory boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'degraded', 'pending_mirror')),
  last_replicated_at timestamptz,
  last_verified_checksum text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, primary_shard_id, mirror_shard_id)
);

CREATE INDEX IF NOT EXISTS idx_hydra_shard_links_drive_category
  ON public.hydra_shard_links (drive_id, category, status);

CREATE INDEX IF NOT EXISTS idx_hydra_shard_links_primary
  ON public.hydra_shard_links (primary_shard_id);

CREATE INDEX IF NOT EXISTS idx_hydra_shard_links_mirror
  ON public.hydra_shard_links (mirror_shard_id);

ALTER TABLE public.hydra_shard_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hydra_shard_links_service_all" ON public.hydra_shard_links;
CREATE POLICY "hydra_shard_links_service_all"
  ON public.hydra_shard_links FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "hydra_shard_links_owner_access" ON public.hydra_shard_links;
CREATE POLICY "hydra_shard_links_owner_access"
  ON public.hydra_shard_links FOR ALL TO authenticated
  USING (owner_subject = auth.uid()::text) WITH CHECK (owner_subject = auth.uid()::text);

-- 3. Enforce analogous category match, primary/mirror roles, H1 provider independence,
--    and mandatory automatic replication on every hydra_shard_links write.
CREATE OR REPLACE FUNCTION public.validate_hydra_shard_link()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  p_rec record;
  m_rec record;
BEGIN
  SELECT drive_id, role, category, provider_family, worker_id
    INTO p_rec
  FROM public.hydra_shards
  WHERE shard_id = NEW.primary_shard_id;

  SELECT drive_id, role, category, provider_family, worker_id
    INTO m_rec
  FROM public.hydra_shards
  WHERE shard_id = NEW.mirror_shard_id;

  IF p_rec IS NULL OR m_rec IS NULL THEN
    RAISE EXCEPTION 'Both primary_shard_id and mirror_shard_id must reference existing shards.'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF p_rec.role <> 'primary' OR m_rec.role <> 'mirror' THEN
    RAISE EXCEPTION 'Analogous shard link must connect a primary shard to a mirror shard.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_rec.drive_id <> NEW.drive_id OR m_rec.drive_id <> NEW.drive_id THEN
    RAISE EXCEPTION 'Linked primary and mirror shards must belong to the same Hydrive (%).', NEW.drive_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_rec.category <> m_rec.category OR NEW.category <> p_rec.category THEN
    RAISE EXCEPTION 'Linked shards must be analogous (same category): primary=% mirror=% link=%.', p_rec.category, m_rec.category, NEW.category
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_rec.category <> 'physical' AND p_rec.provider_family = m_rec.provider_family THEN
    RAISE EXCEPTION 'Provider independence violation (H1): primary and mirror shards cannot share provider_family (%).', p_rec.provider_family
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_rec.category = 'physical' AND p_rec.worker_id IS NOT NULL AND p_rec.worker_id = m_rec.worker_id THEN
    RAISE EXCEPTION 'Provider independence violation (H1): physical primary and mirror shards cannot share worker_id (%).', p_rec.worker_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Mandatory default: automatic deterministic replication cannot be disabled
  NEW.auto_replicate := true;
  NEW.replication_mode := 'automatic_deterministic';
  NEW.is_mandatory := true;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_hydra_shard_link ON public.hydra_shard_links;
CREATE TRIGGER trg_validate_hydra_shard_link
  BEFORE INSERT OR UPDATE ON public.hydra_shard_links
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_hydra_shard_link();

COMMIT;
