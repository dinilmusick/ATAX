import { wrapHandlerWithWorkflowBridge } from './test-session-bootstrap.mjs';
import { ATAX_MODULES } from '../../shared/atax-module-registry.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_MCP_TOOL_NAMES } from '../../shared/techne-workflow-contract.mjs';
import { createHash } from 'node:crypto';
import { createHandler as _rawCreateRuntimeHandler } from './worker.mjs';
const createRuntimeHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateRuntimeHandler(...args));
import { ensureTestWorkingBrainSession, createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';
import { resetBrainState } from './brain-store.mjs';
import {
  createAccountRotatorState,
  executeWithAccountRotation,
  harvestProviderResponseHeaders,
  pinResourceAccountAffinity,
  selectRotatedAccount,
} from './account-rotator.mjs';
import { buildFmrlCloudWorkspacePlan } from './fmrl-orchestrator.mjs';
import { runFmrlCli } from '../../fmrl/scripts/fmrl-runner.mjs';

const token = 'second-brain-fmrl-test-token-1234567890';
const tokenSha = createHash('sha256').update(token).digest('hex');

const env = {
  SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-fixture-value',
  MCP_SHARED_TOKEN_SHA256: tokenSha,
  MCP_SHARED_SUBJECT: 'second-brain-tester',
  MCP_SHARED_SCOPES: 'atax:read atax:write atax:github:read atax:cloudflare:read',
  MCP_TOOL_SURFACE: 'modules',
  GH_KEY_ALPHA: 'test-fixture-gh-a',
  GH_KEY_BETA: 'test-fixture-gh-b',
  CIRCLECI_KEY_MAIN: 'test-fixture-ci',
  CF_KEY_CF1: 'test-fixture-cf-a',
  CF_KEY_CF2: 'test-fixture-cf-b',
  VERCEL_KEY_V1: 'test-fixture-vc',
  GOOGLE_CLOUD_KEY_GCP1: 'test-fixture-gcp',
  AI_KEY_google__G1: 'test-fixture-ai-a',
  AI_KEY_google__G2: 'test-fixture-ai-b',
  AI_KEY_groq__Q1: 'test-fixture-ai-c',
};

function createTestHandler() {
  const mockNodes = [
    {
      id: 'vis-fmrl',
      node_key: 'VIS-FMRL',
      level: 'vision',
      title: 'Zero-Local-Machine FMRL Cloud Dev',
      description: 'Multi-cloud CI, preview deploys, Cloud Shell debug, and rotated AI repair',
      status: 'in_progress',
      metadata: { domainTags: ['ci-cd', 'github-vcs', 'deploy', 'mcp-tools'] },
    },
    {
      id: 'task-fmrl-blocked',
      node_key: 'TASK-FMRL-1',
      level: 'task',
      parent_id: 'vis-fmrl',
      title: 'Wire CircleCI and Cloudflare preview rotation',
      description: 'Rotate CI and Cloudflare preview deploys across accounts by remaining quota',
      status: 'blocked',
      metadata: { domainTags: ['ci-cd', 'cloudflare', 'deploy'] },
    },
  ];
  const handleSessionRpc = createSessionBindingRpcHandler();
  const ledger = {
    rpc: async (name, params = {}) => {
      const o = handleSessionRpc(name, params);
      if (o.handled) return o.value;
      if (name === 'atax_work_node_query_graph_v1') return { nodes: mockNodes, sockets: [], metrics: {} };
      if (name === 'atax_mcp_capability_usage_list_v1') return [];
      return { ok: true, rpc: name };
    },
    request: async (path) => {
      if (path.startsWith('capabilities?')) {
        return [
          {
            id: 'cap-ci',
            slug: 'ci',
            name: 'CI',
            description: 'Multi-provider continuous integration and verification',
            status: 'active',
            metadata: { routing_capability: 'ci_cd', domainTags: ['ci-cd', 'github-vcs', 'testing'] },
          },
          {
            id: 'cap-fmrl',
            slug: 'fmrl-cloud-dev',
            name: 'FMRL Cloud Dev',
            description: 'Multi-cloud remote CI, preview deploy, cloud shell, browser debug, AI repair.',
            status: 'active',
            metadata: {
              routing_capability: 'ci_cd',
              providers: ['circleci', 'gitlab', 'cloudflare', 'vercel', 'google_cloud'],
              domainTags: ['ci-cd', 'deploy', 'fmrl', 'testing'],
            },
          },
        ];
      }
      if (path.startsWith('capability_endpoints?')) {
        return [
          {
            id: 'ep-fmrl-def',
            capability_id: 'cap-fmrl',
            slug: 'definition',
            name: 'FMRL Cloud Dev Definition',
            endpoint_role: 'definition',
            skill_md: '# fmrl-cloud-dev\nUSE: zero-local multi-cloud CI, preview deploy, DB branch, AI repair.',
            rules_md: null,
            execution_kind: 'none',
            execution_target: {},
          },
        ];
      }
      return [];
    },
  };
  return createRuntimeHandler(fetch, async (e) => ({ ...e, __ledgerDb: ledger }));
}

async function rpc(handler, method, params = {}) {
  const sessionId = 'second-brain-fmrl-session';
  if (method === 'tools/call') {
    await ensureTestWorkingBrainSession(handler, env, { token, sessionId, workspaceName: 'Second Brain FMRL Workspace' });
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

async function callModule(handler, moduleTool, operation, input = {}) {
  const res = await rpc(handler, 'tools/call', {
    name: moduleTool,
    arguments: { operation, input },
  });
  return res.result.structuredContent.result;
}

test('Second-Brain Cortex: wake, guardrails, error-triggered failure memory, and Hebbian co-recall stay inside 7-endpoint surface', async () => {
  resetBrainState('all');
  const handler = createTestHandler();

  // Strictly 7 public MCP module tools preserved
  const listed = await rpc(handler, 'tools/list');
  assert.deepEqual(listed.result.tools.map((t) => t.name), [...PUBLIC_MCP_TOOL_NAMES]);

  // Store a guardrail note
  const guard = await callModule(handler, 'atax_module_brains', 'atax_domain_space_memory_store', {
    name: 'FMRL Safety Guardrail',
    note_type: 'guardrail',
    text: '1. Always verify HTTP 404 after FMRL teardown\n2. Prefer external CI before FMRL bridge',
    domain_tags: ['ci-cd', 'github-vcs', 'deploy'],
  });
  assert.equal(guard.memory.noteType, 'guardrail');

  // Record an error-triggered episodic diagnostic failure and supersede it with an updated failure
  const f1 = await callModule(handler, 'atax_module_brains', 'atax_domain_space_record_failure', {
    provider: 'cloudflare',
    operation: 'atax_cloudflare_build_logs_get',
    account_alias: 'DEXTRO1N1LAEVO',
    status_code: 401,
    error_summary: 'Token lacks Workers Builds Read scope',
    domain_tags: ['ci-cd', 'deploy'],
  });
  assert.equal(f1.sourceRef, 'failure:cloudflare:atax_cloudflare_build_logs_get:DEXTRO1N1LAEVO');

  const f2 = await callModule(handler, 'atax_module_brains', 'atax_domain_space_record_failure', {
    provider: 'cloudflare',
    operation: 'atax_cloudflare_build_logs_get',
    account_alias: 'DEXTRO1N1LAEVO',
    status_code: 401,
    error_summary: 'Still HTTP 401 on Workers Builds Logs',
    domain_tags: ['ci-cd', 'deploy'],
  });
  assert.equal(f2.supersededId, f1.diagnostic.id, 'second failure for same provider+op+account must supersede prior diagnostic');

  // Roam the Second Brain cortex via canonical atax_domain_space_roam
  const wake = await callModule(handler, 'atax_module_brains', 'atax_domain_space_roam', {
    query: 'cloudflare deploy ci build logs',
    domain_tags: ['ci-cd', 'deploy'],
  });
  assert.equal(wake.operation, 'atax_domain_space_roam');
  assert.ok(
    wake.memories.some((m) => m.id === guard.memory.id) || wake.applicableRules.some((r) => r.id === guard.memory.id),
    'roam must surface guardrail',
  );
  assert.ok(wake.memories.some((d) => d.id === f2.diagnostic.id), 'roam must surface latest diagnostic');
  assert.ok(!wake.memories.some((d) => d.id === f1.diagnostic.id), 'superseded diagnostic must not surface');
  assert.ok(wake.tasks.some((t) => t.id === 'task-fmrl-blocked'));

  resetBrainState('all');
});

test('Universal Account Rotator: passive header harvesting, 429 failover, operate vs provision eligibility, and resource affinity', async () => {
  const state = createAccountRotatorState();
  const accounts = [
    {
      provider: 'google',
      alias: 'G1',
      enabled: true,
      usageSnapshots: {
        inference: { capability: 'inference', quota_total: 1000, quota_remaining: 900, unit: 'requests_per_minute', confidence: 'fresh', observed_at: new Date().toISOString() },
      },
    },
    {
      provider: 'google',
      alias: 'G2',
      enabled: true,
      usageSnapshots: {
        inference: { capability: 'inference', quota_total: 1000, quota_remaining: 400, unit: 'requests_per_minute', confidence: 'fresh', observed_at: new Date().toISOString() },
      },
    },
    {
      provider: 'supabase',
      alias: 'SB1',
      enabled: true,
      usageSnapshots: {
        storage: {
          capability: 'storage',
          quota_total: 50000,
          quota_used: 74,
          quota_remaining: 49926,
          concurrency_remaining: 0,
          unit: 'api_requests',
          confidence: 'fresh',
          observed_at: new Date().toISOString(),
        },
      },
    },
  ];

  // 1. Supabase with 2/2 projects (concurrency_remaining=0) is blocked for provision, but eligible for operate!
  const sbProvision = selectRotatedAccount(accounts, 'storage', { provider: 'supabase', operationClass: 'provision' }, { state });
  assert.equal(sbProvision.selected, null);
  const sbOperate = selectRotatedAccount(accounts, 'storage', { provider: 'supabase', operationClass: 'operate' }, { state });
  assert.equal(sbOperate.selected?.alias, 'SB1');

  // 2. Automatic mid-call 429 failover from G1 -> G2 + passive header harvesting
  let callNum = 0;
  const execRes = await executeWithAccountRotation({
    accounts,
    capability: 'inference',
    request: { provider: 'google', operationClass: 'operate' },
    resolveCredential: (prov, alias) => ({ provider: prov, alias, token: 'mock' }),
    invokeFn: async (candidate) => {
      callNum += 1;
      if (candidate.alias === 'G1') {
        const err = new Error('Rate limited');
        err.status = 429;
        err.headers = { 'retry-after': '120' };
        throw err;
      }
      return {
        statusCode: 200,
        headers: { 'x-ratelimit-remaining-requests': '399', 'x-ratelimit-limit-requests': '1000' },
        data: { answer: 'ok from G2' },
      };
    },
    state,
  });
  assert.equal(execRes.ok, true);
  assert.equal(execRes.failoverUsed, true);
  assert.equal(callNum, 2);
  assert.equal(execRes.routedAccount.alias, 'G2');

  // After G1 tripped 429 cooldown, next selection must pick G2 immediately
  const nextSel = selectRotatedAccount(accounts, 'inference', { provider: 'google' }, { state });
  assert.equal(nextSel.selected?.alias, 'G2');

  // 3. Resource-to-account affinity pinning
  harvestProviderResponseHeaders(state, 'google', 'G2', { statusCode: 200, headers: { 'x-ratelimit-remaining-requests': '398' } });
  pinResourceAccountAffinity(state, 'google', 'project:alpha', 'G2');
  const pinned = selectRotatedAccount(accounts, 'inference', { provider: 'google', resourceKey: 'project:alpha' }, { state });
  assert.equal(pinned.affinityHit?.alias, 'G2');
  assert.equal(pinned.selected?.alias, 'G2');
});

test('Unified Capability Intent Resolver, Multi-Cloud FMRL Plan, and FMRL CLI Runner work end-to-end', async () => {
  resetBrainState('all');
  const handler = createTestHandler();

  // 1. One-shot capability intent resolution inside atax_module_skills
  const resolved = await callModule(handler, 'atax_module_skills', 'atax_capability_intent_resolve', {
    intent: 'deploy cloud preview and run multi-cloud fmrl ci tests',
  });
  assert.ok(resolved.totalCatalogEvaluated >= 2);
  assert.ok(resolved.matches.some((m) => m.slug === 'fmrl-cloud-dev' || m.slug === 'ci_cd'));

  // 2. Quota-aware account rotation inside atax_module_settings
  const rot = await callModule(handler, 'atax_module_settings', 'atax_account_rotate_select', {
    capability: 'inference',
  });
  assert.ok(rot.selected && ['google', 'groq', 'cloudflare'].includes(rot.selected.provider));
  assert.ok(rot.failover_chain.length >= 2);

  // 3. Full 5-plane FMRL Zero-Local-Machine Cloud Workspace Plan inside atax_module_skills
  const plan = await callModule(handler, 'atax_module_skills', 'atax_capability_fmrl_plan', {
    repository: 'dinilmusick/ATAX',
    branch: 'main',
    visibility: 'private',
  });
  assert.equal(plan.capability, 'fmrl-cloud-dev');
  assert.equal(plan.stages.length, 5);
  assert.equal(plan.zeroLocalMachineReady, true);
  // CircleCI is configured in env -> Plane 1 selects external CI ahead of FMRL bridge!
  assert.equal(plan.stages[0].tier, 'B_EXTERNAL_CI');
  assert.equal(plan.stages[0].selectedAccount.provider, 'circleci');
  // Plane 2 selects Cloudflare/Vercel preview deploy
  assert.ok(['cloudflare', 'vercel'].includes(plan.stages[1].selectedAccount.provider));
  // Plane 3 is Ephemeral Preview Database
  assert.equal(plan.stages[2].stage, '3_preview_database');
  // Plane 4 selects Google Cloud Shell + Cloudflare Browser Rendering
  assert.equal(plan.stages[3].cloudShellAccount.provider, 'google_cloud');
  assert.equal(plan.stages[3].browserDebugAccount.provider, 'cloudflare');
  // Plane 5 rotates inference accounts
  assert.ok(plan.stages[4].totalEligibleInferenceAccounts >= 3);

  // 4. Standalone fmrl/scripts/fmrl-runner.mjs CLI works with zero external deps
  const cliOut = runFmrlCli(['plan', '--repo', 'dinilmusick/ATAX', '--branch', 'main'], env);
  assert.equal(cliOut.command, 'plan');
  assert.equal(cliOut.result.capability, 'fmrl-cloud-dev');
  assert.equal(cliOut.result.stages.length, 5);

  // Direct unit check of buildFmrlCloudWorkspacePlan
  const direct = buildFmrlCloudWorkspacePlan([], { repository: 'dinilmusick/ATAX' });
  assert.equal(direct.stages.length, 5);

  resetBrainState('all');
});

test('Global Context & Global Rule inline promotion: single source of truth, unconditional wake recall, and conflict/redundancy audit', async () => {
  resetBrainState('all');
  const handler = createTestHandler();

  // Strictly 7 public MCP module tools preserved
  const listed = await rpc(handler, 'tools/list');
  assert.deepEqual(listed.result.tools.map((t) => t.name), [...PUBLIC_MCP_TOOL_NAMES]);

  // 1. Store a normal context note and promote ONLY one highlighted section to Global Context
  const ctxNote = await callModule(handler, 'atax_module_brains', 'atax_domain_space_memory_store', {
    name: 'Deployment Architecture Notes',
    note_type: 'context',
    text: 'Background draft notes. All production Workers deploy automatically from dinilmusick/ATAX main. Local scratchpad text.',
    domain_tags: ['ci-cd', 'deploy'],
  });
  const promoCtx = await callModule(handler, 'atax_module_brains', 'atax_domain_space_global_promote', {
    note_id: ctxNote.memory.id,
    excerpt: 'All production Workers deploy automatically from dinilmusick/ATAX main.',
    label: 'Prod Deploy Source',
  });
  assert.equal(promoCtx.kind, 'context');
  assert.equal(promoCtx.alreadyPromoted, false);
  assert.equal(promoCtx.highlight.excerpt, 'All production Workers deploy automatically from dinilmusick/ATAX main.');
  assert.equal(promoCtx.globalAudit.status, 'clean');

  // 2. Store a rule_set note with 2 rules and promote ONLY rule #1 to Global Rules
  const rs1 = await callModule(handler, 'atax_module_brains', 'atax_domain_space_memory_store', {
    name: 'CI Policy Rules',
    note_type: 'rule_set',
    text: '1. Always use external CI runners for private repository builds.\n2. Prefer squash merge for feature branches.',
    rules: [
      'Always use external CI runners for private repository builds.',
      'Prefer squash merge for feature branches.',
    ],
    domain_tags: ['ci-cd', 'github-vcs'],
  });
  const promoRule1 = await callModule(handler, 'atax_module_brains', 'atax_domain_space_global_promote', {
    note_id: rs1.memory.id,
    rule_number: 1,
    label: 'Private CI Policy',
  });
  assert.equal(promoRule1.kind, 'rule');
  assert.equal(promoRule1.ruleHighlight.ruleIndex, 0);
  assert.equal(promoRule1.ruleHighlight.ruleText, 'Always use external CI runners for private repository builds.');

  // 3. Inspect global promotions unconditionally via atax_domain_space_global_inspect
  const globalState = await callModule(handler, 'atax_module_brains', 'atax_domain_space_global_inspect', {});
  assert.equal(globalState.globalContext.length, 1);
  assert.equal(globalState.globalContext[0].sourceNoteId, ctxNote.memory.id);
  assert.equal(globalState.globalRules.length, 1);
  assert.equal(globalState.globalRules[0].ruleText, 'Always use external CI runners for private repository builds.');
  assert.equal(globalState.audit.status, 'clean');

  // 4. Promote a conflicting rule from a second rule_set -> inspect must flag contradiction
  const rs2 = await callModule(handler, 'atax_module_brains', 'atax_domain_space_memory_store', {
    name: 'Legacy CI Override',
    note_type: 'rule_set',
    text: '1. Never use external CI runners for private repository builds.',
    rules: ['Never use external CI runners for private repository builds.'],
    domain_tags: ['ci-cd', 'github-vcs'],
  });
  const promoConflict = await callModule(handler, 'atax_module_brains', 'atax_domain_space_global_promote', {
    note_id: rs2.memory.id,
    rule_number: 1,
  });
  assert.equal(promoConflict.globalAudit.status, 'conflicts_detected');
  assert.ok(promoConflict.globalAudit.conflictCount >= 1);
  assert.equal(promoConflict.globalAudit.conflicts[0].reason, 'opposite_directive_polarity');

  // 5. Inspect global state directly
  const inspect = await callModule(handler, 'atax_module_brains', 'atax_domain_space_global_inspect', {});
  assert.equal(inspect.globalContext.length, 1);
  assert.equal(inspect.globalRules.length, 2);
  assert.equal(inspect.audit.status, 'conflicts_detected');

  // 6. Unpromote the conflicting rule -> audit returns to clean
  const unpromo = await callModule(handler, 'atax_module_brains', 'atax_domain_space_global_promote', {
    note_id: rs2.memory.id,
    action: 'unpromote',
    rule_number: 1,
  });
  assert.equal(unpromo.removedCount, 1);
  assert.equal(unpromo.globalAudit.status, 'clean');
  assert.equal(unpromo.globalAudit.conflictCount, 0);

  // 7. Single source of truth: superseding the context note removes its global highlight automatically
  await callModule(handler, 'atax_module_brains', 'atax_domain_space_memory_store', {
    name: 'Deployment Architecture Notes v2',
    note_type: 'context',
    text: 'Updated architecture notes.',
    domain_tags: ['ci-cd', 'deploy'],
    supersedes_id: ctxNote.memory.id,
  });
  const inspectAfterSupersede = await callModule(handler, 'atax_module_brains', 'atax_domain_space_global_inspect', {});
  assert.equal(inspectAfterSupersede.globalContext.length, 0, 'superseded source note must not leak stale global highlights');
  assert.equal(inspectAfterSupersede.globalRules.length, 1);

  resetBrainState('all');
});
