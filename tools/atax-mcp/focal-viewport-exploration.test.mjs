import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler as createRuntimeHandler } from './worker.mjs';
import { ensureTestWorkingBrainSession, createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';
import {
  resetBrainState,
  getBrainState,
  createBrain,
  createWorkingBrain,
  mountBrainIntoWorking,
  addCustomDomainNode,
  addStickyNote,
  addCustomEdge,
  getWorkingBrainViewport,
  stepWorkingBrainViewport,
  moveWorkingBrainViewportBack,
  moveWorkingBrainViewportForward,
  jumpWorkingBrainViewport,
  routeWorkingBrainMounts,
  MAX_WORKING_BRAIN_MOUNTS,
} from './brain-store.mjs';

const token = 'focal-viewport-exploration-test-token-123456';
const tokenSha = createHash('sha256').update(token).digest('hex');

const env = {
  SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-fixture-value',
  MCP_SHARED_TOKEN_SHA256: tokenSha,
  MCP_SHARED_SUBJECT: 'viewport-tester',
  MCP_SHARED_SCOPES: 'atax:read atax:write',
  MCP_TOOL_SURFACE: 'modules',
};

function createTestHandler() {
  const handleSessionRpc = createSessionBindingRpcHandler();
  const ledger = {
    rpc: async (name, params = {}) => {
      const out = handleSessionRpc(name, params);
      if (out.handled) return out.value;
      if (name === 'atax_work_node_query_graph_v1') return { nodes: [], sockets: [], metrics: {} };
      return { ok: true, rpc: name };
    },
    request: async () => [],
  };
  return createRuntimeHandler(fetch, async (e) => ({ ...e, __ledgerDb: ledger }));
}

async function rpc(handler, method, params = {}) {
  const explicitWb = params?.arguments?.input?.working_brain || params?.arguments?.input?.working_brain_id || params?.arguments?.input?.workingBrainId || null;
  const sessionId = explicitWb ? `focal-viewport-${explicitWb}` : 'focal-viewport-test-session';
  if (method === 'tools/call') {
    if (explicitWb) {
      await handler(
        new Request('https://atax.example/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sessionId },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'bind-explicit',
            method: 'tools/call',
            params: { name: 'atax_module_brains', arguments: { operation: 'atax_session_brain_select', input: { working_brain_id: explicitWb } } },
          }),
        }),
        env,
      );
    } else {
      await ensureTestWorkingBrainSession(handler, env, { token, sessionId, workspaceName: 'Focal Viewport Test Workspace' });
    }
  }
  const res = await handler(
    new Request('https://atax.example/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    env,
  );
  return res.json();
}

async function callVisions(handler, operation, input = {}) {
  const res = await rpc(handler, 'tools/call', {
    name: 'atax_module_brains',
    arguments: { operation, input },
  });
  return res.result;
}

test('Lazy mounts never copy Long-Term Brain nodes into Working Brain scope and enforce generous safety cap', () => {
  resetBrainState('all');

  const lt1 = createBrain({ name: 'Audio DSP', tags: ['audio', 'dsp'] });
  const lt2 = createBrain({ name: 'UI Design', tags: ['ui', 'design'] });

  addCustomDomainNode({
    scopeKey: lt1.scopeKey,
    domainKind: 'vision',
    title: 'Low-Latency Synth Engine',
    domainTags: ['audio', 'dsp'],
  });
  addStickyNote({
    scopeKey: lt1.scopeKey,
    name: 'Buffer Budget',
    text: 'Keep audio callback under 2ms',
    domainTags: ['audio'],
    noteType: 'guardrail',
    rules: ['Never allocate on audio thread'],
  });
  addCustomDomainNode({
    scopeKey: lt2.scopeKey,
    domainKind: 'vision',
    title: 'Design System Tokens',
    domainTags: ['ui', 'design'],
  });

  const wb = createWorkingBrain({ name: 'Live Studio Workspace', description: 'Testing lazy mounts' }).workingBrain;
  const beforeNodes = getBrainState().customDomainNodes.length;
  const beforeNotes = getBrainState().stickyNotes.length;

  mountBrainIntoWorking({ workingBrainId: wb.id, brainId: lt1.id, op: 'add', weight: 1.0 });
  mountBrainIntoWorking({ workingBrainId: wb.id, brainId: lt2.id, op: 'add', weight: 0.9 });

  const afterState = getBrainState();
  // Lazy mounts must NOT clone Long-Term Brain nodes/notes into wb.scopeKey
  assert.equal(afterState.customDomainNodes.length, beforeNodes);
  assert.equal(afterState.stickyNotes.length, beforeNotes);
  assert.equal(
    afterState.customDomainNodes.filter((n) => n.scopeKey === wb.scopeKey && n.mountedFromBrainId).length,
    0,
  );

  // Viewport can still see and explore nodes across lazy-mounted Long-Term Brains
  const vp = getWorkingBrainViewport({ workingBrainId: wb.id });
  assert.equal(vp.mode, 'focal_viewport');
  assert.equal(vp.scopeStats.mountedBrainsCount, 2);
  assert.equal(vp.scopeStats.maxMounts, MAX_WORKING_BRAIN_MOUNTS);
  assert.ok(vp.scopeStats.totalReachableNodes >= 3);

  // Generous safety cap is enforced cleanly (using custom maxMounts=3 to verify guard)
  const lt3 = createBrain({ name: 'Extra Brain 3', tags: ['extra'] });
  const lt4 = createBrain({ name: 'Extra Brain 4', tags: ['extra'] });
  mountBrainIntoWorking({ workingBrainId: wb.id, brainId: lt3.id, op: 'add', maxMounts: 3 });
  assert.throws(
    () => mountBrainIntoWorking({ workingBrainId: wb.id, brainId: lt4.id, op: 'add', maxMounts: 3 }),
    /mount limit reached/i,
  );

  resetBrainState('all');
});

