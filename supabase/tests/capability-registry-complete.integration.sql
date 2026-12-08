-- Rollback-only integration fixture: complete Capability Registry, Skills/Endpoints/MCP integration, Ledger hydration, and Security boundaries.
begin;

do $test$
declare
  res jsonb;
  test_universe_id uuid;
  target_system_id uuid;
  created_goal jsonb;
  goal_uuid uuid;
  goal_key_val text;
  task_uuid uuid;
  rejected boolean;
begin
  -- 1. Capability CRUD & Search
  res := public.atax_mcp_capability_create_v1(jsonb_build_object(
    'slug', 'edge-deploy',
    'name', 'Edge Deployment',
    'description', 'Deploy and inspect edge workers',
    'metadata', jsonb_build_object('tier', 'control-plane')
  ));
  if (res->>'status') is distinct from 'ok' then
    raise exception 'capability create failed: %', res;
  end if;

  res := public.atax_mcp_capability_get_v1('edge-deploy');
  if (res->'capability'->>'name') is distinct from 'Edge Deployment' then
    raise exception 'capability get mismatch: %', res;
  end if;

  res := public.atax_mcp_capability_update_v1('edge-deploy', jsonb_build_object(
    'name', 'Edge Deployment V2',
    'metadata', jsonb_build_object('updated', true)
  ));
  if (res->'capability'->>'name') is distinct from 'Edge Deployment V2' then
    raise exception 'capability update mismatch: %', res;
  end if;

  if not exists (
    select 1 from public.atax_mcp_capabilities_search_v1('edge-deploy') r
    where r->>'slug' = 'edge-deploy'
  ) then
    raise exception 'capability search did not find edge-deploy';
  end if;

  -- 2. Skill & Executable Asset Integration
  res := public.atax_mcp_skill_register_v1(jsonb_build_object(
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
  ));
  if (res->>'status') is distinct from 'ok' then
    raise exception 'skill register failed: %', res;
  end if;

  res := public.atax_mcp_capability_skill_attach_v1('edge-deploy', 'edge-deploy-skill', 'primary', 10);
  if (res->>'status') is distinct from 'ok' then
    raise exception 'capability skill attach failed: %', res;
  end if;

  -- 3. API Endpoint Registration & Safety Metadata Validation
  rejected := false;
  begin
    perform public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
      'slug', 'bad-read',
      'name', 'Bad Read',
      'method', 'POST',
      'url_template', 'https://api.example.com/items',
      'side_effect', 'read'
    ));
  exception when raise_exception then
    rejected := true;
  end;
  if not rejected then
    raise exception 'read side_effect on POST should have been rejected';
  end if;

  rejected := false;
  begin
    perform public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
      'slug', 'bad-delete',
      'name', 'Bad Delete',
      'method', 'DELETE',
      'url_template', 'https://api.example.com/items/{id}',
      'side_effect', 'destructive',
      'confirmation_required', false
    ));
  exception when raise_exception then
    rejected := true;
  end;
  if not rejected then
    raise exception 'destructive endpoint without confirmation_required=true should have been rejected';
  end if;

  rejected := false;
  begin
    perform public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
      'slug', 'bad-secret-meta',
      'name', 'Bad Secret',
      'method', 'GET',
      'url_template', 'https://api.example.com/items',
      'metadata', jsonb_build_object('api_key', 'raw-secret-value')
    ));
  exception when raise_exception then
    rejected := true;
  end;
  if not rejected then
    raise exception 'secret-bearing key api_key in metadata should have been rejected';
  end if;

  rejected := false;
  begin
    perform public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
      'slug', 'bad-uri',
      'name', 'Bad URI',
      'method', 'GET',
      'url_template', 'http://api.example.com/items'
    ));
  exception when raise_exception then
    rejected := true;
  end;
  if not rejected then
    raise exception 'non-HTTPS capability endpoint URI should have been rejected';
  end if;

  res := public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'list-workers',
    'name', 'List Workers',
    'description', 'List deployed workers',
    'skill_md', 'List deployed Cloudflare workers for the edge-deploy capability.',
    'method', 'GET',
    'url_template', 'https://api.example.com/workers',
    'auth_reference', 'cloudflare:PRIMARY',
    'side_effect', 'read',
    'idempotent', true,
    'mcp_exposed', true,
    'confirmation_required', false
  ));
  if (res->>'status') is distinct from 'ok' then
    raise exception 'list-workers endpoint upsert failed: %', res;
  end if;

  res := public.atax_mcp_capability_endpoint_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'delete-worker',
    'name', 'Delete Worker',
    'description', 'Delete a deployed worker',
    'skill_md', 'Delete a deployed Cloudflare worker by ID with confirmation.',
    'method', 'DELETE',
    'url_template', 'https://api.example.com/workers/{id}',
    'input_schema', jsonb_build_object(
      'type', 'object',
      'properties', jsonb_build_object('id', jsonb_build_object('type', 'string')),
      'required', jsonb_build_array('id')
    ),
    'auth_reference', 'cloudflare:PRIMARY',
    'side_effect', 'destructive',
    'idempotent', false,
    'mcp_exposed', true,
    'confirmation_required', true
  ));
  if (res->>'status') is distinct from 'ok' then
    raise exception 'delete-worker endpoint upsert failed: %', res;
  end if;

  -- 4. External MCP Server Registration & Tool Sync
  res := public.atax_mcp_capability_server_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'cf-mcp',
    'name', 'Cloudflare MCP',
    'server_uri', 'https://mcp.example.com/mcp',
    'transport', 'streamable-http',
    'auth_reference', 'cloudflare:PRIMARY'
  ));
  if (res->>'status') is distinct from 'ok' then
    raise exception 'MCP server upsert failed: %', res;
  end if;

  res := public.atax_mcp_capability_server_sync_tools_v1('edge-deploy', 'cf-mcp', jsonb_build_array(
    jsonb_build_object('name', 'kv_get', 'description', 'Read KV', 'inputSchema', jsonb_build_object('type', 'object')),
    jsonb_build_object('name', 'stale_tool', 'description', 'Old tool', 'inputSchema', jsonb_build_object('type', 'object'))
  ));
  if coalesce((res->>'synced_count')::integer, -1) <> 2 then
    raise exception 'initial MCP tool sync expected 2, got %', res;
  end if;

  res := public.atax_mcp_capability_server_sync_tools_v1('edge-deploy', 'cf-mcp', jsonb_build_array(
    jsonb_build_object('name', 'kv_get', 'description', 'Read KV v2', 'inputSchema', jsonb_build_object('type', 'object'))
  ));
  if coalesce((res->>'synced_count')::integer, -1) <> 1 then
    raise exception 're-sync MCP tool expected 1, got %', res;
  end if;

  -- 5. Endpoint -> MCP Export Generation
  res := public.atax_mcp_capability_mcp_export_upsert_v1('edge-deploy', jsonb_build_object(
    'slug', 'edge-deploy-mcp',
    'name', 'Edge Deploy MCP Export',
    'description', 'Generated MCP surface for edge-deploy',
    'endpoint_slugs', jsonb_build_array('list-workers', 'delete-worker'),
    'enabled', true
  ));
  if jsonb_array_length(res->'tools') <> 2 then
    raise exception 'expected 2 exported tools, got %', res;
  end if;

  if (
    select t->'annotations'->>'destructiveHint'
    from jsonb_array_elements(public.atax_mcp_capability_mcp_export_get_v1('edge-deploy-mcp')->'tools') t
    where t->>'name' = 'edge-deploy__delete-worker'
  ) is distinct from 'true' then
    raise exception 'MCP export missing destructiveHint=true on edge-deploy__delete-worker';
  end if;

  -- 6. Capability Resolution & Ledger Task/Goal Hydration
  res := public.atax_mcp_capability_resolve_v1('edge-deploy');
  if jsonb_array_length(res->'skills'->0->'assets') <> 1 then
    raise exception 'capability resolve did not include linked skill assets: %', res;
  end if;

  select id into target_system_id from public.systems where system_key = 'atax';
  if target_system_id is null then
    select id into test_universe_id from public.universes where status = 'active' limit 1;
    if test_universe_id is null then
      insert into public.universes (universe_key, name, status, description)
      values ('cap-test-universe-' || replace(gen_random_uuid()::text, '-', ''), 'Capability Test Universe', 'active', 'Rollback-only fixture')
      returning id into test_universe_id;
    end if;
    insert into public.systems (system_key, name, system_type, status, description, universe_id)
    values ('atax', 'ATAX Test System', 'service', 'active', 'Rollback-only capability fixture', test_universe_id)
    returning id into target_system_id;
  end if;

  created_goal := public.atax_goal_create_system_bounded(
    'atax',
    'Capability Hydration Test ' || replace(gen_random_uuid()::text, '-', ''),
    'Rollback-only capability hydration integration test',
    '{}'::jsonb,
    'Verify task hydration resolves declared required_capabilities.',
    jsonb_build_array('Hydration returns skills, assets, endpoints, servers, and exports'),
    array['atax','capabilities']::text[],
    jsonb_build_object('enabled', true, 'objective', 'Verify hydration', 'max_iterations', 2),
    jsonb_build_array(
      jsonb_build_object(
        'name', 'Hydrate capability task',
        'description', 'Verify capability hydration on bounded task',
        'actions', jsonb_build_array(jsonb_build_object('description', 'Inspect hydrated capabilities')),
        'general_pattern', 'declare -> hydrate -> verify',
        'acceptance_criteria', jsonb_build_array('Hydrated capabilities include edge-deploy'),
        'loop', jsonb_build_object('enabled', true, 'objective', 'Verify hydration', 'max_iterations', 2)
      )
    ),
    'capability-integration-test',
    '{}'::jsonb
  );

  goal_uuid := (created_goal->'goal'->>'id')::uuid;
  goal_key_val := created_goal->'goal'->>'goal_key';
  select id into task_uuid from public.tasks where goal_id = goal_uuid limit 1;

  perform public.atax_mcp_goal_set_capabilities_v1(goal_key_val, array['edge-deploy']);
  perform public.atax_mcp_task_set_capabilities_v1(task_uuid, array['edge-deploy']);

  res := public.atax_mcp_task_hydrate_v1(task_uuid);
  if jsonb_array_length(res->'hydrated'->'endpoints') <> 2 then
    raise exception 'task hydration expected 2 endpoints, got %', res;
  end if;

  -- 7. Authorization Boundaries
  if has_function_privilege('anon', 'public.atax_mcp_capability_create_v1(jsonb)', 'execute') then
    raise exception 'anon must not have execute privilege on atax_mcp_capability_create_v1';
  end if;

  if has_function_privilege('authenticated', 'public.atax_mcp_capability_endpoint_upsert_v1(text,jsonb)', 'execute') then
    raise exception 'authenticated must not have execute privilege on atax_mcp_capability_endpoint_upsert_v1';
  end if;

  -- 8. Capability Delete Cascade
  res := public.atax_mcp_capability_delete_v1('edge-deploy');
  if coalesce((res->>'deleted')::boolean, false) is not true then
    raise exception 'capability delete failed: %', res;
  end if;

  raise notice 'PASS: capability CRUD, skill/asset resolution, endpoint safety, MCP sync/export, task hydration, auth boundaries, and cascade delete verified';
end
$test$;

rollback;
