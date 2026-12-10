-- ATAX Remote Control Plane: Central Configuration, Effective State,
-- Persistent Application Instances, Endpoint Registry, and Audit Records.
--
-- Preserves all existing tables (atax_local_workers, atax_local_worker_jobs,
-- atax_local_worker_tokens, atax_worker_enrollments) without breaking changes.
-- Supabase stores durable control-plane and routing metadata only; application
-- HTTP traffic never passes through Supabase.

create table if not exists public.atax_remote_configs (
  worker_id text primary key,
  schema_version integer not null default 1 check (schema_version >= 1),
  revision integer not null default 1 check (revision >= 1),
  access_mode text not null default 'restricted_application'
    check (access_mode in ('restricted_application', 'trusted_machine')),
  desired_config jsonb not null default '{}'::jsonb,
  idempotency_key text,
  updated_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_atax_remote_configs_updated_at
  on public.atax_remote_configs (updated_at desc);

create table if not exists public.atax_remote_config_revisions (
  id text primary key,
  worker_id text not null,
  revision integer not null check (revision >= 1),
  schema_version integer not null default 1,
  access_mode text not null default 'restricted_application'
    check (access_mode in ('restricted_application', 'trusted_machine')),
  config_snapshot jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'applied', 'rejected', 'failed', 'rolled_back')),
  apply_error text,
  rollback_of_revision integer,
  idempotency_key text,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  unique (worker_id, revision)
);

create index if not exists idx_atax_remote_config_revisions_worker_rev
  on public.atax_remote_config_revisions (worker_id, revision desc);

create unique index if not exists idx_atax_remote_config_revisions_idempotency
  on public.atax_remote_config_revisions (worker_id, idempotency_key)
  where idempotency_key is not null;

create table if not exists public.atax_remote_effective_states (
  worker_id text primary key,
  desired_revision integer not null default 0,
  applied_revision integer not null default 0,
  last_known_good_revision integer not null default 0,
  apply_status text not null default 'pending'
    check (apply_status in ('pending', 'applied', 'rejected', 'failed', 'rolled_back')),
  apply_error text,
  effective_config jsonb not null default '{}'::jsonb,
  machine_capabilities jsonb not null default '{}'::jsonb,
  permission_report jsonb not null default '{}'::jsonb,
  helper_status jsonb not null default '{}'::jsonb,
  reported_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_atax_remote_effective_states_reported
  on public.atax_remote_effective_states (reported_at desc);

create table if not exists public.atax_remote_app_instances (
  instance_id text primary key,
  app_id text not null,
  worker_id text not null,
  repo_url text not null,
  repo_name text not null,
  ref text not null default 'main',
  install_cmd text not null default '',
  build_cmd text not null default '',
  start_cmd text not null,
  working_subdir text not null default '',
  port integer check (port is null or (port >= 1024 and port <= 65535)),
  health_path text not null default '/health',
  env jsonb not null default '{}'::jsonb,
  declared_endpoints jsonb not null default '[]'::jsonb,
  desired_state text not null default 'running'
    check (desired_state in ('running', 'stopped', 'removed')),
  state text not null default 'provisioning'
    check (state in ('provisioning', 'starting', 'running', 'stopping', 'stopped', 'failed')),
  pid integer,
  restart_count integer not null default 0 check (restart_count >= 0),
  last_exit_code integer,
  last_error text,
  health_status text not null default 'unknown'
    check (health_status in ('healthy', 'unhealthy', 'unknown', 'stopped')),
  last_health_check_at timestamptz,
  recent_logs jsonb not null default '[]'::jsonb,
  deploy_revision integer not null default 1 check (deploy_revision >= 1),
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_atax_remote_app_instances_worker_state
  on public.atax_remote_app_instances (worker_id, desired_state, state);

create index if not exists idx_atax_remote_app_instances_app_id
  on public.atax_remote_app_instances (app_id, state);

create table if not exists public.atax_remote_endpoints (
  endpoint_id text primary key,
  app_id text not null,
  instance_id text not null references public.atax_remote_app_instances(instance_id) on delete cascade,
  worker_id text not null,
  name text not null default 'default',
  protocol text not null default 'http' check (protocol in ('http', 'https')),
  local_host text not null default '127.0.0.1',
  local_port integer not null check (local_port >= 1024 and local_port <= 65535),
  base_path text not null default '/',
  health_path text not null default '/health',
  discovery_method text not null default 'declared'
    check (discovery_method in ('declared', 'verified_manifest')),
  exposure_mode text not null default 'atax_authenticated'
    check (exposure_mode in ('atax_authenticated', 'owner_only')),
  verified boolean not null default false,
  health_status text not null default 'unknown'
    check (health_status in ('healthy', 'unhealthy', 'unknown', 'stopped')),
  last_verified_at timestamptz,
  last_error text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (instance_id, name)
);

create index if not exists idx_atax_remote_endpoints_routing
  on public.atax_remote_endpoints (app_id, verified, health_status);

create index if not exists idx_atax_remote_endpoints_worker
  on public.atax_remote_endpoints (worker_id, instance_id);

create table if not exists public.atax_remote_audit_logs (
  audit_id text primary key,
  worker_id text,
  actor text not null default '',
  action text not null,
  target_type text not null default 'remote',
  target_id text,
  revision integer,
  outcome text not null default 'ok',
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_atax_remote_audit_logs_worker_created
  on public.atax_remote_audit_logs (worker_id, created_at desc);

alter table public.atax_remote_configs enable row level security;
alter table public.atax_remote_config_revisions enable row level security;
alter table public.atax_remote_effective_states enable row level security;
alter table public.atax_remote_app_instances enable row level security;
alter table public.atax_remote_endpoints enable row level security;
alter table public.atax_remote_audit_logs enable row level security;

-- Publish control-plane state tables to Supabase Realtime so Remotes receive
-- push updates over their outbound SSE channel with zero polling.
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'atax_remote_configs',
    'atax_remote_app_instances',
    'atax_remote_endpoints'
  ] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = tbl
    ) then
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    end if;
  end loop;
end $$;
