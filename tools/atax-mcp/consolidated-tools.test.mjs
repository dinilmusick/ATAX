import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler as createRuntimeHandler } from './worker.mjs';
import {
  CONSOLIDATED_ENDPOINTS,
  CONSOLIDATED_TOOL_NAMES,
  createConsolidatedTools,
} from './consolidated-tools.mjs';
import { ensureTestWorkingBrainSession } from './test-session-bootstrap.mjs';

const token = 'test-operator-token-1234567890';
const tokenSha = createHash('sha256').update(token).digest('hex');

const unitTool = (name, scope = 'atax:read') => ({
  name,
  scope,
  description: `unit tool ${name}`,
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  invoke: async () => ({ ok: true, tool: name }),
});

test('the consolidated surface exposes exactly five stable endpoints', () => {
  assert.deepEqual(CONSOLIDATED_TOOL_NAMES, [
    'atax_core',
    'atax_brains',
    'atax_work_socket',
    'atax_capabilities',
    'atax_deployment_proxy',
  ]);
  const generated = createConsolidatedTools({
    tools: [],
    invokeTool: async () => ({}),
    canUseScope: () => true,
  });
  assert.deepEqual(generated.map((entry) => entry.name), CONSOLIDATED_TOOL_NAMES);
  assert.equal(new Set(generated.map((entry) => entry.name)).size, 5);
});

test('consolidated endpoints register only existing tools and never direct capability execution', () => {
  const names = new Set([
    'atax_intro_documentation',
    'atax_session_brain_options',
    'atax_claim_socket',
    'atax_capabilities_discover',
    'atax_workflow_execute',
    'atax_capability_endpoint_invoke',
    'atax_code_execution_run',
  ]);
  const generated = createConsolidatedTools({
    tools: [...names].map((name) => unitTool(name)),
    invokeTool: async () => ({}),
    canUseScope: () => true,
  });
  const capabilities = generated.find((entry) => entry.name === 'atax_capabilities');
  return capabilities.invoke({ operation: 'operations.list' }, {}, { scopes: new Set(['atax:read']) }, {}).then((result) => {
    const operationNames = result.operations.map((entry) => entry.name);
    assert.ok(operationNames.includes('atax_capabilities_discover'));
    assert.ok(!operationNames.includes('atax_capability_endpoint_invoke'));
    assert.ok(!operationNames.includes('atax_code_execution_run'));
  });
});

test('consolidated dispatch unwraps the canonical tool result envelope', async () => {
  const calls = [];
  const generated = createConsolidatedTools({
    tools: [unitTool('atax_intro_documentation')],
    invokeTool: async (name, args) => {
      calls.push({ name, args });
      return { structuredContent: { result: { ok: true, tool: name, args } } };
    },
    canUseScope: () => true,
  });
  const core = generated.find((entry) => entry.name === 'atax_core');
  const result = await core.invoke(
    { operation: 'atax_intro_documentation', input: {} },
    {},
    { scopes: new Set(['atax:read']) },
    { env: {}, fetcher: fetch },
  );
  assert.equal(result.tool, 'atax_intro_documentation');
  assert.equal(calls.length, 1);

  const unknown = await core.invoke({ operation: 'atax_nonexistent_op', input: {} }, {}, { scopes: new Set(['atax:read']) }, {});
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /Unknown operation/);
});

test('consolidated dispatch enforces per-operation scopes', async () => {
  const generated = createConsolidatedTools({
    tools: [unitTool('atax_claim_socket', 'atax:write')],
    invokeTool: async () => ({ structuredContent: { result: { ok: true } } }),
    canUseScope: (principal, scope) => principal.scopes.has(scope),
  });
  const workSocket = generated.find((entry) => entry.name === 'atax_work_socket');
  const denied = await workSocket.invoke(
    { operation: 'atax_claim_socket', input: {} },
    {},
    { scopes: new Set(['atax:read']) },
    {},
  );
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /not authorized/);
  const allowed = await workSocket.invoke(
    { operation: 'atax_claim_socket', input: {} },
    {},
    { scopes: new Set(['atax:read', 'atax:write']) },
    {},
  );
  assert.deepEqual(allowed, { ok: true });
});

const deploymentsRows = [
  {
    worker_id: '11111111-1111-1111-1111-111111111111',
    app_url: 'https://atax-dextro1n1laevo.workers.dev',
    status: 'active',
    registered_at: '2026-01-01T00:00:00Z',
    last_heartbeat_at: '2026-01-01T00:00:00Z',
    metadata: { capabilities: ['codespaces'], region: 'EastUs' },
  },
  {
    worker_id: '22222222-2222-2222-2222-222222222222',
    app_url: 'https://atax-parity-fleet.workers.dev',
    status: 'active',
    registered_at: '2026-01-02T00:00:00Z',
    last_heartbeat_at: '2026-01-02T00:00:00Z',
    metadata: {},
  },
];

