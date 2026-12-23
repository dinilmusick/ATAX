import { wrapHandlerWithWorkflowBridge } from './test-session-bootstrap.mjs';
import { ATAX_MODULES } from '../../shared/atax-module-registry.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_MCP_TOOL_NAMES } from '../../shared/techne-workflow-contract.mjs';
import { createHash } from 'node:crypto';
import { createHandler as _rawCreateRuntimeHandler } from './worker.mjs';
const createRuntimeHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateRuntimeHandler(...args));
import { resetBrainState, setBrainState, getBrainState } from './brain-store.mjs';

const token = 'working-brain-workspaces-test-token-123456';
const tokenSha = createHash('sha256').update(token).digest('hex');

const env = {
  ATAX_MCP_VERBOSE: 'true',
  SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-fixture-value',
  MCP_SHARED_TOKEN_SHA256: tokenSha,
  MCP_SHARED_SUBJECT: 'workspace-tester',
  MCP_SHARED_SCOPES: 'atax:read atax:write',
  MCP_TOOL_SURFACE: 'modules',
};

function createTestHandler() {
  const sessionBindings = new Map();
  const ledger = {
    rpc: async (name, params = {}) => {
      if (name === 'atax_working_brain_session_get_v1') {
        return sessionBindings.get(`${params.owner_subject_in}::${params.session_id_in}`) || null;
      }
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
      if (name === 'atax_work_node_query_graph_v1') return { nodes: [], sockets: [], metrics: {} };
      return { ok: true, rpc: name };
    },
    request: async () => [],
  };
  return createRuntimeHandler(fetch, async (e) => ({ ...e, __ledgerDb: ledger }));
}

