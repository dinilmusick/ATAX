import test from 'node:test';
import assert from 'node:assert/strict';
import { routeRpc, TOOLS } from './worker.mjs';
import {
  buildActionMatchedCortexContext,
  createBrain,
  addCustomDomainNode,
  addStickyNote,
  mountBrainIntoWorking,
  resetVisualState,
} from './visual-store.mjs';
import { buildCortexContextPush, buildPreemptiveGuidance } from './preemptive-guidance.mjs';

function harness() {
  const calls = [];
  const db = {
    async rpc(name, args) {
      calls.push({ name, args });
      if (name === 'atax_work_node_query_graph_v1') {
        return {
          nodes: [],
          ready_sockets: [],
          metrics: { total_nodes: 0, visions: 0, goals: 0, tasks: 0, ready_sockets_count: 0, decomposing_count: 0, in_progress_count: 0, completed_count: 0, overall_progress: 0 },
        };
      }
      return { ok: true };
    },
    async request() { return []; },
    async skills() { return []; },
    async skill() { return {}; },
  };
  const principal = {
    id: 'owner',
    authMethod: 'jwt',
    scopes: new Set(['atax:read', 'atax:write', 'atax:verify', 'atax:github:read', 'atax:github:create', 'atax:fmrl:execute']),
  };
  const env = {
    __ledgerDb: db,
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner',
    MCP_AUTH_OWNER_SCOPES: 'atax:read atax:write atax:verify atax:github:read atax:github:create atax:fmrl:execute',
    MCP_TOOL_SURFACE: 'legacy',
  };
  return { db, calls, principal, env };
}

test('initialize advertises concise mandatory Multi-Brain hydration and progressive disclosure', async () => {
  const h = harness();
  const response = await routeRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, h.principal, h.env, fetch);
  assert.match(response.result.instructions, /FIRST CONTACT/i);
  assert.match(response.result.instructions, /Working Brain/i);
  assert.match(response.result.instructions, /atax_domain_space_wake/i);
  assert.match(response.result.instructions, /atax_domain_space_context_pack/i);
  assert.match(response.result.instructions, /progressive disclosure/i);
  assert.doesNotMatch(response.result.instructions, /Atax internal agents/);
});

test('intro documentation is available as an explicit tool and wrapped with _guidance', async () => {
  const h = harness();
  assert.ok(TOOLS.some((t) => t.name === 'atax_intro_documentation'));
  const response = await routeRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'atax_intro_documentation', arguments: {} } }, h.principal, h.env, fetch);
  const parsed = JSON.parse(response.result.content[0].text);
  assert.equal(parsed.title, 'ATAX agent orientation');
  assert.equal(parsed.version, 4);
  assert.ok(parsed.firstContact.some((step) => step.includes('Inspect available Working Brains')));
  assert.ok(parsed.brainDesign.length >= 4);
  assert.ok(parsed.progressiveDisclosure.currentGuidance.includes('atax://guidance/preemptive'));
  assert.ok(parsed._guidance);
  assert.ok(Array.isArray(parsed._guidance.recommendedNextCalls));
});

test('tool calls return dynamic _guidance reflecting live graph state', async () => {
  const h = harness();
  const response = await routeRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'atax_query_graph', arguments: {} } }, h.principal, h.env, fetch);
  assert.equal(response.result.structuredContent._guidance.modality, 'graph_observation');
  assert.equal(h.calls.filter((x) => x.name === 'atax_work_node_query_graph_v1').length, 1);
});

test('intro and guidance resources are discoverable', async () => {
  const h = harness();
  const list = await routeRpc({ jsonrpc: '2.0', id: 5, method: 'resources/list', params: {} }, h.principal, h.env, fetch);
  assert.ok(list.result.resources.some((r) => r.uri === 'atax://documentation/intro'));
  assert.ok(list.result.resources.some((r) => r.uri === 'atax://guidance/preemptive'));
});

