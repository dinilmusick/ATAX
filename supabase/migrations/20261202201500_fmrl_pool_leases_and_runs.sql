create table if not exists atax_private.fmrl_runs (
  request_id uuid primary key,
  pool_id uuid not null references atax_private.fmrl_pools(id),
  provider text not null,
  account_alias text not null,
  repository_full_name text not null,
  target_repository text not null,
  target_ref text not null,
  mode text not null default 'direct',
  workflow text,
  branch text,
  github_run_id bigint,
  status text not null default 'dispatched',
  conclusion text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);
create index if not exists fmrl_runs_pool_idx on atax_private.fmrl_runs(pool_id,created_at desc);
create index if not exists fmrl_runs_account_idx on atax_private.fmrl_runs(provider,account_alias,created_at desc);
alter table atax_private.fmrl_runs enable row level security;
revoke all on atax_private.fmrl_runs from anon,authenticated;

create or replace function public.atax_fmrl_pool_lease_v1(provider_in text, account_alias_in text)
returns jsonb language plpgsql security definer set search_path = public, atax_private as $$
declare r atax_private.fmrl_pools%rowtype;
begin
  perform pg_advisory_xact_lock(hashtext('fmrl_pool:' || lower(trim(provider_in)) || ':' || upper(trim(account_alias_in))));
  select * into r from atax_private.fmrl_pools where provider=lower(trim(provider_in)) and account_alias=upper(trim(account_alias_in)) and status in ('active','retiring') order by generation desc limit 1 for update;
  if not found then return jsonb_build_object('status','missing'); end if;
  if r.status = 'retiring' then
    return jsonb_build_object('status','expired','pool_id',r.id,'repository_full_name',r.repository_full_name,'generation',r.generation,'retiring',true);
  end if;
  if r.expires_at <= now() then
    update atax_private.fmrl_pools set status='retiring',updated_at=now() where id=r.id;
    return jsonb_build_object('status','expired','pool_id',r.id,'repository_full_name',r.repository_full_name,'generation',r.generation);
  end if;
  update atax_private.fmrl_pools set last_used_at=now(),updated_at=now() where id=r.id;
  return jsonb_build_object('status','active','pool_id',r.id,'repository_full_name',r.repository_full_name,'created_at',r.created_at,'expires_at',r.expires_at,'generation',r.generation);
end; $$;

create or replace function public.atax_fmrl_pool_register_v1(provider_in text, account_alias_in text, repository_provider_in text, repository_full_name_in text)
returns jsonb language plpgsql security definer set search_path = public, atax_private as $$
declare next_generation bigint; r atax_private.fmrl_pools%rowtype;
begin
  perform pg_advisory_xact_lock(hashtext('fmrl_pool:' || lower(trim(provider_in)) || ':' || upper(trim(account_alias_in))));
  if exists (
    select 1 from atax_private.fmrl_pools
     where provider=lower(trim(provider_in)) and account_alias=upper(trim(account_alias_in)) and status in ('active','retiring')
  ) then
    raise exception 'Active or retiring FMRL pool must be deleted and retired before registering replacement';
  end if;
  select coalesce(max(generation),0)+1 into next_generation from atax_private.fmrl_pools where provider=lower(trim(provider_in)) and account_alias=upper(trim(account_alias_in));
  insert into atax_private.fmrl_pools(provider,account_alias,repository_provider,repository_full_name,expires_at,generation,last_used_at)
  values(lower(trim(provider_in)),upper(trim(account_alias_in)),lower(trim(repository_provider_in)),trim(repository_full_name_in),now()+interval '48 hours',next_generation,now()) returning * into r;
  return jsonb_build_object('status','active','pool_id',r.id,'repository_full_name',r.repository_full_name,'created_at',r.created_at,'expires_at',r.expires_at,'generation',r.generation);
end; $$;

create or replace function public.atax_fmrl_pool_retire_v1(pool_id_in uuid)
returns jsonb language plpgsql security definer set search_path = public, atax_private as $$
declare r atax_private.fmrl_pools%rowtype;
begin
  update atax_private.fmrl_pools set status='retired',retired_at=now(),updated_at=now() where id=pool_id_in returning * into r;
  if not found then return jsonb_build_object('status','missing'); end if;
  return jsonb_build_object('status','retired','pool_id',r.id,'repository_full_name',r.repository_full_name,'generation',r.generation);
end; $$;

create or replace function public.atax_fmrl_run_register_v1(request_id_in uuid,pool_id_in uuid,provider_in text,account_alias_in text,repository_full_name_in text,target_repository_in text,target_ref_in text,mode_in text,workflow_in text,branch_in text)
returns jsonb language plpgsql security definer set search_path = public, atax_private as $$
declare r atax_private.fmrl_runs%rowtype;
begin
  insert into atax_private.fmrl_runs(request_id,pool_id,provider,account_alias,repository_full_name,target_repository,target_ref,mode,workflow,branch)
  values(request_id_in,pool_id_in,lower(trim(provider_in)),upper(trim(account_alias_in)),repository_full_name_in,target_repository_in,target_ref_in,mode_in,workflow_in,branch_in)
  on conflict(request_id) do update set updated_at=now()
  returning * into r;
  return jsonb_build_object('request_id',r.request_id,'pool_id',r.pool_id,'repository_full_name',r.repository_full_name,'status',r.status);
end; $$;

create or replace function public.atax_fmrl_run_update_v1(request_id_in uuid,status_in text,github_run_id_in bigint,conclusion_in text)
returns jsonb language plpgsql security definer set search_path = public, atax_private as $$
declare r atax_private.fmrl_runs%rowtype;
begin
  update atax_private.fmrl_runs set status=coalesce(status_in,status),github_run_id=coalesce(github_run_id,github_run_id_in),conclusion=coalesce(conclusion,conclusion_in),updated_at=now() where request_id=request_id_in returning * into r;
  if not found then return jsonb_build_object('status','missing'); end if;
  return jsonb_build_object('request_id',r.request_id,'status',r.status,'github_run_id',r.github_run_id,'conclusion',r.conclusion,'repository_full_name',r.repository_full_name);
end; $$;

create or replace function public.atax_fmrl_run_get_v1(request_id_in uuid)
returns jsonb language sql security definer set search_path = public, atax_private as $$
select jsonb_build_object('request_id',r.request_id,'pool_id',r.pool_id,'provider',r.provider,'account_alias',r.account_alias,'repository_full_name',r.repository_full_name,'target_repository',r.target_repository,'target_ref',r.target_ref,'mode',r.mode,'workflow',r.workflow,'branch',r.branch,'github_run_id',r.github_run_id,'status',r.status,'conclusion',r.conclusion,'created_at',r.created_at,'updated_at',r.updated_at,'pool_expires_at',p.expires_at)
from atax_private.fmrl_runs r join atax_private.fmrl_pools p on p.id=r.pool_id where r.request_id=request_id_in; $$;

revoke all on function public.atax_fmrl_pool_lease_v1(text,text) from public,anon,authenticated;
revoke all on function public.atax_fmrl_pool_register_v1(text,text,text,text) from public,anon,authenticated;
revoke all on function public.atax_fmrl_pool_retire_v1(uuid) from public,anon,authenticated;
revoke all on function public.atax_fmrl_run_register_v1(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.atax_fmrl_run_update_v1(uuid,text,bigint,text) from public,anon,authenticated;
revoke all on function public.atax_fmrl_run_get_v1(uuid) from public,anon,authenticated;
