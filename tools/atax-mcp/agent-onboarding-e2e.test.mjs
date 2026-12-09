import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { createHandler } from './worker.mjs';
import { openLedger } from './data-api-ledger.mjs';
import { domainSpaceTools } from './domain-space-tools.mjs';
import { addStickyNote, addCustomEdge, createWorkflow, addWorkflowCapabilityNode, listBrains } from './visual-store.mjs';
import { buildEvalFixtureSubstrate, runSemanticEvaluationSuite, CONTEXT_CATEGORIES_14 } from './semantic-eval-harness.mjs';

const TEST_TOKEN = 'e2e-agent-onboarding-token-123456';
const BASE_ENV = {
  ATAX_SUPABASE_URL: 'https://e2etest.supabase.co',
  ATAX_SUPABASE_SECRET_KEY: 'sb_secret_e2e_key_1234567890abcdef',
  MCP_SHARED_TOKEN_SHA256: createHash('sha256').update(TEST_TOKEN).digest('hex'),
  MCP_SHARED_SUBJECT: 'external-chatgpt-agent',
  MCP_SHARED_SCOPES: 'atax:read atax:write atax:verify',
};

function makeMockFetcher(fixture) {
  return async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/rpc/atax_work_socket_discover_v1')) {
      return Response.json([
        {
          socket_type: 'task',
          socket_id: 'task-fmrl-cs-1',
          status: 'ready',
          intelligence_requirement: { minimum: 75 },
          metadata: { title: 'Implement GitHub Codespaces lifecycle and repository transport for FMRL', systemKey: 'fmrl', priority: 'high' },
          updated_at: '2026-12-08T12:00:00Z',
        },
      ]);
    }
    if (u.includes('/rpc/atax_work_node_query_graph_v1')) {
      const nodes = [...fixture.visions, ...fixture.goals, ...fixture.tasks];
      return Response.json({
        nodes,
        ready_sockets: fixture.tasks.filter((t) => t.status === 'ready'),
        metrics: {
          total_nodes: nodes.length,
          visions: fixture.visions.length,
          goals: fixture.goals.length,
          tasks: fixture.tasks.length,
          ready_sockets_count: fixture.tasks.filter((t) => t.status === 'ready').length,
        },
      });
    }
    if (u.includes('/rpc/atax_mcp_capabilities_search_v1')) {
      return Response.json(fixture.capabilities);
    }
    if (u.includes('/rpc/atax_mcp_skills_search_v1')) {
      return Response.json([]);
    }
    if (u.includes('/rest/v1/skills?') || u.includes('/rpc/atax_mcp_skills_catalog_v1')) {
      return Response.json([
        { id: 'sk-1', slug: 'persistent-multi-agent-execution', name: 'Persistent Multi-Agent Execution', description: 'Canonical ATAX agent loop', status: 'active' },
      ]);
    }
    if (u.includes('/rpc/atax_mcp_workflows_list_v1')) {
      return Response.json([]);
    }
    if (u.includes('/storage/v1/bucket/atax-theme-packs')) {
      // Simulate real Supabase Storage HTTP 400 when bucket does not exist
      return new Response(JSON.stringify({ statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.includes('/rpc/atax_intelligence_model_catalog_v2')) {
      return Response.json([{ model_id: 'gpt-5', provider_id: 'openai', intelligence_score: 95, enabled: true }]);
    }
    return Response.json({});
  };
}

async function callMcp(handler, env, toolName, args) {
  const req = new Request('https://atax-mcp.example.com/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TEST_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    }),
  });
  const res = await handler(req, env);
  assert.equal(res.status, 200);
  const json = await res.json();
  return json.result;
}

const fixture = buildEvalFixtureSubstrate();
for (const note of fixture.stickyNotes) {
  addStickyNote({
    id: note.id,
    scopeKey: note.scopeKey,
    noteType: note.noteType,
    title: note.title,
    text: note.text,
    domainTags: note.domainTags,
    salience: note.salience,
    globalRule: note.globalRule,
  });
}
for (const edge of fixture.customEdges) {
  addCustomEdge(edge);
}

