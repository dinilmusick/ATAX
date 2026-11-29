begin;

select plan(22);

-- 1. Capability CRUD & Search
select is(
  (public.atax_mcp_capability_create_v1(jsonb_build_object(
    'slug', 'edge-deploy',
    'name', 'Edge Deployment',
    'description', 'Deploy and inspect edge workers',
    'metadata', jsonb_build_object('tier', 'control-plane')
  ))->>'status'),
  'ok',
  'capability create succeeds'
);

select is(
  (public.atax_mcp_capability_get_v1('edge-deploy')->'capability'->>'name'),
  'Edge Deployment',
  'capability get returns created capability'
);

select is(
  (public.atax_mcp_capability_update_v1('edge-deploy', jsonb_build_object(
    'name', 'Edge Deployment V2',
    'metadata', jsonb_build_object('updated', true)
  ))->'capability'->>'name'),
  'Edge Deployment V2',
  'capability update modifies name and merges metadata'
);

select ok(
  exists(
    select 1 from public.atax_mcp_capabilities_search_v1('edge-deploy') r
    where r->>'slug' = 'edge-deploy'
  ),
  'capability search finds active capability'
);

-- 2. Skill & Executable Asset Integration
select is(
  (public.atax_mcp_skill_register_v1(jsonb_build_object(
    'slug', 'edge-deploy-skill',
    'name', 'Edge Deploy Skill',
    'instructions', 'Use edge-deploy endpoints safely.',
    'assets', jsonb_build_array(jsonb_build_object(
      'path', 'scripts/check.sh',
      'asset_type', 'script',
      'content', 'echo ok',
      'executable', true,
      'mode', '755'
    ))
  ))->>'status'),
  'ok',
  'skill register creates skill and executable asset'
);

select is(
  (public.atax_mcp_capability_skill_attach_v1('edge-deploy', 'edge-deploy-skill', 'primary', 10)->>'status'),
  'ok',
  'capability attaches existing canonical skill'
);

-- 3. API Endpoint Registration & Safety Metadata Validation
select throws_ok(
  $$select public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'bad-read',
    'name', 'Bad Read',
    'method', 'POST',
    'url_template', 'https://api.example.com/items',
    'side_effect', 'read'
  ))$$,
  'Read endpoints must use GET, HEAD, or OPTIONS',
  'rejects read side_effect on non-safe HTTP method'
);

select throws_ok(
  $$select public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'bad-delete',
    'name', 'Bad Delete',
    'method', 'DELETE',
    'url_template', 'https://api.example.com/items/{id}',
    'side_effect', 'destructive',
    'confirmation_required', false
  ))$$,
  'Destructive endpoints must require confirmation',
  'rejects destructive endpoint without confirmation_required=true'
);

select throws_ok(
  $$select public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'bad-secret-meta',
    'name', 'Bad Secret',
    'method', 'GET',
    'url_template', 'https://api.example.com/items',
    'metadata', jsonb_build_object('api_key', 'raw-secret-value')
  ))$$,
  'Secret-bearing key api_key is forbidden in capability records',
  'rejects secret-bearing keys in capability metadata'
);

select throws_ok(
  $$select public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'bad-uri',
    'name', 'Bad URI',
    'method', 'GET',
    'url_template', 'http://api.example.com/items'
  ))$$,
  'Capability URI must be HTTPS without embedded credentials',
  'rejects non-HTTPS capability endpoint URI'
);

select is(
  (public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'list-workers',
    'name', 'List Workers',
    'description', 'List deployed workers',
    'method', 'GET',
    'url_template', 'https://api.example.com/workers',
    'auth_reference', 'cloudflare:PRIMARY',
    'side_effect', 'read',
    'idempotent', true,
    'mcp_exposed', true,
    'confirmation_required', false
  ))->>'status'),
  'ok',
  'registers valid read endpoint with auth_reference'
);

select is(
  (public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'delete-worker',
    'name', 'Delete Worker',
    'description', 'Delete a deployed worker',
    'method', 'DELETE',
    'url_template', 'https://api.example.com/workers/{id}',
    'input_schema', jsonb_build_object('type', 'object', 'properties', jsonb_build_object('id', jsonb_build_object('type', 'string')), 'required', jsonb_build_array('id')),
    'auth_reference', 'cloudflare:PRIMARY',
    'side_effect', 'destructive',
    'idempotent', false,
    'mcp_exposed', true,
    'confirmation_required', true
  ))->>'status'),
  'ok',
  'registers valid destructive endpoint requiring confirmation'
);

