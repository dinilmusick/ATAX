-- Live-provider authority for inference model identity, quota and intelligence routing.
-- No provider/model/quota row created by this migration is a placeholder.
-- Unknown upstream quota remains unknown and cannot admit new inference work.

alter table public.atax_intelligence_models
  add column if not exists runtime_model_id text,
  add column if not exists live_verified_at timestamptz,
  add column if not exists live_source text,
  add column if not exists provider_model_metadata jsonb not null default '{}'::jsonb;

alter table public.atax_inference_capacity
  add column if not exists live_verified_at timestamptz,
  add column if not exists live_source text,
  add column if not exists runtime_model_id text;

-- Existing seeded/catalog rows are retained for history but cannot participate in routing until live-verified.
update public.atax_intelligence_models set enabled=false where live_verified_at is null;
update public.atax_inference_capacity set enabled=false where live_verified_at is null;

create index if not exists atax_intelligence_models_live_idx
  on public.atax_intelligence_models(provider_id, enabled, live_verified_at);

create index if not exists atax_inference_capacity_live_idx
  on public.atax_inference_capacity(provider_id, account_alias, enabled, live_verified_at);

create table if not exists public.atax_inference_sync_lease (
  lease_key text primary key,
  owner_worker_id uuid references public.atax_workers(worker_id) on delete set null,
  claimed_at timestamptz,
  expires_at timestamptz,
  last_completed_at timestamptz,
  updated_at timestamptz not null default now()
);

insert into public.atax_inference_sync_lease(lease_key)
values ('global')
on conflict (lease_key) do nothing;

