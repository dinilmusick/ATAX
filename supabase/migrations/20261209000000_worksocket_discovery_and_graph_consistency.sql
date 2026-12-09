-- Fix WorkSocket upsert parameter typo and align ready_sockets_count with ready_sockets claimability predicate.

CREATE OR REPLACE FUNCTION public.atax_work_socket_upsert_v1(
  socket_type_in text,
  socket_id_in text,
  parent_socket_type_in text DEFAULT NULL,
  parent_socket_id_in text DEFAULT NULL,
  intelligence_requirement_in jsonb DEFAULT '{}',
  deadline_at_in timestamptz DEFAULT NULL,
  status_in text DEFAULT 'ready',
  metadata_in jsonb DEFAULT '{}'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r public.atax_work_sockets;
BEGIN
  IF socket_type_in NOT IN ('vision', 'goal', 'task', 'system', 'subsystem') THEN
    RAISE EXCEPTION 'Invalid socket_type';
  END IF;
  IF socket_type_in = 'goal' AND parent_socket_type_in IS NOT NULL AND parent_socket_type_in <> 'vision' THEN
    RAISE EXCEPTION 'Goal parent must be Vision';
  END IF;
  IF socket_type_in = 'task' AND parent_socket_type_in IS NOT NULL AND parent_socket_type_in <> 'goal' THEN
    RAISE EXCEPTION 'Task parent must be Goal';
  END IF;

  INSERT INTO public.atax_work_sockets(
    socket_type,
    socket_id,
    parent_socket_type,
    parent_socket_id,
    intelligence_requirement,
    deadline_at,
    status,
    metadata,
    updated_at
  )
  VALUES (
    socket_type_in,
    socket_id_in,
    parent_socket_type_in,
    parent_socket_id_in,
    coalesce(intelligence_requirement_in, '{}'::jsonb),
    deadline_at_in,
    coalesce(status_in, 'ready'),
    coalesce(metadata_in, '{}'::jsonb),
    now()
  )
  ON CONFLICT (socket_type, socket_id) DO UPDATE SET
    parent_socket_type = excluded.parent_socket_type,
    parent_socket_id = excluded.parent_socket_id,
    intelligence_requirement = excluded.intelligence_requirement,
    deadline_at = excluded.deadline_at,
    status = excluded.status,
    metadata = excluded.metadata,
    updated_at = now()
  RETURNING * INTO r;

  RETURN to_jsonb(r);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_work_node_query_graph_v1(
  root_id_in uuid DEFAULT NULL,
  level_in text DEFAULT NULL,
  include_sockets_in boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_nodes jsonb;
  v_sockets jsonb := '[]'::jsonb;
  v_metrics jsonb;
BEGIN
  WITH RECURSIVE scope AS (
    SELECT w.*
    FROM public.work_nodes w
    WHERE (root_id_in IS NULL AND w.parent_id IS NULL)
       OR (root_id_in IS NOT NULL AND w.id = root_id_in)
    UNION ALL
    SELECT c.*
    FROM public.work_nodes c
    JOIN scope s ON c.parent_id = s.id
  )
  SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.created_at ASC), '[]'::jsonb)
  INTO v_nodes
  FROM scope s
  WHERE (level_in IS NULL OR s.level = level_in);

  IF coalesce(include_sockets_in, true) THEN
    SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.updated_at ASC), '[]'::jsonb)
    INTO v_sockets
    FROM public.work_nodes w
    WHERE w.status = 'ready'
       OR (w.status = 'decomposing' AND w.auto_decompose = true AND w.claim_token IS NULL)
       OR (w.status = 'in_progress' AND w.claim_expires_at < now());
  END IF;

  SELECT jsonb_build_object(
    'total_nodes', count(*)::integer,
    'visions', count(*) FILTER (WHERE level = 'vision')::integer,
    'goals', count(*) FILTER (WHERE level = 'goal')::integer,
    'tasks', count(*) FILTER (WHERE level = 'task')::integer,
    'ready_sockets_count', count(*) FILTER (
      WHERE status = 'ready'
         OR (status = 'decomposing' AND auto_decompose = true AND claim_token IS NULL)
         OR (status = 'in_progress' AND claim_expires_at < now())
    )::integer,
    'decomposing_count', count(*) FILTER (WHERE status = 'decomposing')::integer,
    'in_progress_count', count(*) FILTER (WHERE status = 'in_progress')::integer,
    'completed_count', count(*) FILTER (WHERE status = 'completed')::integer,
    'overall_progress', coalesce(round(avg(progress) FILTER (WHERE parent_id IS NULL), 4), 0.0)
  )
  INTO v_metrics
  FROM public.work_nodes;

  RETURN jsonb_build_object(
    'nodes', v_nodes,
    'ready_sockets', v_sockets,
    'metrics', v_metrics
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.atax_work_socket_upsert_v1(text,text,text,text,jsonb,timestamptz,text,jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atax_work_socket_upsert_v1(text,text,text,text,jsonb,timestamptz,text,jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.atax_work_node_query_graph_v1(uuid,text,boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atax_work_node_query_graph_v1(uuid,text,boolean) TO service_role;
