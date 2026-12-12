-- ATAX Remote 30-Day Two-Way Message Board
--
-- Single unified message stream per worker (macOS desktop + Android APK + ATAX MCP clients).
-- Messages carry an explicit 30-day rolling expiration window (expires_at = created_at + 30 days)
-- and are published over Supabase Realtime for zero-polling push delivery.

create table if not exists public.atax_remote_messages (
  id text primary key,
  worker_id text not null,
  sender_type text not null
    check (sender_type in ('mcp_agent', 'device_user', 'owner')),
  sender_label text not null default '',
  body text not null
    check (char_length(body) >= 1 and char_length(body) <= 8000),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days')
);

create index if not exists idx_atax_remote_messages_worker_created
  on public.atax_remote_messages (worker_id, created_at desc);

create index if not exists idx_atax_remote_messages_expires_at
  on public.atax_remote_messages (expires_at);

alter table public.atax_remote_messages enable row level security;

-- Lock down direct anon/authenticated access; Worker uses service_role via Data API.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'atax_remote_messages'
      and policyname = 'atax_remote_messages_deny_all_public'
  ) then
    create policy atax_remote_messages_deny_all_public
      on public.atax_remote_messages
      for all
      using (false)
      with check (false);
  end if;
end $$;

-- Helper to prune messages older than their 30-day rolling window.
create or replace function public.prune_expired_atax_remote_messages()
returns integer
language plpgsql
security definer
as $$
declare
  deleted_count integer;
begin
  delete from public.atax_remote_messages
  where expires_at <= now();
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

-- Add table to Supabase Realtime publication for live SSE delivery to workers.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'atax_remote_messages'
    ) then
      alter publication supabase_realtime add table public.atax_remote_messages;
    end if;
  end if;
end $$;
