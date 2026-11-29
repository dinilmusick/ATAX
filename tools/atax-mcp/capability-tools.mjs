/**
 * ATAX Capability Registry & MCP Surface Tools.
 * Exposes capability discovery, resolution, endpoint invocation, external MCP server
 * listing/sync, MCP export retrieval, and ledger task hydration.
 */
import { assertSafePublicHttpsUrl, invokeCapabilityEndpoint, resolveAuthHeader } from './capability-adapter.mjs';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const tool = (name, description, scope, inputSchema, invoke) => ({ name, description, scope, inputSchema, invoke });
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const text = (description, maxLength = 256) => ({ type: 'string', maxLength, description });

function assertSlug(slug, label = 'slug') {
  if (typeof slug !== 'string' || !SLUG.test(slug) || slug.length > 120) {
    throw new Error(`Invalid capability ${label}`);
  }
}

async function capabilitiesSearch(a, db) {
  return db.rpc('atax_mcp_capabilities_search_v1', { query_in: a.query ?? null });
}

async function capabilityGet(a, db) {
  return db.rpc('atax_mcp_capability_get_v1', { slug_or_id_in: String(a.capability ?? '') });
}

async function capabilityResolve(a, db) {
  return db.rpc('atax_mcp_capability_resolve_v1', { slug_or_id_in: String(a.capability ?? '') });
}

async function capabilityUpsert(a, db) {
  assertSlug(a.slug);
  if (a.update === true) {
    return db.rpc('atax_mcp_capability_update_v1', {
      slug_or_id_in: a.slug,
      payload: {
        ...(a.name !== undefined ? { name: a.name } : {}),
        ...(a.description !== undefined ? { description: a.description } : {}),
        ...(a.status !== undefined ? { status: a.status } : {}),
        ...(a.metadata !== undefined ? { metadata: a.metadata } : {}),
      },
    });
  }
  return db.rpc('atax_mcp_capability_create_v1', {
    payload: {
      slug: a.slug,
      name: a.name,
      description: a.description ?? '',
      status: a.status ?? 'active',
      metadata: a.metadata ?? {},
    },
  });
}

async function capabilityDelete(a, db) {
  return db.rpc('atax_mcp_capability_delete_v1', { slug_or_id_in: String(a.capability ?? '') });
}

async function capabilitySkillAttach(a, db) {
  return db.rpc('atax_mcp_capability_skill_attach_v1', {
    capability_in: String(a.capability ?? ''),
    skill_slug_in: String(a.skill_slug ?? ''),
    role_in: a.role ?? 'supporting',
    priority_in: a.priority ?? 0,
    metadata_in: a.metadata ?? {},
  });
}

async function capabilityEndpointRegister(a, db) {
  assertSlug(a.slug, 'endpoint slug');
  return db.rpc('atax_mcp_capability_endpoint_upsert_v1', {
    capability_in: String(a.capability ?? ''),
    payload: {
      slug: a.slug,
      name: a.name,
      description: a.description ?? '',
      method: a.method ?? 'GET',
      url_template: a.url_template,
      input_schema: a.input_schema ?? {},
      output_schema: a.output_schema ?? {},
      auth_reference: a.auth_reference ?? null,
      side_effect: a.side_effect ?? 'read',
      idempotent: a.idempotent ?? false,
      mcp_exposed: a.mcp_exposed ?? false,
      confirmation_required: a.confirmation_required ?? false,
      metadata: a.metadata ?? {},
    },
  });
}

async function capabilityEndpointInvoke(a, db, _p, ctx) {
  const lookup = await db.rpc('atax_mcp_capability_endpoint_get_v1', {
    capability_in: String(a.capability ?? ''),
    endpoint_slug_or_id_in: String(a.endpoint ?? ''),
  });
  if (!lookup || lookup.status !== 'ok' || !lookup.endpoint) {
    return lookup || { status: 'not_found', code: 'ENDPOINT_NOT_FOUND' };
  }
  return invokeCapabilityEndpoint({
    endpoint: lookup.endpoint,
    args: a.arguments ?? {},
    env: ctx?.env ?? {},
    fetcher: ctx?.fetcher ?? fetch,
    confirmed: a.confirmed === true,
  });
}

async function capabilityMcpServersList(a, db) {
  return db.rpc('atax_mcp_capability_server_list_v1', {
    capability_in: a.capability ?? null,
  });
}