test('Focal viewport MCP tools: get, step along edges/tags, back, forward, branch truncation, and jump', async () => {
  resetBrainState('all');
  const handler = createTestHandler();

  const lt = createBrain({ name: 'Platform Brain', tags: ['cloudflare', 'mcp'] });
  const vAuth = addCustomDomainNode({
    scopeKey: lt.scopeKey,
    domainKind: 'vision',
    title: 'Edge Auth Gateway',
    description: 'JWT and OAuth verification on Cloudflare Workers',
    domainTags: ['cloudflare', 'auth'],
  });
  const gToken = addCustomDomainNode({
    scopeKey: `visions:vision:${vAuth.id}`,
    domainKind: 'goal',
    title: 'JWKS Caching',
    description: 'Cache public signing keys in Worker isolate',
    domainTags: ['auth', 'cache'],
  });
  const mRate = addStickyNote({
    scopeKey: lt.scopeKey,
    name: 'CPU Budget Rule',
    text: 'Keep hot-path MCP requests under 10ms CPU',
    domainTags: ['cloudflare', 'performance'],
    noteType: 'guardrail',
    rules: ['Avoid full-graph recomputation per request'],
  });
  addCustomEdge({
    scopeKey: lt.scopeKey,
    source: vAuth.id,
    target: mRate.id,
    label: 'enforces',
  });

  const wb = createWorkingBrain({ name: 'Viewport Nav Test' }).workingBrain;
  mountBrainIntoWorking({ workingBrainId: wb.id, brainId: lt.id, op: 'add' });

  // 1. Get initial focal viewport via MCP module tool
  const getCall = await callVisions(handler, 'atax_brain_viewport_get', {
    working_brain: wb.id,
    max_neighbors: 4,
  });
  assert.equal(getCall.structuredContent._cortex.contextMode, 'focal_viewport');
  assert.ok(getCall.structuredContent._cortex.workingBrain.viewport);
  const vp0 = getCall.structuredContent.result.viewport;
  assert.equal(vp0.focus.id, vAuth.id);
  assert.ok(vp0.neighbors.length <= 4);
  assert.ok(vp0.neighbors.some((n) => n.id === mRate.id && n.relation === 'edge_out:enforces'));
  assert.ok(vp0.neighbors.some((n) => n.id === gToken.id && n.relation === 'child_goal'));
  assert.ok(vp0.localGuardrails.some((g) => g.id === mRate.id));

  // 2. Step forward to the edge-connected guardrail node
  const step1 = (await callVisions(handler, 'atax_brain_viewport_step', {
    working_brain: wb.id,
    target_id: mRate.id,
  })).structuredContent.result;
  assert.equal(step1.moved, 'step');
  assert.equal(step1.viewport.focus.id, mRate.id);
  assert.equal(step1.viewport.navigation.canGoBack, true);
  assert.equal(step1.viewport.navigation.canGoForward, false);

  // 3. Step back to vAuth
  const back1 = (await callVisions(handler, 'atax_brain_viewport_back', {
    working_brain: wb.id,
  })).structuredContent.result;
  assert.equal(back1.moved, 'back');
  assert.equal(back1.viewport.focus.id, vAuth.id);
  assert.equal(back1.viewport.navigation.canGoForward, true);

  // 4. Step forward back to mRate
  const fwd1 = (await callVisions(handler, 'atax_brain_viewport_forward', {
    working_brain: wb.id,
  })).structuredContent.result;
  assert.equal(fwd1.moved, 'forward');
  assert.equal(fwd1.viewport.focus.id, mRate.id);

  // 5. Go back and jump by query to JWKS Caching -> truncates forward branch cleanly
  await callVisions(handler, 'atax_brain_viewport_back', { working_brain: wb.id });
  const jumpRes = (await callVisions(handler, 'atax_brain_viewport_jump', {
    working_brain: wb.id,
    query: 'JWKS signing keys',
  })).structuredContent.result;
  assert.equal(jumpRes.moved, 'jump');
  assert.equal(jumpRes.viewport.focus.id, gToken.id);
  assert.equal(jumpRes.viewport.navigation.canGoForward, false);
  assert.ok(jumpRes.viewport.neighbors.some((n) => n.id === vAuth.id && n.relation === 'parent_vision'));

  resetBrainState('all');
});

