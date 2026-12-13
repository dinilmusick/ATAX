-- ATAX Agent Work Continuity Foundation.
-- Append-only progress journal plus per-agent-run WorkSocket context budget.
-- Canonical durable substrate; ATAX never spawns or schedules agents.

create table if not exists public.atax_work_socket_agent_journal (
  entry_id uuid primary key default gen_random_uuid(),
  principal_id text not null check (char_length(trim(principal_id)) between 1 and 160),
  work_socket_type text not null check (work_socket_type in ('vision','goal','task')),
  work_socket_id text not null check (char_length(trim(work_socket_id)) between 1 and 160),
  agent_id text not null check (char_length(trim(agent_id)) between 1 and 160),
  agent_run_id text not null check (char_length(trim(agent_run_id)) between 1 and 160),
  handoff_id text check (handoff_id is null or char_length(handoff_id) <= 160),
  supersedes_entry_id uuid references public.atax_work_socket_agent_journal(entry_id),
  idempotency_key text check (idempotency_key is null or char_length(trim(idempotency_key)) between 1 and 160),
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

alter table public.atax_work_socket_agent_journal
  add column if not exists supersedes_entry_id uuid references public.atax_work_socket_agent_journal(entry_id);
alter table public.atax_work_socket_agent_journal
  add column if not exists idempotency_key text check (idempotency_key is null or char_length(trim(idempotency_key)) between 1 and 160);

create index if not exists idx_atax_ws_journal_socket_time
  on public.atax_work_socket_agent_journal(principal_id, work_socket_type, work_socket_id, created_at desc, entry_id desc);
create index if not exists idx_atax_ws_journal_agent_run
  on public.atax_work_socket_agent_journal(principal_id, agent_run_id, created_at desc);
create index if not exists idx_atax_ws_journal_handoff
  on public.atax_work_socket_agent_journal(principal_id, handoff_id) where handoff_id is not null;
create unique index if not exists idx_atax_ws_journal_idempotency
  on public.atax_work_socket_agent_journal(principal_id, work_socket_type, work_socket_id, idempotency_key)
  where idempotency_key is not null;

alter table public.atax_work_socket_agent_journal enable row level security;
revoke all on public.atax_work_socket_agent_journal from public, anon, authenticated;
grant select, insert on public.atax_work_socket_agent_journal to service_role;

create or replace function public.atax_work_socket_agent_journal_immutable_v1()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  raise exception 'Journal is append-only; append a correction event instead';
end;
$$;

drop trigger if exists trg_atax_work_socket_agent_journal_immutable on public.atax_work_socket_agent_journal;
create trigger trg_atax_work_socket_agent_journal_immutable
  before update or delete on public.atax_work_socket_agent_journal
  for each row execute function public.atax_work_socket_agent_journal_immutable_v1();

create table if not exists public.atax_work_socket_agent_budgets (
  budget_id uuid primary key default gen_random_uuid(),
  principal_id text not null check (char_length(trim(principal_id)) between 1 and 160),
  work_socket_type text not null check (work_socket_type in ('vision','goal','task')),
  work_socket_id text not null check (char_length(trim(work_socket_id)) between 1 and 160),
  agent_id text not null check (char_length(trim(agent_id)) between 1 and 160),
  agent_run_id text not null check (char_length(trim(agent_run_id)) between 1 and 160),
  parent_budget_id uuid references public.atax_work_socket_agent_budgets(budget_id),
  parent_socket_type text check (parent_socket_type is null or parent_socket_type in ('vision','goal','task')),
  parent_socket_id text check (parent_socket_id is null or char_length(trim(parent_socket_id)) between 1 and 160),
  parent_agent_run_id text check (parent_agent_run_id is null or char_length(trim(parent_agent_run_id)) between 1 and 160),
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
  unique(principal_id, work_socket_type, work_socket_id, agent_run_id)
);

alter table public.atax_work_socket_agent_budgets
  add column if not exists parent_budget_id uuid references public.atax_work_socket_agent_budgets(budget_id);
alter table public.atax_work_socket_agent_budgets
  add column if not exists parent_socket_type text check (parent_socket_type is null or parent_socket_type in ('vision','goal','task'));
alter table public.atax_work_socket_agent_budgets
  add column if not exists parent_socket_id text check (parent_socket_id is null or char_length(trim(parent_socket_id)) between 1 and 160);
alter table public.atax_work_socket_agent_budgets
  add column if not exists parent_agent_run_id text check (parent_agent_run_id is null or char_length(trim(parent_agent_run_id)) between 1 and 160);

create index if not exists idx_atax_ws_agent_budgets_socket
  on public.atax_work_socket_agent_budgets(principal_id, work_socket_type, work_socket_id, updated_at desc);
create index if not exists idx_atax_ws_agent_budgets_run
  on public.atax_work_socket_agent_budgets(principal_id, agent_run_id);

alter table public.atax_work_socket_agent_budgets enable row level security;
revoke all on public.atax_work_socket_agent_budgets from public, anon, authenticated;
grant select, insert, update on public.atax_work_socket_agent_budgets to service_role;

create or replace function public.atax_work_socket_agent_journal_append_v1(entry_in jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  saved public.atax_work_socket_agent_journal%rowtype;
  v_principal text;
  v_socket_type text;
  v_socket_id text;
  v_agent_id text;
  v_agent_run_id text;
  v_idempotency_key text;
  v_supersedes uuid;
  v_replay boolean := false;
begin
  if entry_in is null or jsonb_typeof(entry_in) <> 'object' then
    raise exception 'entry_in must be a JSON object';
  end if;

  v_principal := nullif(trim(coalesce(entry_in->>'principal_id', '')), '');
  v_socket_type := lower(nullif(trim(coalesce(entry_in->>'socket_type', '')), ''));
  v_socket_id := nullif(trim(coalesce(entry_in->>'socket_id', '')), '');
  v_agent_id := nullif(trim(coalesce(entry_in->>'agent_id', '')), '');
  v_agent_run_id := nullif(trim(coalesce(entry_in->>'agent_run_id', '')), '');
  v_idempotency_key := nullif(trim(coalesce(entry_in->>'idempotency_key', '')), '');

  if v_principal is null then
    raise exception 'principal_id is required';
  end if;
  if v_socket_type is null or v_socket_id is null or v_agent_id is null or v_agent_run_id is null then
    raise exception 'socket_type, socket_id, agent_id, and agent_run_id are required';
  end if;

  if nullif(trim(coalesce(entry_in->>'supersedes_entry_id', '')), '') is not null then
    v_supersedes := (trim(entry_in->>'supersedes_entry_id'))::uuid;
    if not exists (
      select 1 from public.atax_work_socket_agent_journal j
      where j.entry_id = v_supersedes
        and j.principal_id = v_principal
        and j.work_socket_type = v_socket_type
        and j.work_socket_id = v_socket_id
    ) then
      raise exception 'supersedes_entry_id not found within principal and WorkSocket scope';
    end if;
  end if;

  if v_idempotency_key is not null then
    select * into saved
    from public.atax_work_socket_agent_journal j
    where j.principal_id = v_principal
      and j.work_socket_type = v_socket_type
      and j.work_socket_id = v_socket_id
      and j.idempotency_key = v_idempotency_key
    limit 1;
    if found then
      v_replay := true;
    end if;
  end if;

  if not v_replay then
    insert into public.atax_work_socket_agent_journal(
      principal_id, work_socket_type, work_socket_id, agent_id, agent_run_id,
      handoff_id, supersedes_entry_id, idempotency_key,
      event_type, status, summary, completed, remaining, findings, blockers,
      next_action, usage, metadata
    )
    values (
      v_principal, v_socket_type, v_socket_id, v_agent_id, v_agent_run_id,
      nullif(trim(coalesce(entry_in->>'handoff_id', '')), ''),
      v_supersedes,
      v_idempotency_key,
      coalesce(nullif(trim(entry_in->>'event_type'), ''), 'progress'),
      coalesce(nullif(trim(entry_in->>'status'), ''), 'in_progress'),
      trim(coalesce(entry_in->>'summary', '')),
      coalesce(entry_in->'completed', '[]'::jsonb),
      coalesce(entry_in->'remaining', '[]'::jsonb),
      coalesce(entry_in->'findings', '[]'::jsonb),
      coalesce(entry_in->'blockers', '[]'::jsonb),
      nullif(trim(coalesce(entry_in->>'next_action', '')), ''),
      coalesce(entry_in->'usage', '{}'::jsonb),
      coalesce(entry_in->'metadata', '{}'::jsonb)
    )
    returning * into saved;
  end if;

  return jsonb_build_object(
    'entry_id', saved.entry_id,
    'principal_id', saved.principal_id,
    'work_socket_type', saved.work_socket_type,
    'work_socket_id', saved.work_socket_id,
    'agent_id', saved.agent_id,
    'agent_run_id', saved.agent_run_id,
    'handoff_id', saved.handoff_id,
    'supersedes_entry_id', saved.supersedes_entry_id,
    'idempotency_key', saved.idempotency_key,
    'event_type', saved.event_type,
    'status', saved.status,
    'summary', saved.summary,
    'completed', saved.completed,
    'remaining', saved.remaining,
    'findings', saved.findings,
    'blockers', saved.blockers,
    'next_action', saved.next_action,
    'usage', saved.usage,
    'metadata', saved.metadata,
    'created_at', saved.created_at,
    'idempotent_replay', v_replay
  );
end;
$$;

create or replace function public.atax_work_socket_agent_journal_list_v1(
  principal_id_in text,
  socket_type_in text,
  socket_id_in text,
  before_created_at_in timestamptz default null,
  before_entry_id_in uuid default null,
  limit_in integer default 30
)
returns setof public.atax_work_socket_agent_journal language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_principal text := nullif(trim(coalesce(principal_id_in, '')), '');
  v_socket_type text := lower(nullif(trim(coalesce(socket_type_in, '')), ''));
  v_socket_id text := nullif(trim(coalesce(socket_id_in, '')), '');
begin
  if v_principal is null or v_socket_type is null or v_socket_id is null then
    raise exception 'principal_id_in, socket_type_in, and socket_id_in are required';
  end if;

  return query
  select j.*
  from public.atax_work_socket_agent_journal j
  where j.principal_id = v_principal
    and j.work_socket_type = v_socket_type
    and j.work_socket_id = v_socket_id
    and (
      before_created_at_in is null
      or j.created_at < before_created_at_in
      or (
        j.created_at = before_created_at_in
        and before_entry_id_in is not null
        and j.entry_id < before_entry_id_in
      )
    )
  order by j.created_at desc, j.entry_id desc
  limit greatest(1, least(coalesce(limit_in, 30), 101));
end;
$$;

create or replace function public.atax_work_socket_agent_budget_checkpoint_v1(budget_in jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  existing public.atax_work_socket_agent_budgets%rowtype;
  parent_row public.atax_work_socket_agent_budgets%rowtype;
  saved public.atax_work_socket_agent_budgets%rowtype;
  v_principal text;
  v_socket_type text;
  v_socket_id text;
  v_agent_id text;
  v_agent_run_id text;
  v_parent_socket_type text;
  v_parent_socket_id text;
  v_parent_agent_run_id text;
  v_parent_budget_id uuid := null;
  v_parent_remaining bigint := null;
  v_parent_capped boolean := false;
  v_requested_max bigint;
  v_effective_max bigint;
  v_incoming_consumed bigint;
  v_delta_tokens bigint;
  v_usage_event_id text;
  v_applied_events jsonb := '[]'::jsonb;
  v_duplicate_usage_event boolean := false;
  v_final_consumed bigint;
  v_reserved bigint;
  v_warning_ratio numeric;
  v_accounting_mode text;
  v_requested_state text;
  v_metadata jsonb;
  remaining bigint;
  ratio numeric;
  next_state text;
begin
  if budget_in is null or jsonb_typeof(budget_in) <> 'object' then
    raise exception 'budget_in must be a JSON object';
  end if;

  v_principal := nullif(trim(coalesce(budget_in->>'principal_id', '')), '');
  v_socket_type := lower(nullif(trim(coalesce(budget_in->>'socket_type', '')), ''));
  v_socket_id := nullif(trim(coalesce(budget_in->>'socket_id', '')), '');
  v_agent_id := nullif(trim(coalesce(budget_in->>'agent_id', '')), '');
  v_agent_run_id := nullif(trim(coalesce(budget_in->>'agent_run_id', '')), '');

  if v_principal is null or v_socket_type is null or v_socket_id is null or v_agent_id is null or v_agent_run_id is null then
    raise exception 'principal_id, socket_type, socket_id, agent_id, and agent_run_id are required';
  end if;

  v_requested_max := (budget_in->>'max_tokens')::bigint;
  if v_requested_max is null or v_requested_max <= 0 then
    raise exception 'max_tokens must be a positive integer';
  end if;

  v_effective_max := v_requested_max;
  v_parent_socket_type := lower(nullif(trim(coalesce(budget_in->>'parent_socket_type', '')), ''));
  v_parent_socket_id := nullif(trim(coalesce(budget_in->>'parent_socket_id', '')), '');
  v_parent_agent_run_id := nullif(trim(coalesce(budget_in->>'parent_agent_run_id', '')), '');

  if v_parent_socket_type is not null and v_parent_socket_id is not null and v_parent_agent_run_id is not null then
    select * into parent_row
    from public.atax_work_socket_agent_budgets b
    where b.principal_id = v_principal
      and b.work_socket_type = v_parent_socket_type
      and b.work_socket_id = v_parent_socket_id
      and b.agent_run_id = v_parent_agent_run_id
    limit 1;
    if not found then
      raise exception 'Parent budget not found within principal scope';
    end if;
    v_parent_budget_id := parent_row.budget_id;
    v_parent_remaining := greatest(0, parent_row.max_tokens - parent_row.consumed_tokens - parent_row.reserved_tokens);
    if v_parent_remaining <= 0 then
      raise exception 'Parent context budget is exhausted; cannot allocate child budget';
    end if;
    if v_effective_max > v_parent_remaining then
      v_effective_max := v_parent_remaining;
      v_parent_capped := true;
    end if;
  end if;

  select * into existing
  from public.atax_work_socket_agent_budgets b
  where b.principal_id = v_principal
    and b.work_socket_type = v_socket_type
    and b.work_socket_id = v_socket_id
    and b.agent_run_id = v_agent_run_id
  for update;

  v_incoming_consumed := greatest(0, coalesce((budget_in->>'consumed_tokens')::bigint, 0));
  v_delta_tokens := greatest(0, coalesce((budget_in->>'delta_tokens')::bigint, 0));
  v_usage_event_id := nullif(trim(coalesce(budget_in->>'usage_event_id', '')), '');
  v_reserved := greatest(0, coalesce((budget_in->>'reserved_tokens')::bigint, 0));
  v_warning_ratio := coalesce((budget_in->>'warning_ratio')::numeric, 0.2000);
  v_accounting_mode := coalesce(nullif(trim(budget_in->>'accounting_mode'), ''), 'provider_reported');
  v_requested_state := lower(nullif(trim(coalesce(budget_in->>'state', '')), ''));
  v_metadata := coalesce(budget_in->'metadata', '{}'::jsonb);

  if found then
    v_applied_events := coalesce(existing.metadata->'applied_usage_events', '[]'::jsonb);
    if v_usage_event_id is not null and v_applied_events ? v_usage_event_id then
      v_duplicate_usage_event := true;
      v_final_consumed := existing.consumed_tokens;
    elsif v_delta_tokens > 0 then
      v_final_consumed := greatest(existing.consumed_tokens + v_delta_tokens, v_incoming_consumed);
      if v_usage_event_id is not null then
        v_applied_events := v_applied_events || to_jsonb(v_usage_event_id);
      end if;
    else
      v_final_consumed := greatest(existing.consumed_tokens, v_incoming_consumed);
      if v_usage_event_id is not null then
        v_applied_events := v_applied_events || to_jsonb(v_usage_event_id);
      end if;
    end if;
    v_metadata := existing.metadata || v_metadata || jsonb_build_object('applied_usage_events', v_applied_events);
  else
    v_final_consumed := greatest(v_incoming_consumed, v_delta_tokens);
    if v_usage_event_id is not null then
      v_applied_events := jsonb_build_array(v_usage_event_id);
      v_metadata := v_metadata || jsonb_build_object('applied_usage_events', v_applied_events);
    end if;
  end if;

  remaining := greatest(0, v_effective_max - v_final_consumed - v_reserved);
  ratio := round(remaining::numeric / v_effective_max::numeric, 6);
  if v_requested_state = 'closed' then
    next_state := 'closed';
  elsif remaining = 0 then
    next_state := 'exhausted';
  elsif ratio <= v_warning_ratio then
    next_state := 'handoff_recommended';
  else
    next_state := 'within_budget';
  end if;

  insert into public.atax_work_socket_agent_budgets(
    principal_id, work_socket_type, work_socket_id, agent_id, agent_run_id,
    parent_budget_id, parent_socket_type, parent_socket_id, parent_agent_run_id,
    max_tokens, consumed_tokens, reserved_tokens, warning_ratio, accounting_mode,
    state, metadata, last_observed_at, updated_at
  )
  values (
    v_principal, v_socket_type, v_socket_id, v_agent_id, v_agent_run_id,
    v_parent_budget_id, v_parent_socket_type, v_parent_socket_id, v_parent_agent_run_id,
    v_effective_max, v_final_consumed, v_reserved, v_warning_ratio, v_accounting_mode,
    next_state, v_metadata, now(), now()
  )
  on conflict (principal_id, work_socket_type, work_socket_id, agent_run_id) do update set
    max_tokens = excluded.max_tokens,
    parent_budget_id = coalesce(excluded.parent_budget_id, public.atax_work_socket_agent_budgets.parent_budget_id),
    parent_socket_type = coalesce(excluded.parent_socket_type, public.atax_work_socket_agent_budgets.parent_socket_type),
    parent_socket_id = coalesce(excluded.parent_socket_id, public.atax_work_socket_agent_budgets.parent_socket_id),
    parent_agent_run_id = coalesce(excluded.parent_agent_run_id, public.atax_work_socket_agent_budgets.parent_agent_run_id),
    consumed_tokens = excluded.consumed_tokens,
    reserved_tokens = excluded.reserved_tokens,
    warning_ratio = excluded.warning_ratio,
    accounting_mode = excluded.accounting_mode,
    state = excluded.state,
    metadata = excluded.metadata,
    last_observed_at = now(),
    updated_at = now()
  returning * into saved;

  return jsonb_build_object(
    'budget_id', saved.budget_id,
    'principal_id', saved.principal_id,
    'work_socket_type', saved.work_socket_type,
    'work_socket_id', saved.work_socket_id,
    'agent_id', saved.agent_id,
    'agent_run_id', saved.agent_run_id,
    'parent_budget_id', saved.parent_budget_id,
    'parent_capped', v_parent_capped,
    'max_tokens', saved.max_tokens,
    'consumed_tokens', saved.consumed_tokens,
    'reserved_tokens', saved.reserved_tokens,
    'remaining_tokens', remaining,
    'remaining_ratio', ratio,
    'warning_ratio', saved.warning_ratio,
    'state', saved.state,
    'handoff_required', saved.state = 'exhausted',
    'handoff_recommended', saved.state in ('exhausted', 'handoff_recommended'),
    'can_initiate_execution', saved.state not in ('exhausted', 'closed'),
    'accounting_mode', saved.accounting_mode,
    'is_estimate', saved.accounting_mode <> 'provider_reported',
    'duplicate_usage_event', v_duplicate_usage_event,
    'updated_at', saved.updated_at
  );
end;
$$;

create or replace function public.atax_work_socket_agent_budget_get_v1(
  principal_id_in text,
  socket_type_in text,
  socket_id_in text,
  agent_run_id_in text default null
)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  row_out public.atax_work_socket_agent_budgets%rowtype;
  v_principal text := nullif(trim(coalesce(principal_id_in, '')), '');
  v_socket_type text := lower(nullif(trim(coalesce(socket_type_in, '')), ''));
  v_socket_id text := nullif(trim(coalesce(socket_id_in, '')), '');
  v_run_id text := nullif(trim(coalesce(agent_run_id_in, '')), '');
  remaining bigint;
  ratio numeric;
begin
  if v_principal is null or v_socket_type is null or v_socket_id is null then
    raise exception 'principal_id_in, socket_type_in, and socket_id_in are required';
  end if;

  if v_run_id is not null then
    select * into row_out
    from public.atax_work_socket_agent_budgets b
    where b.principal_id = v_principal
      and b.work_socket_type = v_socket_type
      and b.work_socket_id = v_socket_id
      and b.agent_run_id = v_run_id
    limit 1;
  else
    select * into row_out
    from public.atax_work_socket_agent_budgets b
    where b.principal_id = v_principal
      and b.work_socket_type = v_socket_type
      and b.work_socket_id = v_socket_id
    order by b.updated_at desc
    limit 1;
  end if;

  if not found then
    return null;
  end if;

  remaining := greatest(0, row_out.max_tokens - row_out.consumed_tokens - row_out.reserved_tokens);
  ratio := round(remaining::numeric / row_out.max_tokens::numeric, 6);

  return jsonb_build_object(
    'budget_id', row_out.budget_id,
    'principal_id', row_out.principal_id,
    'work_socket_type', row_out.work_socket_type,
    'work_socket_id', row_out.work_socket_id,
    'agent_id', row_out.agent_id,
    'agent_run_id', row_out.agent_run_id,
    'parent_budget_id', row_out.parent_budget_id,
    'max_tokens', row_out.max_tokens,
    'consumed_tokens', row_out.consumed_tokens,
    'reserved_tokens', row_out.reserved_tokens,
    'remaining_tokens', remaining,
    'remaining_ratio', ratio,
    'warning_ratio', row_out.warning_ratio,
    'state', row_out.state,
    'handoff_required', row_out.state = 'exhausted',
    'handoff_recommended', row_out.state in ('exhausted', 'handoff_recommended'),
    'can_initiate_execution', row_out.state not in ('exhausted', 'closed'),
    'accounting_mode', row_out.accounting_mode,
    'is_estimate', row_out.accounting_mode <> 'provider_reported',
    'updated_at', row_out.updated_at
  );
end;
$$;

revoke all on function public.atax_work_socket_agent_journal_immutable_v1() from public, anon, authenticated;
revoke all on function public.atax_work_socket_agent_journal_append_v1(jsonb) from public, anon, authenticated;
revoke all on function public.atax_work_socket_agent_journal_list_v1(text, text, text, timestamptz, uuid, integer) from public, anon, authenticated;
revoke all on function public.atax_work_socket_agent_budget_checkpoint_v1(jsonb) from public, anon, authenticated;
revoke all on function public.atax_work_socket_agent_budget_get_v1(text, text, text, text) from public, anon, authenticated;

grant execute on function public.atax_work_socket_agent_journal_append_v1(jsonb) to service_role;
grant execute on function public.atax_work_socket_agent_journal_list_v1(text, text, text, timestamptz, uuid, integer) to service_role;
grant execute on function public.atax_work_socket_agent_budget_checkpoint_v1(jsonb) to service_role;
grant execute on function public.atax_work_socket_agent_budget_get_v1(text, text, text, text) to service_role;

comment on table public.atax_work_socket_agent_journal is 'Append-only progress events for successive external agent runs on a canonical WorkSocket.';
comment on table public.atax_work_socket_agent_budgets is 'Per-agent-run token budget observations for one canonical WorkSocket; never a global worker budget.';
