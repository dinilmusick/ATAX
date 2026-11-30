-- Restore claimed_session_id binding and same-principal loop execution in task_ledger_claim_next
-- after 20261129210000_human_task_agent_boundary_and_release.sql overwrote the function body.

CREATE OR REPLACE FUNCTION public.task_ledger_claim_next(
  agent_id_in text,
  agent_name_in text,
  agent_type_in text default 'worker',
  capabilities_in text[] default '{}',
  lease_seconds_in integer default 900
)
returns setof public.tasks
language plpgsql
set search_path to public
as $$
declare
  candidate_id uuid;
  previous_status text;
  previous_agent_id text;
  previous_heartbeat timestamptz;
  previous_claim_token uuid;
  previous_heartbeat_context jsonb;
  previous_loop_author text;
  task_out public.tasks;
  lease_value integer := greatest(30, least(coalesce(lease_seconds_in, 120), 120));
  goal_key_value text;
begin
  if nullif(btrim(agent_id_in), '') is null or nullif(btrim(agent_name_in), '') is null then
    raise exception 'agent identity is required';
  end if;

  select t.id, t.status, t.claimed_by_agent_id, t.heartbeat_at, t.claim_token, t.heartbeat_context, t.loop_author_agent_id, g.goal_key
  into candidate_id, previous_status, previous_agent_id, previous_heartbeat, previous_claim_token, previous_heartbeat_context, previous_loop_author, goal_key_value
  from public.tasks t
  join public.goals g on g.id = t.goal_id
  where t.status in ('queued', 'running')
    and t.attempt_count < t.max_attempts
    and t.execution_actor_type = 'agent'
    and (
      t.status = 'queued'
      or (
        t.status = 'running'
        and t.claim_expires_at is not null
        and t.claim_expires_at <= now()
        and t.claim_token is not null
        and coalesce(t.heartbeat_at, '-infinity'::timestamptz) <= now() - interval '5 minutes'
        and coalesce(t.claim_expires_at, '-infinity'::timestamptz) <= statement_timestamp()
      )
    )
    and t.required_capabilities <@ coalesce(capabilities_in, '{}'::text[])
    and not exists(select 1 from public.tasks child where child.parent_task_id = t.id)
    and (t.parent_task_id is null or not exists(select 1 from public.tasks p where p.id = t.parent_task_id and p.status in ('failed', 'cancelled', 'abandoned', 'blocked')))
    and g.status in ('ready', 'active')
    and not exists(select 1 from public.task_dependencies d join public.tasks dep on dep.id = d.depends_on_task_id where d.task_id = t.id and d.dependency_type = 'blocking' and (dep.status <> 'completed' or dep.verification_status <> 'verified'))
    and (t.task_role = 'loop_authoring' or (t.task_role = 'execution' and t.loop_script_status = 'ready'))
  order by coalesce(g.user_priority, 0.5) desc, coalesce(t.blocker_notoriety, 0) desc, t.priority asc, t.started_at asc
  for update skip locked
  limit 1;

  if candidate_id is null then
    return;
  end if;

  if previous_status = 'running' and previous_agent_id is not null then
    insert into public.task_events(task_id, event_type, agent_id, message, payload)
    values(
      candidate_id,
      'lease_recovered',
      agent_id_in,
      'Task reclaimed after at least five minutes without a heartbeat.',
      jsonb_build_object(
        'previous_agent_id', previous_agent_id,
        'previous_claim_token', previous_claim_token,
        'previous_heartbeat_at', previous_heartbeat,
        'previous_heartbeat_context', coalesce(previous_heartbeat_context, '{}'::jsonb),
        'recovery_reason', 'heartbeat_timeout',
        'recovery_threshold_minutes', 5
      )
    );
  end if;

  update public.tasks
  set status = 'running',
      claimed_by_agent_id = agent_id_in,
      claimed_by_agent_name = agent_name_in,
      claimed_session_id = agent_id_in,
      claim_token = gen_random_uuid(),
      claimed_at = now(),
      claim_expires_at = now() + make_interval(secs => lease_value),
      attempt_count = attempt_count + 1,
      heartbeat_at = now(),
      updated_at = now(),
      heartbeat_context = jsonb_build_object(
        'activity', 'claimed',
        'progress', case
          when task_role = 'loop_authoring' then 'Loop-contract authoring claimed; any eligible caller may execute once ready.'
          else 'Execution task claimed with blocker-first ordering.'
        end,
        'notorious_blockers', public.goal_ledger_blocker_attention(goal_key_value),
        'next_action', case
          when task_role = 'loop_authoring' then 'Author and validate the loop contract; after it is ready, any eligible caller may execute.'
          else 'Inspect the highest-notoriety active checkpoint blocker first.'
        end
      ),
      current_step = case
        when task_role = 'loop_authoring' then 'Authoring loop contract'
        else 'Claimed; inspect highest-notoriety blocker first'
      end
  where id = candidate_id
  returning * into task_out;

  insert into public.task_events(task_id, event_type, agent_id, message, payload)
  values(
    task_out.id,
    'claimed',
    agent_id_in,
    'Task claimed by worker',
    jsonb_build_object(
      'lease_expires_at', task_out.claim_expires_at,
      'attempt_count', task_out.attempt_count,
      'task_role', task_out.task_role,
      'loop_script_status', task_out.loop_script_status,
      'blocker_notoriety', task_out.blocker_notoriety,
      'notorious_blockers', public.goal_ledger_blocker_attention(goal_key_value),
      'heartbeat_policy', public.task_ledger_heartbeat_policy()
    )
  );

  return next task_out;
