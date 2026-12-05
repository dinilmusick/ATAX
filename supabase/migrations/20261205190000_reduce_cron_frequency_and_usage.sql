-- Reduce Supabase pg_cron frequency to once every 4 hours (0 */4 * * *)
-- and align worker heartbeat / live-capacity freshness windows to 5 hours
-- so monthly quota stays well within free-tier headroom.

create or replace function public.atax_work_trigger_dispatch_one_v1()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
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
    and last_heartbeat_at <= now() - interval '5 hours';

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
    and last_heartbeat_at > now() - interval '5 hours'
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

create or replace function public.atax_work_trigger_reconcile_v1()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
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
    and last_heartbeat_at <= now() - interval '5 hours';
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

create or replace function public.atax_work_trigger_trickle_v2(limit_in integer default null)
returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  s record;
  c record;
  req jsonb;
  dims jsonb;
  weights jsonb;
  domain_tags text[];
  caps text[];
  max_cost numeric;
  tolerance numeric;
  created uuid;
  n integer:=0;
  effective_limit integer:=least(greatest(coalesce(limit_in,4),1),50);
begin
  for s in
    select *
    from public.atax_work_sockets
    where status in ('ready','queued')
      and (deadline_at is null or deadline_at>now())
    order by case when deadline_at is null then 1 else 0 end,deadline_at asc nulls last,updated_at asc
    limit effective_limit
  loop
    req:=coalesce(s.intelligence_requirement,'{}');
    dims:=coalesce(req->'dimensions','{}');
    weights:=coalesce(req->'weights','{}');
    tolerance:=coalesce((req->>'tolerance')::numeric,10);
    domain_tags:=array(select lower(trim(value)) from jsonb_array_elements_text(coalesce(req->'domainTags',req->'domains','[]'::jsonb)) value);
    caps:=array(select value from jsonb_array_elements_text(coalesce(req->'requiredCapabilities',req->'required_capabilities','[]'::jsonb)) value);
    max_cost:=coalesce((req->>'maxCostPerCall')::numeric,coalesce((req->>'max_cost_per_call')::numeric,0));

    select cap.*,m.intelligence_score as legacy_score,m.dimensions,m.domain_tags,m.capabilities,
           m.runtime_model_id,m.confidence,m.score_version
    into c
    from public.atax_inference_capacity cap
    join public.atax_intelligence_models m on m.model_id=cap.model_id
    where cap.enabled
      and m.enabled
      and m.live_verified_at is not null
      and m.live_verified_at > now()-interval '24 hours'
      and m.live_source='authenticated-provider-model-probe'
      and cap.live_verified_at is not null
      and cap.live_verified_at > now()-interval '5 hours'
      and cap.observed_remaining_calls is not null
      and (cap.reset_at is null or cap.reset_at>now())
      and cap.estimated_cost_per_call<=max_cost
      and (cardinality(caps)=0 or m.capabilities @> caps)
      and (cardinality(domain_tags)=0 or m.domain_tags @> domain_tags)
      and (
        case
          when dims='{}'::jsonb then
            m.intelligence_score >= coalesce((req->>'minimum')::numeric,0)
            and m.intelligence_score <= coalesce((req->>'minimum')::numeric,0)+tolerance
          else
            (coalesce((m.dimensions->>'reasoning')::numeric,0) >= coalesce((dims->>'reasoning')::numeric,0)
             and coalesce((m.dimensions->>'planning')::numeric,0) >= coalesce((dims->>'planning')::numeric,0)
             and coalesce((m.dimensions->>'tool_use')::numeric,0) >= coalesce((dims->>'tool_use')::numeric,0)
             and coalesce((m.dimensions->>'context')::numeric,0) >= coalesce((dims->>'context')::numeric,0)
             and coalesce((m.dimensions->>'execution')::numeric,0) >= coalesce((dims->>'execution')::numeric,0))
        end
      )
      and (
        case
          when cap.quota_total>0 then least(
            cap.observed_remaining_calls-
              (select coalesce(sum(x.reserved_calls),0) from public.atax_inference_capacity x
               where x.provider_id=cap.provider_id and x.account_alias=cap.account_alias)-
              greatest(0,cap.quota_total-floor(cap.quota_total*0.70)),
            floor(cap.quota_total*0.70)-
              (select coalesce(sum(x.reserved_calls),0) from public.atax_inference_capacity x
               where x.provider_id=cap.provider_id and x.account_alias=cap.account_alias)-
              (select coalesce(sum(x.completed_calls),0) from public.atax_inference_capacity x
               where x.provider_id=cap.provider_id and x.account_alias=cap.account_alias)
          )
          else cap.observed_remaining_calls-
            (select coalesce(sum(x.reserved_calls),0) from public.atax_inference_capacity x
             where x.provider_id=cap.provider_id and x.account_alias=cap.account_alias)
        end
      )>0
    order by
      case when dims='{}'::jsonb then abs(m.intelligence_score-coalesce((req->>'minimum')::numeric,0))
           else (
             abs(coalesce((m.dimensions->>'reasoning')::numeric,0)-coalesce((dims->>'reasoning')::numeric,0))+
             abs(coalesce((m.dimensions->>'planning')::numeric,0)-coalesce((dims->>'planning')::numeric,0))+
             abs(coalesce((m.dimensions->>'tool_use')::numeric,0)-coalesce((dims->>'tool_use')::numeric,0))+
             abs(coalesce((m.dimensions->>'context')::numeric,0)-coalesce((dims->>'context')::numeric,0))+
             abs(coalesce((m.dimensions->>'execution')::numeric,0)-coalesce((dims->>'execution')::numeric,0))
           ) end asc,
      cap.estimated_cost_per_call asc,
      cap.updated_at asc
    for update of cap skip locked
    limit 1;

    if not found then continue; end if;

    update public.atax_inference_capacity
    set reserved_calls=reserved_calls+1,updated_at=now()
    where provider_id=c.provider_id and account_alias=c.account_alias and model_id=c.model_id;

    insert into public.atax_work_triggers(
      trigger_type,payload,priority,work_socket_type,work_socket_id,capacity_reserved,capacity_released,metadata
    ) values(
      'inference.execute',
      jsonb_build_object(
        'providerId',c.provider_id,
        'accountAlias',c.account_alias,
        'modelId',c.model_id,
        'runtimeModelId',coalesce(c.runtime_model_id,c.model_id),
        'socketType',s.socket_type,
        'socketId',s.socket_id,
        'intelligenceScore',c.legacy_score,
        'dimensions',c.dimensions,
        'allowPaid',c.estimated_cost_per_call>0
      ),
      coalesce((s.metadata->>'priority')::numeric,0),
      s.socket_type,s.socket_id,true,false,
      jsonb_build_object('routing','live-provider-multidimensional','dimensions',dims,'weights',weights,'domainTags',domain_tags,'modelDimensions',c.dimensions,'modelConfidence',c.confidence)
    ) returning trigger_id into created;

    insert into public.atax_model_routing_evidence(
      trigger_id,socket_type,socket_id,provider_id,account_alias,model_id,
      socket_score,model_score,tolerance,score_delta,metadata
    ) values(
      created,s.socket_type,s.socket_id,c.provider_id,c.account_alias,c.model_id,
      null,c.legacy_score,tolerance,null,
      jsonb_build_object('routing','live-provider-multidimensional','socket_dimensions',dims,'model_dimensions',c.dimensions,'model_confidence',c.confidence)
    );

    n:=n+1;
  end loop;

  return jsonb_build_object('created',n,'effective_limit',effective_limit);
