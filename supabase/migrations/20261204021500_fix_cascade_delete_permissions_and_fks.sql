-- Fix service_role DELETE permissions and unify cascade deletion for nested nodes.
-- 1. Grant DELETE on socket_dispatch_cleanup_journal and socket_output_submissions to service_role
--    so PostgREST RPC calls no longer fail with 42501 / HTTP 403 ("Canonical ledger authorization failed").
-- 2. Make _cascade_delete_goal_and_tasks(uuid) SECURITY DEFINER, complete all FK cleanups,
--    and return bigint (number of tasks deleted) so callers can accumulate counts accurately.
-- 3. Make goal_ledger_delete, goal_ledger_clear_all, task_ledger_delete, task_ledger_clear_all,
--    vision_ledger_delete, and vision_ledger_clear_all SECURITY DEFINER and restrict EXECUTE
--    to postgres and service_role.

BEGIN;

GRANT DELETE ON public.socket_dispatch_cleanup_journal TO service_role;
GRANT DELETE ON public.socket_output_submissions TO service_role;

DROP FUNCTION IF EXISTS public._cascade_delete_goal_and_tasks(uuid);

CREATE OR REPLACE FUNCTION public._cascade_delete_goal_and_tasks(goal_id_in uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_tasks_deleted bigint := 0;
BEGIN
  SELECT count(*) INTO v_tasks_deleted FROM public.tasks WHERE goal_id = goal_id_in;

  -- Delete task-owned artifacts first (covering all RESTRICT / NO ACTION FKs)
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
   WHERE target_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
      OR source_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
      OR target_task_id IN (
        SELECT child_task_id FROM public.socket_atomization_children
         WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
            OR parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
      )
      OR source_task_id IN (
        SELECT child_task_id FROM public.socket_atomization_children
         WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
            OR parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
      );

  DELETE FROM public.socket_atomization_children
   WHERE child_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in)
      OR parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.socket_atomizations
   WHERE parent_task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.work_requests
   WHERE goal_id = goal_id_in
      OR task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.repository_write_leases
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

  DELETE FROM public.typed_task_executions
   WHERE task_id IN (SELECT id FROM public.tasks WHERE goal_id = goal_id_in);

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

  DELETE FROM public.tasks WHERE goal_id = goal_id_in;

  -- Delete goal-owned artifacts
  DELETE FROM public.system_improvement_candidates WHERE goal_id = goal_id_in;
  DELETE FROM public.goal_dependencies WHERE goal_id = goal_id_in OR depends_on_goal_id = goal_id_in;
  DELETE FROM public.vision_target_goals WHERE goal_id = goal_id_in;
  DELETE FROM public.goal_iterations WHERE goal_id = goal_id_in;
  DELETE FROM public.goal_events WHERE goal_id = goal_id_in;
  DELETE FROM public.goal_versions WHERE goal_id = goal_id_in;
  DELETE FROM public.goals WHERE id = goal_id_in;

  RETURN v_tasks_deleted;
END;
$function$;

