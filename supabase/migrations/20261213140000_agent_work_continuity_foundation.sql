-- ATAX Agent Work Continuity Foundation.
-- Append-only progress journal plus per-agent-run WorkSocket context budget.

create table if not exists public.atax_work_socket_agent_journal (
  entry_id uuid primary key default gen_random_uuid(),
  principal_id text not null check (char_length(trim(principal_id)) between 1 and 160),
  work_socket_type text not null check (work_socket_type in ('vision','goal','task')),
  work_socket_id text not null check (char_length(trim(work_socket_id)) between 1 and 160),
  agent_id text not null check (char_length(trim(agent_id)) between 1 and 160),
  agent_run_id text not null check (char_length(trim(agent_run_id)) between 1 and 160),
  handoff_id text check (handoff_id is null or char_length(handoff_id) <= 160),
  event_type text not null check (event_type in ('agent_started','progress','finding','blocker','budget_warning','handoff_prepared','agent_released','verification_result')),
  status text not null check (status in ('started','in_progress','partially_completed','blocked','ready_for_handoff','completed','failed','cancelled')),
  summary text not null check (char_length(trim(summary)) between 1 and 4000),
  completed jsonb not null default '[]'::jsonb check (jsonb_typeof(completed) = 'array'),
  remaining jsonb not null default '[]'::jsonb check (jsonb_typeof(remaining) = 'array'),
  findings jsonb not null default '[]'::jsonb check (jsonb_typeof(findings) = 'array'),
  blockers jsonb not null default '[]'::jsonb check (jsonb_typeof(blockers) = 'array'),
  next_action text check (next_action is null or char_length(next_action) <= 2000),
  usage jsonb not null default '{}'::jsonb check (jsonb_typeof(usage) = 'object'),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);
create index if not exists idx_atax_ws_journal_socket_time on public.atax_work_socket_agent_journal(principal_id,work_socket_type,work_socket_id,created_at desc,entry_id desc);
create index if not exists idx_atax_ws_journal_agent_run on public.atax_work_socket_agent_journal(agent_run_id,created_at desc);
create index if not exists idx_atax_ws_journal_handoff on public.atax_work_socket_agent_journal(handoff_id) where handoff_id is not null;
alter table public.atax_work_socket_agent_journal enable row level security;
revoke all on public.atax_work_socket_agent_journal from public,anon,authenticated;
grant select,insert on public.atax_work_socket_agent_journal to service_role;

create or replace function public.atax_work_socket_agent_journal_immutable_v1()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  raise exception 'Journal is append-only; append a correction event instead';
end;
$$;
drop trigger if exists trg_atax_work_socket_agent_journal_immutable on public.atax_work_socket_agent_journal;
create trigger trg_atax_work_socket_agent_journal_immutable before update or delete on public.atax_work_socket_agent_journal for each row execute function public.atax_work_socket_agent_journal_immutable_v1();

create table if not exists public.atax_work_socket_agent_budgets (
  budget_id uuid primary key default gen_random_uuid(),
  work_socket_type text not null check (work_socket_type in ('vision','goal','task')),
  work_socket_id text not null check (char_length(trim(work_socket_id)) between 1 and 160),
  agent_id text not null check (char_length(trim(agent_id)) between 1 and 160),
  agent_run_id text not null check (char_length(trim(agent_run_id)) between 1 and 160),
  max_tokens bigint not null check (max_tokens > 0),
  consumed_tokens bigint not null default 0 check (consumed_tokens >= 0),
  reserved_tokens bigint not null default 0 check (reserved_tokens >= 0),
  warning_ratio numeric(5,4) not null default 0.2000 check (warning_ratio > 0 and warning_ratio < 1),
  accounting_mode text not null default 'provider_reported' check (accounting_mode in ('provider_reported','estimated','bounded_turn_fallback')),
  state text not null default 'within_budget' check (state in ('within_budget','handoff_recommended','exhausted','closed')),
  last_observed_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  principal_id text not null check (char_length(trim(principal_id)) between 1 and 160),
  unique(principal_id,work_socket_type,work_socket_id,agent_run_id)
);
create index if not exists idx_atax_ws_agent_budgets_socket on public.atax_work_socket_agent_budgets(work_socket_type,work_socket_id,updated_at desc);
create index if not exists idx_atax_ws_agent_budgets_run on public.atax_work_socket_agent_budgets(agent_run_id);
alter table public.atax_work_socket_agent_budgets enable row level security;
revoke all on public.atax_work_socket_agent_budgets from public,anon,authenticated;
grant select,insert,update on public.atax_work_socket_agent_budgets to service_role;

