-- Unified Provider/Account/Capability Registry + Capacity Gravity + Repository Backup + CI/CD Router.
-- Non-destructive migration: preserves all existing provider_accounts rows, aliases, IDs, and Vault secrets.

alter table atax_private.provider_accounts
  add column if not exists account_metadata jsonb not null default '{}'::jsonb,
  add column if not exists policy_constraints jsonb not null default '{}'::jsonb,
  add column if not exists verified_identity text,
  add column if not exists last_probe_ok boolean,
  add column if not exists last_probe_status integer,
  add column if not exists last_probe_summary text,
  add column if not exists last_probe_at timestamptz;

create table if not exists atax_private.provider_capability_usage (
  id uuid primary key default gen_random_uuid(),
  owner_subject text not null,
  account_id uuid not null references atax_private.provider_accounts(id) on delete cascade,
  provider text not null,
  alias text not null,
  capability text not null,
  quota_total numeric,
  quota_used numeric,
  quota_remaining numeric,
  unit text not null default 'units',
  reset_at timestamptz,
  observed_at timestamptz not null default now(),
  source text not null default 'provider_api',
  confidence text not null default 'unavailable',
  hard_limit numeric,
  soft_limit numeric,
  concurrency_remaining integer,
  health_state text not null default 'healthy',
  consecutive_errors integer not null default 0,
  note text,
  updated_at timestamptz not null default now(),
  unique (owner_subject, provider, alias, capability)
);

alter table atax_private.provider_capability_usage enable row level security;
alter table atax_private.provider_capability_usage force row level security;
revoke all on atax_private.provider_capability_usage from public, anon, authenticated, atax_mcp_config_admin, atax_mcp_maintainer, atax_socket_restricted;

create table if not exists atax_private.repo_backup_policies (
  id uuid primary key default gen_random_uuid(),
  owner_subject text not null,
  name text not null,
  enabled boolean not null default true,
  source jsonb not null,
  destinations jsonb not null default '[]'::jsonb,
  sync_mode text not null default 'manual',
  schedule_cron text,
  branch_policy text not null default 'default_and_protected',
  refs jsonb not null default '["main"]'::jsonb,
  visibility_policy text not null default 'private_only',
  lfs_policy text not null default 'include_lfs_if_supported',
  artifact_policy text not null default 'metadata_only',
  conflict_policy text not null default 'fail_on_conflict',
  last_sync_at timestamptz,
  last_verified_state jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table atax_private.repo_backup_policies enable row level security;
alter table atax_private.repo_backup_policies force row level security;
revoke all on atax_private.repo_backup_policies from public, anon, authenticated, atax_mcp_config_admin, atax_mcp_maintainer, atax_socket_restricted;

create table if not exists atax_private.repo_backup_runs (
  id uuid primary key default gen_random_uuid(),
  owner_subject text not null,
  policy_id uuid not null references atax_private.repo_backup_policies(id) on delete cascade,
  ok boolean not null,
  all_verified boolean not null default false,
  source_state jsonb not null default '{}'::jsonb,
  destinations_state jsonb not null default '[]'::jsonb,
  checked_at timestamptz not null default now()
);

alter table atax_private.repo_backup_runs enable row level security;
alter table atax_private.repo_backup_runs force row level security;
revoke all on atax_private.repo_backup_runs from public, anon, authenticated, atax_mcp_config_admin, atax_mcp_maintainer, atax_socket_restricted;

create table if not exists atax_private.routing_executions (
  id uuid primary key default gen_random_uuid(),
  owner_subject text not null,
  router_kind text not null check (router_kind in ('ci_cd', 'compute')),
  capability text not null,
  tier text not null,
  execution_mode text not null,
  provider text not null,
  alias text not null,
  execution_id text,
  external_run_id text,
  status text not null,
  weight numeric,
  reason text,
  estimated_usage jsonb not null default '{}'::jsonb,
  actual_usage jsonb not null default '{}'::jsonb,
  evidence jsonb not null default '{}'::jsonb,
  cleanup_verified boolean,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table atax_private.routing_executions enable row level security;
alter table atax_private.routing_executions force row level security;
revoke all on atax_private.routing_executions from public, anon, authenticated, atax_mcp_config_admin, atax_mcp_maintainer, atax_socket_restricted;

create or replace function public.atax_mcp_provider_summary_v1(owner_subject_in text)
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
      'provider', p.provider,
      'alias', p.alias,
      'accountId', p.provider_account_id,
      'enabled', p.enabled,
      'metadata', p.account_metadata,
      'policyConstraints', p.policy_constraints,
      'verifiedIdentity', p.verified_identity,
      'lastProbeOk', p.last_probe_ok,
      'lastProbeStatus', p.last_probe_status,
      'lastProbeSummary', p.last_probe_summary,
      'lastProbeAt', p.last_probe_at,
      'createdAt', p.created_at,
      'updatedAt', p.updated_at
    ) order by p.provider, p.alias), '[]'::jsonb)
    from atax_private.provider_accounts p
    where p.owner_subject = configured_owner
  );
