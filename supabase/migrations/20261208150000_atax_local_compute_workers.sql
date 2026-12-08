-- ATAX Local Compute Workers & Job Queue
-- Enables outbound local machine daemons (macOS Monterey Intel, Ubuntu, etc.)
-- to register with the stateless Cloudflare Worker MCP server and execute
-- git checkout, build, test, and deploy jobs without port forwarding.

create table if not exists public.atax_local_workers (
  worker_id text primary key,
  hostname text not null default '',
  platform text not null default '',
  arch text not null default '',
  os_release text not null default '',
  cpus integer not null default 1,
  workspace_root text not null default '',
  status text not null default 'idle' check (status in ('idle', 'busy', 'offline')),
  current_job_id text,
  capabilities jsonb not null default '[]'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  connected_at timestamptz not null default now(),
  last_heartbeat_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_atax_local_workers_heartbeat
  on public.atax_local_workers (last_heartbeat_at desc);

create table if not exists public.atax_local_worker_jobs (
  job_id text primary key,
  repo_url text not null,
  repo_name text not null,
  ref text not null default 'main',
  steps jsonb not null default '[]'::jsonb,
  env jsonb not null default '{}'::jsonb,
  preferred_worker_id text,
  worker_id text,
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  cancel_requested boolean not null default false,
  step_results jsonb not null default '[]'::jsonb,
  logs jsonb not null default '[]'::jsonb,
  exit_code integer,
  error text,
  timeout_ms integer not null default 900000,
  created_by text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists idx_atax_local_worker_jobs_status_created
  on public.atax_local_worker_jobs (status, created_at asc);

create index if not exists idx_atax_local_worker_jobs_worker
  on public.atax_local_worker_jobs (worker_id, status);

alter table public.atax_local_workers enable row level security;
alter table public.atax_local_worker_jobs enable row level security;
