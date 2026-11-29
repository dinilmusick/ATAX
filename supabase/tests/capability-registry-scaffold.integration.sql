begin;

do $$
begin
  if to_regclass('public.capabilities') is null then
    raise exception 'capabilities table missing';
  end if;
  if to_regclass('public.capability_skills') is null then
    raise exception 'capability_skills table missing';
  end if;
  if to_regclass('public.capability_endpoints') is null then
    raise exception 'capability_endpoints table missing';
  end if;
  if to_regclass('public.capability_mcp_servers') is null then
    raise exception 'capability_mcp_servers table missing';
  end if;
  if to_regclass('public.capability_mcp_tools') is null then
    raise exception 'capability_mcp_tools table missing';
  end if;
  if to_regclass('public.capability_mcp_exports') is null then
    raise exception 'capability_mcp_exports table missing';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'atax_mcp_capabilities_search_v1'
  ) then
    raise exception 'atax_mcp_capabilities_search_v1 RPC missing';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'capability_endpoints'
      and column_name = 'confirmation_required'
  ) then
    raise exception 'capability_endpoints.confirmation_required column missing';
  end if;

  raise notice 'PASS: capability registry scaffold tables, columns, and discovery RPC verified';
end $$;

rollback;