test('non-vision MCP tool calls return action-matched _cortex, action-aware _guidance, and materialize preemptive guidance via waitUntil', async () => {
  resetVisualState('all');
  const cfBrain = createBrain({
    name: 'Cloud Deployment Platforms',
    description: 'Cloudflare Workers Free-plan limits and deployment rules',
    tags: ['cloudflare', 'workers', 'deployment', 'subrequests'],
    isGuardrail: true,
  });
  addStickyNote({
    scopeKey: cfBrain.scopeKey,
    name: 'Cloudflare Workers R1-R10',
    noteType: 'guardrail',
    text: 'Stay under 10ms CPU and 50 subrequests on Free plan.',
    rules: ['R1: Max 50 subrequests per invocation', 'R2: Max 10ms CPU time'],
    domainTags: ['cloudflare', 'workers', 'deployment'],
  });
  addStickyNote({
    scopeKey: cfBrain.scopeKey,
    name: 'Cloudflare Preview Architecture',
    noteType: 'context',
    text: 'Use wrangler deploy --dry-run to validate bundle before PR.',
    domainTags: ['cloudflare', 'workers', 'wrangler'],
  });
  addCustomDomainNode({
    scopeKey: cfBrain.scopeKey,
    domainKind: 'vision',
    title: 'Cloudflare Workers Runtime Hardening',
    domainTags: ['cloudflare', 'workers'],
  });

  const h = harness();
  h.env.MCP_TOOL_SURFACE = 'modules';
  h.db.skills = async () => [{ slug: 'cloudflare-workers-guide', name: 'Cloudflare Workers Guide' }];
  const waitUntilPromises = [];
  const execCtx = { waitUntil: (p) => waitUntilPromises.push(p) };

  const response = await routeRpc(
    {
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: {
        name: 'atax_module_skills',
        arguments: { operation: 'atax_skills_search', input: { query: 'cloudflare workers' } },
      },
    },
    h.principal,
    h.env,
    fetch,
    execCtx,
  );

  await Promise.all(waitUntilPromises);

  const sc = response.result.structuredContent;
  assert.equal(sc._cortex.contextMode, 'action_matched');
  assert.ok(sc._cortex.workingBrain.activeRuleSets.length >= 1, 'Non-vision tool must surface action-matched activeRuleSets');
  assert.ok(sc._cortex.workingBrain.activeMemories.length >= 1, 'Non-vision tool must surface action-matched activeMemories');
  assert.ok(sc._cortex.workingBrain.activeVisions.length >= 1, 'Non-vision tool must surface action-matched activeVisions');
  assert.ok(sc._cortex.workingBrain.activeRuleSets[0].relevanceScore > 0);
  assert.ok(Array.isArray(sc._cortex.brainActions) && sc._cortex.brainActions.length >= 1);
  assert.ok(sc._cortex.brainActions.some((a) => a.action === 'store_discovery'), 'High-resonance Brain must trigger store_discovery nudge');

  // Action-aware _guidance must NOT fall back to generic atax_query_graph
  assert.equal(sc._guidance.modality, 'capability_execution');
  assert.equal(sc._guidance.recommendedNextCalls[0].tool, 'atax_skill_get');
  assert.equal(sc._guidance.recommendedNextCalls[0].argumentsHint.slug, 'cloudflare-workers-guide');
  assert.ok(Array.isArray(sc._guidance.memoryPrompts) && sc._guidance.memoryPrompts.length >= 1);

  // waitUntil must have materialized atax_mcp_preemptive_guidance_update_v1 on success
  assert.ok(waitUntilPromises.length >= 1, 'ctx.waitUntil must be used for non-blocking guidance materialization');
  assert.ok(
    h.calls.some((c) => c.name === 'atax_mcp_preemptive_guidance_update_v1' && c.args.tool_name_in === 'atax_skills_search'),
    'atax_mcp_preemptive_guidance_update_v1 must be called on meaningful successful tool calls',
  );
});

