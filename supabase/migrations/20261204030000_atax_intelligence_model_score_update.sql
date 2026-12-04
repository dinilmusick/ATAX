-- RPC for operator calibration of model intelligence scores from the Intelligence Score Router UI.
create or replace function public.atax_intelligence_model_score_update_v1(
  model_id_in text,
  intelligence_score_in numeric,
  enabled_in boolean default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.atax_intelligence_models;
begin
  if nullif(trim(coalesce(model_id_in, '')), '') is null then
    raise exception 'model_id is required';
  end if;
  if intelligence_score_in is null or intelligence_score_in < 0 or intelligence_score_in > 100 then
    raise exception 'intelligence_score must be between 0 and 100';
  end if;

  update public.atax_intelligence_models
  set intelligence_score = round(intelligence_score_in::numeric, 2),
      enabled = coalesce(enabled_in, enabled),
      score_version = 'operator-calibrated',
      updated_at = now()
  where model_id = trim(model_id_in)
  returning * into r;

  if not found then
    raise exception 'Model not found in atax_intelligence_models: %', model_id_in;
  end if;

  return to_jsonb(r);
end;
$$;

revoke all on function public.atax_intelligence_model_score_update_v1(text, numeric, boolean) from public, anon, authenticated;
grant execute on function public.atax_intelligence_model_score_update_v1(text, numeric, boolean) to service_role;
