-- ATAX 3.0 Execution Architecture Hardening Migration
--
-- Fixes & hardens:
-- 1. Ensures ATAX 3.0 Techne Workflow Core columns (entity_kind, scope, goal_id,
--    goal_node_id, source_workflow_id, source_workflow_revision, synced_source_revision,
--    provenance) and public.atax_workflows view exist on public.atax_capability_workflows.
-- 2. Updates atax_mcp_workflow_record_upsert_v1, atax_mcp_workflow_record_get_v1, and
--    atax_mcp_workflow_history_list_v1 to persist and return tags, scope, goalId,
--    goalNodeId, and provenance durably across Worker isolates.
-- 3. Extends public.capability_workflow_runs with lease_expires_at, owner_execution_id,
--    idempotency_key, parent_run_id, root_run_id, call_provenance, reconciled_at,
--    reconciliation_reason, and adds idempotent ON CONFLICT (id) DO UPDATE to
--    public.atax_mcp_workflow_run_record_v1 (referencing public.atax_capability_workflows).
-- 4. Ensures public.workflow_node_dispatches and public.atax_workflow_dependencies exist.
-- 5. Adds public.atax_mcp_workflow_runs_reconcile_stale_v1 to reconcile expired running
--    executions to terminal 'timed_out' state while preserving all historical evidence.

BEGIN;

-- 1. Canonical Workflow & Goal-instance columns on public.atax_capability_workflows
ALTER TABLE public.atax_capability_workflows
  ADD COLUMN IF NOT EXISTS entity_kind text NOT NULL DEFAULT 'workflow',
  ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'temporary',
  ADD COLUMN IF NOT EXISTS goal_id text NULL,
  ADD COLUMN IF NOT EXISTS goal_node_id text NULL,
  ADD COLUMN IF NOT EXISTS source_workflow_id text NULL,
  ADD COLUMN IF NOT EXISTS source_workflow_revision integer NULL,
  ADD COLUMN IF NOT EXISTS synced_source_revision integer NULL,
  ADD COLUMN IF NOT EXISTS provenance jsonb NULL,
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT ARRAY[]::text[];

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

CREATE INDEX IF NOT EXISTS idx_atax_workflows_goal_scope
  ON public.atax_capability_workflows (owner_subject, goal_id, scope)
  WHERE goal_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_atax_workflows_source_provenance
  ON public.atax_capability_workflows (source_workflow_id, source_workflow_revision)
  WHERE source_workflow_id IS NOT NULL;

DROP VIEW IF EXISTS public.atax_workflows;
CREATE OR REPLACE VIEW public.atax_workflows AS
SELECT
  id, entity_kind, kind, scope, owner_subject, goal_id, goal_node_id,
  source_workflow_id, source_workflow_revision, synced_source_revision,
  provenance, slug, name, description, tags, definition, revision,
  status, last_run_id, created_at, updated_at, expires_at
FROM public.atax_capability_workflows;


ALTER TABLE public.atax_capability_workflows
  DROP CONSTRAINT IF EXISTS atax_capability_workflows_status_check;
ALTER TABLE public.atax_capability_workflows
  ADD CONSTRAINT atax_capability_workflows_status_check
  CHECK (status IN ('draft', 'queued', 'running', 'completed', 'failed', 'blocked', 'expired', 'timed_out', 'cancelled'));

ALTER TABLE public.capability_workflow_runs
  DROP CONSTRAINT IF EXISTS capability_workflow_runs_status_check;
ALTER TABLE public.capability_workflow_runs
  ADD CONSTRAINT capability_workflow_runs_status_check
  CHECK (status IN ('queued', 'running', 'completed', 'failed', 'blocked', 'timed_out', 'cancelled'));

-- 2. Extend public.capability_workflow_runs with lease, idempotency, provenance & reconciliation columns
ALTER TABLE public.capability_workflow_runs
  ADD COLUMN IF NOT EXISTS parent_run_id text NULL,
  ADD COLUMN IF NOT EXISTS root_run_id text NULL,
  ADD COLUMN IF NOT EXISTS call_provenance jsonb NULL,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS owner_execution_id text NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key text NULL,
  ADD COLUMN IF NOT EXISTS reconciled_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS reconciliation_reason text NULL;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_running_lease
  ON public.capability_workflow_runs (owner_subject, status, lease_expires_at, updated_at)
  WHERE status = 'running';

CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_runs_idempotency
  ON public.capability_workflow_runs (owner_subject, workflow_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_parent_run
  ON public.capability_workflow_runs (parent_run_id)
  WHERE parent_run_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_root_run
  ON public.capability_workflow_runs (root_run_id)
  WHERE root_run_id IS NOT NULL;

-- 3. Ensure public.atax_workflow_dependencies & public.workflow_node_dispatches exist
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

CREATE TABLE IF NOT EXISTS public.workflow_node_dispatches (
  id text PRIMARY KEY,
  workflow_id text NOT NULL,
  run_id text NOT NULL,
  node_id text NOT NULL,
  owner_subject text NOT NULL,
  attempt integer NOT NULL DEFAULT 1,
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending',
  target_class text NULL,
  target_id text NULL,
  executor_kind text NULL,
  placement_reason text NULL,
  dispatch_envelope jsonb NOT NULL DEFAULT '{}'::jsonb,
  receipt jsonb NULL,
  error jsonb NULL,
  lease_token text NULL,
  lease_expires_at timestamptz NULL,
  heartbeat_at timestamptz NULL,
  dispatched_at timestamptz NULL,
  completed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workflow_node_dispatches_run
  ON public.workflow_node_dispatches (owner_subject, run_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_node_dispatches_lease
  ON public.workflow_node_dispatches (status, lease_expires_at)
  WHERE status IN ('accepted', 'running');

ALTER TABLE public.workflow_node_dispatches ENABLE ROW LEVEL SECURITY;

-- 4. Update atax_mcp_workflow_record_upsert_v1 to persist scope, goalId, goalNodeId, provenance & tags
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
  v_id text;
  v_kind text;
  v_scope text;
  v_expires timestamptz;
  v_tags text[];
  v_prov jsonb;
  v_goal_id text;
  v_goal_node_id text;
  v_source_wf_id text;
  v_source_wf_rev integer;
  v_synced_rev integer;
  v_row public.atax_capability_workflows%ROWTYPE;
BEGIN
  IF owner_subject_in IS NULL OR btrim(owner_subject_in) = '' THEN
    RAISE EXCEPTION 'owner_subject_in is required';
  END IF;
  v_id := nullif(btrim(coalesce(payload->>'id', '')), '');
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'workflow id is required';
  END IF;

  v_kind := coalesce(nullif(btrim(payload->>'kind'), ''), 'temporary');
  IF v_kind NOT IN ('temporary', 'saved') THEN
    RAISE EXCEPTION 'Invalid workflow kind: %', v_kind;
  END IF;

  v_prov := payload->'provenance';
  v_goal_id := nullif(btrim(coalesce(payload->>'goalId', v_prov->>'goalId', '')), '');
  v_goal_node_id := nullif(btrim(coalesce(payload->>'goalNodeId', v_prov->>'goalNodeId', '')), '');
  v_source_wf_id := nullif(btrim(coalesce(payload->>'sourceWorkflowId', v_prov->>'sourceWorkflowId', '')), '');
  v_source_wf_rev := NULLIF(coalesce(payload->>'sourceWorkflowRevision', v_prov->>'sourceWorkflowRevision', ''), '')::integer;
  v_synced_rev := NULLIF(coalesce(payload->>'syncedRevision', v_prov->>'syncedRevision', ''), '')::integer;

  v_scope := coalesce(
    nullif(btrim(payload->>'scope'), ''),
    CASE
      WHEN v_goal_id IS NOT NULL THEN 'goal_instance'
      WHEN v_kind = 'saved' THEN 'reusable'
      ELSE 'temporary'
    END
  );
  IF v_scope NOT IN ('temporary', 'reusable', 'goal_instance') THEN
    v_scope := CASE WHEN v_kind = 'saved' THEN 'reusable' ELSE 'temporary' END;
  END IF;

  IF v_kind = 'temporary' AND v_scope <> 'goal_instance' THEN
    v_expires := coalesce((payload->>'expiresAt')::timestamptz, now() + interval '24 hours');
  ELSE
    v_expires := NULL;
  END IF;

  SELECT coalesce(array_agg(DISTINCT lower(btrim(t))), ARRAY[]::text[])
  INTO v_tags
  FROM jsonb_array_elements_text(coalesce(payload->'tags', payload->'definition'->'tags', '[]'::jsonb)) AS t
  WHERE btrim(t) <> '';

  INSERT INTO public.atax_capability_workflows (
    id, entity_kind, kind, scope, owner_subject, task_id,
    goal_id, goal_node_id, source_workflow_id, source_workflow_revision,
    synced_source_revision, provenance,
    slug, name, description, tags,
    definition, revision, status, last_run_id, created_at, updated_at, expires_at
  ) VALUES (
    v_id,
    coalesce(nullif(btrim(payload->>'entityKind'), ''), 'workflow'),
    v_kind,
    v_scope,
    owner_subject_in,
    nullif(btrim(coalesce(payload->>'taskId', '')), ''),
    v_goal_id,
    v_goal_node_id,
    v_source_wf_id,
    v_source_wf_rev,
    v_synced_rev,
    v_prov,
    nullif(btrim(coalesce(payload->>'slug', '')), ''),
    coalesce(nullif(btrim(payload->>'name'), ''), nullif(btrim(payload->'definition'->>'name'), ''), v_id),
    coalesce(payload->>'description', payload->'definition'->>'description', ''),
    coalesce(v_tags, ARRAY[]::text[]),
    coalesce(payload->'definition', '{}'::jsonb),
    greatest(1, coalesce((payload->>'revision')::integer, 1)),
    coalesce(nullif(btrim(payload->>'status'), ''), 'draft'),
    nullif(btrim(coalesce(payload->>'lastRunId', '')), ''),
    coalesce((payload->>'createdAt')::timestamptz, now()),
    coalesce((payload->>'updatedAt')::timestamptz, now()),
    v_expires
  )
  ON CONFLICT (id) DO UPDATE SET
    entity_kind = EXCLUDED.entity_kind,
    kind = EXCLUDED.kind,
    scope = EXCLUDED.scope,
    task_id = coalesce(EXCLUDED.task_id, public.atax_capability_workflows.task_id),
    goal_id = coalesce(EXCLUDED.goal_id, public.atax_capability_workflows.goal_id),
    goal_node_id = coalesce(EXCLUDED.goal_node_id, public.atax_capability_workflows.goal_node_id),
    source_workflow_id = coalesce(EXCLUDED.source_workflow_id, public.atax_capability_workflows.source_workflow_id),
    source_workflow_revision = coalesce(EXCLUDED.source_workflow_revision, public.atax_capability_workflows.source_workflow_revision),
    synced_source_revision = coalesce(EXCLUDED.synced_source_revision, public.atax_capability_workflows.synced_source_revision),
    provenance = coalesce(EXCLUDED.provenance, public.atax_capability_workflows.provenance),
    slug = coalesce(EXCLUDED.slug, public.atax_capability_workflows.slug),
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    tags = EXCLUDED.tags,
    definition = EXCLUDED.definition,
    revision = EXCLUDED.revision,
    status = EXCLUDED.status,
    last_run_id = coalesce(EXCLUDED.last_run_id, public.atax_capability_workflows.last_run_id),
    updated_at = EXCLUDED.updated_at,
    expires_at = EXCLUDED.expires_at
  WHERE public.atax_capability_workflows.owner_subject = owner_subject_in
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workflow owner authorization failed';
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'entityKind', v_row.entity_kind,
    'kind', v_row.kind,
    'scope', v_row.scope,
    'ownerId', v_row.owner_subject,
    'taskId', v_row.task_id,
    'goalId', v_row.goal_id,
    'goalNodeId', v_row.goal_node_id,
    'sourceWorkflowId', v_row.source_workflow_id,
    'sourceWorkflowRevision', v_row.source_workflow_revision,
    'syncedRevision', v_row.synced_source_revision,
    'provenance', v_row.provenance,
    'slug', v_row.slug,
    'name', v_row.name,
    'description', v_row.description,
    'tags', coalesce(to_jsonb(v_row.tags), '[]'::jsonb),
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

-- 5. Update atax_mcp_workflow_record_get_v1 to return full provenance & goal fields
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
    AND (kind <> 'temporary' OR scope = 'goal_instance' OR expires_at IS NULL OR expires_at > now());

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'entityKind', v_row.entity_kind,
    'kind', v_row.kind,
    'scope', v_row.scope,
    'ownerId', v_row.owner_subject,
    'taskId', v_row.task_id,
    'goalId', v_row.goal_id,
    'goalNodeId', v_row.goal_node_id,
    'sourceWorkflowId', v_row.source_workflow_id,
    'sourceWorkflowRevision', v_row.source_workflow_revision,
    'syncedRevision', v_row.synced_source_revision,
    'provenance', v_row.provenance,
    'slug', v_row.slug,
    'name', v_row.name,
    'description', v_row.description,
    'tags', coalesce(to_jsonb(v_row.tags), '[]'::jsonb),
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

-- 6. Update atax_mcp_workflow_history_list_v1 to include scope, goalId, provenance & tags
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
        'entityKind', entity_kind,
        'kind', kind,
        'scope', scope,
        'ownerId', owner_subject,
        'taskId', task_id,
        'goalId', goal_id,
        'goalNodeId', goal_node_id,
        'provenance', provenance,
        'slug', slug,
        'name', name,
        'description', description,
        'tags', coalesce(to_jsonb(tags), '[]'::jsonb),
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
      AND (kind <> 'temporary' OR scope = 'goal_instance' OR expires_at IS NULL OR expires_at > now())
    ORDER BY updated_at DESC
    LIMIT greatest(1, least(coalesce(limit_in, 50), 200))
  ) sub;
$fn$;

-- 7. Fix atax_mcp_workflow_run_record_v1 with atomic ON CONFLICT (id) DO UPDATE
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
  v_status text;
  v_now timestamptz := now();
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
  IF v_wf.kind = 'temporary' AND v_wf.scope <> 'goal_instance' AND v_wf.expires_at IS NOT NULL AND v_wf.expires_at <= v_now THEN
    RAISE EXCEPTION 'Temporary workflow has expired';
  END IF;

  v_status := coalesce(nullif(btrim(payload->>'status'), ''), 'completed');

  INSERT INTO public.capability_workflow_runs (
    id, workflow_id, workflow_revision, definition_snapshot, owner_subject,
    status, node_summaries, final_output_summary, failure, duration_ms,
    started_at, updated_at, completed_at, expires_at,
    parent_run_id, root_run_id, call_provenance,
    lease_expires_at, owner_execution_id, idempotency_key,
    reconciled_at, reconciliation_reason
  ) VALUES (
    payload->>'id',
    v_wf.id,
    greatest(1, coalesce((payload->>'workflowRevision')::integer, v_wf.revision)),
    coalesce(payload->'definitionSnapshot', v_wf.definition),
    owner_subject_in,
    v_status,
    coalesce(payload->'nodeSummaries', '[]'::jsonb),
    payload->'finalOutputSummary',
    payload->'failure',
    greatest(0, coalesce((payload->>'durationMs')::integer, 0)),
    coalesce((payload->>'startedAt')::timestamptz, v_now),
    coalesce((payload->>'updatedAt')::timestamptz, v_now),
    NULLIF(payload->>'completedAt', '')::timestamptz,
    v_wf.expires_at,
    nullif(btrim(coalesce(payload->>'parentRunId', '')), ''),
    nullif(btrim(coalesce(payload->>'rootRunId', '')), ''),
    payload->'callProvenance',
    CASE WHEN v_status = 'running' THEN NULLIF(payload->>'leaseExpiresAt', '')::timestamptz ELSE NULL END,
    nullif(btrim(coalesce(payload->>'ownerExecutionId', '')), ''),
    nullif(btrim(coalesce(payload->>'idempotencyKey', '')), ''),
    NULLIF(payload->>'reconciledAt', '')::timestamptz,
    nullif(btrim(coalesce(payload->>'reconciliationReason', '')), '')
  )
  ON CONFLICT (id) DO UPDATE SET
    status = EXCLUDED.status,
    node_summaries = EXCLUDED.node_summaries,
    final_output_summary = EXCLUDED.final_output_summary,
    failure = EXCLUDED.failure,
    duration_ms = EXCLUDED.duration_ms,
    updated_at = v_now,
    completed_at = COALESCE(EXCLUDED.completed_at, public.capability_workflow_runs.completed_at),
    call_provenance = COALESCE(EXCLUDED.call_provenance, public.capability_workflow_runs.call_provenance),
    lease_expires_at = CASE WHEN EXCLUDED.status = 'running' THEN EXCLUDED.lease_expires_at ELSE NULL END,
    reconciled_at = COALESCE(EXCLUDED.reconciled_at, public.capability_workflow_runs.reconciled_at),
    reconciliation_reason = COALESCE(EXCLUDED.reconciliation_reason, public.capability_workflow_runs.reconciliation_reason)
  WHERE public.capability_workflow_runs.owner_subject = owner_subject_in
  RETURNING * INTO v_row;

  UPDATE public.atax_capability_workflows
  SET status = v_row.status,
      last_run_id = v_row.id,
      updated_at = v_now
  WHERE id = v_wf.id AND owner_subject = owner_subject_in;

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
    'expiresAt', v_row.expires_at,
    'leaseExpiresAt', v_row.lease_expires_at,
    'ownerExecutionId', v_row.owner_execution_id,
    'idempotencyKey', v_row.idempotency_key,
    'reconciledAt', v_row.reconciled_at,
    'reconciliationReason', v_row.reconciliation_reason
  );
END;
$fn$;

-- 8. Deterministic stale-execution reconciliation RPC (preserves all historical evidence; never deletes)
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_runs_reconcile_stale_v1(
  owner_subject_in text,
  stale_before_in timestamptz DEFAULT NULL,
  limit_in integer DEFAULT 500
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_now timestamptz := now();
  v_cutoff timestamptz := coalesce(stale_before_in, v_now - interval '5 minutes');
  v_limit integer := greatest(1, least(coalesce(limit_in, 500), 5000));
  v_reconciled_runs integer := 0;
  v_reconciled_workflows integer := 0;
  v_sample_ids text[] := ARRAY[]::text[];
BEGIN
  IF owner_subject_in IS NULL OR btrim(owner_subject_in) = '' THEN
    RAISE EXCEPTION 'owner_subject_in is required';
  END IF;

  WITH candidates AS (
    SELECT id, workflow_id
    FROM public.capability_workflow_runs
    WHERE owner_subject = owner_subject_in
      AND status = 'running'
      AND (
        (lease_expires_at IS NOT NULL AND lease_expires_at <= v_now)
        OR (lease_expires_at IS NULL AND updated_at <= v_cutoff)
      )
    ORDER BY updated_at ASC
    LIMIT v_limit
  ),
  updated_runs AS (
    UPDATE public.capability_workflow_runs r
    SET status = 'timed_out',
        completed_at = COALESCE(r.completed_at, v_now),
        updated_at = v_now,
        lease_expires_at = NULL,
        reconciled_at = v_now,
        reconciliation_reason = 'expired_execution_lease_reconciled',
        failure = COALESCE(
          r.failure,
          jsonb_build_object(
            'code', 'EXECUTION_LEASE_EXPIRED',
            'message', 'Execution lease expired without a persisted terminal transition; reconciled to timed_out while preserving historical record.',
            'reconciled', true,
            'reconciledAt', v_now
          )
        )
    FROM candidates c
    WHERE r.id = c.id
    RETURNING r.id, r.workflow_id
  ),
  updated_wfs AS (
    UPDATE public.atax_capability_workflows w
    SET status = 'timed_out',
        updated_at = v_now
    FROM updated_runs ur
    WHERE w.id = ur.workflow_id
      AND w.owner_subject = owner_subject_in
      AND w.status = 'running'
      AND (w.last_run_id = ur.id OR w.last_run_id IS NULL)
    RETURNING w.id
  )
  SELECT
    (SELECT count(*)::integer FROM updated_runs),
    (SELECT count(*)::integer FROM updated_wfs),
    coalesce((SELECT array_agg(id) FROM (SELECT id FROM updated_runs LIMIT 20) s), ARRAY[]::text[])
  INTO v_reconciled_runs, v_reconciled_workflows, v_sample_ids;

  RETURN jsonb_build_object(
    'ok', true,
    'reconciledRuns', v_reconciled_runs,
    'reconciledWorkflows', v_reconciled_workflows,
    'reconciledAt', v_now,
    'cutoff', v_cutoff,
    'preservedHistoricalRecords', true,
    'sampleRunIds', to_jsonb(v_sample_ids)
  );
END;
$fn$;

COMMIT;
