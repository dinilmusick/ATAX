import { wrapHandlerWithWorkflowBridge } from './test-session-bootstrap.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler as _rawCreateRuntimeHandler } from './worker.mjs';
const createRuntimeHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateRuntimeHandler(...args));
import { resetBrainState } from './brain-store.mjs';
import { callInferenceProvider, inferenceTools } from './inference-tools.mjs';
import { resetAccountUsage } from './resource-telemetry.mjs';
import { agentBridgeTools } from './agent-bridge-tools.mjs';

const token = 'pr1975-verification-token-987654';
const tokenSha = createHash('sha256').update(token).digest('hex');

const baseEnv = {
  SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-fixture-value',
  MCP_SHARED_TOKEN_SHA256: tokenSha,
  MCP_SHARED_SUBJECT: 'pr1975-owner',
  MCP_SHARED_SCOPES: 'atax:read atax:write',
  MCP_TOOL_SURFACE: 'modules',
};

function createTestHandler(extraEnv = {}) {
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
  return createRuntimeHandler(fetch, async (e) => ({ ...e, ...extraEnv, __ledgerDb: ledger }));
}

async function callModule(handler, moduleTool, operation, input = {}, { sessionId = 'mcp-client-default', env = baseEnv } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'Mcp-Session-Id': sessionId,
  };
  const res = await handler(
    new Request('https://atax.example/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: moduleTool, arguments: { operation, input } },
      }),
    }),
    env,
  );
  const payload = await res.json();
  return payload.result;
}

test('Missing workingBrainId returns structured WORKING_BRAIN_SELECTION_REQUIRED across brain-scoped MCP tools', async () => {
  resetBrainState('all');
  const handler = createTestHandler({
    __ataxAgentBridge: {
      listAgents: async () => [{ id: 'agent-live-1', status: 'online', online: true }],
      sendMessage: async () => ({ accepted: true }),
    },
  });

  // Establish a separate setup client's explicit Working Brain selection before creating a Persistent Brain.
  const setupSessionId = 'setup-client';
  const setupSelection = await callModule(handler, 'atax_module_brains', 'atax_session_brain_select', {
    create: { name: 'Selection Test Workspace', description: 'Fixture for selection-gate tests' },
  }, { sessionId: setupSessionId });
  assert.equal(setupSelection.structuredContent.result.selected, true);

  // Create a Persistent Brain so mount/unmount checks can distinguish selection from missing brain_id.
  const lt = (await callModule(handler, 'atax_module_brains', 'atax_brain_create', {
    name: 'Core Docs',
    description: 'Docs preset',
  }, { sessionId: setupSessionId })).structuredContent.result.brain;

  const missingChecks = [
    ['atax_module_brains', 'atax_brain_working_get', {}],
    ['atax_module_brains', 'atax_brain_viewport_get', {}],
    ['atax_module_brains', 'atax_brain_working_mount', { brain_id: lt.id }],
    ['atax_module_brains', 'atax_brain_working_unmount', { brain_id: lt.id }],
    ['atax_module_brains', 'atax_brain_working_mask_upsert', { anchor_tags: ['mcp'] }],
    ['atax_module_brains', 'atax_brain_working_route', { tags: ['mcp'] }],
    ['atax_module_brains', 'atax_context_get', { query: 'How do Working Brains work?' }],
    ['atax_module_workers', 'atax_agent_message', { agentId: 'agent-live-1', message: 'Hello agent' }],
  ];

  for (const [mod, op, input] of missingChecks) {
    const res = await callModule(handler, mod, op, input, { sessionId: 'unselected-client' });
    assert.equal(res.isError, true, `${op} must return isError=true when workingBrainId is missing`);
    assert.equal(
      res.structuredContent?.error?.code,
      'WORKING_BRAIN_SELECTION_REQUIRED',
      `${op} must return WORKING_BRAIN_SELECTION_REQUIRED`,
    );
  }

  // Selecting an unknown Working Brain must fail closed without changing the setup client's binding.
  const unknownRes = await callModule(handler, 'atax_module_brains', 'atax_session_brain_select', {
    working_brain_id: 'wb-does-not-exist-999',
  }, { sessionId: 'unknown-client' });
  assert.equal(unknownRes.isError, true);
  assert.match(unknownRes.content?.[0]?.text || JSON.stringify(unknownRes), /working_brain_not_found|Working Brain is unavailable/i);

  resetBrainState('all');
});