create or replace function public.atax_inference_sync_lease_claim_v1(
  worker_id_in uuid,
  lease_seconds_in integer default 120
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  r public.atax_inference_sync_lease;
begin
  update public.atax_inference_sync_lease
  set owner_worker_id=worker_id_in,
      claimed_at=now(),
      expires_at=now()+make_interval(secs=>greatest(30,least(coalesce(lease_seconds_in,120),600))),
      updated_at=now()
  where lease_key='global'
    and (expires_at is null or expires_at <= now() or owner_worker_id=worker_id_in)
  returning * into r;

  if not found then
    return jsonb_build_object('claimed',false);
  end if;

  return jsonb_build_object('claimed',true,'expires_at',r.expires_at);
end;
$$;

create or replace function public.atax_inference_sync_lease_finish_v1(
  worker_id_in uuid,
  success_in boolean
) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  update public.atax_inference_sync_lease
  set expires_at=now(),
      last_completed_at=case when success_in then now() else last_completed_at end,
      updated_at=now()
  where lease_key='global' and owner_worker_id=worker_id_in;
  return jsonb_build_object('released',true,'success',success_in);
end;
$$;

create or replace function public.atax_intelligence_model_catalog_live_sync_v2(
  entries_in jsonb,
  probed_providers_in text[] default '{}'
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  entry jsonb;
  provider_id text;
  runtime_id text;
  catalog_id text;
  seen integer := 0;
  disabled integer := 0;
begin
  if jsonb_typeof(coalesce(entries_in,'[]'::jsonb)) <> 'array' then
    raise exception 'entries_in must be an array';
  end if;

  for entry in select value from jsonb_array_elements(entries_in) loop
    provider_id := lower(trim(coalesce(entry->>'provider_id','')));
    runtime_id := trim(coalesce(entry->>'model_id',''));
    if provider_id='' or runtime_id='' then continue; end if;

    catalog_id := provider_id || '/' || runtime_id;

    insert into public.atax_intelligence_models(
      model_id, provider_id, display_name, dimensions, intelligence_score,
      capabilities, confidence, score_version, evidence, enabled, updated_at,
      runtime_model_id, live_verified_at, live_source, provider_model_metadata
    )
    values(
      catalog_id,
      provider_id,
      coalesce(nullif(trim(entry->>'display_name'),''),runtime_id),
      jsonb_build_object('reasoning',0,'planning',0,'tool_use',0,'context',0,'execution',0),
      0,
      coalesce(array(select jsonb_array_elements_text(coalesce(entry->'capabilities','[]'::jsonb))),'{}'),
      0,
      'unscored-live-provider',
      jsonb_build_object('source','authenticated-provider-model-probe'),
      true,
      now(),
      runtime_id,
      now(),
      'authenticated-provider-model-probe',
      coalesce(entry->'metadata','{}'::jsonb)
    )
    on conflict(model_id) do update set
      provider_id=excluded.provider_id,
      display_name=excluded.display_name,
      runtime_model_id=excluded.runtime_model_id,
      live_verified_at=excluded.live_verified_at,
      live_source=excluded.live_source,
      provider_model_metadata=excluded.provider_model_metadata,
      enabled=true,
      updated_at=now(),
      evidence=public.atax_intelligence_models.evidence ||
        jsonb_build_object('source','authenticated-provider-model-probe','last_seen_at',now());

    seen := seen + 1;
  end loop;

  if coalesce(array_length(probed_providers_in,1),0)>0 then
    update public.atax_intelligence_models m
    set enabled=false, updated_at=now()
    where m.provider_id=any(probed_providers_in)
      and coalesce(m.live_source,'') <> 'authenticated-provider-model-probe';

    update public.atax_intelligence_models m
    set enabled=false, updated_at=now()
    where m.provider_id=any(probed_providers_in)
      and m.live_verified_at < now()-interval '24 hours';

    get diagnostics disabled= row_count;
  end if;

  return jsonb_build_object(
    'seen',seen,
    'disabled',disabled,
    'probed_providers',probed_providers_in
  );
end;
$$;

create or replace function public.atax_inference_capacity_live_sync_v1(entries_in jsonb)
returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  item jsonb;
  p text;
  a text;
  m text;
  runtime_id text;
  remaining bigint;
  total bigint;
  reset_at timestamptz;
  enabled boolean;
  updated_count integer := 0;
begin
  if jsonb_typeof(coalesce(entries_in,'[]'::jsonb)) <> 'array' then
    raise exception 'entries_in must be an array';
  end if;

  for item in select value from jsonb_array_elements(entries_in) loop
    p:=lower(trim(item->>'providerId'));
    a:=upper(trim(item->>'alias'));
    m:=trim(item->>'modelId');
    runtime_id:=trim(coalesce(item->>'runtimeModelId',''));
    remaining:=case when item ? 'remainingRequests' and item->>'remainingRequests' is not null then (item->>'remainingRequests')::bigint else null end;
    total:=case when item ? 'quotaTotal' and item->>'quotaTotal' is not null then (item->>'quotaTotal')::bigint else null end;
    reset_at:=case when nullif(item->>'resetAt','') is not null then (item->>'resetAt')::timestamptz else null end;
    enabled:=coalesce((item->>'enabled')::boolean,true);

    if p='' or a='' or m='' or remaining is null then continue; end if;

    insert into public.atax_inference_capacity(
      provider_id,account_alias,model_id,quota_total,observed_remaining_calls,
      expected_calls_per_day,safety_fraction,estimated_cost_per_call,enabled,
      reset_at,source,source_url,confidence,last_observed_at,live_verified_at,live_source,runtime_model_id
    )
    values(
      p,a,m,greatest(coalesce(total,0),0),greatest(remaining,0),
      0,least(greatest(coalesce((item->>'safetyFraction')::numeric,.70),.10),1),
      greatest(coalesce((item->>'estimatedCostPerCall')::numeric,0),0),enabled,
      reset_at,coalesce(item->>'source','authenticated-provider-live-rate-limit'),nullif(item->>'sourceUrl',''),
      least(greatest(coalesce((item->>'confidence')::numeric,1),0),1),now(),now(),
      'authenticated-provider-live-rate-limit',runtime_id
    )
    on conflict(provider_id,account_alias,model_id) do update set
      quota_total=case when excluded.quota_total>0 then excluded.quota_total else public.atax_inference_capacity.quota_total end,
      observed_remaining_calls=excluded.observed_remaining_calls,
      reset_at=coalesce(excluded.reset_at,public.atax_inference_capacity.reset_at),
      enabled=excluded.enabled,
      source=excluded.source,
      source_url=excluded.source_url,
      confidence=excluded.confidence,
      last_observed_at=now(),
      live_verified_at=now(),
      live_source='authenticated-provider-live-rate-limit',
      runtime_model_id=coalesce(nullif(excluded.runtime_model_id,''),public.atax_inference_capacity.runtime_model_id),
      updated_at=now();

    updated_count:=updated_count+1;
  end loop;

  return jsonb_build_object('updated',updated_count);
end;
$$;

create or replace function public.atax_intelligence_model_catalog_v2()
returns jsonb language sql security definer set search_path=public as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'model_id',m.model_id,
      'provider_id',m.provider_id,
      'runtime_model_id',m.runtime_model_id,
      'display_name',m.display_name,
      'dimensions',m.dimensions,
      'domain_tags',m.domain_tags,
      'capabilities',m.capabilities,
      'confidence',m.confidence,
      'score_version',m.score_version,
      'enabled',m.enabled,
      'live_verified_at',m.live_verified_at,
      'live_source',m.live_source,
      'provider_model_metadata',m.provider_model_metadata,
      'updated_at',m.updated_at,
      'provider_variants',m.provider_variants
    ) order by m.display_name,m.model_id
  ),'[]'::jsonb)
  from public.atax_intelligence_models m
  where m.enabled
    and m.live_verified_at is not null
    and m.live_verified_at > now()-interval '24 hours'
    and m.live_source='authenticated-provider-model-probe';
$$;