async function capabilityMcpServerRegister(a, db) {
  assertSlug(a.slug, 'MCP server slug');
  return db.rpc('atax_mcp_capability_server_upsert_v1', {
    capability_in: String(a.capability ?? ''),
    payload: {
      slug: a.slug,
      name: a.name,
      description: a.description ?? '',
      server_uri: a.server_uri,
      transport: a.transport ?? 'streamable-http',
      auth_reference: a.auth_reference ?? null,
      status: a.status ?? 'active',
      metadata: a.metadata ?? {},
    },
  });
}

async function capabilityMcpServerSync(a, db, _p, ctx) {
  let tools = Array.isArray(a.tools) ? a.tools : null;
  if (!tools) {
    const servers = await db.rpc('atax_mcp_capability_server_list_v1', {
      capability_in: String(a.capability ?? ''),
    });
    const target = Array.isArray(servers)
      ? servers.find((s) => s.slug === a.server || s.id === a.server)
      : null;
    if (!target) {
      return { status: 'not_found', code: 'MCP_SERVER_NOT_FOUND' };
    }
    const parsedUri = assertSafePublicHttpsUrl(target.server_uri);
    const { headers: authHeaders } = resolveAuthHeader(target.auth_reference, ctx?.env ?? {});
    const res = await (ctx?.fetcher ?? fetch)(parsedUri.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`External MCP server discovery failed (HTTP ${res.status})`);
    }
    const payload = await res.json();
    tools = Array.isArray(payload?.result?.tools) ? payload.result.tools : [];
  }

  return db.rpc('atax_mcp_capability_server_sync_tools_v1', {
    capability_in: String(a.capability ?? ''),
    server_slug_or_id_in: String(a.server ?? ''),
    tools_in: tools,
  });
}

async function capabilityMcpExportGet(a, db) {
  return db.rpc('atax_mcp_capability_mcp_export_get_v1', {
    export_slug_or_capability_in: String(a.export ?? ''),
  });
}

async function capabilityMcpExportUpsert(a, db) {
  assertSlug(a.slug, 'MCP export slug');
  return db.rpc('atax_mcp_capability_mcp_export_upsert_v1', {
    capability_in: String(a.capability ?? ''),
    payload: {
      slug: a.slug,
      name: a.name,
      description: a.description ?? '',
      transport: a.transport ?? 'streamable-http',
      ...(Array.isArray(a.endpoint_slugs) ? { endpoint_slugs: a.endpoint_slugs } : {}),
      ...(Array.isArray(a.endpoint_ids) ? { endpoint_ids: a.endpoint_ids } : {}),
      enabled: a.enabled ?? true,
      metadata: a.metadata ?? {},
    },
  });
}

async function capabilityTaskHydrate(a, db) {
  return db.rpc('atax_mcp_task_hydrate_v1', {
    task_id_in: String(a.task_id ?? ''),
  });
}