async function rpc(handler, method, params = {}, sessionId = 'workspace-test-client') {
  const res = await handler(
    new Request('https://atax.example/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    env,
  );
  return res.json();
}

async function callModule(handler, moduleTool, operation, input = {}, session = 'workspace-test-client') {
  const sessionId = typeof session === 'string' ? session : session?.sessionId || 'workspace-test-client';
  const res = await rpc(handler, 'tools/call', {
    name: moduleTool,
    arguments: { operation, input },
  }, sessionId);
  return res.result;
}

test('Multiple named Working Brains: bind per-client sessions, isolate mounts, and migrate legacy state', async () => {
  resetBrainState('all');
  const handler = createTestHandler();

  // Strictly 7 public MCP module tools preserved
  const listed = await rpc(handler, 'tools/list');
  assert.deepEqual(listed.result.tools.map((t) => t.name), [...PUBLIC_MCP_TOOL_NAMES]);

  // Initialize instructions must include workspace selection rule on connect
  const initRes = await rpc(handler, 'initialize', { protocolVersion: '2025-06-18' });
  assert.match(initRes.result.instructions, /ask the user which workspace/i);
  assert.match(initRes.result.instructions, /session\.brain\.options/);
  assert.match(initRes.result.instructions, /session\.brain\.select/);
  assert.match(initRes.result.instructions, /NO global active fallback/);
  assert.match(initRes.result.instructions, /atax_client_system_prompt_get/);

  // Each client explicitly creates/selects its own Working Brain session.
  const wb1Res = await callModule(handler, 'atax_module_brains', 'atax_session_brain_select', {
    create: {
      name: 'KONE Live Performance',
      description: 'Recovering the KONE live music performance platform',
      domain_tags: ['kone', 'audio'],
    },
  }, 'client-kone');
  const wb2Res = await callModule(handler, 'atax_module_brains', 'atax_session_brain_select', {
    create: {
      name: 'ULTRST Armada',
      description: 'Cross-repository ecosystem and shared libraries',
      domain_tags: ['ultrst', 'libraries'],
    },
  }, 'client-ultrst');
  const wb1 = wb1Res.structuredContent.result.working_brain;
  const wb2 = wb2Res.structuredContent.result.working_brain;
  assert.equal(wb1.name, 'KONE Live Performance');
  assert.equal(wb1.description, 'Recovering the KONE live music performance platform');
  assert.equal(wb2.name, 'ULTRST Armada');

  // Resource reads are session-bound, and the Brain state resource exposes metadata only.
  const unselectedResource = await rpc(handler, 'resources/read', { uri: 'atax://brain/state' }, 'unselected-client');
  assert.equal(unselectedResource.error?.data?.code, 'WORKING_BRAIN_SELECTION_REQUIRED');
  const selectedResource = await rpc(handler, 'resources/read', { uri: 'atax://brain/state' }, 'client-kone');
  const selectedBrainState = JSON.parse(selectedResource.result.contents[0].text);
  assert.equal(selectedBrainState.selectedWorkingBrainId, wb1.id);
  assert.equal(selectedBrainState.contextMode, 'lazy');
  assert.equal('stickyNotes' in selectedBrainState, false);

  // Create Persistent Brains inside their respective selected sessions.
  const ltAudio = (await callModule(handler, 'atax_module_brains', 'atax_brain_create', {
    name: 'Audio Engine',
    description: 'DSP and synth presets',
    tags: ['audio', 'dsp'],
  }, 'client-kone')).structuredContent.result.brain;
  const ltWeb = (await callModule(handler, 'atax_module_brains', 'atax_brain_create', {
    name: 'Web Frontend',
    description: 'React and UI architecture',
    tags: ['react', 'ui'],
  }, 'client-ultrst')).structuredContent.result.brain;

  // Mount each Persistent Brain only into the Working Brain bound to that client session.
  await callModule(handler, 'atax_module_brains', 'atax_brain_working_mount', {
    workingBrainId: wb1.id,
    brain_id: ltAudio.id,
  }, 'client-kone');
  await callModule(handler, 'atax_module_brains', 'atax_brain_working_mount', {
    workingBrainId: wb2.id,
    brain_id: ltWeb.id,
  }, 'client-ultrst');

  // Duplicate Working Brain names are rejected during explicit session creation.
  const dupRes = await callModule(handler, 'atax_module_brains', 'atax_session_brain_select', {
    create: { name: 'kone live performance', description: 'Duplicate name' },
  }, 'duplicate-client');
  assert.equal(dupRes.isError, true);

  // Catalogue remains available and contains both independent workspaces.
  const listCall = await callModule(handler, 'atax_module_brains', 'atax_brain_working_list', {}, 'client-kone');
  const listOut = listCall.structuredContent.result;
  assert.ok(listOut.count >= 2);
  assert.ok(listOut.workingBrains.some((w) => w.name === 'KONE Live Performance'));
  assert.ok(listOut.workingBrains.some((w) => w.name === 'ULTRST Armada'));

  // Selecting an existing Working Brain is a durable session binding, not a global active switch.
  const selRes = await callModule(handler, 'atax_module_brains', 'atax_session_brain_select', {
    working_brain_id: wb1.id,
  }, 'client-ultrst');
  assert.equal(selRes.structuredContent.result.selected, true);
  assert.equal(selRes.structuredContent.result.working_brain.name, 'KONE Live Performance');
  assert.equal(selRes.structuredContent.result.working_brain.mounts.length, 1);
  assert.equal(selRes.structuredContent.result.working_brain.mounts[0].brainId, ltAudio.id);

  // Update by explicit Working Brain ID; no name-based/global selection.
  const updRes = await callModule(handler, 'atax_module_brains', 'atax_brain_working_update', {
    workingBrainId: wb1.id,
    description: 'Updated KONE live music performance workspace',
  }, 'client-kone');
  assert.equal(updRes.structuredContent.result.updated, true);
  assert.equal(updRes.structuredContent.result.workingBrain.description, 'Updated KONE live music performance workspace');

  // Legacy single-workingBrain state migrates into the collection without inventing a global active Brain.
  setBrainState({
    workingBrain: {
      id: 'working-legacy-1',
      name: 'Legacy Workspace',
      description: 'Migrated from single-workingBrain state',
      scopeKey: 'visions:working:working-legacy-1',
      mounts: [],
      masks: [],
    },
    workingBrains: [],
  });
  const migratedState = getBrainState();
  assert.equal(migratedState.workingBrains.length, 1);
  assert.equal(migratedState.workingBrains[0].name, 'Legacy Workspace');
  assert.equal('activeWorkingBrainId' in migratedState, false);

  resetBrainState('all');
});

test('Client system prompt endpoint: returns ready-to-copy prompt with workspace selection rule, workspaces, and global rules', async () => {
  resetBrainState('all');
  const handler = createTestHandler();

  // Create and bind a named Working Brain for this prompt-client session.
  await callModule(handler, 'atax_module_brains', 'atax_session_brain_select', {
    create: { name: 'ATAX Core', description: 'ATAX MCP server and multi-brain architecture' },
  }, 'prompt-client');

  const rs = (await callModule(handler, 'atax_module_brains', 'atax_domain_space_memory_store', {
    name: 'Core Verification Rule',
    note_type: 'rule_set',
    text: '1. Always verify saved state via ATAX read operations.',
    rules: ['Always verify saved state via ATAX read operations.'],
    domain_tags: ['verification'],
  }, 'prompt-client')).structuredContent.result;

  await callModule(handler, 'atax_module_brains', 'atax_domain_space_global_promote', {
    note_id: rs.memory.id,
    rule_number: 1,
    label: 'Verify State',
  }, 'prompt-client');

  // Query atax_client_system_prompt_get via atax_module_settings
  const promptCall = await callModule(handler, 'atax_module_settings', 'atax_client_system_prompt_get', {
    client_name: 'Gemini',
    format: 'full',
  }, 'prompt-client');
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
  }, 'prompt-client')).structuredContent.result;
  assert.equal(compactOut.format, 'compact');
  assert.ok(compactOut.systemPrompt.length < promptOut.systemPrompt.length);

  const resRead = await rpc(handler, 'resources/read', { uri: 'atax://documentation/system-prompt' }, 'prompt-client');
  const parsedRes = JSON.parse(resRead.result.contents[0].text);
  assert.match(parsedRes.systemPrompt, /ATAX Core/);

  const promptGet = await rpc(handler, 'prompts/get', { name: 'atax-system-prompt' }, 'prompt-client');
  assert.match(promptGet.result.messages[0].content.text, /ATAX Core/);

  resetBrainState('all');
});