revoke all on function public.atax_intelligence_model_catalog_v2() from public,anon,authenticated;
grant execute on function public.atax_intelligence_model_catalog_v2() to service_role;

create or replace function public.atax_agent_attach_socket_v1(
  agent_id_in uuid,socket_type_in text,socket_id_in text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare
  a public.atax_agent_instances;
  w public.atax_work_sockets;
  req jsonb;
  ad jsonb;
  key text;
  required numeric;
  actual numeric;
  tolerance numeric;
  domain_tags text[];
  agent_tags text[];
  missing integer:=0;
begin
  select * into a from public.atax_agent_instances
  where agent_id=agent_id_in and status in ('hydrated','opportunity')
    and (expires_at is null or expires_at>now());
  if not found then raise exception 'Agent instance not hydrated or expired'; end if;

  select * into w from public.atax_work_sockets
  where socket_type=socket_type_in and socket_id=socket_id_in
    and status in ('ready','queued');
  if not found then raise exception 'WorkSocket not available'; end if;

  req:=coalesce(w.intelligence_requirement,'{}');
  ad:=coalesce(a.intelligence_profile,'{}');
  tolerance:=coalesce((req->>'tolerance')::numeric,10);
  domain_tags:=array(select lower(trim(value)) from jsonb_array_elements_text(coalesce(req->'domainTags',req->'domains','[]'::jsonb)) value);
  agent_tags:=array(select lower(trim(value)) from jsonb_array_elements_text(coalesce(ad->'domainTags',ad->'domain_tags','[]'::jsonb)) value);

  if cardinality(domain_tags)>0 and not (agent_tags @> domain_tags) then
    raise exception 'Agent domain profile does not satisfy WorkSocket domain requirements';
  end if;

  if jsonb_typeof(req->'dimensions')='object' then
    foreach key in array array['reasoning','planning','tool_use','context','execution'] loop
      required:=coalesce((req->'dimensions'->>key)::numeric,0);
      actual:=coalesce((ad->'dimensions'->>key)::numeric,0);
      if actual + tolerance < required then missing:=missing+1; end if;
    end loop;
    if missing>0 then raise exception 'Agent multidimensional intelligence is below WorkSocket requirements'; end if;
  else
    if coalesce(a.intelligence_score,0) < coalesce((req->>'minimum')::numeric,0) then
      raise exception 'Agent intelligence score is below WorkSocket minimum';
    end if;
  end if;

  update public.atax_agent_instances
  set status='attached',
      socket_type=w.socket_type,
      socket_id=w.socket_id,
      attached_at=now(),
      updated_at=now(),
      metadata=metadata||jsonb_build_object(
        'routing','exact-socket-multidimensional',
        'requirements',req
      )
  where agent_id=agent_id_in returning * into a;

  return to_jsonb(a);
end $$;

revoke all on function public.atax_agent_attach_socket_v1(uuid,text,text) from public,anon,authenticated;
grant execute on function public.atax_agent_attach_socket_v1(uuid,text,text) to service_role;

-- Runtime routing must use the live model identity and five-dimensional intelligence profile.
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
  score_delta numeric;
  weighted_score numeric;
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
      and cap.live_verified_at > now()-interval '10 minutes'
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
  if exists(select 1 from cron.job where jobname='atax-work-trigger-trickle') then perform cron.unschedule('atax-work-trigger-trickle'); end if;
  perform cron.schedule('atax-work-trigger-trickle','* * * * *',$cron$select public.atax_work_trigger_trickle_v2(null);$cron$);
exception when undefined_table or invalid_schema_name then
  null;
end $$;

do $$
begin
  if exists(select 1 from cron.job where jobname='atax-work-trigger-maintenance') then
    perform cron.unschedule('atax-work-trigger-maintenance');
  end if;
exception when undefined_table or invalid_schema_name then
  null;
end $$;

revoke all on function public.atax_inference_sync_lease_claim_v1(uuid,integer) from public,anon,authenticated;
revoke all on function public.atax_inference_sync_lease_finish_v1(uuid,boolean) from public,anon,authenticated;
revoke all on function public.atax_intelligence_model_catalog_live_sync_v2(jsonb,text[]) from public,anon,authenticated;
revoke all on function public.atax_inference_capacity_live_sync_v1(jsonb) from public,anon,authenticated;
revoke all on function public.atax_work_trigger_trickle_v2(integer) from public,anon,authenticated;

grant execute on function public.atax_inference_sync_lease_claim_v1(uuid,integer) to service_role;
grant execute on function public.atax_inference_sync_lease_finish_v1(uuid,boolean) to service_role;
grant execute on function public.atax_intelligence_model_catalog_live_sync_v2(jsonb,text[]) to service_role;
grant execute on function public.atax_inference_capacity_live_sync_v1(jsonb) to service_role;
grant execute on function public.atax_work_trigger_trickle_v2(integer) to service_role;