end;
$$;

create or replace function public.atax_mcp_runtime_config_v1()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, atax_private, vault
as $$
declare
  policy jsonb;
  accounts jsonb;
  configured_owner text;
begin
  select settings into policy
    from atax_private.mcp_server_settings
   where id = true;

  if policy is null then
    raise exception 'ATAX MCP policy unavailable';
  end if;

  configured_owner := nullif(trim(policy->>'MCP_OWNER_SUBJECT'), '');
  if configured_owner is null or length(configured_owner) not between 3 and 200 then
    return jsonb_build_object('settings', policy, 'accounts', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'provider', p.provider,
    'alias', p.alias,
    'token', v.decrypted_secret,
    'accountId', p.provider_account_id,
    'metadata', p.account_metadata,
    'policyConstraints', p.policy_constraints,
    'verifiedIdentity', p.verified_identity,
    'lastProbeOk', p.last_probe_ok,
    'lastProbeAt', p.last_probe_at
  ) order by p.provider, p.alias), '[]'::jsonb)
  into accounts
  from atax_private.provider_accounts p
  join vault.decrypted_secrets v on v.id = p.vault_secret_id
  where p.enabled and p.owner_subject = configured_owner;

  return jsonb_build_object('settings', policy, 'accounts', accounts);
end;
$$;