test('Scenario A & B: WorkSocket discovery + progressive hydration onboarding on unfamiliar FMRL system', async () => {
  const mockFetcher = makeMockFetcher(fixture);
  const handler = createHandler(mockFetcher, async (env) => ({ ...env, __ledgerDb: await openLedger(env, mockFetcher) }));

  // A: WorkSocket discovery succeeds and filters FMRL work while excluding blocked tasks
  const discRes = await callMcp(handler, BASE_ENV, 'atax_module_worksockets', {
    operation: 'atax_work_socket_discover',
    input: { systemKey: 'fmrl', readyOnly: true, limit: 10 },
  });
  assert.equal(discRes.isError, undefined);
  const disc = JSON.parse(discRes.content[0].text);
  assert.equal(disc.total, 1);
  assert.equal(disc.sockets[0].id, 'task-fmrl-cs-1');
  assert.equal(disc.sockets[0].claimable, true);

  // B: Progressive hydration stages (orientation -> task_hydration -> execution_hydration -> refresh)
  for (const stage of ['orientation', 'task_hydration', 'execution_hydration', 'refresh']) {
    const packRes = await callMcp(handler, BASE_ENV, 'atax_module_visions', {
      operation: 'atax_domain_space_context_pack',
      input: {
        query: 'Onboard onto FMRL workspace pool lifecycle and runtime provisioning',
        hydration_stage: stage,
        max_budget_chars: 12000,
      },
    });
    assert.equal(packRes.isError, undefined);
    const pack = JSON.parse(packRes.content[0].text);
    assert.equal(pack.hydrationStage, stage);
    assert.ok(pack.applicableRules.length >= 1, `Stage ${stage} must surface applicable rules`);
    assert.ok(pack.systems.some((s) => s.systemKey === 'fmrl'));
  }
});

test('Scenario C, D & E: 8-domain semantic retrieval benchmark, Brain selection, and 14-category completeness with provenance', async () => {
  const mockFetcher = makeMockFetcher(fixture);
  const db = await openLedger(BASE_ENV, mockFetcher);
  const ctxPackTool = domainSpaceTools.find((t) => t.name === 'atax_domain_space_context_pack');

  // C: Evaluation benchmark thresholds
  const evalResult = await runSemanticEvaluationSuite((args) => ctxPackTool.invoke(args, db, { id: 'eval' }, {}));
  assert.ok(evalResult.summary.precisionAt5 >= 0.8, `Expected P@5 >= 0.80, got ${evalResult.summary.precisionAt5}`);
  assert.ok(evalResult.summary.totalRecall >= 0.85, `Expected TotalRecall >= 0.85, got ${evalResult.summary.totalRecall}`);
  assert.ok(evalResult.summary.mrr >= 0.95, `Expected MRR >= 0.95, got ${evalResult.summary.mrr}`);
  assert.ok(evalResult.summary.ndcgAt5 >= 0.85, `Expected nDCG@5 >= 0.85, got ${evalResult.summary.ndcgAt5}`);
  assert.equal(evalResult.summary.contextCompleteness, 1, 'All 14 context categories must be accounted for');
  assert.equal(evalResult.summary.provenanceCoverage, 1, '100% provenance coverage required');
  for (const c of evalResult.perCase) {
    assert.ok(c.applicableRulesCount >= 1, `Case ${c.id} returned 0 applicable rules`);
  }

  // D & E: Brain selection rationale + 14 categories + compression preserves rules
  const pack = await ctxPackTool.invoke({
    query: 'Implement Codespaces support in FMRL',
    max_budget_chars: 2000,
  }, db, { id: 'eval' }, {});
  for (const cat of CONTEXT_CATEGORIES_14) {
    assert.ok(pack.contextCompleteness[cat], `Missing completeness status for ${cat}`);
  }
  assert.ok(pack.applicableRules.length >= 1);
  if (listBrains().length > 0) {
    assert.ok(pack.brains.length >= 1);
    assert.ok(typeof pack.brains[0].selectionRationale === 'string' && pack.brains[0].selectionRationale.length > 0);
  }
});

test('Scenario F: Workflow discovery & execution guidance exposes readiness warnings and full execution contract', async () => {
  const wf = createWorkflow({ name: 'Release Pipeline Check', description: 'Verify release', status: 'draft' });
  addWorkflowCapabilityNode({ workflowId: wf.id, capabilityId: 'cap-cloudflare-deploy', label: 'Deploy Worker' });

  const mockFetcher = makeMockFetcher(fixture);
  const handler = createHandler(mockFetcher, async (env) => ({ ...env, __ledgerDb: await openLedger(env, mockFetcher) }));
  const res = await callMcp(handler, BASE_ENV, 'atax_module_workflows', {
    operation: 'atax_workflow_get',
    input: { id: wf.id },
  });
  assert.equal(res.isError, undefined);
  const body = JSON.parse(res.content[0].text);
  assert.equal(body.executionGuidance.readinessStatus, 'draft_incomplete');
  assert.ok(body.executionGuidance.readinessWarnings.length >= 1);
  assert.ok(body.executionGuidance.executionSteps.length >= 1);
  assert.ok(body.executionGuidance.failureHandling.strategy === 'fail_closed');
  assert.ok(body.executionGuidance.verificationRequirements.length >= 1);
  assert.ok(body.executionGuidance.persistenceRequirements.length >= 1);
});

