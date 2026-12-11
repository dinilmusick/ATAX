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
  buildCiQuotaMap,
  executeCiWithFailover,
} from './ci-allocator.mjs';
import { fetchProviderUsageSnapshot } from './provider-adapters.mjs';
import {
  FMRL_PLANES,
  FMRL_WORKLOAD_CLASSES,
  FMRL_EXECUTION_PRIORITY_POLICY,
  selectBestLocalWorker,
  buildLocalMachineWorkspacePlan,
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

test('fetchProviderUsageSnapshot auto-discovers GitLab namespace minutes, CircleCI org insights credits, and GitHub rate limits', async () => {
  const gitlabFetcher = async (url, init) => {
    if (String(url).endsWith('/api/v4/user')) {
      return new Response(JSON.stringify({ id: 42, username: 'dinilmusick' }), { status: 200 });
    }
    const body = JSON.parse(String(init?.body || '{}'));
    if (String(body.query).includes('namespace(fullPath:')) {
      return new Response(JSON.stringify({ data: { namespace: { id: 'gid://gitlab/Namespaces::UserNamespace/42' } } }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ data: { ciMinutesUsage: { months: [{ month: '2026-12', nodes: [{ minutes: 35, sharedRunnersDuration: 2100 }] }] } } }),
      { status: 200 },
    );
  };
  const glSnap = await fetchProviderUsageSnapshot(
    { provider: 'gitlab', alias: 'TODADJP', token: 'gl-tok', capability: 'ci_cd' },
    gitlabFetcher,
  );
  assert.equal(glSnap.confidence, 'fresh');
  assert.equal(glSnap.quota_total, 400);
  assert.equal(glSnap.quota_used, 35);
  assert.equal(glSnap.quota_remaining, 365);

  const circleFetcher = async (url) => {
    if (String(url).includes('/me/collaborations')) {
      return new Response(JSON.stringify([{ slug: 'gh/dinilmusick' }]), { status: 200 });
    }
    return new Response(
      JSON.stringify({ org_data: { metrics: { total_credits_used: 4200 } } }),
      { status: 200 },
    );
  };
  const cciSnap = await fetchProviderUsageSnapshot(
    { provider: 'circleci', alias: 'TODADJP', token: 'cci-tok', capability: 'ci_cd' },
    circleFetcher,
  );
  assert.equal(cciSnap.confidence, 'estimated_from_observed');
  assert.equal(cciSnap.quota_total, 30000);
  assert.equal(cciSnap.quota_used, 4200);
  assert.equal(cciSnap.quota_remaining, 25800);

  const ghFetcher = async () =>
    new Response(
      JSON.stringify({ resources: { core: { limit: 5000, remaining: 4820, reset: 1800000000 } } }),
      { status: 200 },
    );
  const ghSnap = await fetchProviderUsageSnapshot(
    { provider: 'github', alias: 'DINILMUSICK', token: 'gh-tok', capability: 'ci_cd' },
    ghFetcher,
  );
  assert.equal(ghSnap.rate_limit_remaining, 4820);
  assert.equal(ghSnap.rate_limit_limit, 5000);
});

test('buildCiQuotaMap and executeCiWithFailover balance consecutive dispatches across GitHub accounts and track remaining quota', async () => {
  const ciState = createCiAllocationState();
  const rotState = createAccountRotatorState();
  const nowMs = Date.parse('2026-12-08T06:00:00Z');
  const accounts = [
    makeAccount('github', 'ACCT_1', {
      usageSnapshots: { ci_cd: { capability: 'ci_cd', quota_total: 2000, quota_used: null, quota_remaining: null, unit: 'minutes', confidence: 'unavailable' } },
    }),
    makeAccount('github', 'ACCT_2', {
      usageSnapshots: { ci_cd: { capability: 'ci_cd', quota_total: 2000, quota_used: null, quota_remaining: null, unit: 'minutes', confidence: 'unavailable' } },
    }),
    makeAccount('circleci', 'TODADJP', {
      usageSnapshots: { ci_cd: { capability: 'ci_cd', quota_total: 30000, quota_used: 1500, quota_remaining: 28500, unit: 'credits', confidence: 'estimated_from_observed', observed_at: '2026-12-08T05:55:00Z' } },
    }),
  ];

  const first = await executeCiWithFailover({
    accounts,
    request: { capability: 'ci_cd', visibility: 'public', sourceProvider: 'github', repository: 'dinilmusick/ATAX', preferredProviders: ['github'], localRuntimeAvailable: false, forceFmrl: false },
    resolveCredential: (provider, alias) => ({ provider, alias, token: 'tok' }),
    dispatchFn: async (dec) => ({ execution_id: `run-${dec.selected.alias}`, status: 'dispatched', estimated_units_burned: 100 }),
    allocationState: ciState,
    rotatorState: rotState,
    nowMs,
  });
  assert.equal(first.ok, true);

  const map = buildCiQuotaMap(
    accounts,
    { visibility: 'public', sourceProvider: 'github' },
    { allocationState: ciState, rotatorState: rotState, nowMs },
  );
  assert.equal(map.accounts.length, 3);
  assert.equal(map.balancing_summary.weights_differentiated, true);
  assert.ok(map.by_provider.some((p) => p.provider === 'circleci' && p.known_remaining_quota === 28400));
});

test('selectBestLocalWorker deterministically prioritizes online idle workers, CPU capacity, platform/arch normalization, and capability filtering', () => {
  const workers = [
    { worker_id: 'offline-mac', platform: 'darwin', arch: 'x64', cpus: 8, status: 'offline', online: false, capabilities: ['git', 'node'] },
    { worker_id: 'draining-linux', platform: 'linux', arch: 'x64', cpus: 16, status: 'draining', online: true, capabilities: ['git', 'node', 'docker'] },
    { worker_id: 'busy-linux', platform: 'linux', arch: 'x64', cpus: 8, status: 'busy', online: true, current_job_id: 'ljob_1', capabilities: ['git', 'node', 'docker'] },
    { worker_id: 'idle-mac-small', platform: 'darwin', arch: 'x64', cpus: 4, status: 'idle', online: true, capabilities: ['git', 'node'] },
    { worker_id: 'idle-mac-big', platform: 'darwin', arch: 'arm64', cpus: 10, status: 'idle', online: true, capabilities: ['git', 'node', 'bun'] },
  ];

  // Idle with highest CPU wins deterministically
  const best = selectBestLocalWorker(workers, { requiredCapabilities: ['git', 'node'] });
  assert.equal(best.selected.worker_id, 'idle-mac-big');
  assert.equal(best.onlineCount, 3);
  assert.equal(best.idleCount, 2);
  assert.equal(best.fallbackReason, null);

  // Platform/arch normalization: macos + amd64 matches darwin + x64
  const macIntel = selectBestLocalWorker(workers, { requiredPlatform: 'macos', requiredArch: 'amd64' });
  assert.equal(macIntel.selected.worker_id, 'idle-mac-small');

  // Capability requiring docker only matches busy-linux; queues when allowBusy=true, falls back when allowBusy=false
  const dockerQueue = selectBestLocalWorker(workers, { requiredCapabilities: ['docker'], allowBusy: true });
  assert.equal(dockerQueue.selected.worker_id, 'busy-linux');
  assert.equal(dockerQueue.queuedBehindActiveJob, true);

  const dockerNoQueue = selectBestLocalWorker(workers, { requiredCapabilities: ['docker'], allowBusy: false });
  assert.equal(dockerNoQueue.selected, null);
  assert.equal(dockerNoQueue.fallbackReason, 'all_local_workers_busy');

  // Missing capability triggers local_worker_capability_mismatch
  const gpu = selectBestLocalWorker(workers, { requiredCapabilities: ['cuda'] });
  assert.equal(gpu.selected, null);
  assert.equal(gpu.fallbackReason, 'local_worker_capability_mismatch');

  // No online workers triggers no_online_local_worker
  const none = selectBestLocalWorker([workers[0]]);
  assert.equal(none.selected, null);
  assert.equal(none.fallbackReason, 'no_online_local_worker');
});

test('buildLocalMachineWorkspacePlan & buildFmrlCloudWorkspacePlan enforce cloud-first scarcity-tiered priority, local-compute minimization, and explicit local pinning', () => {
  const accountsWithSandbox = [
    makeAccount('circleci', 'TODADJP'),
    makeAccount('daytona', 'DAYTONA_1'),
    makeAccount('github', 'DINILMUSICK', { metadata: { plan_tier: 'free' } }),
    makeAccount('cloudflare', 'CF_1'),
    makeAccount('neon', 'NEON_1'),
    makeAccount('google', 'KEY_1'),
  ];
  const accountsWithoutSandbox = [
    makeAccount('circleci', 'TODADJP'),
    makeAccount('github', 'DINILMUSICK', { metadata: { plan_tier: 'free' } }),
    makeAccount('cloudflare', 'CF_1'),
    makeAccount('neon', 'NEON_1'),
    makeAccount('google', 'KEY_1'),
  ];
  const onlineWorkers = [
    {
      worker_id: 'Monking-MacMini-1-darwin-x64',
      hostname: 'Monking-MacMini-1.local',
      platform: 'darwin',
      arch: 'x64',
      cpus: 4,
      status: 'idle',
      online: true,
      capabilities: ['git', 'node'],
      workspace_root: '/Users/dinil/atax-workspaces',
    },
  ];

  assert.equal(FMRL_WORKLOAD_CLASSES.ci_standard.codespacesAllowed, false);
  assert.deepEqual(FMRL_WORKLOAD_CLASSES.local_machine_cli.priorityOrder, [
    'cloud_sandbox',
    'scarce_interactive_cloud',
    'github_codespaces',
    'local_daemon',
  ]);
  assert.ok(FMRL_EXECUTION_PRIORITY_POLICY.rules.length >= 4);

  // 1. local_machine_cli with cloud sandbox + Codespaces + online local worker -> picks Tier 2 cloud_sandbox FIRST
  const sandboxPlan = buildFmrlCloudWorkspacePlan(accountsWithSandbox, {
    repository: 'dinilmusick/ATAX',
    branch: 'feat/cloud-first',
    workloadType: 'local_machine_cli',
    localWorkers: onlineWorkers,
  });
  assert.equal(sandboxPlan.cloudFirstReady, true);
  assert.equal(sandboxPlan.cloud_first_applied, true);
  assert.equal(sandboxPlan.local_compute_minimized, true);
  assert.equal(sandboxPlan.localMachineWorkspace.selectedPlane, 'cloud_sandbox');
  assert.equal(sandboxPlan.localMachineWorkspace.selectedTier, 'TIER_2_CLOUD_SANDBOX');
  assert.equal(sandboxPlan.localMachineWorkspace.service_tier, 'cloud_sandbox');
  assert.equal(sandboxPlan.localMachineWorkspace.selectedCloudSandbox.provider, 'daytona');
  assert.equal(sandboxPlan.localMachineWorkspace.codespacesTokensSaved, true);
  assert.equal(sandboxPlan.recommendedExecutionRoute.selectedPlane, 'cloud_sandbox');

  // 2. local_machine_cli with NO cloud sandbox but Codespaces + online local worker -> picks Tier 3 Codespaces (minimizes local compute)
  const codespacesPlan = buildFmrlCloudWorkspacePlan(accountsWithoutSandbox, {
    repository: 'dinilmusick/ATAX',
    branch: 'feat/cloud-first',
    requiresLocalMachine: true,
    localWorkers: onlineWorkers,
  });
  assert.equal(codespacesPlan.cloud_first_applied, true);
  assert.equal(codespacesPlan.local_compute_minimized, true);
  assert.equal(codespacesPlan.localMachineWorkspace.selectedPlane, 'github_codespaces');
  assert.equal(codespacesPlan.localMachineWorkspace.selectedTier, 'TIER_3_SCARCE_INTERACTIVE_CLOUD');
  assert.equal(codespacesPlan.localMachineWorkspace.service_tier, 'scarce_interactive_cloud');
  assert.equal(codespacesPlan.localMachineWorkspace.fallbackUsed, true);
  assert.equal(codespacesPlan.recommendedExecutionRoute.selectedPlane, 'github_codespaces');
  assert.equal(codespacesPlan.recommendedExecutionRoute.invocation.operation, 'atax_github_codespace_create');

  // 3. Explicit requiresLocalOnly: true pins Tier 4 local_daemon even when cloud sandboxes & Codespaces exist
  const pinnedLocalPlan = buildFmrlCloudWorkspacePlan(accountsWithSandbox, {
    repository: 'dinilmusick/ATAX',
    branch: 'feat/local-only',
    requiresLocalOnly: true,
    localWorkers: onlineWorkers,
  });
  assert.equal(pinnedLocalPlan.localWorkerFirstReady, true);
  assert.equal(pinnedLocalPlan.cloud_first_applied, false);
  assert.equal(pinnedLocalPlan.local_compute_minimized, false);
  assert.equal(pinnedLocalPlan.localMachineWorkspace.selectedPlane, 'local_daemon');
  assert.equal(pinnedLocalPlan.localMachineWorkspace.selectedTier, 'TIER_4_LOCAL_COMPUTE_PINNED');
  assert.equal(pinnedLocalPlan.localMachineWorkspace.primaryInvocation.operation, 'atax_compute_local_job_submit');
  assert.equal(pinnedLocalPlan.localMachineWorkspace.primaryInvocation.input.workerId, 'Monking-MacMini-1-darwin-x64');

  // 4. local_machine_cli with NO cloud options at all -> falls back to Tier 4 local_daemon
  const localFallbackPlan = buildLocalMachineWorkspacePlan([], {
    repository: 'dinilmusick/ATAX',
    localWorkers: onlineWorkers,
  });
  assert.equal(localFallbackPlan.selectedPlane, 'local_daemon');
  assert.equal(localFallbackPlan.selectedTier, 'TIER_4_LOCAL_COMPUTE');
  assert.equal(localFallbackPlan.fallbackUsed, true);
  assert.equal(localFallbackPlan.fallbackReason, 'no_cloud_sandbox_or_interactive_cloud_available');

  // 5. local_machine_cli with explicit forceCodespaces -> selects Codespaces with explicit_codespaces_override
  const forcedPlan = buildLocalMachineWorkspacePlan(accountsWithSandbox, {
    repository: 'dinilmusick/ATAX',
    localWorkers: onlineWorkers,
    forceCodespaces: true,
  });
  assert.equal(forcedPlan.selectedPlane, 'github_codespaces');
  assert.equal(forcedPlan.fallbackReason, 'explicit_codespaces_override');

  // 6. ci_standard with both local workers and Codespaces available -> routes strictly to Tier 1 CI (CircleCI), never Codespaces
  const ciPlan = buildFmrlCloudWorkspacePlan(accountsWithSandbox, {
    repository: 'dinilmusick/ATAX',
    branch: 'main',
    workloadType: 'ci_standard',
    localWorkers: onlineWorkers,
  });
  assert.equal(ciPlan.recommendedExecutionRoute.workloadType, 'ci_standard');
  assert.equal(ciPlan.recommendedExecutionRoute.selectedPlane, 'external_ci');
  assert.equal(ciPlan.recommendedExecutionRoute.selectedAccount.provider, 'circleci');
  assert.equal(ciPlan.recommendedExecutionRoute.service_tier, 'abundant_ci');
  assert.equal(ciPlan.recommendedExecutionRoute.codespacesDisallowedForStandardCi, true);
  assert.equal(ciPlan.recommendedExecutionRoute.codespacesTokensSaved, true);
});
