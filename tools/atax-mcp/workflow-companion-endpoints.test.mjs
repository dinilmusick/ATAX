import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createHandler } from './worker.mjs';
import {
  addCustomEdge,
  addStickyNote,
  createBrain,
  createWorkingBrain,
  mountBrainIntoWorking,
  upsertWorkingBrainMask,
} from './brain-store.mjs';
import {
  DEFAULT_WORKFLOW_RUN_HISTORY_MINUTES,
  MAX_WORKFLOW_RUN_HISTORY_DAYS,
  PUBLIC_MCP_TOOL_NAMES,
  PUBLIC_MCP_WORKFLOW_DEBUG_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_HANDLE_SUGGEST_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_NODES_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_RUN_HISTORY_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_TOOL_NAME,
  PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME,
  PUBLIC_MCP_PLAN_TOOL_NAME,
  parseWorkflowHistoryDuration,
} from '../../shared/techne-workflow-contract.mjs';

const TEST_TOKEN = 'test-workflow-companion-token-secret';
const TEST_TOKEN_SHA = crypto.createHash('sha256').update(TEST_TOKEN).digest('hex');

function makeTestHarness(extraEnv = {}) {
  const sessionBindings = new Map();
  const env = {
    SUPABASE_URL: 'https://companion-test.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
    MCP_OWNER_SUBJECT: 'owner-companion-test',
    MCP_SHARED_TOKEN_SHA256: TEST_TOKEN_SHA,
    MCP_SHARED_SUBJECT: 'owner-companion-test',
    MCP_SHARED_SCOPES: 'atax:read atax:write',
    ...extraEnv,
  };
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
        };
        sessionBindings.set(`${params.owner_subject_in}::${params.session_id_in}`, binding);
        return binding;
      }
      return { ok: true };
    },
    skills: async () => [],
    skill: async () => ({}),
    request: async () => [],
  };
  const handler = createHandler(
    async () => Response.json([]),
    async (base = {}) => ({ ...env, ...base, __ledgerDb: ledger }),
  );
  const sessionId = 'companion-test-session';

  async function rpc(method, params = {}) {
    const req = new Request('https://mcp.atax.local/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TEST_TOKEN}`,
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const res = await handler(req, env);
    assert.equal(res.status, 200);
    return res.json();
  }

  async function callTool(name, args = {}) {
    const json = await rpc('tools/call', { name, arguments: args });
    return json.result;
  }

  async function bindSession() {
    const res = await callTool(PUBLIC_MCP_WORKFLOW_TOOL_NAME, {
      operation: 'session.brain.select',
      input: {
        create: {
          name: `Companion Endpoints Test Brain ${crypto.randomUUID().slice(0, 8)}`,
          description: 'Session workspace for testing the 4 workflow companion MCP endpoints.',
          domain_tags: ['test', 'workflow-companions'],
        },
      },
    });
    assert.ok(!res.isError, `Expected session binding to succeed: ${JSON.stringify(res)}`);
  }

  return { rpc, callTool, bindSession };
}

test('tools/list exposes exact 7-tool public workflow + working brain + plan surface and nothing else', async () => {
  const { rpc } = makeTestHarness();
  const listed = await rpc('tools/list', {});
  const names = listed.result.tools.map((t) => t.name);
  assert.deepEqual(names, [...PUBLIC_MCP_TOOL_NAMES]);
  assert.equal(names.length, 7);
  assert.deepEqual(names, [
    'atax_workflow',
    'atax_workflow_debug',
    'atax_workflow_nodes',
    'atax_workflow_handle_suggest',
    'atax_workflow_run_history',
    'atax_working_brain_load',
    'atax_plan',
  ]);
});

test('parseWorkflowHistoryDuration enforces 5m default and 30d maximum', () => {
  const def = parseWorkflowHistoryDuration();
  assert.equal(def.duration, '5m');
  assert.equal(def.defaultApplied, true);
  assert.equal(def.durationMs, DEFAULT_WORKFLOW_RUN_HISTORY_MINUTES * 60 * 1000);
  assert.equal(def.maxDurationDays, MAX_WORKFLOW_RUN_HISTORY_DAYS);

  const sevenDays = parseWorkflowHistoryDuration({ duration: '7d' });
  assert.equal(sevenDays.durationMs, 7 * 24 * 60 * 60 * 1000);
  assert.equal(sevenDays.defaultApplied, false);

  const maxDays = parseWorkflowHistoryDuration({ duration: `${MAX_WORKFLOW_RUN_HISTORY_DAYS}d` });
  assert.equal(maxDays.durationMs, 30 * 24 * 60 * 60 * 1000);

  assert.throws(() => parseWorkflowHistoryDuration({ duration: '31d' }));
  assert.throws(() => parseWorkflowHistoryDuration({ durationDays: 45 }));
});

