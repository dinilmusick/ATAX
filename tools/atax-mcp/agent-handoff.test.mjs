import { wrapHandlerWithWorkflowBridge } from './test-session-bootstrap.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { ATAX_MODULES } from '../../shared/atax-module-registry.mjs';
import {
  HANDOFF_CONTRACT_VERSION,
  buildHandoffReceiptEnvelope,
  normalizeAvailableModelsFilter,
  normalizeHandoffRequest,
  parseStructuredDecompositionContract,
} from '../../shared/agent-socket-handoff-contract.mjs';
import {
  agentHandoffTools,
  intelligenceHandoffTools,
  workSocketHandoffTools,
} from './agent-handoff-tools.mjs';
import {
  HandoffValidationError,
  attendPeriodicWorkSockets,
  getWorkSocketAgentStatus,
  handoffWorkSocketToAgent,
  listAvailableModelsForSocket,
} from './agent-handoff-service.mjs';
import { CANONICAL_RPC_ALLOWLIST } from './data-api-ledger.mjs';
import { TOOLS, byName, createHandler as _rawCreateHandler } from './worker.mjs';
const createHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateHandler(...args));
import { ensureTestWorkingBrainSession } from './test-session-bootstrap.mjs';

function makeMockCatalog() {
  return [
    {
      provider_id: 'groq',
      model_id: 'llama-3.3-70b-versatile',
      runtime_model_id: 'llama-3.3-70b-versatile',
      enabled: true,
      confidence: 0.92,
      intelligence_score: 88,
      dimensions: { reasoning: 88, planning: 86, tool_use: 84, context: 82, execution: 90 },
      domain_tags: ['backend', 'typescript', 'architecture'],
      capabilities: ['structured_output', 'tool_calling'],
    },
    {
      provider_id: 'google',
      model_id: 'gemini-2.5-flash',
      runtime_model_id: 'gemini-2.5-flash',
      enabled: true,
      confidence: 0.95,
      intelligence_score: 91,
      dimensions: { reasoning: 92, planning: 94, tool_use: 90, context: 95, execution: 89 },
      domain_tags: ['backend', 'typescript', 'planning'],
      capabilities: ['structured_output', 'tool_calling'],
    },
    {
      provider_id: 'cerebras',
      model_id: 'llama3.1-8b',
      runtime_model_id: 'llama3.1-8b',
      enabled: true,
      confidence: 0.8,
      intelligence_score: 70,
      dimensions: { reasoning: 70, planning: 68, tool_use: 65, context: 72, execution: 75 },
      domain_tags: ['general'],
      capabilities: ['structured_output'],
    },
    {
      provider_id: 'openrouter',
      model_id: 'unconfigured-model',
      runtime_model_id: 'unconfigured-model',
      enabled: true,
      confidence: 0.9,
      intelligence_score: 95,
      dimensions: { reasoning: 95, planning: 95, tool_use: 95, context: 95, execution: 95 },
      domain_tags: ['backend', 'typescript'],
      capabilities: ['structured_output', 'tool_calling'],
    },
  ];
}

function makeMockDb(overrides = {}) {
  const calls = [];
  const db = {
    calls,
    async rpc(name, params = {}) {
      calls.push({ kind: 'rpc', name, params });
      if (overrides.rpc) {
        const custom = await overrides.rpc(name, params);
        if (custom !== undefined) return custom;
      }
      if (name === 'atax_intelligence_model_catalog_v2') return makeMockCatalog();
      if (name === 'atax_work_socket_discover_v1') return overrides.sockets || [];
      if (name === 'atax_work_node_query_graph_v1') return { nodes: overrides.nodes || [], metrics: {} };
      if (name === 'atax_work_node_upsert_v1') {
        return { node: { id: params.id_in || params.node_key_in, level: params.level_in, title: params.title_in } };
      }
      if (name === 'atax_work_socket_upsert_v1') return { ok: true };
      if (name === 'atax_agent_hydrate_v1') return { ok: true };
      if (name === 'atax_agent_attach_socket_v1') return { ok: true };
      if (name === 'atax_work_socket_handoff_enqueue_v1') {
        return {
          handoff_id: params.p_handoff?.handoff_id,
          trigger_id: 'trig-1234',
          handoff: params.p_handoff,
          trigger: { trigger_id: 'trig-1234', status: 'queued' },
        };
      }
      if (name === 'atax_work_socket_handoff_status_v1') {
        return {
          handoff: {
            handoff_id: params.p_handoff_id || 'handoff-1',
            root_socket_id: params.p_root_socket_id || 'vision-root',
            target_socket_id: params.p_socket_id || 'vision-root',
            status: 'queued',
          },
          triggers: [{ trigger_id: 'trig-1', status: 'queued', cycle_depth: 0 }],
          trigger_counts: { queued: 1 },
          attached_agents: [{ agent_id: 'agent-1', provider_id: 'google', model_id: 'gemini-2.5-flash', status: 'attached' }],
        };
      }
      return {};
    },
    async request(path) {
      calls.push({ kind: 'request', path });
      if (path.startsWith('atax_inference_capacity')) {
        return overrides.capacity || [];
      }
      return [];
    },
  };
  return db;
}

