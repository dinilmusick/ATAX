-- Human/agent execution boundary and human lease release.
-- 1. Agent claim paths never select human-execution tasks, while preserving
--    the 5-minute heartbeat / 120s lease cap and fencing recovery predicates.
-- 2. A human claim never stomps an active agent lease.
-- 3. Humans can release their own workspace claim with the fencing token.
-- 4. Human result submission marks task checkpoints succeeded and closes any
--    agent-only loop gate so bounded-v2 human tasks complete cleanly.

CREATE OR REPLACE FUNCTION public.task_ledger_claim_next(agent_id_in text,agent_name_in text,agent_type_in text default 'worker',capabilities_in text[] default '{}',lease_seconds_in integer default 900)
returns setof public.tasks language plpgsql set search_path to public as $$
declare candidate_id uuid; previous_status text; previous_agent_id text; previous_heartbeat timestamptz; previous_claim_token uuid; previous_heartbeat_context jsonb; previous_loop_author text; task_out public.tasks; lease_value integer:=greatest(30,least(coalesce(lease_seconds_in,120),120)); goal_key_value text;
begin
  if nullif(btrim(agent_id_in),'') is null or nullif(btrim(agent_name_in),'') is null then raise exception 'agent identity is required'; end if;
  select t.id,t.status,t.claimed_by_agent_id,t.heartbeat_at,t.claim_token,t.heartbeat_context,t.loop_author_agent_id,g.goal_key into candidate_id,previous_status,previous_agent_id,previous_heartbeat,previous_claim_token,previous_heartbeat_context,previous_loop_author,goal_key_value
  from public.tasks t join public.goals g on g.id=t.goal_id where t.status in ('queued','running') and t.attempt_count<t.max_attempts
    and t.execution_actor_type='agent'
    and (
      t.status='queued'
      or (
        t.status='running'
        and t.claim_expires_at is not null
        and t.claim_expires_at<=now()
        and t.claim_token is not null
        and coalesce(t.heartbeat_at,'-infinity'::timestamptz)<=now()-interval '5 minutes'
        and coalesce(t.claim_expires_at,'-infinity'::timestamptz)<=statement_timestamp()
      )
    )
    and t.required_capabilities<@coalesce(capabilities_in,'{}'::text[]) and not exists(select 1 from public.tasks child where child.parent_task_id=t.id)
    and (t.parent_task_id is null or not exists(select 1 from public.tasks p where p.id=t.parent_task_id and p.status in ('failed','cancelled','abandoned','blocked')))
    and g.status in ('ready','active')
    and not exists(select 1 from public.task_dependencies d join public.tasks dep on dep.id=d.depends_on_task_id where d.task_id=t.id and d.dependency_type='blocking' and (dep.status<>'completed' or dep.verification_status<>'verified'))
    and (t.task_role='loop_authoring' or (t.task_role='execution' and t.loop_script_status='ready' and (t.loop_author_agent_id is null or t.loop_author_agent_id<>agent_id_in)))
  order by coalesce(g.user_priority,0.5) desc,coalesce(t.blocker_notoriety,0) desc,t.priority asc,t.started_at asc for update skip locked limit 1;
  if candidate_id is null then return; end if;
  if previous_status='running' and previous_agent_id is not null then
    insert into public.task_events(task_id,event_type,agent_id,message,payload)
    values(
      candidate_id,'lease_recovered',agent_id_in,
      'Task reclaimed after at least five minutes without a heartbeat.',
      jsonb_build_object(
        'previous_agent_id',previous_agent_id,
        'previous_claim_token',previous_claim_token,
        'previous_heartbeat_at',previous_heartbeat,
        'previous_heartbeat_context',coalesce(previous_heartbeat_context,'{}'::jsonb),
        'recovery_reason','heartbeat_timeout',
        'recovery_threshold_minutes',5
      )
    );
  end if;
  update public.tasks set status='running',claimed_by_agent_id=agent_id_in,claimed_by_agent_name=agent_name_in,claim_token=gen_random_uuid(),claimed_at=now(),claim_expires_at=now()+make_interval(secs=>lease_value),attempt_count=attempt_count+1,heartbeat_at=now(),updated_at=now(),heartbeat_context=jsonb_build_object('activity','claimed','progress',case when task_role='loop_authoring' then 'Loop-contract authoring claimed; executor must be a different agent.' else 'Execution task claimed with blocker-first ordering.' end,'notorious_blockers',public.goal_ledger_blocker_attention(goal_key_value),'next_action',case when task_role='loop_authoring' then 'Author and validate loop contract; do not execute task.' else 'Inspect the highest-notoriety active checkpoint blocker first.' end),current_step=case when task_role='loop_authoring' then 'Authoring loop contract' else 'Claimed; inspect highest-notoriety blocker first' end where id=candidate_id returning * into task_out;
  insert into public.task_events(task_id,event_type,agent_id,message,payload) values(task_out.id,'claimed',agent_id_in,'Task claimed by worker',jsonb_build_object('lease_expires_at',task_out.claim_expires_at,'attempt_count',task_out.attempt_count,'task_role',task_out.task_role,'loop_script_status',task_out.loop_script_status,'blocker_notoriety',task_out.blocker_notoriety,'notorious_blockers',public.goal_ledger_blocker_attention(goal_key_value),'heartbeat_policy',public.task_ledger_heartbeat_policy()));
  return next task_out;