test('atax_workflow_nodes lists built-in, module-category, and capability nodes with handles', async () => {
  const { callTool, bindSession } = makeTestHarness();
  await bindSession();

  const res = await callTool(PUBLIC_MCP_WORKFLOW_NODES_TOOL_NAME, {});
  assert.ok(!res.isError, `Unexpected error: ${JSON.stringify(res)}`);
  const payload = res.structuredContent.result;
  assert.ok(payload.nodeCount > 0);
  assert.ok(payload.capabilityNodeCount > 0);
  assert.ok(Object.keys(payload.byCategory || {}).length > 0);

  const scriptNode = payload.nodes.find((n) => n.nodeKind === 'script');
  assert.ok(scriptNode, 'script built-in node should be listed');
  assert.ok(Array.isArray(scriptNode.handles?.inputs) && scriptNode.handles.inputs.length > 0);
  assert.ok(Array.isArray(scriptNode.handles?.outputs) && scriptNode.handles.outputs.length > 0);

  const filtered = await callTool(PUBLIC_MCP_WORKFLOW_NODES_TOOL_NAME, {
    query: 'branch',
    include_capabilities: false,
  });
  assert.ok(!filtered.isError);
  assert.ok(filtered.structuredContent.result.nodes.some((n) => n.nodeKind === 'branch'));
});

test('atax_workflow_handle_suggest targets a workflow node handle and suggests compatible nodes while preventing cycles', async () => {
  const { callTool, bindSession } = makeTestHarness();
  await bindSession();

  const definition = {
    name: 'Handle Suggest Graph',
    schemaVersion: 1,
    nodes: [
      { id: 'start', kind: 'script', input: { value: 1 } },
      { id: 'mid', kind: 'branch', input: { condition: true } },
      { id: 'sink', kind: 'eval', input: {} },
    ],
    edges: [
      { source: 'start', target: 'mid' },
    ],
    outputNodeId: 'sink',
  };

  const res = await callTool(PUBLIC_MCP_WORKFLOW_HANDLE_SUGGEST_TOOL_NAME, {
    definition,
    node_id: 'mid',
    handle_id: 'true',
    handle_direction: 'output',
    limit: 20,
  });
  assert.ok(!res.isError, `Unexpected error: ${JSON.stringify(res)}`);
  const data = res.structuredContent.result;
  assert.equal(data.target.nodeId, 'mid');
  assert.equal(data.target.handle.id, 'true');
  assert.equal(data.target.handle.direction, 'output');

  const existingIds = (data.existingWorkflowNodes || []).map((n) => n.nodeId);
  assert.ok(existingIds.includes('sink'), 'sink should be a valid compatible downstream target');
  assert.ok(!existingIds.includes('start'), 'start must be excluded because mid -> start would create a cycle');
  assert.ok(!existingIds.includes('mid'), 'self-loops must be excluded');
  assert.ok(Array.isArray(data.suggestions) && data.suggestions.length > 0, 'catalog suggestions should be returned');
});

