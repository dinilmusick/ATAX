import { wrapHandlerWithWorkflowBridge, executeAdmittedDispatchesOnPeer } from './test-session-bootstrap.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler as _rawCreateHandler } from './worker.mjs';
const createHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateHandler(...args));

function makeCustomCapTestHarness({ useResolveFallback = false } = {}) {
  const token = 'terra-burrow-custom-cap-test-token-12345';
  const tokenSha = createHash('sha256').update(token).digest('hex');
  const sessionBindings = new Map();
  const outboundRequests = [];

  const pocketCalcRow = {
    id: '456f5180-ffba-4050-aad6-2fecf1609d88',
    slug: 'pocket-calc',
    name: 'Pocket Calc',
    description: 'Precision web calculator and arithmetic API.',
    status: 'active',
    skill_count: 0,
    endpoint_count: 1,
    mcp_server_count: 0,
    mcp_export_count: 0,
  };

  const calculateEndpoint = {
    id: 'b6ab5e06-2d85-4ef6-a50c-9a9c0fe58b4a',
    capability_id: pocketCalcRow.id,
    slug: 'calculate',
    name: 'Pocket Calc API',
    description: 'Evaluate arithmetic expressions.',
    endpoint_role: 'action',
    execution_kind: 'api',
    method: 'POST',
    url_template: 'https://pocket-calc-7ct.pages.dev/api/calculate',
    side_effect: 'read',
    confirmation_required: false,
    mcp_exposed: true,
    input_schema: {
      type: 'object',
      properties: { expression: { type: 'string' } },
    },
    output_schema: { type: 'object' },
  };

  const definitionEndpoint = {
    id: '11111111-1111-4111-8111-111111111111',
    capability_id: pocketCalcRow.id,
    slug: 'definition',
    name: 'Pocket Calc Definition',
    description: 'Metadata-only definition stub.',
    endpoint_role: 'definition',
    execution_kind: 'none',
    method: null,
    url_template: null,
    mcp_exposed: false,
  };

  const ledger = {
    rpc: async (name, params = {}) => {
      if (name === 'atax_working_brain_session_get_v1') {
        return sessionBindings.get(`${params.owner_subject_in}::${params.session_id_in}`) || null;
      }
      if (name === 'atax_working_brain_session_select_v1') {
        const b = {
          principal_id: params.owner_subject_in,
          session_id: params.session_id_in,
          working_brain_id: params.working_brain_id_in,
        };
        sessionBindings.set(`${params.owner_subject_in}::${params.session_id_in}`, b);
        return b;
      }
      if (name === 'atax_mcp_capabilities_search_v1') {
        // Real PostgreSQL RPC only accepts query_in; limit_in causes PGRST202 404.
        if (Object.prototype.hasOwnProperty.call(params, 'limit_in')) {
          throw new Error('Could not find the function public.atax_mcp_capabilities_search_v1(limit_in, query_in) in the schema cache');
        }
        return [pocketCalcRow];
      }
      if (name === 'atax_mcp_capability_resolve_v1') {
        return {
          status: 'ok',
          capability: pocketCalcRow,
          endpoints: [definitionEndpoint, calculateEndpoint],
          skills: [],
          mcp_servers: [],
          mcp_exports: [],
        };
      }
      if (name === 'atax_mcp_capability_endpoint_get_v1') {
        if (params.capability_in === 'pocket-calc' && params.endpoint_slug_or_id_in === 'calculate') {
          return { status: 'ok', endpoint: calculateEndpoint };
        }
        return { status: 'not_found', code: 'ENDPOINT_NOT_FOUND' };
      }
      return { ok: true };
    },
    request: async (path) => {
      if (String(path).startsWith('capability_endpoints') && !useResolveFallback) {
        return [definitionEndpoint, calculateEndpoint];
      }
      return [];
    },
  };

  const fetcher = async (url, init = {}) => {
    const parsedBody = init.body ? JSON.parse(String(init.body)) : null;
    outboundRequests.push({ url: String(url), method: init.method || 'GET', body: parsedBody });
    if (String(url) === 'https://pocket-calc-7ct.pages.dev/api/calculate') {
      return new Response(
        JSON.stringify({ ok: true, expression: parsedBody?.expression || null, result: 30 }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const env = {
    SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
    MCP_SHARED_TOKEN_SHA256: tokenSha,
    MCP_SHARED_SUBJECT: 'owner-terra-test',
    MCP_OWNER_SUBJECT: 'owner-terra-test',
    MCP_SHARED_SCOPES: 'atax:read atax:write',
    MCP_TOOL_SURFACE: 'consolidated',
  };

  const handler = createHandler(fetcher, async (e) => ({ ...e, __ledgerDb: ledger }));
  const callMcp = async (name, argumentsObj) => {
    const res = await handler(
      new Request('https://atax.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Mcp-Session-Id': 'terra-burrow-cap-session',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: argumentsObj },
        }),
      }),
      env,
      { waitUntil() {} }
    );
    const json = await res.json();
    assert.equal(json.result?.isError, undefined, `Unexpected MCP error: ${JSON.stringify(json)}`);
    return json.result?.structuredContent?.result ?? JSON.parse(json.result.content[0].text);
  };

  return { callMcp, outboundRequests, handler, env, token };
}

