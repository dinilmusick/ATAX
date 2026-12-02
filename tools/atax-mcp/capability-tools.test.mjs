import test from 'node:test';
import assert from 'node:assert/strict';
import {
  endpointToMcpTool,
  buildMcpExportManifest,
  invokeCapabilityEndpoint,
  resolveAuthHeader,
} from './capability-adapter.mjs';
import { capabilityTools } from './capability-tools.mjs';
import { resetVisualState } from './visual-store.mjs';

function fakeDb(calls, handler) {
  return {
    rpc: async (name, params) => {
      calls.push({ name, params });
      if (handler) return handler(name, params);
      return { status: 'ok', rpc: name, params };
    },
  };
}

test('capabilityTools exposes all required bounded MCP tools with proper scopes', () => {
  const byName = new Map(capabilityTools.map((t) => [t.name, t]));
  const expectedRead = [
    'atax_capabilities_search',
    'atax_capability_get',
    'atax_capability_resolve',
    'atax_capability_mcp_servers_list',
    'atax_capability_mcp_export_get',
    'atax_capability_task_hydrate',
  ];
  const expectedWrite = [
    'atax_capability_endpoint_invoke',
    'atax_capability_upsert',
    'atax_capability_delete',
    'atax_capability_skill_attach',
    'atax_capability_endpoint_register',
    'atax_capability_mcp_server_register',
    'atax_capability_mcp_server_sync',
    'atax_capability_mcp_export_upsert',
    'atax_capability_script_register',
    'atax_capability_script_remove',
    'atax_capability_repo_register',
    'atax_capability_repo_remove',
  ];
  for (const name of expectedRead) {
    assert.equal(byName.get(name)?.scope, 'atax:read', name);
  }
  for (const name of expectedWrite) {
    assert.equal(byName.get(name)?.scope, 'atax:write', name);
  }
});

test('generic adapter maps endpoint safety metadata and confirmation into MCP tool definition', () => {
  const readEp = {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'list-items',
    name: 'List Items',
    description: 'Fetch items',
    method: 'GET',
    side_effect: 'read',
    idempotent: true,
    mcp_exposed: true,
    confirmation_required: false,
    auth_reference: 'github:DINILMUSICK',
    input_schema: { type: 'object', properties: { limit: { type: 'integer' } } },
    output_schema: { type: 'object' },
  };
  const deleteEp = {
    id: '22222222-2222-4222-8222-222222222222',
    slug: 'delete-item',
    name: 'Delete Item',
    description: 'Permanently delete item',
    method: 'DELETE',
    side_effect: 'destructive',
    idempotent: false,
    mcp_exposed: true,
    confirmation_required: true,
    auth_reference: 'vault:billing:prod',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    output_schema: {},
  };

  const readTool = endpointToMcpTool('billing', readEp);
  assert.equal(readTool.name, 'billing__list-items');
  assert.equal(readTool.annotations.readOnlyHint, true);
  assert.equal(readTool.annotations.destructiveHint, false);
  assert.equal(readTool.annotations.idempotentHint, true);
  assert.equal(readTool.inputSchema.properties.confirmed, undefined);

  const deleteTool = endpointToMcpTool('billing', deleteEp);
  assert.equal(deleteTool.name, 'billing__delete-item');
  assert.equal(deleteTool.annotations.readOnlyHint, false);
  assert.equal(deleteTool.annotations.destructiveHint, true);
  assert.ok(deleteTool.description.includes('Requires confirmation'));
  assert.equal(deleteTool.inputSchema.properties.confirmed.type, 'boolean');

  const manifest = buildMcpExportManifest(
    { id: 'cap-1', slug: 'billing', name: 'Billing' },
    { id: 'exp-1', slug: 'billing-mcp', endpoint_ids: [deleteEp.id], enabled: true },
    [readEp, deleteEp]
  );
  assert.equal(manifest.tools.length, 1);
  assert.equal(manifest.tools[0].name, 'billing__delete-item');
});

