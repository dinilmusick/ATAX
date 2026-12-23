import { wrapHandlerWithWorkflowBridge } from './test-session-bootstrap.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_MCP_TOOL_NAMES } from '../../shared/techne-workflow-contract.mjs';
import { createHash } from 'node:crypto';
import { createHandler as _rawCreateHandler } from './worker.mjs';
const createHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateHandler(...args));
import { ensureTestWorkingBrainSession } from './test-session-bootstrap.mjs';
import { createNodeOrchestrator } from './node-orchestrator.mjs';
import { addStickyNote, resetBrainState } from './brain-store.mjs';

const token = 'dual-modality-test-token-1234567890';
const tokenSha = createHash('sha256').update(token).digest('hex');

function makeMcpCaller(orchestrator) {
  const env = {
    ATAX_MCP_VERBOSE: 'true',
    SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
    MCP_SHARED_TOKEN_SHA256: tokenSha,
    MCP_SHARED_SUBJECT: 'test-agent-1',
    MCP_SHARED_SCOPES: 'atax:read atax:write atax:verify',
    MCP_TOOL_SURFACE: 'legacy',
    __orchestrator: orchestrator,
    __ledgerDb: (() => {
      const bindings = new Map();
      return {
        __isLocalVisualOverlay: true,
        rpc: async (name, params = {}) => {
          if (name === 'atax_working_brain_session_select_v1') {
            const rec = { principal_id: params.principal_id_in, session_id: params.session_id_in, working_brain_id: params.working_brain_id_in, selected_at: params.selected_at_in || new Date().toISOString() };
            bindings.set(`${params.principal_id_in}::${params.session_id_in}`, rec);
            return rec;
          }
          if (name === 'atax_working_brain_session_get_v1') {
            return bindings.get(`${params.principal_id_in}::${params.session_id_in}`) || null;
          }
          return {};
        },
        skills: async () => [],
        skill: async () => ({}),
        request: async () => [],
      };
    })(),
  };
  const handler = createHandler(fetch, async (e) => e);
  return async (method, params = {}, actorSubject = 'test-agent-1') => {
    const sessionId = `dual-modality-${actorSubject}`;
    const callEnv = { ...env, MCP_SHARED_SUBJECT: actorSubject };
    if (method === 'tools/call') {
      await ensureTestWorkingBrainSession(handler, callEnv, { token, sessionId, workspaceName: 'Dual Modality Workspace' });
    }
    const req = new Request('https://atax.example/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const res = await handler(req, callEnv);
    return res.json();
  };
}

test('1. Vision/goal creation remains declarative without dispatching agents', async () => {
  const dispatched = [];
  const orchestrator = createNodeOrchestrator({
    onAutoDecompose: async (node) => {
      dispatched.push({ id: node.id, level: node.level, title: node.title });
    },
  });
  const callMcp = makeMcpCaller(orchestrator);

  const visionRes = await callMcp('tools/call', {
    name: 'atax_upsert_node',
    arguments: {
      level: 'vision',
      title: 'Unified Dual-Modality Architecture',
      description: 'Top-level architecture vision',
      autoDecompose: true,
    },
  });
  const structured = visionRes.result.structuredContent;
  assert.equal(structured.result.decompositionDispatched, false);
  assert.equal(structured.result.node.level, 'vision');
  assert.equal(structured.result.node.status, 'ready');
  assert.equal(dispatched.length, 0);
  assert.equal(structured._guidance.modality, 'declarative_planning');
  assert.ok(!structured._guidance.systemNotice.includes('background decomposition dispatched'));
  assert.ok(structured._guidance.recommendedNextCalls.some((c) => c.tool === 'atax_query_graph'));

  const goalRes = await callMcp('tools/call', {
    name: 'atax_upsert_node',
    arguments: {
      level: 'goal',
      parentId: structured.result.node.id,
      title: 'Implement NodeOrchestrator',
      autoDecompose: true,
    },
  });
  assert.equal(goalRes.result.structuredContent.result.decompositionDispatched, false);
  assert.equal(dispatched.length, 0);
  assert.equal(goalRes.result.structuredContent._guidance.modality, 'declarative_planning');
});

test('2. Multi-level bottom-up rollup calculates progress, leaf stats, and parent status transitions', async () => {
  const orchestrator = createNodeOrchestrator();
  const callMcp = makeMcpCaller(orchestrator);

  const v = (await callMcp('tools/call', {
    name: 'atax_upsert_node',
    arguments: { level: 'vision', title: 'Root Vision', autoDecompose: true },
  })).result.structuredContent.result.node;

  // Claim and subdivide vision -> 2 goals
  const vClaim = (await callMcp('tools/call', {
    name: 'atax_claim_socket',
    arguments: { level: 'vision' },
  })).result.structuredContent.result;
  assert.equal(vClaim.claimed, true);
  assert.equal(vClaim.socket.id, v.id);

  const vCommit = (await callMcp('tools/call', {
    name: 'atax_commit_socket',
    arguments: {
      nodeId: v.id,
      claimToken: vClaim.socket.claimToken,
      childNodes: [
        { level: 'goal', title: 'Goal A', autoDecompose: false },
        { level: 'goal', title: 'Goal B', autoDecompose: false },
      ],
    },
  })).result.structuredContent.result;
  assert.equal(vCommit.createdChildren.length, 2);
  const [goalA, goalB] = vCommit.createdChildren;

  // Add 2 tasks under Goal A and 1 task under Goal B
  const tA1 = (await callMcp('tools/call', {
    name: 'atax_upsert_node',
    arguments: { level: 'task', parentId: goalA.id, title: 'Task A1' },
  })).result.structuredContent.result.node;
  const tA2 = (await callMcp('tools/call', {
    name: 'atax_upsert_node',
    arguments: { level: 'task', parentId: goalA.id, title: 'Task A2' },
  })).result.structuredContent.result.node;
  const tB1 = (await callMcp('tools/call', {
    name: 'atax_upsert_node',
    arguments: { level: 'task', parentId: goalB.id, title: 'Task B1' },
  })).result.structuredContent.result.node;

  // Claim and complete Task A1 -> Goal A = 0.5 (in_progress), Vision = 1/3 (in_progress)
  const c1 = (await callMcp('tools/call', { name: 'atax_claim_socket', arguments: { level: 'task' } })).result.structuredContent.result;
  assert.equal(c1.socket.id, tA1.id);
  await callMcp('tools/call', {
    name: 'atax_commit_socket',
    arguments: { nodeId: tA1.id, claimToken: c1.socket.claimToken, result: { ok: true }, evidence: [{ test: 'pass' }] },
  });

  let graph = (await callMcp('tools/call', { name: 'atax_query_graph', arguments: { rootId: v.id } })).result.structuredContent.result;
  let gA = graph.nodes.find((n) => n.id === goalA.id);
  let vNode = graph.nodes.find((n) => n.id === v.id);
  assert.equal(gA.progress, 0.5);
  assert.equal(gA.leafTotal, 2);
  assert.equal(gA.leafCompleted, 1);
  assert.equal(gA.status, 'in_progress');
  assert.equal(vNode.leafTotal, 3);
  assert.equal(vNode.leafCompleted, 1);
  assert.equal(vNode.status, 'in_progress');

  // Complete Task A2 -> Goal A = 1.0 (completed), Vision = 2/3 (in_progress)
  const c2 = (await callMcp('tools/call', { name: 'atax_claim_socket', arguments: { level: 'task' } })).result.structuredContent.result;
  assert.equal(c2.socket.id, tA2.id);
  await callMcp('tools/call', {
    name: 'atax_commit_socket',
    arguments: { nodeId: tA2.id, claimToken: c2.socket.claimToken, result: { ok: true } },
  });
  graph = (await callMcp('tools/call', { name: 'atax_query_graph', arguments: { rootId: v.id } })).result.structuredContent.result;
  gA = graph.nodes.find((n) => n.id === goalA.id);
  assert.equal(gA.progress, 1.0);
  assert.equal(gA.status, 'completed');

  // Complete Task B1 -> Goal B = 1.0 (completed), Vision = 1.0 (completed)
  const c3 = (await callMcp('tools/call', { name: 'atax_claim_socket', arguments: { level: 'task' } })).result.structuredContent.result;
  assert.equal(c3.socket.id, tB1.id);
  await callMcp('tools/call', {
    name: 'atax_commit_socket',
    arguments: { nodeId: tB1.id, claimToken: c3.socket.claimToken, result: { ok: true } },
  });
  graph = (await callMcp('tools/call', { name: 'atax_query_graph', arguments: { rootId: v.id } })).result.structuredContent.result;
  vNode = graph.nodes.find((n) => n.id === v.id);
  assert.equal(vNode.progress, 1.0);
  assert.equal(vNode.leafTotal, 3);
  assert.equal(vNode.leafCompleted, 3);
  assert.equal(vNode.status, 'completed');
});

test('3. Atomic work-socket claiming prevents race conditions and duplicate locks', async () => {
  const orchestrator = createNodeOrchestrator();
  const callMcp = makeMcpCaller(orchestrator);

  await callMcp('tools/call', { name: 'atax_upsert_node', arguments: { level: 'task', title: 'Race Task 1' } });
  await callMcp('tools/call', { name: 'atax_upsert_node', arguments: { level: 'task', title: 'Race Task 2' } });

  // 5 concurrent claim attempts for only 2 ready tasks
  const claims = await Promise.all([
    callMcp('tools/call', { name: 'atax_claim_socket', arguments: {} }, 'worker-1'),
    callMcp('tools/call', { name: 'atax_claim_socket', arguments: {} }, 'worker-2'),
    callMcp('tools/call', { name: 'atax_claim_socket', arguments: {} }, 'worker-3'),
    callMcp('tools/call', { name: 'atax_claim_socket', arguments: {} }, 'worker-4'),
    callMcp('tools/call', { name: 'atax_claim_socket', arguments: {} }, 'worker-5'),
  ]);

  const succeeded = claims.filter((c) => c.result.structuredContent.result.claimed === true);
  const failed = claims.filter((c) => c.result.structuredContent.result.claimed === false);
  assert.equal(succeeded.length, 2);
  assert.equal(failed.length, 3);

  const claimedIds = new Set(succeeded.map((c) => c.result.structuredContent.result.socket.id));
  assert.equal(claimedIds.size, 2, 'Each ready socket may be claimed by at most one worker');

  // Wrong actor or wrong token cannot commit
  const firstSocket = succeeded[0].result.structuredContent.result.socket;
  const wrongCommit = await callMcp('tools/call', {
    name: 'atax_commit_socket',
    arguments: { nodeId: firstSocket.id, claimToken: firstSocket.claimToken, result: {} },
  }, 'intruder-worker');
  assert.equal(wrongCommit.result.isError, true);
});

test('4. Deprecated/redundant MCP tools are removed and all responses conform to uniform _guidance envelope', async () => {
  const orchestrator = createNodeOrchestrator();
  const callMcp = makeMcpCaller(orchestrator);

  const list = await callMcp('tools/list');
  const toolNames = list.result.tools.map((t) => t.name);

  assert.deepEqual(toolNames, [...PUBLIC_MCP_TOOL_NAMES], 'Public MCP tools/list must expose the canonical public MCP tools');
  assert.ok(!toolNames.includes('atax_admin_sweep'));
  assert.ok(!toolNames.includes('atax_agents_spawn'));

  for (const removed of [
    'atax_vision_create', 'atax_vision_list', 'atax_vision_delete', 'atax_vision_clear_all',
    'atax_goal_create_bounded', 'atax_goal_create_omni', 'atax_goal_overview', 'atax_goal_get',
    'atax_task_claim_next', 'atax_task_heartbeat', 'atax_task_submit', 'atax_task_delete',
    'atax_socket_context_pull', 'atax_socket_output_submit', 'atax_strategy_resolve', 'atax_preemptive_guidance_get',
  ]) {
    assert.ok(!toolNames.includes(removed), `Deprecated tool must be pruned: ${removed}`);
  }

  for (const [name, args] of [
    ['atax_intro_documentation', {}],
    ['atax_upsert_node', { level: 'goal', title: 'Envelope Goal' }],
    ['atax_query_graph', {}],
  ]) {
    const res = await callMcp('tools/call', { name, arguments: args });
    assert.equal(res.result.isError, undefined, `${name} should succeed`);
    const sc = res.result.structuredContent;
    assert.ok(sc._guidance, `${name} structuredContent must include _guidance`);
    assert.ok(['declarative_planning', 'imperative_execution', 'graph_observation'].includes(sc._guidance.modality));
    assert.equal(typeof sc._guidance.systemNotice, 'string');
    assert.ok(Array.isArray(sc._guidance.recommendedNextCalls));
    const parsedText = JSON.parse(res.result.content[0].text);
    assert.deepEqual(parsedText._guidance, sc._guidance);
  }
});

test('5. Parent Vision -> Goal -> Task rule_set sticky note constraints are inherited when claiming sockets', async () => {
  resetBrainState('all');
  const orchestrator = createNodeOrchestrator();
  const callMcp = makeMcpCaller(orchestrator);

  const vision = (await callMcp('tools/call', {
    name: 'atax_upsert_node',
    arguments: { level: 'vision', title: 'Constrained Vision', autoDecompose: false },
  })).result.structuredContent.result.node;

  const goal = (await callMcp('tools/call', {
    name: 'atax_upsert_node',
    arguments: { level: 'goal', parentId: vision.id, title: 'Constrained Goal', autoDecompose: false },
  })).result.structuredContent.result.node;

  const task = (await callMcp('tools/call', {
    name: 'atax_upsert_node',
    arguments: { level: 'task', parentId: goal.id, title: 'Constrained Task' },
  })).result.structuredContent.result.node;

  addStickyNote({
    scopeKey: `visions:vision:${vision.id}`,
    noteType: 'rule_set',
    name: 'Vision Rules',
    rules: ['Follow vision policy'],
    x: 10,
    y: 10,
  });
  addStickyNote({
    scopeKey: `visions:goal:${goal.id}`,
    noteType: 'rule_set',
    name: 'Goal Rules',
    rules: ['Follow goal policy'],
    x: 20,
    y: 20,
  });
  addStickyNote({
    scopeKey: `visions:task:${task.id}`,
    noteType: 'rule_set',
    name: 'Task Rules',
    rules: ['Follow task policy'],
    x: 30,
    y: 30,
  });
  // Context note must NOT be treated as a rule_set constraint
  addStickyNote({
    scopeKey: `visions:vision:${vision.id}`,
    noteType: 'context',
    name: 'Background Context',
    text: 'Informational only',
    x: 40,
    y: 40,
  });

  // Claiming the task inherits Vision -> Goal -> Task rule_set constraints
  const claimTask = await callMcp('tools/call', {
    name: 'atax_claim_socket',
    arguments: { level: 'task' },
  });
  const taskResult = claimTask.result.structuredContent.result;
  assert.equal(taskResult.claimed, true);
  assert.equal(taskResult.socket.id, task.id);
  assert.deepEqual(taskResult.constraints, [
    'Follow vision policy',
    'Follow goal policy',
    'Follow task policy',
  ]);
  assert.deepEqual(taskResult.socket.constraints, taskResult.constraints);
  assert.ok(claimTask.result.structuredContent._guidance.systemNotice.includes('3 constraint rule(s) apply'));

  // Claiming the goal inherits Vision + Goal constraints (not child task rules)
  const claimGoal = await callMcp('tools/call', {
    name: 'atax_claim_socket',
    arguments: { level: 'goal' },
  });
  const goalResult = claimGoal.result.structuredContent.result;
  assert.equal(goalResult.claimed, true);
  assert.deepEqual(goalResult.constraints, ['Follow vision policy', 'Follow goal policy']);

  resetBrainState('all');
});
