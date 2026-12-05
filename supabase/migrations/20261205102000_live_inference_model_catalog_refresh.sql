-- Live provider model catalog synchronization.
create or replace function public.atax_intelligence_model_catalog_refresh_v1(entries_in jsonb, probed_providers_in text[] default '{}')
returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  entry jsonb;
  canonical_id text;
  provider_id text;
  raw_id text;
  inserted_count integer := 0;
  disabled_count integer := 0;
begin
  if entries_in is null or jsonb_typeof(entries_in) <> 'array' then
    raise exception 'entries_in must be an array';
  end if;

  for entry in select value from jsonb_array_elements(entries_in) loop
    provider_id := lower(trim(coalesce(entry->>'provider_id','')));
    raw_id := trim(coalesce(entry->>'model_id',''));
    if provider_id = '' or raw_id = '' then continue; end if;
    canonical_id := provider_id || '/' || raw_id;

    insert into public.atax_intelligence_models(
      model_id, provider_id, display_name, dimensions, intelligence_score,
      capabilities, domain_tags, confidence, score_version, evidence, enabled, updated_at
    )
    values(
      canonical_id,
      provider_id,
      coalesce(nullif(trim(entry->>'display_name'),''), raw_id),
      jsonb_build_object('reasoning',0,'planning',0,'tool_use',0,'context',0,'execution',0),
      0,
      '{}',
      '{}',
      0,
      'unscored-live-provider',
      jsonb_build_object('source','authenticated-provider-model-probe','raw_model_id',raw_id,'last_seen_at',now()),
      true,
      now()
    )
    on conflict(model_id) do update set
      display_name=excluded.display_name,
      evidence=public.atax_intelligence_models.evidence || jsonb_build_object('source','authenticated-provider-model-probe','raw_model_id',raw_id,'last_seen_at',now()),
      enabled=true,
      updated_at=now();

    inserted_count := inserted_count + 1;
  end loop;

  if coalesce(array_length(probed_providers_in,1),0) > 0 then
    update public.atax_intelligence_models m
    set enabled=false, updated_at=now()
    where m.provider_id = any(probed_providers_in)
      and not exists (
        select 1 from jsonb_array_elements(entries_in) e
        where lower(trim(coalesce(e->>'provider_id',''))) = m.provider_id
          and m.model_id = m.provider_id || '/' || trim(coalesce(e->>'model_id',''))
      )
      and coalesce(m.evidence->>'source','') = 'authenticated-provider-model-probe';
    get diagnostics disabled_count = row_count;
  end if;

  return jsonb_build_object('seen',inserted_count,'disabled',disabled_count,'probed_providers',probed_providers_in);
end;
$$;

revoke all on function public.atax_intelligence_model_catalog_refresh_v1(jsonb,text[]) from public,anon,authenticated;
grant execute on function public.atax_intelligence_model_catalog_refresh_v1(jsonb,text[]) to service_role;
