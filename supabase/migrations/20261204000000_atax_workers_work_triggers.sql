-- ATAX worker fleet + Work Trigger groundwork.
-- This migration defines canonical state and guarded RPC contracts.
-- It intentionally does not implement the complete dispatcher or inference trickle loop.

create table if not exists public.atax_workers (
  worker_id uuid primary key default gen_random_uuid(),
  app_url text not null unique,
  status text not null default 'active' check (status in ('active','draining','disabled','stale')),
  registered_at timestamptz not null default now(),
  last_heartbeat_at timestamptz not null default now(),
  last_used_at timestamptz,
  active_invocations integer not null default 0 check (active_invocations >= 0),
  invocation_count bigint not null default 0 check (invocation_count >= 0),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists atax_workers_liveness_idx
  on public.atax_workers(status,last_heartbeat_at);
create index if not exists atax_workers_dispatch_idx
  on public.atax_workers(status,active_invocations,last_used_at);

create table if not exists public.atax_work_triggers (
  trigger_id uuid primary key default gen_random_uuid(),
  trigger_type text not null,
  payload jsonb not null default '{}'::jsonb,
  priority numeric not null default 0 check (priority >= 0),
  status text not null default 'queued'
    check (status in ('queued','claimed','running','completed','failed','cancelled','expired')),
  target_worker_id uuid references public.atax_workers(worker_id),
  claimed_worker_id uuid references public.atax_workers(worker_id),
  claimed_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  work_socket_type text,
  work_socket_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists atax_work_triggers_dispatch_idx
  on public.atax_work_triggers(status,priority desc,created_at);
create index if not exists atax_work_triggers_worker_idx
  on public.atax_work_triggers(claimed_worker_id,status);

create table if not exists public.atax_work_trigger_attempts (
  attempt_id uuid primary key default gen_random_uuid(),
  trigger_id uuid not null references public.atax_work_triggers(trigger_id) on delete cascade,
  worker_id uuid not null references public.atax_workers(worker_id),
  attempt_number integer not null,
  status text not null check (status in ('claimed','running','completed','failed','expired')),
  started_at timestamptz,
  finished_at timestamptz,
  error jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique(trigger_id,attempt_number)
);

create index if not exists atax_work_trigger_attempts_worker_idx
  on public.atax_work_trigger_attempts(worker_id,created_at desc);

-- Worker registration is idempotent by APP_URL.
create or replace function public.atax_worker_register_v1(
  app_url_in text,
  metadata_in jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare r public.atax_workers;
begin
  if nullif(trim(app_url_in),'') is null then raise exception 'APP_URL is required'; end if;
  insert into public.atax_workers(app_url,metadata,status,last_heartbeat_at,updated_at)
  values(trim(app_url_in),coalesce(metadata_in,'{}'::jsonb),'active',now(),now())
  on conflict(app_url) do update set
    status=case when atax_workers.status='disabled' then 'disabled' else 'active' end,
    last_heartbeat_at=now(),
    metadata=atax_workers.metadata || excluded.metadata,
    updated_at=now()
  returning * into r;
  return to_jsonb(r);
end $$;

create or replace function public.atax_worker_heartbeat_v1(
  worker_id_in uuid,
  active_invocations_in integer default null,
  metadata_in jsonb default null
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare r public.atax_workers;
begin
  update public.atax_workers
  set last_heartbeat_at=now(),
      active_invocations=coalesce(active_invocations_in,active_invocations),
      metadata=case when metadata_in is null then metadata else metadata || coalesce(metadata_in,'{}'::jsonb) end,
      status=case when status='stale' then 'active' else status end,
      updated_at=now()
  where worker_id=worker_id_in and status <> 'disabled'
  returning * into r;
  if not found then raise exception 'Worker not found or disabled'; end if;
  return to_jsonb(r);
end $$;

create or replace function public.atax_work_trigger_create_v1(
  trigger_type_in text,
  payload_in jsonb default '{}'::jsonb,
  priority_in numeric default 0,
  expires_at_in timestamptz default null,
  work_socket_type_in text default null,
  work_socket_id_in text default null,
  metadata_in jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare r public.atax_work_triggers;
begin
  insert into public.atax_work_triggers(
    trigger_type,payload,priority,expires_at,work_socket_type,work_socket_id,metadata
  ) values (
    nullif(trim(trigger_type_in),''),
    coalesce(payload_in,'{}'::jsonb),
    greatest(coalesce(priority_in,0),0),
    expires_at_in,
    work_socket_type_in,
    work_socket_id_in,
    coalesce(metadata_in,'{}'::jsonb)
  ) returning * into r;
  return to_jsonb(r);
end $$;

-- Atomic claim: one trigger can be claimed by at most one worker at a time.
-- Full worker selection policy is intentionally kept in the dispatcher layer.
create or replace function public.atax_work_trigger_claim_v1(
  trigger_id_in uuid,
  worker_id_in uuid
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare r public.atax_work_triggers;
begin
  update public.atax_work_triggers t
  set status='claimed',
      claimed_worker_id=worker_id_in,
      claimed_at=now(),
      attempt_count=t.attempt_count+1,
      updated_at=now()
  where t.trigger_id=trigger_id_in
    and t.status='queued'
    and (t.expires_at is null or t.expires_at>now())
    and exists (
      select 1 from public.atax_workers w
      where w.worker_id=worker_id_in
        and w.status='active'
        and w.last_heartbeat_at > now()-interval '90 seconds'
    )
  returning * into r;
  if not found then
    return jsonb_build_object('claimed',false,'reason','trigger_or_worker_not_eligible');
  end if;

  insert into public.atax_work_trigger_attempts(trigger_id,worker_id,attempt_number,status,started_at)
  values(r.trigger_id,worker_id_in,r.attempt_count,'claimed',now());

  update public.atax_workers
  set active_invocations=active_invocations+1,
      invocation_count=invocation_count+1,
      last_used_at=now(),
      updated_at=now()
  where worker_id=worker_id_in;

  return jsonb_build_object('claimed',true,'trigger',to_jsonb(r));
end $$;

create or replace function public.atax_work_trigger_finish_v1(
  trigger_id_in uuid,
  worker_id_in uuid,
  success_in boolean,
  error_in jsonb default null,
  metadata_in jsonb default null
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare r public.atax_work_triggers;
begin
  update public.atax_work_triggers
  set status=case when success_in then 'completed' else 'failed' end,
      completed_at=now(),
      updated_at=now(),
      metadata=metadata || coalesce(metadata_in,'{}'::jsonb)
  where trigger_id=trigger_id_in
    and claimed_worker_id=worker_id_in
    and status in ('claimed','running')
  returning * into r;
  if not found then raise exception 'Trigger is not owned by worker or is not running'; end if;

  update public.atax_work_trigger_attempts
  set status=case when success_in then 'completed' else 'failed' end,
      finished_at=now(),
      error=error_in,
      metadata=metadata_in
  where trigger_id=trigger_id_in
    and worker_id=worker_id_in
    and attempt_number=r.attempt_count;

  update public.atax_workers
  set active_invocations=greatest(active_invocations-1,0),
      updated_at=now()
  where worker_id=worker_id_in;

  return to_jsonb(r);
end $$;

revoke all on table public.atax_workers from public,anon,authenticated;
revoke all on table public.atax_work_triggers from public,anon,authenticated;
revoke all on table public.atax_work_trigger_attempts from public,anon,authenticated;
grant all on table public.atax_workers to service_role;
grant all on table public.atax_work_triggers to service_role;
grant all on table public.atax_work_trigger_attempts to service_role;

revoke all on function public.atax_worker_register_v1(text,jsonb) from public,anon,authenticated;
revoke all on function public.atax_worker_heartbeat_v1(uuid,integer,jsonb) from public,anon,authenticated;
revoke all on function public.atax_work_trigger_create_v1(text,jsonb,numeric,timestamptz,text,text,jsonb) from public,anon,authenticated;
revoke all on function public.atax_work_trigger_claim_v1(uuid,uuid) from public,anon,authenticated;
revoke all on function public.atax_work_trigger_finish_v1(uuid,uuid,boolean,jsonb,jsonb) from public,anon,authenticated;

grant execute on function public.atax_worker_register_v1(text,jsonb) to service_role;
grant execute on function public.atax_worker_heartbeat_v1(uuid,integer,jsonb) to service_role;
grant execute on function public.atax_work_trigger_create_v1(text,jsonb,numeric,timestamptz,text,text,jsonb) to service_role;
grant execute on function public.atax_work_trigger_claim_v1(uuid,uuid) to service_role;
grant execute on function public.atax_work_trigger_finish_v1(uuid,uuid,boolean,jsonb,jsonb) to service_role;

alter table public.atax_workers enable row level security;
alter table public.atax_work_triggers enable row level security;
alter table public.atax_work_trigger_attempts enable row level security;
