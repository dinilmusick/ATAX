-- Allow persistent browser sessions (up to 90 days; app default 30 days) for whole-app Supabase Google / passkey login
create or replace function atax_private.create_instance_session_v1(
  session_hash_in text,
  expires_at_in timestamptz
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, atax_private
as $$
begin
  if session_hash_in is null or session_hash_in !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid instance session identifier';
  end if;
  if expires_at_in is null or expires_at_in <= now() or expires_at_in > now() + interval '90 days' then
    raise exception 'Invalid instance session expiry';
  end if;

  delete from atax_private.instance_sessions
   where expires_at <= now() or revoked_at is not null;

  insert into atax_private.instance_sessions(session_hash, expires_at, last_seen_at)
  values(session_hash_in, expires_at_in, now());
end;
$$;

revoke all on function atax_private.create_instance_session_v1(text, timestamptz) from public, anon, authenticated, atax_mcp_config_admin, atax_mcp_maintainer, atax_socket_restricted;