const ledgerWithDeployments = () => ({
  request: async (path) => {
    if (String(path).startsWith('atax_workers?')) return deploymentsRows;
    throw new Error('Unexpected ledger request ' + path);
  },
  rpc: async () => ({}),
});

function proxyHarness(env = {}, fetchCalls = []) {
  const fetcher = async (url, options = {}) => {
    fetchCalls.push({ url: String(url), options });
    if (String(url).endsWith('/health')) {
      return new Response(JSON.stringify({ status: 'ok', service: 'atax' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (String(url).endsWith('/mcp')) {
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { structuredContent: { result: { echoed: options.body ? JSON.parse(options.body).params : null } } },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  };
  const generated = createConsolidatedTools({
    tools: [],
    invokeTool: async () => ({}),
    canUseScope: () => true,
  });
  const proxy = generated.find((entry) => entry.name === 'atax_deployment_proxy');
  return { proxy, fetcher, fetchCalls };
}

test('deployment proxy lists canonical ledger deployments', async () => {
  const { proxy, fetcher } = proxyHarness();
  const result = await proxy.invoke(
    { operation: 'deployments.list', input: {} },
    ledgerWithDeployments(),
    { scopes: new Set(['atax:read']) },
    { env: {}, fetcher },
  );
  assert.equal(result.count, 2);
  assert.equal(result.active, 2);
  assert.equal(result.deployments[0].hostname, 'atax-dextro1n1laevo.workers.dev');
  assert.deepEqual(result.deployments[0].capabilities, ['codespaces']);
});

test('deployment proxy forwards a single consolidated operation to the target deployment', async () => {
  const fetchCalls = [];
  const { proxy, fetcher } = proxyHarness({ ATAX_PROXY_SHARED_TOKEN: 'shared-deployment-token' }, fetchCalls);
  const result = await proxy.invoke(
    {
      operation: 'proxy',
      input: {
        deployment: 'atax-parity-fleet.workers.dev',
        endpoint: 'atax_work_socket',
        operation: 'atax_work_socket_discover',
        input: { includeSockets: true },
      },
    },
    ledgerWithDeployments(),
    { scopes: new Set(['atax:read']) },
    { env: { ATAX_PROXY_SHARED_TOKEN: 'shared-deployment-token' }, fetcher },
  );
  assert.equal(result.ok, true);
  assert.equal(result.endpoint, 'atax_work_socket');
  assert.equal(result.operation, 'atax_work_socket_discover');
  assert.equal(result.deployment.deployment_id, '22222222-2222-2222-2222-222222222222');
  const call = fetchCalls.find((entry) => entry.url === 'https://atax-parity-fleet.workers.dev/mcp');
  assert.ok(call, 'proxy must POST to the target /mcp endpoint');
  assert.equal(call.options.headers.authorization, 'Bearer shared-deployment-token');
  const body = JSON.parse(call.options.body);
  assert.equal(body.method, 'tools/call');
  assert.equal(body.params.name, 'atax_work_socket');
  assert.equal(body.params.arguments.operation, 'atax_work_socket_discover');
  assert.deepEqual(body.params.arguments.input, { includeSockets: true });
});

test('deployment proxy returns a structured handoff when no token is configured', async () => {
  const { proxy, fetcher } = proxyHarness({}, []);
  const result = await proxy.invoke(
    {
      operation: 'proxy',
      input: {
        deployment: '11111111-1111-1111-1111-111111111111',
        endpoint: 'atax_core',
        operation: 'operations.list',
        input: {},
      },
    },
    ledgerWithDeployments(),
    { scopes: new Set(['atax:read']) },
    { env: {}, fetcher },
  );
  assert.equal(result.ok, false);
  assert.equal(result.executed, false);
  assert.equal(result.reason, 'deployment_proxy_token_not_configured');
  assert.equal(result.handoff_spec.url, 'https://atax-dextro1n1laevo.workers.dev/mcp');
  assert.ok(!JSON.stringify(result).includes('shared-deployment-token'));
});

test('deployment proxy rejects private network targets and unknown deployments', async () => {
  const privateLedger = {
    request: async () => [
      { worker_id: '33333333-3333-3333-3333-333333333333', app_url: 'http://192.168.1.10:8787', status: 'active', metadata: {} },
    ],
    rpc: async () => ({}),
  };
  const { proxy, fetcher } = proxyHarness({ ATAX_PROXY_SHARED_TOKEN: 'shared' }, []);
  const denied = await proxy.invoke(
    { operation: 'proxy', input: { deployment: '33333333-3333-3333-3333-333333333333', endpoint: 'atax_core', operation: 'operations.list', input: {} } },
    privateLedger,
    { scopes: new Set(['atax:read']) },
    { env: { ATAX_PROXY_SHARED_TOKEN: 'shared' }, fetcher },
  );
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /public HTTPS/);

  const missing = await proxy.invoke(
    { operation: 'proxy', input: { deployment: 'no-such-deployment', endpoint: 'atax_core', operation: 'operations.list', input: {} } },
    ledgerWithDeployments(),
    { scopes: new Set(['atax:read']) },
    { env: {}, fetcher },
  );
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /No registered ATAX deployment/);
});

const surfaceEnv = {
  SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
  MCP_SHARED_TOKEN_SHA256: tokenSha,
  MCP_SHARED_SUBJECT: 'consolidated-surface-agent',
  MCP_OWNER_SUBJECT: 'test-canonical-owner',
  MCP_SHARED_SCOPES: 'atax:read atax:write atax:verify',
  MCP_ALLOWED_ORIGINS: 'https://client.example',
};

const upstreamRequests = [];
const upstream = async (url, options = {}) => {
  upstreamRequests.push({ url: String(url), options });
  if (String(url).includes('/rest/v1/atax_workers?')) {
    return Response.json(deploymentsRows);
  }
  if (String(url).includes('/rpc/')) {
    return Response.json({ rpc: url.split('/').at(-1), params: JSON.parse(options.body || '{}') });
  }
  if (String(url).includes('/skill_versions?')) {
    return Response.json([{ version: '2.0', instructions: 'Canonical skill instructions', is_published: true }]);
  }
  if (String(url).includes('/skills?')) {
    return Response.json([{ id: 17, slug: 'coding-router', name: 'Coding Router', status: 'active', current_version_id: 'version-test' }]);
  }
  throw new Error('Unexpected upstream ' + url);
};

const ledger = (fetcher) => {
  const sessionBindings = new Map();
  const request = async (path, method = 'GET', body) => {
    const res = await fetcher('https://project.supabase.co/rest/v1/' + path, {
      method,
      headers: { apikey: 'synthetic-unit-test', accept: 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return res.json();
  };
  return {
    rpc: async (name, params = {}) => {
      if (name === 'atax_working_brain_session_get_v1') return sessionBindings.get(`${params.owner_subject_in}::${params.session_id_in}`) || null;
      if (name === 'atax_working_brain_session_select_v1') {
        const binding = {
          principal_id: params.owner_subject_in,
          session_id: params.session_id_in,
          working_brain_id: params.working_brain_id_in,
          selected_at: new Date().toISOString(),
        };
        sessionBindings.set(`${params.owner_subject_in}::${params.session_id_in}`, binding);
        return binding;
      }
      return request('rpc/' + name, 'POST', params);
    },
    skills: (query) => request('skills?select=id,name,slug,description,status,current_version_id&status=eq.active&or=(slug.ilike.*' + encodeURIComponent(String(query)) + '*,name.ilike.*' + encodeURIComponent(String(query)) + '*)&limit=30'),
    skill: async () => ({ id: 17, slug: 'coding-router', version: '2.0', instructions: 'Canonical skill instructions' }),
    request,
  };
};

const surfaceHandler = (() => {
  const testLedger = ledger(upstream);
  return createRuntimeHandler(upstream, async (env) => ({ ...env, __ledgerDb: testLedger }));
})();

async function postMcp(method, params = {}, envOverride = surfaceEnv, sessionId = 'consolidated-surface-session') {
  const res = await surfaceHandler(
    new Request('https://atax.example/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    envOverride,
  );
  return res.json();
}

test('default MCP surface is consolidated: tools/list exposes only the five endpoints', async () => {
  const listed = await postMcp('tools/list');
  const toolNames = listed.result.tools.map((entry) => entry.name);
  assert.deepEqual([...toolNames].sort(), [...CONSOLIDATED_TOOL_NAMES].sort());
  assert.ok(!toolNames.some((entry) => entry.startsWith('atax_module_')));
  assert.ok(!toolNames.includes('atax_github_file_put'));
});

test('consolidated surface rejects legacy direct tools with actionable guidance', async () => {
  const rejected = await postMcp('tools/call', { name: 'atax_github_file_put', arguments: {} });
  assert.equal(rejected.result.isError, true);
  assert.match(rejected.result.content[0].text, /CONSOLIDATED_SURFACE_REQUIRED/);
  assert.match(rejected.result.content[0].text, /atax_deployment_proxy/);
});

test('consolidated core endpoint serves documentation through the canonical dispatch path', async () => {
  const bound = await ensureTestWorkingBrainSession(surfaceHandler, surfaceEnv, { token, sessionId: 'consolidated-core-session' });
  assert.ok(bound.workingBrainId);
  const called = await postMcp(
    'tools/call',
    { name: 'atax_core', arguments: { operation: 'atax_intro_documentation', input: {} } },
    surfaceEnv,
    'consolidated-core-session',
  );
  assert.equal(called.result.isError, undefined, JSON.stringify(called).slice(0, 400));
  const result = called.result.structuredContent?.result ?? {};
  assert.ok(result.title || result.operationManual || result.intro || result.documentation, JSON.stringify(result).slice(0, 200));
});

test('deployment proxy endpoint works end-to-end through the MCP handler', async () => {
  await ensureTestWorkingBrainSession(surfaceHandler, surfaceEnv, { token, sessionId: 'consolidated-proxy-session' });
  const deployments = await postMcp(
    'tools/call',
    { name: 'atax_deployment_proxy', arguments: { operation: 'deployments.list', input: {} } },
    surfaceEnv,
    'consolidated-proxy-session',
  );
  const result = deployments.result.structuredContent?.result ?? {};
  assert.equal(result.count >= 1, true, JSON.stringify(result).slice(0, 300));
  assert.equal(result.deployments[0].hostname, 'atax-dextro1n1laevo.workers.dev');
});

test('deployment proxy matches per-deployment tokens by deployment_id/app_url without leaking other tokens', async () => {
  const seenAuth = [];
  const generated = createConsolidatedTools({
    tools: [],
    invokeTool: async () => ({}),
    canUseScope: () => true,
  });
  const proxy = generated.find((entry) => entry.name === 'atax_deployment_proxy');
  const db = {
    request: async () => ([
      { worker_id: 'w-alpha', app_url: 'https://alpha.example.workers.dev', status: 'active' },
      { worker_id: 'w-beta', app_url: 'https://beta.example.workers.dev', status: 'active' },
    ]),
  };
  const fetcher = async (_url, init) => {
    seenAuth.push(init.headers.authorization);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent: { result: { ok: true } } } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const tokensJson = JSON.stringify({ 'w-alpha': 'alpha-secret-token-123456' });

  const matched = await proxy.invoke(
    { operation: 'proxy', input: { deployment: 'w-alpha', endpoint: 'atax_core', operation: 'operations.list', input: {} } },
    db,
    { scopes: new Set(['atax:read']) },
    { env: { ATAX_DEPLOYMENT_TOKENS: tokensJson }, fetcher },
  );
  assert.equal(matched.ok, true);
  assert.equal(seenAuth[0], 'Bearer alpha-secret-token-123456');

  const unmatched = await proxy.invoke(
    { operation: 'proxy', input: { deployment: 'w-beta', endpoint: 'atax_core', operation: 'operations.list', input: {} } },
    db,
    { scopes: new Set(['atax:read']) },
    { env: { ATAX_DEPLOYMENT_TOKENS: tokensJson }, fetcher },
  );
  assert.equal(unmatched.proxy_configured, false);
  assert.equal(seenAuth.length, 1);
});

test('deployment proxy authenticates cross-worker calls using Supabase-backed ATAX_PROXY_SHARED_TOKEN (zero CF env vars)', async () => {
  const proxyToken = 'shared-proxy-secret-token-0123456789';
  const sharedLedger = ledger(upstream);
  const targetHandler = createRuntimeHandler(fetch, async () => ({
    __ledgerDb: sharedLedger,
    MCP_SHARED_SUBJECT: 'target-operator',
    MCP_OWNER_SUBJECT: 'target-operator',
    MCP_SHARED_SCOPES: 'atax:read atax:write',
    ATAX_PROXY_SHARED_TOKEN: proxyToken,
  }));
  // Cloudflare Worker env only has Supabase URL/key — never ATAX_PROXY_SHARED_TOKEN
  const targetEnv = {};

  const sourceHandler = createRuntimeHandler(
    async (url, init) => targetHandler(new Request(url, init), targetEnv),
    async () => ({
      __ledgerDb: sharedLedger,
      MCP_SHARED_TOKEN_SHA256: tokenSha,
      MCP_SHARED_SUBJECT: 'source-operator',
      MCP_OWNER_SUBJECT: 'source-operator',
      MCP_SHARED_SCOPES: 'atax:read atax:write',
      ATAX_PROXY_SHARED_TOKEN: proxyToken,
    }),
  );
  const sourceEnv = {};

  const listRes = await sourceHandler(
    new Request('https://atax.local/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Mcp-Session-Id': 'fresh-unselected-session',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'atax_deployment_proxy', arguments: { operation: 'deployments.list', input: {} } },
      }),
    }),
    sourceEnv,
  );
  const listBody = await listRes.json();
  assert.equal(listBody.result.isError, undefined, JSON.stringify(listBody).slice(0, 400));
  assert.equal(listBody.result.structuredContent?.result?.count >= 1, true);

  await ensureTestWorkingBrainSession(sourceHandler, sourceEnv, { token, sessionId: 'cross-worker-session' });
  const proxyRes = await sourceHandler(
    new Request('https://atax.local/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Mcp-Session-Id': 'cross-worker-session',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'atax_deployment_proxy',
          arguments: {
            operation: 'proxy',
            input: {
              deployment: 'atax-dextro1n1laevo.workers.dev',
              endpoint: 'atax_core',
              operation: 'operations.list',
              input: {},
            },
          },
        },
      }),
    }),
    sourceEnv,
  );
  const proxyBody = await proxyRes.json();
  assert.equal(proxyBody.result.isError, undefined, JSON.stringify(proxyBody).slice(0, 400));
  const proxied = proxyBody.result.structuredContent?.result ?? {};
  assert.equal(proxied.ok, true, JSON.stringify(proxied).slice(0, 400));
  assert.equal(proxied.result.endpoint, 'atax_core');
  assert.ok(Array.isArray(proxied.result.operations));
});