test('atax_workflow_debug inspects admitted dispatch state without coordinator-side execution', async () => {
  const { callTool, bindSession } = makeTestHarness();
  await bindSession();

  const execRes = await callTool(PUBLIC_MCP_WORKFLOW_TOOL_NAME, {
    operation: 'execute',
    input: {
      definition: {
        name: 'Debuggable Linear Workflow',
        schemaVersion: 1,
        nodes: [
          {
            id: 'step_a',
            kind: 'script',
            checkpoints: { input: true, output: true },
            input: { greeting: 'hello', count: 3 },
          },
          {
            id: 'step_b',
            kind: 'script',
            checkpoints: { input: true, output: true },
            input: { suffix: 'world' },
          },
        ],
        edges: [
          { source: 'step_a', target: 'step_b', sourceField: 'greeting', targetField: 'incomingGreeting' },
        ],
        outputNodeId: 'step_b',
      },
    },
  });
  assert.ok(!execRes.isError, `Workflow execution failed: ${JSON.stringify(execRes)}`);
  const receipt = execRes.structuredContent.result;
  assert.equal(receipt.status, 'admitted');
  assert.equal(receipt.executionMode, 'event_driven');
  assert.ok(receipt.initialDispatchIds.length > 0);

  const debugRes = await callTool(PUBLIC_MCP_WORKFLOW_DEBUG_TOOL_NAME, {
    run_id: receipt.runId,
    workflow_id: receipt.workflowId,
  });
  assert.ok(!debugRes.isError, `Debug endpoint failed: ${JSON.stringify(debugRes)}`);
  const debug = debugRes.structuredContent.result;
  assert.equal(debug.runId, receipt.runId);
  assert.equal(debug.workflowId, receipt.workflowId);
  assert.equal(debug.status, 'admitted');
  assert.ok(Array.isArray(debug.nodes) && debug.nodes.length === 2);
  assert.ok(Array.isArray(debug.edges) && debug.edges.length === 1);
  assert.equal(debug.edges[0].source, 'step_a');
  assert.equal(debug.edges[0].target, 'step_b');
  assert.equal(debug.edges[0].data?.payload, undefined);
  assert.deepEqual(debug.checkpoints, [], 'Coordinator must not create node checkpoints before an external worker receipt.');

  // Filter to a single node
  const nodeOnly = await callTool(PUBLIC_MCP_WORKFLOW_DEBUG_TOOL_NAME, {
    run_id: receipt.runId,
    node_id: 'step_b',
  });
  assert.ok(!nodeOnly.isError);
  assert.equal(nodeOnly.structuredContent.result.nodes.length, 1);
  assert.equal(nodeOnly.structuredContent.result.nodes[0].nodeId, 'step_b');
});

test('atax_workflow_run_history returns recent runs with 5m default and enforces 30d max', async () => {
  const { callTool, bindSession } = makeTestHarness();
  await bindSession();

  const execRes = await callTool(PUBLIC_MCP_WORKFLOW_TOOL_NAME, {
    operation: 'execute',
    input: {
      definition: {
        name: 'History Probe Workflow',
        schemaVersion: 1,
        nodes: [{ id: 'only', kind: 'script', input: { ok: true } }],
        edges: [],
        outputNodeId: 'only',
      },
    },
  });
  assert.ok(!execRes.isError);
  const runId = execRes.structuredContent.result.runId;

  const defaultHist = await callTool(PUBLIC_MCP_WORKFLOW_RUN_HISTORY_TOOL_NAME, {});
  assert.ok(!defaultHist.isError, `Default run history failed: ${JSON.stringify(defaultHist)}`);
  const defaultPayload = defaultHist.structuredContent.result;
  assert.equal(defaultPayload.window.defaultApplied, true);
  assert.equal(defaultPayload.window.durationMs, DEFAULT_WORKFLOW_RUN_HISTORY_MINUTES * 60 * 1000);
  assert.equal(defaultPayload.window.maxDurationDays, MAX_WORKFLOW_RUN_HISTORY_DAYS);
  assert.ok(defaultPayload.runs.some((r) => r.runId === runId), 'just-executed run should appear in 5-minute default history');

  const customHist = await callTool(PUBLIC_MCP_WORKFLOW_RUN_HISTORY_TOOL_NAME, {
    duration: '14d',
  });
  assert.ok(!customHist.isError);
  assert.equal(customHist.structuredContent.result.window.defaultApplied, false);
  assert.ok(customHist.structuredContent.result.runs.some((r) => r.runId === runId));

  const tooLong = await callTool(PUBLIC_MCP_WORKFLOW_RUN_HISTORY_TOOL_NAME, {
    duration: '31d',
  });
  assert.equal(tooLong.isError, true);
});

