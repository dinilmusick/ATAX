-- Hydra / Hydrive Mandatory Primary Drive & Mandatory Mirror Invariant Migration
-- Establishes database-level enforcement that every owner's main Hydrive is
-- marked primary & mandatory with a mandatory independent mirror layout,
-- preventing deletion or demotion of the mandatory primary drive and its layouts.

BEGIN;

ALTER TABLE public.hydra_drives
  ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_mandatory boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS mirror_required boolean NOT NULL DEFAULT true;

-- Backfill existing drives so every owner's main Hydrive is marked primary + mandatory mirror.
UPDATE public.hydra_drives
SET
  is_primary = true,
  is_mandatory = true,
  mirror_required = true
WHERE is_primary IS DISTINCT FROM true
   OR is_mandatory IS DISTINCT FROM true
   OR mirror_required IS DISTINCT FROM true;

CREATE UNIQUE INDEX IF NOT EXISTS idx_hydra_drives_one_primary_per_owner
  ON public.hydra_drives (owner_subject)
  WHERE is_primary = true;

-- Prevent deleting a mandatory primary Hydrive.
CREATE OR REPLACE FUNCTION public.prevent_mandatory_hydra_drive_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.is_primary = true OR OLD.is_mandatory = true THEN
    RAISE EXCEPTION 'Cannot delete mandatory primary Hydrive (%) — ATAX requires a primary Hydrive to be maintained during all operations.', OLD.drive_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_mandatory_hydra_drive_delete ON public.hydra_drives;
CREATE TRIGGER trg_prevent_mandatory_hydra_drive_delete
  BEFORE DELETE ON public.hydra_drives
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_mandatory_hydra_drive_delete();

-- Prevent demoting a mandatory primary Hydrive or disabling its mandatory mirror policy.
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

  IF NEW.is_primary = true THEN
    NEW.is_mandatory := true;
    NEW.mirror_required := true;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_mandatory_hydra_drive_demotion ON public.hydra_drives;
CREATE TRIGGER trg_prevent_mandatory_hydra_drive_demotion
  BEFORE UPDATE ON public.hydra_drives
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_mandatory_hydra_drive_demotion();

-- Prevent deleting the primary or mirror layout of a mandatory primary Hydrive.
CREATE OR REPLACE FUNCTION public.prevent_mandatory_hydra_layout_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  drive_mandatory boolean;
BEGIN
  SELECT (is_primary OR is_mandatory OR mirror_required)
    INTO drive_mandatory
  FROM public.hydra_drives
  WHERE drive_id = OLD.drive_id;

  IF COALESCE(drive_mandatory, false) = true AND OLD.role IN ('primary', 'mirror') THEN
    RAISE EXCEPTION 'Cannot delete mandatory % layout (%) for primary Hydrive (%).', OLD.role, OLD.layout_id, OLD.drive_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_mandatory_hydra_layout_delete ON public.hydra_layouts;
CREATE TRIGGER trg_prevent_mandatory_hydra_layout_delete
  BEFORE DELETE ON public.hydra_layouts
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_mandatory_hydra_layout_delete();

COMMIT;
