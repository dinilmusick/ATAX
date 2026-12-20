import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createHandler } from './worker.mjs';
import {
  PUBLIC_MCP_TOOL_NAMES,
  SINGLE_MCP_WORKFLOW_OPERATIONS,
} from '../../shared/techne-workflow-contract.mjs';

const TOKEN = 'test-consolidated-removal-token';
const TOKEN_SHA = crypto.createHash('sha256').update(TOKEN).digest('hex');

function makeHandler(scopes = 'atax:read atax:write') {
  const bindings = new Map();
  const ledger = {
    rpc: async (name, params = {}) => {
      if (name === 'atax_working_brain_session_get_v1') return bindings.get(`${params.owner_subject_in}::${params.session_id_in}`) || null;
      if (name === 'atax_working_brain_session_select_v1') {
        const b = { principal_id: params.owner_subject_in, session_id: params.session_id_in, working_brain_id: params.working_brain_id_in };
        bindings.set(`${params.owner_subject_in}::${params.session_id_in}`, b);
        return b;
      }
      return { ok: true };
    },
    skills: async () => [],
    skill: async () => ({ id: 1, slug: 'test', name: 'Test', instructions: 'test' }),
    request: async () => [],
  };
  const env = {
    SUPABASE_URL: 'https://singlemcp.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'dummy',
    MCP_OWNER_SUBJECT: 'owner-1',
    MCP_SHARED_TOKEN_SHA256: TOKEN_SHA,
    MCP_SHARED_SUBJECT: 'owner-1',
    MCP_SHARED_SCOPES: scopes,
  };
  const raw = createHandler(async () => Response.json([]), async (b = {}) => ({ ...env, ...b, __ledgerDb: ledger }));
  return (method, params = {}) =>
    raw(new Request('https://mcp.atax.local/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, 'mcp-session-id': 'sess-cons' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }), env).then((r) => r.json());
}

test('Legacy consolidated surface is removed: tools/list exposes ONLY atax_workflow and its 4 companion endpoints', async () => {
  const rpc = makeHandler();
  const res = await rpc('tools/list');
  assert.deepEqual(res.result.tools.map((t) => t.name), [...PUBLIC_MCP_TOOL_NAMES]);
});

test('Legacy consolidated tool names fail closed with SINGLE_MCP_WORKFLOW_INTERFACE_REQUIRED', async () => {
  const rpc = makeHandler();
  for (const legacy of ['atax_core', 'atax_brains', 'atax_work_socket', 'atax_capabilities', 'atax_deployment_proxy']) {
    const res = await rpc('tools/call', { name: legacy, arguments: { operation: 'operations.list' } });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /SINGLE_MCP_WORKFLOW_INTERFACE_REQUIRED/);
  }
});

test('atax_workflow operations.list exposes all canonical operations and filters by scope', async () => {
  const rwRpc = makeHandler('atax:read atax:write');
  const rwRes = await rwRpc('tools/call', { name: 'atax_workflow', arguments: { operation: 'operations.list' } });
  const rwOps = new Set(rwRes.result.structuredContent.result.operations.map((o) => o.name));
  for (const op of SINGLE_MCP_WORKFLOW_OPERATIONS) {
    assert.ok(rwOps.has(op), `Expected canonical operation ${op}`);
  }

  const roRpc = makeHandler('atax:read');
  const roRes = await roRpc('tools/call', { name: 'atax_workflow', arguments: { operation: 'operations.list' } });
  const roOps = roRes.result.structuredContent.result.operations;
  assert.ok(roOps.every((o) => o.scope === 'atax:read'));
  assert.ok(!roOps.some((o) => o.name === 'execute'));
});
