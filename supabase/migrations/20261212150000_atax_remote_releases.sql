-- ATAX Remote Supabase-Direct Self-Update & Rollback Registry
-- Allows macOS, Linux, and Android ATAX Remote workers to check for updates
-- directly against Supabase (no Cloudflare Worker required), verify integrity,
-- and record update/rollback outcomes.

create table if not exists public.atax_remote_releases (
  id uuid primary key default gen_random_uuid(),
  channel text not null default 'stable',
  platform text not null default 'all',
  version text not null,
  git_ref text not null default 'main',
  commit_sha text not null,
  repo_url text not null default 'https://github.com/dinilmusick/ATAX.git',
  download_url text,
  sha256 text,
  min_node_major integer not null default 18,
  release_notes text not null default '',
  is_active boolean not null default true,
  published_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint atax_remote_releases_channel_check check (channel in ('stable', 'beta', 'main')),
  constraint atax_remote_releases_platform_check check (platform in ('all', 'darwin', 'linux', 'android'))
);

create unique index if not exists idx_atax_remote_releases_channel_platform_sha
  on public.atax_remote_releases (channel, platform, commit_sha);

create index if not exists idx_atax_remote_releases_active_lookup
  on public.atax_remote_releases (channel, is_active, published_at desc);

create table if not exists public.atax_remote_update_events (
  id uuid primary key default gen_random_uuid(),
  worker_id text not null,
  platform text not null default 'unknown',
  from_sha text,
  to_sha text not null,
  status text not null,
  error_message text,
  created_at timestamptz not null default now(),
  constraint atax_remote_update_events_status_check check (status in ('started', 'pending_verification', 'healthy', 'rolled_back', 'failed'))
);

create index if not exists idx_atax_remote_update_events_worker_created
  on public.atax_remote_update_events (worker_id, created_at desc);

alter table public.atax_remote_releases enable row level security;
alter table public.atax_remote_update_events enable row level security;

-- Public read access to active release manifests so ATAX Remote daemons can
-- check for updates directly via Supabase PostgREST with only the anon key.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'atax_remote_releases'
      and policyname = 'atax_remote_releases_anon_read_active'
  ) then
    create policy atax_remote_releases_anon_read_active
      on public.atax_remote_releases
      for select
      to anon, authenticated
      using (is_active = true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'atax_remote_update_events'
      and policyname = 'atax_remote_update_events_anon_insert'
  ) then
    create policy atax_remote_update_events_anon_insert
      on public.atax_remote_update_events
      for insert
      to anon, authenticated
      with check (length(trim(worker_id)) >= 2 and length(trim(to_sha)) >= 7);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'atax_remote_releases'
  ) then
    alter publication supabase_realtime add table public.atax_remote_releases;
  end if;
end $$;