create or replace function public.atax_mcp_upsert_provider_v2(
  owner_subject_in text,
  provider_in text,
  alias_in text,
  credential_in text,
  actor_subject_in text,
  account_id_in text default null,
  enabled_in boolean default true,
  metadata_in jsonb default '{}'::jsonb,
  policy_constraints_in jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, atax_private, vault
as $$
declare
  existing_secret uuid;
  connection_id uuid;
  operation text;
  configured_owner text;
begin
  configured_owner := atax_private.instance_owner_subject_v1();

  if owner_subject_in is distinct from configured_owner
     or actor_subject_in is distinct from configured_owner then
    raise exception 'ATAX provider owner authorization failed';
  end if;

  if provider_in is null
     or provider_in !~ '^[a-z][a-z0-9_-]{1,63}$'
     or alias_in is null
     or alias_in !~ '^[A-Z][A-Z0-9_]{0,47}$'
     or credential_in is null
     or length(credential_in) not between 16 and 8192
     or (account_id_in is not null and account_id_in !~ '^[A-Za-z0-9_-]{1,128}$')
  then
    raise exception 'Invalid ATAX MCP provider configuration';
  end if;

  select id, vault_secret_id into connection_id, existing_secret
    from atax_private.provider_accounts
   where owner_subject = configured_owner
     and provider = provider_in
     and alias = alias_in
   for update;

  if existing_secret is null then
    existing_secret := vault.create_secret(
      credential_in,
      'atax-mcp-'||provider_in||'-'||replace(configured_owner,'@','-')||'-'||alias_in,
      'ATAX MCP server-owned credential'
    );
    insert into atax_private.provider_accounts
      (owner_subject, provider, alias, vault_secret_id, provider_account_id, enabled, account_metadata, policy_constraints)
    values
      (configured_owner, provider_in, alias_in, existing_secret, account_id_in, enabled_in, coalesce(metadata_in, '{}'::jsonb), coalesce(policy_constraints_in, '{}'::jsonb))
    returning id into connection_id;
    operation := 'create';
  else
    perform vault.update_secret(existing_secret, credential_in);
    update atax_private.provider_accounts
       set provider_account_id = account_id_in,
           enabled = enabled_in,
           account_metadata = coalesce(metadata_in, account_metadata),
           policy_constraints = coalesce(policy_constraints_in, policy_constraints),
           updated_at = now()
     where id = connection_id;
    operation := 'rotate';
  end if;

  insert into atax_private.provider_credential_audit
    (actor_subject, owner_subject, account_id, provider, alias, action)
  values
    (configured_owner, configured_owner, connection_id, provider_in, alias_in, operation);

  return connection_id;
end;
$$;

create or replace function public.atax_mcp_audit_provider_test_v2(
  provider_in text,
  alias_in text,
  ok_in boolean,
  status_code_in integer,
  actor_subject_in text,
  verified_identity_in text default null,
  summary_in text default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, atax_private
as $$
declare
  configured_owner text;
  connection_id uuid;
begin
  configured_owner := atax_private.instance_owner_subject_v1();
  if actor_subject_in is distinct from configured_owner then
    raise exception 'ATAX provider owner authorization failed';
  end if;

  update atax_private.provider_accounts
     set last_probe_ok = ok_in,
         last_probe_status = status_code_in,
         last_probe_summary = summary_in,
         verified_identity = coalesce(nullif(trim(verified_identity_in), ''), verified_identity),
         last_probe_at = now(),
         updated_at = now()
   where owner_subject = configured_owner
     and provider = provider_in
     and alias = alias_in
   returning id into connection_id;

  if connection_id is null then
    raise exception 'Provider account not found';
  end if;

  insert into atax_private.provider_credential_audit
    (actor_subject, owner_subject, account_id, provider, alias, action)
  values
    (configured_owner, configured_owner, connection_id, provider_in, alias_in, 'test');
end;
$$;

create or replace function public.atax_mcp_upsert_capability_usage_v1(
  owner_subject_in text,
  provider_in text,
  alias_in text,
  capability_in text,
  snapshot_in jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, atax_private
as $$
declare
  configured_owner text;
  acct_id uuid;
begin
  configured_owner := atax_private.instance_owner_subject_v1();
  if owner_subject_in is distinct from configured_owner then
    raise exception 'ATAX provider owner authorization failed';
  end if;

  select id into acct_id
    from atax_private.provider_accounts
   where owner_subject = configured_owner and provider = provider_in and alias = alias_in;

  if acct_id is null then
    raise exception 'Provider account not found';
  end if;

  insert into atax_private.provider_capability_usage (
    owner_subject, account_id, provider, alias, capability,
    quota_total, quota_used, quota_remaining, unit,
    reset_at, observed_at, source, confidence, hard_limit, soft_limit,
    concurrency_remaining, health_state, consecutive_errors, note, updated_at
  )
  values (
    configured_owner, acct_id, provider_in, alias_in, capability_in,
    nullif(snapshot_in->>'quota_total', '')::numeric,
    nullif(snapshot_in->>'quota_used', '')::numeric,
    nullif(snapshot_in->>'quota_remaining', '')::numeric,
    coalesce(nullif(snapshot_in->>'unit', ''), 'units'),
    nullif(snapshot_in->>'reset_at', '')::timestamptz,
    coalesce(nullif(snapshot_in->>'observed_at', '')::timestamptz, now()),
    coalesce(nullif(snapshot_in->>'source', ''), 'provider_api'),
    coalesce(nullif(snapshot_in->>'confidence', ''), 'unavailable'),
    nullif(snapshot_in->>'hard_limit', '')::numeric,
    nullif(snapshot_in->>'soft_limit', '')::numeric,
    nullif(snapshot_in->>'concurrency_remaining', '')::integer,
    coalesce(nullif(snapshot_in->>'health_state', ''), 'healthy'),
    coalesce(nullif(snapshot_in->>'consecutive_errors', '')::integer, 0),
    snapshot_in->>'note',
    now()
  )
  on conflict (owner_subject, provider, alias, capability) do update set
    quota_total = excluded.quota_total,
    quota_used = excluded.quota_used,
    quota_remaining = excluded.quota_remaining,
    unit = excluded.unit,
    reset_at = excluded.reset_at,
    observed_at = excluded.observed_at,
    source = excluded.source,
    confidence = excluded.confidence,
    hard_limit = excluded.hard_limit,
    soft_limit = excluded.soft_limit,
    concurrency_remaining = excluded.concurrency_remaining,
    health_state = excluded.health_state,
    consecutive_errors = excluded.consecutive_errors,
    note = excluded.note,
    updated_at = now();
end;
$$;

create or replace function public.atax_mcp_capability_usage_list_v1(owner_subject_in text)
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
      'provider', u.provider,
      'alias', u.alias,
      'capability', u.capability,
      'quota_total', u.quota_total,
      'quota_used', u.quota_used,
      'quota_remaining', u.quota_remaining,
      'unit', u.unit,
      'reset_at', u.reset_at,
      'observed_at', u.observed_at,
      'source', u.source,
      'confidence', u.confidence,
      'hard_limit', u.hard_limit,
      'soft_limit', u.soft_limit,
      'concurrency_remaining', u.concurrency_remaining,
      'health_state', u.health_state,
      'consecutive_errors', u.consecutive_errors,
      'note', u.note
    ) order by u.provider, u.alias, u.capability), '[]'::jsonb)
    from atax_private.provider_capability_usage u
    where u.owner_subject = configured_owner
  );
