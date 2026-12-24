import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createHandler } from './worker.mjs';
import {
  PUBLIC_MCP_TOOL_NAMES,
  PUBLIC_MCP_WORKFLOW_TOOL_NAME,
  SINGLE_MCP_WORKFLOW_OPERATIONS,
} from '../../shared/techne-workflow-contract.mjs';

const TEST_TOKEN = 'test-single-mcp-token-secret';
const TEST_TOKEN_SHA = crypto.createHash('sha256').update(TEST_TOKEN).digest('hex');

function makeEnv(extra = {}) {
  return {
    SUPABASE_URL: 'https://singlemcp.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
    MCP_OWNER_SUBJECT: 'owner-single-mcp',
    MCP_SHARED_TOKEN_SHA256: TEST_TOKEN_SHA,
    MCP_SHARED_SUBJECT: 'owner-single-mcp',
    MCP_SHARED_SCOPES: 'atax:read atax:write atax:verify',
    ...extra,
  };
}

function createTestLedger() {
  const sessionBindings = new Map();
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
      return { ok: true, rpc: name, params, items: [], nodes: [], sockets: [], metrics: {} };
    },
    skills: async () => [],
    skill: async () => ({ id: 1, slug: 'test', name: 'Test', instructions: 'Test instructions' }),
    request: async () => [],
  };
}

function makeTestHandler(envOverrides = {}) {
  const ledger = createTestLedger();
  const env = makeEnv(envOverrides);
  const fetcher = async () => Response.json([]);
  const rawHandler = createHandler(
    fetcher,
    async (bootstrapEnv = {}) => ({ ...env, ...bootstrapEnv, __ledgerDb: ledger }),
  );
  const handler = (req) => rawHandler(req, env, { waitUntil() {} });
  return { handler, env, ledger };
}