end; $$;

CREATE OR REPLACE FUNCTION public.goal_ledger_claim_task(
  goal_name_in text,agent_id_in text,agent_name_in text,agent_type_in text default 'worker',
  capabilities_in text[] default '{}',session_id_in text default null,lease_seconds_in integer default 900)
returns setof public.tasks language plpgsql set search_path to public as $$
declare
  goal_id_value uuid; candidate_id uuid; previous_status text; previous_agent_id text;
  previous_heartbeat timestamptz; previous_claim_token uuid; previous_heartbeat_context jsonb;
  task_out public.tasks; lease_value integer:=greatest(30,least(coalesce(lease_seconds_in,120),120)); goal_key_value text;
begin
  if nullif(btrim(goal_name_in),'') is null or nullif(btrim(agent_id_in),'') is null or nullif(btrim(agent_name_in),'') is null or nullif(btrim(session_id_in),'') is null then raise exception 'goal name, agent identity and unique chat session_id are required'; end if;
  select id,goal_key into goal_id_value,goal_key_value from public.goals where lower(name)=lower(btrim(goal_name_in)) and (auth.uid() is null or owner_user_id=auth.uid()) and status in ('ready','active');
  if goal_id_value is null then raise exception 'goal not found or access denied: %',goal_name_in; end if;
  select t.id,t.status,t.claimed_by_agent_id,t.heartbeat_at,t.claim_token,t.heartbeat_context into candidate_id,previous_status,previous_agent_id,previous_heartbeat,previous_claim_token,previous_heartbeat_context
  from public.tasks t where t.goal_id=goal_id_value and t.status in ('queued','running') and t.attempt_count<t.max_attempts
    and t.execution_actor_type='agent'
    and (
      t.status='queued'
      or (
        t.status='running'
        and t.claim_expires_at is not null
        and t.claim_expires_at<=now()
        and t.claim_token is not null
        and coalesce(t.heartbeat_at,'-infinity'::timestamptz)<=now()-interval '5 minutes'
        and coalesce(t.claim_expires_at,'-infinity'::timestamptz)<=statement_timestamp()
      )
    )
    and t.required_capabilities<@coalesce(capabilities_in,'{}'::text[])
    and not exists(select 1 from public.tasks child where child.parent_task_id=t.id)
    and (t.parent_task_id is null or not exists(select 1 from public.tasks p where p.id=t.parent_task_id and p.status in ('failed','cancelled','abandoned','blocked')))
    and not exists(select 1 from public.task_dependencies d join public.tasks dep on dep.id=d.depends_on_task_id where d.task_id=t.id and d.dependency_type='blocking' and (dep.status<>'completed' or dep.verification_status<>'verified'))
  order by coalesce(t.blocker_notoriety,0) desc,t.priority asc,t.started_at asc for update skip locked limit 1;
  if candidate_id is null then return; end if;
  update public.tasks set status='running',claimed_by_agent_id=agent_id_in,claimed_by_agent_name=agent_name_in,claimed_session_id=session_id_in,claim_token=gen_random_uuid(),claimed_at=now(),claim_expires_at=now()+make_interval(secs=>lease_value),attempt_count=attempt_count+1,heartbeat_at=now(),updated_at=now(),heartbeat_context=jsonb_build_object('activity','claimed','progress','Task claimed with blocker-first ordering.','notorious_blockers',public.goal_ledger_blocker_attention(goal_key_value),'next_action','Inspect the highest-notoriety active checkpoint blocker before implementation.'),current_step='Claimed; inspect highest-notoriety blocker first' where id=candidate_id returning * into task_out;
  update public.goals set status='active',updated_at=now() where id=goal_id_value and status='ready';
  insert into public.task_events(task_id,event_type,agent_id,message,payload) values(task_out.id,'claimed',agent_id_in,'Goal-scoped ChatGPT worker claimed task',jsonb_build_object('goal_id',goal_id_value,'session_id',session_id_in,'lease_expires_at',task_out.claim_expires_at,'attempt_count',task_out.attempt_count,'blocker_notoriety',task_out.blocker_notoriety,'notorious_blockers',public.goal_ledger_blocker_attention(goal_key_value)));
  return next task_out;
