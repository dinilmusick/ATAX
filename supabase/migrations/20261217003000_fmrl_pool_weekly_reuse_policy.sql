-- FMRL pool weekly reuse policy:
-- 1) Extend default pool lifetime from 48 hours (2 days) to 168 hours (7 days / 1 full week).
-- 2) Reuse active FMRL pool repositories across normal CI failures/cancellations whenever
--    checkout cleanup succeeded (checkout_cleaned_in = true) to prevent rapid repo create/delete churn.
--    Pools only retire early when checkout cleanup fails or after the full 7-day TTL expires.

create or replace function public.atax_fmrl_pool_register_v1(
  provider_in text,
  account_alias_in text,
  repository_provider_in text,
  repository_full_name_in text,
  source_repository_in text default null,
  purpose_in text default 'ci',
  security_config_hash_in text default null,
  owner_login_in text default null,
  ttl_hours_in numeric default 168,
  request_id_in uuid default null,
  lease_ttl_seconds_in integer default 3600
)
returns jsonb
language plpgsql
security definer
set search_path = public, atax_private
as $$
declare
  next_generation bigint;
  r atax_private.fmrl_pools%rowtype;
  norm_provider text := lower(trim(provider_in));
  norm_alias text := upper(trim(account_alias_in));
  norm_source text := nullif(trim(coalesce(source_repository_in, '')), '');
  norm_purpose text := lower(coalesce(nullif(trim(purpose_in), ''), 'ci'));
  effective_ttl numeric := coalesce(ttl_hours_in, 168);
begin
  if effective_ttl <= 0 or effective_ttl > 720 then
    raise exception 'FMRL pool ttl_hours must be > 0 and <= 720';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('fmrl_pool:' || norm_provider || ':' || norm_alias || ':' || lower(coalesce(norm_source, '')) || ':' || norm_purpose)
  );

  if exists (
    select 1 from atax_private.fmrl_pools
    where provider = norm_provider
      and account_alias = norm_alias
      and coalesce(lower(source_repository), '') = lower(coalesce(norm_source, ''))
      and purpose = norm_purpose
      and status in ('active', 'retiring', 'abandoned', 'failed')
  ) then
    raise exception 'Active or retiring FMRL pool must be deleted and retired before registering replacement';
  end if;

  select coalesce(max(generation), 0) + 1 into next_generation
  from atax_private.fmrl_pools
  where provider = norm_provider
    and account_alias = norm_alias
    and coalesce(lower(source_repository), '') = lower(coalesce(norm_source, ''))
    and purpose = norm_purpose;

  insert into atax_private.fmrl_pools(
    provider, account_alias, repository_provider, repository_full_name,
    source_repository, purpose, security_config_hash, owner_login,
    ttl_hours, expires_at, generation, last_used_at, active_run_id, lease_expires_at
  )
  values(
    norm_provider, norm_alias, lower(trim(repository_provider_in)), trim(repository_full_name_in),
    norm_source, norm_purpose, security_config_hash_in, owner_login_in,
    effective_ttl, now() + (effective_ttl * interval '1 hour'), next_generation, now(),
    request_id_in,
    case when request_id_in is not null then now() + make_interval(secs => greatest(60, coalesce(lease_ttl_seconds_in, 3600))) else null end
  )
  returning * into r;

  return jsonb_build_object(
    'status', 'active',
    'pool_id', r.id,
    'repository_full_name', r.repository_full_name,
    'source_repository', r.source_repository,
    'purpose', r.purpose,
    'created_at', r.created_at,
    'expires_at', r.expires_at,
    'ttl_hours', r.ttl_hours,
    'generation', r.generation
  );
end;
$$;

create or replace function public.atax_fmrl_pool_release_v1(
  pool_id_in uuid,
  request_id_in uuid,
  outcome_in text default 'success',
  checkout_cleaned_in boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, atax_private
as $$
declare
  r atax_private.fmrl_pools%rowtype;
  next_status text;
begin
  select * into r from atax_private.fmrl_pools where id = pool_id_in for update;
  if not found then
    return jsonb_build_object('status', 'missing');
  end if;
  if r.active_run_id is not null and r.active_run_id <> request_id_in then
    raise exception 'FMRL pool lease ownership mismatch';
  end if;
  if not coalesce(checkout_cleaned_in, false) or r.expires_at <= now() then
    next_status := 'retiring';
  else
    next_status := 'active';
  end if;
  update atax_private.fmrl_pools
  set active_run_id = null,
      lease_expires_at = null,
      status = next_status,
      last_used_at = now(),
      updated_at = now()
  where id = pool_id_in
  returning * into r;
  return jsonb_build_object('status', r.status, 'pool_id', r.id, 'repository_full_name', r.repository_full_name);
end;
$$;

revoke all on function public.atax_fmrl_pool_register_v1(text,text,text,text,text,text,text,text,numeric,uuid,integer) from public,anon,authenticated;
revoke all on function public.atax_fmrl_pool_release_v1(uuid,uuid,text,boolean) from public,anon,authenticated;

update atax_private.fmrl_pools
set ttl_hours = greatest(coalesce(ttl_hours, 168), 168),
    expires_at = greatest(expires_at, created_at + interval '168 hours'),
    updated_at = now()
where status = 'active'
  and expires_at > now();