test('atax_working_brain_load bootstraps session Working Brain selection and returns focal-viewport context without dumping full brain', async () => {
  const { callTool } = makeTestHarness();

  // First contact before any Working Brain is selected must succeed (bootstrap exempt) and list options without dumping a brain
  const firstContact = await callTool(PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME, {});
  assert.ok(!firstContact.isError, `First-contact call should not fail: ${JSON.stringify(firstContact)}`);
  const firstPayload = firstContact.structuredContent.result;
  assert.equal(firstPayload.loaded, false);
  assert.equal(firstPayload.selection_required, true);
  assert.equal(firstPayload.context_mode, 'focal_viewport');
  assert.equal(firstPayload.full_brain_dumped, false);

  // Create and load a topic-specific Working Brain for this MCP session
  const created = await callTool(PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME, {
    create: {
      name: 'Second Brain Focal Test',
      description: 'Verifies session Working Brain loading with focal-viewport retrieval.',
      domain_tags: ['second-brain', 'focal-viewport'],
    },
  });
  assert.ok(!created.isError, `Expected create+load to succeed: ${JSON.stringify(created)}`);
  const loadedPayload = created.structuredContent.result;
  assert.equal(loadedPayload.loaded, true);
  assert.equal(loadedPayload.context_mode, 'focal_viewport');
  assert.equal(loadedPayload.full_brain_dumped, false);
  assert.ok(loadedPayload.working_brain_id);
  assert.equal(loadedPayload.working_brain.name, 'Second Brain Focal Test');
  assert.equal(loadedPayload.working_brain.definition, undefined, 'full brain definition must never be dumped');
  assert.equal(loadedPayload.session_binding.working_brain_id, loadedPayload.working_brain_id);
  assert.equal(loadedPayload.viewport.mode, 'focal_viewport');
  assert.ok(loadedPayload.viewport.navigation);

  // Subsequent focal-viewport jump/get on the already-bound Working Brain works without re-specifying ID
  const jumped = await callTool(PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME, {
    query: 'focal-viewport',
    max_neighbors: 4,
  });
  assert.ok(!jumped.isError, `Focal viewport jump failed: ${JSON.stringify(jumped)}`);
  assert.equal(jumped.structuredContent.result.loaded, true);
  assert.equal(jumped.structuredContent.result.navigation_action, 'jump');
  assert.equal(jumped.structuredContent.result.viewport.mode, 'focal_viewport');
  assert.equal(jumped.structuredContent.result.full_brain_dumped, false);

  // Read-only principal cannot create a new Working Brain via atax_working_brain_load
  const roHarness = makeTestHarness({ MCP_SHARED_SCOPES: 'atax:read' });
  const deniedCreate = await roHarness.callTool(PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME, {
    create: { name: 'Should Fail', description: 'Read-only principal cannot create.' },
  });
  assert.equal(deniedCreate.isError, true);
});

