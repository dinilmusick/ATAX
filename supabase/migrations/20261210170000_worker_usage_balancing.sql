-- ATAX worker usage balancing.
-- Adds proportional least-used dispatch across active ATAX deployments.
-- Existing worker registration/trigger contracts remain intact; this migration
-- introduces a new atomic selector and usage telemetry without spawning agents.

alter table public.atax_workers
  add column if not exists max_concurrency integer not null default 1
    check (max_concurrency > 0),
  add column if not exists dispatch_weight numeric not null default 1
    check (dispatch_weight > 0),
  add column if not exists usage_window_started_at timestamptz not null default now(),
  add column if not exists usage_window_invocations bigint not null default 0
    check (usage_window_invocations >= 0),
  add column if not exists usage_window_units numeric not null default 0
    check (usage_window_units >= 0),
  add column if not exists last_assignment_at timestamptz;

create index if not exists atax_workers_balanced_dispatch_idx
  on public.atax_workers(status, last_heartbeat_at, active_invocations, usage_window_invocations, last_assignment_at);

-- Re-normalize a worker's rolling usage window lazily. A window is deliberately
-- short enough to react to fleet changes while avoiding a scheduler.
create or replace function public.atax_worker_usage_window_reset_v1(
  worker_id_in uuid,
  window_seconds_in integer default 86400
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  r public.atax_workers;
  window_seconds integer := greatest(coalesce(window_seconds_in,86400),300);
begin
  update public.atax_workers
  set usage_window_started_at = now(),
      usage_window_invocations = 0,
      usage_window_units = 0,
      updated_at = now()
  where worker_id = worker_id_in
    and usage_window_started_at < now() - make_interval(secs => window_seconds)
  returning * into r;

  if not found then
    select * into r from public.atax_workers where worker_id = worker_id_in;
  end if;

  if r.worker_id is null then
    raise exception 'Worker not found';
  end if;
  return to_jsonb(r);
end $$;

-- Atomic fleet-aware trigger claim.
-- Score = normalized rolling usage + current concurrency. Lower is better.
-- dispatch_weight lets stronger workers absorb proportionally more work without
-- allowing any worker to become a permanent hotspot.
create or replace function public.atax_work_trigger_claim_balanced_v1(
  trigger_id_in uuid,
  preferred_region_in text default null,
  required_capabilities_in jsonb default '[]'::jsonb,
  stale_after_seconds_in integer default 90
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  t public.atax_work_triggers;
  w public.atax_workers;
  required_caps text[] := coalesce(
    array(select jsonb_array_elements_text(coalesce(required_capabilities_in,'[]'::jsonb))),
    '{}'::text[]
  );
  worker_score numeric;
begin
  select * into t
  from public.atax_work_triggers
  where trigger_id = trigger_id_in
    and status = 'queued'
    and (expires_at is null or expires_at > now())
  for update skip locked;

  if t.trigger_id is null then
    return jsonb_build_object('claimed',false,'reason','trigger_unavailable');
  end if;

  -- Reset expired usage windows for eligible workers before scoring.
  update public.atax_workers
  set usage_window_started_at = now(),
      usage_window_invocations = 0,
      usage_window_units = 0,
      updated_at = now()
  where usage_window_started_at < now() - interval '24 hours'
    and status in ('active','draining');

  select candidate.* into w
  from public.atax_workers candidate
  where candidate.status = 'active'
    and candidate.last_heartbeat_at > now() - make_interval(secs => greatest(coalesce(stale_after_seconds_in,90),15))
    and candidate.active_invocations < candidate.max_concurrency
    and (
      preferred_region_in is null
      or preferred_region_in = ''
      or coalesce(candidate.metadata->>'region','') = preferred_region_in
    )
    and (
      cardinality(required_caps) = 0
      or (
        candidate.metadata ? 'capabilities'
        and (
          select count(*)
          from unnest(required_caps) req
          where candidate.metadata->'capabilities' ? req
        ) = cardinality(required_caps)
      )
    )
  order by
    (
      (candidate.usage_window_invocations + candidate.active_invocations)::numeric
      / greatest(candidate.dispatch_weight,0.001)
      / greatest(candidate.max_concurrency,1)
    ) asc,
    candidate.last_assignment_at asc nulls first,
    candidate.last_used_at asc nulls first,
    candidate.worker_id asc
  limit 1
  for update skip locked;

  if w.worker_id is null then
    return jsonb_build_object('claimed',false,'reason','no_eligible_worker');
  end if;

  update public.atax_work_triggers
  set status='claimed',
      claimed_worker_id=w.worker_id,
      claimed_at=now(),
      attempt_count=attempt_count+1,
      updated_at=now()
  where trigger_id=trigger_id_in
    and status='queued'
  returning * into t;

  if t.trigger_id is null then
    return jsonb_build_object('claimed',false,'reason','trigger_race_lost');
  end if;

  insert into public.atax_work_trigger_attempts(
    trigger_id,worker_id,attempt_number,status,started_at
  ) values(t.trigger_id,w.worker_id,t.attempt_count,'claimed',now());

  update public.atax_workers
  set active_invocations=active_invocations+1,
      invocation_count=invocation_count+1,
      usage_window_invocations=usage_window_invocations+1,
      usage_window_units=usage_window_units+1,
      last_used_at=now(),
      last_assignment_at=now(),
      updated_at=now()
  where worker_id=w.worker_id;

  select * into w from public.atax_workers where worker_id=w.worker_id;

  worker_score :=
    (w.usage_window_invocations + w.active_invocations)::numeric
    / greatest(w.dispatch_weight,0.001)
    / greatest(w.max_concurrency,1);

  return jsonb_build_object(
    'claimed',true,
    'trigger',to_jsonb(t),
    'worker',to_jsonb(w),
    'worker_score',worker_score,
    'balancing_window_seconds',86400
  );
end $$;

-- Record actual usage after execution. units are caller-defined normalized work
-- units; duration remains metadata so the allocator does not invent provider cost.
create or replace function public.atax_worker_usage_record_v1(
  worker_id_in uuid,
  trigger_id_in uuid default null,
  usage_units_in numeric default 1,
  duration_ms_in bigint default null,
  metadata_in jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  r public.atax_workers;
  units numeric := greatest(coalesce(usage_units_in,1),0);
begin
  update public.atax_workers
  set usage_window_units=usage_window_units+units,
      metadata=metadata || coalesce(metadata_in,'{}'::jsonb),
      updated_at=now()
  where worker_id=worker_id_in
  returning * into r;

  if not found then raise exception 'Worker not found'; end if;

  if trigger_id_in is not null then
    update public.atax_work_trigger_attempts
    set metadata = metadata || jsonb_build_object(
      'usage_units', units,
      'duration_ms', duration_ms_in
    )
    where trigger_id=trigger_id_in
      and worker_id=worker_id_in
      and attempt_number = (
        select attempt_count from public.atax_work_triggers where trigger_id=trigger_id_in
      );
  end if;

  return to_jsonb(r);
end $$;

revoke all on function public.atax_worker_usage_window_reset_v1(uuid,integer) from public,anon,authenticated;
revoke all on function public.atax_work_trigger_claim_balanced_v1(uuid,text,jsonb,integer) from public,anon,authenticated;
revoke all on function public.atax_worker_usage_record_v1(uuid,uuid,numeric,bigint,jsonb) from public,anon,authenticated;

grant execute on function public.atax_worker_usage_window_reset_v1(uuid,integer) to service_role;
grant execute on function public.atax_work_trigger_claim_balanced_v1(uuid,text,jsonb,integer) to service_role;
grant execute on function public.atax_worker_usage_record_v1(uuid,uuid,numeric,bigint,jsonb) to service_role;


-- Heartbeats may advertise runtime capacity without making capacity a client-side
-- scheduling decision. The database remains authoritative for dispatch.
create or replace function public.atax_worker_heartbeat_v1(
  worker_id_in uuid,
  active_invocations_in integer default null,
  metadata_in jsonb default null
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  r public.atax_workers;
  m jsonb := coalesce(metadata_in,'{}'::jsonb);
  next_max integer;
  next_weight numeric;
begin
  next_max := case
    when jsonb_typeof(m->'max_concurrency') = 'number'
      then greatest(1, least(1000, (m->>'max_concurrency')::integer))
    else null
  end;
  next_weight := case
    when jsonb_typeof(m->'dispatch_weight') = 'number'
      then greatest(0.001, least(1000, (m->>'dispatch_weight')::numeric))
    else null
  end;

  update public.atax_workers
  set last_heartbeat_at=now(),
      active_invocations=greatest(0, coalesce(active_invocations_in,active_invocations)),
      max_concurrency=coalesce(next_max,max_concurrency),
      dispatch_weight=coalesce(next_weight,dispatch_weight),
      metadata=case when metadata_in is null then metadata else metadata || m end,
      status=case when status='stale' then 'active' else status end,
      updated_at=now()
  where worker_id=worker_id_in and status <> 'disabled'
  returning * into r;

  if not found then raise exception 'Worker not found or disabled'; end if;
  return to_jsonb(r);
end $$;
