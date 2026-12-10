-- ATAX worker usage balancing.
-- Adds proportional least-used dispatch across active ATAX deployments.
-- Existing worker registration/trigger contracts remain intact; this migration
-- integrates atomic balanced selection and observed execution telemetry across
-- the canonical Work Trigger dispatch and claim paths without spawning agents.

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
-- bounded to react to fleet changes while avoiding a separate scheduler.
create or replace function public.atax_worker_usage_window_reset_v1(
  worker_id_in uuid,
  window_seconds_in integer default 86400
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  r public.atax_workers;
  window_seconds integer := greatest(coalesce(window_seconds_in, 86400), 300);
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

-- Hydrate runtime capacity (max_concurrency, dispatch_weight) during registration
-- as well as heartbeats. The database remains authoritative for dispatch.
create or replace function public.atax_worker_register_v1(
  app_url_in text,
  metadata_in jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  canonical_url text;
  m jsonb := coalesce(metadata_in, '{}'::jsonb);
  next_max integer;
  next_weight numeric;
  r public.atax_workers;
begin
  canonical_url := public.atax_canonicalize_app_url_v1(app_url_in);

  next_max := case
    when jsonb_typeof(m->'max_concurrency') = 'number'
      then greatest(1, least(1000, floor((m->>'max_concurrency')::numeric)::integer))
    else null
  end;
  next_weight := case
    when jsonb_typeof(m->'dispatch_weight') = 'number'
      then greatest(0.001, least(1000, (m->>'dispatch_weight')::numeric))
    else null
  end;

  insert into public.atax_workers(
    app_url,
    metadata,
    status,
    max_concurrency,
    dispatch_weight,
    last_heartbeat_at,
    updated_at
  )
  values (
    canonical_url,
    m,
    'active',
    coalesce(next_max, 1),
    coalesce(next_weight, 1),
    now(),
    now()
  )
  on conflict (app_url) do update set
    status = case
      when atax_workers.status in ('disabled', 'draining') then atax_workers.status
      else 'active'
    end,
    max_concurrency = coalesce(next_max, atax_workers.max_concurrency),
    dispatch_weight = coalesce(next_weight, atax_workers.dispatch_weight),
    last_heartbeat_at = now(),
    metadata = atax_workers.metadata || excluded.metadata,
    updated_at = now()
  returning * into r;

  return to_jsonb(r);
end $$;

-- Heartbeats may advertise runtime capacity without making capacity a client-side
-- scheduling decision. Draining and disabled states are preserved.
create or replace function public.atax_worker_heartbeat_v1(
  worker_id_in uuid,
  active_invocations_in integer default null,
  metadata_in jsonb default null
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  r public.atax_workers;
  m jsonb := coalesce(metadata_in, '{}'::jsonb);
  next_max integer;
  next_weight numeric;
begin
  next_max := case
    when jsonb_typeof(m->'max_concurrency') = 'number'
      then greatest(1, least(1000, floor((m->>'max_concurrency')::numeric)::integer))
    else null
  end;
  next_weight := case
    when jsonb_typeof(m->'dispatch_weight') = 'number'
      then greatest(0.001, least(1000, (m->>'dispatch_weight')::numeric))
    else null
  end;

  update public.atax_workers
  set last_heartbeat_at = now(),
      active_invocations = greatest(0, coalesce(active_invocations_in, active_invocations)),
      max_concurrency = coalesce(next_max, max_concurrency),
      dispatch_weight = coalesce(next_weight, dispatch_weight),
      metadata = case when metadata_in is null then metadata else metadata || m end,
      status = case when status = 'stale' then 'active' else status end,
      updated_at = now()
  where worker_id = worker_id_in
    and status <> 'disabled'
  returning * into r;

  if not found then
    raise exception 'Worker not found or disabled';
  end if;
  return to_jsonb(r);
end $$;

-- Eligible worker list ordered by balanced capacity/usage score.
-- Default stale threshold aligns with the 5-hour (18000s) heartbeat cadence.
create or replace function public.atax_worker_eligible_list_v1(
  stale_after_seconds_in integer default 18000
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  stale_secs integer := greatest(coalesce(stale_after_seconds_in, 18000), 15);
begin
  update public.atax_workers
  set status = 'stale',
      updated_at = now()
  where status = 'active'
    and last_heartbeat_at <= now() - make_interval(secs => stale_secs);

  return coalesce(
    (
      select jsonb_agg(
        to_jsonb(w)
        order by
          (
            (greatest(w.usage_window_invocations::numeric, w.usage_window_units) + w.active_invocations::numeric)
            / greatest(w.dispatch_weight, 0.001)
            / greatest(w.max_concurrency, 1)
          ) asc,
          w.last_assignment_at asc nulls first,
          w.last_used_at asc nulls first,
          w.worker_id asc
      )
      from public.atax_workers w
      where w.status = 'active'
        and w.last_heartbeat_at > now() - make_interval(secs => stale_secs)
        and w.active_invocations < w.max_concurrency
    ),
    '[]'::jsonb
  );
end $$;

-- Atomic fleet-aware trigger claim.
-- Score = normalized rolling usage (invocations/units) + active concurrency,
-- divided by (dispatch_weight * max_concurrency). Lower is better.
-- dispatch_weight and max_concurrency let stronger workers absorb proportionally
-- more work without allowing any worker to become a permanent hotspot.
create or replace function public.atax_work_trigger_claim_balanced_v1(
  trigger_id_in uuid default null,
  preferred_region_in text default null,
  required_capabilities_in jsonb default '[]'::jsonb,
  stale_after_seconds_in integer default 18000
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  t public.atax_work_triggers;
  w public.atax_workers;
  stale_secs integer := greatest(coalesce(stale_after_seconds_in, 18000), 15);
  effective_region text;
  effective_caps_json jsonb;
  required_caps text[];
  worker_score numeric;
begin
  -- Mark stale workers first so they are excluded from balanced arbitration.
  update public.atax_workers
  set status = 'stale',
      updated_at = now()
  where status = 'active'
    and last_heartbeat_at <= now() - make_interval(secs => stale_secs);

  if trigger_id_in is not null then
    select * into t
    from public.atax_work_triggers
    where trigger_id = trigger_id_in
      and status = 'queued'
      and (expires_at is null or expires_at > now())
      and (target_worker_id is null or dispatch_requested_at is null or dispatch_requested_at < now() - interval '60 seconds')
    for update skip locked;
  else
    select * into t
    from public.atax_work_triggers
    where status = 'queued'
      and (expires_at is null or expires_at > now())
      and (target_worker_id is null or dispatch_requested_at is null or dispatch_requested_at < now() - interval '60 seconds')
    order by priority desc, created_at asc
    for update skip locked
    limit 1;
  end if;

  if t.trigger_id is null then
    return jsonb_build_object('claimed', false, 'reason', 'trigger_unavailable');
  end if;

  effective_region := nullif(trim(coalesce(
    preferred_region_in,
    t.metadata->>'preferred_region',
    t.payload->>'preferredRegion',
    ''
  )), '');

  effective_caps_json := case
    when required_capabilities_in is not null
      and jsonb_typeof(required_capabilities_in) = 'array'
      and jsonb_array_length(required_capabilities_in) > 0
      then required_capabilities_in
    when jsonb_typeof(t.metadata->'required_capabilities') = 'array'
      then t.metadata->'required_capabilities'
    when jsonb_typeof(t.payload->'requiredCapabilities') = 'array'
      then t.payload->'requiredCapabilities'
    else '[]'::jsonb
  end;

  required_caps := coalesce(
    array(select jsonb_array_elements_text(effective_caps_json)),
    '{}'::text[]
  );

  -- Reset expired 24-hour usage windows lazily before scoring.
  update public.atax_workers
  set usage_window_started_at = now(),
      usage_window_invocations = 0,
      usage_window_units = 0,
      updated_at = now()
  where usage_window_started_at < now() - interval '24 hours'
    and status in ('active', 'draining');

  select candidate.* into w
  from public.atax_workers candidate
  where candidate.status = 'active'
    and candidate.last_heartbeat_at > now() - make_interval(secs => stale_secs)
    and candidate.active_invocations < candidate.max_concurrency
    and (
      effective_region is null
      or coalesce(candidate.metadata->>'region', '') = effective_region
    )
    and (
      cardinality(required_caps) = 0
      or (
        candidate.metadata ? 'capabilities'
        and jsonb_typeof(candidate.metadata->'capabilities') = 'array'
        and (
          select count(*)
          from unnest(required_caps) req
          where candidate.metadata->'capabilities' ? req
        ) = cardinality(required_caps)
      )
    )
  order by
    (
      (greatest(candidate.usage_window_invocations::numeric, candidate.usage_window_units) + candidate.active_invocations::numeric)
      / greatest(candidate.dispatch_weight, 0.001)
      / greatest(candidate.max_concurrency, 1)
    ) asc,
    candidate.last_assignment_at asc nulls first,
    candidate.last_used_at asc nulls first,
    candidate.worker_id asc
  limit 1
  for update skip locked;

  if w.worker_id is null then
    return jsonb_build_object('claimed', false, 'reason', 'no_eligible_worker');
  end if;

  update public.atax_work_triggers
  set status = 'claimed',
      target_worker_id = w.worker_id,
      claimed_worker_id = w.worker_id,
      dispatch_token = null,
      claimed_at = now(),
      attempt_count = attempt_count + 1,
      updated_at = now()
  where trigger_id = t.trigger_id
    and status = 'queued'
  returning * into t;

  if t.trigger_id is null then
    return jsonb_build_object('claimed', false, 'reason', 'trigger_race_lost');
  end if;

  insert into public.atax_work_trigger_attempts(
    trigger_id, worker_id, attempt_number, status, started_at
  ) values (t.trigger_id, w.worker_id, t.attempt_count, 'claimed', now());

  update public.atax_workers
  set active_invocations = active_invocations + 1,
      invocation_count = invocation_count + 1,
      usage_window_invocations = usage_window_invocations + 1,
      last_used_at = now(),
      last_assignment_at = now(),
      updated_at = now()
  where worker_id = w.worker_id
  returning * into w;

  worker_score :=
    (greatest(w.usage_window_invocations::numeric, w.usage_window_units) + w.active_invocations::numeric)
    / greatest(w.dispatch_weight, 0.001)
    / greatest(w.max_concurrency, 1);

  return jsonb_build_object(
    'claimed', true,
    'trigger', to_jsonb(t),
    'worker', to_jsonb(w),
    'worker_score', worker_score,
    'balancing_window_seconds', 86400
  );
end $$;

-- Upgrade centralized backend dispatcher to use the same capacity-aware balanced
-- selection, region/capability filtering, and rolling usage window normalization.
create or replace function public.atax_work_trigger_dispatch_one_v1()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.atax_work_triggers;
  w public.atax_workers;
  token text;
  request_id bigint := null;
  http_post_available boolean := false;
  effective_region text;
  effective_caps_json jsonb;
  required_caps text[];
  worker_score numeric;
begin
  update public.atax_workers
  set status = 'stale', updated_at = now()
  where status = 'active'
    and last_heartbeat_at <= now() - interval '5 hours';

  -- Reset expired 24-hour usage windows lazily before scoring.
  update public.atax_workers
  set usage_window_started_at = now(),
      usage_window_invocations = 0,
      usage_window_units = 0,
      updated_at = now()
  where usage_window_started_at < now() - interval '24 hours'
    and status in ('active', 'draining');

  select * into t
  from public.atax_work_triggers
  where status = 'queued'
    and (expires_at is null or expires_at > now())
    and (target_worker_id is null or dispatch_requested_at < now() - interval '60 seconds')
  order by priority desc, created_at asc
  for update skip locked
  limit 1;

  if not found then
    return jsonb_build_object('dispatched', false, 'reason', 'no_queued_trigger');
  end if;

  effective_region := nullif(trim(coalesce(
    t.metadata->>'preferred_region',
    t.payload->>'preferredRegion',
    ''
  )), '');

  effective_caps_json := case
    when jsonb_typeof(t.metadata->'required_capabilities') = 'array'
      then t.metadata->'required_capabilities'
    when jsonb_typeof(t.payload->'requiredCapabilities') = 'array'
      then t.payload->'requiredCapabilities'
    else '[]'::jsonb
  end;

  required_caps := coalesce(
    array(select jsonb_array_elements_text(effective_caps_json)),
    '{}'::text[]
  );

  select candidate.* into w
  from public.atax_workers candidate
  where candidate.status = 'active'
    and candidate.last_heartbeat_at > now() - interval '5 hours'
    and candidate.active_invocations < candidate.max_concurrency
    and (
      effective_region is null
      or coalesce(candidate.metadata->>'region', '') = effective_region
    )
    and (
      cardinality(required_caps) = 0
      or (
        candidate.metadata ? 'capabilities'
        and jsonb_typeof(candidate.metadata->'capabilities') = 'array'
        and (
          select count(*)
          from unnest(required_caps) req
          where candidate.metadata->'capabilities' ? req
        ) = cardinality(required_caps)
      )
    )
  order by
    (
      (greatest(candidate.usage_window_invocations::numeric, candidate.usage_window_units) + candidate.active_invocations::numeric)
      / greatest(candidate.dispatch_weight, 0.001)
      / greatest(candidate.max_concurrency, 1)
    ) asc,
    candidate.last_assignment_at asc nulls first,
    candidate.last_used_at asc nulls first,
    candidate.worker_id asc
  for update skip locked
  limit 1;

  if not found then
    return jsonb_build_object('dispatched', false, 'reason', 'no_eligible_worker');
  end if;

  token := gen_random_uuid()::text;

  update public.atax_work_triggers
  set target_worker_id = w.worker_id,
      dispatch_token = token,
      dispatch_requested_at = now(),
      updated_at = now()
  where trigger_id = t.trigger_id;

  update public.atax_workers
  set last_used_at = now(),
      last_assignment_at = now(),
      updated_at = now()
  where worker_id = w.worker_id
  returning * into w;

  worker_score :=
    (greatest(w.usage_window_invocations::numeric, w.usage_window_units) + w.active_invocations::numeric)
    / greatest(w.dispatch_weight, 0.001)
    / greatest(w.max_concurrency, 1);

  http_post_available := to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is not null;
  if http_post_available then
    begin
      execute 'select net.http_post(url => $1, headers => $2, body => $3)'
        into request_id
        using rtrim(w.app_url, '/') || '/internal/atax/work-trigger',
              '{"content-type":"application/json"}'::jsonb,
              jsonb_build_object('trigger_id', t.trigger_id, 'dispatch_token', token);
    exception when others then
      request_id := null;
    end;
  end if;

  return jsonb_build_object(
    'dispatched', true,
    'trigger_id', t.trigger_id,
    'worker_id', w.worker_id,
    'dispatch_token', token,
    'worker_score', worker_score,
    'balancing_window_seconds', 86400,
    'request_id', request_id,
    'http_post_available', http_post_available
  );
end $$;

-- Enforce capacity limits, 5-hour freshness, single-use dispatch token fencing,
-- and rolling usage accounting when a dispatched worker claims its trigger.
create or replace function public.atax_work_trigger_claim_dispatch_v1(
  trigger_id_in uuid,
  worker_id_in uuid,
  dispatch_token_in text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.atax_work_triggers;
  w public.atax_workers;
begin
  if nullif(trim(coalesce(dispatch_token_in, '')), '') is null then
    return jsonb_build_object('claimed', false, 'reason', 'missing_dispatch_token');
  end if;

  -- Lazily reset expired 24-hour window on the claiming worker.
  update public.atax_workers
  set usage_window_started_at = now(),
      usage_window_invocations = 0,
      usage_window_units = 0,
      updated_at = now()
  where worker_id = worker_id_in
    and usage_window_started_at < now() - interval '24 hours';

  update public.atax_work_triggers t
  set status = 'claimed',
      claimed_worker_id = worker_id_in,
      claimed_at = now(),
      attempt_count = t.attempt_count + 1,
      dispatch_token = null,
      updated_at = now()
  where t.trigger_id = trigger_id_in
    and t.status = 'queued'
    and t.target_worker_id = worker_id_in
    and t.dispatch_token is not null
    and t.dispatch_token = dispatch_token_in
    and t.dispatch_requested_at is not null
    and t.dispatch_requested_at > now() - interval '60 seconds'
    and (t.expires_at is null or t.expires_at > now())
    and exists (
      select 1 from public.atax_workers w_chk
      where w_chk.worker_id = worker_id_in
        and w_chk.status = 'active'
        and w_chk.last_heartbeat_at > now() - interval '5 hours'
        and w_chk.active_invocations < w_chk.max_concurrency
    )
  returning * into r;

  if not found then
    return jsonb_build_object('claimed', false, 'reason', 'trigger_or_worker_not_eligible');
  end if;

  insert into public.atax_work_trigger_attempts(trigger_id, worker_id, attempt_number, status, started_at)
  values (r.trigger_id, worker_id_in, r.attempt_count, 'claimed', now());

  update public.atax_workers
  set active_invocations = active_invocations + 1,
      invocation_count = invocation_count + 1,
      usage_window_invocations = usage_window_invocations + 1,
      last_used_at = now(),
      last_assignment_at = now(),
      updated_at = now()
  where worker_id = worker_id_in
  returning * into w;

  return jsonb_build_object('claimed', true, 'trigger', to_jsonb(r), 'worker', to_jsonb(w));
end $$;

-- Record actual usage after execution. units are caller-defined normalized work
-- units; duration remains observed execution metadata so the allocator never
-- invents provider cost or quotas.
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
  units numeric := greatest(coalesce(usage_units_in, 1), 0);
  clean_duration bigint := case
    when duration_ms_in is not null and duration_ms_in >= 0 then duration_ms_in
    else null
  end;
  observed_patch jsonb;
begin
  observed_patch := coalesce(metadata_in, '{}'::jsonb) || jsonb_strip_nulls(
    jsonb_build_object(
      'last_usage_units', units,
      'last_duration_ms', clean_duration,
      'last_usage_recorded_at', now()
    )
  );

  update public.atax_workers
  set usage_window_units = usage_window_units + units,
      metadata = metadata || observed_patch || jsonb_build_object(
        'observed_executions',
        coalesce((metadata->>'observed_executions')::bigint, 0) + 1,
        'total_duration_ms',
        coalesce((metadata->>'total_duration_ms')::bigint, 0) + coalesce(clean_duration, 0)
      ),
      updated_at = now()
  where worker_id = worker_id_in
  returning * into r;

  if not found then
    raise exception 'Worker not found';
  end if;

  if trigger_id_in is not null then
    update public.atax_work_trigger_attempts
    set metadata = metadata || jsonb_strip_nulls(
      jsonb_build_object(
        'usage_units', units,
        'duration_ms', clean_duration
      )
    )
    where trigger_id = trigger_id_in
      and worker_id = worker_id_in
      and attempt_number = (
        select attempt_count from public.atax_work_triggers where trigger_id = trigger_id_in
      );
  end if;

  return to_jsonb(r);
end $$;

revoke all on function public.atax_worker_usage_window_reset_v1(uuid, integer) from public, anon, authenticated;
revoke all on function public.atax_work_trigger_claim_balanced_v1(uuid, text, jsonb, integer) from public, anon, authenticated;
revoke all on function public.atax_worker_usage_record_v1(uuid, uuid, numeric, bigint, jsonb) from public, anon, authenticated;
revoke all on function public.atax_worker_register_v1(text, jsonb) from public, anon, authenticated;
revoke all on function public.atax_worker_heartbeat_v1(uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.atax_worker_eligible_list_v1(integer) from public, anon, authenticated;
revoke all on function public.atax_work_trigger_dispatch_one_v1() from public, anon, authenticated;
revoke all on function public.atax_work_trigger_claim_dispatch_v1(uuid, uuid, text) from public, anon, authenticated;

grant execute on function public.atax_worker_usage_window_reset_v1(uuid, integer) to service_role;
grant execute on function public.atax_work_trigger_claim_balanced_v1(uuid, text, jsonb, integer) to service_role;
grant execute on function public.atax_worker_usage_record_v1(uuid, uuid, numeric, bigint, jsonb) to service_role;
grant execute on function public.atax_worker_register_v1(text, jsonb) to service_role;
grant execute on function public.atax_worker_heartbeat_v1(uuid, integer, jsonb) to service_role;
grant execute on function public.atax_worker_eligible_list_v1(integer) to service_role;
grant execute on function public.atax_work_trigger_dispatch_one_v1() to service_role;
grant execute on function public.atax_work_trigger_claim_dispatch_v1(uuid, uuid, text) to service_role;