test('atax_workflow_handle_suggest filters by compatibility first and re-ranks compatible suggestions using active Working Brain 64D semantic distortions', async () => {
  const workflowDef = {
    name: 'Hydra Downstream Routing',
    nodes: [
      { id: 'n_upstream', kind: 'script', config: { expression: 'input' } },
      { id: 'n_hydra', kind: 'hydra_drive', operation: 'list', config: {} },
      { id: 'n_terra', kind: 'terra_burrow', operation: 'status', config: {} },
      { id: 'n_ferna', kind: 'ferna_furnace', operation: 'status', config: {} },
    ],
    edges: [{ source: 'n_upstream', target: 'n_hydra' }],
  };

  // Brain A warps "hydra" <-> "terra" closer together in 64D semantic fabric
  const { workingBrain: brainA } = createWorkingBrain({
    name: 'Terra Semantic Distortion Brain',
    description: 'Pulls hydra assets closely toward terra deployment tokens.',
    domainTags: ['hydra', 'terra'],
  });
  const noteA1 = addStickyNote({
    scopeKey: brainA.scopeKey,
    title: 'Hydra Asset Source',
    content: 'Hydra drive artifacts feed directly into deployment.',
    domainTags: ['hydra', 'hydra-drive'],
    x: 100,
    y: 100,
  });
  const noteA2 = addStickyNote({
    scopeKey: brainA.scopeKey,
    title: 'Terra Deployment Target',
    content: 'Terra burrow hosts and deploys hydra artifacts.',
    domainTags: ['terra', 'terra-burrow'],
    x: 140,
    y: 120,
  });
  addCustomEdge({
    scopeKey: brainA.scopeKey,
    source: noteA1.id,
    target: noteA2.id,
    label: 'deploys-to',
    weight: 1,
  });

  // Brain B warps "hydra" <-> "ferna" closer together in 64D semantic fabric
  const { workingBrain: brainB } = createWorkingBrain({
    name: 'Ferna Semantic Distortion Brain',
    description: 'Pulls hydra assets closely toward ferna furnace compute tokens.',
    domainTags: ['hydra', 'ferna'],
  });
  const noteB1 = addStickyNote({
    scopeKey: brainB.scopeKey,
    title: 'Hydra Artifact Source',
    content: 'Hydra drive artifacts feed compute builds.',
    domainTags: ['hydra', 'hydra-drive'],
    x: 100,
    y: 100,
  });
  const noteB2 = addStickyNote({
    scopeKey: brainB.scopeKey,
    title: 'Ferna Furnace Compute',
    content: 'Ferna furnace compiles and executes hydra workloads.',
    domainTags: ['ferna', 'ferna-furnace'],
    x: 140,
    y: 120,
  });
  addCustomEdge({
    scopeKey: brainB.scopeKey,
    source: noteB1.id,
    target: noteB2.id,
    label: 'builds-in',
    weight: 1,
  });

  // Session A bound to Brain A
  const harnessA = makeTestHarness();
  const loadA = await harnessA.callTool(PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME, { working_brain_id: brainA.id });
  assert.ok(!loadA.isError, `Loading Brain A failed: ${JSON.stringify(loadA)}`);

  const suggestA = await harnessA.callTool(PUBLIC_MCP_WORKFLOW_HANDLE_SUGGEST_TOOL_NAME, {
    definition: workflowDef,
    node_id: 'n_hydra',
    handle_direction: 'output',
    limit: 50,
  });
  assert.ok(!suggestA.isError, `Handle suggest on Brain A failed: ${JSON.stringify(suggestA)}`);
  const resA = suggestA.structuredContent.result;
  assert.equal(resA.workingBrainRanking.active, true);
  assert.equal(resA.workingBrainRanking.workingBrainId, brainA.id);
  assert.equal(resA.workingBrainRanking.distortionApplied, true);
  assert.ok(resA.workingBrainRanking.pinnedTagCount > 0);
  assert.ok(resA.workingBrainRanking.warpPairCount > 0);

  // Compatibility + cycle gate must still exclude upstream node
  const existingIdsA = (resA.existingWorkflowNodes || []).map((n) => n.nodeId);
  assert.ok(!existingIdsA.includes('n_upstream'), 'cycle-creating upstream node must remain excluded');
  assert.equal(existingIdsA[0], 'n_terra', `Brain A should rank n_terra first among existing nodes, got ${JSON.stringify(existingIdsA)}`);

  const terraCatalogA = resA.suggestions.find((s) => s.nodeKind === 'terra_burrow');
  const fernaCatalogA = resA.suggestions.find((s) => s.nodeKind === 'ferna_furnace');
  assert.ok(terraCatalogA && fernaCatalogA, 'both terra_burrow and ferna_furnace should be compatible suggestions');
  assert.ok(terraCatalogA.semanticDistortion.boost > 0, `expected positive distortion boost for terra_burrow in Brain A, got ${JSON.stringify(terraCatalogA.semanticDistortion)}`);
  assert.ok(terraCatalogA.score > fernaCatalogA.score, `expected terra_burrow (${terraCatalogA.score}) to outrank ferna_furnace (${fernaCatalogA.score}) in Brain A`);
  assert.ok(terraCatalogA.semanticDistortion.warpedTokenMatches.length > 0, 'expected warpedTokenMatches telemetry for terra_burrow in Brain A');

  // Session B bound to Brain B
  const harnessB = makeTestHarness();
  const loadB = await harnessB.callTool(PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME, { working_brain_id: brainB.id });
  assert.ok(!loadB.isError, `Loading Brain B failed: ${JSON.stringify(loadB)}`);

  const suggestB = await harnessB.callTool(PUBLIC_MCP_WORKFLOW_HANDLE_SUGGEST_TOOL_NAME, {
    definition: workflowDef,
    node_id: 'n_hydra',
    handle_direction: 'output',
    limit: 50,
  });
  assert.ok(!suggestB.isError, `Handle suggest on Brain B failed: ${JSON.stringify(suggestB)}`);
  const resB = suggestB.structuredContent.result;
  assert.equal(resB.workingBrainRanking.active, true);
  assert.equal(resB.workingBrainRanking.workingBrainId, brainB.id);
  assert.equal(resB.workingBrainRanking.distortionApplied, true);

  const existingIdsB = (resB.existingWorkflowNodes || []).map((n) => n.nodeId);
  assert.ok(!existingIdsB.includes('n_upstream'), 'cycle-creating upstream node must remain excluded in Brain B');
  assert.equal(existingIdsB[0], 'n_ferna', `Brain B should flip ranking and put n_ferna first, got ${JSON.stringify(existingIdsB)}`);

  const terraCatalogB = resB.suggestions.find((s) => s.nodeKind === 'terra_burrow');
  const fernaCatalogB = resB.suggestions.find((s) => s.nodeKind === 'ferna_furnace');
  assert.ok(fernaCatalogB.semanticDistortion.boost > 0, `expected positive distortion boost for ferna_furnace in Brain B, got ${JSON.stringify(fernaCatalogB.semanticDistortion)}`);
  assert.ok(fernaCatalogB.score > terraCatalogB.score, `expected ferna_furnace (${fernaCatalogB.score}) to outrank terra_burrow (${terraCatalogB.score}) in Brain B`);
});

