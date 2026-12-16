import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler as createRuntimeHandler } from './worker.mjs';
import { getVisualState, resetVisualState } from './visual-store.mjs';

const token = 'test-visual-agent-token-123456';
const tokenSha = createHash('sha256').update(token).digest('hex');
const env = {
  SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
  MCP_SHARED_TOKEN_SHA256: tokenSha,
  MCP_SHARED_SUBJECT: 'visual-mcp-operator',
  MCP_SHARED_SCOPES: 'atax:read atax:write',
  MCP_ALLOWED_ORIGINS: 'https://client.example',
  MCP_TOOL_SURFACE: 'legacy',
};

function testLedger(sessionBindings = new Map()) {
  return {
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
      if (name === 'agent_context_overview') {
        return {
          visions: [
            {
              id: 'vis-1',
              title: 'Vision Alpha',
              readable_key: 'VIS-ALPHA',
              status: 'active',
              created_at: new Date(Date.now() - 86400000).toISOString(),
              deadline_at: new Date(Date.now() + 86400000 * 5).toISOString(),
            },
          ],
          goals: [
            {
              id: 'goal-1',
              vision_id: 'vis-1',
              title: 'Goal Alpha One',
              readable_key: 'GOAL-1',
              status: 'active',
              created_at: new Date(Date.now() - 86400000).toISOString(),
              deadline_at: new Date(Date.now() + 3600000).toISOString(), // ~1 hr -> orange/red
            },
          ],
          tasks: [
            {
              id: 'task-1',
              goal_id: 'goal-1',
              title: 'Task Alpha One',
              readable_key: 'TSK-1',
              status: 'running',
            },
          ],
          systems: [
            {
              id: 'sys-1',
              name: 'Core System',
              system_key: 'core-system',
              status: 'active',
            },
            {
              id: 'sub-1',
              parent_system_id: 'sys-1',
              name: 'Core Subsystem',
              system_key: 'core-subsystem',
              status: 'active',
            },
          ],
        };
      }
      return { rpc: name, params };
    },
    skills: async () => [],
    skill: async () => ({}),
    request: async () => [],
  };
}

const sessionBindings = new Map();
const ledger = testLedger(sessionBindings);
const handler = createRuntimeHandler(
  async () => new Response('{}'),
  async (e) => ({ ...e, __ledgerDb: ledger })
);