test('endpoint invocation enforces confirmation, prevents SSRF, resolves auth_reference, and scrubs secrets', async () => {
  const destructiveEp = {
    slug: 'purge-cache',
    method: 'POST',
    url_template: 'https://api.example.com/v1/zones/{zone_id}/purge',
    side_effect: 'destructive',
    confirmation_required: true,
    auth_reference: 'vault:edge:prod',
    input_schema: { type: 'object', required: ['zone_id'] },
  };

  const blocked = await invokeCapabilityEndpoint({
    endpoint: destructiveEp,
    args: { zone_id: 'z1' },
    env: { CAPABILITY_AUTH_VAULT_EDGE_PROD: 'super-secret-edge-token-999' },
    fetcher: async () => {
      throw new Error('should not fetch before confirmation');
    },
  });
  assert.equal(blocked.status, 'confirmation_required');
  assert.equal(blocked.code, 'CONFIRMATION_REQUIRED');

  const seen = [];
  const res = await invokeCapabilityEndpoint({
    endpoint: destructiveEp,
    args: { zone_id: 'z1', everything: true },
    confirmed: true,
    env: { CAPABILITY_AUTH_VAULT_EDGE_PROD: 'super-secret-edge-token-999' },
    fetcher: async (url, init) => {
      seen.push({ url, init });
      return new Response(
        JSON.stringify({ ok: true, echo: 'super-secret-edge-token-999' }),
        { status: 200 }
      );
    },
  });
  assert.equal(res.status, 'ok');
  assert.equal(seen[0].url, 'https://api.example.com/v1/zones/z1/purge');
  assert.equal(seen[0].init.headers.authorization, 'Bearer super-secret-edge-token-999');
  assert.equal(JSON.stringify(res).includes('super-secret-edge-token-999'), false);

  await assert.rejects(
    () =>
      invokeCapabilityEndpoint({
        endpoint: { ...destructiveEp, url_template: 'https://127.0.0.1/admin', confirmation_required: false, side_effect: 'write' },
        args: { zone_id: 'z1' },
        env: { CAPABILITY_AUTH_VAULT_EDGE_PROD: 'super-secret-edge-token-999' },
      }),
    /not permitted/
  );

  assert.throws(
    () => resolveAuthHeader('vault:missing:cred', {}),
    /Credential unavailable/
  );
});

test('resolveAuthHeader resolves AI inference vault keys for capability endpoints', () => {
  const env = { AI_KEY_groq__TODADJP_GMAIL_COM: 'gsk_live_probe_token_123456' };
  const prefixed = resolveAuthHeader('ai:groq:TODADJP_GMAIL_COM', env);
  assert.equal(prefixed.headers.authorization, 'Bearer gsk_live_probe_token_123456');
  assert.equal(prefixed.secretValue, 'gsk_live_probe_token_123456');
  const direct = resolveAuthHeader('groq:TODADJP_GMAIL_COM', env);
  assert.equal(direct.headers.authorization, 'Bearer gsk_live_probe_token_123456');
  assert.throws(() => resolveAuthHeader('groq:TODADJP_GMAIL_COM', {}), /Credential unavailable/);
});

test('atax_capability_mcp_server_sync discovers tools from remote MCP server without leaking auth', async () => {
  const calls = [];
  const syncTool = capabilityTools.find((t) => t.name === 'atax_capability_mcp_server_sync');
  const db = fakeDb(calls, (name) => {
    if (name === 'atax_mcp_capability_server_list_v1') {
      return [
        {
          id: 'srv-1',
          slug: 'linear-mcp',
          server_uri: 'https://mcp.linear.app/mcp',
          auth_reference: 'vault:linear:prod',
        },
      ];
    }
    return { status: 'ok', synced_count: 1 };
  });

  const fetched = [];
  const result = await syncTool.invoke(
    { capability: 'issue-tracking', server: 'linear-mcp' },
    db,
    {},
    {
      env: { CAPABILITY_AUTH_VAULT_LINEAR_PROD: 'lin-secret-token-12345' },
      fetcher: async (url, init) => {
        fetched.push({ url, init });
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              tools: [{ name: 'list_issues', description: 'List issues', inputSchema: { type: 'object' } }],
            },
          }),
          { status: 200 }
        );
      },
    }
  );
  assert.equal(result.status, 'ok');
  assert.equal(fetched[0].url, 'https://mcp.linear.app/mcp');
  assert.equal(fetched[0].init.headers.authorization, 'Bearer lin-secret-token-12345');
  assert.equal(calls[1].name, 'atax_mcp_capability_server_sync_tools_v1');
  assert.equal(calls[1].params.tools_in[0].name, 'list_issues');
  assert.equal(JSON.stringify(calls[1]).includes('lin-secret-token-12345'), false);
});

