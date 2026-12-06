-- Harden FMRL workspace pools: configurable retention, source/purpose isolation,
-- security config digest checks, exclusive run leasing, and abandoned/expired discovery.

alter table atax_private.fmrl_pools
  add column if not exists source_repository text,
  add column if not exists purpose text not null default 'ci',
  add column if not exists security_config_hash text,
  add column if not exists owner_login text,
  add column if not exists active_run_id uuid,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists ttl_hours numeric not null default 48;

alter table atax_private.fmrl_pools
  drop constraint if exists fmrl_pools_status_check;

alter table atax_private.fmrl_pools
  add constraint fmrl_pools_status_check
  check (status in ('active','retiring','retired','blocked','abandoned','failed'));

drop index if exists atax_private.fmrl_pools_one_active_per_provider_account;

create unique index if not exists fmrl_pools_one_active_per_source_purpose
  on atax_private.fmrl_pools(provider, account_alias, coalesce(source_repository, ''), purpose)
  where status = 'active';

create or replace function public.atax_fmrl_pool_lease_v1(
  provider_in text,
  account_alias_in text,
  source_repository_in text default null,
  purpose_in text default 'ci',
  security_config_hash_in text default null,
  owner_login_in text default null,
  request_id_in uuid default null,
  lease_ttl_seconds_in integer default 3600
)
returns jsonb
language plpgsql
security definer
set search_path = public, atax_private
as $$
declare
  r atax_private.fmrl_pools%rowtype;
  norm_provider text := lower(trim(provider_in));
  norm_alias text := upper(trim(account_alias_in));
  norm_source text := nullif(trim(coalesce(source_repository_in, '')), '');
  norm_purpose text := lower(coalesce(nullif(trim(purpose_in), ''), 'ci'));
begin
  perform pg_advisory_xact_lock(
    hashtext('fmrl_pool:' || norm_provider || ':' || norm_alias || ':' || lower(coalesce(norm_source, '')) || ':' || norm_purpose)
  );

  select * into r
  from atax_private.fmrl_pools
  where provider = norm_provider
    and account_alias = norm_alias
    and coalesce(lower(source_repository), '') = lower(coalesce(norm_source, ''))
    and purpose = norm_purpose
    and status in ('active', 'retiring', 'failed', 'abandoned')
  order by generation desc
  limit 1
  for update;

  if not found then
    return jsonb_build_object('status', 'missing');
  end if;

  if r.status in ('retiring', 'failed', 'abandoned') then
    return jsonb_build_object(
      'status', case when r.status = 'retiring' then 'expired' else r.status end,
      'pool_id', r.id,
      'repository_full_name', r.repository_full_name,
      'generation', r.generation,
      'retiring', true
    );
  end if;

  if r.expires_at <= now() then
    update atax_private.fmrl_pools set status = 'retiring', updated_at = now() where id = r.id;
    return jsonb_build_object(
      'status', 'expired',
      'pool_id', r.id,
      'repository_full_name', r.repository_full_name,
      'generation', r.generation
    );
  end if;

  if security_config_hash_in is not null and r.security_config_hash is not null and r.security_config_hash <> security_config_hash_in then
    update atax_private.fmrl_pools set status = 'retiring', updated_at = now() where id = r.id;
    return jsonb_build_object(
      'status', 'incompatible',
      'reason', 'security_config_mismatch',
      'pool_id', r.id,
      'repository_full_name', r.repository_full_name,
      'generation', r.generation
    );
  end if;

  if owner_login_in is not null and r.owner_login is not null and lower(r.owner_login) <> lower(owner_login_in) then
    update atax_private.fmrl_pools set status = 'retiring', updated_at = now() where id = r.id;
    return jsonb_build_object(
      'status', 'incompatible',
      'reason', 'owner_mismatch',
      'pool_id', r.id,
      'repository_full_name', r.repository_full_name,
      'generation', r.generation
    );
  end if;

  if r.active_run_id is not null and (request_id_in is null or r.active_run_id <> request_id_in) then
    if r.lease_expires_at is not null and r.lease_expires_at <= now() then
      update atax_private.fmrl_pools set status = 'abandoned', updated_at = now() where id = r.id;
      return jsonb_build_object(
        'status', 'abandoned',
        'pool_id', r.id,
        'repository_full_name', r.repository_full_name,
        'generation', r.generation
      );
    end if;
    return jsonb_build_object(
      'status', 'busy',
      'pool_id', r.id,
      'repository_full_name', r.repository_full_name,
      'active_run_id', r.active_run_id,
      'lease_expires_at', r.lease_expires_at
    );
  end if;

  update atax_private.fmrl_pools
  set last_used_at = now(),
      updated_at = now(),
      active_run_id = coalesce(request_id_in, active_run_id),
      lease_expires_at = case
        when request_id_in is not null then now() + make_interval(secs => greatest(60, coalesce(lease_ttl_seconds_in, 3600)))
        else lease_expires_at
      end
  where id = r.id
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

create or replace function public.atax_fmrl_pool_register_v1(
  provider_in text,
  account_alias_in text,
  repository_provider_in text,
  repository_full_name_in text,
  source_repository_in text default null,
  purpose_in text default 'ci',
  security_config_hash_in text default null,
  owner_login_in text default null,
  ttl_hours_in numeric default 48,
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
  effective_ttl numeric := coalesce(ttl_hours_in, 48);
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
  if outcome_in <> 'success' or not coalesce(checkout_cleaned_in, false) or r.expires_at <= now() then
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

create or replace function public.atax_fmrl_pool_cleanup_candidates_v1(provider_in text, account_alias_in text)
returns jsonb
language sql
security definer
set search_path = public, atax_private
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'pool_id', id,
    'repository_full_name', repository_full_name,
    'status', status,
    'expires_at', expires_at,
    'lease_expires_at', lease_expires_at
  )), '[]'::jsonb)
  from atax_private.fmrl_pools
  where provider = lower(trim(provider_in))
    and account_alias = upper(trim(account_alias_in))
    and (
      status in ('retiring', 'failed', 'abandoned')
      or (status = 'active' and expires_at <= now())
      or (active_run_id is not null and lease_expires_at <= now())
    );
$$;

revoke all on function public.atax_fmrl_pool_lease_v1(text,text,text,text,text,text,uuid,integer) from public,anon,authenticated;
revoke all on function public.atax_fmrl_pool_register_v1(text,text,text,text,text,text,text,text,numeric,uuid,integer) from public,anon,authenticated;
revoke all on function public.atax_fmrl_pool_release_v1(uuid,uuid,text,boolean) from public,anon,authenticated;
revoke all on function public.atax_fmrl_pool_cleanup_candidates_v1(text,text) from public,anon,authenticated;
