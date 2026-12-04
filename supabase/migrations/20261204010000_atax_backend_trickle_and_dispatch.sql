-- ATAX backend-driven inference trickle and single-worker Work Trigger completion.
alter table public.atax_work_triggers
  add column if not exists dispatch_token text,
  add column if not exists dispatch_requested_at timestamptz;

create table if not exists public.atax_inference_capacity (
  provider_id text not null,
  account_alias text not null,
  model_id text not null,
  quota_total bigint not null default 0 check(quota_total>=0),
  reserved_calls bigint not null default 0 check(reserved_calls>=0),
  completed_calls bigint not null default 0 check(completed_calls>=0),
  failed_calls bigint not null default 0 check(failed_calls>=0),
  observed_remaining_calls bigint,
  expected_calls_per_day bigint not null default 0 check(expected_calls_per_day>=0),
  average_calls_per_day numeric not null default 0 check(average_calls_per_day>=0),
  safety_fraction numeric not null default .70 check(safety_fraction>0 and safety_fraction<=1),
  estimated_cost_per_call numeric not null default 0 check(estimated_cost_per_call>=0),
  enabled boolean not null default true,
  reset_at timestamptz,
  source text not null default 'configured',
  source_url text,
  confidence numeric not null default .5 check(confidence between 0 and 1),
  last_observed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key(provider_id,account_alias,model_id)
);
create index if not exists atax_inference_capacity_available_idx
  on public.atax_inference_capacity(enabled,provider_id,account_alias,model_id,reset_at);

create table if not exists public.atax_inference_usage_events (
  usage_id uuid primary key default gen_random_uuid(),
  provider_id text not null, account_alias text not null, model_id text not null,
  success boolean not null, http_status integer, rate_limited boolean not null default false,
  input_tokens integer, output_tokens integer, observed_remaining_requests bigint,
  observed_remaining_tokens bigint, reset_at timestamptz,
  trigger_id uuid references public.atax_work_triggers(trigger_id),
  worker_id uuid references public.atax_workers(worker_id),
  occurred_at timestamptz not null default now(), metadata jsonb not null default '{}'
);
create index if not exists atax_inference_usage_lookup_idx
  on public.atax_inference_usage_events(provider_id,account_alias,model_id,occurred_at desc);

create table if not exists public.atax_model_routing_evidence (
  evidence_id uuid primary key default gen_random_uuid(),
  trigger_id uuid references public.atax_work_triggers(trigger_id),
  socket_type text, socket_id text, provider_id text not null,
  account_alias text not null, model_id text not null,
  socket_score numeric, model_score numeric, tolerance numeric, score_delta numeric,
  success boolean, latency_ms integer, verification_score numeric,
  created_at timestamptz not null default now(), metadata jsonb not null default '{}'
);
create index if not exists atax_model_routing_evidence_model_idx
  on public.atax_model_routing_evidence(model_id,created_at desc);

create or replace function public.atax_worker_eligible_list_v1(stale_after_seconds_in integer default 90)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  update public.atax_workers set status='stale',updated_at=now()
  where status='active' and last_heartbeat_at<=now()-make_interval(secs=>greatest(coalesce(stale_after_seconds_in,90),15));
  return coalesce((select jsonb_agg(to_jsonb(w) order by w.active_invocations,w.last_used_at asc nulls first,w.worker_id)
    from public.atax_workers w where w.status='active'
    and w.last_heartbeat_at>now()-make_interval(secs=>greatest(coalesce(stale_after_seconds_in,90),15))),'[]'::jsonb);
end $$;

