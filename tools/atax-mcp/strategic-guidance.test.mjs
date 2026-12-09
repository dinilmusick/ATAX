import test from 'node:test';
import assert from 'node:assert/strict';
import { routeRpc, TOOLS } from './worker.mjs';

function harness() {
  const calls = [];
  const db = {
    async rpc(name, args) {
      calls.push({ name, args });
      if (name === 'atax_work_node_query_graph_v1') {
        return {
          nodes: [],
          ready_sockets: [],
          metrics: { total_nodes: 0, visions: 0, goals: 0, tasks: 0, ready_sockets_count: 0, decomposing_count: 0, in_progress_count: 0, completed_count: 0, overall_progress: 0 },
        };
      }
      return { ok: true };
    },
    async request() { return []; },
    async skills() { return []; },
    async skill() { return {}; },
  };
  const principal = {
    id: 'owner',
    authMethod: 'jwt',
    scopes: new Set(['atax:read', 'atax:write', 'atax:verify', 'atax:github:read', 'atax:github:create', 'atax:fmrl:execute']),
  };
  const env = {
    __ledgerDb: db,
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner',
    MCP_AUTH_OWNER_SCOPES: 'atax:read atax:write atax:verify atax:github:read atax:github:create atax:fmrl:execute',
    MCP_TOOL_SURFACE: 'legacy',
  };
  return { db, calls, principal, env };
}

test('initialize advertises concise mandatory Multi-Brain hydration and progressive disclosure', async () => {
  const h = harness();
  const response = await routeRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, h.principal, h.env, fetch);
  assert.match(response.result.instructions, /FIRST CONTACT/i);
  assert.match(response.result.instructions, /Working Brain/i);
  assert.match(response.result.instructions, /atax_domain_space_wake/i);
  assert.match(response.result.instructions, /atax_domain_space_context_pack/i);
  assert.match(response.result.instructions, /progressive disclosure/i);
  assert.doesNotMatch(response.result.instructions, /Atax internal agents/);
});

test('intro documentation is available as an explicit tool and wrapped with _guidance', async () => {
  const h = harness();
  assert.ok(TOOLS.some((t) => t.name === 'atax_intro_documentation'));
  const response = await routeRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'atax_intro_documentation', arguments: {} } }, h.principal, h.env, fetch);
  const parsed = JSON.parse(response.result.content[0].text);
  assert.equal(parsed.title, 'ATAX agent orientation');
  assert.equal(parsed.version, 3);
  assert.ok(parsed.firstContact.includes('Before interpreting any incoming turn, including greetings, casual conversation and clarifications, hydrate the active Working Brain.'));
  assert.ok(parsed.brainDesign.length >= 4);
  assert.ok(parsed.progressiveDisclosure.currentGuidance.includes('atax://guidance/preemptive'));
  assert.ok(parsed._guidance);
  assert.ok(Array.isArray(parsed._guidance.recommendedNextCalls));
});

test('tool calls return dynamic _guidance reflecting live graph state', async () => {
  const h = harness();
  const response = await routeRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'atax_query_graph', arguments: {} } }, h.principal, h.env, fetch);
  assert.equal(response.result.structuredContent._guidance.modality, 'graph_observation');
  assert.equal(h.calls.filter((x) => x.name === 'atax_work_node_query_graph_v1').length, 1);
});

test('intro and guidance resources are discoverable', async () => {
  const h = harness();
  const list = await routeRpc({ jsonrpc: '2.0', id: 5, method: 'resources/list', params: {} }, h.principal, h.env, fetch);
  assert.ok(list.result.resources.some((r) => r.uri === 'atax://documentation/intro'));
  assert.ok(list.result.resources.some((r) => r.uri === 'atax://guidance/preemptive'));
});
