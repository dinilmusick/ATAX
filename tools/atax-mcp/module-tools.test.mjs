import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createHandler, TOOLS } from './worker.mjs';
import { createDefaultModuleAdapterRegistry } from './default-module-adapters.mjs';
import { PUBLIC_MCP_TOOL_NAMES } from '../../shared/techne-workflow-contract.mjs';

const TOKEN = 'test-module-removal-token';
const TOKEN_SHA = crypto.createHash('sha256').update(TOKEN).digest('hex');

test('Default Techne module adapter registry registers all 6 ATAX module categories', () => {
  const registry = createDefaultModuleAdapterRegistry({
    getTools: () => TOOLS,
    invokeTool: async () => ({ structuredContent: { result: { ok: true } } }),
    canUseScope: () => true,
  });
  const kinds = new Set(registry.listNodeKinds());
  for (const expected of [
    'neura_brain_context',
    'neura_model_rank',
    'neura_llm_inference',
    'neura_intelligence',
    'ferna_furnace',
    'hydra_drive',
    'terra_burrow',
    'agora_message',
    'agora_approval',
    'work_socket',
    'techne_core',
    'techne_deployment',
  ]) {
    assert.ok(kinds.has(expected), `Missing default module adapter nodeKind: ${expected}`);
  }
  for (const cat of ['neura', 'ferna', 'hydra', 'terra', 'agora', 'techne']) {
    assert.ok(registry.listByCategory(cat).length > 0, `Expected at least one adapter for category ${cat}`);
  }
});

test('Legacy atax_module_* tools are not exposed in tools/list and fail closed on tools/call', async () => {
  const env = {
    SUPABASE_URL: 'https://singlemcp.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'dummy',
    MCP_OWNER_SUBJECT: 'owner-1',
    MCP_SHARED_TOKEN_SHA256: TOKEN_SHA,
    MCP_SHARED_SUBJECT: 'owner-1',
    MCP_SHARED_SCOPES: 'atax:read atax:write',
    MCP_TOOL_SURFACE: 'modules',
  };
  const ledger = { rpc: async () => ({}), skills: async () => [], skill: async () => ({}), request: async () => [] };
  const raw = createHandler(async () => Response.json([]), async (b = {}) => ({ ...env, ...b, __ledgerDb: ledger }));
  const rpc = (method, params = {}) =>
    raw(new Request('https://mcp.atax.local/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, 'mcp-session-id': 'sess-mod' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }), env).then((r) => r.json());

  const listRes = await rpc('tools/list');
  assert.deepEqual(listRes.result.tools.map((t) => t.name), [...PUBLIC_MCP_TOOL_NAMES]);

  for (const legacyMod of ['atax_module_brains', 'atax_module_worksockets', 'atax_module_techne', 'atax_module_hydra']) {
    const callRes = await rpc('tools/call', { name: legacyMod, arguments: { operation: 'operations.list' } });
    assert.equal(callRes.result.isError, true);
    assert.match(callRes.result.content[0].text, /SINGLE_MCP_WORKFLOW_INTERFACE_REQUIRED/);
  }
});