create or replace function public.atax_inference_capacity_sync_v1(entries_in jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare item jsonb; r jsonb='[]'::jsonb; p text; a text; m text;
begin
  if jsonb_typeof(coalesce(entries_in,'[]'::jsonb))<>'array' then raise exception 'Capacity entries must be an array'; end if;
  for item in select value from jsonb_array_elements(entries_in) loop
    p:=lower(trim(item->>'providerId')); a:=upper(trim(item->>'alias')); m:=trim(item->>'modelId');
    if p !~ '^[a-z][a-z0-9_-]{1,63}$' or a !~ '^[A-Z][A-Z0-9_]{0,47}$' or m !~ '^[A-Za-z0-9._:/-]{1,128}$' then continue; end if;
    insert into public.atax_inference_capacity(provider_id,account_alias,model_id,quota_total,expected_calls_per_day,safety_fraction,estimated_cost_per_call,enabled,source,source_url,confidence)
    values(p,a,m,greatest(coalesce((item->>'quotaTotal')::bigint,0),0),greatest(coalesce((item->>'expectedCallsPerDay')::bigint,0),0),
      least(greatest(coalesce((item->>'safetyFraction')::numeric,.70),.10),1),greatest(coalesce((item->>'estimatedCostPerCall')::numeric,0),0),
      coalesce((item->>'enabled')::boolean,true),coalesce(item->>'source','configured'),nullif(item->>'sourceUrl',''),
      least(greatest(coalesce((item->>'confidence')::numeric,.5),0),1))
    on conflict(provider_id,account_alias,model_id) do update set
      quota_total=excluded.quota_total,expected_calls_per_day=excluded.expected_calls_per_day,
      safety_fraction=excluded.safety_fraction,estimated_cost_per_call=excluded.estimated_cost_per_call,
      enabled=excluded.enabled,source=excluded.source,source_url=excluded.source_url,
      confidence=excluded.confidence,updated_at=now();
    r:=r||jsonb_build_object('provider_id',p,'account_alias',a,'model_id',m);
  end loop; return r;
end $$;

create or replace function public.atax_inference_capacity_observe_v1(
  provider_id_in text,account_alias_in text,model_id_in text,success_in boolean,
  http_status_in integer default null,rate_limited_in boolean default false,
  input_tokens_in integer default null,output_tokens_in integer default null,
  remaining_requests_in bigint default null,remaining_tokens_in bigint default null,
  reset_at_in timestamptz default null,trigger_id_in uuid default null,worker_id_in uuid default null,
  metadata_in jsonb default '{}'
) returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.atax_inference_capacity; avg numeric;
begin
  insert into public.atax_inference_capacity(provider_id,account_alias,model_id)
  values(lower(provider_id_in),upper(account_alias_in),model_id_in)
  on conflict(provider_id,account_alias,model_id) do nothing;
  insert into public.atax_inference_usage_events(provider_id,account_alias,model_id,success,http_status,rate_limited,input_tokens,output_tokens,observed_remaining_requests,observed_remaining_tokens,reset_at,trigger_id,worker_id,metadata)
  values(lower(provider_id_in),upper(account_alias_in),model_id_in,success_in,http_status_in,rate_limited_in,input_tokens_in,output_tokens_in,remaining_requests_in,remaining_tokens_in,reset_at_in,trigger_id_in,worker_id_in,coalesce(metadata_in,'{}'));
  select * into r from public.atax_inference_capacity
    where provider_id=lower(provider_id_in) and account_alias=upper(account_alias_in) and model_id=model_id_in for update;
  avg:=coalesce((select avg(n) from (select occurred_at::date,count(*) n from public.atax_inference_usage_events u
    where u.provider_id=r.provider_id and u.account_alias=r.account_alias and u.model_id=r.model_id and u.success
    group by 1 order by 1 desc limit 14)x),0);
  update public.atax_inference_capacity set reserved_calls=greatest(reserved_calls-1,0),
    completed_calls=completed_calls+case when success_in then 1 else 0 end,
    failed_calls=failed_calls+case when success_in then 0 else 1 end,
    observed_remaining_calls=coalesce(remaining_requests_in,observed_remaining_calls),
    reset_at=coalesce(reset_at_in,reset_at),average_calls_per_day=avg,last_observed_at=now(),updated_at=now()
  where provider_id=r.provider_id and account_alias=r.account_alias and model_id=r.model_id returning * into r;
  return to_jsonb(r);
end $$;

create or replace function public.atax_work_trigger_claim_dispatch_v1(trigger_id_in uuid,worker_id_in uuid,dispatch_token_in text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.atax_work_triggers;
begin
  update public.atax_work_triggers t set status='claimed',claimed_worker_id=worker_id_in,claimed_at=now(),
    attempt_count=t.attempt_count+1,updated_at=now()
  where t.trigger_id=trigger_id_in and t.status='queued' and t.target_worker_id=worker_id_in
    and t.dispatch_token=dispatch_token_in and (t.expires_at is null or t.expires_at>now())
    and exists(select 1 from public.atax_workers w where w.worker_id=worker_id_in and w.status='active'
      and w.last_heartbeat_at>now()-interval '90 seconds') returning * into r;
  if not found then return jsonb_build_object('claimed',false,'reason','trigger_or_worker_not_eligible'); end if;
  insert into public.atax_work_trigger_attempts(trigger_id,worker_id,attempt_number,status,started_at)
    values(r.trigger_id,worker_id_in,r.attempt_count,'claimed',now());
  update public.atax_workers set active_invocations=active_invocations+1,invocation_count=invocation_count+1,last_used_at=now(),updated_at=now()
    where worker_id=worker_id_in;
  return jsonb_build_object('claimed',true,'trigger',to_jsonb(r));
end $$;

create or replace function public.atax_work_trigger_dispatch_one_v1()
returns jsonb language plpgsql security definer set search_path=public as $$
declare t public.atax_work_triggers; w public.atax_workers; token text; request_id bigint;
begin
  update public.atax_workers set status='stale',updated_at=now()
    where status='active' and last_heartbeat_at<=now()-interval '90 seconds';
  select * into t from public.atax_work_triggers
    where status='queued' and (expires_at is null or expires_at>now())
      and (target_worker_id is null or dispatch_requested_at<now()-interval '45 seconds')
    order by priority desc,created_at asc for update skip locked limit 1;
  if not found then return jsonb_build_object('dispatched',false,'reason','no_queued_trigger'); end if;
  select * into w from public.atax_workers where status='active' and last_heartbeat_at>now()-interval '90 seconds'
    order by active_invocations,last_used_at asc nulls first,worker_id limit 1;
  if not found then return jsonb_build_object('dispatched',false,'reason','no_active_worker'); end if;
  token:=gen_random_uuid()::text;
  update public.atax_work_triggers set target_worker_id=w.worker_id,dispatch_token=token,dispatch_requested_at=now(),updated_at=now()
    where trigger_id=t.trigger_id;
  request_id:=net.http_post(url=>rtrim(w.app_url,'/')||'/internal/atax/work-trigger',
    headers:='{"content-type":"application/json"}'::jsonb,
    body:=jsonb_build_object('trigger_id',t.trigger_id,'dispatch_token',token));
  return jsonb_build_object('dispatched',true,'trigger_id',t.trigger_id,'worker_id',w.worker_id,'request_id',request_id);
end $$;

create or replace function public.atax_work_trigger_reconcile_v1()
returns jsonb language plpgsql security definer set search_path=public as $$
declare n integer:=0;
begin
  update public.atax_workers set status='stale',updated_at=now()
    where status='active' and last_heartbeat_at<=now()-interval '90 seconds';
  update public.atax_work_triggers set target_worker_id=null,dispatch_token=null,dispatch_requested_at=null,updated_at=now()
    where status='queued' and target_worker_id is not null and dispatch_requested_at<now()-interval '45 seconds';
  update public.atax_work_triggers set status='failed',completed_at=now(),updated_at=now(),
    metadata=metadata||jsonb_build_object('reason','execution_timeout')
    where status in ('claimed','running') and claimed_at<now()-interval '15 minutes';
  get diagnostics n=row_count; return jsonb_build_object('reconciled',n);
end $$;

create or replace function public.atax_work_trigger_trickle_v1(limit_in integer default 4)
returns jsonb language plpgsql security definer set search_path=public as $$
declare s record; c record; req jsonb; tolerance numeric; score numeric; caps text[]; max_cost numeric; created uuid; n integer:=0;
begin
  update public.atax_inference_capacity set reserved_calls=0,completed_calls=0,failed_calls=0,observed_remaining_calls=null,reset_at=null,updated_at=now()
    where reset_at is not null and reset_at<=now();
  for s in select * from public.atax_work_sockets where status in ('ready','queued') and (deadline_at is null or deadline_at>now())
    order by case when deadline_at is null then 1 else 0 end,deadline_at asc nulls last,updated_at asc
    limit least(greatest(coalesce(limit_in,4),1),20) loop
    req:=coalesce(s.intelligence_requirement,'{}'); score:=coalesce((req->>'minimum')::numeric,0);
    tolerance:=coalesce((req->>'tolerance')::numeric,10);
    caps:=array(select jsonb_array_elements_text(coalesce(req->'requiredCapabilities',req->'required_capabilities','[]'::jsonb)));
    max_cost:=coalesce((req->>'maxCostPerCall')::numeric,coalesce((req->>'max_cost_per_call')::numeric,1e9));
    select cap.*,m.intelligence_score as model_intelligence_score into c
    from public.atax_inference_capacity cap join public.atax_intelligence_models m on m.model_id=cap.model_id
    where cap.enabled and cap.quota_total>0
      and coalesce(cap.observed_remaining_calls,cap.quota_total-cap.reserved_calls-cap.completed_calls)>0
      and (cap.reset_at is null or cap.reset_at>now())
      and abs(m.intelligence_score-score)<=tolerance
      and (cardinality(caps)=0 or m.capabilities @> caps)
      and cap.estimated_cost_per_call<=max_cost
    order by abs(m.intelligence_score-score),cap.estimated_cost_per_call,cap.average_calls_per_day,cap.updated_at limit 1;
    if not found then continue; end if;
    update public.atax_inference_capacity set reserved_calls=reserved_calls+1,updated_at=now()
      where provider_id=c.provider_id and account_alias=c.account_alias and model_id=c.model_id;
    insert into public.atax_work_triggers(trigger_type,payload,priority,work_socket_type,work_socket_id,metadata)
    values('inference.execute',jsonb_build_object('providerId',c.provider_id,'accountAlias',c.account_alias,'modelId',c.model_id,
      'socketType',s.socket_type,'socketId',s.socket_id,'intelligenceScore',c.model_intelligence_score),
      coalesce((s.metadata->>'priority')::numeric,0),s.socket_type,s.socket_id,
      jsonb_build_object('routing','intelligence-tolerance','tolerance',tolerance,'socket_score',score,'model_score',c.model_intelligence_score,
        'score_delta',abs(c.model_intelligence_score-score))) returning trigger_id into created;
    insert into public.atax_model_routing_evidence(trigger_id,socket_type,socket_id,provider_id,account_alias,model_id,socket_score,model_score,tolerance,score_delta,metadata)
      values(created,s.socket_type,s.socket_id,c.provider_id,c.account_alias,c.model_id,score,c.model_intelligence_score,tolerance,
        abs(c.model_intelligence_score-score),jsonb_build_object('reserved',true));
    n:=n+1;
  end loop;
  return jsonb_build_object('created',n);
end $$;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'atax-work-trigger-trickle') then
    perform cron.unschedule('atax-work-trigger-trickle');
  end if;
  perform cron.schedule('atax-work-trigger-trickle','* * * * *',$cron$select public.atax_work_trigger_trickle_v1(4);$cron$);
  if not exists (select 1 from cron.job where jobname = 'atax-work-trigger-dispatch') then
    perform cron.schedule('atax-work-trigger-dispatch','*/10 * * * * *',$cron$select public.atax_work_trigger_dispatch_one_v1();$cron$);
  end if;
  if not exists (select 1 from cron.job where jobname = 'atax-work-trigger-reconcile') then
    perform cron.schedule('atax-work-trigger-reconcile','*/30 * * * * *',$cron$select public.atax_work_trigger_reconcile_v1();$cron$);
  end if;
exception when undefined_table or invalid_schema_name then
  null;
end $$;

revoke all on table public.atax_inference_capacity from public,anon,authenticated;
revoke all on table public.atax_inference_usage_events from public,anon,authenticated;
revoke all on table public.atax_model_routing_evidence from public,anon,authenticated;
grant all on table public.atax_inference_capacity to service_role;
grant all on table public.atax_inference_usage_events to service_role;
grant all on table public.atax_model_routing_evidence to service_role;

revoke all on function public.atax_worker_eligible_list_v1(integer) from public,anon,authenticated;
revoke all on function public.atax_inference_capacity_sync_v1(jsonb) from public,anon,authenticated;
revoke all on function public.atax_inference_capacity_observe_v1(text,text,text,boolean,integer,boolean,integer,integer,bigint,bigint,timestamptz,uuid,uuid,jsonb) from public,anon,authenticated;
revoke all on function public.atax_work_trigger_claim_dispatch_v1(uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.atax_work_trigger_dispatch_one_v1() from public,anon,authenticated;
revoke all on function public.atax_work_trigger_reconcile_v1() from public,anon,authenticated;
revoke all on function public.atax_work_trigger_trickle_v1(integer) from public,anon,authenticated;
grant execute on function public.atax_worker_eligible_list_v1(integer) to service_role;
grant execute on function public.atax_inference_capacity_sync_v1(jsonb) to service_role;
grant execute on function public.atax_inference_capacity_observe_v1(text,text,text,boolean,integer,boolean,integer,integer,bigint,bigint,timestamptz,uuid,uuid,jsonb) to service_role;
grant execute on function public.atax_work_trigger_claim_dispatch_v1(uuid,uuid,text) to service_role;
grant execute on function public.atax_work_trigger_dispatch_one_v1() to service_role;
grant execute on function public.atax_work_trigger_reconcile_v1() to service_role;
grant execute on function public.atax_work_trigger_trickle_v1(integer) to service_role;

alter table public.atax_inference_capacity enable row level security;
alter table public.atax_inference_usage_events enable row level security;
alter table public.atax_model_routing_evidence enable row level security;