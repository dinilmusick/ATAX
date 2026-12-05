-- Formalize multidimensional intelligence profiles and domain-tag routing.
alter table if exists public.atax_intelligence_models
  add column if not exists canonical_model_id text,
  add column if not exists provider_model_id text,
  add column if not exists domain_tags text[] not null default '{}';

update public.atax_intelligence_models
set canonical_model_id = coalesce(nullif(canonical_model_id, ''), lower(regexp_replace(model_id, '(^.*/|:[^:]+$)', '', 'g')));

create index if not exists atax_intelligence_models_canonical_idx
  on public.atax_intelligence_models(canonical_model_id);

create index if not exists atax_intelligence_models_domain_tags_gin
  on public.atax_intelligence_models using gin(domain_tags);

create or replace function public.atax_intelligence_model_profile_update_v1(
  model_id_in text,
  dimensions_in jsonb,
  domain_tags_in text[] default '{}',
  enabled_in boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  dims jsonb := coalesce(dimensions_in, '{}'::jsonb);
  cleaned_tags text[];
  updated public.atax_intelligence_models;
begin
  if model_id_in is null or btrim(model_id_in) = '' then
    raise exception 'model_id is required';
  end if;

  if jsonb_typeof(dims) <> 'object' then
    raise exception 'dimensions must be an object';
  end if;

  if exists (
    select 1
    from jsonb_each(dims) e
    where e.key not in ('reasoning','planning','tool_use','context','execution')
       or jsonb_typeof(e.value) <> 'number'
       or (e.value::text)::numeric < 0
       or (e.value::text)::numeric > 100
  ) then
    raise exception 'dimensions must contain only five numeric 0..100 dimensions';
  end if;

  select coalesce(array_agg(distinct lower(btrim(x)) order by lower(btrim(x))), '{}')
    into cleaned_tags
  from unnest(coalesce(domain_tags_in, '{}')) x
  where btrim(x) <> '';

  update public.atax_intelligence_models
  set dimensions = jsonb_build_object(
        'reasoning', coalesce((dims->>'reasoning')::numeric, coalesce((dimensions->>'reasoning')::numeric, 0)),
        'planning', coalesce((dims->>'planning')::numeric, coalesce((dimensions->>'planning')::numeric, 0)),
        'tool_use', coalesce((dims->>'tool_use')::numeric, coalesce((dimensions->>'tool_use')::numeric, 0)),
        'context', coalesce((dims->>'context')::numeric, coalesce((dimensions->>'context')::numeric, 0)),
        'execution', coalesce((dims->>'execution')::numeric, coalesce((dimensions->>'execution')::numeric, 0))
      ),
      domain_tags = cleaned_tags,
      intelligence_score = (
        coalesce((dims->>'reasoning')::numeric,0) +
        coalesce((dims->>'planning')::numeric,0) +
        coalesce((dims->>'tool_use')::numeric,0) +
        coalesce((dims->>'context')::numeric,0) +
        coalesce((dims->>'execution')::numeric,0)
      ) / 5,
      score_version = 'v3-five-dimension-domain-tags',
      enabled = coalesce(enabled_in, enabled),
      updated_at = now()
  where model_id = model_id_in
  returning * into updated;

  if not found then
    raise exception 'intelligence model not found: %', model_id_in;
  end if;

  return to_jsonb(updated);
end;
$$;

revoke all on function public.atax_intelligence_model_profile_update_v1(text,jsonb,text[],boolean) from public;
grant execute on function public.atax_intelligence_model_profile_update_v1(text,jsonb,text[],boolean) to service_role;

-- Persist WorkSocket intelligence requirements in node metadata without creating
-- a second ontology. Existing vision/goal/task metadata is the durable node envelope.
create or replace function public.atax_work_intelligence_update_v1(
  node_type_in text,
  node_id_in uuid,
  dimensions_in jsonb,
  domain_tags_in text[] default '{}'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  table_name text;
  updated_row jsonb;
  tags text[];
  dims jsonb := coalesce(dimensions_in, '{}'::jsonb);
begin
  if node_type_in not in ('vision','goal','task') then
    raise exception 'node_type must be vision, goal, or task';
  end if;
  select coalesce(array_agg(distinct lower(btrim(x)) order by lower(btrim(x))), '{}')
    into tags
  from unnest(coalesce(domain_tags_in, '{}')) x
  where btrim(x) <> '';

  if node_type_in = 'vision' then table_name := 'visions';
  elsif node_type_in = 'goal' then table_name := 'goals';
  else table_name := 'tasks';
  end if;

  execute format(
    'update public.%I set metadata = jsonb_set(coalesce(metadata,''{}''::jsonb), ''{work_intelligence}'', $1, true), updated_at = now() where id = $2 returning to_jsonb(%I)',
    table_name, table_name
  )
  using jsonb_build_object(
    'dimensions', jsonb_build_object(
      'reasoning', coalesce((dims->>'reasoning')::numeric,0),
      'planning', coalesce((dims->>'planning')::numeric,0),
      'tool_use', coalesce((dims->>'tool_use')::numeric,0),
      'context', coalesce((dims->>'context')::numeric,0),
      'execution', coalesce((dims->>'execution')::numeric,0)
    ),
    'domainTags', tags
  ), node_id_in
  into updated_row;

  if updated_row is null then raise exception 'node not found: %', node_id_in; end if;

  update public.atax_work_sockets
  set intelligence_requirement = jsonb_build_object(
    'dimensions', jsonb_build_object(
      'reasoning', coalesce((dims->>'reasoning')::numeric,0),
      'planning', coalesce((dims->>'planning')::numeric,0),
      'tool_use', coalesce((dims->>'tool_use')::numeric,0),
      'context', coalesce((dims->>'context')::numeric,0),
      'execution', coalesce((dims->>'execution')::numeric,0)
    ),
    'domainTags', tags,
    'minimum', least(
      coalesce((dims->>'reasoning')::numeric,0),
      coalesce((dims->>'planning')::numeric,0),
      coalesce((dims->>'tool_use')::numeric,0),
      coalesce((dims->>'context')::numeric,0),
      coalesce((dims->>'execution')::numeric,0)
    )
  ),
  generation = generation + 1,
  updated_at = now()
  where socket_type = node_type_in and socket_id = node_id_in::text;

  return updated_row;
end;
$$;

revoke all on function public.atax_work_intelligence_update_v1(text,uuid,jsonb,text[]) from public;
grant execute on function public.atax_work_intelligence_update_v1(text,uuid,jsonb,text[]) to service_role;


update public.atax_intelligence_models
set dimensions = dimensions - 'domain'
where dimensions ? 'domain';

create index if not exists atax_intelligence_models_provider_model_idx
  on public.atax_intelligence_models(provider_id, provider_model_id);

create or replace function public.atax_intelligence_model_catalog_refresh_v1(entries_in jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  entry jsonb;
  provider text;
  remote_id text;
  storage_id text;
  touched_providers text[] := '{}';
  touched_count integer := 0;
begin
  if jsonb_typeof(coalesce(entries_in, '[]'::jsonb)) <> 'array' then
    raise exception 'entries_in must be an array';
  end if;

  for entry in select value from jsonb_array_elements(coalesce(entries_in, '[]'::jsonb))
  loop
    provider := btrim(entry->>'providerId');
    remote_id := btrim(entry->>'providerModelId');
    if provider = '' or remote_id = '' then continue; end if;
    storage_id := provider || ':' || remote_id;
    touched_providers := array_append(touched_providers, provider);
    insert into public.atax_intelligence_models
      (model_id, provider_id, provider_model_id, canonical_model_id, display_name, dimensions,
       intelligence_score, capabilities, confidence, score_version, domain_tags, evidence, enabled)
    values
      (storage_id, provider, remote_id,
       coalesce(nullif(entry->>'canonicalModelId',''), lower(remote_id)),
       coalesce(nullif(entry->>'displayName',''), remote_id),
       '{"reasoning":0,"planning":0,"tool_use":0,"context":0,"execution":0}'::jsonb,
       0, '{}', 0, 'v3-live-provider-catalog',
       '{}', jsonb_build_object('source','live_provider_probe'), true)
    on conflict (model_id) do update set
      provider_model_id = excluded.provider_model_id,
      canonical_model_id = excluded.canonical_model_id,
      display_name = excluded.display_name,
      enabled = true,
      updated_at = now();
    touched_count := touched_count + 1;
  end loop;

  delete from public.atax_intelligence_models m
  where m.score_version = 'v3-live-provider-catalog'
    and m.provider_id = any(touched_providers)
    and not exists (
      select 1 from jsonb_array_elements(coalesce(entries_in, '[]'::jsonb)) e
      where btrim(e->>'providerId') = m.provider_id
        and m.provider_model_id = btrim(e->>'providerModelId')
    );

  return jsonb_build_object('discovered', touched_count, 'providers', array(select distinct unnest(touched_providers)));
end;
$$;

revoke all on function public.atax_intelligence_model_catalog_refresh_v1(jsonb) from public;
grant execute on function public.atax_intelligence_model_catalog_refresh_v1(jsonb) to service_role;


create or replace function public.atax_agent_attach_best_v1(agent_id_in uuid)
returns jsonb
language plpgsql
security definer
set search_path=public
as $$
declare
  a public.atax_agent_instances;
  w public.atax_work_sockets;
  req jsonb;
  prof jsonb;
  tags text[];
  p_tags text[];
  fit numeric;
begin
  select * into a
  from public.atax_agent_instances
  where agent_id = agent_id_in
    and status in ('hydrated','opportunity')
    and (expires_at is null or expires_at > now());

  if not found then raise exception 'Agent instance not hydrated or expired'; end if;

  select * into w
  from public.atax_work_sockets
  where status in ('ready','queued')
  order by case when deadline_at is null then 1 else 0 end, deadline_at asc nulls last, updated_at asc;

  for w in select * from public.atax_work_sockets
    where status in ('ready','queued')
    order by case when deadline_at is null then 1 else 0 end, deadline_at asc nulls last, updated_at asc
  loop
    req := coalesce(w.intelligence_requirement, '{}'::jsonb);
    prof := coalesce(a.intelligence_profile, '{}'::jsonb);

    if coalesce((req->>'minimum')::numeric,0) > coalesce(a.intelligence_score,0) then continue; end if;

    if exists (
      select 1 from jsonb_each(coalesce(req->'dimensions','{}'::jsonb)) d
      where coalesce((d.value)::numeric,0) >
        coalesce((prof->'dimensions'->>d.key)::numeric, coalesce((a.intelligence_score),0))
    ) then continue; end if;

    tags := array(
      select lower(btrim(x::text)) from jsonb_array_elements_text(coalesce(req->'domainTags','[]'::jsonb)) x
      where btrim(x::text) <> ''
    );
    p_tags := array(
      select lower(btrim(x::text)) from jsonb_array_elements_text(coalesce(prof->'domainTags','[]'::jsonb)) x
      where btrim(x::text) <> ''
    );
    if exists (select 1 from unnest(tags) t where not (t = any(p_tags))) then continue; end if;

    update public.atax_agent_instances
    set status='attached', socket_type=w.socket_type, socket_id=w.socket_id, attached_at=now(),
      updated_at=now(), metadata=metadata||jsonb_build_object('routing','five-dimension+domain-tags+deadline')
    where agent_id=agent_id_in;

    return jsonb_build_object('attached',true,'agent_id',agent_id_in,'socket',to_jsonb(w));
  end loop;

  return jsonb_build_object('attached',false,'reason','no compatible WorkSocket');
end $$;

revoke all on function public.atax_agent_attach_best_v1(uuid) from public,anon,authenticated;
grant execute on function public.atax_agent_attach_best_v1(uuid) to service_role;
