import test from 'node:test';
import assert from 'node:assert/strict';
import {
  endpointToMcpTool,
  buildMcpExportManifest,
  invokeCapabilityEndpoint,
  resolveAuthHeader,
} from './capability-adapter.mjs';
import { capabilityTools, sanitizeCapabilityBackupValue } from './capability-tools.mjs';
import { resetVisualState, setAtaxGitHubAccount } from './visual-store.mjs';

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
  resetVisualState('all');
  setAtaxGitHubAccount({ alias: 'THESHROOMROOM', owner: 'ataversebydinil' });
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
    if (name === 'atax_mcp_capability_resolve_v1') {
      return {
        capability: { id: 'cap-1', slug: 'issue-tracking', name: 'Issue Tracking', status: 'active' },
        skills: [],
        endpoints: [],
        mcp_servers: [{ id: 'srv-1', slug: 'linear-mcp', auth_reference: 'vault:linear:prod' }],
        mcp_exports: [],
      };
    }
    return { status: 'ok', synced_count: 1 };
  });

  const fetched = [];
  const result = await syncTool.invoke(
    { capability: 'issue-tracking', server: 'linear-mcp' },
    db,
    { id: 'owner-1', authMethod: 'jwt', scopes: new Set(['atax:admin']) },
    {
      env: {
        CAPABILITY_AUTH_VAULT_LINEAR_PROD: 'lin-secret-token-12345',
        MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1',
        GH_KEY_THESHROOMROOM: 'fake-backup-storage-key',
      },
      fetcher: async (url, init) => {
        fetched.push({ url: String(url), init });
        if (String(url).startsWith('https://api.github.com/repos/ataversebydinil/atax-capabilities/contents/')) {
          if (!init?.method || init.method === 'GET') {
            return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
          }
          return new Response(JSON.stringify({ content: { sha: 'sha-1' } }), { status: 201 });
        }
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
  assert.equal(result.backup_sync.repository, 'ataversebydinil/atax-capabilities');
  assert.equal(fetched[0].url, 'https://mcp.linear.app/mcp');
  assert.equal(fetched[0].init.headers.authorization, 'Bearer lin-secret-token-12345');
  assert.equal(calls[1].name, 'atax_mcp_capability_server_sync_tools_v1');
  assert.equal(calls[1].params.tools_in[0].name, 'list_issues');
  assert.equal(JSON.stringify(calls[1]).includes('lin-secret-token-12345'), false);
  resetVisualState('all');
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

test('no hardcoded builtin capabilities are injected without DB seed or store registration', async () => {
  resetVisualState('all');
  const searchTool = capabilityTools.find((t) => t.name === 'atax_capabilities_search');
  const serversTool = capabilityTools.find((t) => t.name === 'atax_capability_mcp_servers_list');
  const overlayDb = { __isLocalVisualOverlay: true, rpc: async () => ({}) };

  const jsSearch = await searchTool.invoke({ query: 'atax-js-sandbox' }, overlayDb);
  assert.deepEqual(jsSearch, []);

  const tldrawSearch = await searchTool.invoke({ query: 'tldraw' }, overlayDb);
  assert.deepEqual(tldrawSearch, []);

  const servers = await serversTool.invoke({ capability: 'tldraw' }, overlayDb);
  assert.deepEqual(servers, []);
  resetVisualState('all');
});

test('automatic capability backup covers create, update, idempotency, UUID delete, failure propagation, and secret safety', async () => {
  resetVisualState('all');
  setAtaxGitHubAccount({ alias: 'THESHROOMROOM', owner: 'ataversebydinil' });
  const upsertTool = capabilityTools.find((t) => t.name === 'atax_capability_upsert');
  const deleteTool = capabilityTools.find((t) => t.name === 'atax_capability_delete');
  const principal = { id: 'owner-1', authMethod: 'jwt', scopes: new Set(['atax:admin']) };
  const env = { MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1', GH_KEY_THESHROOMROOM: 'fake-backup-storage-key' };

  const repoFiles = new Map();
  let shaCounter = 0;
  let capState = {
    id: '11111111-2222-4333-8444-555555555555',
    slug: 'demo-backup-cap',
    name: 'Demo Backup Cap',
    description: 'Initial version',
    status: 'active',
    metadata: { domain_tags: ['testing'], auth_reference: 'github:THESHROOMROOM', token: 'must-be-stripped' },
  };

  const db = fakeDb([], (name, params) => {
    if (name === 'atax_mcp_capability_create_v1') {
      capState = { ...capState, name: params.payload.name, description: params.payload.description };
      return { status: 'ok', capability: capState };
    }
    if (name === 'atax_mcp_capability_update_v1') {
      capState = { ...capState, ...params.payload };
      return { status: 'ok', capability: capState };
    }
    if (name === 'atax_mcp_capability_resolve_v1') {
      return { status: 'ok', capability: capState, skills: [], endpoints: [], mcp_servers: [], mcp_exports: [] };
    }
    if (name === 'atax_mcp_capability_get_v1') {
      return capState;
    }
    if (name === 'atax_mcp_capability_delete_v1') {
      return { status: 'ok', deleted: true };
    }
    return { status: 'ok' };
  });

  const putCalls = [];
  const deleteCalls = [];
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    const match = u.match(/\/repos\/ataversebydinil\/atax-capabilities\/contents\/([^?]+)/);
    if (!match) return new Response('unexpected', { status: 500 });
    const filePath = match[1];
    const method = (init.method || 'GET').toUpperCase();
    assert.equal(init.headers['user-agent'], 'atax-control-plane');
    assert.equal(init.headers['x-github-api-version'], '2022-11-28');
    if (method === 'GET') {
      const existing = repoFiles.get(filePath);
      if (!existing) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      return new Response(
        JSON.stringify({ sha: existing.sha, encoding: 'base64', content: Buffer.from(existing.content, 'utf8').toString('base64') }),
        { status: 200 }
      );
    }
    if (method === 'PUT') {
      const body = JSON.parse(init.body);
      const decoded = Buffer.from(body.content, 'base64').toString('utf8');
      shaCounter += 1;
      const nextSha = `sha-${shaCounter}`;
      repoFiles.set(filePath, { sha: nextSha, content: decoded });
      putCalls.push({ filePath, sha: body.sha || null, content: decoded });
      return new Response(JSON.stringify({ content: { sha: nextSha } }), { status: body.sha ? 200 : 201 });
    }
    if (method === 'DELETE') {
      const body = JSON.parse(init.body);
      deleteCalls.push({ filePath, sha: body.sha });
      repoFiles.delete(filePath);
      return new Response(JSON.stringify({ commit: { sha: 'del-1' } }), { status: 200 });
    }
    return new Response('method not allowed', { status: 405 });
  };

  const created = await upsertTool.invoke(
    { slug: 'demo-backup-cap', name: 'Demo Backup Cap', description: 'Initial version' },
    db,
    principal,
    { env, fetcher }
  );
  assert.equal(created.backup_sync.status, 'synced');
  assert.equal(created.backup_sync.account, 'THESHROOMROOM');
  assert.ok(repoFiles.has('capabilities/demo-backup-cap/capability.json'));
  assert.ok(repoFiles.has('capabilities/demo-backup-cap/README.md'));
  const savedJson = JSON.parse(repoFiles.get('capabilities/demo-backup-cap/capability.json').content);
  assert.equal(savedJson.capability.metadata.token, undefined);
  assert.equal(savedJson.capability.metadata.auth_reference, 'github:THESHROOMROOM');

  const putCountBeforeRepeat = putCalls.length;
  const repeated = await upsertTool.invoke(
    { slug: 'demo-backup-cap', name: 'Demo Backup Cap', description: 'Initial version', update: true },
    db,
    principal,
    { env, fetcher }
  );
  assert.equal(repeated.backup_sync.status, 'unchanged');
  assert.equal(putCalls.length, putCountBeforeRepeat);

  const updated = await upsertTool.invoke(
    { slug: 'demo-backup-cap', name: 'Demo Backup Cap', description: 'Updated version', update: true },
    db,
    principal,
    { env, fetcher }
  );
  assert.equal(updated.backup_sync.status, 'synced');
  assert.ok(repoFiles.get('capabilities/demo-backup-cap/capability.json').content.includes('Updated version'));
  assert.ok(putCalls[putCalls.length - 1].sha);

  const deleted = await deleteTool.invoke(
    { capability: capState.id },
    db,
    principal,
    { env, fetcher }
  );
  assert.equal(deleted.backup_sync.status, 'deleted');
  assert.equal(repoFiles.has('capabilities/demo-backup-cap/capability.json'), false);
  assert.equal(repoFiles.has('capabilities/demo-backup-cap/README.md'), false);
  assert.equal(deleteCalls.length, 2);

  await assert.rejects(
    () =>
      upsertTool.invoke(
        { slug: 'demo-backup-cap', name: 'Demo Backup Cap', description: 'Should fail backup' },
        db,
        principal,
        {
          env,
          fetcher: async () => new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 }),
        }
      ),
    /Capability backup lookup failed \(HTTP 403\)/
  );

  const syntheticRawPat = ['ghp', '1234567890abcdef1234567890abcdef1234'].join('_');
  assert.throws(
    () => sanitizeCapabilityBackupValue({ note: syntheticRawPat }),
    /raw secret material/
  );

  resetVisualState('all');
});