test('Cloudflare Worker CPU budget: viewport & lightweight routing stay fast across 15 mounted brains and 300+ nodes', () => {
  resetBrainState('all');
  const wb = createWorkingBrain({ name: 'Scale Stress Workspace' }).workingBrain;

  const brainIds = [];
  for (let b = 0; b < 15; b += 1) {
    const brain = createBrain({
      name: `Domain Brain ${b}`,
      tags: [`domain-${b}`, 'shared-tag', b % 2 === 0 ? 'backend' : 'frontend'],
    });
    brainIds.push(brain.id);
    for (let i = 0; i < 10; i += 1) {
      addCustomDomainNode({
        scopeKey: brain.scopeKey,
        domainKind: 'vision',
        title: `Vision ${b}-${i}`,
        domainTags: [`domain-${b}`, 'shared-tag'],
      });
      addStickyNote({
        scopeKey: brain.scopeKey,
        name: `Memory ${b}-${i}`,
        text: `Details for domain ${b} item ${i}`,
        domainTags: [`domain-${b}`, 'shared-tag'],
      });
    }
    mountBrainIntoWorking({ workingBrainId: wb.id, brainId: brain.id, op: 'add' });
  }

  // Verify 0 nodes were copied into wb.scopeKey
  assert.equal(
    getBrainState().customDomainNodes.filter((n) => n.scopeKey === wb.scopeKey).length,
    0,
  );

  const t0 = performance.now();
  const vp = getWorkingBrainViewport({ workingBrainId: wb.id, persist: false, maxNeighbors: 6 });
  const vpMs = performance.now() - t0;

  assert.ok(vp.focus);
  assert.ok(vp.neighbors.length <= 6);
  assert.ok(vp.localGuardrails.length <= 3);
  assert.ok(vpMs < 25, `Expected focal viewport to stay fast (<25ms), got ${vpMs.toFixed(2)}ms`);

  const t1 = performance.now();
  const routeRes = routeWorkingBrainMounts(
    { text: 'backend domain-4 shared-tag' },
    { workingBrainId: wb.id, dryRun: true, persist: false },
  );
  const routeMs = performance.now() - t1;
  assert.ok(Array.isArray(routeRes.scoredBrains));
  assert.ok(routeMs < 25, `Expected lightweight brain routing to stay fast (<25ms), got ${routeMs.toFixed(2)}ms`);

  resetBrainState('all');
});

