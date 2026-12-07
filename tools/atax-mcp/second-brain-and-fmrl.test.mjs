import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler as createRuntimeHandler } from './worker.mjs';
import { resetVisualState } from './visual-store.mjs';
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
  SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
  MCP_SHARED_TOKEN_SHA256: tokenSha,
  MCP_SHARED_SUBJECT: 'second-brain-tester',
  MCP_SHARED_SCOPES: 'atax:read atax:write atax:github:read atax:cloudflare:read',
  GH_KEY_ALPHA: 'ghp_alpha_dummy_secret_value_12345',
  GH_KEY_BETA: 'ghp_beta_dummy_secret_value_12345',
  CIRCLECI_KEY_MAIN: 'circleci_dummy_secret_value_12345',
  CF_KEY_CF1: 'cf_token_dummy_secret_value_12345',
  CF_KEY_CF2: 'cf_token_dummy_secret_value_67890',
  VERCEL_KEY_V1: 'vercel_dummy_secret_value_12345',
  GOOGLE_CLOUD_KEY_GCP1: 'gcp_dummy_secret_value_12345',
  AI_INFERENCE_ACCOUNTS_JSON: JSON.stringify([
    { provider: 'google', alias: 'G1', token: 'g_key_1_dummy_secret_12345' },
    { provider: 'google', alias: 'G2', token: 'g_key_2_dummy_secret_12345' },
    { provider: 'groq', alias: 'Q1', token: 'q_key_1_dummy_secret_12345' },
  ]),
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
  const ledger = {
    rpc: async (name) => {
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
            metadata: { domainTags: ['ci-cd', 'github-vcs', 'testing'] },
          },
        ];
      }
      return [];
    },
  };
  return createRuntimeHandler(fetch, async (e) => ({ ...e, __ledgerDb: ledger }));
}

async function rpc(handler, method, params = {}) {
  const res = await handler(
    new Request('https://atax.example/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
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

test('Second-Brain Cortex: wake, guardrails, error-triggered failure memory, and Hebbian co-recall stay inside 8-endpoint surface', async () => {
  resetVisualState('all');
  const handler = createTestHandler();

  // Strictly 8 public MCP module tools preserved
  const listed = await rpc(handler, 'tools/list');
  assert.equal(listed.result.tools.length, 8);

  // Store a guardrail note
  const guard = await callModule(handler, 'atax_module_visions', 'atax_domain_space_memory_store', {
    name: 'FMRL Safety Guardrail',
    note_type: 'guardrail',
    text: '1. Always verify HTTP 404 after FMRL teardown\n2. Prefer external CI before FMRL bridge',
    domain_tags: ['ci-cd', 'github-vcs', 'deploy'],
  });
  assert.equal(guard.memory.noteType, 'guardrail');

  // Record an error-triggered episodic diagnostic failure and supersede it with an updated failure
  const f1 = await callModule(handler, 'atax_module_visions', 'atax_domain_space_record_failure', {
    provider: 'cloudflare',
    operation: 'atax_cloudflare_build_logs_get',
    account_alias: 'DEXTRO1N1LAEVO',
    status_code: 401,
    error_summary: 'Token lacks Workers Builds Read scope',
    domain_tags: ['ci-cd', 'deploy'],
  });
  assert.equal(f1.sourceRef, 'failure:cloudflare:atax_cloudflare_build_logs_get:DEXTRO1N1LAEVO');

  const f2 = await callModule(handler, 'atax_module_visions', 'atax_domain_space_record_failure', {
    provider: 'cloudflare',
    operation: 'atax_cloudflare_build_logs_get',
    account_alias: 'DEXTRO1N1LAEVO',
    status_code: 401,
    error_summary: 'Still HTTP 401 on Workers Builds Logs',
    domain_tags: ['ci-cd', 'deploy'],
  });
  assert.equal(f2.supersededId, f1.diagnostic.id, 'second failure for same provider+op+account must supersede prior diagnostic');

  // Wake the Second Brain cortex
  const wake = await callModule(handler, 'atax_module_visions', 'atax_domain_space_wake', {
    query: 'cloudflare deploy ci build logs',
    domain_tags: ['ci-cd', 'deploy'],
  });
  assert.ok(wake.guardrails.some((g) => g.id === guard.memory.id), 'wake must surface guardrail');
  assert.ok(wake.diagnostics.some((d) => d.id === f2.diagnostic.id), 'wake must surface latest diagnostic');
  assert.ok(!wake.diagnostics.some((d) => d.id === f1.diagnostic.id), 'superseded diagnostic must not surface');
  assert.ok(wake.workingContext.openOrBlockedTasks.some((t) => t.id === 'task-fmrl-blocked'));
  assert.ok(wake.hebbianEdgesUpdated >= 1, 'wake must record Hebbian co-recall edges');

  resetVisualState('all');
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
  resetVisualState('all');
  const handler = createTestHandler();

  // 1. One-shot capability intent resolution inside atax_module_skills
  const resolved = await callModule(handler, 'atax_module_skills', 'atax_capability_intent_resolve', {
    intent: 'deploy cloud preview and run multi-cloud fmrl ci tests',
  });
  assert.ok(resolved.totalCatalogEvaluated >= 14);
  assert.ok(resolved.matches.some((m) => m.slug === 'fmrl-cloud-dev' || m.slug === 'ci_cd'));

  // 2. Quota-aware account rotation inside atax_module_settings
  const rot = await callModule(handler, 'atax_module_settings', 'atax_account_rotate_select', {
    capability: 'inference',
  });
  assert.ok(rot.selected && ['google', 'groq'].includes(rot.selected.provider));
  assert.ok(rot.failover_chain.length >= 2);

  // 3. Full 4-plane FMRL Zero-Local-Machine Cloud Workspace Plan inside atax_module_skills
  const plan = await callModule(handler, 'atax_module_skills', 'atax_capability_fmrl_plan', {
    repository: 'dinilmusick/ATAX',
    branch: 'main',
    visibility: 'private',
  });
  assert.equal(plan.capability, 'fmrl-cloud-dev');
  assert.equal(plan.stages.length, 4);
  assert.equal(plan.zeroLocalMachineReady, true);
  // CircleCI is configured in env -> Plane 1 selects external CI ahead of FMRL bridge!
  assert.equal(plan.stages[0].tier, 'B_EXTERNAL_CI');
  assert.equal(plan.stages[0].selectedAccount.provider, 'circleci');
  // Plane 2 selects Cloudflare/Vercel preview deploy
  assert.ok(['cloudflare', 'vercel'].includes(plan.stages[1].selectedAccount.provider));
  // Plane 3 selects Google Cloud Shell + Cloudflare Browser Rendering
  assert.equal(plan.stages[2].cloudShellAccount.provider, 'google_cloud');
  assert.equal(plan.stages[2].browserDebugAccount.provider, 'cloudflare');
  // Plane 4 rotates inference accounts
  assert.ok(plan.stages[3].totalEligibleInferenceAccounts >= 3);

  // 4. Standalone fmrl/scripts/fmrl-runner.mjs CLI works with zero external deps
  const cliOut = runFmrlCli(['plan', '--repo', 'dinilmusick/ATAX', '--branch', 'main'], env);
  assert.equal(cliOut.command, 'plan');
  assert.equal(cliOut.result.capability, 'fmrl-cloud-dev');
  assert.equal(cliOut.result.stages.length, 4);

  // Direct unit check of buildFmrlCloudWorkspacePlan
  const direct = buildFmrlCloudWorkspacePlan([], { repository: 'dinilmusick/ATAX' });
  assert.equal(direct.stages.length, 4);

  resetVisualState('all');
});