export const capabilityTools = [
  tool(
    'atax_capabilities_search',
    'Search registered ATAX capabilities by name, slug, or description.',
    'atax:read',
    schema({ query: text('Optional search term', 120) }),
    capabilitiesSearch
  ),
  tool(
    'atax_capability_get',
    'Fetch a registered capability and its surface counts by slug or UUID.',
    'atax:read',
    schema({ capability: text('Capability slug or UUID', 120) }, ['capability']),
    capabilityGet
  ),
  tool(
    'atax_capability_resolve',
    'Resolve a capability with all applicable skills, assets, API endpoints, external MCP servers, and MCP exports.',
    'atax:read',
    schema({ capability: text('Capability slug or UUID', 120) }, ['capability']),
    capabilityResolve
  ),
  tool(
    'atax_capability_endpoint_invoke',
    'Invoke an explicitly registered capability API endpoint using server-side auth_reference resolution and confirmation guards.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        endpoint: text('Endpoint slug or UUID', 120),
        arguments: { type: 'object', description: 'Endpoint arguments' },
        confirmed: { type: 'boolean', description: 'Explicit confirmation for write/destructive endpoints' },
      },
      ['capability', 'endpoint']
    ),
    capabilityEndpointInvoke
  ),
  tool(
    'atax_capability_mcp_servers_list',
    'List registered external MCP servers and their synchronized tools, optionally filtered by capability.',
    'atax:read',
    schema({ capability: text('Optional capability slug or UUID', 120) }),
    capabilityMcpServersList
  ),
  tool(
    'atax_capability_mcp_export_get',
    'Retrieve a capability MCP export manifest and its generated MCP tool definitions.',
    'atax:read',
    schema({ export: text('MCP export slug or capability slug/UUID', 120) }, ['export']),
    capabilityMcpExportGet
  ),
  tool(
    'atax_capability_upsert',
    'Create or update a semantic capability in the ATAX capability registry.',
    'atax:write',
    schema(
      {
        slug: text('Capability slug (lowercase kebab)', 120),
        name: text('Capability display name', 200),
        description: text('Description', 4000),
        status: { type: 'string', enum: ['active', 'disabled', 'deprecated'] },
        metadata: { type: 'object', description: 'Non-secret metadata object' },
        update: { type: 'boolean', description: 'Set true to update an existing capability' },
      },
      ['slug', 'name']
    ),
    capabilityUpsert
  ),
  tool(
    'atax_capability_delete',
    'Delete a capability from the ATAX capability registry.',
    'atax:write',
    schema({ capability: text('Capability slug or UUID', 120) }, ['capability']),
    capabilityDelete
  ),
  tool(
    'atax_capability_skill_attach',
    'Attach an existing canonical skill (and its published assets) to a capability.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        skill_slug: text('Existing canonical skill slug', 120),
        role: text('Relationship role (e.g. primary, supporting)', 60),
        priority: { type: 'integer', minimum: -100, maximum: 1000 },
        metadata: { type: 'object' },
      },
      ['capability', 'skill_slug']
    ),
    capabilitySkillAttach
  ),
  tool(
    'atax_capability_endpoint_register',
    'Register or update an API endpoint on a capability with schema, auth_reference, and safety metadata.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        slug: text('Endpoint slug', 120),
        name: text('Endpoint name', 200),
        description: text('Natural-language description', 2000),
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] },
        url_template: text('HTTPS URL template without embedded credentials', 2048),
        input_schema: { type: 'object' },
        output_schema: { type: 'object' },
        auth_reference: text('Vault/provider credential reference (never a raw secret)', 160),
        side_effect: { type: 'string', enum: ['read', 'write', 'destructive'] },
        idempotent: { type: 'boolean' },
        mcp_exposed: { type: 'boolean' },
        confirmation_required: { type: 'boolean' },
        metadata: { type: 'object' },
      },
      ['capability', 'slug', 'name', 'url_template']
    ),
    capabilityEndpointRegister
  ),
  tool(
    'atax_capability_mcp_server_register',
    'Register or update an external MCP server connection on a capability (stores reference only, never secrets).',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        slug: text('MCP server slug', 120),
        name: text('MCP server name', 200),
        description: text('Description', 2000),
        server_uri: text('HTTPS MCP server URI', 2048),
        transport: { type: 'string', enum: ['streamable-http', 'sse'] },
        auth_reference: text('Vault/provider credential reference', 160),
        status: { type: 'string', enum: ['active', 'disabled', 'deprecated'] },
        metadata: { type: 'object' },
      },
      ['capability', 'slug', 'name', 'server_uri']
    ),
    capabilityMcpServerRegister
  ),
  tool(
    'atax_capability_mcp_server_sync',
    'Discover and synchronize tool definitions from an external MCP server or explicit tool list.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        server: text('MCP server slug or UUID', 120),
        tools: { type: 'array', maxItems: 200, items: { type: 'object' }, description: 'Optional pre-fetched tools list; omit to query server tools/list' },
      },
      ['capability', 'server']
    ),
    capabilityMcpServerSync
  ),
  tool(
    'atax_capability_mcp_export_upsert',
    'Create or update a declarative MCP export manifest exposing selected capability endpoints.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        slug: text('Export slug', 120),
        name: text('Export name', 200),
        description: text('Description', 2000),
        transport: { type: 'string', enum: ['streamable-http', 'sse'] },
        endpoint_slugs: { type: 'array', maxItems: 100, items: text('Endpoint slug', 120) },
        endpoint_ids: { type: 'array', maxItems: 100, items: text('Endpoint UUID', 36) },
        enabled: { type: 'boolean' },
        metadata: { type: 'object' },
      },
      ['capability', 'slug', 'name']
    ),
    capabilityMcpExportUpsert
  ),
  tool(
    'atax_capability_task_hydrate',
    'Resolve a task and its parent goal required_capabilities into applicable skills, assets, endpoints, MCP servers, and exports.',
    'atax:read',
    schema({ task_id: text('Task UUID', 36) }, ['task_id']),
    capabilityTaskHydrate
  ),
];
