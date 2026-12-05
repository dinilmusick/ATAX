-- Dual-Modality MCP & Unified WorkNode Hierarchy Migration
-- Consolidates vision / goal / task into recursive public.work_nodes with bottom-up progress rollup,
-- atomic socket claiming (FOR UPDATE SKIP LOCKED), and automatic background decomposition triggers.

CREATE TABLE IF NOT EXISTS public.work_nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_key text UNIQUE NOT NULL,
  level text NOT NULL CHECK (level IN ('vision', 'goal', 'task')),
  parent_id uuid REFERENCES public.work_nodes(id) ON DELETE CASCADE,
  system_key text NOT NULL DEFAULT 'atax',
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'decomposing', 'ready', 'in_progress', 'completed', 'blocked', 'failed')),
  progress numeric NOT NULL DEFAULT 0.0 CHECK (progress >= 0.0 AND progress <= 1.0),
  leaf_total integer NOT NULL DEFAULT 0,
  leaf_completed integer NOT NULL DEFAULT 0,
  auto_decompose boolean NOT NULL DEFAULT true,
  is_leaf boolean NOT NULL DEFAULT false,
  socket_kind text NOT NULL DEFAULT 'decompose' CHECK (socket_kind IN ('decompose', 'execute')),
  claim_token uuid,
  claimed_by text,
  claimed_at timestamptz,
  claim_expires_at timestamptz,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text NOT NULL DEFAULT 'mcp',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_work_nodes_parent_id ON public.work_nodes(parent_id);
CREATE INDEX IF NOT EXISTS idx_work_nodes_level_status ON public.work_nodes(level, status);
CREATE INDEX IF NOT EXISTS idx_work_nodes_ready_sockets ON public.work_nodes(status, socket_kind, updated_at)
  WHERE status IN ('ready', 'decomposing', 'in_progress');

ALTER TABLE public.work_nodes ENABLE ROW LEVEL SECURITY;