test('proactive brainActions emit record_failure on errors, create_topic_brain on novel topics, and consolidate on >=3 working items', async () => {
  resetVisualState('all');

  // 1. Failure nudge
  const failGuidance = buildPreemptiveGuidance('atax_github_file_put', { repository: 'dinilmusick/ATAX' }, { ok: false, status_code: 422, error: 'Validation failed' }, {}, {});
  assert.equal(failGuidance.modality, 'error_recovery_and_memory');
  assert.equal(failGuidance.recommendedNextCalls[0].tool, 'atax_domain_space_record_failure');
  assert.equal(failGuidance.recommendedNextCalls[0].argumentsHint.status_code, 422);

  const failCortex = buildCortexContextPush(
    'atax_github_file_put',
    { repository: 'dinilmusick/ATAX' },
    { workingBrain: { id: 'wb-1', name: 'WB', scopeKey: 'visions:wb-1', mounts: [] }, brains: [], actionMatchedContext: { signalTokens: ['github', 'file'] } },
    { ok: false, status_code: 422, error: 'Validation failed' },
  );
  assert.equal(failCortex.brainActions[0].action, 'record_failure');
  assert.equal(failCortex.brainActions[0].suggestedCall.operation, 'atax_domain_space_record_failure');

  // 2. Novel topic nudge (zero Brain resonance)
  const novelCortex = buildCortexContextPush(
    'atax_supabase_sql_query',
    { query: 'quantum photonics telemetry' },
    {
      workingBrain: { id: 'wb-1', name: 'WB', scopeKey: 'visions:wb-1', mounts: [] },
      brains: [],
      actionMatchedContext: { signalTokens: ['quantum', 'photonics', 'telemetry'], topResonantBrain: null, unpromotedWorkingCount: { notes: 0, visions: 0, total: 0 } },
    },
    { rows: [] },
  );
  assert.ok(novelCortex.brainActions.some((a) => a.action === 'create_topic_brain'));

  // 3. Working Brain >= 3 unpromoted items -> consolidate/promote nudge
  const b = createBrain({ name: 'Backend Architecture', tags: ['backend', 'api'] });
  mountBrainIntoWorking({ brainId: b.id, op: 'add', weight: 1.0 });
  const wbActionCtxBefore = buildActionMatchedCortexContext({ toolName: 'atax_skills_search', args: { query: 'backend' } });
  const wbScope = `visions:working:${wbActionCtxBefore.workingBrainId}`;
  addStickyNote({ scopeKey: wbScope, name: 'Note 1', text: 'Discovery 1', domainTags: ['backend'] });
  addStickyNote({ scopeKey: wbScope, name: 'Note 2', text: 'Discovery 2', domainTags: ['backend'] });
  addStickyNote({ scopeKey: wbScope, name: 'Note 3', text: 'Discovery 3', domainTags: ['backend'] });
  const wbActionCtx = buildActionMatchedCortexContext({ toolName: 'atax_skills_search', args: { query: 'backend' } });
  assert.ok(wbActionCtx.unpromotedWorkingCount.total >= 3);

  const consolidateCortex = buildCortexContextPush(
    'atax_skills_search',
    { query: 'backend' },
    {
      workingBrain: { id: wbActionCtx.workingBrainId, name: 'Working Brain', scopeKey: wbScope, mounts: [{ brainId: b.id, name: b.name, op: 'add', weight: 1.0 }] },
      brains: [b],
      actionMatchedContext: wbActionCtx,
    },
    { value: [] },
  );
  assert.ok(consolidateCortex.brainActions.some((a) => a.action === 'consolidate_working_brain'));
});

test('buildActionMatchedCortexContext uses revision cache and stays well under Cloudflare 10ms CPU budget with 0 subrequests', () => {
  resetVisualState('all');
  const b = createBrain({ name: 'Performance Brain', tags: ['perf', 'cache', 'workers'] });
  for (let i = 0; i < 40; i += 1) {
    addStickyNote({
      scopeKey: b.scopeKey,
      name: `Perf Note ${i}`,
      noteType: i % 5 === 0 ? 'guardrail' : 'context',
      text: `Cloudflare worker performance note ${i} covering cache and subrequests.`,
      rules: i % 5 === 0 ? [`Rule ${i}: Keep CPU low`] : [],
      domainTags: ['perf', 'workers', `tag-${i % 8}`],
    });
  }

  const first = buildActionMatchedCortexContext({ toolName: 'atax_compute_remote_machines_list', args: { query: 'perf workers' } });
  assert.equal(first.cacheHit, false);
  assert.ok(first.activeRuleSets.length >= 1);
  assert.ok(first.activeMemories.length >= 1);

  const t0 = performance.now();
  for (let i = 0; i < 50; i += 1) {
    const hit = buildActionMatchedCortexContext({ toolName: 'atax_compute_remote_machines_list', args: { query: 'perf workers' } });
    assert.equal(hit.cacheHit, true);
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 50, `50 cached action-matched cortex slices took ${elapsedMs.toFixed(2)}ms (expected < 50ms total, i.e. < 1ms/call)`);
});