test('Two concurrent MCP clients operate on two distinct Working Brains with complete isolation', async () => {
  resetBrainState('all');
  const deliveredMessages = [];
  const handler = createTestHandler({
    __ataxAgentBridge: {
      listAgents: async () => [{ id: 'agent-alpha', status: 'online', online: true }],
      sendMessage: async (msg) => {
        deliveredMessages.push(msg);
        return { accepted: true };
      },
    },
  });

  // Create and select two Working Brains concurrently. Each model/client owns its own durable session binding.
  const [wbARes, wbBRes] = await Promise.all([
    callModule(handler, 'atax_module_brains', 'atax_session_brain_select', {
      create: { name: 'Client Alpha Workspace', description: 'Alpha work', domain_tags: ['alpha'] },
    }, { sessionId: 'mcp-client-alpha' }),
    callModule(handler, 'atax_module_brains', 'atax_session_brain_select', {
      create: { name: 'Client Beta Workspace', description: 'Beta work', domain_tags: ['beta'] },
    }, { sessionId: 'mcp-client-beta' }),
  ]);

  const wbAId = wbARes.structuredContent.result.working_brain.id;
  const wbBId = wbBRes.structuredContent.result.working_brain.id;

  const ltA = (await callModule(handler, 'atax_module_brains', 'atax_brain_create', {
    name: 'Preset Alpha',
    description: 'Alpha domain',
    tags: ['alpha'],
  }, { sessionId: 'mcp-client-alpha' })).structuredContent.result.brain;

  const ltB = (await callModule(handler, 'atax_module_brains', 'atax_brain_create', {
    name: 'Preset Beta',
    description: 'Beta domain',
    tags: ['beta'],
  }, { sessionId: 'mcp-client-beta' })).structuredContent.result.brain;
  assert.notEqual(wbAId, wbBId);
  assert.equal(wbARes.structuredContent.result.activeWorkingBrainId, undefined);
  assert.equal(wbBRes.structuredContent.result.activeWorkingBrainId, undefined);

  // Concurrently mount different Persistent Brains & message agents on each Working Brain
  const [mountA, mountB, msgA, msgB] = await Promise.all([
    callModule(handler, 'atax_module_brains', 'atax_brain_working_mount', {
      workingBrainId: wbAId,
      brain_id: ltA.id,
      op: 'add',
    }, { sessionId: 'mcp-client-alpha' }),
    callModule(handler, 'atax_module_brains', 'atax_brain_working_mount', {
      workingBrainId: wbBId,
      brain_id: ltB.id,
      op: 'add',
    }, { sessionId: 'mcp-client-beta' }),
    callModule(handler, 'atax_module_workers', 'atax_agent_message', {
      agentId: 'agent-alpha',
      workingBrainId: wbAId,
      message: 'Alpha task',
      correlationId: 'corr-alpha-1',
    }, { sessionId: 'mcp-client-alpha' }),
    callModule(handler, 'atax_module_workers', 'atax_agent_message', {
      agentId: 'agent-alpha',
      workingBrainId: wbBId,
      message: 'Beta task',
      correlationId: 'corr-beta-1',
    }, { sessionId: 'mcp-client-beta' }),
  ]);

  assert.equal(mountA.structuredContent.result.workingBrain.id, wbAId);
  assert.equal(mountB.structuredContent.result.workingBrain.id, wbBId);
  assert.equal(msgA.structuredContent.result.correlationId, 'corr-alpha-1');
  assert.equal(msgB.structuredContent.result.correlationId, 'corr-beta-1');

  // Verify strict isolation of mounts and delivered messages
  const [getA, getB] = await Promise.all([
    callModule(handler, 'atax_module_brains', 'atax_brain_working_get', { workingBrainId: wbAId }, { sessionId: 'mcp-client-alpha' }),
    callModule(handler, 'atax_module_brains', 'atax_brain_working_get', { workingBrainId: wbBId }, { sessionId: 'mcp-client-beta' }),
  ]);
  assert.deepEqual(getA.structuredContent.result.workingBrain.mounts.map((m) => m.brainId), [ltA.id]);
  assert.deepEqual(getB.structuredContent.result.workingBrain.mounts.map((m) => m.brainId), [ltB.id]);

  const alphaDelivery = deliveredMessages.find((m) => m.correlationId === 'corr-alpha-1');
  const betaDelivery = deliveredMessages.find((m) => m.correlationId === 'corr-beta-1');
  assert.equal(alphaDelivery.workingBrainId, wbAId);
  assert.equal(alphaDelivery.sessionId, 'mcp-client-alpha');
  assert.equal(betaDelivery.workingBrainId, wbBId);
  assert.equal(betaDelivery.sessionId, 'mcp-client-beta');

  resetBrainState('all');
});