end;
$$;

-- Restore unified-principal verification (accidentally overwritten by 20261128030000_allow_verification_of_submitted_waiting_tasks.sql)
-- while keeping the waiting-task verification support from 20261128030000.
CREATE OR REPLACE FUNCTION public.task_ledger_verify_result(
  task_id_in uuid,
  verifier_agent_id_in text,
  verified_in boolean,
  verification_report_in jsonb
)
returns public.tasks
language plpgsql
set search_path = public
as $$
declare
  task_out public.tasks;
begin
  -- Verification acceptance is evidence/predicate-based, not identity-separated.
  if not exists(
    select 1
    from public.tasks t
    left join public.goals g on g.id = t.goal_id
    where t.id = task_id_in
      and (
        (g.id is not null and auth.uid() is not null and g.owner_user_id = auth.uid())
        or (g.id is not null and auth.uid() is null and g.owner_user_id is null)
        or exists(select 1 from public.tasks p where p.id = t.parent_task_id and p.agent_id = verifier_agent_id_in)
        or exists(
          select 1 from public.agent_registry a
          where a.agent_id = verifier_agent_id_in
            and a.enabled
            and a.agent_type in ('verifier', 'orchestrator', 'supervisor')
        )
      )
  ) then
    raise exception 'independent verifier is not authorized for this workspace';
  end if;

  update public.tasks t
  set verification_status = case when verified_in then 'verified' else 'rejected' end,
      verification_report = coalesce(verification_report_in, '{}'::jsonb),
      verified_by_agent_id = verifier_agent_id_in,
      verified_at = now(),
      status = case when verified_in then 'completed' else 'queued' end,
      completed_at = case when verified_in then now() else null end,
      claimed_by_agent_id = case when verified_in then claimed_by_agent_id else null end,
      claimed_by_agent_name = case when verified_in then claimed_by_agent_name else null end,
      claim_token = case when verified_in then claim_token else null end,
      claim_expires_at = case when verified_in then claim_expires_at else null end,
      updated_at = now()
  where t.id = task_id_in
    and t.verification_status = 'pending'
    and t.result_submitted_at is not null;

  if not found then
    raise exception 'task is not awaiting verification';
  end if;

  select * into task_out from public.tasks where id = task_id_in;

  insert into public.task_events(task_id, event_type, agent_id, message, payload)
  values(
    task_id_in,
    case when verified_in then 'verified' else 'verification_rejected' end,
    verifier_agent_id_in,
    case when verified_in then 'Result independently verified' else 'Result rejected; task returned to queue' end,
    coalesce(verification_report_in, '{}'::jsonb)
  );

  return task_out;
end;
$$;

-- Allow targeted verification claims on submitted waiting tasks as well as completed tasks,
-- preserving unified-principal verification.
CREATE OR REPLACE FUNCTION public.task_ledger_claim_verification_for_task(
  task_id_in uuid,
  verifier_agent_id_in text,
  lease_seconds_in integer DEFAULT 900
)
RETURNS SETOF public.tasks
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  candidate_id uuid;
  claimed public.tasks;
  lease_value integer := greatest(30, least(coalesce(lease_seconds_in, 900), 86400));
BEGIN
  IF task_id_in IS NULL OR nullif(btrim(verifier_agent_id_in), '') IS NULL THEN
    RAISE EXCEPTION 'Task ID and independent verifier identity are required';
  END IF;

  SELECT t.id INTO candidate_id
  FROM public.tasks t
  WHERE t.id = task_id_in
    AND t.status IN ('completed', 'waiting')
    AND t.verification_status = 'pending'
    AND t.result_submitted_at IS NOT NULL
    AND (t.verification_claim_expires_at IS NULL
         OR t.verification_claim_expires_at <= statement_timestamp())
    AND NOT EXISTS (
      SELECT 1 FROM public.tasks child WHERE child.parent_task_id = t.id
    )
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF candidate_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.tasks
  SET verification_claimed_by_agent_id = verifier_agent_id_in,
      verification_claim_token = gen_random_uuid(),
      verification_claim_expires_at = statement_timestamp() + make_interval(secs => lease_value),
      updated_at = statement_timestamp()
  WHERE id = candidate_id
  RETURNING * INTO claimed;

  RETURN NEXT claimed;
END;
$function$;