test('atax_workflow_handle_suggest inherits mounted Long-Term Brain distortions and respects Semantic Zone Masks', async () => {
  const workflowDef = {
    name: 'Mounted Brain Distortion Test',
    nodes: [
      { id: 'n_hydra', kind: 'hydra_drive', operation: 'list', config: {} },
    ],
    edges: [],
  };

  // Create a Long-Term Brain with hydra <-> terra semantic distortion
  const ltBrain = createBrain({
    name: 'LT Hydra Terra Brain',
    description: 'Long-term knowledge associating hydra with terra.',
    domainTags: ['hydra', 'terra'],
  });
  const ltNote1 = addStickyNote({
    scopeKey: ltBrain.scopeKey,
    title: 'Hydra Storage',
    content: 'Hydra drive stores artifacts.',
    domainTags: ['hydra', 'hydra-drive'],
    x: 100,
    y: 100,
  });
  const ltNote2 = addStickyNote({
    scopeKey: ltBrain.scopeKey,
    title: 'Terra Runtime',
    content: 'Terra burrow deploys artifacts.',
    domainTags: ['terra', 'terra-burrow'],
    x: 130,
    y: 110,
  });
  addCustomEdge({
    scopeKey: ltBrain.scopeKey,
    source: ltNote1.id,
    target: ltNote2.id,
    label: 'feeds',
    weight: 1,
  });

  // Create a clean Working Brain with no local notes and mount the Long-Term Brain
  const { workingBrain: wb } = createWorkingBrain({
    name: 'Mounted Distortion Working Brain',
    description: 'Clean working brain inheriting mounted LT brain distortion.',
    domainTags: ['workflow'],
  });
  mountBrainIntoWorking({
    workingBrainId: wb.id,
    brainId: ltBrain.id,
    op: 'add',
    weight: 1.0,
  });

  const harness = makeTestHarness();
  const loadRes = await harness.callTool(PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME, { working_brain_id: wb.id });
  assert.ok(!loadRes.isError);

  const mountedSuggest = await harness.callTool(PUBLIC_MCP_WORKFLOW_HANDLE_SUGGEST_TOOL_NAME, {
    definition: workflowDef,
    node_id: 'n_hydra',
    handle_direction: 'output',
    limit: 50,
  });
  assert.ok(!mountedSuggest.isError);
  const mountedRes = mountedSuggest.structuredContent.result;
  assert.equal(mountedRes.workingBrainRanking.distortionApplied, true);
  assert.ok(mountedRes.workingBrainRanking.composedFromCount >= 1);
  const terraMounted = mountedRes.suggestions.find((s) => s.nodeKind === 'terra_burrow');
  assert.ok(terraMounted && terraMounted.semanticDistortion.boost > 0, `expected mounted LT brain to boost terra_burrow, got ${JSON.stringify(terraMounted?.semanticDistortion)}`);

  // Now mute the terra semantic zone via a Semantic Zone Mask
  upsertWorkingBrainMask({
    workingBrainId: wb.id,
    label: 'Mute Terra Zone',
    anchorTags: ['terra', 'terra-burrow'],
    intensity: 0,
    radius: 0.9,
    enabled: true,
  });

  const maskedSuggest = await harness.callTool(PUBLIC_MCP_WORKFLOW_HANDLE_SUGGEST_TOOL_NAME, {
    definition: workflowDef,
    node_id: 'n_hydra',
    handle_direction: 'output',
    limit: 50,
  });
  assert.ok(!maskedSuggest.isError);
  const maskedRes = maskedSuggest.structuredContent.result;
  assert.ok(maskedRes.workingBrainRanking.activeMaskCount >= 1);
  const terraMasked = maskedRes.suggestions.find((s) => s.nodeKind === 'terra_burrow');
  const maskedBoost = terraMasked?.semanticDistortion?.boost ?? 0;
  assert.ok(
    maskedBoost < terraMounted.semanticDistortion.boost,
    `expected Semantic Zone Mask to attenuate terra_burrow distortion boost (${maskedBoost} < ${terraMounted.semanticDistortion.boost})`
  );
});