async function rpc(handler, method, params = {}, { sessionId = 'sess-single-mcp-1', token = TEST_TOKEN } = {}) {
  const req = new Request('https://mcp.atax.local/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const res = await handler(req);
  const json = await res.json();
  return { status: res.status, json };
}

async function callWorkflow(handler, operation, input = {}, opts = {}) {
  const { status, json } = await rpc(handler, 'tools/call', {
    name: PUBLIC_MCP_WORKFLOW_TOOL_NAME,
    arguments: { operation, input },
  }, opts);
  return { status, json, result: json.result };
}

test('MCP contract: initialize returns v3.0.0 and tools/list exposes ONLY atax_workflow regardless of MCP_TOOL_SURFACE', async () => {
  const { handler } = makeTestHandler();
  const { status: initStatus, json: initJson } = await rpc(handler, 'initialize', { protocolVersion: '2025-06-18' });
  assert.equal(initStatus, 200);
  assert.equal(initJson.result.serverInfo.version, '3.0.0');
  assert.match(initJson.result.instructions, /atax_workflow/);

  for (const legacySurface of [undefined, 'consolidated', 'modules', 'workflows', 'legacy']) {
    const { handler: h } = makeTestHandler(legacySurface ? { MCP_TOOL_SURFACE: legacySurface } : {});
    const { status, json } = await rpc(h, 'tools/list', {});
    assert.equal(status, 200);
    const tools = json.result.tools;
    assert.deepEqual(
      tools.map((t) => t.name),
      [...PUBLIC_MCP_TOOL_NAMES],
      `Expected exact public workflow tool set for MCP_TOOL_SURFACE=${legacySurface}`,
    );
  }
});

test('MCP contract: legacy public tools are rejected fail-closed with SINGLE_MCP_WORKFLOW_INTERFACE_REQUIRED', async () => {
  const { handler } = makeTestHandler();
  const legacyNames = [
    'atax_core',
    'atax_brains',
    'atax_work_socket',
    'atax_capabilities',
    'atax_deployment_proxy',
    'atax_module_brains',
    'atax_module_techne',
    'atax_workflow_execute',
    'atax_capabilities_discover',
    'atax_query_graph',
    'atax_capability_endpoint_invoke',
  ];
  for (const legacyName of legacyNames) {
    const { status, json } = await rpc(handler, 'tools/call', {
      name: legacyName,
      arguments: {},
    });
    assert.equal(status, 200);
    assert.equal(json.result.isError, true, `${legacyName} must fail closed`);
    assert.match(json.result.content[0].text, /SINGLE_MCP_WORKFLOW_INTERFACE_REQUIRED/);
  }
});

test('MCP contract: operations.list returns dynamic authorization-aware catalogue and fails closed on unknown/unauthorized ops', async () => {
  const { handler } = makeTestHandler();
  // Full read+write principal
  const fullRes = await callWorkflow(handler, 'operations.list');
  assert.equal(fullRes.result.isError, undefined);
  const fullPayload = fullRes.result.structuredContent.result;
  assert.equal(fullPayload.tool, 'atax_workflow');
  assert.equal(fullPayload.architecture, 'atax-3.0-single-mcp-workflow');
  assert.match(fullPayload.schemaRevision, /^wf-cat-/);
  const fullNames = new Set(fullPayload.operations.map((o) => o.name));
  for (const requiredOp of SINGLE_MCP_WORKFLOW_OPERATIONS) {
    assert.ok(fullNames.has(requiredOp), `Missing canonical operation: ${requiredOp}`);
  }
  assert.ok(fullNames.has('session.brain.options'));
  assert.ok(fullNames.has('session.brain.select'));
  assert.ok(fullNames.has('session.context.get'));

  // Read-only principal sees only atax:read operations
  const { handler: readHandler } = makeTestHandler({ MCP_SHARED_SCOPES: 'atax:read' });
  const readRes = await callWorkflow(readHandler, 'operations.list');
  const readPayload = readRes.result.structuredContent.result;
  assert.ok(readPayload.operations.every((o) => o.scope === 'atax:read'));
  assert.ok(!readPayload.operations.some((o) => o.name === 'execute'));
  assert.notEqual(readPayload.schemaRevision, fullPayload.schemaRevision);

  // Pre-bind session for read-only & full handlers so authorization/unknown gates run directly
  await callWorkflow(handler, 'session.brain.select', { create: { name: 'Auth Check Brain', description: 'Auth test' } });
  const readSess = `read-sess-${Date.now()}`;
  const { handler: rwSeedHandler, ledger: sharedLedger } = makeTestHandler();
  await callWorkflow(rwSeedHandler, 'session.brain.select', { create: { name: 'ReadOnly Brain', description: 'ReadOnly test' } }, { sessionId: readSess });
  const readEnvWithLedger = makeEnv({ MCP_SHARED_SCOPES: 'atax:read' });
  const rawReadBound = createHandler(async () => Response.json([]), async (b = {}) => ({ ...readEnvWithLedger, ...b, __ledgerDb: sharedLedger }));
  const readBoundHandler = (req) => rawReadBound(req, readEnvWithLedger, { waitUntil() {} });

  // Read-only principal attempting write op fails closed
  const unauthRes = await callWorkflow(readBoundHandler, 'compose', { definition: { nodes: [], edges: [] } }, { sessionId: readSess });
  assert.equal(unauthRes.result.isError, true);
  assert.match(unauthRes.result.content[0].text, /UNAUTHORIZED_WORKFLOW_OPERATION/);

  // Unknown operation fails closed
  const unknownRes = await callWorkflow(handler, 'nonexistent.op', {});
  assert.equal(unknownRes.result.isError, true);
  assert.match(unknownRes.result.content[0].text, /UNKNOWN_WORKFLOW_OPERATION/);
});

test('Runtime & E2E: session binding, module adapter discovery, multi-node workflow compose/validate/event-driven-admit/inspect/save/cycle-rejection', async () => {
  const { handler } = makeTestHandler();
  const sessionId = `sess-e2e-${Date.now()}`;
  const opts = { sessionId };

  // 1. Session Working Brain bootstrap via atax_workflow
  const brainOpts = await callWorkflow(handler, 'session.brain.options', {}, opts);
  assert.equal(brainOpts.result.isError, undefined);

  const brainSel = await callWorkflow(handler, 'session.brain.select', {
    create: { name: 'Single MCP E2E Workspace', description: 'Verification workspace for ATAX 3.0' },
  }, opts);
  assert.equal(brainSel.result.isError, undefined, brainSel.result.content?.[0]?.text);
  const selectedBrainId = brainSel.result.structuredContent.result.working_brain?.id
    || brainSel.result.structuredContent.result.session_binding?.working_brain_id;
  assert.ok(selectedBrainId, 'Expected selected working_brain_id from session.brain.select');

  // 2. Discover all 6 module node categories in default runtime
  const discRes = await callWorkflow(handler, 'discover', { includeModuleNodes: true }, opts);
  assert.equal(discRes.result.isError, undefined, discRes.result.content?.[0]?.text);
  const disc = discRes.result.structuredContent.result;
  assert.equal(disc.executionContract.mcpEndpoint, 'atax_workflow');
  assert.equal(disc.executionContract.mode, 'single_mcp_techne_workflow');
  assert.ok(disc.moduleNodes, 'Expected moduleNodes in discover response');
  const modCats = new Set(disc.moduleNodes.categories.map((c) => c.category));
  for (const requiredMod of ['neura', 'ferna', 'hydra', 'terra', 'agora', 'techne']) {
    assert.ok(modCats.has(requiredMod), `Missing default registered module category: ${requiredMod}`);
  }
  const nodeKinds = new Set(disc.moduleNodes.nodeKinds);
  for (const kind of [
    'neura_brain_context', 'neura_model_rank', 'neura_llm_inference', 'neura_intelligence',
    'ferna_furnace', 'hydra_drive', 'terra_burrow', 'agora_message', 'agora_approval',
    'work_socket', 'techne_core', 'techne_deployment',
  ]) {
    assert.ok(nodeKinds.has(kind), `Missing registered default adapter nodeKind: ${kind}`);
  }

  // 3. Compose & validate a multi-module workflow (Techne Core + Neura Brain Context) with checkpointing
  const def = {
    name: 'E2E Multi-Module Orientation & Context Flow',
    schemaVersion: 1,
    nodes: [
      {
        id: 'step_intro',
        kind: 'techne_core',
        operation: 'intro_documentation',
        input: {},
        checkpoints: { output: true },
      },
      {
        id: 'step_brain',
        kind: 'neura_brain_context',
        operation: 'viewport',
        workingBrainId: selectedBrainId,
        input: { workingBrainId: selectedBrainId },
        checkpoints: { output: true },
      },
    ],
    edges: [
      { source: 'step_intro', target: 'step_brain', inputKey: 'upstreamContext' },
    ],
    outputNodeId: 'step_brain',
  };

  const composeRes = await callWorkflow(handler, 'compose', { definition: def, kind: 'temporary' }, opts);
  assert.equal(composeRes.result.isError, undefined, composeRes.result.content?.[0]?.text);
  const wfId = composeRes.result.structuredContent.result.workflowId;
  assert.match(wfId, /^w_/);

  const valRes = await callWorkflow(handler, 'validate', { workflow_id: wfId }, opts);
  assert.equal(valRes.result.isError, undefined);
  assert.equal(valRes.result.structuredContent.result.valid, true);

  // 4. Execute through canonical Techne runtime
  const execRes = await callWorkflow(handler, 'execute', { workflow_id: wfId }, opts);
  assert.equal(execRes.result.isError, undefined, execRes.result.content?.[0]?.text);
  const receipt = execRes.result.structuredContent.result;
  assert.equal(receipt.status, 'admitted', JSON.stringify(receipt));
  assert.equal(receipt.executionMode, 'event_driven');
  assert.ok(receipt.initialDispatchIds.length > 0);
  assert.ok(receipt.dispatches.every((dispatch) => dispatch.status === 'pending'));

  // 5. Inspect workflow & retrieve checkpoint
  const inspectRes = await callWorkflow(handler, 'inspect', { workflow_id: wfId }, opts);
  assert.equal(inspectRes.result.isError, undefined);
  assert.equal(inspectRes.result.structuredContent.result.workflowId, wfId);

  const cpRes = await callWorkflow(handler, 'checkpoint', {
    workflow_id: wfId,
    run_id: receipt.runId,
    node_id: 'step_intro',
    phase: 'output',
  }, opts);
  assert.equal(cpRes.result.isError, true, 'No checkpoint exists until an external worker executes the admitted dispatch.');
  assert.match(cpRes.result.content?.[0]?.text || '', /Checkpoint not found/i);

  // 6. Save workflow as reusable preset & list history
  const saveRes = await callWorkflow(handler, 'save', { workflow_id: wfId, name: 'Saved Multi-Module Preset' }, opts);
  assert.equal(saveRes.result.isError, undefined);
  assert.equal(saveRes.result.structuredContent.result.kind, 'saved');

  const histRes = await callWorkflow(handler, 'history', { kind: 'saved' }, opts);
  assert.equal(histRes.result.isError, undefined);
  const savedWfId = saveRes.result.structuredContent.result.workflowId || wfId;
  const histList = histRes.result.structuredContent.result.workflows || histRes.result.structuredContent.result.items || [];
  assert.ok(histList.some((w) => w.workflowId === savedWfId || w.id === savedWfId), JSON.stringify(histRes.result.structuredContent.result));

  // 7. Cycle rejection check
  const cyclicVal = await callWorkflow(handler, 'validate', {
    definition: {
      name: 'Cyclic Graph',
      schemaVersion: 1,
      nodes: [
        { id: 'a', kind: 'techne_core', operation: 'intro_documentation', input: {} },
        { id: 'b', kind: 'techne_core', operation: 'intro_documentation', input: {} },
      ],
      edges: [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'a' },
      ],
    },
  }, opts);
  assert.equal(cyclicVal.result.structuredContent.result.valid, false);
});