test('Scenario G: Agent continuity — persisted memory is recalled in subsequent context pack', async () => {
  const mockFetcher = makeMockFetcher(fixture);
  const handler = createHandler(mockFetcher, async (env) => ({ ...env, __ledgerDb: await openLedger(env, mockFetcher) }));

  const remRes = await callMcp(handler, BASE_ENV, 'atax_module_visions', {
    operation: 'atax_domain_space_memory_store',
    input: {
      name: 'FMRL Codespaces Warm Pool Continuity Note',
      text: 'Warm Codespaces containers reuse prebuilt devcontainer layers to cut provisioning latency under 15s.',
      domain_tags: ['fmrl', 'codespaces', 'devcontainer', 'latency'],
      note_type: 'memory',
    },
  });
  assert.equal(remRes.isError, undefined);

  const packRes = await callMcp(handler, BASE_ENV, 'atax_module_visions', {
    operation: 'atax_domain_space_context_pack',
    input: { query: 'FMRL Codespaces devcontainer warm pool latency' },
  });
  const pack = JSON.parse(packRes.content[0].text);
  assert.ok(
    pack.memories.some((m) => String(m.title || '').includes('FMRL Codespaces Warm Pool Continuity Note')),
    'Newly remembered continuity note must be recalled',
  );
});

test('Scenario H: Module state providers return deterministic non-null revisions and handle missing theme bucket + empty skills query', async () => {
  const mockFetcher = makeMockFetcher(fixture);
  const handler = createHandler(mockFetcher, async (env) => ({ ...env, __ledgerDb: await openLedger(env, mockFetcher) }));

  for (const modTool of [
    'atax_module_worksockets',
    'atax_module_workers',
    'atax_module_skills',
    'atax_module_workflows',
    'atax_module_intelligence',
    'atax_module_visions',
    'atax_module_settings',
  ]) {
    const res1 = await callMcp(handler, BASE_ENV, modTool, { operation: 'state.get' });
    assert.equal(res1.isError, undefined, `${modTool} state.get failed`);
    const s1 = JSON.parse(res1.content[0].text);
    assert.ok(s1.status === 'ready' || s1.status === 'partial', `${modTool} status was ${s1.status}`);
    assert.match(String(s1.revision || ''), /^rev-[0-9a-f]{16}$/, `${modTool} must return deterministic revision`);

    // Verify skills catalog fallback works for query "atax"
    if (modTool === 'atax_module_skills') {
      assert.equal(s1.data.atax_skills_search.status, 'available');
    }
    // Verify workers state.get is ready (no missing workspaceId/providerId errors)
    if (modTool === 'atax_module_workers') {
      assert.equal(s1.status, 'ready');
    }
    // Verify settings theme packs handles HTTP 400 Bucket not found cleanly
    if (modTool === 'atax_module_settings') {
      assert.equal(s1.data.atax_theme_packs_list.status, 'available');
      assert.equal(s1.data.atax_theme_packs_list.data.count, 0);
    }
  }
});

test('Scenario I: Security invariants — unknown op rejected, scope enforced, no-spawn enforced', async () => {
  const mockFetcher = makeMockFetcher(fixture);
  const readOnlyEnv = { ...BASE_ENV, MCP_SHARED_SCOPES: 'atax:read' };
  const handler = createHandler(mockFetcher, async (env) => ({ ...env, __ledgerDb: await openLedger(env, mockFetcher) }));

  // Unknown operation rejected
  const unk = await callMcp(handler, BASE_ENV, 'atax_module_worksockets', { operation: 'atax_nonexistent_op' });
  assert.equal(unk.isError, true);

  // Write operation rejected for read-only principal
  const denied = await callMcp(handler, readOnlyEnv, 'atax_module_visions', {
    operation: 'atax_upsert_node',
    input: { level: 'task', title: 'Should fail' },
  });
  assert.equal(denied.isError, true);

  // No-spawn invariant: autoDecompose: true rejected
  const noSpawn = await callMcp(handler, BASE_ENV, 'atax_module_visions', {
    operation: 'atax_upsert_node',
    input: { level: 'vision', title: 'No spawn test', autoDecompose: true },
  });
  assert.equal(noSpawn.isError, true);
  assert.match(noSpawn.content[0].text, /does not spawn or schedule agents/i);
});