test('atax_plan assesses planning need, creates Working Brain + connected Visions, spawns internal LLM fleshing into Goals & Workflows, inspects status, and edits safely', async () => {
  const llmCalls = [];
  const { callTool } = makeTestHarness({
    __planLlmExecutor: async ({ systemPrompt, prompt }) => {
      llmCalls.push({ systemPrompt, prompt });
      if (systemPrompt.includes('Decompose the given Vision')) {
        const parsed = JSON.parse(prompt);
        return {
          providerId: 'groq',
          modelId: 'llama-3.3-70b-versatile',
          json: {
            goals: [
              {
                title: `Architect ${parsed.vision.title}`,
                description: `Design contracts and dependencies for ${parsed.vision.title}.`,
                domainTags: ['architecture', ...(parsed.vision.domainTags || [])],
              },
              {
                title: `Ship ${parsed.vision.title}`,
                description: `Implement and verify ${parsed.vision.title}.`,
                domainTags: ['delivery', ...(parsed.vision.domainTags || [])],
              },
            ],
          },
        };
      }
      const parsed = JSON.parse(prompt);
      return {
        providerId: 'groq',
        modelId: 'llama-3.3-70b-versatile',
        json: {
          workflow: {
            name: `${parsed.goal.title} Pipeline`,
            description: `Auto-fleshed Techne Workflow for ${parsed.goal.title}`,
            nodes: [
              { id: 'draft', kind: 'script', name: 'Draft Plan Artifacts', config: { expression: '({ ok: true, step: "draft" })' } },
              { id: 'validate', kind: 'eval', name: 'Validate Readiness', config: { expression: 'Boolean(input && input.ok)' } },
            ],
            edges: [{ source: 'draft', target: 'validate' }],
            outputNodeId: 'validate',
          },
        },
      };
    },
  });

  // 1. Assess works on first contact (bootstrap-exempt) before any Working Brain is selected
  const assessed = await callTool(PUBLIC_MCP_PLAN_TOOL_NAME, {
    action: 'assess',
    objective: 'Build and launch a multi-stage billing and analytics platform with automated verification',
    domain_tags: ['billing', 'analytics'],
  });
  assert.ok(!assessed.isError, `atax_plan assess failed: ${JSON.stringify(assessed)}`);
  const assessRes = assessed.structuredContent.result;
  assert.equal(assessRes.action, 'assess');
  assert.equal(assessRes.should_plan, true);
  assert.equal(assessRes.complexity_tier, 'structured_plan');
  assert.equal(assessRes.working_brain_recommendation.strategy, 'create_new');
  assert.equal(assessRes.available_internal_llms.available, true);
  assert.equal(assessRes.ready_commands.create_visions_and_flesh.tool, 'atax_plan');
  assert.equal(assessRes.ready_commands.create_visions_and_flesh.arguments.action, 'create_visions');

  // 2. Reject cyclic Vision plans before mutating anything
  const cyclic = await callTool(PUBLIC_MCP_PLAN_TOOL_NAME, {
    action: 'create_visions',
    create_working_brain: {
      name: 'Cyclic Plan Should Fail',
      description: 'Should be rejected due to cycle.',
    },
    visions: [
      { key: 'v1', title: 'Vision One' },
      { key: 'v2', title: 'Vision Two' },
    ],
    connections: [
      { from: 'v1', to: 'v2' },
      { from: 'v2', to: 'v1' },
    ],
  });
  assert.equal(cyclic.isError, true, 'Cyclic Vision plan must be rejected');

  // 3. Create Working Brain + connected Visions + automatic internal LLM fleshing (Visions -> Goals -> Workflows)
  const created = await callTool(PUBLIC_MCP_PLAN_TOOL_NAME, {
    action: 'create_visions',
    create_working_brain: {
      name: 'Billing Analytics Orchestrator Plan',
      description: 'Top-level plan for billing and analytics platform.',
      domain_tags: ['billing', 'analytics'],
    },
    visions: [
      {
        key: 'v_core',
        title: 'Billing Core Ledger',
        description: 'Implement invoice ledger and subscription state machine.',
        domain_tags: ['billing', 'ledger'],
      },
      {
        key: 'v_analytics',
        title: 'Revenue Analytics Pipeline',
        description: 'Aggregate ledger events into real-time MRR and churn dashboards.',
        domain_tags: ['analytics', 'mrr'],
        depends_on: ['v_core'],
      },
    ],
    connections: [
      { from: 'v_core', to: 'v_analytics', label: 'streams_events_to' },
    ],
    auto_flesh: true,
    await_fleshing: true,
  });
  assert.ok(!created.isError, `atax_plan create_visions failed: ${JSON.stringify(created)}`);
  const createdRes = created.structuredContent.result;
  assert.equal(createdRes.working_brain_created, true);
  assert.equal(createdRes.created_visions.length, 2);
  assert.equal(createdRes.created_connections.length, 1);
  assert.equal(createdRes.fleshing_dispatch, 'completed_inline');
  assert.ok(llmCalls.length >= 6, `Expected internal LLM calls for 2 visions + 4 goals, got ${llmCalls.length}`);

  const wbId = createdRes.working_brain.id;
  const vCoreId = createdRes.created_visions.find((v) => v.key === 'v_core').vision_id;
  const vAnalyticsId = createdRes.created_visions.find((v) => v.key === 'v_analytics').vision_id;

  // 4. Inspect status to verify topological order, Goals, and materialized Techne Workflows
  const statusCall = await callTool(PUBLIC_MCP_PLAN_TOOL_NAME, {
    action: 'status',
    working_brain_id: wbId,
  });
  assert.ok(!statusCall.isError, `atax_plan status failed: ${JSON.stringify(statusCall)}`);
  const statusRes = statusCall.structuredContent.result;
  assert.equal(statusRes.overall_status, 'ready');
  assert.equal(statusRes.order_valid, true);
  assert.equal(statusRes.summary.total_visions, 2);
  assert.equal(statusRes.summary.fleshed_visions, 2);
  assert.equal(statusRes.summary.total_goals, 4);
  assert.equal(statusRes.summary.total_workflows, 4);
  assert.equal(statusRes.visions[0].vision_id, vCoreId, 'v_core must precede v_analytics in topological order');
  assert.equal(statusRes.visions[1].vision_id, vAnalyticsId);
  assert.equal(statusRes.visions[0].fleshing_mode, 'internal_llm');
  assert.equal(statusRes.visions[0].model_used.provider_id, 'groq');
  assert.ok(statusRes.visions[0].goals[0].workflow.workflowId, 'each Goal should have a materialized Techne Workflow ID');

  // 5. Edit plan: rename Vision, add a 3rd Vision connected downstream, and re-flesh
  const edited = await callTool(PUBLIC_MCP_PLAN_TOOL_NAME, {
    action: 'edit',
    working_brain_id: wbId,
    update_visions: [
      { vision_id: vAnalyticsId, title: 'Real-Time Revenue Analytics' },
    ],
    add_visions: [
      { key: 'v_rollout', title: 'Production Rollout & Alerts', description: 'Verify SLAs and deploy.', domain_tags: ['rollout'] },
    ],
    add_connections: [
      { from: vAnalyticsId, to: 'v_rollout', label: 'enables_rollout' },
    ],
    reflesh_edited: true,
  });
  assert.ok(!edited.isError, `atax_plan edit failed: ${JSON.stringify(edited)}`);
  const editRes = edited.structuredContent.result;
  assert.equal(editRes.plan_status.summary.total_visions, 3);
  assert.equal(editRes.plan_status.order_valid, true);
  assert.equal(editRes.plan_status.visions[1].title, 'Real-Time Revenue Analytics');
  assert.equal(editRes.plan_status.visions[2].title, 'Production Rollout & Alerts');
  assert.ok(editRes.plan_status.summary.total_goals >= 6);
  assert.ok(editRes.plan_status.summary.total_workflows >= 6);
});
