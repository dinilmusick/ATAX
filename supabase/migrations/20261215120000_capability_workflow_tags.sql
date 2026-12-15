-- Add tags column & GIN index to atax_capability_workflows and expose tags in workflow RPCs
BEGIN;

ALTER TABLE public.atax_capability_workflows
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[];

CREATE INDEX IF NOT EXISTS idx_atax_capability_workflows_tags
  ON public.atax_capability_workflows USING gin (tags);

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
  v_tags text[];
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

  SELECT coalesce(array_agg(DISTINCT lower(btrim(t))), '{}'::text[])
  INTO v_tags
  FROM jsonb_array_elements_text(
    coalesce(
      CASE WHEN jsonb_typeof(payload->'tags') = 'array' THEN payload->'tags' ELSE NULL END,
      CASE WHEN jsonb_typeof(payload->'definition'->'tags') = 'array' THEN payload->'definition'->'tags' ELSE NULL END,
      '[]'::jsonb
    )
  ) AS t
  WHERE btrim(t) <> '';

  INSERT INTO public.atax_capability_workflows (
    id, kind, owner_subject, task_id, slug, name, description, tags,
    definition, revision, status, last_run_id, created_at, updated_at, expires_at
  ) VALUES (
    v_id,
    v_kind,
    owner_subject_in,
    nullif(btrim(coalesce(payload->>'taskId', '')), ''),
    nullif(btrim(coalesce(payload->>'slug', '')), ''),
    coalesce(nullif(btrim(payload->>'name'), ''), nullif(btrim(payload->'definition'->>'name'), ''), v_id),
    coalesce(payload->>'description', payload->'definition'->>'description', ''),
    v_tags,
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
    tags = EXCLUDED.tags,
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
    'tags', to_jsonb(v_row.tags),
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
        'tags', to_jsonb(tags),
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
    'tags', to_jsonb(v_row.tags),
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

COMMIT;