end; $$;

CREATE OR REPLACE FUNCTION public.task_ledger_claim_human(
  task_id_in uuid,
  human_subject_in text,
  lease_seconds_in integer DEFAULT 86400
) RETURNS public.tasks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  task_out public.tasks;
  lease_value integer := greatest(300,least(coalesce(lease_seconds_in,86400),604800));
BEGIN
  IF nullif(btrim(human_subject_in),'') IS NULL THEN
    RAISE EXCEPTION 'Human subject is required';
  END IF;

  UPDATE public.tasks
  SET status='running',
      claimed_by_human_subject=human_subject_in,
      human_claimed_at=now(),
      claim_token=gen_random_uuid(),
      claimed_at=now(),
      claim_expires_at=now()+make_interval(secs=>lease_value),
      heartbeat_at=now(),
      updated_at=now(),
      current_step='Human task workspace opened'
  WHERE id=task_id_in
    AND execution_actor_type='human'
    AND status IN ('queued','running')
    AND (
      claimed_by_human_subject IS NULL
      OR claimed_by_human_subject=human_subject_in
      OR claim_expires_at IS NULL
      OR claim_expires_at < now()
    )
    AND (
      claimed_by_agent_id IS NULL
      OR claim_expires_at IS NULL
      OR claim_expires_at < now()
    )
  RETURNING * INTO task_out;

  IF task_out.id IS NULL THEN
    RAISE EXCEPTION 'Human task is unavailable or claimed by another human';
  END IF;

  INSERT INTO public.task_events(task_id,event_type,agent_id,message,payload)
  VALUES(
    task_out.id,'claimed',human_subject_in,'Human task workspace opened',
    jsonb_build_object('actor_type','human','claim_expires_at',task_out.claim_expires_at)
  );
  RETURN task_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.task_ledger_submit_human_result(
  task_id_in uuid,
  human_subject_in text,
  claim_token_in uuid,
  result_in jsonb,
  result_summary_in text DEFAULT NULL
) RETURNS public.tasks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  task_out public.tasks;
BEGIN
  IF nullif(btrim(human_subject_in),'') IS NULL OR claim_token_in IS NULL THEN
    RAISE EXCEPTION 'Human task claim is required';
  END IF;

  UPDATE public.tasks
  SET loop_definition=coalesce(loop_definition,'{}'::jsonb) || '{"enabled":false}'::jsonb,
      checkpoints=CASE
        WHEN jsonb_typeof(checkpoints)='array' AND jsonb_array_length(checkpoints) > 0 THEN
          (
            SELECT coalesce(
              jsonb_agg(cp || jsonb_build_object('status','succeeded','passed',true)),
              '[]'::jsonb
            )
            FROM jsonb_array_elements(checkpoints) cp
          )
        ELSE checkpoints
      END,
      result=coalesce(result_in,'{}'::jsonb),
      result_summary=result_summary_in,
      result_submitted_at=now(),
      status='completed',
      verification_status='not_required',
      verification_report=jsonb_build_object(
        'mode','human_completion',
        'subject',human_subject_in,
        'completed_at',now()
      ),
      outcome=result_summary_in,
      completed_at=now(),
      heartbeat_at=now(),
      updated_at=now(),
      claim_expires_at=NULL
  WHERE id=task_id_in
    AND execution_actor_type='human'
    AND status='running'
    AND claimed_by_human_subject=human_subject_in
    AND claim_token=claim_token_in
  RETURNING * INTO task_out;

  IF task_out.id IS NULL THEN
    RAISE EXCEPTION 'Human task claim not found, expired, or not owned by this human';
  END IF;

  INSERT INTO public.task_events(task_id,event_type,agent_id,message,payload)
  VALUES(
    task_id_in,'completed',human_subject_in,
    coalesce(result_summary_in,'Human task completed'),
    jsonb_build_object('actor_type','human','result',coalesce(result_in,'{}'::jsonb))
  );
  RETURN task_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.task_ledger_release_human(
  task_id_in uuid,
  human_subject_in text,
  claim_token_in uuid
) RETURNS public.tasks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  task_out public.tasks;
BEGIN
  IF nullif(btrim(human_subject_in),'') IS NULL OR claim_token_in IS NULL THEN
    RAISE EXCEPTION 'Human task claim is required';
  END IF;

  UPDATE public.tasks
  SET status='queued',
      claimed_by_human_subject=NULL,
      human_claimed_at=NULL,
      claim_token=NULL,
      claimed_at=NULL,
      claim_expires_at=NULL,
      current_step='Human workspace claim released',
      updated_at=now()
  WHERE id=task_id_in
    AND execution_actor_type='human'
    AND status='running'
    AND claimed_by_human_subject=human_subject_in
    AND claim_token=claim_token_in
  RETURNING * INTO task_out;

  IF task_out.id IS NULL THEN
    RAISE EXCEPTION 'Human task claim not found, expired, or not owned by this human';
  END IF;

  INSERT INTO public.task_events(task_id,event_type,agent_id,message,payload)
  VALUES(
    task_id_in,'released',human_subject_in,'Human task workspace claim released',
    jsonb_build_object('actor_type','human')
  );
  RETURN task_out;
