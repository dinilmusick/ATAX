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
  assert.equal(ATAX_MODULES.length, 7);
  assert.ok(!ATAX_MODULES.some((entry) => entry.id === 'systems'));
  const generated = createModuleTools({ tools: [], invokeTool: async () => ({}), canUseScope: () => true });
  assert.deepEqual(generated.map((entry) => entry.name), ATAX_MODULES.map((entry) => entry.toolName));
  assert.equal(new Set(generated.map((entry) => entry.name)).size, ATAX_MODULES.length);
});

test('adding internal operations does not increase the public module tool count', () => {
  const tools = [tool('atax_brain_sticky_note_create', 'atax:write'), tool('atax_brain_sticky_note_delete', 'atax:write')];
  const generated = createModuleTools({ tools, invokeTool: async () => ({}), canUseScope: () => true });
  assert.equal(generated.length, ATAX_MODULES.length);
  const brainsModule = generated.find((entry) => entry.name === 'atax_module_brains');
  return brainsModule.invoke({ operation: 'operations.list' }, {}, { scopes: new Set(['atax:read', 'atax:write']) }).then((result) => {
    assert.ok(result.operations.some((entry) => entry.name === 'atax_brain_sticky_note_create'));
    assert.ok(result.operations.some((entry) => entry.name === 'atax_brain_sticky_note_delete'));
  });
});

test('state.get is built into every module and reports source availability', async () => {
  const generated = createModuleTools({
    tools: [tool('atax_query_graph'), tool('atax_skills_search')],
    invokeTool: async () => ({ structuredContent: { result: { nodes: [] } } }),
    canUseScope: () => true,
  });
  for (const entry of generated) {
    assert.equal(entry.inputSchema.properties.operation.type, 'string');
  }
  const brainsModule = generated.find((entry) => entry.name === 'atax_module_brains');
  const state = await brainsModule.invoke({ operation: 'state.get' }, {}, {}, { env: {}, fetcher: fetch });
  assert.equal(state.moduleId, 'brains');
  assert.equal(state.status, 'ready');
  assert.deepEqual(state.data.atax_query_graph.data, { nodes: [] });
  assert.equal(state.data.atax_brain_state_get, undefined);

  const skillsModule = generated.find((entry) => entry.name === 'atax_module_skills');
  const skillsState = await skillsModule.invoke({ operation: 'state.get' }, {}, {}, { env: {}, fetcher: fetch });
  assert.equal(skillsState.moduleId, 'skills');
  assert.equal(skillsState.status, 'partial');
});

test('agent spawning, autonomous sweep, and whole-Brain dump tools are excluded from every module', async () => {
  assert.ok(ATAX_EXCLUDED_MCP_TOOLS.includes('atax_agents_spawn'));
  assert.ok(ATAX_EXCLUDED_MCP_TOOLS.includes('atax_admin_sweep'));
  assert.ok(ATAX_EXCLUDED_MCP_TOOLS.includes('atax_brain_state_get'));
  assert.ok(ATAX_EXCLUDED_MCP_TOOLS.includes('atax_brain_definition_get'));
  const generated = createModuleTools({
    tools: [
      tool('atax_agents_spawn'),
      tool('atax_admin_sweep'),
      tool('atax_brain_state_get'),
      tool('atax_brain_definition_get'),
    ],
    invokeTool: async () => ({}),
    canUseScope: () => true,
  });
  for (const entry of generated) {
    const result = await entry.invoke({ operation: 'operations.list' }, {}, {}, {});
    const names = result.operations.map((operation) => operation.name);
    assert.ok(!names.includes('atax_agents_spawn'));
    assert.ok(!names.includes('atax_admin_sweep'));
    assert.ok(!names.includes('atax_brain_state_get'));
    assert.ok(!names.includes('atax_brain_definition_get'));
  }
});

test('module dispatch enforces operation-level scopes and rejects unknown operations', async () => {
  const generated = createModuleTools({
    tools: [tool('atax_brain_sticky_note_create', 'atax:write')],
    invokeTool: async () => ({ content: [{ type: 'text', text: 'should not run' }] }),
    canUseScope: (_principal, scope) => scope === 'atax:read',
  });
  const brainsModule = generated.find((entry) => entry.name === 'atax_module_brains');
  const listed = await brainsModule.invoke({ operation: 'operations.list' }, {}, {}, {});
  assert.ok(!listed.operations.some((operation) => operation.name === 'atax_brain_sticky_note_create'));
  const denied = await brainsModule.invoke({ operation: 'atax_brain_sticky_note_create' }, {}, {}, {});
  assert.equal(denied.isError, true);
  const unknown = await brainsModule.invoke({ operation: 'not_registered' }, {}, {}, {});
  assert.equal(unknown.isError, true);
});

test('vision upsert cannot trigger autonomous decomposition', async () => {
  let received;
  const generated = createModuleTools({
    tools: [tool('atax_upsert_node', 'atax:write')],
    invokeTool: async (_name, input) => { received = input; return { ok: true }; },
    canUseScope: () => true,
  });
  const brainsModule = generated.find((entry) => entry.name === 'atax_module_brains');
  const denied = await brainsModule.invoke({ operation: 'atax_upsert_node', input: { autoDecompose: true } }, {}, {}, {});
  assert.equal(denied.isError, true);
  await brainsModule.invoke({ operation: 'atax_upsert_node', input: { level: 'task' } }, {}, {}, {});
  assert.equal(received.autoDecompose, false);
});

test('module dispatch passes skipEnvelope to inner invocations to avoid duplicate _cortex CPU work', async () => {
  const seenOptions = [];
  const tools = [
    { name: 'atax_accounts_list', description: 'List accounts', scope: 'atax:read', inputSchema: { type: 'object', properties: {} } },
    { name: 'atax_github_file_get', description: 'Get file', scope: 'atax:github:read', inputSchema: { type: 'object', properties: {} } },
  ];
  const modules = createModuleTools({
    tools,
    canUseScope: () => true,
    invokeTool: async (name, _args, _principal, _env, _fetcher, options) => {
      seenOptions.push({ name, skipEnvelope: Boolean(options?.skipEnvelope) });
      return { structuredContent: { result: { ok: true, name } } };
    },
  });
  const settings = modules.find((m) => m.name === 'atax_module_settings');
  assert.ok(settings);
  await settings.invoke({ operation: 'atax_github_file_get', input: {} }, null, {}, {});
  await settings.invoke({ operation: 'state.get' }, null, {}, {});
  assert.ok(seenOptions.length >= 2);
  assert.ok(seenOptions.every((entry) => entry.skipEnvelope === true));
});