CREATE OR REPLACE FUNCTION public.goal_ledger_delete(
  goal_id_in uuid DEFAULT NULL::uuid,
  goal_key_in text DEFAULT NULL::text,
  actor_id_in text DEFAULT 'atax-operator'::text,
  reason_in text DEFAULT 'goal_delete'::text,
  confirm_in boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_key text := nullif(btrim(goal_key_in), '');
  v_id uuid;
  v_resolved_key text;
  v_name text;
  v_tasks_deleted bigint := 0;
BEGIN
  IF nullif(btrim(actor_id_in), '') IS NULL THEN RAISE EXCEPTION 'actor_id is required'; END IF;
  IF nullif(btrim(reason_in), '') IS NULL THEN RAISE EXCEPTION 'reason is required'; END IF;
  IF confirm_in IS NOT TRUE THEN RAISE EXCEPTION 'explicit confirmation is required'; END IF;
  IF goal_id_in IS NULL AND v_key IS NULL THEN
    RAISE EXCEPTION 'goal_id or goal_key is required';
  END IF;

  SELECT id, goal_key, name
  INTO v_id, v_resolved_key, v_name
  FROM public.goals
  WHERE (goal_id_in IS NOT NULL AND id = goal_id_in)
     OR (v_key IS NOT NULL AND goal_key = v_key)
  LIMIT 1;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'Goal not found';
  END IF;

  v_tasks_deleted := public._cascade_delete_goal_and_tasks(v_id);

  INSERT INTO public.goal_ledger_admin_events(operation, actor_id, reason, goals_deleted, tasks_deleted)
  VALUES ('delete', btrim(actor_id_in), btrim(reason_in), 1, v_tasks_deleted);

  RETURN jsonb_build_object(
    'operation', 'delete',
    'deleted_goal_id', v_id,
    'deleted_goal_key', v_resolved_key,
    'deleted_goal_name', v_name,
    'tasks_deleted', v_tasks_deleted,
    'remaining_goals', (SELECT count(*) FROM public.goals),
    'remaining_tasks', (SELECT count(*) FROM public.tasks),
    'visions_preserved', (SELECT count(*) FROM public.visions)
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
  DELETE FROM public.goal_dependencies;
  DELETE FROM public.vision_target_goals;
  DELETE FROM public.goal_iterations;
  DELETE FROM public.goal_events;
  DELETE FROM public.goal_versions;
  DELETE FROM public.goals;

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

CREATE OR REPLACE FUNCTION public.task_ledger_delete(
  task_id_in uuid DEFAULT NULL::uuid,
  task_key_in text DEFAULT NULL::text,
  actor_id_in text DEFAULT 'atax-operator'::text,
  reason_in text DEFAULT 'task_delete'::text,
  confirm_in boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_key text := nullif(btrim(task_key_in), '');
  v_id uuid;
  v_resolved_key text;
  v_name text;
BEGIN
  IF nullif(btrim(actor_id_in), '') IS NULL THEN RAISE EXCEPTION 'actor_id is required'; END IF;
  IF nullif(btrim(reason_in), '') IS NULL THEN RAISE EXCEPTION 'reason is required'; END IF;
  IF confirm_in IS NOT TRUE THEN RAISE EXCEPTION 'explicit confirmation is required'; END IF;
  IF task_id_in IS NULL AND v_key IS NULL THEN
    RAISE EXCEPTION 'task_id or task_key is required';
  END IF;

  SELECT id, task_key, task_name
  INTO v_id, v_resolved_key, v_name
  FROM public.tasks
  WHERE (task_id_in IS NOT NULL AND id = task_id_in)
     OR (v_key IS NOT NULL AND task_key = v_key)
  LIMIT 1;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'Task not found';
  END IF;

  DELETE FROM public.socket_dispatch_cleanup_journal
   WHERE request_id IN (SELECT id FROM public.socket_dispatch_requests WHERE task_id = v_id);
  DELETE FROM public.socket_output_submissions WHERE task_id = v_id;
  DELETE FROM public.socket_dispatch_requests WHERE task_id = v_id;
  DELETE FROM public.socket_task_authority WHERE task_id = v_id OR parent_task_id = v_id;
  DELETE FROM public.socket_gateway_capabilities WHERE task_id = v_id;
  DELETE FROM public.socket_context_cursors WHERE task_id = v_id;
  DELETE FROM public.socket_task_budgets WHERE task_id = v_id;
  DELETE FROM public.socket_usage_events WHERE task_id = v_id;
  DELETE FROM public.socket_overflow_reports WHERE task_id = v_id;
  DELETE FROM public.socket_child_claim_grants WHERE child_task_id = v_id;
  DELETE FROM public.socket_child_verification_grants WHERE child_task_id = v_id;
  DELETE FROM public.socket_parent_finalization_grants WHERE parent_task_id = v_id;
  DELETE FROM public.socket_atomization_edges
   WHERE target_task_id = v_id OR source_task_id = v_id;
  DELETE FROM public.socket_atomization_children WHERE child_task_id = v_id OR parent_task_id = v_id;
  DELETE FROM public.socket_atomizations WHERE parent_task_id = v_id;
  DELETE FROM public.work_requests WHERE task_id = v_id;
  DELETE FROM public.repository_write_leases WHERE task_id = v_id;
  DELETE FROM public.typed_task_executions WHERE task_id = v_id;
  DELETE FROM public.predicate_executions WHERE task_id = v_id;
  DELETE FROM public.checkpoint_blocker_occurrences WHERE task_id = v_id;
  DELETE FROM public.agent_routing_evaluations WHERE task_id = v_id;
  DELETE FROM public.task_dependencies WHERE task_id = v_id OR depends_on_task_id = v_id;
  DELETE FROM public.task_iterations WHERE task_id = v_id;
  DELETE FROM public.task_events WHERE task_id = v_id;
  DELETE FROM public.tasks WHERE id = v_id;

  INSERT INTO public.task_ledger_admin_events(operation, actor_id, reason, tasks_deleted)
  VALUES ('delete', btrim(actor_id_in), btrim(reason_in), 1);

  RETURN jsonb_build_object(
    'operation', 'delete',
    'deleted_task_id', v_id,
    'deleted_task_key', v_resolved_key,
    'deleted_task_name', v_name,
    'remaining_tasks', (SELECT count(*) FROM public.tasks),
    'goals_preserved', (SELECT count(*) FROM public.goals)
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
  DELETE FROM public.tasks;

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

CREATE OR REPLACE FUNCTION public.vision_ledger_delete(
  vision_id_in uuid DEFAULT NULL::uuid,
  vision_key_in text DEFAULT NULL::text,
  actor_id_in text DEFAULT 'atax-operator'::text,
  reason_in text DEFAULT 'vision_delete'::text,
  confirm_in boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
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
    v_tasks_deleted := v_tasks_deleted + public._cascade_delete_goal_and_tasks(g_id);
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

REVOKE ALL ON FUNCTION public._cascade_delete_goal_and_tasks(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public._cascade_delete_goal_and_tasks(uuid) TO postgres, service_role;

REVOKE ALL ON FUNCTION public.goal_ledger_delete(uuid, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.goal_ledger_delete(uuid, text, text, text, boolean) TO postgres, service_role;

REVOKE ALL ON FUNCTION public.goal_ledger_clear_all(text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.goal_ledger_clear_all(text, text, boolean) TO postgres, service_role;

REVOKE ALL ON FUNCTION public.task_ledger_delete(uuid, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.task_ledger_delete(uuid, text, text, text, boolean) TO postgres, service_role;

REVOKE ALL ON FUNCTION public.task_ledger_clear_all(text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.task_ledger_clear_all(text, text, boolean) TO postgres, service_role;

REVOKE ALL ON FUNCTION public.vision_ledger_delete(uuid, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.vision_ledger_delete(uuid, text, text, text, boolean) TO postgres, service_role;

REVOKE ALL ON FUNCTION public.vision_ledger_clear_all(text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.vision_ledger_clear_all(text, text, boolean) TO postgres, service_role;

COMMIT;
