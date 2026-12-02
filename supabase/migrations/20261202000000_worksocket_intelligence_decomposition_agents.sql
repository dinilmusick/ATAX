-- Additive WorkSocket intelligence/decomposition/agent-hydration layer.
create table if not exists public.atax_work_sockets (
  socket_type text not null check (socket_type in ('system','subsystem','vision','goal','task')),
  socket_id text not null,
  parent_socket_type text,
  parent_socket_id text,
  status text not null default 'ready',
  deadline_at timestamptz,
  intelligence_requirement jsonb not null default '{}'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  generation bigint not null default 0,
  atomized_at timestamptz,
  finalized_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (socket_type,socket_id),
  check ((parent_socket_type is null) = (parent_socket_id is null))
);

create index if not exists atax_work_sockets_deadline_idx
  on public.atax_work_sockets (deadline_at nulls last,status);

create table if not exists public.atax_intelligence_models (
  model_id text primary key,
  provider_id text not null,
  display_name text not null,
  dimensions jsonb not null,
  intelligence_score numeric not null check (intelligence_score between 0 and 100),
  capabilities text[] not null default '{}',
  confidence numeric not null default .5 check (confidence between 0 and 1),
  score_version text not null,
  evidence jsonb not null default '{}'::jsonb,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.atax_decomposition_flows (
  parent_socket_type text not null check (parent_socket_type in ('vision','goal')),
  parent_socket_id text not null,
  flow_kind text not null check (flow_kind in ('sequence','parallel','join','conditional')),
  flow jsonb not null,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(parent_socket_type,parent_socket_id)
);

create table if not exists public.atax_agent_instances (
  agent_id uuid primary key default gen_random_uuid(),
  provider_id text not null,
  model_id text not null,
  account_alias text,
  socket_type text,
  socket_id text,
  status text not null default 'hydrated' check (status in ('opportunity','hydrated','attached','running','completed','failed','expired')),
  intelligence_score numeric,
  intelligence_profile jsonb not null default '{}'::jsonb,
  hydrated_context jsonb not null default '{}'::jsonb,
  claim_token uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  attached_at timestamptz,
  completed_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists atax_agent_instances_socket_idx on public.atax_agent_instances(socket_type,socket_id,status);

create table if not exists public.atax_agent_daily_quota (
  quota_date date not null,
  provider_id text not null,
  model_id text not null,
  quota_total integer not null check(quota_total>=0),
  expected_calls_per_day integer not null default 100 check(expected_calls_per_day>0),
  calls_seen integer not null default 0 check(calls_seen>=0),
  instantiated_count integer not null default 0 check(instantiated_count>=0),
  updated_at timestamptz not null default now(),
  primary key(quota_date,provider_id,model_id)
);

insert into public.atax_intelligence_models
(model_id,provider_id,display_name,dimensions,intelligence_score,capabilities,confidence,score_version,evidence)
values
('gpt-4o-mini','openai','GPT-4o mini','{"reasoning":72,"planning":70,"domain":68,"tool_use":78,"context":82,"execution":72}',74,'{"general","tool-use","coding"}',.55,'v1-initial-heuristic','{"source":"ATAX initial calibration; benchmark evidence may refine scores"}'),
('claude-haiku-4-5-20251001','anthropic','Claude Haiku 4.5','{"reasoning":78,"planning":76,"domain":74,"tool_use":82,"context":88,"execution":76}',79,'{"general","tool-use","coding"}',.55,'v1-initial-heuristic','{"source":"ATAX initial calibration"}'),
('gemini-3.1-flash-lite','google','Gemini 3.1 Flash-Lite','{"reasoning":76,"planning":74,"domain":72,"tool_use":80,"context":95,"execution":74}',79,'{"general","tool-use","coding","long-context"}',.55,'v1-initial-heuristic','{"source":"ATAX pinned context profile plus initial calibration"}'),
('grok-4.7','xai','Grok 4.7','{"reasoning":90,"planning":88,"domain":86,"tool_use":86,"context":92,"execution":86}',88,'{"general","tool-use","coding","planning"}',.5,'v1-initial-heuristic','{"source":"ATAX pinned context profile plus initial calibration"}'),
('cerebras/gpt-oss-120b:free','cerebras','Cerebras GPT OSS 120B','{"reasoning":82,"planning":78,"domain":76,"tool_use":80,"context":70,"execution":82}',80,'{"general","tool-use","coding"}',.5,'v1-initial-heuristic','{"source":"ATAX pinned Cerebras context profile plus initial calibration"}')
on conflict(model_id) do nothing;

create or replace function public.atax_work_socket_upsert_v1(
  socket_type_in text,socket_id_in text,parent_socket_type_in text default null,parent_socket_id_in text default null,
  intelligence_requirement_in jsonb default '{}'::jsonb,deadline_at_in timestamptz default null,status_in text default 'ready',metadata_in jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.atax_work_sockets;
begin
  if socket_type_in not in ('system','subsystem','vision','goal','task') then raise exception 'invalid WorkSocket type'; end if;
  if socket_type_in='goal' and parent_socket_type_in is not null and parent_socket_type_in<>'vision' then raise exception 'Goal parent must be Vision'; end if;
  if socket_type_in='task' and parent_socket_type_in is not null and parent_socket_type_in<>'goal' then raise exception 'Task parent must be Goal'; end if;
  insert into public.atax_work_sockets(socket_type,socket_id,parent_socket_type,parent_socket_id,intelligence_requirement,deadline_at,status,metadata,updated_at)
  values(socket_type_in,socket_id_in,parent_socket_type_in,parent_socket_id,coalesce(intelligence_requirement_in,'{}'),deadline_at_in,coalesce(status_in,'ready'),coalesce(metadata_in,'{}'),now())
  on conflict(socket_type,socket_id) do update set parent_socket_type=excluded.parent_socket_type,parent_socket_id=excluded.parent_socket_id,
    intelligence_requirement=excluded.intelligence_requirement,deadline_at=excluded.deadline_at,status=excluded.status,metadata=excluded.metadata,updated_at=now()
  returning * into r;
  return to_jsonb(r);
end $$;

create or replace function public.atax_work_socket_set_intelligence_v1(socket_type_in text,socket_id_in text,intelligence_requirement_in jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  update public.atax_work_sockets set intelligence_requirement=coalesce(intelligence_requirement_in,'{}'),generation=generation+1,updated_at=now()
  where socket_type=socket_type_in and socket_id=socket_id_in;
  if not found then raise exception 'WorkSocket not found'; end if;
  return (select to_jsonb(w) from public.atax_work_sockets w where w.socket_type=socket_type_in and w.socket_id=socket_id_in);
end $$;

create or replace function public.atax_intelligence_model_catalog_v1()
returns jsonb language sql security definer set search_path=public as $$
  select coalesce(jsonb_agg(to_jsonb(m) order by m.intelligence_score desc,m.model_id),'[]') from public.atax_intelligence_models m where m.enabled;
$$;

create or replace function public.atax_work_socket_discover_v1(socket_type_in text default null,minimum_intelligence_in numeric default 0,deadline_before_in timestamptz default null,limit_in integer default 20)
returns jsonb language sql security definer set search_path=public as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by case when x.deadline_at is null then 1 else 0 end,x.deadline_at asc nulls last,
    coalesce((x.intelligence_requirement->>'minimum')::numeric,0) desc,x.updated_at asc),'[]')
  from (
    select w.* from public.atax_work_sockets w
    where (socket_type_in is null or w.socket_type=socket_type_in)
      and coalesce((w.intelligence_requirement->>'minimum')::numeric,0)>=coalesce(minimum_intelligence_in,0)
      and (deadline_before_in is null or w.deadline_at is null or w.deadline_at<=deadline_before_in)
      and w.status in ('ready','queued')
    order by case when w.deadline_at is null then 1 else 0 end,w.deadline_at asc nulls last,
      coalesce((w.intelligence_requirement->>'minimum')::numeric,0) desc,w.updated_at asc
    limit least(greatest(coalesce(limit_in,20),1),100)
  ) x;
$$;

create or replace function public.atax_decomposition_flow_upsert_v1(parent_socket_type_in text,parent_socket_id_in text,flow_kind_in text,flow_in jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.atax_decomposition_flows;
begin
  if parent_socket_type_in not in ('vision','goal') then raise exception 'Only Vision and Goal sockets own decomposition flows'; end if;
  if flow_kind_in not in ('sequence','parallel','join','conditional') then raise exception 'Invalid flow kind'; end if;
  insert into public.atax_decomposition_flows(parent_socket_type,parent_socket_id,flow_kind,flow)
  values(parent_socket_type_in,parent_socket_id_in,flow_kind_in,flow_in)
  on conflict(parent_socket_type,parent_socket_id) do update set flow_kind=excluded.flow_kind,flow=excluded.flow,version=atax_decomposition_flows.version+1,updated_at=now()
  returning * into r;
  return to_jsonb(r);
end $$;

create or replace function public.atax_agent_quota_tick_v1(provider_id_in text,model_id_in text,quota_total_in integer,expected_calls_per_day_in integer default 100)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.atax_agent_daily_quota; target_count integer; issue boolean;
begin
  insert into public.atax_agent_daily_quota(quota_date,provider_id,model_id,quota_total,expected_calls_per_day,calls_seen,instantiated_count)
  values(current_date,provider_id_in,model_id_in,greatest(quota_total_in,0),greatest(expected_calls_per_day_in,1),1,0)
  on conflict(quota_date,provider_id,model_id) do update set quota_total=greatest(excluded.quota_total,0),
    expected_calls_per_day=greatest(excluded.expected_calls_per_day,1),calls_seen=atax_agent_daily_quota.calls_seen+1,updated_at=now()
  returning * into r;
  target_count:=least(r.quota_total,floor((r.calls_seen::numeric*r.quota_total)/greatest(r.expected_calls_per_day,1))::integer);
  issue:=r.instantiated_count<target_count and r.instantiated_count<r.quota_total;
  if issue then
    update public.atax_agent_daily_quota set instantiated_count=instantiated_count+1,updated_at=now()
    where quota_date=r.quota_date and provider_id=r.provider_id and model_id=r.model_id returning * into r;
  end if;
  return jsonb_build_object('quota_date',r.quota_date,'provider_id',r.provider_id,'model_id',r.model_id,'quota_total',r.quota_total,
    'calls_seen',r.calls_seen,'instantiated_count',r.instantiated_count,'target_count',target_count,'issue_opportunity',issue);
end $$;

create or replace function public.atax_agent_hydrate_v1(agent_id_in uuid,provider_id_in text,model_id_in text,account_alias_in text default null,
  intelligence_profile_in jsonb default '{}',hydrated_context_in jsonb default '{}',expires_at_in timestamptz default now()+interval '30 minutes')
returns jsonb language plpgsql security definer set search_path=public as $$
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

create or replace function public.atax_agent_attach_best_v1(agent_id_in uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare a public.atax_agent_instances; w public.atax_work_sockets;
begin
  select * into a from public.atax_agent_instances where agent_id=agent_id_in and status in ('hydrated','opportunity') and (expires_at is null or expires_at>now());
  if not found then raise exception 'Agent instance not hydrated or expired'; end if;
  select * into w from public.atax_work_sockets
  where status in ('ready','queued') and coalesce((intelligence_requirement->>'minimum')::numeric,0)<=coalesce(a.intelligence_score,0)
  order by case when deadline_at is null then 1 else 0 end,deadline_at asc nulls last,
    coalesce((intelligence_requirement->>'minimum')::numeric,0) desc,updated_at asc limit 1;
  if not found then return jsonb_build_object('attached',false,'reason','no compatible WorkSocket'); end if;
  update public.atax_agent_instances set status='attached',socket_type=w.socket_type,socket_id=w.socket_id,attached_at=now(),
    updated_at=now(),metadata=metadata||jsonb_build_object('routing','intelligence+deadline') where agent_id=agent_id_in;
  return jsonb_build_object('attached',true,'agent_id',agent_id_in,'socket',to_jsonb(w));
end $$;

revoke all on function public.atax_work_socket_upsert_v1(text,text,text,text,jsonb,timestamptz,text,jsonb) from public,anon,authenticated;
revoke all on function public.atax_work_socket_set_intelligence_v1(text,text,jsonb) from public,anon,authenticated;
revoke all on function public.atax_intelligence_model_catalog_v1() from public,anon,authenticated;
revoke all on function public.atax_work_socket_discover_v1(text,numeric,timestamptz,integer) from public,anon,authenticated;
revoke all on function public.atax_decomposition_flow_upsert_v1(text,text,text,jsonb) from public,anon,authenticated;
revoke all on function public.atax_agent_quota_tick_v1(text,text,integer,integer) from public,anon,authenticated;
revoke all on function public.atax_agent_hydrate_v1(uuid,text,text,text,jsonb,jsonb,timestamptz) from public,anon,authenticated;
revoke all on function public.atax_agent_attach_best_v1(uuid) from public,anon,authenticated;

grant execute on function public.atax_work_socket_upsert_v1(text,text,text,text,jsonb,timestamptz,text,jsonb) to service_role;
grant execute on function public.atax_work_socket_set_intelligence_v1(text,text,jsonb) to service_role;
grant execute on function public.atax_intelligence_model_catalog_v1() to service_role;
grant execute on function public.atax_work_socket_discover_v1(text,numeric,timestamptz,integer) to service_role;
grant execute on function public.atax_decomposition_flow_upsert_v1(text,text,text,jsonb) to service_role;
grant execute on function public.atax_agent_quota_tick_v1(text,text,integer,integer) to service_role;
grant execute on function public.atax_agent_hydrate_v1(uuid,text,text,text,jsonb,jsonb,timestamptz) to service_role;
grant execute on function public.atax_agent_attach_best_v1(uuid) to service_role;

alter table public.atax_work_sockets enable row level security;
alter table public.atax_intelligence_models enable row level security;
alter table public.atax_decomposition_flows enable row level security;
alter table public.atax_agent_instances enable row level security;
alter table public.atax_agent_daily_quota enable row level security;

revoke all on table public.atax_work_sockets from public,anon,authenticated;
revoke all on table public.atax_intelligence_models from public,anon,authenticated;
revoke all on table public.atax_decomposition_flows from public,anon,authenticated;
revoke all on table public.atax_agent_instances from public,anon,authenticated;
revoke all on table public.atax_agent_daily_quota from public,anon,authenticated;

grant all on table public.atax_work_sockets to service_role;
grant all on table public.atax_intelligence_models to service_role;
grant all on table public.atax_decomposition_flows to service_role;
grant all on table public.atax_agent_instances to service_role;
grant all on table public.atax_agent_daily_quota to service_role;