test('atax_capability_task_hydrate calls canonical hydration RPC', async () => {
  const calls = [];
  const hydrateTool = capabilityTools.find((t) => t.name === 'atax_capability_task_hydrate');
  const taskId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await hydrateTool.invoke({ task_id: taskId }, fakeDb(calls), {}, {});
  assert.equal(calls[0].name, 'atax_mcp_task_hydrate_v1');
  assert.deepEqual(calls[0].params, { task_id_in: taskId });
});

test('capability script and repository register/remove tools persist cleanly in store', async () => {
  resetVisualState('all');
  const scriptReg = capabilityTools.find((t) => t.name === 'atax_capability_script_register');
  const scriptDel = capabilityTools.find((t) => t.name === 'atax_capability_script_remove');
  const repoReg = capabilityTools.find((t) => t.name === 'atax_capability_repo_register');
  const repoDel = capabilityTools.find((t) => t.name === 'atax_capability_repo_remove');
  const overlayDb = { __isLocalVisualOverlay: true, rpc: async () => ({}) };

  const sr = await scriptReg.invoke(
    { capability: 'deploy-ops', name: 'build.sh', path: 'scripts/build.sh', runtime: 'bash' },
    overlayDb
  );
  assert.equal(sr.status, 'ok');
  assert.equal(sr.capability.scripts.length, 1);

  const rr = await repoReg.invoke(
    { capability: 'deploy-ops', repository: 'acme/deploy-ops', branch: 'main' },
    overlayDb
  );
  assert.equal(rr.status, 'ok');
  assert.equal(rr.capability.repos.length, 1);

  const sd = await scriptDel.invoke({ capability: 'deploy-ops', script: 'scripts/build.sh' }, overlayDb);
  assert.equal(sd.removed, true);

  const rd = await repoDel.invoke({ capability: 'deploy-ops', repo: 'acme/deploy-ops' }, overlayDb);
  assert.equal(rd.removed, true);
  resetVisualState('all');
});

test('inbuilt ATAX Native JS Sandbox capability is discoverable without DB seed', async () => {
  resetVisualState('all');
  const searchTool = capabilityTools.find((t) => t.name === 'atax_capabilities_search');
  const getTool = capabilityTools.find((t) => t.name === 'atax_capability_get');
  const overlayDb = { __isLocalVisualOverlay: true, rpc: async () => ({}) };

  const searchRes = await searchTool.invoke({ query: 'atax-js-sandbox' }, overlayDb);
  assert.ok(Array.isArray(searchRes));
  assert.ok(searchRes.some((c) => c.slug === 'atax-js-sandbox'));

  const detail = await getTool.invoke({ capability: 'atax-js-sandbox' }, overlayDb);
  assert.equal(detail.slug, 'atax-js-sandbox');
  assert.equal(detail.isBuiltin, true);
  assert.ok(detail.scripts.length >= 1);
  resetVisualState('all');
});

test('inbuilt tldraw MCP capability and remote server are discoverable without DB seed', async () => {
  resetVisualState('all');
  const searchTool = capabilityTools.find((t) => t.name === 'atax_capabilities_search');
  const getTool = capabilityTools.find((t) => t.name === 'atax_capability_get');
  const serversTool = capabilityTools.find((t) => t.name === 'atax_capability_mcp_servers_list');
  const overlayDb = { __isLocalVisualOverlay: true, rpc: async () => ({}) };

  const searchRes = await searchTool.invoke({ query: 'tldraw' }, overlayDb);
  assert.ok(Array.isArray(searchRes));
  assert.ok(searchRes.some((c) => c.slug === 'tldraw'));

  const detail = await getTool.invoke({ capability: 'tldraw' }, overlayDb);
  assert.equal(detail.slug, 'tldraw');
  assert.equal(detail.isBuiltin, true);
  assert.equal(detail.mcpServers.length, 1);
  assert.equal(detail.mcpServers[0].serverUri, 'https://mcp.tldraw.com/mcp');
  assert.equal(detail.mcpServers[0].transport, 'streamable-http');

  const servers = await serversTool.invoke({ capability: 'tldraw' }, overlayDb);
  assert.ok(Array.isArray(servers));
  assert.equal(servers.length, 1);
  assert.equal(servers[0].serverUri, 'https://mcp.tldraw.com/mcp');
  resetVisualState('all');
});