test('deployment proxy ignores Cloudflare bootstrapEnv ATAX_PROXY_SHARED_TOKEN when absent from Supabase runtime config', async () => {
  const sharedLedger = ledger(upstream);
  const handler = createRuntimeHandler(fetch, async () => ({
    __ledgerDb: sharedLedger,
    MCP_SHARED_TOKEN_SHA256: tokenSha,
    MCP_SHARED_SUBJECT: 'source-operator',
    MCP_OWNER_SUBJECT: 'source-operator',
    MCP_SHARED_SCOPES: 'atax:read atax:write',
  }));
  await ensureTestWorkingBrainSession(handler, {}, { token, sessionId: 'no-cf-secret-session' });
  const res = await handler(
    new Request('https://atax.local/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Mcp-Session-Id': 'no-cf-secret-session',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'atax_deployment_proxy',
          arguments: {
            operation: 'proxy',
            input: {
              deployment: 'atax-dextro1n1laevo.workers.dev',
              endpoint: 'atax_core',
              operation: 'operations.list',
              input: {},
            },
          },
        },
      }),
    }),
    { ATAX_PROXY_SHARED_TOKEN: 'cf-env-secret-must-be-ignored' },
  );
  const body = await res.json();
  const proxied = body.result.structuredContent?.result ?? {};
  assert.equal(proxied.proxy_configured, false);
  assert.equal(proxied.reason, 'deployment_proxy_token_not_configured');
  assert.match(proxied.note, /Supabase/i);
});

