-- Bind transient agents to the exact WorkSocket selected by the backend trickle controller.
create or replace function public.atax_agent_attach_socket_v1(
  agent_id_in uuid,socket_type_in text,socket_id_in text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare a public.atax_agent_instances; w public.atax_work_sockets; minimum numeric; tolerance numeric;
begin
  select * into a from public.atax_agent_instances
    where agent_id=agent_id_in and status in ('hydrated','opportunity') and (expires_at is null or expires_at>now());
  if not found then raise exception 'Agent instance not hydrated or expired'; end if;
  select * into w from public.atax_work_sockets
    where socket_type=socket_type_in and socket_id=socket_id_in and status in ('ready','queued');
  if not found then raise exception 'WorkSocket not available'; end if;
  minimum:=coalesce((w.intelligence_requirement->>'minimum')::numeric,0);
  tolerance:=coalesce((w.intelligence_requirement->>'tolerance')::numeric,10);
  if coalesce(a.intelligence_score,0)<minimum or abs(coalesce(a.intelligence_score,0)-minimum)>tolerance then
    raise exception 'Agent intelligence score is outside WorkSocket tolerance';
  end if;
  update public.atax_agent_instances set status='attached',socket_type=w.socket_type,socket_id=w.socket_id,attached_at=now(),updated_at=now(),
    metadata=metadata||jsonb_build_object('routing','exact-socket','socket_score',minimum,'tolerance',tolerance)
    where agent_id=agent_id_in returning * into a;
  return to_jsonb(a);
end $$;

create or replace function public.atax_agent_complete_v1(agent_id_in uuid,success_in boolean,metadata_in jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=public as $$
declare a public.atax_agent_instances;
begin
  update public.atax_agent_instances set status=case when success_in then 'completed' else 'failed' end,completed_at=now(),
    metadata=metadata||coalesce(metadata_in,'{}'::jsonb),updated_at=now()
  where agent_id=agent_id_in returning * into a;
  if not found then raise exception 'Agent instance not found'; end if;
  return to_jsonb(a);
end $$;

create or replace function public.atax_model_routing_evidence_finalize_v1(
  trigger_id_in uuid,success_in boolean,latency_ms_in integer default null,verification_score_in numeric default null,metadata_in jsonb default '{}'
) returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.atax_model_routing_evidence;
begin
  update public.atax_model_routing_evidence set success=success_in,latency_ms=latency_ms_in,
    verification_score=verification_score_in,metadata=metadata||coalesce(metadata_in,'{}'::jsonb)
  where evidence_id=(select evidence_id from public.atax_model_routing_evidence where trigger_id=trigger_id_in order by created_at desc limit 1)
  returning * into r;
  return coalesce(to_jsonb(r),'{}'::jsonb);
end $$;

revoke all on function public.atax_agent_attach_socket_v1(uuid,text,text) from public,anon,authenticated;
revoke all on function public.atax_agent_complete_v1(uuid,boolean,jsonb) from public,anon,authenticated;
revoke all on function public.atax_model_routing_evidence_finalize_v1(uuid,boolean,integer,numeric,jsonb) from public,anon,authenticated;
grant execute on function public.atax_agent_attach_socket_v1(uuid,text,text) to service_role;
grant execute on function public.atax_agent_complete_v1(uuid,boolean,jsonb) to service_role;
grant execute on function public.atax_model_routing_evidence_finalize_v1(uuid,boolean,integer,numeric,jsonb) to service_role;