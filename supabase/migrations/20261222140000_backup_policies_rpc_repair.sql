-- Repair and ensure canonical repository backup policy RPCs exist with proper grants
-- and PostgREST schema reload so atax_backup_policy_list / upsert / delete never fail
-- with "Canonical ledger function not found or parameter mismatch".

create schema if not exists atax_private;

create table if not exists atax_private.repo_backup_policies (
  id uuid primary key default gen_random_uuid(),
  owner_subject text not null,
  name text not null,
  enabled boolean not null default true,
  source jsonb not null,
  destinations jsonb not null default '[]'::jsonb,
  sync_mode text not null default 'scheduled_snapshot',
  schedule_cron text,
  branch_policy jsonb not null default '{"includeDefault":true,"includeProtected":true,"includeTags":true}'::jsonb,
  refs jsonb not null default '[]'::jsonb,
  visibility_policy text not null default 'preserve_private',
  lfs_policy text not null default 'skip',
  artifact_policy text not null default 'skip',
  conflict_policy text not null default 'source_wins_with_audit',
  last_sync_at timestamptz,
  last_verified_state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_subject, name)
);

create or replace function public.atax_mcp_backup_policies_list_v1(owner_subject_in text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, atax_private
as $$
declare
  configured_owner text;
begin
  configured_owner := atax_private.instance_owner_subject_v1();
  if owner_subject_in is distinct from configured_owner then
    raise exception 'ATAX provider owner authorization failed';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'name', p.name,
      'enabled', p.enabled,
      'source', p.source,
      'destinations', p.destinations,
      'syncMode', p.sync_mode,
      'scheduleCron', p.schedule_cron,
      'branchPolicy', p.branch_policy,
      'refs', p.refs,
      'visibilityPolicy', p.visibility_policy,
      'lfsPolicy', p.lfs_policy,
      'artifactPolicy', p.artifact_policy,
      'conflictPolicy', p.conflict_policy,
      'lastSyncAt', p.last_sync_at,
      'lastVerifiedState', p.last_verified_state,
      'createdAt', p.created_at,
      'updatedAt', p.updated_at
    ) order by p.updated_at desc), '[]'::jsonb)
    from atax_private.repo_backup_policies p
    where p.owner_subject = configured_owner
  );
end;
$$;

revoke all on function public.atax_mcp_backup_policies_list_v1(text) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'atax_mcp_config_admin') then
    execute 'grant execute on function public.atax_mcp_backup_policies_list_v1(text) to atax_mcp_config_admin';
  end if;
  if exists (select 1 from pg_roles where rolname = 'atax_mcp_maintainer') then
    execute 'grant execute on function public.atax_mcp_backup_policies_list_v1(text) to atax_mcp_maintainer';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.atax_mcp_backup_policies_list_v1(text) to service_role';
  end if;
end $$;

notify pgrst, 'reload schema';