test('consolidated atax_capabilities and atax_work_socket expose atax_remote_workers_availability', async () => {
  const generated = createConsolidatedTools({
    tools: [
      unitTool('atax_capabilities_discover'),
      unitTool('atax_remote_workers_availability'),
      unitTool('atax_compute_local_job_submit', 'atax:write'),
    ],
    invokeTool: async (name, args) => ({ structuredContent: { result: { ok: true, tool: name, args } } }),
    canUseScope: () => true,
  });

  for (const endpointName of ['atax_capabilities', 'atax_work_socket']) {
    const endpoint = generated.find((entry) => entry.name === endpointName);
    assert.ok(endpoint, `Expected ${endpointName} consolidated endpoint`);
    const listed = await endpoint.invoke(
      { operation: 'operations.list' },
      {},
      { scopes: new Set(['atax:read']) },
      {}
    );
    assert.ok(
      listed.operations.some((op) => op.name === 'atax_remote_workers_availability'),
      `Expected ${endpointName} to list atax_remote_workers_availability`
    );
    const res = await endpoint.invoke(
      { operation: 'atax_remote_workers_availability', input: { onlyAvailable: true } },
      {},
      { scopes: new Set(['atax:read']) },
      { env: {}, fetcher: fetch }
    );
    assert.equal(res.ok, true);
    assert.equal(res.tool, 'atax_remote_workers_availability');
    assert.deepEqual(res.args, { onlyAvailable: true });
  }
});
