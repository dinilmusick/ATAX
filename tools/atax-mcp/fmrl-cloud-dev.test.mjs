import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAccountRotatorState,
  acquireAccountLease,
  releaseAccountLease,
  recordEstimatedBurn,
  selectRotatedAccount,
  executeWithAccountRotation,
} from './account-rotator.mjs';
import {
  createCiAllocationState,
  acquireCiAccountLease,
  releaseCiAccountLease,
  detectPushMirrorCiBridge,
  allocateCiExecution,
} from './ci-allocator.mjs';
import {
  FMRL_PLANES,
  buildFmrlCloudWorkspacePlan,
  executeFmrlClosedLoop,
} from './fmrl-orchestrator.mjs';

function makeAccount(provider, alias, overrides = {}) {
  return {
    provider,
    alias,
    enabled: true,
    accountId: null,
    metadata: {},
    usageSnapshots: {},
    health: { ok: true, state: 'healthy', authVerified: true, consecutiveErrors: 0 },
    ...overrides,
  };
}

test('account-rotator tracks per-cycle burn ledger and differentiates weights on unavailable-GET accounts', () => {
  const state = createAccountRotatorState();
  const nowMs = Date.parse('2026-12-07T12:00:00Z');
  const accounts = [
    makeAccount('circleci', 'ACCT_A', {
      usageSnapshots: {
        ci_cd: { capability: 'ci_cd', quota_total: 30000, quota_used: null, quota_remaining: null, unit: 'credits', confidence: 'unavailable' },
      },
    }),
    makeAccount('circleci', 'ACCT_B', {
      usageSnapshots: {
        ci_cd: { capability: 'ci_cd', quota_total: 30000, quota_used: null, quota_remaining: null, unit: 'credits', confidence: 'unavailable' },
      },
    }),
  ];

  // Record heavy burn on ACCT_A and light burn on ACCT_B
  recordEstimatedBurn(state, 'circleci', 'ACCT_A', { units: 28000, scope: 'monthly', nowMs });
  recordEstimatedBurn(state, 'circleci', 'ACCT_B', { units: 500, scope: 'monthly', nowMs });

  const plan = selectRotatedAccount(accounts, 'ci_cd', { provider: 'circleci' }, { state, nowMs });
  assert.equal(plan.selected.alias, 'ACCT_B');
  assert.equal(plan.selected.confidence, 'estimated_from_observed');
  assert.equal(plan.selected.remaining_native_quota, 29500);

  // Rolling over to a new billing month resets the burn ledger automatically
  const nextMonthMs = Date.parse('2027-01-02T00:00:00Z');
  const rec = recordEstimatedBurn(state, 'circleci', 'ACCT_A', { units: 100, scope: 'monthly', nowMs: nextMonthMs });
  assert.equal(rec.cycleKey, '2027-01');
  assert.equal(rec.estimatedUnitsUsed, 100);
});

test('account-rotator spreads concurrent in-flight leases across distinct accounts and releases on completion', async () => {
  const state = createAccountRotatorState();
  const nowMs = Date.parse('2026-12-07T12:00:00Z');
  const accounts = [
    makeAccount('google', 'KEY_1'),
    makeAccount('google', 'KEY_2'),
  ];

  acquireAccountLease(state, 'google', 'KEY_1', nowMs);
  const whileActive = selectRotatedAccount(accounts, 'inference', { provider: 'google' }, { state, nowMs });
  assert.equal(whileActive.selected.alias, 'KEY_2');
  releaseAccountLease(state, 'google', 'KEY_1');

  const execRes = await executeWithAccountRotation({
    accounts,
    capability: 'inference',
    request: { provider: 'google' },
    resolveCredential: (provider, alias) => ({ provider, alias, token: 'test-token' }),
    invokeFn: async () => ({ statusCode: 200, requestsConsumed: 1, data: { ok: true } }),
    state,
    nowMs,
  });
  assert.equal(execRes.ok, true);
  assert.equal(state.accounts.get('google:' + execRes.routedAccount.alias).activeCount, 0);
});