-- Bottom-up progress and status rollup from any node up through parent_id to root
CREATE OR REPLACE FUNCTION public.atax_work_node_rollup_v1(node_id_in uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  cur_id uuid := node_id_in;
  v_total_children integer;
  v_leaf_total integer;
  v_leaf_completed integer;
  v_avg_progress numeric;
  v_any_in_progress boolean;
  v_any_decomposing boolean;
  v_new_status text;
  v_parent_id uuid;
  v_updated_ids uuid[] := '{}';
BEGIN
  WHILE cur_id IS NOT NULL LOOP
    SELECT
      count(*)::integer,
      coalesce(sum(CASE WHEN c.is_leaf OR NOT EXISTS (SELECT 1 FROM public.work_nodes gc WHERE gc.parent_id = c.id) THEN 1 ELSE c.leaf_total END), 0)::integer,
      coalesce(sum(CASE WHEN c.is_leaf OR NOT EXISTS (SELECT 1 FROM public.work_nodes gc WHERE gc.parent_id = c.id) THEN CASE WHEN c.status = 'completed' THEN 1 ELSE 0 END ELSE c.leaf_completed END), 0)::integer,
      coalesce(avg(c.progress), 0.0),
      bool_or(c.status IN ('in_progress', 'completed')),
      bool_or(c.status = 'decomposing')
    INTO v_total_children, v_leaf_total, v_leaf_completed, v_avg_progress, v_any_in_progress, v_any_decomposing
    FROM public.work_nodes c
    WHERE c.parent_id = cur_id;

    IF v_total_children > 0 THEN
      IF v_leaf_total > 0 AND v_leaf_completed = v_leaf_total THEN
        v_new_status := 'completed';
      ELSIF v_any_in_progress THEN
        v_new_status := 'in_progress';
      ELSIF v_any_decomposing THEN
        v_new_status := 'decomposing';
      ELSE
        v_new_status := 'ready';
      END IF;

      UPDATE public.work_nodes
      SET
        is_leaf = false,
        leaf_total = v_leaf_total,
        leaf_completed = v_leaf_completed,
        progress = CASE
          WHEN v_leaf_total > 0 THEN round((v_leaf_completed::numeric / v_leaf_total::numeric), 4)
          ELSE round(v_avg_progress, 4)
        END,
        status = v_new_status,
        completed_at = CASE WHEN v_new_status = 'completed' THEN coalesce(completed_at, now()) ELSE NULL END,
        updated_at = now()
      WHERE id = cur_id
      RETURNING parent_id INTO v_parent_id;

      v_updated_ids := array_append(v_updated_ids, cur_id);
    ELSE
      SELECT parent_id INTO v_parent_id FROM public.work_nodes WHERE id = cur_id;
    END IF;

    cur_id := v_parent_id;
  END LOOP;

  RETURN jsonb_build_object('rolled_up_ids', to_jsonb(v_updated_ids));
END;
$function$;

-- Unified upsert for vision | goal | task with auto-decomposition enqueueing
CREATE OR REPLACE FUNCTION public.atax_work_node_upsert_v1(
  id_in uuid DEFAULT NULL,
  node_key_in text DEFAULT NULL,
  level_in text DEFAULT 'task',
  parent_id_in uuid DEFAULT NULL,
  system_key_in text DEFAULT 'atax',
  title_in text DEFAULT NULL,
  description_in text DEFAULT '',
  status_in text DEFAULT NULL,
  auto_decompose_in boolean DEFAULT true,
  metadata_in jsonb DEFAULT '{}'::jsonb,
  actor_id_in text DEFAULT 'mcp'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_level text := lower(btrim(coalesce(level_in, 'task')));
  v_title text := btrim(coalesce(title_in, ''));
  v_existing public.work_nodes;
  v_node public.work_nodes;
  v_base_key text;
  v_key text;
  v_suffix integer := 2;
  v_status text;
  v_socket_kind text;
  v_is_leaf boolean;
  v_dispatched boolean := false;
BEGIN
  IF v_level NOT IN ('vision', 'goal', 'task') THEN
    RAISE EXCEPTION 'Invalid WorkNode level: %', v_level;
  END IF;

  IF id_in IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.work_nodes WHERE id = id_in;
  ELSIF nullif(btrim(coalesce(node_key_in, '')), '') IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.work_nodes WHERE node_key = btrim(node_key_in);
  END IF;

  IF v_existing.id IS NULL AND v_title = '' THEN
    RAISE EXCEPTION 'title is required when creating a WorkNode';
  END IF;

  IF parent_id_in IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.work_nodes WHERE id = parent_id_in) THEN
    RAISE EXCEPTION 'parent_id not found: %', parent_id_in;
  END IF;

  IF v_existing.id IS NOT NULL THEN
    v_status := coalesce(nullif(btrim(coalesce(status_in, '')), ''), v_existing.status);
    v_is_leaf := CASE WHEN v_level = 'task' THEN true ELSE v_existing.is_leaf END;
    v_socket_kind := CASE WHEN v_level = 'task' THEN 'execute' ELSE 'decompose' END;

    UPDATE public.work_nodes
    SET
      title = CASE WHEN v_title <> '' THEN v_title ELSE title END,
      description = CASE WHEN description_in IS NOT NULL AND description_in <> '' THEN description_in ELSE description END,
      parent_id = coalesce(parent_id_in, parent_id),
      system_key = coalesce(nullif(btrim(coalesce(system_key_in, '')), ''), system_key),
      status = v_status,
      auto_decompose = coalesce(auto_decompose_in, auto_decompose),
      socket_kind = v_socket_kind,
      is_leaf = v_is_leaf,
      metadata = metadata || coalesce(metadata_in, '{}'::jsonb),
      updated_at = now()
    WHERE id = v_existing.id
    RETURNING * INTO v_node;
  ELSE
    IF nullif(btrim(coalesce(node_key_in, '')), '') IS NOT NULL THEN
      v_key := btrim(node_key_in);
    ELSE
      v_base_key := trim(both '-' from regexp_replace(lower(v_title), '[^a-z0-9]+', '-', 'g'));
      IF v_base_key = '' THEN v_base_key := v_level; END IF;
      v_key := v_level || '-' || left(v_base_key, 48);
      WHILE EXISTS (SELECT 1 FROM public.work_nodes WHERE node_key = v_key) LOOP
        v_key := v_level || '-' || left(v_base_key, 40) || '-' || v_suffix::text;
        v_suffix := v_suffix + 1;
      END LOOP;
    END IF;

    v_is_leaf := (v_level = 'task');
    v_socket_kind := CASE WHEN v_level = 'task' THEN 'execute' ELSE 'decompose' END;
    IF nullif(btrim(coalesce(status_in, '')), '') IS NOT NULL THEN
      v_status := btrim(status_in);
    ELSIF v_level IN ('vision', 'goal') AND coalesce(auto_decompose_in, true) THEN
      v_status := 'decomposing';
    ELSE
      v_status := 'ready';
    END IF;

    INSERT INTO public.work_nodes (
      node_key, level, parent_id, system_key, title, description,
      status, progress, leaf_total, leaf_completed,
      auto_decompose, is_leaf, socket_kind, metadata, created_by
    )
    VALUES (
      v_key, v_level, parent_id_in, coalesce(nullif(btrim(coalesce(system_key_in, '')), ''), 'atax'),
      v_title, coalesce(description_in, ''),
      v_status, CASE WHEN v_status = 'completed' THEN 1.0 ELSE 0.0 END,
      CASE WHEN v_is_leaf THEN 1 ELSE 0 END,
      CASE WHEN v_is_leaf AND v_status = 'completed' THEN 1 ELSE 0 END,
      coalesce(auto_decompose_in, true), v_is_leaf, v_socket_kind,
      coalesce(metadata_in, '{}'::jsonb), coalesce(nullif(btrim(coalesce(actor_id_in, '')), ''), 'mcp')
    )
    RETURNING * INTO v_node;
  END IF;

  -- Register/update WorkSocket and enqueue immediate background decomposition trigger when auto_decompose is enabled
  IF v_node.level IN ('vision', 'goal') AND v_node.auto_decompose AND v_node.status IN ('draft', 'decomposing', 'ready') THEN
    INSERT INTO public.atax_work_sockets (
      socket_type, socket_id, parent_socket_type, parent_socket_id, status, metadata
    )
    VALUES (
      v_node.level, v_node.id::text,
      CASE WHEN v_node.parent_id IS NOT NULL THEN (SELECT level FROM public.work_nodes WHERE id = v_node.parent_id) ELSE NULL END,
      v_node.parent_id::text,
      'ready',
      jsonb_build_object('node_key', v_node.node_key, 'title', v_node.title, 'socket_kind', 'decompose')
    )
    ON CONFLICT (socket_type, socket_id) DO UPDATE
    SET status = 'ready', metadata = EXCLUDED.metadata, updated_at = now();

    INSERT INTO public.atax_work_triggers (
      trigger_type, payload, priority, work_socket_type, work_socket_id, metadata
    )
    VALUES (
      'node.decompose',
      jsonb_build_object('nodeId', v_node.id, 'nodeKey', v_node.node_key, 'level', v_node.level, 'title', v_node.title),
      10,
      v_node.level,
      v_node.id::text,
      jsonb_build_object('auto_decompose', true)
    );
    v_dispatched := true;
  END IF;

  IF v_node.parent_id IS NOT NULL THEN
    PERFORM public.atax_work_node_rollup_v1(v_node.parent_id);
  END IF;

  SELECT * INTO v_node FROM public.work_nodes WHERE id = v_node.id;
  RETURN jsonb_build_object(
    'node', to_jsonb(v_node),
    'decomposition_dispatched', v_dispatched
  );
END;
$function$;

-- Query unified WorkNode graph, ready sockets, and bottom-up metrics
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
    'ready_sockets_count', count(*) FILTER (WHERE status = 'ready' OR (status = 'decomposing' AND auto_decompose = true AND claim_token IS NULL))::integer,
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

-- Atomically claim the next ready work socket (decompose or execute) using FOR UPDATE SKIP LOCKED
CREATE OR REPLACE FUNCTION public.atax_work_node_claim_socket_v1(
  actor_id_in text,
  level_in text DEFAULT NULL,
  lease_seconds_in integer DEFAULT 120
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_actor text := nullif(btrim(coalesce(actor_id_in, '')), '');
  v_lease integer := least(greatest(coalesce(lease_seconds_in, 120), 30), 900);
  v_claimed public.work_nodes;
  v_token uuid := gen_random_uuid();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'actor_id_in is required for atomic socket claim';
  END IF;

  SELECT *
  INTO v_claimed
  FROM public.work_nodes w
  WHERE (level_in IS NULL OR w.level = level_in)
    AND (
      w.status = 'ready'
      OR (w.status = 'decomposing' AND w.auto_decompose = true AND w.claim_token IS NULL)
      OR (w.status IN ('in_progress', 'decomposing') AND w.claim_expires_at IS NOT NULL AND w.claim_expires_at < now())
    )
  ORDER BY
    CASE WHEN w.level = 'task' THEN 0 WHEN w.level = 'goal' THEN 1 ELSE 2 END,
    w.created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_claimed.id IS NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'NO_READY_SOCKETS');
  END IF;

  UPDATE public.work_nodes
  SET
    claim_token = v_token,
    claimed_by = v_actor,
    claimed_at = now(),
    claim_expires_at = now() + make_interval(secs => v_lease),
    status = CASE WHEN socket_kind = 'decompose' THEN 'decomposing' ELSE 'in_progress' END,
    updated_at = now()
  WHERE id = v_claimed.id
  RETURNING * INTO v_claimed;

  RETURN jsonb_build_object(
    'claimed', true,
    'socket', to_jsonb(v_claimed)
  );
END;
$function$;

-- Commit a claimed work socket (either child node subdivision or leaf completion) and trigger bottom-up rollup
CREATE OR REPLACE FUNCTION public.atax_work_node_commit_socket_v1(
  node_id_in uuid,
  claim_token_in uuid,
  actor_id_in text,
  result_in jsonb DEFAULT '{}'::jsonb,
  evidence_in jsonb DEFAULT '[]'::jsonb,
  child_nodes_in jsonb DEFAULT '[]'::jsonb,
  status_in text DEFAULT 'completed'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_node public.work_nodes;
  v_child jsonb;
  v_child_level text;
  v_created_children jsonb := '[]'::jsonb;
  v_child_res jsonb;
  v_final_status text := lower(btrim(coalesce(status_in, 'completed')));
BEGIN
  SELECT * INTO v_node FROM public.work_nodes WHERE id = node_id_in FOR UPDATE;
  IF v_node.id IS NULL THEN
    RAISE EXCEPTION 'WorkNode not found: %', node_id_in;
  END IF;
  IF v_node.claim_token IS NULL OR v_node.claim_token <> claim_token_in OR v_node.claimed_by <> actor_id_in THEN
    RAISE EXCEPTION 'claim not found, expired, or not owned by actor';
  END IF;
  IF v_node.claim_expires_at IS NOT NULL AND v_node.claim_expires_at < now() THEN
    RAISE EXCEPTION 'claim expired';
  END IF;

  IF jsonb_typeof(child_nodes_in) = 'array' AND jsonb_array_length(child_nodes_in) > 0 THEN
    FOR v_child IN SELECT value FROM jsonb_array_elements(child_nodes_in) LOOP
      v_child_level := coalesce(nullif(btrim(v_child->>'level'), ''), CASE WHEN v_node.level = 'vision' THEN 'goal' ELSE 'task' END);
      v_child_res := public.atax_work_node_upsert_v1(
        NULL,
        v_child->>'nodeKey',
        v_child_level,
        v_node.id,
        v_node.system_key,
        v_child->>'title',
        coalesce(v_child->>'description', ''),
        'ready',
        coalesce((v_child->>'autoDecompose')::boolean, v_child_level <> 'task'),
        coalesce(v_child->'metadata', '{}'::jsonb),
        actor_id_in
      );
      v_created_children := v_created_children || jsonb_build_array(v_child_res->'node');
    END LOOP;

    UPDATE public.work_nodes
    SET
      claim_token = NULL,
      claimed_by = NULL,
      claimed_at = NULL,
      claim_expires_at = NULL,
      is_leaf = false,
      status = 'ready',
      updated_at = now()
    WHERE id = v_node.id;

    PERFORM public.atax_work_node_rollup_v1(v_node.id);
  ELSE
    IF v_final_status NOT IN ('completed', 'blocked', 'failed') THEN
      RAISE EXCEPTION 'Invalid commit status: %', v_final_status;
    END IF;

    UPDATE public.work_nodes
    SET
      claim_token = NULL,
      claimed_by = NULL,
      claimed_at = NULL,
      claim_expires_at = NULL,
      result = coalesce(result_in, '{}'::jsonb),
      evidence = coalesce(evidence_in, '[]'::jsonb),
      status = v_final_status,
      is_leaf = true,
      leaf_total = 1,
      leaf_completed = CASE WHEN v_final_status = 'completed' THEN 1 ELSE 0 END,
      progress = CASE WHEN v_final_status = 'completed' THEN 1.0 ELSE progress END,
      completed_at = CASE WHEN v_final_status = 'completed' THEN now() ELSE NULL END,
      updated_at = now()
    WHERE id = v_node.id;

    IF v_node.parent_id IS NOT NULL THEN
      PERFORM public.atax_work_node_rollup_v1(v_node.parent_id);
    END IF;
  END IF;

  SELECT * INTO v_node FROM public.work_nodes WHERE id = node_id_in;
  RETURN jsonb_build_object(
    'committed', true,
    'node', to_jsonb(v_node),
    'created_children', v_created_children
  );
END;
$function$;

-- Admin sweep wrapper for immediate internal agent inference dispatch outside the 4-hour cron
CREATE OR REPLACE FUNCTION public.atax_work_node_admin_sweep_v1(limit_in integer DEFAULT 10)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_queued integer := 0;
BEGIN
  IF to_regprocedure('public.atax_work_trigger_trickle_v2(integer)') IS NOT NULL THEN
    RETURN public.atax_work_trigger_trickle_v2(limit_in);
  END IF;
  SELECT count(*)::integer INTO v_queued
  FROM public.work_nodes
  WHERE status IN ('ready', 'decomposing') AND auto_decompose = true;
  RETURN jsonb_build_object('created', least(v_queued, coalesce(limit_in, 10)), 'effective_limit', coalesce(limit_in, 10));
END;
$function$;
