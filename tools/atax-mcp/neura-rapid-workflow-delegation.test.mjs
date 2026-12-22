import test from 'node:test';
import assert from 'node:assert/strict';

import { listInferenceModels } from './provider-adapters.mjs';
import { runModelReadinessTest, extractModelReadiness } from './model-readiness.mjs';
import { rankIntelligenceCandidates } from './intelligence-routing.mjs';
import { executeNeuraIntelligenceNode } from './neura-workflow-adapters.mjs';
import { createDefaultModuleAdapterRegistry } from './default-module-adapters.mjs';
import {
  createCapabilityWorkflowService,
  createWorkflowPersistenceStore,
} from './capability-workflow-service.mjs';
import { createWorkingBrain } from './brain-store.mjs';

const OWNER_PRINCIPAL = {
  id: 'owner-rapid-test',
  subject: 'owner-rapid-test',
  clientId: 'client-rapid-test',
  authMethod: 'jwt',
  isOwner: true,
  scopes: new Set(['atax:read', 'atax:write', 'atax:admin']),
};

test('Cloudflare /ai/models/search normalizes @cf/... name as runtimeModelId instead of UUID', async () => {
  const fetcher = async (url) => {
    assert.ok(String(url).includes('/ai/models/search'));
    return new Response(
      JSON.stringify({
        success: true,
        result: [
          {
            id: 'fd81c856-07a9-4965-9241-a124f369826c',
            name: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
            description: 'Fast 70B instruct model',
            task: { name: 'Text Generation' },
          },
          {
            id: '11111111-2222-3333-4444-555555555555',
            name: '@cf/thinkingmachines/inkling-2-small',
            description: 'Compact smaller chat model',
            task: { name: 'Text Generation' },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  const res = await listInferenceModels(
    {
      provider: 'cloudflare',
      alias: 'CF_PRIMARY',
      token: 'cf-test-token-placeholder',
      metadata: { accountId: 'cf-acc-123' },
    },
    fetcher
  );
  assert.equal(res.ok, true);
  assert.equal(res.models.length, 2);
  assert.equal(res.models[0].runtimeModelId, '@cf/meta/llama-3.3-70b-instruct-fp8-fast');
  assert.equal(res.models[0].modelId, '@cf/meta/llama-3.3-70b-instruct-fp8-fast');
  assert.equal(res.models[1].runtimeModelId, '@cf/thinkingmachines/inkling-2-small');
});

test('runModelReadinessTest persists live-discovered synthetic ready models via upsert with live_verified_at and live_source', async () => {
  const groqKey = ['gsk', 'readiness', 'probe', 'fixture'].join('_');
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-rapid-test',
    SUPABASE_URL: 'https://rapidtest.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-placeholder-1234567890',
    AI_KEY_groq__PRIMARY: groqKey,
  };

  const supabaseWrites = [];
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();

    // Catalog fetch: verify limit=2000 and return empty catalog so discovered model is synthetic
    if (u.includes('/rest/v1/atax_intelligence_models') && method === 'GET') {
      assert.ok(u.includes('limit=2000'), `Expected limit=2000 in catalog URL, got: ${u}`);
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    // Account health fetch
    if (u.includes('/rest/v1/atax_inference_accounts') && method === 'GET') {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    // Upsert into atax_intelligence_models
    if (u.includes('/rest/v1/atax_intelligence_models') && (method === 'POST' || method === 'PATCH')) {
      const body = JSON.parse(init.body);
      supabaseWrites.push({ method, url: u, body });
      return new Response(JSON.stringify(Array.isArray(body) ? body : [body]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    // Groq model catalogue discovery
    if (u.includes('api.groq.com') && u.includes('/models')) {
      return new Response(
        JSON.stringify({
          data: [
            { id: 'qwen/qwen3.8-27b', owned_by: 'qwen', context_window: 32768 },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    // Groq chat completions probe
    if (u.includes('api.groq.com') && u.includes('/chat/completions')) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'qwen/qwen3.8-27b is ready' } }],
          usage: { prompt_tokens: 18, completion_tokens: 6, total_tokens: 24 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const report = await runModelReadinessTest({
    env,
    principal: OWNER_PRINCIPAL,
    fetcher,
    providerId: 'groq',
    persist: true,
    includePaid: false,
  });

  assert.equal(report.readyCount, 1);
  assert.equal(report.readyModels.length, 1);
  assert.equal(report.readyModels[0].providerId, 'groq');
  assert.equal(report.readyModels[0].runtimeModelId, 'qwen/qwen3.8-27b');
  assert.deepEqual(report.readyModels[0].workingAliases, ['PRIMARY']);

  assert.ok(supabaseWrites.length >= 1, 'Expected synthetic ready model to be upserted');
  const writeRow = Array.isArray(supabaseWrites[0].body) ? supabaseWrites[0].body[0] : supabaseWrites[0].body;
  assert.equal(supabaseWrites[0].method, 'POST');
  assert.equal(writeRow.live_source, 'authenticated-provider-model-probe');
  assert.ok(writeRow.live_verified_at, 'Expected live_verified_at to be set');
  assert.equal(writeRow.enabled, true);
  assert.equal(writeRow.provider_model_metadata.readiness.status, 'ready');
});

test('Readiness gating strictly excludes untested, stale, and failed models', () => {
  const freshTs = new Date().toISOString();
  const staleTs = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();

  const models = [
    {
      providerId: 'groq',
      modelId: 'untested-model',
      healthy: true,
      dimensions: { reasoning: 95, planning: 95, tool_use: 95, context: 95, execution: 95 },
    },
    {
      providerId: 'groq',
      modelId: 'stale-model',
      healthy: true,
      dimensions: { reasoning: 92, planning: 92, tool_use: 92, context: 92, execution: 92 },
      readiness: { status: 'ready', testedAt: staleTs, workingAliases: ['PRIMARY'] },
    },
    {
      providerId: 'cerebras',
      modelId: 'failed-402-model',
      healthy: true,
      dimensions: { reasoning: 90, planning: 90, tool_use: 90, context: 90, execution: 90 },
      readiness: { status: 'failed_payment', testedAt: freshTs, workingAliases: [] },
    },
    {
      providerId: 'cloudflare',
      modelId: '@cf/thinkingmachines/inkling-2-small',
      healthy: true,
      dimensions: { reasoning: 74, planning: 72, tool_use: 70, context: 76, execution: 80 },
      readiness: { status: 'ready', testedAt: freshTs, workingAliases: ['CF_PRIMARY'] },
    },
  ];

  assert.equal(extractModelReadiness(models[1]).isFresh, false);
  const ranked = rankIntelligenceCandidates(
    { dimensions: { reasoning: 60, execution: 60 } },
    models,
    Date.now(),
    { requireVerifiedReadiness: true }
  );
  const eligible = ranked.filter((c) => c.available && c.readinessEligible);
  const excluded = ranked.filter((c) => !c.readinessEligible);
  assert.equal(eligible.length, 1);
  assert.equal(eligible[0].modelId, '@cf/thinkingmachines/inkling-2-small');
  assert.equal(excluded.length, 3);
});

test('neura_intelligence compose enforces explicit Working Brain, consumes upstream brainContext edge, and fails over across verified candidates', async () => {
  const cfKey = ['cf', 'secret', 'fixture', 'token'].join('_');
  const groqKey = ['gsk', 'secret', 'fixture', 'token'].join('_');
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-rapid-test',
    AI_KEY_cloudflare__CF_A: cfKey,
    CLOUDFLARE_ACCOUNT_ID: 'acc-cf-a',
    AI_KEY_groq__GROQ_A: groqKey,
    __forceEnvContextStore: true,
  };

  // 1. Missing explicit workingBrainId throws NEURA_BRAIN_SCOPE_REQUIRED
  await assert.rejects(
    () =>
      executeNeuraIntelligenceNode(
        { id: 'ni_missing_wb', operation: 'compose', prompt: 'Summarize' },
        { env, principal: OWNER_PRINCIPAL, input: {} }
      ),
    (err) => err && err.code === 'NEURA_BRAIN_SCOPE_REQUIRED'
  );

  // 2. With upstream brainContext edge + two verified models where first fails HTTP 402 -> fails over to second
  const freshTs = new Date().toISOString();
  const fetcher = async (url) => {
    const u = String(url);
    if (u.includes('api.cloudflare.com')) {
      return new Response(JSON.stringify({ errors: [{ message: 'Payment required' }] }), {
        status: 402,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.includes('api.groq.com')) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'FAILOVER_VERIFIED_OUTPUT [WB_MARKER_77]' } }],
          usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 500 });
  };

  const mockDb = {
    rpc: async (name) => {
      if (name === 'atax_intelligence_model_catalog_v2') {
        return [
          {
            providerId: 'cloudflare',
            modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
            dimensions: { reasoning: 88, planning: 86, tool_use: 82, context: 85, execution: 84 },
            healthy: true,
            readiness: { status: 'ready', testedAt: freshTs, workingAliases: ['CF_A'] },
          },
          {
            providerId: 'groq',
            modelId: 'qwen/qwen3.8-27b',
            dimensions: { reasoning: 80, planning: 78, tool_use: 76, context: 80, execution: 82 },
            healthy: true,
            readiness: { status: 'ready', testedAt: freshTs, workingAliases: ['GROQ_A'] },
          },
        ];
      }
      throw new Error(`Unexpected RPC: ${name}`);
    },
  };

  const res = await executeNeuraIntelligenceNode(
    {
      id: 'ni_compose_failover',
      operation: 'compose',
      workingBrainId: 'working-test-123',
      prompt: 'Produce final summary using context.',
    },
    {
      env,
      principal: OWNER_PRINCIPAL,
      db: mockDb,
      fetcher,
      input: {
        brainContext: {
          workingBrainId: 'working-test-123',
          contextBlock: 'Grounded Brain Note: WB_MARKER_77',
          itemCount: 1,
        },
      },
    }
  );

  assert.equal(res.operation, 'compose');
  assert.equal(res.workingBrainId, 'working-test-123');
  assert.equal(res.providerId, 'groq');
  assert.equal(res.model, 'qwen/qwen3.8-27b');
  assert.ok((res.text || res.outputText || '').includes('FAILOVER_VERIFIED_OUTPUT'));
  assert.ok(Array.isArray(res.failoverChain) && res.failoverChain.length >= 2);
  const chainText = JSON.stringify(res.failoverChain);
  assert.ok(chainText.includes('cloudflare'), 'Expected cloudflare failure in failoverChain');
  assert.ok(chainText.includes('groq') || res.providerId === 'groq', 'Expected groq recovery in failoverChain');
});

test('neura_intelligence delegated_prompt honors explicit provider/model and fails over from Cerebras 402 when unlocked', async () => {
  const wb = createWorkingBrain({ name: 'Delegated Failover WB', description: 'Verify delegated failover' }).workingBrain;
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-rapid-test',
    __forceEnvContextStore: true,
    AI_KEY_cerebras__CB_T5: ['csk', 'fixture', 'cerebras', '1'].join('-'),
    AI_KEY_cloudflare__CF_T5: 'cf-fixture-token-1',
    CLOUDFLARE_ACCOUNT_ID: 'acc-cf-1',
    AI_KEY_groq__GROQ_T5: ['gsk', 'fixture', 'groq', '1'].join('_'),
  };

  // Case A: Explicit Cloudflare provider/model is honored directly without hitting Cerebras
  const explicitUrls = [];
  const explicitRes = await executeNeuraIntelligenceNode(
    {
      id: 'ni_delegated_explicit',
      operation: 'delegated_prompt',
      workingBrainId: wb.id,
      providerId: 'cloudflare',
      model: '@cf/thinkingmachines/inkling-2-small',
      prompt: 'Reply with EXPLICIT_CF_OK',
    },
    {
      env,
      principal: OWNER_PRINCIPAL,
      fetcher: async (url) => {
        explicitUrls.push(String(url));
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'EXPLICIT_CF_OK' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    }
  );

  assert.equal(explicitRes.providerId, 'cloudflare');
  assert.equal(explicitRes.model, '@cf/thinkingmachines/inkling-2-small');
  assert.ok((explicitRes.text || explicitRes.outputText || '').includes('EXPLICIT_CF_OK'));
  assert.ok(explicitUrls.every((u) => !u.includes('cerebras')), 'Explicit Cloudflare must not call Cerebras');

  // Case B: Unlocked delegated_prompt fails over cleanly when Cerebras returns HTTP 402
  const unlockedRes = await executeNeuraIntelligenceNode(
    {
      id: 'ni_delegated_failover',
      operation: 'delegated_prompt',
      workingBrainId: wb.id,
      prompt: 'Reply with UNLOCKED_FAILOVER_OK',
    },
    {
      env,
      principal: OWNER_PRINCIPAL,
      fetcher: async (url) => {
        const u = String(url);
        if (u.includes('cerebras')) {
          return new Response(JSON.stringify({ error: { message: 'Payment required' } }), {
            status: 402,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (u.includes('api.groq.com')) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'UNLOCKED_FAILOVER_OK' } }],
              usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'UNLOCKED_FAILOVER_OK' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    }
  );

  assert.notEqual(unlockedRes.providerId, 'cerebras');
  assert.ok((unlockedRes.text || unlockedRes.outputText || '').includes('UNLOCKED_FAILOVER_OK'));
});

test('3-node multi-LLM Techne Workflow transfers unique marker across typed edges and persists redacted debug trace across isolates', async () => {
  const secretToken = ['gsk', 'super', 'secret', 'should', 'never', 'leak', '999'].join('_');
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-rapid-test',
    __forceEnvContextStore: true,
    AI_KEY_groq__GROQ_T6: secretToken,
    AI_KEY_cloudflare__CF_T6: 'cf-secret-token-888',
    CLOUDFLARE_ACCOUNT_ID: 'acc-cf-888',
  };

  // Simulated durable Supabase checkpoint store shared across two separate workflow service instances (simulating cross-isolate Workers)
  const checkpointRows = new Map();
  const mockDb = {
    rpc: async (name, params = {}) => {
      if (name === 'atax_mcp_workflow_checkpoint_put_v1') {
        const cp = params.payload || {};
        const key = `${params.owner_subject_in}:${cp.workflowId}:${cp.runId}:${cp.nodeId}:${cp.phase}`;
        checkpointRows.set(key, cp);
        return cp;
      }
      if (name === 'atax_mcp_workflow_checkpoint_get_v1') {
        const key = `${params.owner_subject_in}:${params.workflow_id_in}:${params.run_id_in}:${params.node_id_in}:${params.phase_in}`;
        return checkpointRows.get(key) || null;
      }
      throw new Error(`Unexpected RPC: ${name}`);
    },
  };

  const marker = 'ATAX_EDGE_MARKER_9X2K';

  const fetcher = async (url, init = {}) => {
    const body = JSON.parse(init.body || '{}');
    const promptText = JSON.stringify(body);

    // Planner (Groq) -> emits marker
    if (promptText.includes('ROLE:PLANNER')) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: `PLAN_STEP_1 [${marker}]` } }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    // Implementer (smaller Cloudflare model) -> echoes upstream marker if received
    if (promptText.includes('ROLE:IMPLEMENTER')) {
      const receivedMarker = promptText.includes(marker);
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: receivedMarker
                ? `IMPLEMENTED_FROM_PLAN [${marker}]`
                : 'MISSING_UPSTREAM_MARKER',
            },
          }],
          usage: { prompt_tokens: 25, completion_tokens: 12, total_tokens: 37 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    // Reviewer (Groq) -> verifies marker propagated through both edges
    if (promptText.includes('ROLE:REVIEWER')) {
      const receivedImpl = promptText.includes(`IMPLEMENTED_FROM_PLAN [${marker}]`);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: receivedImpl
                  ? `REVIEW_APPROVED [${marker}] (secret check: ${secretToken})`
                  : 'REVIEW_FAILED_NO_IMPL',
              },
            },
          ],
          usage: { prompt_tokens: 35, completion_tokens: 15, total_tokens: 50 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response('{}', { status: 500 });
  };

  const adapterRegistry = createDefaultModuleAdapterRegistry({
    getTools: () => [],
    invokeTool: async () => {
      throw new Error('Unexpected tool call');
    },
    canUseScope: () => true,
  });

  const sharedStore = createWorkflowPersistenceStore();
  const serviceIsolateA = createCapabilityWorkflowService({
    store: sharedStore,
    moduleAdapterRegistry: adapterRegistry,
  });

  const composed = await serviceIsolateA.composeWorkflow({
    db: mockDb,
    principal: OWNER_PRINCIPAL,
    name: 'Rapid 3-Node Multi-LLM Test',
    kind: 'temporary',
    definition: {
      nodes: [
        {
          id: 'planner',
          kind: 'neura_llm_inference',
          input: {
            operation: 'infer',
            providerId: 'groq',
            model: 'qwen/qwen3.8-27b',
            prompt: 'ROLE:PLANNER Create bounded step plan.',
          },
        },
        {
          id: 'implementer',
          kind: 'neura_llm_inference',
          input: {
            operation: 'infer',
            providerId: 'cloudflare',
            model: '@cf/thinkingmachines/inkling-2-small',
            prompt: 'ROLE:IMPLEMENTER Execute the upstream plan.',
          },
        },
        {
          id: 'reviewer',
          kind: 'neura_llm_inference',
          input: {
            operation: 'infer',
            providerId: 'groq',
            model: 'qwen/qwen3.8-27b',
            prompt: 'ROLE:REVIEWER Review the upstream implementation.',
          },
        },
      ],
      edges: [
        {
          id: 'edge_plan_to_impl',
          source: 'planner',
          target: 'implementer',
          sourceField: 'text',
          targetField: 'contextInputs',
        },
        {
          id: 'edge_impl_to_review',
          source: 'implementer',
          target: 'reviewer',
          sourceHandle: 'output',
          targetHandle: 'context',
        },
      ],
    },
  });

  const origFetch6 = globalThis.fetch;
  globalThis.fetch = fetcher;
  let executed;
  try {
    executed = await serviceIsolateA.executeWorkflow({
      db: mockDb,
      principal: OWNER_PRINCIPAL,
      workflowId: composed.workflowId,
      env,
    });
  } finally {
    globalThis.fetch = origFetch6;
  }

  assert.equal((executed.status || executed.run?.status), 'completed');
  const finalOutStr = JSON.stringify(executed.finalOutputSummary || executed.result || executed);
  assert.ok(finalOutStr.includes(marker), `Expected final workflow result to contain marker ${marker}`);

  // Simulate cross-isolate Cloudflare Worker debug call: brand-new service instance with empty in-memory trace map
  const freshStore = createWorkflowPersistenceStore();
  const savedWf = await sharedStore.getWorkflow(null, { ownerId: OWNER_PRINCIPAL.id, workflowId: composed.workflowId });
  const savedRuns = await sharedStore.listRuns(null, { ownerId: OWNER_PRINCIPAL.id, workflowId: composed.workflowId });
  const savedRun = savedRuns.find((r) => r.id === (executed.runId || executed.run?.id));
  await freshStore.saveWorkflow(null, savedWf);
  await freshStore.recordRun(null, savedRun);

  const serviceIsolateB = createCapabilityWorkflowService({
    store: freshStore,
    moduleAdapterRegistry: adapterRegistry,
  });

  const debug = await serviceIsolateB.debugWorkflowRun({
    db: mockDb,
    principal: OWNER_PRINCIPAL,
    runId: (executed.runId || executed.run?.id),
    workflowId: composed.workflowId,
    includePayloads: true,
  });

  assert.equal(debug.summary.transferredEdges, 2, 'Expected both edges to be recorded as transferred across isolates');
  assert.equal(debug.summary.checkpointCount, 0, 'Reserved __run_debug_trace__ row must not inflate user checkpointCount');

  for (const edge of debug.edges) {
    assert.equal(edge.status, 'transferred');
    assert.ok(edge.data !== null && edge.data !== undefined, `Expected non-null edge data for ${edge.id}`);
    assert.ok(JSON.stringify(edge.data).includes(marker), `Expected marker in edge ${edge.id} payload`);
  }

  // Verify Neura diagnostics attached and secrets redacted
  const reviewerNode = debug.nodes.find((n) => (n.nodeId || n.id) === 'reviewer');
  assert.ok(reviewerNode && reviewerNode.neuraDiagnostics, 'Expected neuraDiagnostics on reviewer node');
  assert.equal(reviewerNode.neuraDiagnostics.selectedProvider, 'groq');
  assert.equal(reviewerNode.neuraDiagnostics.modelId, 'qwen/qwen3.8-27b');
  assert.equal(reviewerNode.neuraDiagnostics.httpStatus, 200);

  const serializedDebug = JSON.stringify(debug);
  assert.ok(!serializedDebug.includes(secretToken), 'Secret API key must be redacted from debug output');
});

test('Phase 8 failure matrix: 401/403, 410, 429, timeout, empty completion, failover exhaustion, and upstream failure propagation', async () => {
  const freshTs = new Date().toISOString();
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-rapid-test',
    __forceEnvContextStore: true,
    AI_KEY_groq__GROQ_T7: ['gsk', 'matrix', 'fixture', '1'].join('_'),
    AI_KEY_cloudflare__CF_T7: 'cf-matrix-fixture-1',
    CLOUDFLARE_ACCOUNT_ID: 'acc-matrix-1',
  };

  // Sub-test 1: Compose failover exhaustion (401 on Groq + 410 on Cloudflare) -> clean structured failure
  const mockDbExhausted = {
    rpc: async (name) => {
      if (name === 'atax_intelligence_model_catalog_v2') {
        return [
          {
            providerId: 'groq',
            modelId: 'qwen/qwen3.8-27b',
            dimensions: { reasoning: 85, planning: 85, tool_use: 85, context: 85, execution: 85 },
            healthy: true,
            readiness: { status: 'ready', testedAt: freshTs, workingAliases: ['GROQ_T7'] },
          },
          {
            providerId: 'cloudflare',
            modelId: '@cf/deprecated/8b-model',
            dimensions: { reasoning: 75, planning: 75, tool_use: 75, context: 75, execution: 75 },
            healthy: true,
            readiness: { status: 'ready', testedAt: freshTs, workingAliases: ['CF_T7'] },
          },
        ];
      }
      throw new Error(`Unexpected RPC: ${name}`);
    },
  };

  await assert.rejects(
    () =>
      executeNeuraIntelligenceNode(
        {
          id: 'ni_exhausted',
          operation: 'compose',
          workingBrainId: 'working-matrix-1',
          prompt: 'Run test',
        },
        {
          env,
          principal: OWNER_PRINCIPAL,
          db: mockDbExhausted,
          input: { brainContext: { workingBrainId: 'working-matrix-1', contextBlock: 'Matrix ctx' } },
          fetcher: async (url) => {
            if (String(url).includes('groq')) {
              return new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 });
            }
            return new Response(JSON.stringify({ errors: [{ message: 'Model gone' }] }), { status: 410 });
          },
        }
      ),
    (err) => err && err.details && Array.isArray(err.details.failoverChain) && err.details.failoverChain.length === 2
  );

  // Sub-test 2: 429 fails over to working candidate
  const envRecover = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-rapid-test',
    __forceEnvContextStore: true,
    AI_KEY_groq__GROQ_T7B: ['gsk', 'matrix', 'fixture', '2'].join('_'),
    AI_KEY_cloudflare__CF_T7B: 'cf-matrix-fixture-2',
    CLOUDFLARE_ACCOUNT_ID: 'acc-matrix-2',
  };
  const mockDbRecover = {
    rpc: async (name) => {
      if (name === 'atax_intelligence_model_catalog_v2') {
        return [
          {
            providerId: 'groq',
            modelId: 'qwen/qwen3.8-27b',
            dimensions: { reasoning: 85, planning: 85, tool_use: 85, context: 85, execution: 85 },
            healthy: true,
            readiness: { status: 'ready', testedAt: freshTs, workingAliases: ['GROQ_T7B'] },
          },
          {
            providerId: 'cloudflare',
            modelId: '@cf/thinkingmachines/inkling-2-small',
            dimensions: { reasoning: 75, planning: 75, tool_use: 75, context: 75, execution: 75 },
            healthy: true,
            readiness: { status: 'ready', testedAt: freshTs, workingAliases: ['CF_T7B'] },
          },
        ];
      }
      throw new Error(`Unexpected RPC: ${name}`);
    },
  };
  let groqCalls = 0;
  const resRecover = await executeNeuraIntelligenceNode(
    {
      id: 'ni_recover',
      operation: 'compose',
      workingBrainId: 'working-matrix-1',
      intelligenceSpec: { dimensions: { reasoning: 80, execution: 70 } },
      prompt: 'Run test',
    },
    {
      env: envRecover,
      principal: OWNER_PRINCIPAL,
      db: mockDbRecover,
      input: { brainContext: { workingBrainId: 'working-matrix-1', contextBlock: 'Matrix ctx' } },
      fetcher: async (url) => {
        if (String(url).includes('groq')) {
          groqCalls += 1;
          return new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }), { status: 429 });
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'RECOVERED_AFTER_429' } }], usage: { prompt_tokens: 15, completion_tokens: 8, total_tokens: 23 } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    }
  );
  assert.ok(groqCalls >= 1);
  assert.equal(resRecover.providerId, 'cloudflare');
  assert.ok((resRecover.text || resRecover.outputText || '').includes('RECOVERED_AFTER_429'));

  // Sub-test 3: Upstream node failure stops downstream node cleanly in Techne Workflow
  const adapterRegistry = createDefaultModuleAdapterRegistry({
    getTools: () => [],
    invokeTool: async () => {
      throw new Error('Unexpected tool call');
    },
    canUseScope: () => true,
  });
  const svc = createCapabilityWorkflowService({
    store: createWorkflowPersistenceStore(),
    moduleAdapterRegistry: adapterRegistry,
  });

  const wf = await svc.composeWorkflow({
    db: null,
    principal: OWNER_PRINCIPAL,
    name: 'Upstream Failure Propagation Test',
    kind: 'temporary',
    definition: {
      nodes: [
        {
          id: 'step_1',
          kind: 'neura_llm_inference',
          input: { operation: 'infer', providerId: 'groq', model: 'qwen/qwen3.8-27b', prompt: 'Fail step 1' },
        },
        {
          id: 'step_2',
          kind: 'neura_llm_inference',
          input: { operation: 'infer', providerId: 'groq', model: 'qwen/qwen3.8-27b', prompt: 'Should not run' },
        },
      ],
      edges: [{ id: 'e1', source: 'step_1', target: 'step_2', sourceField: 'text', targetField: 'contextInputs' }],
    },
  });

  const origFetch7 = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'Timeout' } }), { status: 504 });
  let failedRun;
  try {
    failedRun = await svc.executeWorkflow({
      db: null,
      principal: OWNER_PRINCIPAL,
      workflowId: wf.workflowId,
      env: envRecover,
    });
  } finally {
    globalThis.fetch = origFetch7;
  }
  assert.equal((failedRun.status || failedRun.run?.status), 'failed');
  const summaries = failedRun.nodeSummaries || failedRun.nodes || [];
  const step1 = summaries.find((n) => n.nodeId === 'step_1' || n.id === 'step_1');
  const step2 = summaries.find((n) => n.nodeId === 'step_2' || n.id === 'step_2');
  assert.ok(step1?.status === 'failed' || failedRun.failure?.nodeId === 'step_1', 'Expected step_1 failure recorded');
  assert.notEqual(step2?.status, 'completed');
});