describe('MCP Agent WorkSocket Handoff Contract & Runtime', () => {
  it('routes all 4 handoff tool names cleanly inside existing ATAX_MODULES and registers them in worker TOOLS', () => {
    assert.equal(ATAX_MODULES.length, 9);
    assert.equal(agentHandoffTools.length, 4);
    assert.equal(CANONICAL_RPC_ALLOWLIST.has('atax_work_socket_handoff_enqueue_v1'), true);
    assert.equal(CANONICAL_RPC_ALLOWLIST.has('atax_work_socket_handoff_status_v1'), true);

    const intelligenceModule = ATAX_MODULES.find((mod) => mod.toolName === 'atax_module_intelligence');
    const workSocketsModule = ATAX_MODULES.find((mod) => mod.toolName === 'atax_module_brains');

    assert.ok(intelligenceModule);
    assert.ok(workSocketsModule);

    for (const tool of intelligenceHandoffTools) {
      assert.ok(
        intelligenceModule.toolPrefixes.some((prefix) => tool.name.startsWith(prefix)),
        `Expected ${tool.name} to match atax_module_intelligence prefixes`,
      );
      assert.ok(TOOLS.some((t) => t.name === tool.name), `Expected ${tool.name} registered in TOOLS`);
      assert.ok(byName.has(tool.name), `Expected ${tool.name} in byName`);
    }

    for (const tool of workSocketHandoffTools) {
      assert.ok(
        workSocketsModule.toolPrefixes.some((prefix) => tool.name.startsWith(prefix)),
        `Expected ${tool.name} to match atax_module_worksockets prefixes`,
      );
      assert.ok(TOOLS.some((t) => t.name === tool.name), `Expected ${tool.name} registered in TOOLS`);
      assert.ok(byName.has(tool.name), `Expected ${tool.name} in byName`);
    }
  });

  it('normalizes available model query filters with safe defaults and bounds', () => {
    const normalized = normalizeAvailableModelsFilter({
      socketType: 'GOAL',
      providerId: 'Google',
      minConfidence: 2.5,
      minFitScore: -1,
      limit: 500,
    });

    assert.equal(normalized.socketType, 'goal');
    assert.equal(normalized.providerId, 'google');
    assert.equal(normalized.minConfidence, 1);
    assert.equal(normalized.minFitScore, 0);
    assert.equal(normalized.includeUnconfigured, false);
    assert.equal(normalized.includeZeroQuota, false);
    assert.equal(normalized.limit, 100);
  });

  it('validates existing-socket and inline-socket handoff requests accurately', () => {
    const existing = normalizeHandoffRequest({
      socketType: 'vision',
      socketId: 'vision-123',
      reason: 'Decompose product roadmap in background',
    });
    assert.equal(existing.ok, true);
    assert.equal(existing.value.targetSource, 'existing_socket');
    assert.equal(existing.value.executionMode, 'immediate_background');
    assert.equal(existing.value.modelSelection.selectionStrategy, 'auto_best_fit');
    assert.equal(existing.value.periodicAttendance.enabled, true);
    assert.equal(existing.value.periodicAttendance.cascadeChildren, true);

    const inline = normalizeHandoffRequest({
      inlineSocket: {
        socketType: 'goal',
        title: 'Implement auth endpoints',
        parentId: 'vision-123',
      },
      modelSelection: {
        providerId: 'groq',
        modelId: 'llama-3.3-70b-versatile',
      },
      executionMode: 'queue_periodic',
      periodicAttendance: {
        maxCycles: 99,
        maxAgents: 20,
        leaseSeconds: 5,
      },
    });
    assert.equal(inline.ok, true);
    assert.equal(inline.value.targetSource, 'inline_socket');
    assert.equal(inline.value.modelSelection.selectionStrategy, 'explicit_model');
    assert.equal(inline.value.periodicAttendance.maxCycles, 10);
    assert.equal(inline.value.periodicAttendance.maxAgents, 5);
    assert.equal(inline.value.periodicAttendance.leaseSeconds, 30);

    const invalidMissingId = normalizeHandoffRequest({ socketType: 'task' });
    assert.equal(invalidMissingId.ok, false);

    const invalidExplicitModel = normalizeHandoffRequest({
      socketType: 'task',
      socketId: 'task-1',
      modelSelection: { selectionStrategy: 'explicit_model', providerId: 'groq' },
    });
    assert.equal(invalidExplicitModel.ok, false);
  });

  it('parses valid structured decomposition JSON and rejects invalid parent-child types safely', () => {
    const fencedVisionJson = [
      'Here is the roadmap decomposition:',
      '```json',
      JSON.stringify({
        summary: 'Broken into 2 execution goals',
        childNodes: [
          { id: 'g-1', title: 'Build API schema', priority: 'high' },
          { id: 'g-2', title: 'Wire background workers', dependencies: ['g-1'] },
        ],
        decompositionFlow: { kind: 'sequence' },
      }),
      '```',
    ].join('\n');

    const parsedVision = parseStructuredDecompositionContract(fencedVisionJson, 'vision');
    assert.equal(parsedVision.ok, true);
    assert.equal(parsedVision.structured, true);
    assert.equal(parsedVision.childNodes.length, 2);
    assert.equal(parsedVision.childNodes[0].socketType, 'goal');
    assert.equal(parsedVision.decompositionFlow.kind, 'sequence');

    const invalidChildType = parseStructuredDecompositionContract(
      {
        summary: 'Bad child type under vision',
        childNodes: [{ title: 'Direct task', socketType: 'task' }],
      },
      'vision',
    );
    assert.equal(invalidChildType.ok, false);
    assert.match(invalidChildType.fallbackReason, /requires child socketType "goal"/);

    const plainProse = parseStructuredDecompositionContract('Completed analysis manually.', 'goal');
    assert.equal(plainProse.ok, false);
    assert.equal(plainProse.structured, false);
    assert.deepEqual(plainProse.childNodes, []);
  });

  it('enforces independent verification flags on handoff receipt envelopes', () => {
    const receipt = buildHandoffReceiptEnvelope({
      handoffId: 'handoff-1',
      triggerId: 'trigger-1',
      socketType: 'vision',
      socketId: 'vision-1',
      executionMode: 'immediate_background',
    });

    assert.equal(receipt.contractVersion, HANDOFF_CONTRACT_VERSION);
    assert.equal(receipt.nonBlocking, true);
    assert.equal(receipt.verification_status, 'pending_independent_verification');
    assert.equal(receipt.self_verification_allowed, false);
    assert.equal(receipt.nextActions.length, 2);
  });

  it('enforces validation errors on invalid service inputs', async () => {
    await assert.rejects(
      () => handoffWorkSocketToAgent({ socketType: 'task' }),
      (err) => err instanceof HandoffValidationError && err.code === 'HANDOFF_VALIDATION_ERROR',
    );

    await assert.rejects(
      () => getWorkSocketAgentStatus({}),
      (err) => err instanceof HandoffValidationError && err.code === 'HANDOFF_VALIDATION_ERROR',
    );

    await assert.rejects(
      () => attendPeriodicWorkSockets({ mode: 'invalid_mode' }),
      (err) => err instanceof HandoffValidationError && err.code === 'HANDOFF_VALIDATION_ERROR',
    );
  });

  it('atax_intelligence_models_available excludes unconfigured providers and zero-quota accounts by default', async () => {
    const db = makeMockDb({
      capacity: [
        { provider_id: 'groq', account_alias: 'PRIMARY', model_id: 'llama-3.3-70b-versatile', observed_remaining_calls: 0, enabled: true },
        { provider_id: 'google', account_alias: 'MAIN', model_id: 'gemini-2.5-flash', observed_remaining_calls: 42, enabled: true },
      ],
    });
    const env = {
      AI_KEY_groq__PRIMARY: 'gsk_test_token_1234567890',
      AI_KEY_google__MAIN: 'AIza_test_token_1234567890',
    };

    const res = await listAvailableModelsForSocket({}, { db, env });
    assert.equal(res.contractVersion, HANDOFF_CONTRACT_VERSION);
    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0].providerId, 'google');
    assert.equal(res.candidates[0].modelId, 'gemini-2.5-flash');
    assert.equal(res.candidates[0].accountAlias, 'MAIN');
    assert.equal(res.candidates[0].quotaRemaining, 42);
    assert.equal(res.candidates[0].runnable, true);

    // With includeZeroQuota=true, exhausted groq account is surfaced
    const withZero = await listAvailableModelsForSocket({ includeZeroQuota: true }, { db, env });
    assert.equal(withZero.candidates.some((c) => c.providerId === 'groq' && c.quotaRemaining === 0), true);
    assert.equal(withZero.candidates.some((c) => c.providerId === 'openrouter'), false);
  });

  it('atax_intelligence_models_available ranks candidates using socket intelligence requirement fit', async () => {
    const db = makeMockDb({
      sockets: [
        {
          socket_type: 'vision',
          socket_id: 'vision-arch-1',
          intelligence_requirement: {
            minimum: 85,
            dimensions: { reasoning: 90, planning: 92, tool_use: 85, context: 90, execution: 85 },
            domainTags: ['backend', 'typescript', 'planning'],
            requiredCapabilities: ['structured_output', 'tool_calling'],
          },
        },
      ],
      capacity: [
        { provider_id: 'groq', account_alias: 'PRIMARY', model_id: 'llama-3.3-70b-versatile', observed_remaining_calls: 50, enabled: true },
        { provider_id: 'google', account_alias: 'MAIN', model_id: 'gemini-2.5-flash', observed_remaining_calls: 50, enabled: true },
        { provider_id: 'cerebras', account_alias: 'FAST', model_id: 'llama3.1-8b', observed_remaining_calls: 50, enabled: true },
      ],
    });
    const env = {
      AI_KEY_groq__PRIMARY: 'gsk_test_token_1234567890',
      AI_KEY_google__MAIN: 'AIza_test_token_1234567890',
      AI_KEY_cerebras__FAST: 'csk_test_token_1234567890',
    };

    const res = await listAvailableModelsForSocket(
      { socketType: 'vision', socketId: 'vision-arch-1' },
      { db, env },
    );
    assert.equal(res.summary.socketRequirementApplied, true);
    assert.equal(res.candidates[0].providerId, 'google');
    assert.equal(res.candidates[0].modelId, 'gemini-2.5-flash');
    assert.equal(res.candidates[0].eligible, true);
    assert.ok(res.candidates[0].fitScore >= 0.95);
  });

  it('atax_work_socket_agent_handoff upserts inlineSocket atomically and schedules immediate execution via ctx.waitUntil', async () => {
    const db = makeMockDb({
      capacity: [
        { provider_id: 'google', account_alias: 'MAIN', model_id: 'gemini-2.5-flash', observed_remaining_calls: 25, enabled: true },
      ],
    });
    const waitUntilPromises = [];
    const executedPayloads = [];
    const env = {
      AI_KEY_google__MAIN: 'AIza_test_token_1234567890',
      __handoffExecuteImmediate: async (payload) => {
        executedPayloads.push(payload);
        return { ok: true };
      },
    };
    const executionCtx = {
      waitUntil: (promise) => waitUntilPromises.push(promise),
    };

    const receipt = await handoffWorkSocketToAgent(
      {
        inlineSocket: {
          socketType: 'vision',
          socketId: 'vision-inline-1',
          title: 'Launch active Second Brain',
          description: 'Decompose into goals',
        },
        executionMode: 'immediate_background',
        reason: 'Delegate vision planning to background agent',
      },
      { db, env, principal: { id: 'owner-1' }, executionCtx },
    );

    assert.equal(receipt.socketType, 'vision');
    assert.equal(receipt.socketId, 'vision-inline-1');
    assert.equal(receipt.dispatchState, 'scheduled_background');
    assert.equal(receipt.nonBlocking, true);
    assert.equal(receipt.verification_status, 'pending_independent_verification');
    assert.equal(receipt.self_verification_allowed, false);
    assert.equal(receipt.selectedModel.providerId, 'google');
    assert.equal(receipt.triggerId, 'trig-1234');
    assert.equal(waitUntilPromises.length, 1);

    // Verify inlineSocket upserted node + socket + handoff enqueue RPC
    const rpcNames = db.calls.filter((c) => c.kind === 'rpc').map((c) => c.name);
    assert.ok(rpcNames.includes('atax_work_node_upsert_v1'));
    assert.ok(rpcNames.includes('atax_work_socket_upsert_v1'));
    assert.ok(rpcNames.includes('atax_work_socket_handoff_enqueue_v1'));

    await Promise.all(waitUntilPromises);
    assert.equal(executedPayloads.length, 1);
    assert.equal(executedPayloads[0].socketId, 'vision-inline-1');
  });

  it('atax_work_socket_agent_handoff returns immediately without awaiting LLM inference completion', async () => {
    const db = makeMockDb({
      nodes: [{ id: 'goal-async-1', level: 'goal', title: 'Async Goal', status: 'ready' }],
      capacity: [
        { provider_id: 'google', account_alias: 'MAIN', model_id: 'gemini-2.5-flash', observed_remaining_calls: 25, enabled: true },
      ],
    });

    let resolveSlowInference;
    let inferenceFinished = false;
    const slowInferencePromise = new Promise((resolve) => {
      resolveSlowInference = resolve;
    });
    const waitUntilPromises = [];
    const env = {
      AI_KEY_google__MAIN: 'AIza_test_token_1234567890',
      __handoffExecuteImmediate: async () => {
        await slowInferencePromise;
        inferenceFinished = true;
      },
    };
    const executionCtx = { waitUntil: (p) => waitUntilPromises.push(p) };

    const receipt = await handoffWorkSocketToAgent(
      { socketType: 'goal', socketId: 'goal-async-1', executionMode: 'immediate_background' },
      { db, env, executionCtx },
    );

    // Receipt returned BEFORE slow inference finished!
    assert.equal(receipt.dispatchState, 'scheduled_background');
    assert.equal(inferenceFinished, false);
    assert.equal(waitUntilPromises.length, 1);

    resolveSlowInference();
    await Promise.all(waitUntilPromises);
    assert.equal(inferenceFinished, true);
  });

  it('atax_work_socket_agent_status aggregates handoff trigger state, attached agent info, and subtree children', async () => {
    const db = makeMockDb({
      nodes: [
        { id: 'vision-root', level: 'vision', title: 'Root Vision', status: 'completed', result: { verification_status: 'pending_independent_verification' } },
        { id: 'goal-1', level: 'goal', parentId: 'vision-root', title: 'Goal 1', status: 'ready' },
        { id: 'goal-2', level: 'goal', parentId: 'vision-root', title: 'Goal 2', status: 'completed', result: { verification_status: 'pending_independent_verification' } },
      ],
    });

    const status = await getWorkSocketAgentStatus(
      { handoffId: 'handoff-1', rootSocketId: 'vision-root' },
      { db, env: {} },
    );

    assert.equal(status.contractVersion, HANDOFF_CONTRACT_VERSION);
    assert.equal(status.handoffId, 'handoff-1');
    assert.equal(status.rootSocketId, 'vision-root');
    assert.equal(status.triggers.length, 1);
    assert.equal(status.attachedAgents.length, 1);
    assert.equal(status.childCount, 2);
    assert.deepEqual(status.childCountsByState, { ready: 1, completed: 1 });
    assert.equal(status.verificationStatus, 'pending_independent_verification');
    assert.equal(status.self_verification_allowed, false);
  });

  it('atax_work_socket_periodic_attend supports dry_run preview, enqueue_triggers, and immediate_waituntil subtree execution', async () => {
    const db = makeMockDb({
      nodes: [
        { id: 'vision-root', level: 'vision', title: 'Root', status: 'completed' },
        { id: 'goal-1', level: 'goal', parentId: 'vision-root', title: 'Goal 1', status: 'ready' },
        { id: 'task-1', level: 'task', parentId: 'goal-1', title: 'Task 1', status: 'ready' },
      ],
    });

    // 1. dry_run preview
    const preview = await attendPeriodicWorkSockets(
      { rootSocketType: 'vision', rootSocketId: 'vision-root', mode: 'dry_run' },
      { db, env: {} },
    );
    assert.equal(preview.mode, 'dry_run');
    assert.equal(preview.readySocketCount, 2);
    assert.equal(preview.dispatched, false);
    assert.equal(preview.enqueuedTriggers, 0);

    // 2. enqueue_triggers
    const enqueued = await attendPeriodicWorkSockets(
      { rootSocketType: 'vision', rootSocketId: 'vision-root', mode: 'enqueue_triggers', maxAgents: 2, maxCyclesPerAgent: 2 },
      { db, env: {} },
    );
    assert.equal(enqueued.mode, 'enqueue_triggers');
    assert.equal(enqueued.enqueuedTriggers, 2);
    assert.equal(enqueued.dispatched, true);

    // 3. immediate_waituntil
    const waitUntilPromises = [];
    const periodicCalls = [];
    const immediate = await attendPeriodicWorkSockets(
      { rootSocketType: 'vision', rootSocketId: 'vision-root', mode: 'immediate_waituntil', maxAgents: 2, maxCyclesPerAgent: 3 },
      {
        db,
        env: {
          __handoffPeriodicAttend: async (opts) => {
            periodicCalls.push(opts);
            return { ok: true };
          },
        },
        executionCtx: { waitUntil: (p) => waitUntilPromises.push(p) },
      },
    );
    assert.equal(immediate.mode, 'immediate_waituntil');
    assert.equal(immediate.dispatchState, 'scheduled_waituntil');
    assert.equal(immediate.nonBlocking, true);
    assert.equal(waitUntilPromises.length, 1);
    await Promise.all(waitUntilPromises);
    assert.equal(periodicCalls.length, 1);
    assert.equal(periodicCalls[0].rootSocketId, 'vision-root');
  });

  it('createHandler forwards Cloudflare ExecutionContext through /mcp to handoff tools', async () => {
    const waitUntilPromises = [];
    const periodicCalls = [];
    const db = makeMockDb({
      nodes: [
        { id: 'vision-ctx-1', level: 'vision', title: 'Ctx Root', status: 'completed' },
        { id: 'goal-ctx-1', level: 'goal', parentId: 'vision-ctx-1', title: 'Ctx Goal', status: 'ready' },
      ],
    });
    const token = 'test-owner-token-handoff';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const tokenSha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const sessionBindings = new Map();
    const wrappedDb = {
      ...db,
      rpc: async (name, params = {}) => {
        if (name === 'atax_working_brain_session_select_v1') {
          const rec = { principal_id: params.principal_id_in, session_id: params.session_id_in, working_brain_id: params.working_brain_id_in, selected_at: params.selected_at_in || new Date().toISOString() };
          sessionBindings.set(`${params.principal_id_in}::${params.session_id_in}`, rec);
          return rec;
        }
        if (name === 'atax_working_brain_session_get_v1') {
          return sessionBindings.get(`${params.principal_id_in}::${params.session_id_in}`) || null;
        }
        return db.rpc(name, params);
      },
    };
    const testEnv = {
      __ledgerDb: wrappedDb,
      MCP_SHARED_TOKEN_SHA256: tokenSha256,
      MCP_SHARED_SCOPES: 'atax:read atax:write',
      MCP_TOOL_SURFACE: 'modules',
      MCP_ALLOWED_ORIGINS: '*',
    };
    const handler = createHandler(
      async () => new Response('{}', { status: 200 }),
      async () => testEnv,
    );
    await ensureTestWorkingBrainSession(handler, testEnv, { token, sessionId: 'handoff-test-session', workspaceName: 'Handoff Test Workspace' });
    const req = new Request('https://atax.test/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'Mcp-Session-Id': 'handoff-test-session',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 77,
        method: 'tools/call',
        params: {
          name: 'atax_module_brains',
          arguments: {
            operation: 'atax_work_socket_periodic_attend',
            input: {
              rootSocketType: 'vision',
              rootSocketId: 'vision-ctx-1',
              mode: 'immediate_waituntil',
              maxAgents: 1,
            },
          },
        },
      }),
    });
    const executionCtx = { waitUntil: (promise) => waitUntilPromises.push(promise) };
    const response = await handler(
      req,
      {
        __handoffPeriodicAttend: async (opts) => {
          periodicCalls.push(opts);
          return { ok: true };
        },
      },
      executionCtx,
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.error, undefined);
    const envelope = body.result?.structuredContent || JSON.parse(body.result?.content?.[0]?.text || '{}');
    const payload = envelope.result || envelope;
    assert.equal(payload.dispatchState, 'scheduled_waituntil');
    assert.equal(payload.nonBlocking, true);
    assert.equal(waitUntilPromises.length, 1);
    await Promise.all(waitUntilPromises);
    assert.equal(periodicCalls.length, 1);
    assert.equal(periodicCalls[0].rootSocketId, 'vision-ctx-1');
  });
});
