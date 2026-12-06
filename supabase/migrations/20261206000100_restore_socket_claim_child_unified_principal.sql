-- Restore unified-principal execution in socket_claim_child while preserving the
-- 90-second lease and stale-heartbeat takeover threshold from 20261205200000_worksocket_90s_lease.sql.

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
  v_inv:=public.socket_require_invocation(invocation_in,secret_in,array['worker','atomizer','executor','verifier']);
  select * into v_child from public.tasks where id=child_in for update;
  select a.* into v_atom from public.socket_atomizations a
    join public.socket_atomization_children c on c.parent_task_id=a.parent_task_id
    where c.child_task_id=child_in;
  if not found then raise exception 'Not an atomised child'; end if;
  -- The atomiser may also execute descendants; live child fencing and
  -- child-grant checks below remain mandatory.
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
