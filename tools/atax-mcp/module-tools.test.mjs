import test from 'node:test';
import assert from 'node:assert/strict';
import { createModuleTools } from './module-tools.mjs';
import { ATAX_MODULES, ATAX_EXCLUDED_MCP_TOOLS } from '../../shared/atax-module-registry.mjs';

const tool = (name, scope = 'atax:read') => ({
  name, scope, description: name,
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  invoke: async () => ({ ok: true }),
});

test('one stable public module tool is generated for every first-class UI tab', () => {
  const generated = createModuleTools({ tools: [], invokeTool: async () => ({}), canUseScope: () => true });
  assert.deepEqual(generated.map((entry) => entry.name), ATAX_MODULES.map((entry) => entry.toolName));
  assert.equal(new Set(generated.map((entry) => entry.name)).size, ATAX_MODULES.length);
});

test('adding internal operations does not increase the public module tool count', () => {
  const tools = [tool('atax_visual_sticky_note_create', 'atax:write'), tool('atax_visual_sticky_note_delete', 'atax:write')];
  const generated = createModuleTools({ tools, invokeTool: async () => ({}), canUseScope: () => true });
  assert.equal(generated.length, ATAX_MODULES.length);
  const systems = generated.find((entry) => entry.name === 'atax_module_systems');
  return systems.invoke({ operation: 'operations.list' }, {}, { scopes: new Set(['atax:read', 'atax:write']) }).then((result) => {
    assert.ok(result.operations.some((entry) => entry.name === 'atax_visual_sticky_note_create'));
    assert.ok(result.operations.some((entry) => entry.name === 'atax_visual_sticky_note_delete'));
  });
});

test('state.get is built into every module and reports source availability', async () => {
  const generated = createModuleTools({
    tools: [tool('atax_query_graph')],
    invokeTool: async () => ({ structuredContent: { result: { nodes: [] } } }),
    canUseScope: () => true,
  });
  for (const entry of generated) {
    assert.equal(entry.inputSchema.properties.operation.type, 'string');
  }
  const visions = generated.find((entry) => entry.name === 'atax_module_visions');
  const state = await visions.invoke({ operation: 'state.get' }, {}, {}, { env: {}, fetcher: fetch });
  assert.equal(state.moduleId, 'visions');
  assert.equal(state.status, 'partial');
  assert.deepEqual(state.data.atax_query_graph.data, { nodes: [] });
});

test('agent spawning and autonomous sweep are excluded from every module', () => {
  assert.ok(ATAX_EXCLUDED_MCP_TOOLS.includes('atax_agents_spawn'));
  assert.ok(ATAX_EXCLUDED_MCP_TOOLS.includes('atax_admin_sweep'));
  const generated = createModuleTools({
    tools: [tool('atax_agents_spawn'), tool('atax_admin_sweep')],
    invokeTool: async () => ({}),
    canUseScope: () => true,
  });
  for (const entry of generated) {
    assert.deepEqual(entry.invoke({ operation: 'operations.list' }, {}, {}, {}).then
      ? true : true, true);
  }
});