END;
$$;

REVOKE ALL ON FUNCTION public.task_ledger_claim_human(uuid,text,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.task_ledger_submit_human_result(uuid,text,uuid,jsonb,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.task_ledger_release_human(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.task_ledger_claim_human(uuid,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.task_ledger_submit_human_result(uuid,text,uuid,jsonb,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.task_ledger_release_human(uuid,text,uuid) TO service_role;

COMMENT ON COLUMN public.tasks.execution_actor_type IS 'Explicit execution actor for the task socket: agent (default) or human.';
COMMENT ON COLUMN public.tasks.human_workspace IS 'Task-scoped human workspace configuration: instructions, context, resources (label/url/description) and result prompt settings.';
COMMENT ON COLUMN public.tasks.claimed_by_human_subject IS 'Authenticated human subject currently holding the human workspace lease, if any.';
COMMENT ON FUNCTION public.task_ledger_claim_human(uuid,text,integer) IS 'Claims a human-execution task for an authenticated human subject with a bounded lease and fencing claim token; never overrides an active agent lease.';
COMMENT ON FUNCTION public.task_ledger_submit_human_result(uuid,text,uuid,jsonb,text) IS 'Submits the human final result under the owned fencing token and completes the task in the canonical ledger.';
COMMENT ON FUNCTION public.task_ledger_release_human(uuid,text,uuid) IS 'Releases an owned human workspace lease and returns the task to the queue.';