test('ci-allocator spreads active CI leases and detects GitLab/Bitbucket push-mirror bridges for GitHub repos', () => {
  const ciState = createCiAllocationState();
  const nowMs = Date.parse('2026-12-07T12:00:00Z');
  const accounts = [
    makeAccount('circleci', 'CCI_1'),
    makeAccount('circleci', 'CCI_2'),
    makeAccount('gitlab', 'GL_1'),
  ];

  acquireCiAccountLease(ciState, 'circleci', 'CCI_1', nowMs);
  const decision = allocateCiExecution(
    accounts,
    { capability: 'ci_cd', visibility: 'private', sourceProvider: 'github', localRuntimeAvailable: false },
    { allocationState: ciState, nowMs },
  );
  assert.equal(decision.selected.alias, 'CCI_2');
  releaseCiAccountLease(ciState, 'circleci', 'CCI_1');

  const bridge = detectPushMirrorCiBridge(accounts, { sourceProvider: 'github', repository: 'owner/private-repo' });
  assert.equal(bridge.available, true);
  assert.equal(bridge.bridgeTargets.length, 1);
  assert.equal(bridge.bridgeTargets[0].provider, 'gitlab');
  assert.equal(bridge.bridgeTargets[0].freeMonthlyBaseline, 400);
});

test('buildFmrlCloudWorkspacePlan builds 5 zero-local-machine planes including preview DB, Fly/Render workspaces, closed loop, and scaling diagnostics', () => {
  const nowMs = Date.parse('2026-12-07T12:00:00Z');
  const accounts = [
    makeAccount('circleci', 'TODADJP'),
    makeAccount('gitlab', 'TODADJP'),
    makeAccount('github', 'DINILMUSICK'),
    makeAccount('cloudflare', 'BLUEPRINT_NINJASTUDIOS', {
      metadata: { plan_tier: 'free' },
      usageSnapshots: {
        compute: {
          capability: 'compute',
          quota_total: 100000,
          quota_used: 250,
          quota_remaining: 99750,
          unit: 'requests',
          observed_at: '2026-12-01T08:00:00Z',
          confidence: 'stale',
        },
      },
    }),
    makeAccount('fly', 'TODADJP_GMAIL_COM'),
    makeAccount('render', 'TODADJP_GMAIL_COM'),
    makeAccount('neon', 'TODADJP'),
    makeAccount('supabase', 'TODADJP', {
      usageSnapshots: {
        storage: {
          capability: 'storage',
          quota_total: 50000,
          quota_used: 74,
          quota_remaining: 49926,
          concurrency_remaining: 0,
          unit: 'api_requests',
          observed_at: '2026-11-30T20:00:00Z',
          confidence: 'stale',
        },
      },
    }),
    makeAccount('google', 'AUDIOSAMPLES_DINILMUSICK'),
    makeAccount('openrouter', 'TODADJP_GMAIL_COM', {
      usageSnapshots: {
        inference: {
          capability: 'inference',
          quota_total: 0,
          quota_used: 0.02,
          quota_remaining: 0,
          unit: 'credits',
          confidence: 'fresh',
          observed_at: '2026-12-07T11:55:00Z',
        },
      },
    }),
  ];

  const plan = buildFmrlCloudWorkspacePlan(accounts, {
    repository: 'dinilmusick/ATAX',
    branch: 'feat/fmrl-cloud-dev-v2-scaling',
    visibility: 'private',
    sourceProvider: 'github',
    previewUrl: 'https://preview.example.pages.dev',
    requiredSecretKeys: ['DATABASE_URL', 'API_KEY'],
    rotatorState: createAccountRotatorState(),
    nowMs,
  });

  assert.equal(Object.keys(FMRL_PLANES).length, 5);
  assert.equal(plan.totalPlanesCount, 5);
  assert.equal(plan.readyPlanesCount, 5);
  assert.equal(plan.zeroLocalMachineReady, true);

  // Stage 1: CI + push-mirror bridge
  assert.equal(plan.stages[0].stage, '1_ci_and_test');
  assert.equal(plan.stages[0].selectedAccount.provider, 'circleci');
  assert.equal(plan.stages[0].pushMirrorBridge.available, true);

  // Stage 2: Preview Deploy + env sync contract
  assert.equal(plan.stages[1].stage, '2_preview_build_deploy');
  assert.equal(plan.stages[1].envSyncContract.vaultBacked, true);
  assert.deepEqual(plan.stages[1].envSyncContract.requiredSecretKeys, ['DATABASE_URL', 'API_KEY']);

  // Stage 3: Ephemeral Preview DB selects Neon and bypasses maxed-out Supabase (concurrency_remaining=0)
  assert.equal(plan.stages[2].stage, '3_preview_database');
  assert.equal(plan.stages[2].selectedAccount.provider, 'neon');
  assert.equal(plan.stages[2].branchName, 'preview-feat-fmrl-cloud-dev-v2-scaling');
  assert.equal(plan.stages[2].ineligibleAccounts.some((x) => x.provider === 'supabase'), true);

  // Stage 4: Ephemeral Dev Workspace promotes Fly/Render even without Cloud Shell or paid Cloudflare Containers
  assert.equal(plan.stages[3].stage, '4_cloud_shell_and_browser_debug');
  assert.equal(plan.stages[3].cloudShellAccount, null);
  assert.ok(['fly', 'render'].includes(plan.stages[3].ephemeralWorkspaceAccount.provider));
  assert.equal(plan.stages[3].browserDebugAccount.provider, 'cloudflare');
  assert.equal(plan.stages[3].browserProbeInvocation.operation, 'atax_browser_test_dispatch');

  // Stage 5: AI Repair
  assert.equal(plan.stages[4].stage, '5_ai_repair_and_verify');
  assert.equal(plan.stages[4].selectedAccount.provider, 'google');

  // Closed-loop pipeline & scaling diagnostics
  assert.equal(plan.closedLoopPipeline.length, 7);
  assert.ok(plan.scalingDiagnostics.exhaustedOrBlockedCount >= 2);
  assert.ok(plan.scalingDiagnostics.missingOptionalProviders.some((p) => p.provider === 'google_cloud'));
  assert.equal(plan.accountRotationPolicy.activeConcurrencyTracking, true);
  assert.equal(plan.accountRotationPolicy.perCycleBurnLedger, true);
});