test('Competing full-brain retrieval endpoints and flags are completely removed', async () => {
  resetBrainState('all');
  const handler = createTestHandler();

  // 1. atax_domain_space_wake and atax_domain_space_context_pack must NOT be registered
  const opsList = await callVisions(handler, 'operations.list', {});
  const opNames = (opsList.structuredContent.result.operations || []).map((o) => o.name);
  assert.ok(!opNames.includes('atax_domain_space_wake'), 'atax_domain_space_wake must be removed');
  assert.ok(!opNames.includes('atax_domain_space_context_pack'), 'atax_domain_space_context_pack must be removed');
  assert.ok(opNames.includes('atax_brain_viewport_get'));
  assert.ok(opNames.includes('atax_brain_viewport_step'));
  assert.ok(opNames.includes('atax_brain_viewport_back'));
  assert.ok(opNames.includes('atax_brain_viewport_forward'));
  assert.ok(opNames.includes('atax_brain_viewport_jump'));

  // 2. atax_brain_working_get returns viewport only (never activeContext full-brain dump)
  const wbCreated = createWorkingBrain({ name: 'Viewport Removal Check', description: 'Explicit scope' }).workingBrain;
  const wbGet = await callVisions(handler, 'atax_brain_working_get', { working_brain: wbCreated.id });
  assert.ok(wbGet.structuredContent.result.viewport);
  assert.equal(wbGet.structuredContent.result.activeContext, undefined);
  assert.equal(wbGet.structuredContent._cortex.contextMode, 'focal_viewport');
  assert.equal(wbGet.structuredContent._cortex.workingBrain.activeMemories, undefined);
  assert.equal(wbGet.structuredContent._cortex.workingBrain.activeVisions, undefined);

  // 3. Creating a Vision proactively recommends hierarchical external-agent delegation into child Goals
  const vCreate = await callVisions(handler, 'atax_brain_domain_node_create', {
    scope_key: wbCreated.scopeKey,
    domain_kind: 'vision',
    title: 'Vision 1: Core Pipeline',
    description: 'Top-level foundation to be decomposed into child Goals for external agent execution',
  });
  assert.equal(vCreate.structuredContent._guidance.modality, 'hierarchical_delegation');
  assert.equal(vCreate.structuredContent._guidance.recommendedNextCalls[0].tool, 'atax_upsert_node');
  assert.equal(vCreate.structuredContent._guidance.recommendedNextCalls[0].argumentsHint.level, 'goal');
  assert.equal(vCreate.structuredContent._guidance.delegationGuidance.childLevel, 'goal');
  assert.equal(vCreate.structuredContent._guidance.delegationGuidance.ataxSpawnsAgents, false);

  resetBrainState('all');
});

