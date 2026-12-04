-- Add explicit WHERE true clauses to all bulk DELETE statements in
-- vision_ledger_clear_all, goal_ledger_clear_all, and task_ledger_clear_all
-- so Supabase pg_safeupdate never rejects them with "DELETE requires a WHERE clause".

BEGIN;

CREATE OR REPLACE FUNCTION public.vision_ledger_clear_all(
  actor_id_in text,
  reason_in text,
  confirm_in boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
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
    v_tasks_deleted := v_tasks_deleted + public._cascade_delete_goal_and_tasks(g_id);
    v_goals_deleted := v_goals_deleted + 1;
  END LOOP;

  DELETE FROM public.vision_repositories WHERE true;
  DELETE FROM public.visions WHERE true;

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

CREATE OR REPLACE FUNCTION public.goal_ledger_clear_all(
  actor_id_in text,
  reason_in text,
  confirm_in boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_goal_count bigint;
  v_task_count bigint;
BEGIN
  IF nullif(btrim(actor_id_in), '') IS NULL THEN RAISE EXCEPTION 'actor_id is required'; END IF;
  IF nullif(btrim(reason_in), '') IS NULL THEN RAISE EXCEPTION 'reason is required'; END IF;
  IF confirm_in IS NOT TRUE THEN RAISE EXCEPTION 'explicit confirmation is required'; END IF;

  SELECT count(*) INTO v_goal_count FROM public.goals;
  SELECT count(*) INTO v_task_count FROM public.tasks WHERE goal_id IS NOT NULL;

  DELETE FROM public.socket_dispatch_cleanup_journal
   WHERE request_id IN (SELECT id FROM public.socket_dispatch_requests WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL));
  DELETE FROM public.socket_output_submissions WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_dispatch_requests WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_task_authority WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL) OR parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_gateway_capabilities WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_context_cursors WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_task_budgets WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_usage_events WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_overflow_reports WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_child_claim_grants WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_child_verification_grants WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_parent_finalization_grants WHERE parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_atomization_edges
   WHERE target_task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL)
      OR source_task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_atomization_children WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL) OR parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.socket_atomizations WHERE parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.work_requests WHERE goal_id IS NOT NULL OR task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.repository_write_leases WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.typed_task_executions WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.predicate_executions WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.checkpoint_blocker_occurrences WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.agent_routing_evaluations WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.task_dependencies WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL) OR depends_on_task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.task_iterations WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.task_events WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id IS NOT NULL);
  DELETE FROM public.tasks WHERE goal_id IS NOT NULL;

  DELETE FROM public.system_improvement_candidates WHERE goal_id IS NOT NULL;
  DELETE FROM public.goal_dependencies WHERE true;
  DELETE FROM public.vision_target_goals WHERE true;
  DELETE FROM public.goal_iterations WHERE true;
  DELETE FROM public.goal_events WHERE true;
  DELETE FROM public.goal_versions WHERE true;
  DELETE FROM public.goals WHERE true;

  INSERT INTO public.goal_ledger_admin_events(operation, actor_id, reason, goals_deleted, tasks_deleted)
  VALUES ('clear_all', btrim(actor_id_in), btrim(reason_in), v_goal_count, v_task_count);

  RETURN jsonb_build_object(
    'operation', 'clear_all',
    'goals_deleted', v_goal_count,
    'tasks_deleted', v_task_count,
    'remaining_goals', (SELECT count(*) FROM public.goals),
    'remaining_tasks', (SELECT count(*) FROM public.tasks),
    'visions_preserved', (SELECT count(*) FROM public.visions)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.task_ledger_clear_all(
  actor_id_in text,
  reason_in text,
  confirm_in boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  task_count bigint;
BEGIN
  IF nullif(btrim(actor_id_in), '') IS NULL THEN RAISE EXCEPTION 'actor_id is required'; END IF;
  IF nullif(btrim(reason_in), '') IS NULL THEN RAISE EXCEPTION 'reason is required'; END IF;
  IF confirm_in IS NOT TRUE THEN RAISE EXCEPTION 'explicit confirmation is required'; END IF;

  SELECT count(*) INTO task_count FROM public.tasks;

  DELETE FROM public.socket_dispatch_cleanup_journal
   WHERE request_id IN (SELECT id FROM public.socket_dispatch_requests WHERE task_id IN (SELECT id FROM public.tasks));
  DELETE FROM public.socket_output_submissions WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_dispatch_requests WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_task_authority WHERE task_id IN (SELECT id FROM public.tasks) OR parent_task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_gateway_capabilities WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_context_cursors WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_task_budgets WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_usage_events WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_overflow_reports WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_child_claim_grants WHERE child_task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_child_verification_grants WHERE child_task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_parent_finalization_grants WHERE parent_task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_atomization_edges
   WHERE target_task_id IN (SELECT child_task_id FROM public.socket_atomization_children WHERE child_task_id IN (SELECT id FROM public.tasks))
      OR source_task_id IN (SELECT child_task_id FROM public.socket_atomization_children WHERE child_task_id IN (SELECT id FROM public.tasks))
      OR target_task_id IN (SELECT id FROM public.tasks)
      OR source_task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_atomization_children WHERE child_task_id IN (SELECT id FROM public.tasks) OR parent_task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.socket_atomizations WHERE parent_task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.work_requests WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.repository_write_leases WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.typed_task_executions WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.predicate_executions WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.checkpoint_blocker_occurrences WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.agent_routing_evaluations WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.task_dependencies WHERE task_id IN (SELECT id FROM public.tasks) OR depends_on_task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.task_iterations WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.task_events WHERE task_id IN (SELECT id FROM public.tasks);
  DELETE FROM public.tasks WHERE true;

  INSERT INTO public.task_ledger_admin_events(operation, actor_id, reason, tasks_deleted)
  VALUES ('clear_all', btrim(actor_id_in), btrim(reason_in), task_count);

  RETURN jsonb_build_object(
    'operation','clear_all',
    'tasks_deleted',task_count,
    'remaining_tasks',(SELECT count(*) FROM public.tasks),
    'goals_preserved',(SELECT count(*) FROM public.goals)
  );
END;
$function$;

COMMIT;
