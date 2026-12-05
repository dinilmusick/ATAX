-- Enforce a 90-second lease and stale-heartbeat takeover threshold on WorkSockets / tasks
-- so stalled agents lose ownership after 90s without an update and incoming AI agents
-- are never blocked by stale claims.

create or replace function public.task_ledger_heartbeat_policy()
 returns jsonb
 language sql
 stable
 set search_path to 'public'
as $$
select jsonb_build_object(
  'heartbeat_interval_seconds', 30,
  'ownership_check_interval_seconds', 30,
  'stale_heartbeat_timeout_seconds', 90,
  'recovery_threshold_seconds', 90,
  'recovery_threshold_minutes', 1.5,
  'lease_expiry_is_recovery_gate', true,
  'recovery_requires_both_lease_expiry_and_stale_heartbeat', true,
  'fencing_token', 'claim_token',
  'checkpoint_required', true
);
$$;

create or replace function public.atax_enforce_active_task_lease()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $$
begin
  if current_user = 'postgres' then return new; end if;
  if old.status = 'running' and new.status = 'running' then
    if old.claim_expires_at is not null and old.claim_expires_at > clock_timestamp()
       and (new.claim_expires_at is null or new.claim_expires_at < old.claim_expires_at) then
      raise exception 'active task lease cannot be shortened' using errcode = '55000';
    end if;
    if new.claimed_by_agent_id is distinct from old.claimed_by_agent_id or new.claim_token is distinct from old.claim_token then
      if old.claim_expires_at is null or old.claim_expires_at > clock_timestamp() or old.claim_token is null
         or coalesce(old.heartbeat_at, '-infinity'::timestamptz) > clock_timestamp() - interval '90 seconds' then
        raise exception 'active task claim cannot be replaced before expired lease and stale heartbeat' using errcode = '55000';
      end if;
      if new.claimed_by_agent_id is null or new.claim_token is null or new.claim_token is not distinct from old.claim_token then
        raise exception 'task takeover requires a new owner and a rotated fencing token' using errcode = '55000';
      end if;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.task_ledger_claim_next(
  agent_id_in text,
  agent_name_in text,
  agent_type_in text default 'worker'::text,
  capabilities_in text[] default '{}'::text[],
  lease_seconds_in integer default 90
)
 returns setof public.tasks
 language plpgsql
 set search_path to 'public'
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
  lease_value integer := greatest(30, least(coalesce(lease_seconds_in, 90), 90));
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
        and coalesce(t.heartbeat_at, '-infinity'::timestamptz) <= now() - interval '90 seconds'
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
      'Task reclaimed after at least 90 seconds without a heartbeat.',
      jsonb_build_object(
        'previous_agent_id', previous_agent_id,
        'previous_claim_token', previous_claim_token,
        'previous_heartbeat_at', previous_heartbeat,
        'previous_heartbeat_context', coalesce(previous_heartbeat_context, '{}'::jsonb),
        'recovery_reason', 'heartbeat_timeout',
        'recovery_threshold_seconds', 90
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

create or replace function public.task_ledger_claim_goal_next(
  goal_id_in uuid,
  agent_id_in text,
  agent_name_in text,
  agent_type_in text default 'worker'::text,
  capabilities_in text[] default '{}'::text[],
  lease_seconds_in integer default 90
)
 returns setof public.tasks
 language plpgsql
 set search_path to 'public'
as $$
declare
  candidate_id uuid;
  previous_status text;
  previous_agent_id text;
  previous_heartbeat timestamptz;
  previous_claim_token uuid;
  previous_heartbeat_context jsonb;
  task_out public.tasks;
  lease_value integer := greatest(30, least(coalesce(lease_seconds_in, 90), 90));
begin
  if goal_id_in is null or nullif(btrim(agent_id_in),'') is null or nullif(btrim(agent_name_in),'') is null then
    raise exception 'goal and agent identity are required';
  end if;
  if not exists(
    select 1 from public.goals g
    where g.id=goal_id_in and g.status in ('ready','active')
      and (auth.uid() is null or g.owner_user_id=auth.uid())
  ) then
    raise exception 'goal not found, not claimable, or access denied';
  end if;

  select t.id,t.status,t.claimed_by_agent_id,t.heartbeat_at,t.claim_token,t.heartbeat_context
    into candidate_id,previous_status,previous_agent_id,previous_heartbeat,previous_claim_token,previous_heartbeat_context
  from public.tasks t
  where t.goal_id=goal_id_in
    and t.status in ('queued','running')
    and t.attempt_count<t.max_attempts
    and (
      t.status='queued'
      or (t.status='running'
        and t.claim_expires_at is not null and t.claim_expires_at<=now() and t.claim_token is not null and coalesce(t.heartbeat_at,'-infinity'::timestamptz)<=now()-interval '90 seconds' and coalesce(t.claim_expires_at,'-infinity'::timestamptz)<=statement_timestamp())
    )
    and t.required_capabilities<@coalesce(capabilities_in,'{}'::text[])
    and not exists(select 1 from public.tasks child where child.parent_task_id=t.id)
    and (t.parent_task_id is null or not exists(
      select 1 from public.tasks p where p.id=t.parent_task_id
        and p.status in ('failed','cancelled','abandoned','blocked')
    ))
    and not exists(
      select 1 from public.task_dependencies d
      join public.tasks dep on dep.id=d.depends_on_task_id
      where d.task_id=t.id and d.dependency_type='blocking'
        and (dep.status<>'completed' or dep.verification_status<>'verified')
    )
  order by t.priority asc,t.started_at asc
  for update skip locked
  limit 1;

  if candidate_id is null then return; end if;

  if previous_status='running' and previous_agent_id is not null then
    insert into public.task_events(task_id,event_type,agent_id,message,payload)
    values(
      candidate_id,'lease_recovered',agent_id_in,
      'Task reclaimed after at least 90 seconds without a heartbeat.',
      jsonb_build_object(
        'previous_agent_id',previous_agent_id,
        'previous_claim_token',previous_claim_token,
        'previous_heartbeat_at',previous_heartbeat,
        'previous_heartbeat_context',coalesce(previous_heartbeat_context,'{}'::jsonb),
        'recovery_reason','heartbeat_timeout',
        'recovery_threshold_seconds',90
      )
    );
  end if;

  update public.tasks
  set status='running',
      claimed_by_agent_id=agent_id_in,
      claimed_by_agent_name=agent_name_in,
      claim_token=gen_random_uuid(),
      claimed_at=now(),
      claim_expires_at=now()+make_interval(secs=>lease_value),
      attempt_count=attempt_count+1,
      heartbeat_at=now(),
      updated_at=now(),
      heartbeat_context=jsonb_build_object(
        'activity','claimed',
        'progress','Task claimed; execution checkpoint initialized.',
        'next_action','Begin persisted task loop.'
      ),
      current_step='Claimed by chat worker'
  where id=candidate_id
  returning * into task_out;

  insert into public.task_events(task_id,event_type,agent_id,message,payload)
  values(task_out.id,'claimed',agent_id_in,'Task claimed by chat worker',
    jsonb_build_object(
      'lease_expires_at',task_out.claim_expires_at,
      'attempt_count',task_out.attempt_count,
      'heartbeat_policy',public.task_ledger_heartbeat_policy()
    ));

  return next task_out;
end;
$$;

create or replace function public.goal_ledger_claim_task(
  goal_name_in text,
  agent_id_in text,
  agent_name_in text,
  agent_type_in text default 'worker'::text,
  capabilities_in text[] default '{}'::text[],
  session_id_in text default null::text,
  lease_seconds_in integer default 90
)
 returns setof public.tasks
 language plpgsql
 set search_path to 'public'
as $$
declare
  goal_id_value uuid; candidate_id uuid; previous_status text; previous_agent_id text;
  previous_heartbeat timestamptz; previous_claim_token uuid; previous_heartbeat_context jsonb;
  task_out public.tasks; lease_value integer := greatest(30,least(coalesce(lease_seconds_in,90),90)); goal_key_value text;
begin
  if nullif(btrim(goal_name_in),'') is null or nullif(btrim(agent_id_in),'') is null
     or nullif(btrim(agent_name_in),'') is null or nullif(btrim(session_id_in),'') is null then
    raise exception 'goal name, agent identity and unique chat session_id are required';
  end if;
  select id,goal_key into goal_id_value,goal_key_value from public.goals
  where lower(name)=lower(btrim(goal_name_in))
    and (auth.uid() is null or owner_user_id=auth.uid()) and status in ('ready','active');
  if goal_id_value is null then raise exception 'goal not found or access denied: %',goal_name_in; end if;
  select t.id,t.status,t.claimed_by_agent_id,t.heartbeat_at,t.claim_token,t.heartbeat_context
    into candidate_id,previous_status,previous_agent_id,previous_heartbeat,previous_claim_token,previous_heartbeat_context
  from public.tasks t where t.goal_id=goal_id_value and t.status in ('queued','running')
    and t.attempt_count<t.max_attempts
    and (t.status='queued' or (t.status='running' and t.claim_expires_at is not null and t.claim_expires_at<=now()
      and t.claim_token is not null and coalesce(t.heartbeat_at,'-infinity'::timestamptz)<=now()-interval '90 seconds'
      and coalesce(t.claim_expires_at,'-infinity'::timestamptz)<=statement_timestamp()))
    and t.required_capabilities<@coalesce(capabilities_in,'{}'::text[])
    and not exists(select 1 from public.tasks child where child.parent_task_id=t.id)
    and (t.parent_task_id is null or not exists(select 1 from public.tasks p where p.id=t.parent_task_id and p.status in ('failed','cancelled','abandoned','blocked')))
    and not exists(select 1 from public.task_dependencies d join public.tasks dep on dep.id=d.depends_on_task_id
      where d.task_id=t.id and d.dependency_type='blocking' and (dep.status<>'completed' or dep.verification_status<>'verified'))
  order by coalesce(t.blocker_notoriety,0) desc,t.priority asc,t.started_at asc for update skip locked limit 1;
  if candidate_id is null then return; end if;
  update public.tasks set status='running',claimed_by_agent_id=agent_id_in,claimed_by_agent_name=agent_name_in,
    claimed_session_id=session_id_in,claim_token=gen_random_uuid(),claimed_at=now(),
    claim_expires_at=now()+make_interval(secs=>lease_value),attempt_count=attempt_count+1,heartbeat_at=now(),updated_at=now(),
    heartbeat_context=jsonb_build_object('activity','claimed','progress','Task claimed with blocker-first ordering.',
      'notorious_blockers',public.goal_ledger_blocker_attention(goal_key_value),
      'next_action','Inspect the highest-notoriety active checkpoint blocker before implementation.'),
    current_step='Claimed; inspect highest-notoriety blocker first' where id=candidate_id returning * into task_out;
  update public.goals set status='active',updated_at=now() where id=goal_id_value and status='ready';
  insert into public.task_events(task_id,event_type,agent_id,message,payload)
  values(task_out.id,'claimed',agent_id_in,'Goal-scoped worker claimed task',
    jsonb_build_object('goal_id',goal_id_value,'session_id',session_id_in,'lease_expires_at',task_out.claim_expires_at,
      'attempt_count',task_out.attempt_count,'blocker_notoriety',task_out.blocker_notoriety,
      'notorious_blockers',public.goal_ledger_blocker_attention(goal_key_value)));
  return next task_out;
end;
$$;

create or replace function public.task_ledger_heartbeat_claim(
  task_id_in uuid,
  agent_id_in text,
  claim_token_in uuid,
  current_step_in text default null::text,
  lease_seconds_in integer default 90
)
 returns public.tasks
 language plpgsql
 set search_path to 'public'
as $$
declare task_out public.tasks;
begin
  update public.tasks
  set heartbeat_at=now(),updated_at=now(),current_step=coalesce(current_step_in,current_step),
      claim_expires_at=now()+make_interval(secs=>greatest(30,least(coalesce(lease_seconds_in,90),90)))
  where id=task_id_in and claimed_by_agent_id=agent_id_in and claim_token=claim_token_in and status='running' and claim_expires_at>statement_timestamp()
  returning * into task_out;
  if task_out.id is null then raise exception 'Claim not found, expired, or not owned by agent'; end if;
  insert into public.task_events(task_id,event_type,agent_id,message)
  values(task_id_in,'heartbeat',agent_id_in,current_step_in);
  return task_out;
end;
$$;

create or replace function public.task_ledger_heartbeat_claim(
  task_id_in uuid,
  agent_id_in text,
  claim_token_in uuid,
  current_step_in text default null::text,
  lease_seconds_in integer default 90,
  heartbeat_context_in jsonb default '{}'::jsonb
)
 returns public.tasks
 language plpgsql
 set search_path to 'public'
as $$
declare
  task_out public.tasks;
  context_value jsonb := coalesce(heartbeat_context_in,'{}'::jsonb);
begin
  if jsonb_typeof(context_value)<>'object' then
    raise exception 'heartbeat_context must be a JSON object';
  end if;

  update public.tasks
  set heartbeat_at=now(),
      updated_at=now(),
      current_step=coalesce(current_step_in,current_step),
      heartbeat_context=context_value,
      claim_expires_at=now()+make_interval(secs=>greatest(30,least(coalesce(lease_seconds_in,90),90)))
  where id=task_id_in
    and claimed_by_agent_id=agent_id_in
    and claim_token=claim_token_in
    and status='running' and claim_expires_at>statement_timestamp()
  returning * into task_out;

  if task_out.id is null then
    raise exception 'Claim not found, expired, or not owned by agent';
  end if;

  insert into public.task_events(task_id,event_type,agent_id,message,payload)
  values(
    task_id_in,'heartbeat',agent_id_in,current_step_in,
    jsonb_build_object(
      'heartbeat_at',task_out.heartbeat_at,
      'current_step',task_out.current_step,
      'heartbeat_context',context_value,
      'claim_token',claim_token_in
    )
  );
  return task_out;
end;
$$;

create or replace function public.socket_claim_child(
  child_in uuid,
  invocation_in uuid,
  secret_in uuid,
  lease_seconds_in integer default 90
)
 returns public.tasks
 language plpgsql
 set search_path to 'public', 'pg_temp'
as $$
declare v_inv public.socket_invocations; v_child public.tasks;
        v_atom public.socket_atomizations; v_token uuid:=gen_random_uuid();
begin
  v_inv:=public.socket_require_invocation(invocation_in,secret_in,array['executor','worker']);
  select * into v_child from public.tasks where id=child_in for update;
  select a.* into v_atom from public.socket_atomizations a
    join public.socket_atomization_children c on c.parent_task_id=a.parent_task_id
    where c.child_task_id=child_in;
  if not found then raise exception 'Not an atomised child'; end if;
  if v_inv.agent_id=v_atom.authored_by_agent
     or v_inv.id=v_atom.authored_by_invocation
     or v_inv.session_id=v_atom.authored_in_session then
    raise exception 'Atomiser identity/session cannot execute its child';
  end if;
  if v_child.task_role<>'execution' or v_child.loop_script_status<>'ready'
    or v_child.attempt_count>=v_child.max_attempts
    or exists(select 1 from public.socket_atomizations where parent_task_id=child_in)
    or not (v_child.status='waiting' or
      (v_child.status='running' and v_child.claim_expires_at<=statement_timestamp()
        and coalesce(v_child.heartbeat_at,'-infinity'::timestamptz)<=statement_timestamp()-interval '90 seconds')) then
    raise exception 'Child is not available for a fresh claim';
  end if;
  if exists(select 1 from public.task_dependencies d join public.tasks dep
       on dep.id=d.depends_on_task_id where d.task_id=child_in
       and d.dependency_type='blocking'
       and (dep.status<>'completed' or dep.verification_status<>'verified')) then
    raise exception 'Child has unverified blocking dependencies';
  end if;
  insert into public.socket_child_claim_grants(child_task_id,invocation_id,claim_token)
    values(child_in,invocation_in,v_token)
    on conflict(child_task_id) do update set invocation_id=excluded.invocation_id,
      claim_token=excluded.claim_token,created_at=now();
  update public.tasks set status='running',claimed_by_agent_id=v_inv.agent_id,
    claimed_by_agent_name=v_inv.agent_id,claimed_session_id=v_inv.session_id,
    claim_token=v_token,claimed_at=now(),
    claim_expires_at=now()+make_interval(secs=>greatest(30,least(coalesce(lease_seconds_in,90),90))),
    attempt_count=attempt_count+1,heartbeat_at=now(),updated_at=now(),
    current_step='Fresh independently authenticated child claim'
    where id=child_in returning * into v_child;
  insert into public.task_events(task_id,event_type,agent_id,message,payload)
    values(child_in,'claimed',v_inv.agent_id,'Fenced child socket claimed',
      jsonb_build_object('invocation_id',invocation_in,'fence',v_token));
  return v_child;
end $$;

create or replace function public.atax_agent_hydrate_v1(
  agent_id_in uuid,
  provider_id_in text,
  model_id_in text,
  account_alias_in text default null::text,
  intelligence_profile_in jsonb default '{}'::jsonb,
  hydrated_context_in jsonb default '{}'::jsonb,
  expires_at_in timestamp with time zone default (now() + interval '90 seconds')
)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $$
declare r public.atax_agent_instances;
begin
  insert into public.atax_agent_instances(agent_id,provider_id,model_id,account_alias,intelligence_score,intelligence_profile,hydrated_context,status,expires_at,metadata,updated_at)
  values(agent_id_in,provider_id_in,model_id_in,account_alias_in,(intelligence_profile_in->>'intelligence_score')::numeric,coalesce(intelligence_profile_in,'{}'),
    coalesce(hydrated_context_in,'{}'),'hydrated',expires_at_in,jsonb_build_object('transient',true),now())
  on conflict(agent_id) do update set status='hydrated',intelligence_profile=excluded.intelligence_profile,hydrated_context=excluded.hydrated_context,
    expires_at=excluded.expires_at,updated_at=now()
  returning * into r;
  return to_jsonb(r);
end $$;