test('Live HTTP /mcp client verification: real HTTP transport enforces single tool and admits workflow through event-driven dispatch', async () => {
  const { handler } = makeTestHandler();

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const webReq = new Request(`http://127.0.0.1${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: body.length ? body : undefined,
    });
    const webRes = await handler(webReq);
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
    const buf = Buffer.from(await webRes.arrayBuffer());
    res.end(buf);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const endpoint = `http://127.0.0.1:${port}/mcp`;
  const sessionId = `live-http-sess-${Date.now()}`;

  const postRpc = async (method, params = {}) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TEST_TOKEN}`,
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return { status: response.status, json: await response.json() };
  };

  try {
    // 1. Confirm 1-tool catalogue over live HTTP
    const listRes = await postRpc('tools/list');
    assert.equal(listRes.status, 200);
    assert.deepEqual(listRes.json.result.tools.map((t) => t.name), [...PUBLIC_MCP_TOOL_NAMES]);

    // 2. Confirm legacy tool fails over live HTTP
    const legacyRes = await postRpc('tools/call', { name: 'atax_brains', arguments: { operation: 'operations.list' } });
    assert.equal(legacyRes.json.result.isError, true);
    assert.match(legacyRes.json.result.content[0].text, /SINGLE_MCP_WORKFLOW_INTERFACE_REQUIRED/);

    // 3. Bootstrap session, discover, execute inline workflow over live HTTP
    const selRes = await postRpc('tools/call', {
      name: 'atax_workflow',
      arguments: { operation: 'session.brain.select', input: { create: { name: 'Live HTTP Brain', description: 'Live HTTP MCP test' } } },
    });
    assert.equal(selRes.json.result.isError, undefined);

    const execRes = await postRpc('tools/call', {
      name: 'atax_workflow',
      arguments: {
        operation: 'execute',
        input: {
          definition: {
            name: 'Live HTTP Techne Core Intro',
            schemaVersion: 1,
            nodes: [{ id: 'n1', kind: 'techne_core', operation: 'intro_documentation', input: {} }],
            edges: [],
            outputNodeId: 'n1',
          },
        },
      },
    });
    assert.equal(execRes.json.result.isError, undefined, execRes.json.result.content?.[0]?.text);
    assert.equal(execRes.json.result.structuredContent.result.status, 'admitted');
    assert.equal(execRes.json.result.structuredContent.result.executionMode, 'event_driven');
    assert.ok(execRes.json.result.structuredContent.result.initialDispatchIds.length > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