test('executeFmrlClosedLoop supports preflight stale quota refresh and CI dispatch', async () => {
  const nowMs = Date.parse('2026-12-07T12:00:00Z');
  const accounts = [
    makeAccount('circleci', 'TODADJP'),
    makeAccount('cloudflare', 'BLUEPRINT_NINJASTUDIOS'),
    makeAccount('neon', 'TODADJP'),
    makeAccount('fly', 'TODADJP_GMAIL_COM'),
    makeAccount('google', 'KEY_1'),
  ];

  const preflight = await executeFmrlClosedLoop({
    accounts,
    mode: 'preflight_refresh',
    repository: 'dinilmusick/ATAX',
    branch: 'feat/test',
    refreshUsageFn: async (acc) => ({
      capability: acc.provider === 'circleci' ? 'ci_cd' : 'compute',
      quota_total: 1000,
      quota_used: 10,
      quota_remaining: 990,
      unit: 'units',
      observed_at: new Date(nowMs).toISOString(),
      confidence: 'fresh',
    }),
    rotatorState: createAccountRotatorState(),
    nowMs,
  });

  assert.equal(preflight.mode, 'preflight_refresh');
  assert.equal(preflight.refreshedCount, 5);
  assert.equal(preflight.plan.readyPlanesCount, 5);

  const dispatched = await executeFmrlClosedLoop({
    accounts,
    mode: 'dispatch_ci',
    repository: 'dinilmusick/ATAX',
    branch: 'feat/test',
    refreshStaleQuotas: false,
    resolveCredential: (provider, alias) => ({ provider, alias, token: 'test-token' }),
    dispatchCiFn: async () => ({ execution_id: 'pipe-123', status: 'created' }),
    rotatorState: createAccountRotatorState(),
    nowMs,
  });

  assert.equal(dispatched.ciExecution.ok, true);
  assert.equal(dispatched.ciExecution.provider, 'circleci');
  assert.equal(dispatched.ciExecution.execution.execution_id, 'pipe-123');
});