end;
$$;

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

create or replace function public.atax_mcp_backup_policy_upsert_v1(
  owner_subject_in text,
  policy_in jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, atax_private
as $$
declare
  configured_owner text;
  policy_id uuid;
  row_out jsonb;
begin
  configured_owner := atax_private.instance_owner_subject_v1();
  if owner_subject_in is distinct from configured_owner then
    raise exception 'ATAX provider owner authorization failed';
  end if;

  policy_id := nullif(policy_in->>'id', '')::uuid;
  if policy_id is null then
    insert into atax_private.repo_backup_policies (
      owner_subject, name, enabled, source, destinations,
      sync_mode, schedule_cron, branch_policy, refs,
      visibility_policy, lfs_policy, artifact_policy, conflict_policy
    )
    values (
      configured_owner,
      coalesce(nullif(policy_in->>'name', ''), 'Repository Backup Policy'),
      coalesce((policy_in->>'enabled')::boolean, true),
      policy_in->'source',
      coalesce(policy_in->'destinations', '[]'::jsonb),
      coalesce(nullif(policy_in->>'syncMode', ''), 'manual'),
      nullif(policy_in->>'scheduleCron', ''),
      coalesce(nullif(policy_in->>'branchPolicy', ''), 'default_and_protected'),
      coalesce(policy_in->'refs', '["main"]'::jsonb),
      coalesce(nullif(policy_in->>'visibilityPolicy', ''), 'private_only'),
      coalesce(nullif(policy_in->>'lfsPolicy', ''), 'include_lfs_if_supported'),
      coalesce(nullif(policy_in->>'artifactPolicy', ''), 'metadata_only'),
      coalesce(nullif(policy_in->>'conflictPolicy', ''), 'fail_on_conflict')
    )
    returning id into policy_id;
  else
    update atax_private.repo_backup_policies
       set name = coalesce(nullif(policy_in->>'name', ''), name),
           enabled = coalesce((policy_in->>'enabled')::boolean, enabled),
           source = coalesce(policy_in->'source', source),
           destinations = coalesce(policy_in->'destinations', destinations),
           sync_mode = coalesce(nullif(policy_in->>'syncMode', ''), sync_mode),
           schedule_cron = nullif(policy_in->>'scheduleCron', ''),
           branch_policy = coalesce(nullif(policy_in->>'branchPolicy', ''), branch_policy),
           refs = coalesce(policy_in->'refs', refs),
           visibility_policy = coalesce(nullif(policy_in->>'visibilityPolicy', ''), visibility_policy),
           lfs_policy = coalesce(nullif(policy_in->>'lfsPolicy', ''), lfs_policy),
           artifact_policy = coalesce(nullif(policy_in->>'artifactPolicy', ''), artifact_policy),
           conflict_policy = coalesce(nullif(policy_in->>'conflictPolicy', ''), conflict_policy),
           updated_at = now()
     where id = policy_id and owner_subject = configured_owner;
    if not found then
      raise exception 'Backup policy not found';
    end if;
  end if;

  select jsonb_build_object(
    'id', p.id, 'name', p.name, 'enabled', p.enabled, 'source', p.source,
    'destinations', p.destinations, 'syncMode', p.sync_mode, 'scheduleCron', p.schedule_cron,
    'branchPolicy', p.branch_policy, 'refs', p.refs, 'visibilityPolicy', p.visibility_policy,
    'lfsPolicy', p.lfs_policy, 'artifactPolicy', p.artifact_policy, 'conflictPolicy', p.conflict_policy,
    'lastSyncAt', p.last_sync_at, 'lastVerifiedState', p.last_verified_state,
    'createdAt', p.created_at, 'updatedAt', p.updated_at
  )
  into row_out
  from atax_private.repo_backup_policies p
  where p.id = policy_id;

  return row_out;
end;
$$;

create or replace function public.atax_mcp_backup_policy_delete_v1(
  owner_subject_in text,
  policy_id_in uuid
)
returns void
language plpgsql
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

  delete from atax_private.repo_backup_policies
   where id = policy_id_in and owner_subject = configured_owner;
  if not found then
    raise exception 'Backup policy not found';
  end if;
end;
$$;

create or replace function public.atax_mcp_backup_run_record_v1(
  owner_subject_in text,
  policy_id_in uuid,
  run_in jsonb
)
returns void
language plpgsql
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

  insert into atax_private.repo_backup_runs (
    owner_subject, policy_id, ok, all_verified, source_state, destinations_state, checked_at
  )
  values (
    configured_owner,
    policy_id_in,
    coalesce((run_in->>'ok')::boolean, false),
    coalesce((run_in->>'allVerified')::boolean, false),
    coalesce(run_in->'sourceState', '{}'::jsonb),
    coalesce(run_in->'destinations', '[]'::jsonb),
    now()
  );

  update atax_private.repo_backup_policies
     set last_sync_at = now(),
         last_verified_state = run_in,
         updated_at = now()
   where id = policy_id_in and owner_subject = configured_owner;
end;
$$;

create or replace function public.atax_mcp_routing_execution_record_v1(
  owner_subject_in text,
  execution_in jsonb
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, atax_private
as $$
declare
  configured_owner text;
  exec_id uuid;
begin
  configured_owner := atax_private.instance_owner_subject_v1();
  if owner_subject_in is distinct from configured_owner then
    raise exception 'ATAX provider owner authorization failed';
  end if;

  insert into atax_private.routing_executions (
    owner_subject, router_kind, capability, tier, execution_mode,
    provider, alias, execution_id, external_run_id, status,
    weight, reason, estimated_usage, actual_usage, evidence, cleanup_verified
  )
  values (
    configured_owner,
    coalesce(nullif(execution_in->>'router_kind', ''), 'ci_cd'),
    coalesce(nullif(execution_in->>'capability', ''), 'ci_cd'),
    coalesce(nullif(execution_in->>'tier', ''), 'B_EXTERNAL_CI'),
    coalesce(nullif(execution_in->>'execution_mode', ''), 'provider_ci'),
    execution_in->>'provider',
    execution_in->>'alias',
    execution_in->>'execution_id',
    execution_in->>'external_run_id',
    coalesce(nullif(execution_in->>'status', ''), 'dispatched'),
    nullif(execution_in->>'weight', '')::numeric,
    execution_in->>'reason',
    coalesce(execution_in->'estimated_usage', '{}'::jsonb),
    coalesce(execution_in->'actual_usage', '{}'::jsonb),
    coalesce(execution_in->'evidence', '{}'::jsonb),
    (execution_in->>'cleanup_verified')::boolean
  )
  returning id into exec_id;

  return exec_id;
end;
$$;

create or replace function public.atax_mcp_routing_executions_list_v1(
  owner_subject_in text,
  limit_in integer default 30
)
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
      'id', e.id,
      'routerKind', e.router_kind,
      'capability', e.capability,
      'tier', e.tier,
      'executionMode', e.execution_mode,
      'provider', e.provider,
      'alias', e.alias,
      'executionId', e.execution_id,
      'externalRunId', e.external_run_id,
      'status', e.status,
      'weight', e.weight,
      'reason', e.reason,
      'estimatedUsage', e.estimated_usage,
      'actualUsage', e.actual_usage,
      'evidence', e.evidence,
      'cleanupVerified', e.cleanup_verified,
      'createdAt', e.created_at,
      'updatedAt', e.updated_at
    ) order by e.created_at desc), '[]'::jsonb)
    from (
      select * from atax_private.routing_executions
       where owner_subject = configured_owner
       order by created_at desc
       limit greatest(1, least(coalesce(limit_in, 30), 100))
    ) e
  );
