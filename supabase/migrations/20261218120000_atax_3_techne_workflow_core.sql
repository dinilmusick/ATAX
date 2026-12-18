-- ATAX 3.0 Techne Core — Canonical Workflow Schema, Provenance, Goal-Scoped Instances & Transitive Dependency Persistence
--
-- Idempotent migration that:
--  1. Extends public.atax_capability_workflows with canonical ATAX 3.0 columns:
--     entity_kind ('workflow'), scope ('temporary' | 'reusable' | 'goal_instance'),
--     goal_id, goal_node_id, source_workflow_id, source_workflow_revision,
--     synced_source_revision, and provenance jsonb.
--  2. Exposes canonical public.atax_workflows view over public.atax_capability_workflows
--     so legacy RPCs/queries and ATAX 3.0 canonical Workflow queries share one source of truth.
--  3. Extends public.capability_workflow_runs with caller/callee nested run provenance
--     (parent_run_id, root_run_id, call_provenance jsonb).
--  4. Adds public.atax_workflow_dependencies table to index caller -> callee Workflow edges
--     for fast transitive dependency inspection and cycle prevention.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Extend atax_capability_workflows with canonical Workflow & Goal-instance columns
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.atax_capability_workflows') IS NOT NULL THEN
    ALTER TABLE public.atax_capability_workflows
      ADD COLUMN IF NOT EXISTS entity_kind text NOT NULL DEFAULT 'workflow',
      ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'temporary',
      ADD COLUMN IF NOT EXISTS goal_id text NULL,
      ADD COLUMN IF NOT EXISTS goal_node_id text NULL,
      ADD COLUMN IF NOT EXISTS source_workflow_id text NULL,
      ADD COLUMN IF NOT EXISTS source_workflow_revision integer NULL,
      ADD COLUMN IF NOT EXISTS synced_source_revision integer NULL,
      ADD COLUMN IF NOT EXISTS provenance jsonb NULL;

    -- Backfill scope for existing saved rows
    UPDATE public.atax_capability_workflows
    SET scope = 'reusable'
    WHERE kind = 'saved' AND scope = 'temporary';

    ALTER TABLE public.atax_capability_workflows
      DROP CONSTRAINT IF EXISTS atax_capability_workflows_scope_check;
    ALTER TABLE public.atax_capability_workflows
      ADD CONSTRAINT atax_capability_workflows_scope_check
      CHECK (scope IN ('temporary', 'reusable', 'goal_instance'));

    ALTER TABLE public.atax_capability_workflows
      DROP CONSTRAINT IF EXISTS atax_capability_workflows_entity_kind_check;
    ALTER TABLE public.atax_capability_workflows
      ADD CONSTRAINT atax_capability_workflows_entity_kind_check
      CHECK (entity_kind IN ('workflow', 'capability_workflow'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_atax_workflows_goal_scope
  ON public.atax_capability_workflows (owner_subject, goal_id, scope)
  WHERE goal_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_atax_workflows_source_provenance
  ON public.atax_capability_workflows (source_workflow_id, source_workflow_revision)
  WHERE source_workflow_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Canonical public.atax_workflows view
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.atax_workflows AS
SELECT
  id,
  entity_kind,
  kind,
  scope,
  owner_subject,
  goal_id,
  goal_node_id,
  source_workflow_id,
  source_workflow_revision,
  synced_source_revision,
  provenance,
  slug,
  name,
  description,
  definition,
  revision,
  status,
  last_run_id,
  created_at,
  updated_at,
  expires_at
FROM public.atax_capability_workflows;

-- ---------------------------------------------------------------------------
-- 3. Nested Workflow caller/callee provenance on capability_workflow_runs
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.capability_workflow_runs') IS NOT NULL THEN
    ALTER TABLE public.capability_workflow_runs
      ADD COLUMN IF NOT EXISTS parent_run_id text NULL,
      ADD COLUMN IF NOT EXISTS root_run_id text NULL,
      ADD COLUMN IF NOT EXISTS call_provenance jsonb NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_parent_run
  ON public.capability_workflow_runs (parent_run_id)
  WHERE parent_run_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_root_run
  ON public.capability_workflow_runs (root_run_id)
  WHERE root_run_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Indexed Workflow-to-Workflow dependency edges for transitive cycle queries
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.atax_workflow_dependencies (
  owner_subject text NOT NULL,
  caller_workflow_id text NOT NULL REFERENCES public.atax_capability_workflows(id) ON DELETE CASCADE,
  caller_node_id text NOT NULL,
  callee_workflow_id text NOT NULL,
  pinned_revision integer NULL CHECK (pinned_revision IS NULL OR pinned_revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (caller_workflow_id, caller_node_id),
  CONSTRAINT chk_atax_workflow_no_self_dep CHECK (caller_workflow_id <> callee_workflow_id)
);

CREATE INDEX IF NOT EXISTS idx_atax_workflow_deps_callee
  ON public.atax_workflow_dependencies (owner_subject, callee_workflow_id);

ALTER TABLE public.atax_workflow_dependencies ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 5. Extend goal_workflow_references with Goal-instance provenance columns
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.goal_workflow_references') IS NOT NULL THEN
    ALTER TABLE public.goal_workflow_references
      ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'reusable',
      ADD COLUMN IF NOT EXISTS source_workflow_id text NULL,
      ADD COLUMN IF NOT EXISTS source_workflow_revision integer NULL;
  END IF;
END $$;

COMMIT;
