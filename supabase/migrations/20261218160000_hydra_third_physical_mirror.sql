-- Hydra Third Mirror (Physical ATAX Remote Workspace Directories) & Capacity Parity
-- Adds 'physical_mirror' as the dedicated 3rd-tier physical backup mirror role so
-- ATAX Remote app workspace directories provide offline-resilient physical backups
-- without polluting the cloud mirror tier.

DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.hydra_layouts'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.hydra_layouts DROP CONSTRAINT %I', c_name);
  END LOOP;

  FOR c_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.hydra_shards'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.hydra_shards DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE public.hydra_layouts
  ADD CONSTRAINT hydra_layouts_role_check
  CHECK (role IN ('primary', 'mirror', 'physical_mirror'));

ALTER TABLE public.hydra_shards
  ADD CONSTRAINT hydra_shards_role_check
  CHECK (role IN ('primary', 'mirror', 'physical_mirror'));

ALTER TABLE public.hydra_shards
  DROP CONSTRAINT IF EXISTS hydra_shards_physical_mirror_category_check;

ALTER TABLE public.hydra_shards
  ADD CONSTRAINT hydra_shards_physical_mirror_category_check
  CHECK (role <> 'physical_mirror' OR category = 'physical');

-- Provision the Third Mirror (physical_mirror) layout for all existing Hydrives
INSERT INTO public.hydra_layouts (layout_id, drive_id, owner_subject, role, label, created_at, updated_at)
SELECT
  d.drive_id || '_physical_mirror',
  d.drive_id,
  d.owner_subject,
  'physical_mirror',
  'Third Mirror (Physical ATAX Remote Backup)',
  now(),
  now()
FROM public.hydra_drives d
ON CONFLICT (drive_id, role) DO NOTHING;
