-- Capability registry scaffold: semantic capabilities compose existing skills/assets
-- with external APIs, MCP connections, and generated MCP exports.
create table if not exists public.capabilities (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name text not null check (length(name) between 1 and 200),
  description text not null default '',
  status text not null default 'active' check (status in ('active','disabled','deprecated')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.capability_skills (
  capability_id uuid not null references public.capabilities(id) on delete cascade,
  skill_id bigint not null references public.skills(id) on delete cascade,
  role text not null default 'supporting',
  priority integer not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  primary key (capability_id, skill_id)
);

create table if not exists public.capability_endpoints (
  id uuid primary key default gen_random_uuid(),
  capability_id uuid not null references public.capabilities(id) on delete cascade,
  slug text not null,
  name text not null,
  description text not null default '',
  method text not null check (method in ('GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS')),
  url_template text not null,
  input_schema jsonb not null default '{}'::jsonb,
  output_schema jsonb not null default '{}'::jsonb,
  auth_reference text,
  side_effect text not null default 'read' check (side_effect in ('read','write','destructive')),
  idempotent boolean not null default false,
  mcp_exposed boolean not null default false,
  confirmation_required boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  unique(capability_id, slug)
);

create table if not exists public.capability_mcp_servers (
  id uuid primary key default gen_random_uuid(),
  capability_id uuid not null references public.capabilities(id) on delete cascade,
  slug text not null,
  name text not null,
  description text not null default '',
  server_uri text not null,
  transport text not null default 'streamable-http',
  auth_reference text,
  status text not null default 'active' check (status in ('active','disabled','deprecated')),
  metadata jsonb not null default '{}'::jsonb,
  unique(capability_id, slug)
);

create table if not exists public.capability_mcp_tools (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null references public.capability_mcp_servers(id) on delete cascade,
  name text not null,
  description text not null default '',
  input_schema jsonb not null default '{}'::jsonb,
  output_schema jsonb not null default '{}'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  unique(server_id, name)
);

create table if not exists public.capability_mcp_exports (
  id uuid primary key default gen_random_uuid(),
  capability_id uuid not null references public.capabilities(id) on delete cascade,
  slug text not null unique,
  name text not null,
  description text not null default '',
  transport text not null default 'streamable-http',
  endpoint_ids uuid[] not null default '{}',
  enabled boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists capability_skills_skill_idx on public.capability_skills(skill_id);
create index if not exists capability_endpoints_capability_idx on public.capability_endpoints(capability_id);
create index if not exists capability_mcp_servers_capability_idx on public.capability_mcp_servers(capability_id);
create index if not exists capability_mcp_tools_server_idx on public.capability_mcp_tools(server_id);
create index if not exists capability_mcp_exports_capability_idx on public.capability_mcp_exports(capability_id);

alter table public.capabilities enable row level security;
alter table public.capability_skills enable row level security;
alter table public.capability_endpoints enable row level security;
alter table public.capability_mcp_servers enable row level security;
alter table public.capability_mcp_tools enable row level security;
alter table public.capability_mcp_exports enable row level security;

create or replace function public.atax_mcp_capabilities_search_v1(query_in text default null)
returns setof jsonb language sql stable security definer
set search_path = pg_catalog, public as $function$
  select jsonb_build_object(
    'id',c.id,'slug',c.slug,'name',c.name,'description',c.description,
    'status',c.status,
    'skill_count',(select count(*) from public.capability_skills x where x.capability_id=c.id),
    'endpoint_count',(select count(*) from public.capability_endpoints x where x.capability_id=c.id),
    'mcp_server_count',(select count(*) from public.capability_mcp_servers x where x.capability_id=c.id),
    'mcp_export_count',(select count(*) from public.capability_mcp_exports x where x.capability_id=c.id and x.enabled)
  )
  from public.capabilities c
  where c.status='active' and (
    nullif(btrim(query_in),'') is null or
    lower(c.name) like '%'||lower(btrim(query_in))||'%' or
    lower(c.slug) like '%'||lower(btrim(query_in))||'%' or
    lower(c.description) like '%'||lower(btrim(query_in))||'%'
  ) order by c.name;
$function$;

grant execute on function public.atax_mcp_capabilities_search_v1(text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
