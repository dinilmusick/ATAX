-- Single-subrequest theme pack object discovery RPC for Cloudflare Workers free-tier safety.
create or replace function public.atax_list_theme_pack_objects(p_prefix text default 'theme-packs/')
returns table (
  name text,
  id uuid,
  metadata jsonb
)
language sql
security definer
set search_path = storage, public
as $$
  select o.name, o.id, o.metadata
  from storage.objects o
  where o.bucket_id = 'atax-theme-packs'
    and o.name like (coalesce(nullif(p_prefix, ''), 'theme-packs/') || '%')
  order by o.name asc
  limit 5000;
$$;

revoke all on function public.atax_list_theme_pack_objects(text) from public, anon, authenticated;
grant execute on function public.atax_list_theme_pack_objects(text) to service_role;