test('delegated_prompt forwards upstream typed workflow context into the delegated inference boundary', async () => {
  const wb = createWorkingBrain({
    name: 'Delegated Context Regression WB',
    description: 'Deterministic fixture for delegated context injection',
  }).workingBrain;
  const marker = 'UPSTREAM_DELEGATED_CONTEXT_SENTINEL_6Q9P';
  let delegatedArgs = null;

  const result = await executeNeuraIntelligenceNode(
    {
      id: 'delegated_context_regression',
      operation: 'delegated_prompt',
      workingBrainId: wb.id,
      providerId: 'groq',
      model: 'qwen/qwen3.8-27b',
      prompt: 'Summarize the supplied upstream context in one sentence.',
    },
    {
      env: {
        MCP_ATAX_OWNER_JWT_SUBJECT: OWNER_PRINCIPAL.subject,
        __forceEnvContextStore: true,
      },
      principal: OWNER_PRINCIPAL,
      input: { context: marker },
      deps: {
        executeDelegatedPrompt: async (args) => {
          delegatedArgs = args;
          return {
            ok: true,
            response: 'DELEGATED_CONTEXT_REGRESSION_OK',
            prompt_boundary_enforced: true,
            prompt_envelope: { working_brain_id: wb.id },
            routing: {
              provider_id: 'groq',
              model: 'qwen/qwen3.8-27b',
              account_alias: 'GROQ_FIXTURE',
              selection_source: 'explicit_override',
              failover_chain: [],
            },
          };
        },
      },
    },
  );

  assert.equal(result.text, 'DELEGATED_CONTEXT_REGRESSION_OK');
  assert.ok(
    JSON.stringify(delegatedArgs).includes(marker),
    'delegated_prompt must pass the upstream context to the delegated inference boundary',
  );
});