test('Custom Terra Burrow capability is discovered and executable via Techne Workflow (direct table hydration)', async () => {
  const { callMcp, outboundRequests, handler, env, token } = makeCustomCapTestHarness({ useResolveFallback: false });

  await callMcp('atax_brains', {
    operation: 'atax_session_brain_select',
    input: { create: { name: 'Terra Burrow Test Brain', description: 'Verify custom capability workflow loop' } },
  });

  const discovered = await callMcp('atax_capabilities', {
    operation: 'atax_capabilities_discover',
    input: { category: 'custom', query: 'pocket-calc' },
  });

  assert.equal(discovered.count, 1);
  assert.equal(discovered.capabilities[0].slug, 'pocket-calc');
  assert.equal(discovered.capabilities[0].endpoints.length, 1);
  assert.equal(discovered.capabilities[0].endpoints[0].slug, 'calculate');

  const execRes = await callMcp('atax_capabilities', {
    operation: 'atax_workflow_execute',
    input: {
      definition: {
        nodes: [
          {
            id: 'calc_expr',
            kind: 'capability_endpoint',
            capabilityCategory: 'custom',
            capabilityId: 'pocket-calc',
            endpointId: 'calculate',
            input: { expression: '(12 + 8) * 3 / 2' },
            checkpoints: { output: true },
          },
        ],
        edges: [],
        outputNodeId: 'calc_expr',
      },
    },
  });

  assert.equal(execRes.status, 'admitted', 'FAIL_DETAIL=' + JSON.stringify(execRes.failure));
  assert.equal(execRes.executionMode, 'event_driven');
  const peerRes = await executeAdmittedDispatchesOnPeer(handler, env, execRes, {
    originUrl: 'https://atax.example',
    headers: { Authorization: `Bearer ${token}`, 'Mcp-Session-Id': 'terra-burrow-cap-session' },
  });
  assert.equal(peerRes.status, 'completed', 'FAIL_DETAIL=' + JSON.stringify(peerRes.failure));
  assert.equal(outboundRequests.length, 1);
  assert.equal(outboundRequests[0].url, 'https://pocket-calc-7ct.pages.dev/api/calculate');
  assert.equal(outboundRequests[0].method, 'POST');
  assert.equal(outboundRequests[0].body?.expression, '(12 + 8) * 3 / 2');
});

test('Custom capability discovery falls back to atax_mcp_capability_resolve_v1 when direct table request is empty', async () => {
  const { callMcp } = makeCustomCapTestHarness({ useResolveFallback: true });

  await callMcp('atax_brains', {
    operation: 'atax_session_brain_select',
    input: { create: { name: 'Terra Burrow Fallback Brain', description: 'Verify resolve fallback' } },
  });

  const discovered = await callMcp('atax_capabilities', {
    operation: 'atax_capabilities_discover',
    input: { category: 'custom', capability_id: 'pocket-calc' },
  });

  assert.equal(discovered.count, 1);
  assert.equal(discovered.capabilities[0].slug, 'pocket-calc');
  assert.equal(discovered.capabilities[0].endpoints[0].slug, 'calculate');
});
