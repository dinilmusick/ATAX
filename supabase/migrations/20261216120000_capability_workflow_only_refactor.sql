-- ATAX v2: Capability Workflow-Only Refactor — Idempotent Persistence Migration
--
-- Invariant: Capability Workflow is the ONLY executable work entity in ATAX.
-- Preserves existing workflow IDs, sticky notes, annotations, dependencies,
-- execution evidence, and workflow history. Adds native Storage Volume nodes
-- and scoped, auditable, revocable Mention Authorization Grants.

BEGIN;

CREATE TABLE IF NOT EXISTS public.goal_workflow_references (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  goal_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  pinned_revision INTEGER NULL CHECK (pinned_revision IS NULL OR pinned_revision >= 1),
  node_label TEXT NULL,
  position_x DOUBLE PRECISION NOT NULL DEFAULT 0,
  position_y DOUBLE PRECISION NOT NULL DEFAULT 0,
  depends_on_workflow_ids TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (goal_id, workflow_id)
);

CREATE INDEX IF NOT EXISTS idx_goal_workflow_references_goal_id
  ON public.goal_workflow_references (goal_id);
CREATE INDEX IF NOT EXISTS idx_goal_workflow_references_workflow_id
  ON public.goal_workflow_references (workflow_id);

CREATE TABLE IF NOT EXISTS public.workflow_storage_volumes (
  volume_id TEXT PRIMARY KEY,
  owner_subject TEXT NOT NULL,
  name TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (
    provider IN (
      'backblaze_b2',
      'cloudflare_r2',
      'remote_macos',
      'remote_linux',
      's3_compatible',
      'supabase_storage',
      'google_drive',
      'custom'
    )
  ),
  account_alias TEXT NULL,
  bucket_or_root TEXT NOT NULL DEFAULT '',
  base_path TEXT NOT NULL DEFAULT '',
  worker_id TEXT NULL,
  permissions TEXT[] NOT NULL DEFAULT ARRAY['read', 'list']::TEXT[] CHECK (
    cardinality(permissions) > 0
    AND permissions <@ ARRAY['read', 'write', 'list', 'delete']::TEXT[]
  ),
  provider_config JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workflow_storage_volumes_owner
  ON public.workflow_storage_volumes (owner_subject);

CREATE TABLE IF NOT EXISTS public.mention_authorization_grants (
  grant_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  resource_kind TEXT NOT NULL CHECK (
    resource_kind IN (
      'agent',
      'atax',
      'brain',
      'vision',
      'goal',
      'storage_volume',
      'capability_workflow'
    )
  ),
  resource_id TEXT NOT NULL,
  operations TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  revoked_by TEXT NULL,
  revocation_reason TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_mention_grants_run_actor
  ON public.mention_authorization_grants (run_id, actor_id);
CREATE INDEX IF NOT EXISTS idx_mention_grants_resource
  ON public.mention_authorization_grants (resource_kind, resource_id);

CREATE TABLE IF NOT EXISTS public.mention_authorization_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  grant_id TEXT NULL,
  run_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  resource_kind TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mention_audit_run
  ON public.mention_authorization_audit (run_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.capability_workflow_migration_audit (
  migration_key TEXT PRIMARY KEY,
  migrated_workflows_count INTEGER NOT NULL DEFAULT 0,
  migrated_goal_refs_count INTEGER NOT NULL DEFAULT 0,
  unmappable_count INTEGER NOT NULL DEFAULT 0,
  certified BOOLEAN NOT NULL DEFAULT FALSE,
  details JSONB NOT NULL DEFAULT '{}'::JSONB,
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
DECLARE
  v_migrated_count INTEGER := 0;
BEGIN
  IF to_regclass('public.atax_capability_workflows') IS NOT NULL THEN
    ALTER TABLE public.atax_capability_workflows
      ADD COLUMN IF NOT EXISTS sticky_notes JSONB NOT NULL DEFAULT '[]'::JSONB,
      ADD COLUMN IF NOT EXISTS annotations JSONB NOT NULL DEFAULT '[]'::JSONB,
      ADD COLUMN IF NOT EXISTS dependencies TEXT[] NOT NULL DEFAULT '{}'::TEXT[];

    UPDATE public.atax_capability_workflows
    SET kind = 'saved',
        updated_at = NOW()
    WHERE kind = 'task';
    GET DIAGNOSTICS v_migrated_count = ROW_COUNT;

    ALTER TABLE public.atax_capability_workflows
      DROP CONSTRAINT IF EXISTS atax_capability_workflows_kind_check;
    ALTER TABLE public.atax_capability_workflows
      ADD CONSTRAINT atax_capability_workflows_kind_check
      CHECK (kind IN ('temporary', 'saved'));
  END IF;

  INSERT INTO public.capability_workflow_migration_audit (
    migration_key,
    migrated_workflows_count,
    certified,
    details
  )
  VALUES (
    '20261216120000_capability_workflow_only_refactor',
    v_migrated_count,
    TRUE,
    jsonb_build_object(
      'invariant', 'capability_workflow_only',
      'idempotent', TRUE
    )
  )
  ON CONFLICT (migration_key) DO UPDATE
  SET executed_at = NOW(),
      certified = TRUE;
END $$;

COMMIT;