create or replace function public.atax_work_socket_agent_journal_append_v1(entry_in jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare saved public.atax_work_socket_agent_journal%rowtype;
begin
  if entry_in is null or jsonb_typeof(entry_in) <> 'object' then raise exception 'entry_in must be a JSON object'; end if;
  insert into public.atax_work_socket_agent_journal(principal_id,work_socket_type,work_socket_id,agent_id,agent_run_id,handoff_id,event_type,status,summary,completed,remaining,findings,blockers,next_action,usage,metadata)
  values(
    trim(entry_in->>'principal_id'),lower(trim(entry_in->>'socket_type')),trim(entry_in->>'socket_id'),trim(entry_in->>'agent_id'),trim(entry_in->>'agent_run_id'),
    nullif(trim(entry_in->>'handoff_id'),''),coalesce(nullif(entry_in->>'event_type',''),'progress'),coalesce(nullif(entry_in->>'status',''),'in_progress'),
    trim(entry_in->>'summary'),coalesce(entry_in->'completed','[]'::jsonb),coalesce(entry_in->'remaining','[]'::jsonb),
    coalesce(entry_in->'findings','[]'::jsonb),coalesce(entry_in->'blockers','[]'::jsonb),nullif(entry_in->>'next_action',''),
    coalesce(entry_in->'usage','{}'::jsonb),coalesce(entry_in->'metadata','{}'::jsonb)
  ) returning * into saved;
  return jsonb_build_object('entry_id',saved.entry_id,'work_socket_type',saved.work_socket_type,'work_socket_id',saved.work_socket_id,'agent_id',saved.agent_id,'agent_run_id',saved.agent_run_id,'status',saved.status,'created_at',saved.created_at);
end;
$$;

create or replace function public.atax_work_socket_agent_journal_list_v1(principal_id_in text,socket_type_in text,socket_id_in text,before_created_at_in timestamptz default null,before_entry_id_in uuid default null,limit_in integer default 30)
returns setof public.atax_work_socket_agent_journal language sql stable security definer set search_path = public, pg_temp as $$
  select j.* from public.atax_work_socket_agent_journal j
  where j.principal_id=trim(principal_id_in) and j.work_socket_type=lower(trim(socket_type_in)) and j.work_socket_id=trim(socket_id_in)
    and (before_created_at_in is null or (j.created_at,j.entry_id)<(before_created_at_in,before_entry_id_in))
  order by j.created_at desc,j.entry_id desc limit greatest(1,least(coalesce(limit_in,30),100));
$$;

create or replace function public.atax_work_socket_agent_budget_checkpoint_v1(budget_in jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare saved public.atax_work_socket_agent_budgets%rowtype; remaining bigint; ratio numeric;
begin
  if budget_in is null or jsonb_typeof(budget_in)<>'object' then raise exception 'budget_in must be a JSON object'; end if;
  insert into public.atax_work_socket_agent_budgets(principal_id,work_socket_type,work_socket_id,agent_id,agent_run_id,max_tokens,consumed_tokens,reserved_tokens,warning_ratio,accounting_mode,state,metadata,last_observed_at,updated_at)
  values(
    trim(budget_in->>'principal_id'),lower(trim(budget_in->>'socket_type')),trim(budget_in->>'socket_id'),trim(budget_in->>'agent_id'),trim(budget_in->>'agent_run_id'),
    (budget_in->>'max_tokens')::bigint,greatest(0,coalesce((budget_in->>'consumed_tokens')::bigint,0)),greatest(0,coalesce((budget_in->>'reserved_tokens')::bigint,0)),
    coalesce((budget_in->>'warning_ratio')::numeric,0.2),coalesce(nullif(budget_in->>'accounting_mode',''),'provider_reported'),'within_budget',
    coalesce(budget_in->'metadata','{}'::jsonb),now(),now()
  )
  on conflict(principal_id,work_socket_type,work_socket_id,agent_run_id) do update set
    max_tokens=excluded.max_tokens,consumed_tokens=greatest(public.atax_work_socket_agent_budgets.consumed_tokens,excluded.consumed_tokens),reserved_tokens=excluded.reserved_tokens,
    warning_ratio=excluded.warning_ratio,accounting_mode=excluded.accounting_mode,
    metadata=public.atax_work_socket_agent_budgets.metadata||excluded.metadata,last_observed_at=now(),updated_at=now()
  returning * into saved;
  remaining:=greatest(0,saved.max_tokens-saved.consumed_tokens-saved.reserved_tokens);
  ratio:=remaining::numeric/saved.max_tokens::numeric;
  if remaining=0 then update public.atax_work_socket_agent_budgets set state='exhausted' where budget_id=saved.budget_id returning * into saved;
  elsif ratio<=saved.warning_ratio then update public.atax_work_socket_agent_budgets set state='handoff_recommended' where budget_id=saved.budget_id returning * into saved;
  else update public.atax_work_socket_agent_budgets set state='within_budget' where budget_id=saved.budget_id returning * into saved; end if;
  return jsonb_build_object('budget_id',saved.budget_id,'max_tokens',saved.max_tokens,'consumed_tokens',saved.consumed_tokens,'reserved_tokens',saved.reserved_tokens,'remaining_tokens',remaining,'remaining_ratio',ratio,'state',saved.state,'handoff_required',saved.state='exhausted','handoff_recommended',saved.state in ('exhausted','handoff_recommended'),'accounting_mode',saved.accounting_mode);
end;
$$;

revoke all on function public.atax_work_socket_agent_journal_immutable_v1() from public,anon,authenticated;
revoke all on function public.atax_work_socket_agent_journal_append_v1(jsonb) from public,anon,authenticated;
revoke all on function public.atax_work_socket_agent_journal_list_v1(text,text,text,timestamptz,uuid,integer) from public,anon,authenticated;
revoke all on function public.atax_work_socket_agent_budget_checkpoint_v1(jsonb) from public,anon,authenticated;
grant execute on function public.atax_work_socket_agent_journal_append_v1(jsonb) to service_role;
grant execute on function public.atax_work_socket_agent_journal_list_v1(text,text,timestamptz,uuid,integer) to service_role;
grant execute on function public.atax_work_socket_agent_budget_checkpoint_v1(jsonb) to service_role;
comment on table public.atax_work_socket_agent_journal is 'Append-only progress events for successive external agent runs on a canonical WorkSocket.';
comment on table public.atax_work_socket_agent_budgets is 'Per-agent-run token budget observations for one canonical WorkSocket; never a global worker budget.';
