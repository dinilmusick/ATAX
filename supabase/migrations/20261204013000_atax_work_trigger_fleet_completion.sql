-- ATAX Work Trigger + AI Inference Fleet Completion
-- Enforces APP_URL canonicalization/anti-SSRF, dispatch token expiration & replay prevention,
-- claimed->running transition, safety_fraction (~0.70) enforcement, dynamic multi-account trickle,
-- idempotent reservation & invocation reconciliation, and routine freshness/self-improvement scheduling.

alter table public.atax_work_triggers
  add column if not exists capacity_reserved boolean not null default false,
  add column if not exists capacity_released boolean not null default false;

create index if not exists atax_work_triggers_dispatch_pending_idx
  on public.atax_work_triggers(status, dispatch_requested_at)
  where status = 'queued';

create index if not exists atax_work_triggers_expiry_idx
  on public.atax_work_triggers(status, expires_at)
  where expires_at is not null;

create or replace function public.atax_canonicalize_app_url_v1(app_url_in text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  raw text := trim(coalesce(app_url_in, ''));
  rest text;
  authority text;
  host_part text;
  path_part text;
begin
  if raw = '' then
    raise exception 'APP_URL is required';
  end if;
  if raw ~ '[[:space:]?#]' then
    raise exception 'APP_URL must not contain whitespace, query strings, or fragments';
  end if;
  if lower(left(raw, 8)) <> 'https://' then
    raise exception 'APP_URL must use https://';
  end if;

  rest := substring(raw from 9);
  if split_part(rest, '/', 1) like '%@%' then
    raise exception 'APP_URL must not contain userinfo credentials';
  end if;

  authority := lower(split_part(rest, '/', 1));
  if authority = '' then
    raise exception 'APP_URL must include a valid host';
  end if;

  -- Strip optional port for host validation (supports IPv4/domain; reject IPv6 loopback/private)
  if authority like '[%' then
    raise exception 'APP_URL must use a public HTTPS hostname';
  end if;
  host_part := split_part(authority, ':', 1);

  if host_part in ('localhost', '0.0.0.0')
     or host_part like '127.%'
     or host_part like '10.%'
     or host_part like '192.168.%'
     or host_part like '169.254.%'
     or host_part ~ '^172\.(1[6-9]|2[0-9]|3[0-1])\.'
     or host_part like '%.local'
     or host_part like '%.internal'
     or host_part like '%.localhost'
  then
    raise exception 'APP_URL must not target private or loopback networks';
  end if;

  if position('/' in rest) > 0 then
    path_part := rtrim(substring(rest from position('/' in rest)), '/');
  else
    path_part := '';
  end if;

  return 'https://' || authority || path_part;
end;
$$;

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
  r public.atax_workers;
begin
  canonical_url := public.atax_canonicalize_app_url_v1(app_url_in);

  insert into public.atax_workers(app_url, metadata, status, last_heartbeat_at, updated_at)
  values (canonical_url, coalesce(metadata_in, '{}'::jsonb), 'active', now(), now())
  on conflict (app_url) do update set
    status = case when atax_workers.status = 'disabled' then 'disabled' else 'active' end,
    last_heartbeat_at = now(),
    metadata = atax_workers.metadata || excluded.metadata,
    updated_at = now()
  returning * into r;

  return to_jsonb(r);
end;
$$;

create or replace function public.atax_worker_set_status_v1(
  worker_id_in uuid,
  status_in text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.atax_workers;
begin
  if status_in not in ('active', 'draining', 'disabled', 'stale') then
    raise exception 'Invalid worker status: %', status_in;
  end if;

  update public.atax_workers
  set status = status_in,
      last_heartbeat_at = case when status_in = 'active' then now() else last_heartbeat_at end,
      updated_at = now()
  where worker_id = worker_id_in
  returning * into r;

  if not found then
    raise exception 'Worker not found';
  end if;

  return to_jsonb(r);
end;
$$;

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
begin
  update public.atax_workers
  set status = 'stale', updated_at = now()
  where status = 'active'
    and last_heartbeat_at <= now() - interval '90 seconds';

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

  select * into w
  from public.atax_workers
  where status = 'active'
    and last_heartbeat_at > now() - interval '90 seconds'
  order by active_invocations asc, last_used_at asc nulls first, worker_id asc
  for update
  limit 1;

  if not found then
    return jsonb_build_object('dispatched', false, 'reason', 'no_active_worker');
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
      updated_at = now()
  where worker_id = w.worker_id;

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
    'request_id', request_id,
    'http_post_available', http_post_available
  );
end;
$$;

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
begin
  if nullif(trim(coalesce(dispatch_token_in, '')), '') is null then
    return jsonb_build_object('claimed', false, 'reason', 'missing_dispatch_token');
  end if;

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
      select 1 from public.atax_workers w
      where w.worker_id = worker_id_in
        and w.status = 'active'
        and w.last_heartbeat_at > now() - interval '90 seconds'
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
      last_used_at = now(),
      updated_at = now()
  where worker_id = worker_id_in;

  return jsonb_build_object('claimed', true, 'trigger', to_jsonb(r));
end;
$$;

create or replace function public.atax_work_trigger_start_v1(
  trigger_id_in uuid,
  worker_id_in uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.atax_work_triggers;
begin
  update public.atax_work_triggers
  set status = 'running',
      started_at = coalesce(started_at, now()),
      updated_at = now()
  where trigger_id = trigger_id_in
    and claimed_worker_id = worker_id_in
    and status = 'claimed'
  returning * into r;

  if not found then
    raise exception 'Trigger is not claimed by worker';
  end if;

  update public.atax_work_trigger_attempts
  set status = 'running',
      started_at = coalesce(started_at, now())
  where trigger_id = trigger_id_in
    and worker_id = worker_id_in
    and attempt_number = r.attempt_count;

  return to_jsonb(r);
end;
$$;

create or replace function public.atax_release_trigger_capacity_v1(trigger_id_in uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.atax_work_triggers;
  p text;
  a text;
  m text;
begin
  select * into t
  from public.atax_work_triggers
  where trigger_id = trigger_id_in
  for update;

  if not found or not t.capacity_reserved or t.capacity_released then
    return false;
  end if;

  p := lower(trim(coalesce(t.payload->>'providerId', '')));
  a := upper(trim(coalesce(t.payload->>'accountAlias', '')));
  m := trim(coalesce(t.payload->>'modelId', ''));

  if p <> '' and a <> '' and m <> '' then
    update public.atax_inference_capacity
    set reserved_calls = greatest(reserved_calls - 1, 0),
        updated_at = now()
    where provider_id = p and account_alias = a and model_id = m;
  end if;

  update public.atax_work_triggers
  set capacity_released = true,
      updated_at = now()
  where trigger_id = trigger_id_in;

  return true;
end;
$$;

create or replace function public.atax_work_trigger_finish_v1(
  trigger_id_in uuid,
  worker_id_in uuid,
  success_in boolean,
  error_in jsonb default null,
  metadata_in jsonb default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.atax_work_triggers;
begin
  update public.atax_work_triggers
  set status = case when success_in then 'completed' else 'failed' end,
      completed_at = now(),
      updated_at = now(),
      metadata = metadata || coalesce(metadata_in, '{}'::jsonb)
  where trigger_id = trigger_id_in
    and claimed_worker_id = worker_id_in
    and status in ('claimed', 'running')
  returning * into r;

  if not found then
    raise exception 'Trigger is not owned by worker or is not running';
  end if;

  update public.atax_work_trigger_attempts
  set status = case when success_in then 'completed' else 'failed' end,
      finished_at = now(),
      error = error_in,
      metadata = coalesce(metadata_in, metadata)
  where trigger_id = trigger_id_in
    and worker_id = worker_id_in
    and attempt_number = r.attempt_count;

  update public.atax_workers
  set active_invocations = greatest(active_invocations - 1, 0),
      updated_at = now()
  where worker_id = worker_id_in;

  perform public.atax_release_trigger_capacity_v1(trigger_id_in);

  return to_jsonb(r);
end;
$$;

create or replace function public.atax_inference_capacity_observe_v1(
  provider_id_in text,
  account_alias_in text,
  model_id_in text,
  success_in boolean,
  http_status_in integer default null,
  rate_limited_in boolean default false,
  input_tokens_in integer default null,
  output_tokens_in integer default null,
  remaining_requests_in bigint default null,
  remaining_tokens_in bigint default null,
  reset_at_in timestamptz default null,
  trigger_id_in uuid default null,
  worker_id_in uuid default null,
  metadata_in jsonb default '{}'
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.atax_inference_capacity;
  avg_calls numeric;
  should_release boolean := false;
  t public.atax_work_triggers;
begin
  insert into public.atax_inference_capacity(provider_id, account_alias, model_id)
  values (lower(provider_id_in), upper(account_alias_in), model_id_in)
  on conflict (provider_id, account_alias, model_id) do nothing;

  insert into public.atax_inference_usage_events(
    provider_id, account_alias, model_id, success, http_status, rate_limited,
    input_tokens, output_tokens, observed_remaining_requests, observed_remaining_tokens,
    reset_at, trigger_id, worker_id, metadata
  ) values (
    lower(provider_id_in), upper(account_alias_in), model_id_in, success_in,
    http_status_in, rate_limited_in, input_tokens_in, output_tokens_in,
    remaining_requests_in, remaining_tokens_in, reset_at_in,
    trigger_id_in, worker_id_in, coalesce(metadata_in, '{}')
  );

  if trigger_id_in is not null then
    select * into t from public.atax_work_triggers where trigger_id = trigger_id_in for update;
    if found and t.capacity_reserved and not t.capacity_released then
      should_release := true;
      update public.atax_work_triggers set capacity_released = true, updated_at = now()
      where trigger_id = trigger_id_in;
    end if;
  end if;

  select * into r
  from public.atax_inference_capacity
  where provider_id = lower(provider_id_in)
    and account_alias = upper(account_alias_in)
    and model_id = model_id_in
  for update;

  avg_calls := coalesce((
    select avg(n) from (
      select occurred_at::date, count(*) n
      from public.atax_inference_usage_events u
      where u.provider_id = r.provider_id
        and u.account_alias = r.account_alias
        and u.model_id = r.model_id
        and u.success
      group by 1 order by 1 desc limit 14
    ) x
  ), 0);

  update public.atax_inference_capacity
  set reserved_calls = case when should_release then greatest(reserved_calls - 1, 0) else reserved_calls end,
      completed_calls = completed_calls + case when success_in then 1 else 0 end,
      failed_calls = failed_calls + case when success_in then 0 else 1 end,
      observed_remaining_calls = coalesce(remaining_requests_in, observed_remaining_calls),
      reset_at = coalesce(reset_at_in, reset_at),
      average_calls_per_day = avg_calls,
      last_observed_at = now(),
      updated_at = now()
  where provider_id = r.provider_id
    and account_alias = r.account_alias
    and model_id = r.model_id
  returning * into r;

  return to_jsonb(r);
end;
$$;

create or replace function public.atax_work_trigger_reconcile_v1()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  stale_workers integer := 0;
  cleared_dispatches integer := 0;
  expired_queued integer := 0;
  abandoned_running integer := 0;
  rec record;
begin
  update public.atax_workers
  set status = 'stale', updated_at = now()
  where status = 'active'
    and last_heartbeat_at <= now() - interval '90 seconds';
  get diagnostics stale_workers = row_count;

  update public.atax_work_triggers
  set target_worker_id = null,
      dispatch_token = null,
      dispatch_requested_at = null,
      updated_at = now()
  where status = 'queued'
    and target_worker_id is not null
    and dispatch_requested_at < now() - interval '60 seconds';
  get diagnostics cleared_dispatches = row_count;

  for rec in
    select trigger_id
    from public.atax_work_triggers
    where status = 'queued'
      and expires_at is not null
      and expires_at <= now()
    for update skip locked
  loop
    update public.atax_work_triggers
    set status = 'expired',
        target_worker_id = null,
        dispatch_token = null,
        completed_at = now(),
        updated_at = now(),
        metadata = metadata || jsonb_build_object('reason', 'trigger_expired')
    where trigger_id = rec.trigger_id;

    perform public.atax_release_trigger_capacity_v1(rec.trigger_id);
    perform public.atax_model_routing_evidence_finalize_v1(
      rec.trigger_id, false, null, null,
      jsonb_build_object('reconciled', true, 'reason', 'trigger_expired')
    );
    expired_queued := expired_queued + 1;
  end loop;

  for rec in
    select trigger_id, claimed_worker_id, attempt_count
    from public.atax_work_triggers
    where status in ('claimed', 'running')
      and coalesce(started_at, claimed_at) < now() - interval '15 minutes'
    for update skip locked
  loop
    update public.atax_work_triggers
    set status = 'failed',
        completed_at = now(),
        updated_at = now(),
        metadata = metadata || jsonb_build_object('reason', 'execution_timeout')
    where trigger_id = rec.trigger_id;

    update public.atax_work_trigger_attempts
    set status = 'expired',
        finished_at = now(),
        error = jsonb_build_object('reason', 'execution_timeout')
    where trigger_id = rec.trigger_id
      and attempt_number = rec.attempt_count
      and status in ('claimed', 'running');

    if rec.claimed_worker_id is not null then
      update public.atax_workers
      set active_invocations = greatest(active_invocations - 1, 0),
          updated_at = now()
      where worker_id = rec.claimed_worker_id;
    end if;

    perform public.atax_release_trigger_capacity_v1(rec.trigger_id);
    perform public.atax_model_routing_evidence_finalize_v1(
      rec.trigger_id, false, null, null,
      jsonb_build_object('reconciled', true, 'reason', 'execution_timeout')
    );
    abandoned_running := abandoned_running + 1;
  end loop;

  return jsonb_build_object(
    'reconciled', abandoned_running + expired_queued,
    'stale_workers', stale_workers,
    'cleared_dispatches', cleared_dispatches,
    'expired_queued', expired_queued,
    'abandoned_running', abandoned_running
  );
end;
$$;

create or replace function public.atax_agent_attach_socket_v1(
  agent_id_in uuid,
  socket_type_in text,
  socket_id_in text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.atax_agent_instances;
  w public.atax_work_sockets;
  minimum numeric;
  tolerance numeric;
begin
  select * into a
  from public.atax_agent_instances
  where agent_id = agent_id_in
    and status in ('hydrated', 'opportunity')
    and (expires_at is null or expires_at > now());
  if not found then
    raise exception 'Agent instance not hydrated or expired';
  end if;

  select * into w
  from public.atax_work_sockets
  where socket_type = socket_type_in
    and socket_id = socket_id_in
    and status in ('ready', 'queued');
  if not found then
    raise exception 'WorkSocket not available';
  end if;

  minimum := coalesce((w.intelligence_requirement->>'minimum')::numeric, 0);
  tolerance := coalesce((w.intelligence_requirement->>'tolerance')::numeric, 10);

  if coalesce(a.intelligence_score, 0) < minimum
     or (coalesce(a.intelligence_score, 0) - minimum) > tolerance
  then
    raise exception 'Agent intelligence score is outside WorkSocket tolerance';
  end if;

  update public.atax_agent_instances
  set status = 'attached',
      socket_type = w.socket_type,
      socket_id = w.socket_id,
      attached_at = now(),
      updated_at = now(),
      metadata = metadata || jsonb_build_object('routing', 'exact-socket', 'socket_score', minimum, 'tolerance', tolerance)
  where agent_id = agent_id_in
  returning * into a;

  return to_jsonb(a);
end;
$$;

create or replace function public.atax_work_trigger_trickle_v1(limit_in integer default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s record;
  c record;
  req jsonb;
  tolerance numeric;
  score numeric;
  caps text[];
  max_cost numeric;
  created uuid;
  n integer := 0;
  active_accounts integer := 0;
  active_workers integer := 0;
  queued_backlog integer := 0;
  effective_limit integer := 4;
begin
  update public.atax_inference_capacity
  set reserved_calls = 0,
      completed_calls = 0,
      failed_calls = 0,
      observed_remaining_calls = null,
      reset_at = null,
      updated_at = now()
  where reset_at is not null and reset_at <= now();

  select count(distinct (provider_id, account_alias)) into active_accounts
  from public.atax_inference_capacity cap
  where cap.enabled
    and (cap.reset_at is null or cap.reset_at > now())
    and (
      case
        when cap.observed_remaining_calls is not null then
          case
            when cap.quota_total > 0 then least(
              cap.observed_remaining_calls - cap.reserved_calls - greatest(0, cap.quota_total - floor(cap.quota_total * cap.safety_fraction)),
              floor(cap.quota_total * cap.safety_fraction) - cap.reserved_calls - cap.completed_calls
            )
            else floor(cap.observed_remaining_calls * cap.safety_fraction) - cap.reserved_calls
          end
        else floor(cap.quota_total * cap.safety_fraction) - cap.reserved_calls - cap.completed_calls
      end
    ) > 0;

  select count(*) into active_workers
  from public.atax_workers
  where status = 'active'
    and last_heartbeat_at > now() - interval '90 seconds';

  select count(*) into queued_backlog
  from public.atax_work_triggers
  where status = 'queued';

  if limit_in is not null then
    effective_limit := least(greatest(limit_in, 1), 50);
  else
    effective_limit := least(50, greatest(4, active_accounts * 2, active_workers * 4));
  end if;

  if queued_backlog >= greatest(20, active_accounts * 6) then
    return jsonb_build_object('created', 0, 'reason', 'backlog_saturated', 'queued_backlog', queued_backlog, 'active_accounts', active_accounts);
  end if;

  for s in
    select *
    from public.atax_work_sockets
    where status in ('ready', 'queued')
      and (deadline_at is null or deadline_at > now())
    order by
      case when deadline_at is null then 1 else 0 end,
      deadline_at asc nulls last,
      updated_at asc
    limit effective_limit
  loop
    req := coalesce(s.intelligence_requirement, '{}');
    score := coalesce((req->>'minimum')::numeric, 0);
    tolerance := coalesce((req->>'tolerance')::numeric, 10);
    caps := array(select jsonb_array_elements_text(coalesce(req->'requiredCapabilities', req->'required_capabilities', '[]'::jsonb)));
    max_cost := coalesce((req->>'maxCostPerCall')::numeric, coalesce((req->>'max_cost_per_call')::numeric, 1e9));

    select cap.*, m.intelligence_score as model_intelligence_score
    into c
    from public.atax_inference_capacity cap
    join public.atax_intelligence_models m on m.model_id = cap.model_id
    where cap.enabled
      and m.enabled
      and (cap.reset_at is null or cap.reset_at > now())
      and (
        case
          when cap.observed_remaining_calls is not null then
            case
              when cap.quota_total > 0 then least(
                cap.observed_remaining_calls - cap.reserved_calls - greatest(0, cap.quota_total - floor(cap.quota_total * cap.safety_fraction)),
                floor(cap.quota_total * cap.safety_fraction) - cap.reserved_calls - cap.completed_calls
              )
              else floor(cap.observed_remaining_calls * cap.safety_fraction) - cap.reserved_calls
            end
          else floor(cap.quota_total * cap.safety_fraction) - cap.reserved_calls - cap.completed_calls
        end
      ) > 0
      and m.intelligence_score >= score
      and (m.intelligence_score - score) <= tolerance
      and (cardinality(caps) = 0 or m.capabilities @> caps)
      and cap.estimated_cost_per_call <= max_cost
    order by
      (m.intelligence_score - score) asc,
      cap.estimated_cost_per_call asc,
      (cap.average_calls_per_day + cap.reserved_calls) asc,
      cap.updated_at asc
    for update of cap skip locked
    limit 1;

    if not found then
      continue;
    end if;

    update public.atax_inference_capacity
    set reserved_calls = reserved_calls + 1,
        updated_at = now()
    where provider_id = c.provider_id
      and account_alias = c.account_alias
      and model_id = c.model_id;

    insert into public.atax_work_triggers(
      trigger_type, payload, priority, work_socket_type, work_socket_id,
      capacity_reserved, capacity_released, metadata
    ) values (
      'inference.execute',
      jsonb_build_object(
        'providerId', c.provider_id,
        'accountAlias', c.account_alias,
        'modelId', c.model_id,
        'socketType', s.socket_type,
        'socketId', s.socket_id,
        'intelligenceScore', c.model_intelligence_score,
        'allowPaid', c.estimated_cost_per_call > 0
      ),
      coalesce((s.metadata->>'priority')::numeric, 0),
      s.socket_type,
      s.socket_id,
      true,
      false,
      jsonb_build_object(
        'routing', 'intelligence-tolerance',
        'tolerance', tolerance,
        'socket_score', score,
        'model_score', c.model_intelligence_score,
        'score_delta', c.model_intelligence_score - score,
        'safety_fraction', c.safety_fraction
      )
    ) returning trigger_id into created;

    insert into public.atax_model_routing_evidence(
      trigger_id, socket_type, socket_id, provider_id, account_alias, model_id,
      socket_score, model_score, tolerance, score_delta, metadata
    ) values (
      created, s.socket_type, s.socket_id, c.provider_id, c.account_alias, c.model_id,
      score, c.model_intelligence_score, tolerance, c.model_intelligence_score - score,
      jsonb_build_object('reserved', true, 'safety_fraction', c.safety_fraction)
    );

    n := n + 1;
  end loop;

  return jsonb_build_object(
    'created', n,
    'effective_limit', effective_limit,
    'active_accounts', active_accounts,
    'active_workers', active_workers
  );
end;
$$;

create or replace function public.atax_work_trigger_schedule_maintenance_v1()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  recent_exists boolean := false;
  c record;
  created uuid;
begin
  select exists(
    select 1 from public.atax_work_triggers
    where trigger_type = 'inference.catalog_refresh'
      and created_at > now() - interval '6 hours'
  ) into recent_exists;

  if recent_exists then
    return jsonb_build_object('scheduled', false, 'reason', 'freshness_check_recent');
  end if;

  select cap.*, m.intelligence_score as model_intelligence_score
  into c
  from public.atax_inference_capacity cap
  join public.atax_intelligence_models m on m.model_id = cap.model_id
  where cap.enabled
    and m.enabled
    and cap.estimated_cost_per_call = 0
    and (cap.reset_at is null or cap.reset_at > now())
    and floor(cap.quota_total * cap.safety_fraction) - cap.reserved_calls - cap.completed_calls > 0
  order by (cap.average_calls_per_day + cap.reserved_calls) asc, m.intelligence_score desc
  for update of cap skip locked
  limit 1;

  if not found then
    return jsonb_build_object('scheduled', false, 'reason', 'no_free_capacity');
  end if;

  update public.atax_inference_capacity
  set reserved_calls = reserved_calls + 1,
      updated_at = now()
  where provider_id = c.provider_id
    and account_alias = c.account_alias
    and model_id = c.model_id;

  insert into public.atax_work_triggers(
    trigger_type, payload, priority, expires_at, capacity_reserved, capacity_released, metadata
  ) values (
    'inference.catalog_refresh',
    jsonb_build_object(
      'providerId', c.provider_id,
      'accountAlias', c.account_alias,
      'modelId', c.model_id,
      'intelligenceScore', c.model_intelligence_score
    ),
    1,
    now() + interval '1 hour',
    true,
    false,
    jsonb_build_object('maintenance', 'provider_catalog_freshness')
  ) returning trigger_id into created;

  return jsonb_build_object('scheduled', true, 'trigger_id', created, 'provider_id', c.provider_id, 'account_alias', c.account_alias);
end;
$$;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'atax-work-trigger-trickle') then
    perform cron.unschedule('atax-work-trigger-trickle');
  end if;
  perform cron.schedule(
    'atax-work-trigger-trickle',
    '* * * * *',
    $cron$select public.atax_work_trigger_trickle_v1(null);$cron$
  );
  if not exists (select 1 from cron.job where jobname = 'atax-work-trigger-maintenance') then
    perform cron.schedule(
      'atax-work-trigger-maintenance',
      '17 */6 * * *',
      $cron$select public.atax_work_trigger_schedule_maintenance_v1();$cron$
    );
  end if;
exception when undefined_table or invalid_schema_name then
  null;
end $$;

revoke all on function public.atax_canonicalize_app_url_v1(text) from public, anon, authenticated;
revoke all on function public.atax_worker_set_status_v1(uuid, text) from public, anon, authenticated;
revoke all on function public.atax_work_trigger_start_v1(uuid, uuid) from public, anon, authenticated;
revoke all on function public.atax_release_trigger_capacity_v1(uuid) from public, anon, authenticated;
revoke all on function public.atax_work_trigger_schedule_maintenance_v1() from public, anon, authenticated;

grant execute on function public.atax_canonicalize_app_url_v1(text) to service_role;
grant execute on function public.atax_worker_set_status_v1(uuid, text) to service_role;
grant execute on function public.atax_work_trigger_start_v1(uuid, uuid) to service_role;
grant execute on function public.atax_release_trigger_capacity_v1(uuid) to service_role;
grant execute on function public.atax_work_trigger_schedule_maintenance_v1() to service_role;
