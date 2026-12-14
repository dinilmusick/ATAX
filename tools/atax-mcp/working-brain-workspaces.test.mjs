import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler as createRuntimeHandler } from './worker.mjs';
import { resetVisualState, setVisualState, getVisualState } from './visual-store.mjs';

const token = 'working-brain-workspaces-test-token-123456';
const tokenSha = createHash('sha256').update(token).digest('hex');

const env = {
  SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-fixture-value',
  MCP_SHARED_TOKEN_SHA256: tokenSha,
  MCP_SHARED_SUBJECT: 'workspace-tester',
  MCP_SHARED_SCOPES: 'atax:read atax:write',
};

function createTestHandler() {
  const ledger = {
    rpc: async (name) => {
      if (name === 'atax_work_node_query_graph_v1') return { nodes: [], sockets: [], metrics: {} };
      return { ok: true, rpc: name };
    },
    request: async () => [],
  };
  return createRuntimeHandler(fetch, async (e) => ({ ...e, __ledgerDb: ledger }));
}

async function rpc(handler, method, params = {}) {
  const res = await handler(
    new Request('https://atax.example/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    env,
  );
  return res.json();
}

async function callModule(handler, moduleTool, operation, input = {}) {
  const res = await rpc(handler, 'tools/call', {
    name: moduleTool,
    arguments: { operation, input },
  });
  return res.result;
}

test('Multiple named persistent Working Brains: create, list, update, select by name, isolate mounts, and migrate legacy state', async () => {
  resetVisualState('all');
  const handler = createTestHandler();

  // Strictly 7 public MCP module tools preserved
  const listed = await rpc(handler, 'tools/list');
  assert.equal(listed.result.tools.length, 7);

  // Initialize instructions must include workspace selection rule on connect
  const initRes = await rpc(handler, 'initialize', { protocolVersion: '2025-06-18' });
  assert.match(initRes.result.instructions, /ask the user which workspace/i);
  assert.match(initRes.result.instructions, /atax_visual_brain_working_list/);
  assert.match(initRes.result.instructions, /atax_client_system_prompt_get/);

  // Create two Long-Term Brains to mount into separate Working Brains
  const ltAudio = (await callModule(handler, 'atax_module_visions', 'atax_visual_brain_create', {
    name: 'Audio Engine',
    description: 'DSP and synth presets',
    tags: ['audio', 'dsp'],
  })).structuredContent.result.brain;

  const ltWeb = (await callModule(handler, 'atax_module_visions', 'atax_visual_brain_create', {
    name: 'Web Frontend',
    description: 'React and UI architecture',
    tags: ['react', 'ui'],
  })).structuredContent.result.brain;

  // Create two named Working Brains (user workspaces)
  const wb1Res = (await callModule(handler, 'atax_module_visions', 'atax_visual_brain_working_create', {
    name: 'KONE Live Performance',
    description: 'Recovering the KONE live music performance platform',
    tags: ['kone', 'audio'],
  })).structuredContent.result;
  assert.equal(wb1Res.created, true);
  assert.equal(wb1Res.workingBrain.name, 'KONE Live Performance');
  assert.equal(wb1Res.workingBrain.description, 'Recovering the KONE live music performance platform');
  assert.equal(wb1Res.activeWorkingBrainId, undefined);

  // Mount ltAudio into KONE Live Performance (explicit workingBrainId)
  await callModule(handler, 'atax_module_visions', 'atax_visual_brain_working_mount', {
    workingBrainId: wb1Res.workingBrain.id,
    brain_id: ltAudio.id,
  });

  // Create second workspace and auto-select it
  const wb2Res = (await callModule(handler, 'atax_module_visions', 'atax_visual_brain_working_create', {
    name: 'ULTRST Armada',
    description: 'Cross-repository ecosystem and shared libraries',
    tags: ['ultrst', 'libraries'],
  })).structuredContent.result;
  assert.equal(wb2Res.created, true);
  assert.equal(wb2Res.activeWorkingBrainId, undefined);

  // Mount ltWeb into ULTRST Armada (explicit workingBrainId)
  await callModule(handler, 'atax_module_visions', 'atax_visual_brain_working_mount', {
    workingBrainId: wb2Res.workingBrain.id,
    brain_id: ltWeb.id,
  });

  // Duplicate Working Brain name must fail
  const dupRes = await callModule(handler, 'atax_module_visions', 'atax_visual_brain_working_create', {
    name: 'kone live performance',
    description: 'Duplicate name',
  });
  assert.equal(Boolean(dupRes.isError || dupRes.structuredContent?.result?.isError), true);

  // List Working Brains and verify _cortex exposes availableWorkingBrains
  const listCall = await callModule(handler, 'atax_module_visions', 'atax_visual_brain_working_list', {});
  const listOut = listCall.structuredContent.result;
  assert.ok(listOut.count >= 3);
  assert.ok(listOut.workingBrains.some((w) => w.name === 'KONE Live Performance'));
  assert.ok(listOut.workingBrains.some((w) => w.name === 'ULTRST Armada'));
  assert.ok(listCall.structuredContent._cortex.availableWorkingBrains.length >= 3);

  // Switch back to KONE Live Performance by human-readable name -> ltAudio mount is preserved!
  const selRes = (await callModule(handler, 'atax_module_visions', 'atax_visual_brain_working_select', {
    working_brain: 'KONE Live Performance',
  })).structuredContent.result;
  assert.equal(selRes.selected, true);
  assert.equal(selRes.workingBrain.name, 'KONE Live Performance');
  assert.equal(selRes.workingBrain.mounts.length, 1);
  assert.equal(selRes.workingBrain.mounts[0].brainId, ltAudio.id);

  // Update description
  const updRes = (await callModule(handler, 'atax_module_visions', 'atax_visual_brain_working_update', {
    working_brain: 'KONE Live Performance',
    description: 'Updated KONE live music performance workspace',
  })).structuredContent.result;
  assert.equal(updRes.updated, true);
  assert.equal(updRes.workingBrain.description, 'Updated KONE live music performance workspace');

  // Legacy single-workingBrain state migration
  setVisualState({
    workingBrain: {
      id: 'working-legacy-1',
      name: 'Legacy Workspace',
      description: 'Migrated from single-workingBrain state',
      scopeKey: 'visions:working:working-legacy-1',
      mounts: [],
      masks: [],
    },
    workingBrains: [],
    activeWorkingBrainId: null,
  });
  const migratedState = getVisualState();
  assert.equal(migratedState.workingBrains.length, 1);
  assert.equal(migratedState.workingBrains[0].name, 'Legacy Workspace');
  assert.equal(migratedState.activeWorkingBrainId, 'working-legacy-1');

  resetVisualState('all');
});

test('Client system prompt endpoint: returns ready-to-copy prompt with workspace selection rule, workspaces, and global rules', async () => {
  resetVisualState('all');
  const handler = createTestHandler();

  // Create a named Working Brain and a Global Rule
  await callModule(handler, 'atax_module_visions', 'atax_visual_brain_working_create', {
    name: 'ATAX Core',
    description: 'ATAX MCP server and multi-brain architecture',
  });

  const rs = (await callModule(handler, 'atax_module_visions', 'atax_domain_space_memory_store', {
    name: 'Core Verification Rule',
    note_type: 'rule_set',
    text: '1. Always verify saved state via ATAX read operations.',
    rules: ['Always verify saved state via ATAX read operations.'],
    domain_tags: ['verification'],
  })).structuredContent.result;

  await callModule(handler, 'atax_module_visions', 'atax_domain_space_global_promote', {
    note_id: rs.memory.id,
    rule_number: 1,
    label: 'Verify State',
  });

  // Query atax_client_system_prompt_get via atax_module_settings
  const promptCall = await callModule(handler, 'atax_module_settings', 'atax_client_system_prompt_get', {
    client_name: 'Gemini',
    format: 'full',
  });
  const promptOut = promptCall.structuredContent.result;
  assert.equal(promptOut.clientName, 'Gemini');
  assert.equal(promptOut.format, 'full');
  assert.equal(promptOut.globalRulesCount, 1);
  assert.match(promptOut.systemPrompt, /ATAX System Instructions for Gemini/);
  assert.match(promptOut.systemPrompt, /ask the user/i);
  assert.match(promptOut.systemPrompt, /ATAX Core/);
  assert.match(promptOut.systemPrompt, /Always verify saved state via ATAX read operations\./);

  // Compact format & resource/prompt endpoints also work
  const compactOut = (await callModule(handler, 'atax_module_settings', 'atax_client_system_prompt_get', {
    format: 'compact',
  })).structuredContent.result;
  assert.equal(compactOut.format, 'compact');
  assert.ok(compactOut.systemPrompt.length < promptOut.systemPrompt.length);

  const resRead = await rpc(handler, 'resources/read', { uri: 'atax://documentation/system-prompt' });
  const parsedRes = JSON.parse(resRead.result.contents[0].text);
  assert.match(parsedRes.systemPrompt, /ATAX Core/);

  const promptGet = await rpc(handler, 'prompts/get', { name: 'atax-system-prompt' });
  assert.match(promptGet.result.messages[0].content.text, /ATAX Core/);

  resetVisualState('all');
});
