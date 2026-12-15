-- Unified Capability Workflow Execution Persistence
-- Implements principal-scoped temporary (24h TTL), saved, and task capability workflows,
-- append-only execution runs with immutable definition snapshots, opt-in bounded/redacted
-- node checkpoints, and deterministic server-enforced 24-hour expiry & cleanup.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Canonical atax_capability_workflows table (temporary | saved | task)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.atax_capability_workflows (
  id text PRIMARY KEY,
  kind text NOT NULL DEFAULT 'temporary'
    CHECK (kind IN ('temporary', 'saved', 'task')),
  owner_subject text NOT NULL,
  task_id text,
  slug text,
  name text NOT NULL DEFAULT 'Untitled Workflow',
  description text NOT NULL DEFAULT '',
  definition jsonb NOT NULL DEFAULT '{}'::jsonb,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'queued', 'running', 'completed', 'failed', 'blocked', 'expired')),
  last_run_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_atax_capability_workflows_owner_kind
  ON public.atax_capability_workflows (owner_subject, kind, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_atax_capability_workflows_expires_at
  ON public.atax_capability_workflows (expires_at)
  WHERE kind = 'temporary' AND expires_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_atax_capability_workflows_task_id
  ON public.atax_capability_workflows (task_id)
  WHERE task_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Append-only capability_workflow_runs table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.capability_workflow_runs (
  id text PRIMARY KEY,
  workflow_id text NOT NULL REFERENCES public.atax_capability_workflows(id) ON DELETE CASCADE,
  workflow_revision integer NOT NULL CHECK (workflow_revision >= 1),
  definition_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  owner_subject text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'completed', 'failed', 'blocked')),
  node_summaries jsonb NOT NULL DEFAULT '[]'::jsonb,
  final_output_summary jsonb,
  failure jsonb,
  duration_ms integer NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  expires_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_capability_workflow_runs_wf_owner
  ON public.capability_workflow_runs (workflow_id, owner_subject, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_capability_workflow_runs_expires
  ON public.capability_workflow_runs (expires_at)
  WHERE expires_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Opt-in bounded/redacted capability_workflow_checkpoints table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.capability_workflow_checkpoints (
  id text PRIMARY KEY,
  workflow_id text NOT NULL REFERENCES public.atax_capability_workflows(id) ON DELETE CASCADE,
  run_id text NOT NULL REFERENCES public.capability_workflow_runs(id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  node_id text NOT NULL,
  phase text NOT NULL CHECK (phase IN ('input', 'output')),
  payload jsonb NOT NULL DEFAULT 'null'::jsonb,
  size_bytes integer NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  truncated boolean NOT NULL DEFAULT false,
  redacted boolean NOT NULL DEFAULT false,
  captured_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  CONSTRAINT uq_capability_workflow_checkpoint_locator UNIQUE (workflow_id, run_id, node_id, phase)
);

CREATE INDEX IF NOT EXISTS idx_capability_workflow_checkpoints_lookup
  ON public.capability_workflow_checkpoints (owner_subject, workflow_id, run_id, node_id, phase);

-- Enable RLS (service_role bypasses; protects direct anon/authenticated access)
ALTER TABLE public.atax_capability_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.capability_workflow_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.capability_workflow_checkpoints ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 4. Principal-scoped RPCs with deterministic 24-hour expiry enforcement
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_record_upsert_v1(
  owner_subject_in text,
  payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_id text := nullif(btrim(coalesce(payload->>'id', '')), '');
  v_kind text := coalesce(nullif(btrim(payload->>'kind'), ''), 'temporary');
  v_existing public.atax_capability_workflows%ROWTYPE;
  v_expires timestamptz;
  v_row public.atax_capability_workflows%ROWTYPE;
BEGIN
  IF owner_subject_in IS NULL OR btrim(owner_subject_in) = '' THEN
    RAISE EXCEPTION 'owner_subject_in is required';
  END IF;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'workflow id is required';
  END IF;
  IF v_kind NOT IN ('temporary', 'saved', 'task') THEN
    RAISE EXCEPTION 'Invalid workflow kind: %', v_kind;
  END IF;

  SELECT * INTO v_existing FROM public.atax_capability_workflows WHERE id = v_id;
  IF FOUND THEN
    IF v_existing.owner_subject <> owner_subject_in THEN
      RAISE EXCEPTION 'Workflow owner authorization failed';
    END IF;
    IF v_existing.kind = 'temporary' AND v_existing.expires_at IS NOT NULL AND v_existing.expires_at <= now() THEN
      RAISE EXCEPTION 'Temporary workflow has expired';
    END IF;
  END IF;

  v_expires := CASE
    WHEN v_kind = 'temporary' THEN coalesce((payload->>'expiresAt')::timestamptz, now() + interval '24 hours')
    ELSE NULL
  END;

  INSERT INTO public.atax_capability_workflows (
    id, kind, owner_subject, task_id, slug, name, description,
    definition, revision, status, last_run_id, created_at, updated_at, expires_at
  ) VALUES (
    v_id,
    v_kind,
    owner_subject_in,
    nullif(btrim(coalesce(payload->>'taskId', '')), ''),
    nullif(btrim(coalesce(payload->>'slug', '')), ''),
    coalesce(nullif(btrim(payload->>'name'), ''), nullif(btrim(payload->'definition'->>'name'), ''), v_id),
    coalesce(payload->>'description', payload->'definition'->>'description', ''),
    coalesce(payload->'definition', '{}'::jsonb),
    greatest(1, coalesce((payload->>'revision')::integer, 1)),
    coalesce(nullif(btrim(payload->>'status'), ''), 'draft'),
    nullif(btrim(coalesce(payload->>'lastRunId', '')), ''),
    coalesce((payload->>'createdAt')::timestamptz, now()),
    coalesce((payload->>'updatedAt')::timestamptz, now()),
    v_expires
  )
  ON CONFLICT (id) DO UPDATE SET
    kind = EXCLUDED.kind,
    task_id = coalesce(EXCLUDED.task_id, public.atax_capability_workflows.task_id),
    slug = coalesce(EXCLUDED.slug, public.atax_capability_workflows.slug),
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    definition = EXCLUDED.definition,
    revision = EXCLUDED.revision,
    status = EXCLUDED.status,
    last_run_id = coalesce(EXCLUDED.last_run_id, public.atax_capability_workflows.last_run_id),
    updated_at = EXCLUDED.updated_at,
    expires_at = EXCLUDED.expires_at
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'kind', v_row.kind,
    'ownerId', v_row.owner_subject,
    'taskId', v_row.task_id,
    'slug', v_row.slug,
    'name', v_row.name,
    'description', v_row.description,
    'definition', v_row.definition,
    'revision', v_row.revision,
    'status', v_row.status,
    'lastRunId', v_row.last_run_id,
    'createdAt', v_row.created_at,
    'updatedAt', v_row.updated_at,
    'expiresAt', v_row.expires_at
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_record_get_v1(
  owner_subject_in text,
  workflow_id_in text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_row public.atax_capability_workflows%ROWTYPE;
BEGIN
  IF owner_subject_in IS NULL OR btrim(owner_subject_in) = '' THEN
    RAISE EXCEPTION 'owner_subject_in is required';
  END IF;
  SELECT * INTO v_row
  FROM public.atax_capability_workflows
  WHERE id = workflow_id_in
    AND owner_subject = owner_subject_in
    AND (kind <> 'temporary' OR expires_at IS NULL OR expires_at > now());

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'kind', v_row.kind,
    'ownerId', v_row.owner_subject,
    'taskId', v_row.task_id,
    'slug', v_row.slug,
    'name', v_row.name,
    'description', v_row.description,
    'definition', v_row.definition,
    'revision', v_row.revision,
    'status', v_row.status,
    'lastRunId', v_row.last_run_id,
    'createdAt', v_row.created_at,
    'updatedAt', v_row.updated_at,
    'expiresAt', v_row.expires_at
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_history_list_v1(
  owner_subject_in text,
  kind_in text DEFAULT NULL,
  limit_in integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT coalesce(jsonb_agg(item ORDER BY updated_at DESC), '[]'::jsonb)
  FROM (
    SELECT
      updated_at,
      jsonb_build_object(
        'id', id,
        'kind', kind,
        'ownerId', owner_subject,
        'taskId', task_id,
        'slug', slug,
        'name', name,
        'description', description,
        'revision', revision,
        'status', status,
        'lastRunId', last_run_id,
        'createdAt', created_at,
        'updatedAt', updated_at,
        'expiresAt', expires_at
      ) AS item
    FROM public.atax_capability_workflows
    WHERE owner_subject = owner_subject_in
      AND (kind_in IS NULL OR kind = kind_in)
      AND (kind <> 'temporary' OR expires_at IS NULL OR expires_at > now())
    ORDER BY updated_at DESC
    LIMIT greatest(1, least(coalesce(limit_in, 50), 200))
  ) sub;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_run_record_v1(
  owner_subject_in text,
  payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_wf public.atax_capability_workflows%ROWTYPE;
  v_row public.capability_workflow_runs%ROWTYPE;
BEGIN
  IF owner_subject_in IS NULL OR btrim(owner_subject_in) = '' THEN
    RAISE EXCEPTION 'owner_subject_in is required';
  END IF;
  SELECT * INTO v_wf
  FROM public.atax_capability_workflows
  WHERE id = payload->>'workflowId'
    AND owner_subject = owner_subject_in;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workflow not found or owner authorization failed';
  END IF;
  IF v_wf.kind = 'temporary' AND v_wf.expires_at IS NOT NULL AND v_wf.expires_at <= now() THEN
    RAISE EXCEPTION 'Temporary workflow has expired';
  END IF;

  INSERT INTO public.capability_workflow_runs (
    id, workflow_id, workflow_revision, definition_snapshot, owner_subject,
    status, node_summaries, final_output_summary, failure, duration_ms,
    started_at, updated_at, completed_at, expires_at
  ) VALUES (
    payload->>'id',
    v_wf.id,
    greatest(1, coalesce((payload->>'workflowRevision')::integer, v_wf.revision)),
    coalesce(payload->'definitionSnapshot', v_wf.definition),
    owner_subject_in,
    coalesce(nullif(btrim(payload->>'status'), ''), 'completed'),
    coalesce(payload->'nodeSummaries', '[]'::jsonb),
    payload->'finalOutputSummary',
    payload->'failure',
    greatest(0, coalesce((payload->>'durationMs')::integer, 0)),
    coalesce((payload->>'startedAt')::timestamptz, now()),
    coalesce((payload->>'updatedAt')::timestamptz, now()),
    (payload->>'completedAt')::timestamptz,
    v_wf.expires_at
  )
  RETURNING * INTO v_row;

  UPDATE public.atax_capability_workflows
  SET status = v_row.status,
      last_run_id = v_row.id,
      updated_at = now()
  WHERE id = v_wf.id;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'workflowId', v_row.workflow_id,
    'workflowRevision', v_row.workflow_revision,
    'ownerId', v_row.owner_subject,
    'status', v_row.status,
    'nodeSummaries', v_row.node_summaries,
    'finalOutputSummary', v_row.final_output_summary,
    'failure', v_row.failure,
    'durationMs', v_row.duration_ms,
    'startedAt', v_row.started_at,
    'updatedAt', v_row.updated_at,
    'completedAt', v_row.completed_at,
    'expiresAt', v_row.expires_at
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_runs_list_v1(
  owner_subject_in text,
  workflow_id_in text,
  limit_in integer DEFAULT 25
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT coalesce(jsonb_agg(item ORDER BY started_at DESC), '[]'::jsonb)
  FROM (
    SELECT
      r.started_at,
      jsonb_build_object(
        'id', r.id,
        'workflowId', r.workflow_id,
        'workflowRevision', r.workflow_revision,
        'ownerId', r.owner_subject,
        'status', r.status,
        'nodeSummaries', r.node_summaries,
        'finalOutputSummary', r.final_output_summary,
        'failure', r.failure,
        'durationMs', r.duration_ms,
        'startedAt', r.started_at,
        'completedAt', r.completed_at
      ) AS item
    FROM public.capability_workflow_runs r
    WHERE r.owner_subject = owner_subject_in
      AND r.workflow_id = workflow_id_in
      AND (r.expires_at IS NULL OR r.expires_at > now())
    ORDER BY r.started_at DESC
    LIMIT greatest(1, least(coalesce(limit_in, 25), 100))
  ) sub;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_checkpoint_put_v1(
  owner_subject_in text,
  payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_wf public.atax_capability_workflows%ROWTYPE;
  v_row public.capability_workflow_checkpoints%ROWTYPE;
BEGIN
  IF owner_subject_in IS NULL OR btrim(owner_subject_in) = '' THEN
    RAISE EXCEPTION 'owner_subject_in is required';
  END IF;
  SELECT * INTO v_wf
  FROM public.atax_capability_workflows
  WHERE id = payload->>'workflowId'
    AND owner_subject = owner_subject_in;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workflow not found or owner authorization failed';
  END IF;

  INSERT INTO public.capability_workflow_checkpoints (
    id, workflow_id, run_id, owner_subject, node_id, phase,
    payload, size_bytes, truncated, redacted, captured_at, expires_at
  ) VALUES (
    payload->>'id',
    v_wf.id,
    payload->>'runId',
    owner_subject_in,
    payload->>'nodeId',
    payload->>'phase',
    coalesce(payload->'payload', 'null'::jsonb),
    greatest(0, coalesce((payload->>'sizeBytes')::integer, 0)),
    coalesce((payload->>'truncated')::boolean, false),
    coalesce((payload->>'redacted')::boolean, false),
    coalesce((payload->>'capturedAt')::timestamptz, now()),
    v_wf.expires_at
  )
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'workflowId', v_row.workflow_id,
    'runId', v_row.run_id,
    'nodeId', v_row.node_id,
    'phase', v_row.phase,
    'sizeBytes', v_row.size_bytes,
    'truncated', v_row.truncated,
    'redacted', v_row.redacted,
    'capturedAt', v_row.captured_at
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_checkpoint_get_v1(
  owner_subject_in text,
  workflow_id_in text,
  run_id_in text,
  node_id_in text,
  phase_in text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_row public.capability_workflow_checkpoints%ROWTYPE;
BEGIN
  IF owner_subject_in IS NULL OR btrim(owner_subject_in) = '' THEN
    RAISE EXCEPTION 'owner_subject_in is required';
  END IF;

  SELECT * INTO v_row
  FROM public.capability_workflow_checkpoints
  WHERE owner_subject = owner_subject_in
    AND workflow_id = workflow_id_in
    AND run_id = run_id_in
    AND node_id = node_id_in
    AND phase = phase_in
    AND (expires_at IS NULL OR expires_at > now());

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'workflowId', v_row.workflow_id,
    'runId', v_row.run_id,
    'nodeId', v_row.node_id,
    'phase', v_row.phase,
    'payload', v_row.payload,
    'sizeBytes', v_row.size_bytes,
    'truncated', v_row.truncated,
    'redacted', v_row.redacted,
    'capturedAt', v_row.captured_at
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_cleanup_expired_v1(
  owner_subject_in text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.atax_capability_workflows
  WHERE kind = 'temporary'
    AND expires_at IS NOT NULL
    AND expires_at <= now()
    AND (owner_subject_in IS NULL OR owner_subject = owner_subject_in);

  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  RETURN jsonb_build_object(
    'deletedWorkflows', v_deleted,
    'cleanedAt', now()
  );
END;
$fn$;

COMMIT;
