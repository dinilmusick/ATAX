-- Formalize multidimensional intelligence profiles and domain-tag routing.
alter table if exists public.atax_intelligence_models
  add column if not exists canonical_model_id text,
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
  return updated_row;
end;
$$;

revoke all on function public.atax_work_intelligence_update_v1(text,uuid,jsonb,text[]) from public;
grant execute on function public.atax_work_intelligence_update_v1(text,uuid,jsonb,text[]) to service_role;