async function sendRequest(targetHandler, targetEnv, method, params, sessionId) {
  const res = await targetHandler(
    new Request('https://atax.example/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    targetEnv
  );
  return res.json();
}

async function ensureSessionSelected(targetHandler = handler, targetEnv = env, sessionId = 'visual-test-client') {
  const optionsResponse = await sendRequest(targetHandler, targetEnv, 'tools/call', {
    name: 'atax_session_brain_options',
    arguments: {},
  }, sessionId);
  const options = optionsResponse.result?.structuredContent?.result;
  const available = Array.isArray(options?.options) ? options.options : [];
  const selectedId = options?.selected_working_brain_id;
  if (selectedId && available.some((brain) => brain.id === selectedId)) return;

  const reusable = available[0] || null;
  const selectionArguments = reusable
    ? { working_brain_id: reusable.id }
    : { create: {
        name: `Visual Tools Test Workspace ${sessionId.slice(-12)}`,
        description: 'Explicit session fixture for visual MCP tests',
      } };
  const selectionResponse = await sendRequest(targetHandler, targetEnv, 'tools/call', {
    name: 'atax_session_brain_select',
    arguments: selectionArguments,
  }, sessionId);
  if (selectionResponse.error || selectionResponse.result?.isError) {
    throw new Error('Unable to bootstrap visual test Working Brain: ' + JSON.stringify(selectionResponse));
  }
}

async function post(method, params = {}, config = {}) {
  const sessionId = config.sessionId || 'visual-test-client';
  if (
    !config.skipSessionBootstrap &&
    (method === 'tools/call' || method === 'resources/read' || method === 'prompts/get') &&
    !(method === 'tools/call' && ['atax_session_brain_options', 'atax_session_brain_select', 'atax_visual_brain_working_list'].includes(params?.name))
  ) {
    await ensureSessionSelected(handler, config.env || env, sessionId);
  }
  return sendRequest(handler, config.env || env, method, params, sessionId);
}

async function callTool(name, args = {}, config = {}) {
  const res = await post('tools/call', { name, arguments: args }, config);
  return res.result;
}

test('visual MCP tools are registered in tools/list with proper schemas and scopes', async () => {
  const listRes = await post('tools/list');
  const tools = listRes.result.tools;
  const toolNames = new Set(tools.map((t) => t.name));

  const expectedVisualTools = [
    'atax_visual_graph_inspect',
    'atax_visual_branching_node_create',
    'atax_visual_branching_node_update',
    'atax_visual_branching_node_delete',
    'atax_visual_sticky_note_create',
    'atax_visual_sticky_note_update',
    'atax_visual_sticky_note_delete',
    'atax_visual_group_box_create',
    'atax_visual_group_box_update',
    'atax_visual_group_box_delete',
    'atax_visual_edge_create',
    'atax_visual_edge_delete',
    'atax_visual_edge_list',
    'atax_visual_node_position_set',
    'atax_visual_node_position_reset',
    'atax_visual_node_color_set',
    'atax_visual_deadline_set',
    'atax_visual_domain_node_create',
    'atax_visual_domain_node_update',
    'atax_visual_domain_node_delete',
    'atax_visual_node_ports_get',
    'atax_visual_node_ports_set',
    'atax_visual_variable_list',
    'atax_visual_variable_create',
    'atax_visual_variable_update',
    'atax_visual_variable_delete',
    'atax_visual_field_break_create',
    'atax_visual_field_break_update',
    'atax_visual_field_break_delete',
    'atax_visual_eval_node_create',
    'atax_visual_eval_node_update',
    'atax_visual_eval_node_delete',
    'atax_visual_attached_capability_create',
    'atax_visual_attached_capability_delete',
    'atax_workflow_list',
    'atax_workflow_get',
    'atax_workflow_create',
    'atax_workflow_update',
    'atax_workflow_delete',
    'atax_workflow_capability_node_add',
    'atax_workflow_capability_node_delete',
    'atax_workflow_aspect_node_add',
    'atax_workflow_aspect_node_delete',
    'atax_workflow_subworkflow_node_add',
    'atax_workflow_subworkflow_node_delete',
    'atax_visual_script_node_create',
    'atax_visual_script_node_update',
    'atax_visual_script_node_delete',
    'atax_visual_task_step_create',
    'atax_visual_task_step_update',
    'atax_visual_task_step_delete',
    'atax_visual_state_reset',
  ];

  for (const name of expectedVisualTools) {
    assert.ok(toolNames.has(name), `Expected ${name} in tools/list`);
  }
  assert.ok(!toolNames.has('atax_visual_state_get'), 'Whole visual-store retrieval must not be exposed over MCP');
  assert.ok(!toolNames.has('atax_visual_brain_definition_get'), 'Whole Brain graph definitions must not be exposed over MCP');
});

test('visual MCP lifecycle: branching nodes create, update, and delete', async () => {
  resetVisualState('all');

  // 1. Create Fan-Out Fork
  const createFanOut = await callTool('atax_visual_branching_node_create', {
    kind: 'fan_out',
    scope_key: 'root',
    x: 400,
    y: 250,
    title: 'Data Fan-Out',
    rule: 'Parallel Broadcast',
    port_count: 3,
    port_labels: ['Shard A', 'Shard B', 'Shard C'],
  });
  assert.equal(createFanOut.isError, undefined);
  const fanOutNode = createFanOut.structuredContent.result.node;
  assert.equal(fanOutNode.kind, 'fan_out');
  assert.equal(fanOutNode.title, 'Data Fan-Out');
  assert.deepEqual(fanOutNode.portLabels, ['Shard A', 'Shard B', 'Shard C']);

  // 2. Create Multi-In Selector
  const createMiso = await callTool('atax_visual_branching_node_create', {
    kind: 'multi_in_single_out',
    scope_key: 'root',
    x: 800,
    y: 250,
  });
  assert.equal(createMiso.isError, undefined);
  const misoNode = createMiso.structuredContent.result.node;
  assert.equal(misoNode.kind, 'multi_in_single_out');

  // 3. Connect custom flow edge from Fan-Out to Multi-In
  const connectEdge = await callTool('atax_visual_edge_create', {
    scope_key: 'root',
    source: fanOutNode.id,
    target: misoNode.id,
    source_handle: 'out-0',
    target_handle: 'in-0',
    label: 'flow',
  });
  assert.equal(connectEdge.isError, undefined);
  const edge = connectEdge.structuredContent.result.edge;
  assert.equal(edge.source, fanOutNode.id);
  assert.equal(edge.target, misoNode.id);

  // 4. Update Multi-In Selector
  const updateRes = await callTool('atax_visual_branching_node_update', {
    id: misoNode.id,
    title: 'Consensus Funnel',
    rule: 'Majority Vote',
    port_count: 2,
    port_labels: ['Vote 1', 'Vote 2'],
  });
  assert.equal(updateRes.isError, undefined);
  assert.equal(updateRes.structuredContent.result.node.title, 'Consensus Funnel');
  assert.equal(updateRes.structuredContent.result.node.portCount, 2);

  // 5. Delete Fan-Out node -> edge must be cascaded
  const delRes = await callTool('atax_visual_branching_node_delete', {
    id: fanOutNode.id,
  });
  assert.equal(delRes.isError, undefined);
  assert.equal(delRes.structuredContent.result.success, true);
  assert.equal(delRes.structuredContent.result.removedEdgesCount, 1);

  // Verify custom edges list is now empty for root
  const edgeList = await callTool('atax_visual_edge_list', { scope_key: 'root' });
  assert.equal(edgeList.structuredContent.result.edges.length, 0);
});

test('visual MCP lifecycle: sticky notes and grouping boxes', async () => {
  resetVisualState('all');

  // Sticky Note
  const stickyRes = await callTool('atax_visual_sticky_note_create', {
    scope_key: 'systems',
    text: 'Architecture Review Checklist',
    x: 100,
    y: 150,
    color: '#BBF7D0',
  });
  assert.equal(stickyRes.isError, undefined);
  const sticky = stickyRes.structuredContent.result.stickyNote;
  assert.equal(sticky.text, 'Architecture Review Checklist');
  assert.equal(sticky.color, '#BBF7D0');

  const updateSticky = await callTool('atax_visual_sticky_note_update', {
    id: sticky.id,
    text: 'Updated Checklist Content',
    x: 120,
  });
  assert.equal(updateSticky.structuredContent.result.stickyNote.text, 'Updated Checklist Content');
  assert.equal(updateSticky.structuredContent.result.stickyNote.x, 120);

  // Grouping Box
  const groupRes = await callTool('atax_visual_group_box_create', {
    scope_key: 'systems',
    title: 'Core Services Group',
    color: '#38BDF8',
    x: 80,
    y: 100,
    width: 600,
    height: 400,
  });
  assert.equal(groupRes.isError, undefined);
  const group = groupRes.structuredContent.result.groupBox;
  assert.equal(group.title, 'Core Services Group');

  const updateGroup = await callTool('atax_visual_group_box_update', {
    id: group.id,
    title: 'Ingestion Cluster',
  });
  assert.equal(updateGroup.structuredContent.result.groupBox.title, 'Ingestion Cluster');

  // Deletions
  const delSticky = await callTool('atax_visual_sticky_note_delete', { id: sticky.id });
  assert.equal(delSticky.structuredContent.result.success, true);

  const delGroup = await callTool('atax_visual_group_box_delete', { id: group.id });
  assert.equal(delGroup.structuredContent.result.success, true);
});

test('visual MCP layout: positions, node body colors, and deadline overrides', async () => {
  resetVisualState('all');

  // Set node position
  const posRes = await callTool('atax_visual_node_position_set', {
    scope_key: 'root',
    node_id: 'vis-1',
    x: 450,
    y: 320,
  });
  assert.equal(posRes.isError, undefined);
  assert.deepEqual(posRes.structuredContent.result.position, { x: 450, y: 320 });

  // Set node color preference
  const colorRes = await callTool('atax_visual_node_color_set', {
    color: '#0B2A30',
    node_id: 'vis-1',
  });
  assert.equal(colorRes.isError, undefined);
  assert.equal(colorRes.structuredContent.result.nodeColors.byNodeId['vis-1'], '#0B2A30');

  // Set deadline override (10 hours ago start, 1 minute left -> red)
  const deadlineRes = await callTool('atax_visual_deadline_set', {
    node_id: 'vis-1',
    start_at: new Date(Date.now() - 3600000 * 10).toISOString(),
    deadline_at: new Date(Date.now() + 60000).toISOString(),
  });
  assert.equal(deadlineRes.isError, undefined);
  assert.equal(deadlineRes.structuredContent.result.highlightLevel, 'red');

  // Inspect visual graph for root
  const inspectRes = await callTool('atax_visual_graph_inspect', { scope_key: 'root' });
  assert.equal(inspectRes.isError, undefined);
  const graph = inspectRes.structuredContent.result;
  assert.equal(graph.scopeKey, 'root');
  assert.ok(graph.domainNodes.length >= 1);
  const foundNode = graph.domainNodes.find((n) => n.id === 'vis-1');
  assert.ok(foundNode);
  assert.equal(foundNode.customBodyColor, '#0B2A30');
  assert.deepEqual(foundNode.position, { x: 450, y: 320 });

  // Reset position
  const resetPos = await callTool('atax_visual_node_position_reset', {
    scope_key: 'root',
    node_id: 'vis-1',
  });
  assert.equal(resetPos.structuredContent.result.success, true);
});

test('visual MCP custom domain nodes create, inspect, and delete', async () => {
  resetVisualState('all');

  const domainRes = await callTool('atax_visual_domain_node_create', {
    scope_key: 'root',
    domain_kind: 'vision',
    title: 'Autonomous Space Observatory',
    description: 'Orbital imaging and telemetry coordination',
    x: 600,
    y: 180,
  });
  assert.equal(domainRes.isError, undefined);
  const node = domainRes.structuredContent.result.node;
  assert.equal(node.title, 'Autonomous Space Observatory');
  assert.equal(node.domainKind, 'vision');

  const delDomain = await callTool('atax_visual_domain_node_delete', { id: node.id });
  assert.equal(delDomain.structuredContent.result.success, true);
});

test('visual MCP resources: atax://visual/state and atax://visual/summary', async () => {
  resetVisualState('all');

  await callTool('atax_visual_sticky_note_create', {
    scope_key: 'root',
    text: 'Note 1',
    x: 100,
    y: 100,
  });

  const stateRead = await post('resources/read', { uri: 'atax://visual/state' });
  assert.equal(stateRead.error, undefined);
  const parsedState = JSON.parse(stateRead.result.contents[0].text);
  assert.equal(parsedState.contextMode, 'lazy');
  assert.ok(parsedState.workingBrain?.id);
  assert.equal(parsedState.stickyNotes, undefined);

  const summaryRead = await post('resources/read', { uri: 'atax://visual/summary' });
  assert.equal(summaryRead.error, undefined);
  const parsedSummary = JSON.parse(summaryRead.result.contents[0].text);
  assert.equal(parsedSummary.stickyNotesCount, 1);
});

test('visual MCP validation: rejects self-loops, invalid kinds, and prototype-polluting keys', async () => {
  // Self-loop edge creation
  const selfLoop = await callTool('atax_visual_edge_create', {
    scope_key: 'root',
    source: 'same-node',
    target: 'same-node',
  });
  assert.equal(selfLoop.isError, true);

  // Invalid branching kind
  const badKind = await callTool('atax_visual_branching_node_create', {
    kind: 'invalid_kind',
    scope_key: 'root',
    x: 0,
    y: 0,
  });
  assert.equal(badKind.isError, true);

  // Prototype-polluting node ID rejected
  const protoNode = await callTool('atax_visual_node_ports_set', {
    node_id: '__proto__',
    input_type: 'string',
  });
  assert.equal(protoNode.isError, true);
});

test('visual MCP domain nodes default string ports, port schemas, variables, field breaks, evals, and attached capabilities', async () => {
  resetVisualState('all');

  const createRes = await callTool('atax_visual_domain_node_create', {
    scope_key: 'visions:root',
    domain_kind: 'task',
    title: 'Pipeline Task',
    x: 200,
    y: 200,
  });
  assert.equal(createRes.isError, undefined);
  const node = createRes.structuredContent.result.node;
  assert.equal(node.inputType, 'string');
  assert.equal(node.outputType, 'string');
  assert.equal(node.inputFields[0].valueType, 'string');
  assert.equal(node.outputFields[0].valueType, 'string');

  const updRes = await callTool('atax_visual_domain_node_update', {
    id: node.id,
    title: 'Renamed Pipeline Task',
    status: 'completed',
  });
  assert.equal(updRes.structuredContent.result.node.title, 'Renamed Pipeline Task');
  assert.equal(updRes.structuredContent.result.node.status, 'completed');

  const portsSet = await callTool('atax_visual_node_ports_set', {
    node_id: node.id,
    input_type: 'json',
    input_fields: [{ id: 'fld_payload', name: 'payload', valueType: 'json' }],
  });
  assert.equal(portsSet.structuredContent.result.inputType, 'json');
  const portsGet = await callTool('atax_visual_node_ports_get', { node_id: node.id });
  assert.equal(portsGet.structuredContent.result.inputFields[0].name, 'payload');

  const varRes = await callTool('atax_visual_variable_create', {
    scope_key: 'visions:root',
    owner_scope: 'vision',
    owner_id: 'root',
    name: 'repoContext',
    value_type: 'json',
    value: '{"branch":"main"}',
    x: 120,
    y: 120,
  });
  const varId = varRes.structuredContent.result.variable.id;
  await callTool('atax_visual_variable_update', { id: varId, value: '{"branch":"release"}' });
  const varsList = await callTool('atax_visual_variable_list', { scope_key: 'visions:root' });
  assert.equal(varsList.structuredContent.result.count, 1);

  const fbRes = await callTool('atax_visual_field_break_create', {
    scope_key: 'visions:root',
    direction: 'break_output',
    parent_type: 'json',
    source_variable_id: varId,
    fields: [{ id: 'fld_b', name: 'branch', valueType: 'string' }],
    x: 240,
    y: 120,
  });
  const fbId = fbRes.structuredContent.result.fieldBreakNode.id;

  const evalRes = await callTool('atax_visual_eval_node_create', {
    scope_key: 'visions:root',
    title: 'Branch Guard',
    source_type: 'string',
    expected_value: 'release',
    x: 340,
    y: 120,
  });
  const evalId = evalRes.structuredContent.result.evalNode.id;
  const evalUpd = await callTool('atax_visual_eval_node_update', { id: evalId, last_status: 'pass' });
  assert.equal(evalUpd.structuredContent.result.evalNode.lastStatus, 'pass');

  const attRes = await callTool('atax_visual_attached_capability_create', {
    scope_key: 'visions:root',
    kind: 'capability',
    target_id: 'cap-git',
    target_slug: 'git-ops',
    title: 'Git Ops',
    x: 220,
    y: 340,
  });
  const attId = attRes.structuredContent.result.attachedCapability.id;

  const inspect = await callTool('atax_visual_graph_inspect', { scope_key: 'visions:root' });
  assert.equal(inspect.structuredContent.result.counts.objectVariables, 1);
  assert.equal(inspect.structuredContent.result.counts.fieldBreakNodes, 1);
  assert.equal(inspect.structuredContent.result.counts.evalNodes, 1);
  assert.equal(inspect.structuredContent.result.counts.attachedCapabilities, 1);

  await callTool('atax_visual_attached_capability_delete', { id: attId });
  await callTool('atax_visual_eval_node_delete', { id: evalId });
  await callTool('atax_visual_field_break_delete', { id: fbId });
  await callTool('atax_visual_variable_delete', { id: varId });
  await callTool('atax_visual_domain_node_delete', { id: node.id });
  resetVisualState('all');
});

test('visual MCP workflow CRUD, aspect split, sub-workflow cycle guard, and cascade delete', async () => {
  resetVisualState('all');

  const wfA = (await callTool('atax_workflow_create', { name: 'Parent Flow', status: 'active' }))
    .structuredContent.result.workflow;
  const wfB = (await callTool('atax_workflow_create', { name: 'Child Flow', status: 'draft' }))
    .structuredContent.result.workflow;

  const capNode = (
    await callTool('atax_workflow_capability_node_add', {
      workflow_id: wfA.id,
      capability_id: 'cap-deploy',
      capability_slug: 'deploy',
      label: 'Deploy Service',
      x: 100,
      y: 120,
    })
  ).structuredContent.result.node;

  const aspNode = (
    await callTool('atax_workflow_aspect_node_add', {
      workflow_id: wfA.id,
      parent_capability_node_id: capNode.id,
      capability_slug: 'deploy',
      aspect_kind: 'api',
      direction: 'output',
      title: 'Deploy APIs',
      selected_items: [{ id: 'ep-1', label: 'POST /deploy' }],
      outputs: ['POST /deploy'],
      x: 280,
      y: 120,
    })
  ).structuredContent.result.node;

  const subNode = (
    await callTool('atax_workflow_subworkflow_node_add', {
      workflow_id: wfA.id,
      target_workflow_id: wfB.id,
      x: 420,
      y: 120,
    })
  ).structuredContent.result.node;

  // Cycle attempt (wfB calling wfA must reject!)
  const cycleRes = await callTool('atax_workflow_subworkflow_node_add', {
    workflow_id: wfB.id,
    target_workflow_id: wfA.id,
    x: 100,
    y: 100,
  });
  assert.equal(cycleRes.isError, true);

  const wfGraph = await callTool('atax_workflow_get', { id: wfA.id });
  assert.equal(wfGraph.structuredContent.result.capabilityNodes.length, 1);
  assert.equal(wfGraph.structuredContent.result.aspectNodes.length, 1);
  assert.equal(wfGraph.structuredContent.result.subWorkflowNodes.length, 1);

  const wfListRes = await post('resources/read', { uri: 'atax://workflows/list' });
  const parsedList = JSON.parse(wfListRes.result.contents[0].text);
  assert.equal(parsedList.count, 2);

  // Deleting capability node cascades its child aspect node
  const delCap = await callTool('atax_workflow_capability_node_delete', { id: capNode.id });
  assert.equal(delCap.structuredContent.result.removedAspectNodesCount, 1);
  assert.ok(subNode.id && aspNode.id);

  await callTool('atax_workflow_delete', { id: wfA.id });
  await callTool('atax_workflow_delete', { id: wfB.id });
  resetVisualState('all');
});

test('visual MCP ScriptNode (<=200L, no imports), TaskStep checklist CRUD, and task workspace inspect', async () => {
  resetVisualState('all');
  const scopeKey = 'visions:task:task-1';

  // Reject >200 lines
  const tooLong = Array.from({ length: 201 }, (_, i) => `const line${i} = ${i};`).join('\n');
  const longRes = await callTool('atax_visual_script_node_create', {
    scope_key: scopeKey,
    title: 'Too Long',
    code: tooLong,
    x: 200,
    y: 400,
  });
  assert.equal(longRes.isError, true);

  // Reject imports
  const importRes = await callTool('atax_visual_script_node_create', {
    scope_key: scopeKey,
    title: 'Import Script',
    code: `import path from 'node:path';\nreturn path.sep;`,
    x: 200,
    y: 400,
  });
  assert.equal(importRes.isError, true);

  // Valid standalone script <= 200 lines
  const snCreate = await callTool('atax_visual_script_node_create', {
    scope_key: scopeKey,
    title: 'Filter Open Items',
    code: `const items = [1, 2, 3];\nreturn items.length;`,
    x: 420,
    y: 540,
  });
  assert.equal(snCreate.structuredContent.result.success, true);
  const scriptId = snCreate.structuredContent.result.scriptNode.id;

  const stepCreate = await callTool('atax_visual_task_step_create', {
    task_id: 'task-1',
    title: 'Run quick JS verification step',
    capability_slugs: ['atax-js-sandbox'],
    script_node_ids: [scriptId],
    links: [{ label: 'ATAX Docs', url: 'https://example.com/docs' }],
  });
  assert.equal(stepCreate.structuredContent.result.success, true);
  const stepId = stepCreate.structuredContent.result.taskStep.id;

  const stepDone = await callTool('atax_visual_task_step_update', {
    id: stepId,
    completed: true,
    completed_by: 'agent-1',
  });
  assert.equal(stepDone.structuredContent.result.taskStep.completed, true);
  assert.equal(stepDone.structuredContent.result.taskStep.completedBy, 'agent-1');
  assert.ok(stepDone.structuredContent.result.taskStep.completedAt);

  const inspect = await callTool('atax_visual_graph_inspect', { scope_key: scopeKey });
  const result = inspect.structuredContent.result;
  assert.equal(result.parentTask.id, 'task-1');
  // Task internal graph never injects an inner task domain node
  assert.equal(result.domainNodes.length, 0);
  assert.equal(result.scriptNodes.length, 1);
  assert.equal(result.taskSteps.length, 1);

  await callTool('atax_visual_script_node_delete', { id: scriptId });
  const inspectAfterScriptDel = await callTool('atax_visual_graph_inspect', { scope_key: scopeKey });
  assert.deepEqual(inspectAfterScriptDel.structuredContent.result.taskSteps[0].scriptNodeIds, []);

  await callTool('atax_visual_task_step_delete', { id: stepId });
  resetVisualState('all');
});

test('visual MCP workflows persist to and hydrate from Supabase RPCs across cold starts', async () => {
  resetVisualState('all');
  const persistedRows = new Map();
  const coldSessionBindings = new Map();
  const coldLedger = {
    rpc: async (name, params = {}) => {
      if (name === 'atax_working_brain_session_get_v1') {
        return coldSessionBindings.get(`${params.owner_subject_in}::${params.session_id_in}`) || null;
      }
      if (name === 'atax_working_brain_session_select_v1') {
        const binding = {
          principal_id: params.owner_subject_in,
          session_id: params.session_id_in,
          working_brain_id: params.working_brain_id_in,
          selected_at: new Date().toISOString(),
        };
        coldSessionBindings.set(`${params.owner_subject_in}::${params.session_id_in}`, binding);
        return binding;
      }
          if (name === 'atax_mcp_workflow_upsert_v1') {
            const p = params.payload;
            persistedRows.set(p.slug, {
              slug: p.slug,
              name: p.name,
              description: p.description,
              status: p.status,
              steps: p.steps,
              edges: p.edges,
              metadata: p.metadata,
              updated_at: new Date().toISOString(),
            });
            return persistedRows.get(p.slug);
          }
          if (name === 'atax_mcp_workflows_list_v1') {
            return Array.from(persistedRows.values());
          }
          return {};
    },
    skills: async () => [],
    skill: async () => ({}),
    request: async () => [],
  };
  const coldHandler = createRuntimeHandler(
    async () => new Response('{}'),
    async (e) => ({ ...e, __ledgerDb: coldLedger })
  );

  const callCold = async (name, args = {}) => {
    await ensureSessionSelected(coldHandler, env, 'visual-cold-test-client');
    const response = await sendRequest(
      coldHandler,
      env,
      'tools/call',
      { name, arguments: args },
      'visual-cold-test-client',
    );
    return response.result;
  };

  const created = await callCold('atax_workflow_create', {
    name: 'Supabase Persisted Flow',
    description: 'Stored in capability_workflows without code changes',
    status: 'active',
  });
  const wfId = created.structuredContent.result.workflow.id;
  assert.ok(persistedRows.has(wfId));

  await callCold('atax_workflow_capability_node_add', {
    workflow_id: wfId,
    capability_id: 'tldraw',
    capability_slug: 'tldraw',
    label: 'tldraw',
    x: 120,
    y: 160,
  });
  assert.equal(persistedRows.get(wfId).metadata.capabilityNodes.length, 1);

  // Simulate cold start by clearing in-memory visual store
  resetVisualState('all');
  const listed = await callCold('atax_workflow_list', {});
  assert.equal(listed.structuredContent.result.count, 1);
  assert.equal(listed.structuredContent.result.workflows[0].id, wfId);

  const fetched = await callCold('atax_workflow_get', { id: wfId });
  assert.equal(fetched.structuredContent.result.capabilityNodes.length, 1);
  assert.equal(fetched.structuredContent.result.capabilityNodes[0].capabilitySlug, 'tldraw');

  await callCold('atax_workflow_delete', { id: wfId });
  assert.equal(persistedRows.get(wfId).metadata.deleted, true);

  // Verify atax_visual_state_reset(target='workflows') also marks workflow rows deleted so they do not resurrect
  const created2 = await callCold('atax_workflow_create', {
    name: 'Resettable Flow',
    status: 'draft',
  });
  const wfId2 = created2.structuredContent.result.workflow.id;
  assert.equal(persistedRows.get(wfId2).metadata.deleted, undefined);

  await callCold('atax_visual_state_reset', { target: 'workflows' });
  assert.equal(persistedRows.get(wfId2).metadata.deleted, true);

  const listedAfterReset = await callCold('atax_workflow_list', {});
  assert.equal(listedAfterReset.structuredContent.result.count, 0);
  resetVisualState('all');
});

test('visual MCP inspect supports systems:root and systems:system:<id> with exact hierarchy parity', async () => {
  resetVisualState('all');
  const rootRes = await callTool('atax_visual_graph_inspect', { scope_key: 'systems:root' });
  assert.equal(rootRes.isError, undefined);
  const rootGraph = rootRes.structuredContent.result;
  assert.equal(rootGraph.domainNodes.length, 1);
  assert.equal(rootGraph.domainNodes[0].id, 'sys-1');
  assert.equal(rootGraph.domainNodes[0].kind, 'system');

  const subRes = await callTool('atax_visual_graph_inspect', { scope_key: 'systems:system:sys-1' });
  assert.equal(subRes.isError, undefined);
  const subGraph = subRes.structuredContent.result;
  assert.equal(subGraph.domainNodes.length, 1);
  assert.equal(subGraph.domainNodes[0].id, 'sub-1');
  assert.equal(subGraph.domainNodes[0].kind, 'subsystem');
  resetVisualState('all');
});

test('visual MCP sticky notes support note_type=rule_set with numbered rules and inherited constraints', async () => {
  resetVisualState('all');

  const rootRulesRes = await callTool('atax_visual_sticky_note_create', {
    scope_key: 'visions:root',
    note_type: 'rule_set',
    name: 'Global Rules',
    text: '1. Stay within quota\n2. Log all actions',
    x: 40,
    y: 40,
  });
  assert.equal(rootRulesRes.isError, undefined);
  const rootSticky = rootRulesRes.structuredContent.result.stickyNote;
  assert.equal(rootSticky.noteType, 'rule_set');
  assert.deepEqual(rootSticky.rules, ['Stay within quota', 'Log all actions']);
  assert.equal(rootSticky.text, '1. Stay within quota\n2. Log all actions');

  const goalRulesRes = await callTool('atax_visual_sticky_note_create', {
    scope_key: 'visions:goal:goal-1',
    note_type: 'rule_set',
    name: 'Goal Rules',
    text: '',
    rules: ['Verify output schema'],
    x: 80,
    y: 80,
  });
  assert.equal(goalRulesRes.isError, undefined);
  const goalSticky = goalRulesRes.structuredContent.result.stickyNote;
  assert.equal(goalSticky.text, '1. Verify output schema');

  const updateRes = await callTool('atax_visual_sticky_note_update', {
    id: goalSticky.id,
    rules: ['Verify output schema', 'Emit evidence'],
  });
  assert.equal(updateRes.structuredContent.result.stickyNote.text, '1. Verify output schema\n2. Emit evidence');

  const inspectGoal = await callTool('atax_visual_graph_inspect', { scope_key: 'visions:goal:goal-1' });
  const constraints = inspectGoal.structuredContent.result.constraints;
  assert.deepEqual(
    constraints.map((c) => c.statement),
    ['Stay within quota', 'Log all actions', 'Verify output schema', 'Emit evidence']
  );

  resetVisualState('all');
});

