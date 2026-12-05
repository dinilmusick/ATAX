-- Multidimensional WorkSocket intelligence and dynamic model-provider catalog.
-- Domain is categorical/tag-based. Five model/work dials remain: reasoning, planning,
-- tool_use, context, execution. The legacy scalar intelligence_score is retained for
-- compatibility but is no longer authoritative for routing.

alter table public.atax_intelligence_models
  add column if not exists domain_tags text[] not null default '{}',
  add column if not exists provider_variants jsonb not null default '[]'::jsonb;

update public.atax_intelligence_models
set dimensions = jsonb_build_object(
  'reasoning', coalesce((dimensions->>'reasoning')::numeric, intelligence_score),
  'planning', coalesce((dimensions->>'planning')::numeric, intelligence_score),
  'tool_use', coalesce((dimensions->>'tool_use')::numeric, intelligence_score),
  'context', coalesce((dimensions->>'context')::numeric, intelligence_score),
  'execution', coalesce((dimensions->>'execution')::numeric, intelligence_score)
),
domain_tags = coalesce(domain_tags, '{}')
where dimensions is not null;

create index if not exists atax_intelligence_models_enabled_idx
  on public.atax_intelligence_models(enabled, model_id);

create or replace function public.atax_intelligence_model_profile_update_v1(
  model_id_in text,
  dimensions_in jsonb,
  domain_tags_in text[] default '{}',
  enabled_in boolean default null
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  r public.atax_intelligence_models;
  required_keys text[] := array['reasoning','planning','tool_use','context','execution'];
  k text;
  v numeric;
  normalized jsonb := '{}'::jsonb;
  aggregate_score numeric;
begin
  if nullif(trim(coalesce(model_id_in,'')),'') is null then
    raise exception 'model_id is required';
  end if;
  if dimensions_in is null or jsonb_typeof(dimensions_in) <> 'object' then
    raise exception 'dimensions must be an object';
  end if;

  foreach k in array required_keys loop
    v := coalesce((dimensions_in->>k)::numeric, null);
    if v is null or v < 0 or v > 100 then
      raise exception 'dimension % must be between 0 and 100', k;
    end if;
    normalized := jsonb_set(normalized, array[k], to_jsonb(round(v,2)), true);
  end loop;

  aggregate_score := round((
    (normalized->>'reasoning')::numeric +
    (normalized->>'planning')::numeric +
    (normalized->>'tool_use')::numeric +
    (normalized->>'context')::numeric +
    (normalized->>'execution')::numeric
  ) / 5.0, 2);

  update public.atax_intelligence_models
  set dimensions = normalized,
      intelligence_score = aggregate_score,
      domain_tags = coalesce(domain_tags_in, '{}'),
      enabled = coalesce(enabled_in, enabled),
      score_version = 'operator-calibrated-v3',
      updated_at = now()
  where model_id = trim(model_id_in)
  returning * into r;

  if not found then
    raise exception 'Model not found: %', model_id_in;
  end if;

  return to_jsonb(r);
end;
$$;

create or replace function public.atax_intelligence_model_catalog_v2()
returns jsonb language sql security definer set search_path=public as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'model_id', m.model_id,
      'provider_id', m.provider_id,
      'display_name', m.display_name,
      'dimensions', m.dimensions,
      'domain_tags', m.domain_tags,
      'capabilities', m.capabilities,
      'confidence', m.confidence,
      'score_version', m.score_version,
      'enabled', m.enabled,
      'updated_at', m.updated_at,
      'provider_variants', m.provider_variants
    ) order by m.display_name, m.model_id
  ), '[]'::jsonb)
  from public.atax_intelligence_models m
  where m.enabled;
$$;

revoke all on function public.atax_intelligence_model_profile_update_v1(text,jsonb,text[],boolean) from public,anon,authenticated;
revoke all on function public.atax_intelligence_model_catalog_v2() from public,anon,authenticated;
grant execute on function public.atax_intelligence_model_profile_update_v1(text,jsonb,text[],boolean) to service_role;
grant execute on function public.atax_intelligence_model_catalog_v2() to service_role;

-- WorkSocket requirements now carry categorical domain tags and the five numeric dimensions.
-- Existing requirements remain valid because omitted fields normalize to zero.