test('Agent bridge enforces bounded timeout and correlation IDs', async () => {
  const msgTool = agentBridgeTools.find((t) => t.name === 'atax_agent_message');
  await assert.rejects(
    msgTool.invoke(
      { agentId: 'slow-agent', message: 'Ping', workingBrainId: 'wb-1', timeoutMs: 1000 },
      null,
      { id: 'owner' },
      {
        env: {
          __ataxAgentBridge: {
            sendMessage: () => new Promise((resolve) => setTimeout(() => resolve({ accepted: true }), 2500)),
          },
        },
      },
    ),
    (err) => err.code === 'AGENT_MESSAGE_TIMEOUT',
  );
});

test('Cloudflare provider composes PR #1974 multi-message/toolCalls with AI Gateway and neuron-vs-token separation', async () => {
  resetAccountUsage();
  const bindingCalls = [];
  const env = {
    ...baseEnv,
    CLOUDFLARE_AI_GATEWAY_ID: 'atax-prod-gw',
    AI: {
      run: async (model, payload, options) => {
        bindingCalls.push({ model, payload, options });
        return {
          response: '',
          tool_calls: [{ id: 'cf_tc_1', name: 'atax_brain_working_list', arguments: {} }],
          usage: { prompt_tokens: 42, completion_tokens: 18 },
        };
      },
    },
  };

  const out = await callInferenceProvider(
    { providerId: 'cloudflare', alias: 'WORKERS_AI', source: 'workers_ai_binding', token: null },
    {
      model: '@cf/meta/llama-3.1-8b-instruct',
      system: 'Be concise.',
      messages: [{ role: 'user', content: 'List Working Brains.' }],
      tools: [{ name: 'atax_brain_working_list', description: 'List Working Brains', inputSchema: { type: 'object', properties: {} } }],
    },
    fetch,
    env,
  );

  assert.equal(bindingCalls.length, 1);
  assert.deepEqual(bindingCalls[0].options, { gateway: { id: 'atax-prod-gw' } });
  assert.equal(out.toolCalls.length, 1);
  assert.equal(out.toolCalls[0].name, 'atax_brain_working_list');
  // Tokens must NOT be falsely reported as Cloudflare neurons
  assert.equal(out.inputTokens, 42);
  assert.equal(out.outputTokens, 18);
  assert.equal(out.quotaUnit, 'neurons');
  assert.equal(out.neuronUsage, null);
  assert.equal(out.quotaUsage, null);
  assert.equal(out.gatewayId, 'atax-prod-gw');

  // Verify PR #1974 atax_inference_models_test is registered alongside PR #1975 tools
  assert.ok(inferenceTools.some((t) => t.name === 'atax_inference_models_test'));
  resetAccountUsage();
});
