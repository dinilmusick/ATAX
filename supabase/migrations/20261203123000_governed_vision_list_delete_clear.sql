CREATE TABLE IF NOT EXISTS public.vision_ledger_admin_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  operation text NOT NULL,
  actor_id text NOT NULL,
  reason text NOT NULL,
  visions_deleted bigint NOT NULL DEFAULT 0,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.vision_ledger_admin_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.vision_ledger_admin_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.vision_ledger_admin_events TO service_role;

CREATE OR REPLACE FUNCTION public.vision_ledger_list(
  status_in text DEFAULT NULL,
  limit_in integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(limit_in, 100), 1), 500);
  v_status text := nullif(btrim(status_in), '');
  v_rows jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(row_obj ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      v.created_at,
      jsonb_build_object(
        'id', v.id,
        'vision_key', v.vision_key,
        'title', v.title,
        'description', v.description,
        'status', v.status,
        'tldraw_workspace_id', v.tldraw_workspace_id,
        'tldraw_board_id', v.tldraw_board_id,
        'tldraw_board_url', v.tldraw_board_url,
        'created_by_agent_id', v.created_by_agent_id,
        'created_at', v.created_at,
        'updated_at', v.updated_at,
        'targets_count', (SELECT count(*) FROM public.vision_targets vt WHERE vt.vision_id = v.id),
        'linked_goals_count', (
          SELECT count(DISTINCT vtg.goal_id)
          FROM public.vision_target_goals vtg
          JOIN public.vision_targets vt ON vt.id = vtg.vision_target_id
          WHERE vt.vision_id = v.id
        )
      ) AS row_obj
    FROM public.visions v
    WHERE v_status IS NULL OR v.status = v_status
    ORDER BY v.created_at DESC
    LIMIT v_limit
  ) sub;

  RETURN jsonb_build_object(
    'visions', v_rows,
    'count', jsonb_array_length(v_rows)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.vision_ledger_delete(
  vision_id_in uuid DEFAULT NULL,
  vision_key_in text DEFAULT NULL,
  actor_id_in text DEFAULT 'atax-operator',
  reason_in text DEFAULT 'vision_delete',
  confirm_in boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  v_key text := nullif(btrim(vision_key_in), '');
  v_id uuid;
  v_resolved_key text;
  v_title text;
  v_targets_deleted bigint := 0;
BEGIN
  IF nullif(btrim(actor_id_in), '') IS NULL THEN RAISE EXCEPTION 'actor_id is required'; END IF;
  IF nullif(btrim(reason_in), '') IS NULL THEN RAISE EXCEPTION 'reason is required'; END IF;
  IF confirm_in IS NOT TRUE THEN RAISE EXCEPTION 'explicit confirmation is required'; END IF;
  IF vision_id_in IS NULL AND v_key IS NULL THEN
    RAISE EXCEPTION 'vision_id or vision_key is required';
  END IF;

  SELECT id, vision_key, title
  INTO v_id, v_resolved_key, v_title
  FROM public.visions
  WHERE (vision_id_in IS NOT NULL AND id = vision_id_in)
     OR (v_key IS NOT NULL AND vision_key = v_key)
  LIMIT 1;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'Vision not found';
  END IF;

  SELECT count(*) INTO v_targets_deleted FROM public.vision_targets WHERE vision_id = v_id;

  DELETE FROM public.vision_repositories WHERE vision_id = v_id;
  DELETE FROM public.visions WHERE id = v_id;

  INSERT INTO public.vision_ledger_admin_events(operation, actor_id, reason, visions_deleted)
  VALUES ('delete', btrim(actor_id_in), btrim(reason_in), 1);

  RETURN jsonb_build_object(
    'operation', 'delete',
    'deleted_vision_id', v_id,
    'deleted_vision_key', v_resolved_key,
    'deleted_title', v_title,
    'targets_deleted', v_targets_deleted,
    'remaining_visions', (SELECT count(*) FROM public.visions),
    'goals_preserved', (SELECT count(*) FROM public.goals),
    'tasks_preserved', (SELECT count(*) FROM public.tasks)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.vision_ledger_clear_all(
  actor_id_in text,
  reason_in text,
  confirm_in boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  v_vision_count bigint;
  v_target_count bigint;
BEGIN
  IF nullif(btrim(actor_id_in), '') IS NULL THEN RAISE EXCEPTION 'actor_id is required'; END IF;
  IF nullif(btrim(reason_in), '') IS NULL THEN RAISE EXCEPTION 'reason is required'; END IF;
  IF confirm_in IS NOT TRUE THEN RAISE EXCEPTION 'explicit confirmation is required'; END IF;

  SELECT count(*) INTO v_vision_count FROM public.visions;
  SELECT count(*) INTO v_target_count FROM public.vision_targets;

  DELETE FROM public.vision_repositories;
  DELETE FROM public.visions;

  INSERT INTO public.vision_ledger_admin_events(operation, actor_id, reason, visions_deleted)
  VALUES ('clear_all', btrim(actor_id_in), btrim(reason_in), v_vision_count);

  RETURN jsonb_build_object(
    'operation', 'clear_all',
    'visions_deleted', v_vision_count,
    'targets_deleted', v_target_count,
    'remaining_visions', (SELECT count(*) FROM public.visions),
    'goals_preserved', (SELECT count(*) FROM public.goals),
    'tasks_preserved', (SELECT count(*) FROM public.tasks)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.vision_ledger_list(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.vision_ledger_delete(uuid, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.vision_ledger_clear_all(text, text, boolean) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.vision_ledger_list(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.vision_ledger_delete(uuid, text, text, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.vision_ledger_clear_all(text, text, boolean) TO service_role;