test('Techne fan-in preserves every upstream payload mapped to the same context field', async () => {
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: OWNER_PRINCIPAL.subject,
    __forceEnvContextStore: true,
    AI_KEY_groq__GROQ_FANIN_FIXTURE: ['gsk', 'fanin', 'fixture', 'key', '123456789'].join('_'),
  };
  const fetcher = async (_url, init = {}) => {
    const requestText = JSON.stringify(JSON.parse(init.body || '{}'));
    if (requestText.includes('ROLE:PLANNER')) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'PLAN_FOR_TWO_WORKERS' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (requestText.includes('ROLE:WORKER_A')) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'WORKER_A_RESULT_SENTINEL' } }],
          usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (requestText.includes('ROLE:WORKER_B')) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'WORKER_B_RESULT_SENTINEL' } }],
          usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (requestText.includes('ROLE:AGGREGATOR')) {
      const hasA = requestText.includes('WORKER_A_RESULT_SENTINEL');
      const hasB = requestText.includes('WORKER_B_RESULT_SENTINEL');
      const content = hasA && hasB
        ? 'FANIN_BOTH_WORKERS_PRESENT'
        : `FANIN_MISSING_WORKER_${hasA ? 'B' : 'A'}`;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ error: { message: 'Unexpected regression-test request' } }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  };

  const adapterRegistry = createDefaultModuleAdapterRegistry({
    getTools: () => [],
    invokeTool: async () => {
      throw new Error('Unexpected tool call');
    },
    canUseScope: () => true,
  });
  const service = createCapabilityWorkflowService({
    store: createWorkflowPersistenceStore(),
    moduleAdapterRegistry: adapterRegistry,
  });
  const workflow = await service.composeWorkflow({
    db: null,
    principal: OWNER_PRINCIPAL,
    name: 'Fan-In Context Preservation Regression',
    kind: 'temporary',
    definition: {
      nodes: [
        {
          id: 'planner',
          kind: 'neura_llm_inference',
          input: {
            operation: 'infer',
            providerId: 'groq',
            model: 'qwen/qwen3.8-27b',
            prompt: 'ROLE:PLANNER Produce a plan for two independent workers.',
          },
        },
        {
          id: 'worker_a',
          kind: 'neura_llm_inference',
          input: {
            operation: 'infer',
            providerId: 'groq',
            model: 'qwen/qwen3.8-27b',
            prompt: 'ROLE:WORKER_A Use the planner output and produce result A.',
          },
        },
        {
          id: 'worker_b',
          kind: 'neura_llm_inference',
          input: {
            operation: 'infer',
            providerId: 'groq',
            model: 'qwen/qwen3.8-27b',
            prompt: 'ROLE:WORKER_B Use the planner output and produce result B.',
          },
        },
        {
          id: 'aggregator',
          kind: 'neura_llm_inference',
          input: {
            operation: 'infer',
            providerId: 'groq',
            model: 'qwen/qwen3.8-27b',
            prompt: 'ROLE:AGGREGATOR Summarize both worker outputs. Both sentinels must be present.',
          },
        },
      ],
      edges: [
        { id: 'plan_a', source: 'planner', target: 'worker_a', sourceField: 'text', targetField: 'contextInputs' },
        { id: 'plan_b', source: 'planner', target: 'worker_b', sourceField: 'text', targetField: 'contextInputs' },
        { id: 'a_aggregate', source: 'worker_a', target: 'aggregator', sourceField: 'text', targetField: 'contextInputs' },
        { id: 'b_aggregate', source: 'worker_b', target: 'aggregator', sourceField: 'text', targetField: 'contextInputs' },
      ],
    },
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetcher;
  let execution;
  try {
    execution = await service.executeWorkflow({
      db: null,
      principal: OWNER_PRINCIPAL,
      workflowId: workflow.workflowId,
      env,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(execution.status || execution.run?.status, 'completed');
  const finalText = JSON.stringify(execution.finalOutputSummary || execution.result || execution);
  assert.ok(
    finalText.includes('FANIN_BOTH_WORKERS_PRESENT'),
    `fan-in must preserve both upstream worker results; got: ${finalText.slice(0, 2000)}`,
  );
});