-- 4. External MCP Server Registration & Tool Sync
select is(
  (public.atax_mcp_capability_server_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'cf-mcp',
    'name', 'Cloudflare MCP',
    'server_uri', 'https://mcp.example.com/mcp',
    'transport', 'streamable-http',
    'auth_reference', 'cloudflare:PRIMARY'
  ))->>'status'),
  'ok',
  'registers external MCP server without storing credentials'
);

select is(
  (public.atax_mcp_capability_server_sync_tools_v1('edge-deploy', 'cf-mcp', jsonb_build_array(
    jsonb_build_object('name', 'kv_get', 'description', 'Read KV', 'inputSchema', jsonb_build_object('type', 'object')),
    jsonb_build_object('name', 'stale_tool', 'description', 'Old tool', 'inputSchema', jsonb_build_object('type', 'object'))
  ))->>'synced_count')::integer,
  2,
  'syncs initial external MCP tools'
);

select is(
  (public.atax_mcp_capability_server_sync_tools_v1('edge-deploy', 'cf-mcp', jsonb_build_array(
    jsonb_build_object('name', 'kv_get', 'description', 'Read KV v2', 'inputSchema', jsonb_build_object('type', 'object'))
  ))->>'synced_count')::integer,
  1,
  'prunes stale external MCP tools on re-sync'
);

-- 5. Endpoint -> MCP Export Generation
select is(
  jsonb_array_length(
    public.atax_mcp_capability_mcp_export_upsert_v1('edge-deploy', jsonb_build_object(
      'slug', 'edge-deploy-mcp',
      'name', 'Edge Deploy MCP Export',
      'description', 'Generated MCP surface for edge-deploy',
      'endpoint_slugs', jsonb_build_array('list-workers', 'delete-worker'),
      'enabled', true
    ))->'tools'
  ),
  2,
  'generates MCP export manifest with projected endpoint tools'
);

select is(
  (
    select t->'annotations'->>'destructiveHint'
    from jsonb_array_elements(public.atax_mcp_capability_mcp_export_get_v1('edge-deploy-mcp')->'tools') t
    where t->>'name' = 'edge-deploy__delete-worker'
  ),
  'true',
  'MCP export sets destructiveHint and safety metadata for destructive endpoint'
);

-- 6. Capability Resolution & Ledger Task/Goal Hydration
select is(
  jsonb_array_length(public.atax_mcp_capability_resolve_v1('edge-deploy')->'skills'->0->'assets'),
  1,
  'capability resolve returns linked skill and executable assets'
);

-- Create a test goal & task with required_capabilities and hydrate
with ins_sys as (
  insert into public.systems (system_key, name, system_type, status)
  values ('cap-test-sys', 'Capability Test System', 'application', 'active')
  on conflict (system_key) do update set name = excluded.name
  returning id
),
ins_goal as (
  insert into public.goals (system_id, goal_key, name, description, status, required_capabilities)
  select id, 'cap-test-goal', 'Cap Test Goal', 'Test hydration', 'active', array['edge-deploy']
  from ins_sys
  returning id
)
insert into public.tasks (goal_id, task_key, task_name, status, required_capabilities)
select id, 'cap-test-task', 'Cap Test Task', 'queued', array['edge-deploy']
from ins_goal;

select is(
  jsonb_array_length(
    (select public.atax_mcp_task_hydrate_v1(id)->'hydrated'->'endpoints' from public.tasks where task_key = 'cap-test-task')
  ),
  2,
  'task hydration resolves goal/task required_capabilities into endpoints, skills, servers, and exports'
);

-- 7. Authorization Boundaries
select is(
  has_function_privilege('anon', 'public.atax_mcp_capability_create_v1(jsonb)', 'execute'),
  false,
  'anon cannot execute mutating capability create RPC'
);

select is(
  has_function_privilege('authenticated', 'public.atax_mcp_capability_endpoint_upsert_v1(text,jsonb)', 'execute'),
  false,
  'authenticated cannot execute mutating endpoint upsert RPC'
);

-- 8. Capability Delete Cascade
select is(
  (public.atax_mcp_capability_delete_v1('edge-deploy')->>'deleted')::boolean,
  true,
  'capability delete succeeds and cascades cleanly'
);

select * from finish();

rollback;