end;
$$;

revoke all on function public.atax_mcp_upsert_provider_v2(text,text,text,text,text,text,boolean,jsonb,jsonb) from public, anon, authenticated;
revoke all on function public.atax_mcp_audit_provider_test_v2(text,text,boolean,integer,text,text,text) from public, anon, authenticated;
revoke all on function public.atax_mcp_upsert_capability_usage_v1(text,text,text,text,jsonb) from public, anon, authenticated;
revoke all on function public.atax_mcp_capability_usage_list_v1(text) from public, anon, authenticated;
revoke all on function public.atax_mcp_backup_policies_list_v1(text) from public, anon, authenticated;
revoke all on function public.atax_mcp_backup_policy_upsert_v1(text,jsonb) from public, anon, authenticated;
revoke all on function public.atax_mcp_backup_policy_delete_v1(text,uuid) from public, anon, authenticated;
revoke all on function public.atax_mcp_backup_run_record_v1(text,uuid,jsonb) from public, anon, authenticated;
revoke all on function public.atax_mcp_routing_execution_record_v1(text,jsonb) from public, anon, authenticated;
revoke all on function public.atax_mcp_routing_executions_list_v1(text,integer) from public, anon, authenticated;

grant execute on function public.atax_mcp_upsert_provider_v2(text,text,text,text,text,text,boolean,jsonb,jsonb) to atax_mcp_config_admin, atax_mcp_maintainer;
grant execute on function public.atax_mcp_audit_provider_test_v2(text,text,boolean,integer,text,text,text) to atax_mcp_config_admin, atax_mcp_maintainer;
grant execute on function public.atax_mcp_upsert_capability_usage_v1(text,text,text,text,jsonb) to atax_mcp_config_admin, atax_mcp_maintainer;
grant execute on function public.atax_mcp_capability_usage_list_v1(text) to atax_mcp_config_admin, atax_mcp_maintainer;
grant execute on function public.atax_mcp_backup_policies_list_v1(text) to atax_mcp_config_admin, atax_mcp_maintainer;
grant execute on function public.atax_mcp_backup_policy_upsert_v1(text,jsonb) to atax_mcp_config_admin, atax_mcp_maintainer;
grant execute on function public.atax_mcp_backup_policy_delete_v1(text,uuid) to atax_mcp_config_admin, atax_mcp_maintainer;
grant execute on function public.atax_mcp_backup_run_record_v1(text,uuid,jsonb) to atax_mcp_config_admin, atax_mcp_maintainer;
grant execute on function public.atax_mcp_routing_execution_record_v1(text,jsonb) to atax_mcp_config_admin, atax_mcp_maintainer;
grant execute on function public.atax_mcp_routing_executions_list_v1(text,integer) to atax_mcp_config_admin, atax_mcp_maintainer;