end;
$$;

do $$
begin
  if exists(select 1 from cron.job where jobname='atax-work-trigger-trickle') then
    perform cron.unschedule('atax-work-trigger-trickle');
  end if;
  perform cron.schedule('atax-work-trigger-trickle','0 */4 * * *',$cron$select public.atax_work_trigger_trickle_v2(null);$cron$);

  if exists(select 1 from cron.job where jobname='atax-work-trigger-dispatch') then
    perform cron.unschedule('atax-work-trigger-dispatch');
  end if;
  perform cron.schedule('atax-work-trigger-dispatch','0 */4 * * *',$cron$select public.atax_work_trigger_dispatch_one_v1();$cron$);

  if exists(select 1 from cron.job where jobname='atax-work-trigger-reconcile') then
    perform cron.unschedule('atax-work-trigger-reconcile');
  end if;
  perform cron.schedule('atax-work-trigger-reconcile','0 */4 * * *',$cron$select public.atax_work_trigger_reconcile_v1();$cron$);

  if exists(select 1 from cron.job where jobname='atax-socket-v1-dispatch-outbox') then
    perform cron.unschedule('atax-socket-v1-dispatch-outbox');
  end if;
  perform cron.schedule('atax-socket-v1-dispatch-outbox','0 */4 * * *',$cron$select public.socket_dispatch_pump(10);$cron$);
exception when undefined_table or invalid_schema_name then
  null;
end $$;
