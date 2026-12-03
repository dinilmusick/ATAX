-- Cascade deletion of nested nodes when a parent node is deleted.
-- Rule: deleting a Vision (or any node that nests other nodes) also deletes
-- the nested goals and their child tasks. Targets already cascade via FK.
-- This makes the hierarchical delete contract consistent across the ledger.

BEGIN;

-- Helper: delete a goal and all of its descendant tasks (reuses existing
-- goal_ledger_delete semantics where available; falls back to explicit cascade).
CREATE OR REPLACE FUNCTION public._cascade_delete_goal_and_tasks(goal_id_in uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $function$
BEGIN
  -- Delete task-owned artifacts first (same dependency order as task_ledger_clear_all)
  DELETE FROM public.socket_dispatch_cleanup_journal
   WHERE request_id IN (
     SELECT id FROM public.socket_dispatch_requests
      WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
   );

  DELETE FROM public.socket_output_submissions
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_dispatch_requests
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_task_authority
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
      OR parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_gateway_capabilities
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_context_cursors
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_task_budgets
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_usage_events
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_overflow_reports
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_child_claim_grants
   WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_child_verification_grants
   WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_parent_finalization_grants
   WHERE parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_atomization_edges
   WHERE target_task_id IN (
     SELECT child_task_id FROM public.socket_atomization_children
      WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
   )
      OR source_task_id IN (
     SELECT child_task_id FROM public.socket_atomization_children
      WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
   );

  DELETE FROM public.socket_atomization_children
   WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_atomizations
   WHERE parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.predicate_executions
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.checkpoint_blocker_occurrences
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.agent_routing_evaluations
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.task_dependencies
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
      OR depends_on_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.task_iterations
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.task_events
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  -- Finally delete the tasks and the goal itself
  DELETE FROM public.tasks WHERE goal_id = goal_id_in;
  DELETE FROM public.goals WHERE id = goal_id_in;
END;
$function$;

-- Update vision_ledger_delete to cascade to linked goals + tasks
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
  v_goals_deleted bigint := 0;
  v_tasks_deleted bigint := 0;
  g_id uuid;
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

  -- Cascade: delete every goal linked to this vision's targets (and their tasks)
  FOR g_id IN
    SELECT DISTINCT vtg.goal_id
    FROM public.vision_target_goals vtg
    JOIN public.vision_targets vt ON vt.id = vtg.vision_target_id
    WHERE vt.vision_id = v_id
  LOOP
    SELECT count(*) INTO v_tasks_deleted FROM public.tasks WHERE goal_id = g_id;
    PERFORM public._cascade_delete_goal_and_tasks(g_id);
    v_goals_deleted := v_goals_deleted + 1;
  END LOOP;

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
    'goals_deleted', v_goals_deleted,
    'tasks_deleted', v_tasks_deleted,
    'remaining_visions', (SELECT count(*) FROM public.visions),
    'remaining_goals', (SELECT count(*) FROM public.goals),
    'remaining_tasks', (SELECT count(*) FROM public.tasks)
  );
END;
$function$;

-- Update vision_ledger_clear_all to cascade as well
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
  v_goals_deleted bigint := 0;
  v_tasks_deleted bigint := 0;
  g_id uuid;
BEGIN
  IF nullif(btrim(actor_id_in), '') IS NULL THEN RAISE EXCEPTION 'actor_id is required'; END IF;
  IF nullif(btrim(reason_in), '') IS NULL THEN RAISE EXCEPTION 'reason is required'; END IF;
  IF confirm_in IS NOT TRUE THEN RAISE EXCEPTION 'explicit confirmation is required'; END IF;

  SELECT count(*) INTO v_vision_count FROM public.visions;
  SELECT count(*) INTO v_target_count FROM public.vision_targets;

  -- Cascade every goal that is linked to any remaining vision
  FOR g_id IN
    SELECT DISTINCT vtg.goal_id
    FROM public.vision_target_goals vtg
  LOOP
    SELECT count(*) INTO v_tasks_deleted FROM public.tasks WHERE goal_id = g_id;
    PERFORM public._cascade_delete_goal_and_tasks(g_id);
    v_goals_deleted := v_goals_deleted + 1;
  END LOOP;

  DELETE FROM public.vision_repositories;
  DELETE FROM public.visions;

  INSERT INTO public.vision_ledger_admin_events(operation, actor_id, reason, visions_deleted)
  VALUES ('clear_all', btrim(actor_id_in), btrim(reason_in), v_vision_count);

  RETURN jsonb_build_object(
    'operation', 'clear_all',
    'visions_deleted', v_vision_count,
    'targets_deleted', v_target_count,
    'goals_deleted', v_goals_deleted,
    'tasks_deleted', v_tasks_deleted,
    'remaining_visions', (SELECT count(*) FROM public.visions),
    'remaining_goals', (SELECT count(*) FROM public.goals),
    'remaining_tasks', (SELECT count(*) FROM public.tasks)
  );
END;
$function$;

-- Also ensure goal_ledger_delete (if it exists) remains the canonical way to
-- delete a single goal + its tasks. No change needed if already cascading.

COMMIT;
