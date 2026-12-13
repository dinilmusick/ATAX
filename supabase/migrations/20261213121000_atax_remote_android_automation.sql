-- ATAX Remote Android Phone Automation: Durable Command Queue, Receipts & Capabilities
--
-- Extends ATAX Remote control plane with durable, auditable Android automation commands
-- and device capability/AccessibilityService status snapshots.
-- Enforces strict RLS (deny-all public; server-side service_role only), typed action
-- allowlist, bounded retention for accessibility outputs, and Supabase Realtime push.

create table if not exists public.atax_remote_android_commands (
  command_id text primary key,
  worker_id text not null,
  action text not null
    check (action in (
      'list_apps',
      'launch_app',
      'open_url',
      'accessibility_status',
      'ui_inspect',
      'ui_click',
      'ui_scroll',
      'ui_swipe',
      'ui_input_text',
      'ui_focus',
      'ui_navigate',
      'ui_wait_for'
    )),
  args jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in (
      'queued',
      'dispatched',
      'accepted',
      'running',
      'succeeded',
      'failed',
      'expired',
      'cancelled',
      'requires_user_action'
    )),
  requested_by text not null default 'atax',
  idempotency_key text,
  timeout_ms integer not null default 15000
    check (timeout_ms >= 1000 and timeout_ms <= 60000),
  requires_confirmation boolean not null default false,
  result jsonb,
  error_code text,
  error_message text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '2 minutes'),
  dispatched_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  retention_expires_at timestamptz not null default (now() + interval '24 hours')
);

create index if not exists idx_atax_remote_android_commands_worker_created
  on public.atax_remote_android_commands (worker_id, created_at desc);

create index if not exists idx_atax_remote_android_commands_worker_status
  on public.atax_remote_android_commands (worker_id, status, expires_at);

create index if not exists idx_atax_remote_android_commands_retention
  on public.atax_remote_android_commands (retention_expires_at);

create unique index if not exists idx_atax_remote_android_commands_idempotency
  on public.atax_remote_android_commands (worker_id, idempotency_key)
  where idempotency_key is not null;

create table if not exists public.atax_remote_android_capabilities (
  worker_id text primary key,
  accessibility_enabled boolean not null default false,
  accessibility_service_running boolean not null default false,
  foreground_active boolean not null default false,
  active_command_id text,
  active_action text,
  installed_app_count integer not null default 0
    check (installed_app_count >= 0),
  supported_actions jsonb not null default '[]'::jsonb,
  message_formats jsonb not null default '["plain_text","markdown","html"]'::jsonb,
  android_sdk integer,
  device_model text,
  revoked_at timestamptz,
  reported_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.atax_remote_android_commands enable row level security;
alter table public.atax_remote_android_capabilities enable row level security;

-- Lock down direct anon/authenticated access; ATAX Worker enforces owner & device-token
-- authorization via service_role Data API.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'atax_remote_android_commands'
      and policyname = 'atax_remote_android_commands_deny_all_public'
  ) then
    create policy atax_remote_android_commands_deny_all_public
      on public.atax_remote_android_commands
      for all
      using (false)
      with check (false);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'atax_remote_android_capabilities'
      and policyname = 'atax_remote_android_capabilities_deny_all_public'
  ) then
    create policy atax_remote_android_capabilities_deny_all_public
      on public.atax_remote_android_capabilities
      for all
      using (false)
      with check (false);
  end if;
end $$;

-- Helper to expire stale in-flight commands and prune records past bounded retention.
create or replace function public.prune_expired_atax_remote_android_commands()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted_count integer;
begin
  update public.atax_remote_android_commands
  set status = 'expired',
      error_code = coalesce(error_code, 'COMMAND_EXPIRED'),
      error_message = coalesce(error_message, 'Command expired before completion'),
      completed_at = coalesce(completed_at, now())
  where status in ('queued', 'dispatched', 'accepted', 'running')
    and expires_at <= now();

  delete from public.atax_remote_android_commands
  where retention_expires_at <= now();

  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

-- Add commands table to Supabase Realtime publication for zero-polling SSE delivery.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'atax_remote_android_commands'
    ) then
      alter publication supabase_realtime add table public.atax_remote_android_commands;
    end if;
  end if;
end $$;