test('Regression guard: consolidated surface exposes focal viewport + trail and blocks all full-Brain dumps and obsolete visual operations', async () => {
  resetBrainState('all');
  const handler = createTestHandler();
  const consolidatedEnv = { ...env, MCP_TOOL_SURFACE: 'consolidated' };
  const sessionId = 'consolidated-focal-guard-session';

  const send = async (method, params = {}) => {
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
      consolidatedEnv,
    );
    return res.json();
  };

  // 1. Create and bind a Working Brain with nodes connected in a trail
  const ltBrain = createBrain({ name: 'Trail Architecture Brain', tags: ['trail', 'architecture'] });
  const n1 = addCustomDomainNode({
    scopeKey: ltBrain.scopeKey,
    domainKind: 'vision',
    title: 'Trail Root Vision',
    domainTags: ['trail', 'architecture'],
  });
  const n2 = addCustomDomainNode({
    scopeKey: ltBrain.scopeKey,
    domainKind: 'goal',
    parentId: n1.id,
    title: 'Trail Child Goal',
    domainTags: ['trail', 'goal'],
  });
  const secretNote = addStickyNote({
    scopeKey: ltBrain.scopeKey,
    name: 'Unlinked Deep Note',
    text: 'Must never leak via full-brain dump',
    domainTags: ['isolated-deep-tag'],
  });
  assert.ok(secretNote.id);

  const wb = createWorkingBrain({ name: 'Consolidated Trail Workspace', description: 'Focal trail guard' }).workingBrain;
  mountBrainIntoWorking({ workingBrainId: wb.id, brainId: ltBrain.id, op: 'add' });

  await send('tools/call', {
    name: 'atax_brains',
    arguments: { operation: 'atax_session_brain_select', input: { working_brain_id: wb.id } },
  });

  // 2. Consolidated atax_brains exposes all 5 focal viewport + trail operations and zero obsolete/full-dump operations
  const opsRes = await send('tools/call', {
    name: 'atax_brains',
    arguments: { operation: 'operations.list', input: {} },
  });
  const brainOpNames = (opsRes.result.structuredContent.result.operations || []).map((o) => o.name);
  for (const requiredOp of [
    'atax_brain_viewport_get',
    'atax_brain_viewport_step',
    'atax_brain_viewport_back',
    'atax_brain_viewport_forward',
    'atax_brain_viewport_jump',
  ]) {
    assert.ok(brainOpNames.includes(requiredOp), `atax_brains must expose ${requiredOp}`);
  }
  for (const forbiddenOp of [
    'atax_brain_state_get',
    'atax_brain_definition_get',
    'atax_visual_state_get',
    'atax_visual_brain_definition_get',
    'atax_domain_space_wake',
    'atax_domain_space_context_pack',
  ]) {
    assert.ok(!brainOpNames.includes(forbiddenOp), `atax_brains must NOT expose ${forbiddenOp}`);
  }
  assert.ok(!brainOpNames.some((name) => name.startsWith('atax_visual_')), 'No obsolete atax_visual_* operation may remain');

  // 3. Direct calls to excluded full-Brain dump operations are rejected on atax_brains
  for (const forbiddenOp of ['atax_brain_state_get', 'atax_brain_definition_get', 'atax_visual_state_get']) {
    const blocked = await send('tools/call', {
      name: 'atax_brains',
      arguments: { operation: forbiddenOp, input: {} },
    });
    assert.equal(blocked.result.isError, true, `${forbiddenOp} must be rejected on atax_brains`);
  }

  // 4. Stock capability discovery (atax_capabilities) also excludes full-Brain dumps and obsolete visual endpoints
  const discoverRes = await send('tools/call', {
    name: 'atax_capabilities',
    arguments: { operation: 'atax_capabilities_discover', input: { category: 'stock' } },
  });
  const allStockEndpoints = (discoverRes.result.structuredContent.result.capabilities || [])
    .flatMap((cap) => (cap.endpoints || []).map((ep) => ep.id));
  assert.ok(allStockEndpoints.includes('atax_query_graph'), 'stock-brains must retain canonical atax_query_graph');
  assert.ok(!allStockEndpoints.includes('atax_brain_state_get'), 'stock catalog must exclude atax_brain_state_get');
  assert.ok(!allStockEndpoints.includes('atax_brain_definition_get'), 'stock catalog must exclude atax_brain_definition_get');
  assert.ok(!allStockEndpoints.some((id) => id.startsWith('atax_visual_')), 'stock catalog must not expose atax_visual_*');

  // 5. Focal viewport + Trail navigation works end-to-end on consolidated atax_brains
  const jump1 = await send('tools/call', {
    name: 'atax_brains',
    arguments: { operation: 'atax_brain_viewport_jump', input: { node_id: n1.id } },
  });
  assert.equal(jump1.result.structuredContent.result.viewport.focus.id, n1.id);

  const step2 = await send('tools/call', {
    name: 'atax_brains',
    arguments: { operation: 'atax_brain_viewport_step', input: { target_id: n2.id } },
  });
  assert.equal(step2.result.structuredContent.result.viewport.focus.id, n2.id);
  assert.equal(step2.result.structuredContent.result.viewport.navigation.canGoBack, true);

  const back1 = await send('tools/call', {
    name: 'atax_brains',
    arguments: { operation: 'atax_brain_viewport_back', input: { steps: 1 } },
  });
  assert.equal(back1.result.structuredContent.result.viewport.focus.id, n1.id);
  assert.equal(back1.result.structuredContent.result.viewport.navigation.canGoForward, true);

  const fwd1 = await send('tools/call', {
    name: 'atax_brains',
    arguments: { operation: 'atax_brain_viewport_forward', input: { steps: 1 } },
  });
  assert.equal(fwd1.result.structuredContent.result.viewport.focus.id, n2.id);

  // 6. Resources use atax://brain/* only (never atax://visual/*) and return metadata/summary only (never full Brain dumps)
  const resourcesList = await send('resources/list', {});
  const uris = (resourcesList.result.resources || []).map((r) => r.uri);
  assert.ok(uris.includes('atax://brain/state'));
  assert.ok(uris.includes('atax://brain/summary'));
  assert.ok(!uris.some((uri) => uri.startsWith('atax://visual/')), 'Obsolete atax://visual/* resources must not be exposed');

  const stateRes = await send('resources/read', { uri: 'atax://brain/state' });
  const parsedState = JSON.parse(stateRes.result.contents[0].text);
  assert.equal(parsedState.contextMode, 'lazy');
  assert.equal(parsedState.stickyNotes, undefined);
  assert.equal(parsedState.customDomainNodes, undefined);
  assert.equal(parsedState.customEdges, undefined);

  const summaryRes = await send('resources/read', { uri: 'atax://brain/summary' });
  const parsedSummary = JSON.parse(summaryRes.result.contents[0].text);
  assert.equal(parsedSummary.stickyNotes, undefined);
  assert.equal(parsedSummary.customDomainNodes, undefined);

  resetBrainState('all');
});
