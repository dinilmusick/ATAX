-- Durable, principal-scoped MCP session -> Working Brain bindings.
-- The Worker is stateless: never keep session selection in an isolate-local Map.

create schema if not exists atax_private;

create table if not exists atax_private.mcp_working_brain_sessions (
  owner_subject text not null,
  session_id text not null,
  working_brain_id text not null,
  selected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_subject, session_id),
  constraint mcp_working_brain_sessions_owner_nonempty check (length(owner_subject) between 1 and 256),
  constraint mcp_working_brain_sessions_session_nonempty check (length(session_id) between 1 and 160),
  constraint mcp_working_brain_sessions_brain_nonempty check (length(working_brain_id) between 1 and 160)
);

revoke all on table atax_private.mcp_working_brain_sessions from public, anon, authenticated;

create or replace function public.atax_working_brain_session_get_v1(
  owner_subject_in text,
  session_id_in text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, atax_private
as $$
declare
  configured_owner text;
  binding jsonb;
begin
  configured_owner := atax_private.instance_owner_subject_v1();
  if owner_subject_in is null or owner_subject_in is distinct from configured_owner then
    raise exception 'Working Brain session owner authorization failed';
  end if;
  if session_id_in is null or length(session_id_in) not between 1 and 160 then
    raise exception 'A stable MCP session identity is required';
  end if;

  select jsonb_build_object(
    'principal_id', owner_subject,
    'session_id', session_id,
    'working_brain_id', working_brain_id,
    'workingBrainId', working_brain_id,
    'selected_at', selected_at,
    'updated_at', updated_at
  )
  into binding
  from atax_private.mcp_working_brain_sessions
  where owner_subject = configured_owner and session_id = session_id_in;

  return binding;
end;
$$;

create or replace function public.atax_working_brain_session_select_v1(
  owner_subject_in text,
  session_id_in text,
  working_brain_id_in text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, atax_private
as $$
declare
  configured_owner text;
  saved jsonb;
begin
  configured_owner := atax_private.instance_owner_subject_v1();
  if owner_subject_in is null or owner_subject_in is distinct from configured_owner then
    raise exception 'Working Brain session owner authorization failed';
  end if;
  if session_id_in is null or length(session_id_in) not between 1 and 160 then
    raise exception 'A stable MCP session identity is required';
  end if;
  if working_brain_id_in is null or length(working_brain_id_in) not between 1 and 160 then
    raise exception 'A valid Working Brain ID is required';
  end if;

  insert into atax_private.mcp_working_brain_sessions (
    owner_subject, session_id, working_brain_id, selected_at, updated_at
  ) values (
    configured_owner, session_id_in, working_brain_id_in, now(), now()
  )
  on conflict (owner_subject, session_id) do update set
    working_brain_id = excluded.working_brain_id,
    selected_at = now(),
    updated_at = now()
  returning jsonb_build_object(
    'principal_id', owner_subject,
    'session_id', session_id,
    'working_brain_id', working_brain_id,
    'workingBrainId', working_brain_id,
    'selected_at', selected_at,
    'updated_at', updated_at
  ) into saved;

  return saved;
end;
$$;

revoke all on function public.atax_working_brain_session_get_v1(text,text) from public, anon, authenticated;
revoke all on function public.atax_working_brain_session_select_v1(text,text,text) from public, anon, authenticated;
grant execute on function public.atax_working_brain_session_get_v1(text,text) to service_role;
grant execute on function public.atax_working_brain_session_select_v1(text,text,text) to service_role;
