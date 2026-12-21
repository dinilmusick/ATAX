import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createHandler } from './worker.mjs';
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

test('tools/list exposes exact 6-tool public workflow + working brain surface and nothing else', async () => {
  const { rpc } = makeTestHarness();
  const listed = await rpc('tools/list', {});
  const names = listed.result.tools.map((t) => t.name);
  assert.deepEqual(names, [...PUBLIC_MCP_TOOL_NAMES]);
  assert.equal(names.length, 6);
  assert.deepEqual(names, [
    'atax_workflow',
    'atax_workflow_debug',
    'atax_workflow_nodes',
    'atax_workflow_handle_suggest',
    'atax_workflow_run_history',
    'atax_working_brain_load',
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

test('atax_workflow_debug inspects checkpoints, node data, and edge data for a ran workflow', async () => {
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
  assert.equal(receipt.status, 'completed');

  const debugRes = await callTool(PUBLIC_MCP_WORKFLOW_DEBUG_TOOL_NAME, {
    run_id: receipt.runId,
    workflow_id: receipt.workflowId,
  });
  assert.ok(!debugRes.isError, `Debug endpoint failed: ${JSON.stringify(debugRes)}`);
  const debug = debugRes.structuredContent.result;
  assert.equal(debug.runId, receipt.runId);
  assert.equal(debug.workflowId, receipt.workflowId);
  assert.equal(debug.status, 'completed');
  assert.ok(Array.isArray(debug.nodes) && debug.nodes.length === 2);
  assert.ok(Array.isArray(debug.edges) && debug.edges.length === 1);
  assert.equal(debug.edges[0].source, 'step_a');
  assert.equal(debug.edges[0].target, 'step_b');
  assert.equal(debug.edges[0].data?.payload, 'hello');
  assert.ok(Array.isArray(debug.checkpoints) && debug.checkpoints.length >= 2);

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
