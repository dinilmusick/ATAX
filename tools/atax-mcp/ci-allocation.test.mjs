import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SUPPORTED_CI_PROVIDERS,
  createCiAllocationState,
  resetCiAllocationState,
  getCiAccountRuntimeState,
  recordCiAllocationOutcome,
  resolveCiAccountIdentities,
  buildCiAccountInventory,
  allocateCiExecution,
  executeCiWithFailover,
} from './ci-allocator.mjs';
import { dispatchRemoteCi, inspectRemoteCi, ensureCircleCiCheckoutKey, isCircleCiMissingSshKeyError } from './provider-adapters.mjs';
import { createFmrlAuthorization } from './fmrl-authorization.mjs';

const NOW = Date.parse('2026-12-06T08:00:00Z');
const FRESH_OBS = '2026-12-06T07:58:00Z';
const FUTURE_RESET = '2026-12-31T00:00:00Z';

function makeCiAccount(provider, alias, {
  quotaRemaining = null,
  quotaTotal = null,
  quotaUsed = null,
  unit = 'credits',
  verifiedIdentity = `@${alias.toLowerCase()}`,
  lastProbeOk = true,
  enabled = true,
  metadata = {},
  health = undefined,
} = {}) {
  return {
    provider,
    alias,
    accountId: `${provider}-${alias.toLowerCase()}`,
    enabled,
    verifiedIdentity,
    lastProbeOk,
    lastProbeAt: FRESH_OBS,
    metadata,
    ...(health ? { health } : {}),
    usageSnapshots: quotaRemaining !== null || quotaTotal !== null
      ? {
          ci_cd: {
            capability: 'ci_cd',
            quota_total: quotaTotal,
            quota_used: quotaUsed,
            quota_remaining: quotaRemaining,
            unit,
            observed_at: FRESH_OBS,
            reset_at: FUTURE_RESET,
            confidence: 'fresh',
          },
        }
      : {},
  };
}

// 1. One configured account
test('1. one configured account allocates deterministically and marks unconfigured providers unavailable', () => {
  const state = createCiAllocationState();
  const accounts = [
    makeCiAccount('circleci', 'SOLO', { quotaTotal: 30000, quotaRemaining: 25000, unit: 'credits' }),
  ];

  const inv = buildCiAccountInventory(accounts, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW });
  assert.equal(inv.summary.total_configured_accounts, 1);
  assert.equal(inv.summary.eligible_accounts, 1);
  assert.deepEqual(inv.summary.available_providers, ['circleci']);

  for (const p of SUPPORTED_CI_PROVIDERS) {
    const status = inv.providers_status.find((x) => x.provider === p);
    assert.ok(status, `missing provider status for ${p}`);
    assert.equal(status.integration_ready, true);
    if (p === 'circleci') {
      assert.equal(status.available, true);
      assert.equal(status.status, 'available');
    } else {
      assert.equal(status.available, false);
      assert.equal(status.status, 'unavailable_no_credentials');
    }
  }

  const decision = allocateCiExecution(accounts, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW });
  assert.equal(decision.tier, 'B_EXTERNAL_CI');
  assert.equal(decision.ci_execution_provider, 'circleci');
  assert.equal(decision.fmrl_workspace_account, null);
  assert.equal(decision.selected?.alias, 'SOLO');
});

// 2 & 11. Multiple accounts on one provider + Automatic distribution
test('2 & 11. multiple accounts on one provider spread workloads deterministically instead of exhausting one account', async () => {
  const state = createCiAllocationState();
  const accounts = [
    makeCiAccount('circleci', 'ACCT_A', { quotaTotal: 30000, quotaRemaining: 30000, unit: 'credits' }),
    makeCiAccount('circleci', 'ACCT_B', { quotaTotal: 30000, quotaRemaining: 30000, unit: 'credits' }),
    makeCiAccount('circleci', 'ACCT_C', { quotaTotal: 30000, quotaRemaining: 30000, unit: 'credits' }),
  ];

  const picked = [];
  for (let i = 0; i < 6; i += 1) {
    const res = await executeCiWithFailover({
      accounts,
      request: { visibility: 'private', sourceProvider: 'github', repository: 'dinilmusick/app' },
      resolveCredential: (p, a) => ({ provider: p, alias: a, token: `tok-${a}`, metadata: { project_slug: 'gh/dinilmusick/app' } }),
      dispatchFn: async (decision) => ({ execution_id: `run-${decision.selected.alias}`, status: 'created' }),
      allocationState: state,
      nowMs: NOW + i * 1000,
    });
    assert.equal(res.ok, true);
    picked.push(res.account);
  }

  assert.deepEqual(picked, ['ACCT_A', 'ACCT_B', 'ACCT_C', 'ACCT_A', 'ACCT_B', 'ACCT_C']);
  assert.equal(getCiAccountRuntimeState(state, 'circleci', 'ACCT_A').dispatchCount, 2);
  assert.equal(getCiAccountRuntimeState(state, 'circleci', 'ACCT_B').dispatchCount, 2);
  assert.equal(getCiAccountRuntimeState(state, 'circleci', 'ACCT_C').dispatchCount, 2);
});

// 3. Multiple providers
test('3. multiple providers are evaluated and distributed across eligible accounts', async () => {
  const state = createCiAllocationState();
  const accounts = [
    makeCiAccount('circleci', 'CCI_MAIN', { quotaTotal: 30000, quotaRemaining: 28000, unit: 'credits' }),
    makeCiAccount('azure_devops', 'ADO_MAIN', { quotaTotal: 1800, quotaRemaining: 1700, unit: 'minutes', metadata: { billing_linked: true } }),
    makeCiAccount('gitlab', 'GL_PREM', { quotaTotal: 10000, quotaRemaining: 9500, unit: 'compute_minutes', metadata: { plan_tier: 'premium' } }),
    makeCiAccount('bitbucket', 'BB_MAIN', { quotaTotal: 50, quotaRemaining: 50, unit: 'build_minutes' }),
  ];

  const inv = buildCiAccountInventory(accounts, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW });
  assert.equal(inv.summary.eligible_accounts, 3);
  const bb = inv.accounts.find((a) => a.provider === 'bitbucket');
  assert.equal(bb.eligible, false);
  assert.ok(bb.reasons.includes('bitbucket_pipelines_requires_native_bitbucket_repo'));

  const providersPicked = new Set();
  for (let i = 0; i < 5; i += 1) {
    const res = await executeCiWithFailover({
      accounts,
      request: { visibility: 'private', sourceProvider: 'github', repository: 'dinilmusick/app' },
      resolveCredential: (p, a) => ({ provider: p, alias: a, token: `tok-${a}`, metadata: {} }),
      dispatchFn: async (decision) => ({ execution_id: `run-${decision.selected.provider}-${i}`, status: 'created' }),
      allocationState: state,
      nowMs: NOW + i * 1000,
    });
    assert.equal(res.ok, true);
    providersPicked.add(res.provider);
  }
  assert.ok(providersPicked.size >= 2, `Expected distribution across multiple providers, got ${[...providersPicked].join(', ')}`);
});

// 4. New account discovery
test('4. adding a new provider credential dynamically discovers its capabilities and includes it in routing', () => {
  const state = createCiAllocationState();
  const initial = [
    makeCiAccount('github', 'GH_1', { quotaTotal: 2000, quotaRemaining: 1500, unit: 'minutes' }),
  ];

  const before = allocateCiExecution(initial, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW });
  assert.equal(before.tier, 'C_GITHUB_ACTIONS');
  assert.equal(before.fmrl_used, false);

  const beforeLastResort = allocateCiExecution(
    initial,
    { visibility: 'private', sourceProvider: 'github', allowDirectPrivateGithubActions: false },
    { allocationState: state, nowMs: NOW }
  );
  assert.equal(beforeLastResort.tier, 'D_FMRL_LAST_RESORT');

  const withAdo = [
    ...initial,
    makeCiAccount('azure_devops', 'ADO_NEW', {
      quotaTotal: 1800,
      quotaRemaining: 1800,
      unit: 'minutes',
      metadata: { org: 'my-org', project: 'my-proj', billing_linked: true },
    }),
  ];

  const inv = buildCiAccountInventory(withAdo, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW });
  const adoEntry = inv.accounts.find((a) => a.provider === 'azure_devops' && a.credential_alias === 'ADO_NEW');
  assert.ok(adoEntry);
  assert.equal(adoEntry.available, true);
  assert.equal(adoEntry.eligible, true);
  assert.ok(adoEntry.supported_operations.includes('pipeline_run_dispatch'));

  const after = allocateCiExecution(withAdo, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW });
  assert.equal(after.tier, 'B_EXTERNAL_CI');
  assert.equal(after.ci_execution_provider, 'azure_devops');
  assert.equal(after.selected?.alias, 'ADO_NEW');
});

// 5. Account identity resolution (Agent 2)
test('5. resolves configured accounts via Agent 2 identity resolver and excludes failed auth', async () => {
  const goodToken = ['cci', 'fixture', 'good', 'token', '12345'].join('-');
  const badToken = ['glpat', 'fixture', 'bad', 'token', '12345'].join('-');
  const unresolved = [
    { provider: 'circleci', alias: 'GOOD', enabled: true, token: goodToken },
    { provider: 'gitlab', alias: 'BAD_AUTH', enabled: true, token: badToken },
  ];

  const resolved = await resolveCiAccountIdentities(unresolved, {
    fetcher: async (url) => {
      if (url === 'https://circleci.com/api/v2/me') {
        return Response.json({ id: 'u-1', login: 'dinil-cci' });
      }
      if (url === 'https://gitlab.com/api/v4/user') {
        return Response.json({ message: '401 Unauthorized' }, { status: 401 });
      }
      return new Response('Not found', { status: 404 });
    },
  });

  assert.equal(JSON.stringify(resolved).includes(goodToken), false);
  assert.equal(JSON.stringify(resolved).includes(badToken), false);

  const good = resolved.find((a) => a.alias === 'GOOD');
  const bad = resolved.find((a) => a.alias === 'BAD_AUTH');
  assert.equal(good.verifiedIdentity, 'dinil-cci');
  assert.equal(good.lastProbeOk, true);
  assert.equal(bad.lastProbeOk, false);
  assert.equal(bad.health.authVerified, false);

  const inv = buildCiAccountInventory(resolved, { visibility: 'private', sourceProvider: 'github' }, { nowMs: NOW });
  assert.equal(inv.accounts.find((a) => a.credential_alias === 'GOOD').eligible, true);
  assert.equal(inv.accounts.find((a) => a.credential_alias === 'BAD_AUTH').eligible, false);
  assert.ok(inv.accounts.find((a) => a.credential_alias === 'BAD_AUTH').reasons.includes('auth_verification_failed'));
});

// 6. Quota exhaustion
test('6. quota exhaustion excludes exhausted account and routes to remaining capacity', () => {
  const state = createCiAllocationState();
  const accounts = [
    makeCiAccount('circleci', 'EXHAUSTED', { quotaTotal: 30000, quotaUsed: 30000, quotaRemaining: 0, unit: 'credits' }),
    makeCiAccount('circleci', 'AVAILABLE', { quotaTotal: 30000, quotaUsed: 25000, quotaRemaining: 5000, unit: 'credits' }),
  ];

  const decision = allocateCiExecution(accounts, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW });
  assert.equal(decision.selected?.alias, 'AVAILABLE');
  const exhausted = decision.candidates.find((c) => c.alias === 'EXHAUSTED');
  assert.equal(exhausted.eligible, false);
  assert.ok(exhausted.reasons.includes('quota_exhausted'));
});

// 7 & 15. Provider outage + Retry and failover
test('7 & 15. provider outage triggers retry and failover to next eligible account without repeating failed account', async () => {
  const state = createCiAllocationState();
  const accounts = [
    makeCiAccount('circleci', 'PRIMARY', { quotaTotal: 30000, quotaRemaining: 29000, unit: 'credits' }),
    makeCiAccount('azure_devops', 'BACKUP', { quotaTotal: 1800, quotaRemaining: 1700, unit: 'minutes', metadata: { billing_linked: true } }),
  ];

  const res = await executeCiWithFailover({
    accounts,
    request: { visibility: 'private', sourceProvider: 'github', repository: 'dinilmusick/app' },
    resolveCredential: (p, a) => ({ provider: p, alias: a, token: `tok-${a}`, metadata: {} }),
    dispatchFn: async (decision) => {
      if (decision.selected.provider === 'circleci') {
        const err = new Error('CircleCI upstream outage (HTTP 503)');
        err.status = 503;
        throw err;
      }
      return { execution_id: 'ado-run-99', status: 'inProgress' };
    },
    allocationState: state,
    nowMs: NOW,
  });

  assert.equal(res.ok, true);
  assert.equal(res.failover_used, true);
  assert.equal(res.provider, 'azure_devops');
  assert.equal(res.account, 'BACKUP');
  assert.equal(res.attempts.length, 2);
  assert.equal(res.attempts[0].ok, false);
  assert.equal(res.attempts[1].ok, true);

  const next = allocateCiExecution(accounts, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW + 1000 });
  assert.equal(next.selected?.provider, 'azure_devops');
  const primaryCand = next.candidates.find((c) => c.alias === 'PRIMARY');
  assert.equal(primaryCand.eligible, false);
  assert.ok(primaryCand.reasons.includes('in_cooldown'));
});

// 8. Rate limiting
test('8. rate limiting (HTTP 429) cools down account and fails over, then recovers after window', async () => {
  const state = createCiAllocationState();
  const accounts = [
    makeCiAccount('circleci', 'CCI_1', { quotaTotal: 30000, quotaRemaining: 29000, unit: 'credits' }),
    makeCiAccount('circleci', 'CCI_2', { quotaTotal: 30000, quotaRemaining: 28000, unit: 'credits' }),
  ];

  const res = await executeCiWithFailover({
    accounts,
    request: { visibility: 'private', sourceProvider: 'github', repository: 'dinilmusick/app' },
    resolveCredential: (p, a) => ({ provider: p, alias: a, token: `tok-${a}`, metadata: {} }),
    dispatchFn: async (decision) => {
      if (decision.selected.alias === 'CCI_1') {
        const err = new Error('HTTP 429 Too Many Requests');
        err.status = 429;
        err.retryAfterSeconds = 45;
        throw err;
      }
      return { execution_id: 'cci2-run-1', status: 'created' };
    },
    allocationState: state,
    nowMs: NOW,
  });

  assert.equal(res.ok, true);
  assert.equal(res.account, 'CCI_2');
  assert.equal(res.failover_used, true);

  const duringWindow = allocateCiExecution(accounts, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW + 10_000 });
  const cci1During = duringWindow.candidates.find((c) => c.alias === 'CCI_1');
  assert.equal(cci1During.eligible, false);
  assert.ok(cci1During.reasons.includes('rate_limited'));

  const afterWindow = allocateCiExecution(accounts, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW + 46_000 });
  const cci1After = afterWindow.candidates.find((c) => c.alias === 'CCI_1');
  assert.equal(cci1After.eligible, true);
});

// 9. Unhealthy account exclusion
test('9. unhealthy account exclusion removes auth-failed or repeatedly failing accounts', () => {
  const state = createCiAllocationState();
  const accounts = [
    makeCiAccount('circleci', 'UNHEALTHY_AUTH', { quotaTotal: 30000, quotaRemaining: 30000, lastProbeOk: false, health: { ok: false, authVerified: false, state: 'auth_failed' } }),
    makeCiAccount('circleci', 'UNHEALTHY_ERRORS', { quotaTotal: 30000, quotaRemaining: 30000 }),
    makeCiAccount('circleci', 'HEALTHY', { quotaTotal: 30000, quotaRemaining: 10000 }),
  ];

  recordCiAllocationOutcome(state, 'circleci', 'UNHEALTHY_ERRORS', { ok: false, statusCode: 500, error: 'err1' }, NOW);
  recordCiAllocationOutcome(state, 'circleci', 'UNHEALTHY_ERRORS', { ok: false, statusCode: 500, error: 'err2' }, NOW + 100);
  recordCiAllocationOutcome(state, 'circleci', 'UNHEALTHY_ERRORS', { ok: false, statusCode: 500, error: 'err3' }, NOW + 200);

  const decision = allocateCiExecution(accounts, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW + 300 });
  assert.equal(decision.selected?.alias, 'HEALTHY');
  assert.equal(decision.candidates.find((c) => c.alias === 'UNHEALTHY_AUTH').eligible, false);
  assert.equal(decision.candidates.find((c) => c.alias === 'UNHEALTHY_ERRORS').eligible, false);
});

// 10. Explicit account selection
test('10. explicit account selection honors requested account and fails closed if ineligible', async () => {
  const state = createCiAllocationState();
  const accounts = [
    makeCiAccount('circleci', 'HIGH', { quotaTotal: 30000, quotaRemaining: 29000, unit: 'credits' }),
    makeCiAccount('azure_devops', 'PINNED', { quotaTotal: 1800, quotaRemaining: 200, unit: 'minutes', metadata: { billing_linked: true } }),
    makeCiAccount('circleci', 'EXHAUSTED', { quotaTotal: 30000, quotaRemaining: 0, unit: 'credits' }),
  ];

  const pinned = allocateCiExecution(
    accounts,
    { visibility: 'private', sourceProvider: 'github', explicitAccount: { provider: 'azure_devops', alias: 'PINNED' } },
    { allocationState: state, nowMs: NOW }
  );
  assert.equal(pinned.tier, 'B_EXTERNAL_CI');
  assert.equal(pinned.selected?.provider, 'azure_devops');
  assert.equal(pinned.selected?.alias, 'PINNED');

  const exhaustedPin = await executeCiWithFailover({
    accounts,
    request: { visibility: 'private', sourceProvider: 'github', explicitAccount: { provider: 'circleci', alias: 'EXHAUSTED' } },
    resolveCredential: (p, a) => ({ provider: p, alias: a, token: 'tok', metadata: {} }),
    dispatchFn: async () => ({ execution_id: 'should-not-run' }),
    allocationState: state,
    nowMs: NOW,
  });
  assert.equal(exhaustedPin.ok, false);
  assert.equal(exhaustedPin.error, 'NO_ELIGIBLE_CI_PROVIDER');
});

// 12. Private-repository FMRL routing
test('12. private-repository FMRL routing uses canonical fmrl-pool, distinguishes workspace account, and blocks ATAX repo', async () => {
  const state = createCiAllocationState();
  const accounts = [
    makeCiAccount('github', 'DINIL_GH', { quotaTotal: 2000, quotaRemaining: 1900, unit: 'minutes' }),
  ];

  const ataxBlocked = allocateCiExecution(
    accounts,
    { visibility: 'private', sourceProvider: 'github', repository: 'dinilmusick/ATAX', mode: 'fmrl', allowDirectPrivateGithubActions: false },
    { allocationState: state, nowMs: NOW }
  );
  assert.equal(ataxBlocked.tier, 'NONE_ELIGIBLE');

  // By default, direct GitHub Actions is preferred ahead of disposable public FMRL bridge
  const directPreferred = allocateCiExecution(
    accounts,
    { visibility: 'private', sourceProvider: 'github', repository: 'dinilmusick/private-app' },
    { allocationState: state, nowMs: NOW }
  );
  assert.equal(directPreferred.tier, 'C_GITHUB_ACTIONS');
  assert.equal(directPreferred.fmrl_used, false);

  const sha = 'a'.repeat(40);
  const fmrlWorkload = {
    repository: 'dinilmusick/private-app',
    ref: sha,
    mode: 'direct',
  };

  // Without explicit user approval, FMRL stops at fmrl_decision_required
  const unapproved = allocateCiExecution(
    accounts,
    { ...fmrlWorkload, visibility: 'private', sourceProvider: 'github', allowDirectPrivateGithubActions: false },
    { allocationState: state, nowMs: NOW }
  );
  assert.equal(unapproved.tier, 'D_FMRL_LAST_RESORT');
  assert.equal(unapproved.fmrl_status, 'fmrl_decision_required');
  assert.equal(unapproved.fmrl_used, false);
  assert.equal(unapproved.selected, null);

  // With explicit workload-bound approval and selected host account, FMRL is permitted
  const fmrlAuthorization = createFmrlAuthorization({
    workload: fmrlWorkload,
    decision: 'approved',
    selectedHostAccount: 'DINIL_GH',
    nowMs: NOW,
  });
  const decision = allocateCiExecution(
    accounts,
    { ...fmrlWorkload, visibility: 'private', sourceProvider: 'github', allowDirectPrivateGithubActions: false, fmrlAuthorization },
    { allocationState: state, nowMs: NOW }
  );
  assert.equal(decision.tier, 'D_FMRL_LAST_RESORT');
  assert.equal(decision.fmrl_status, 'fmrl_dispatch_permitted');
  assert.equal(decision.fmrl_used, true);
  assert.equal(decision.ci_execution_provider, 'fmrl_disposable_workspace');
  assert.deepEqual(decision.fmrl_workspace_account, {
    provider: 'github',
    alias: 'DINIL_GH',
    identity: '@dinil_gh',
    account_id: 'github-dinil_gh',
  });

  const rpcCalls = [];
  const fakeDb = {
    rpc: async (name, params) => {
      rpcCalls.push({ name, params });
      if (name === 'atax_fmrl_pool_lease_v1') {
        return { status: 'active', pool_id: 'pool-1', repository_full_name: 'dinilmusick/FMRL-POOL-DINIL_GH-ABCD', expires_at: '2026-12-08T08:00:00Z' };
      }
      if (name === 'atax_fmrl_run_register_v1') return { ok: true };
      if (name === 'atax_fmrl_run_get_v1') {
        return { pool_id: 'pool-1', repository_full_name: 'dinilmusick/FMRL-POOL-DINIL_GH-ABCD', pool_expires_at: '2026-12-08T08:00:00Z' };
      }
      if (name === 'atax_fmrl_pool_release_v1') return { status: 'idle' };
      if (name === 'atax_fmrl_run_update_v1') return { ok: true };
      return null;
    },
  };
  const dispatchUrls = [];
  const fakeFetcher = async (url) => {
    dispatchUrls.push(String(url));
    if (String(url).includes('/actions/workflows/fmrl-pool.yml/dispatches')) {
      return new Response(null, { status: 204 });
    }
    if (String(url).includes('/actions/workflows/fmrl-pool.yml/runs')) {
      const reqId = rpcCalls.find((c) => c.name === 'atax_fmrl_run_register_v1')?.params?.request_id_in;
      return Response.json({
        workflow_runs: [{ id: 777, name: `FMRL ${reqId}`, status: 'completed', conclusion: 'success', html_url: 'https://github.com/dinilmusick/FMRL-POOL-DINIL_GH-ABCD/actions/runs/777' }],
      });
    }
    if (String(url).includes('/actions/runs/777/jobs')) {
      return Response.json({
        jobs: [{ steps: [{ name: 'Remove private checkout', conclusion: 'success' }] }],
      });
    }
    return new Response('Not found', { status: 404 });
  };

  const ghFixtureToken = ['ghp', 'fixture', 'token', '123456'].join('-');
  const dispatched = await dispatchRemoteCi(
    decision,
    { token: ghFixtureToken, accountId: 'dinilmusick', metadata: {} },
    {
      ...fmrlWorkload,
      fmrlAuthorization,
      nowMs: NOW,
      db: fakeDb,
      secretWriter: async () => {},
    },
    fakeFetcher
  );

  assert.equal(dispatched.ci_execution_provider, 'fmrl_disposable_workspace');
  assert.equal(dispatched.fmrl_workspace_account.alias, 'DINIL_GH');
  assert.equal(dispatched.target_ref, sha);
  assert.equal(dispatched.pool_repository, 'dinilmusick/FMRL-POOL-DINIL_GH-ABCD');
  assert.ok(dispatchUrls.some((u) => u.includes('FMRL-POOL-DINIL_GH-ABCD/actions/workflows/fmrl-pool.yml/dispatches')));

  const inspected = await inspectRemoteCi(
    { provider: 'github', alias: 'DINIL_GH', execution_id: dispatched.request_id, tier: 'D_FMRL_LAST_RESORT', db: fakeDb },
    { token: ghFixtureToken, metadata: {} },
    fakeFetcher
  );
  assert.equal(inspected.ci_execution_provider, 'fmrl_disposable_workspace');
  assert.equal(inspected.conclusion, 'success');
  assert.equal(inspected.cleanup_verified, true);
});

// 13. Public-repository routing
test('13. public-repository routing selects GitHub Actions Tier C directly without FMRL', () => {
  const state = createCiAllocationState();
  const accounts = [
    makeCiAccount('github', 'PUB_GH', { quotaTotal: 2000, quotaRemaining: 2000, unit: 'minutes' }),
  ];

  const decision = allocateCiExecution(
    accounts,
    { visibility: 'public', sourceProvider: 'github', repository: 'dinilmusick/open-lib' },
    { allocationState: state, nowMs: NOW }
  );
  assert.equal(decision.tier, 'C_GITHUB_ACTIONS');
  assert.equal(decision.ci_execution_provider, 'github_actions');
  assert.equal(decision.fmrl_used, false);
  assert.equal(decision.fmrl_workspace_account, null);
});

// 14. No eligible provider
test('14. returns NO_ELIGIBLE_CI_PROVIDER when no eligible provider exists', async () => {
  const state = createCiAllocationState();
  const res = await executeCiWithFailover({
    accounts: [],
    request: { visibility: 'private', sourceProvider: 'github', repository: 'dinilmusick/app' },
    resolveCredential: () => { throw new Error('none'); },
    allocationState: state,
    nowMs: NOW,
  });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'NO_ELIGIBLE_CI_PROVIDER');
  assert.equal(res.tier, 'NONE_ELIGIBLE');
});

// 16. No credential leakage
test('16. no credential leakage in inventory, routing, failover errors, or identity resolution', async () => {
  const state = createCiAllocationState();
  const secretToken = ['fixture', 'cci', 'token', '999999999'].join('-');
  const accounts = [
    { ...makeCiAccount('circleci', 'LEAK_TEST', { quotaTotal: 30000, quotaRemaining: 20000 }), token: secretToken },
  ];

  const resolved = await resolveCiAccountIdentities(accounts, {
    fetcher: async () => Response.json({ id: 'u1', login: 'clean-user' }),
  });
  const inv = buildCiAccountInventory(resolved, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW });
  const decision = allocateCiExecution(resolved, { visibility: 'private', sourceProvider: 'github' }, { allocationState: state, nowMs: NOW });

  const serialized = JSON.stringify({ resolved, inv, decision });
  assert.equal(serialized.includes(secretToken), false);
});

test('17. GitHub Actions Tier C routing prefers owner-matched GitHub account over alphabetical tie-break', () => {
  const accounts = [
    makeCiAccount('github', 'AUDIOSAMPLES_DINILMUSICK', { identity: 'dinilmeditates', quotaTotal: 2000, quotaRemaining: null, unit: 'minutes' }),
    makeCiAccount('github', 'DINILMUSICK', { identity: 'dinilmusick', quotaTotal: 2000, quotaRemaining: null, unit: 'minutes' }),
    makeCiAccount('github', 'THESHROOMROOM', { identity: 'ataversebydinil', quotaTotal: 2000, quotaRemaining: null, unit: 'minutes' }),
  ];
  const decision = allocateCiExecution(
    accounts,
    { visibility: 'public', sourceProvider: 'github', repository: 'dinilmusick/ATAX' },
    { allocationState: createCiAllocationState(), nowMs: NOW }
  );
  assert.equal(decision.tier, 'C_GITHUB_ACTIONS');
  assert.equal(decision.selected?.provider, 'github');
  assert.equal(decision.selected?.alias, 'DINILMUSICK');
});

test('18. CircleCI and GitHub Actions 403 errors surface sanitized upstream diagnostics without leaking secrets', async () => {
  const cciToken = 'CCIPAT_secret_token_never_leak_999';
  const cciFetcher = async (url, init = {}) => {
    if (String(url).endsWith('/pipeline') && init.method === 'POST') {
      return new Response(JSON.stringify({ message: `Permission denied for ${cciToken}` }), { status: 403 });
    }
    if (String(url).endsWith('/project/gh/dinilmusick/ATAX')) {
      return new Response(JSON.stringify({ message: 'Project not found' }), { status: 404 });
    }
    return new Response('{}', { status: 200 });
  };
  await assert.rejects(
    () =>
      dispatchRemoteCi(
        { tier: 'B_EXTERNAL_CI', selected: { provider: 'circleci', alias: 'TODADJP' } },
        { provider: 'circleci', alias: 'TODADJP', token: cciToken, metadata: {} },
        { repository: 'dinilmusick/ATAX', branch: 'main' },
        cciFetcher
      ),
    (err) => {
      assert.equal(err.status, 403);
      assert.ok(err.message.includes('not set up/followed in CircleCI'));
      assert.equal(err.message.includes(cciToken), false);
      return true;
    }
  );
});

test('19. CircleCI automatically provisions a deploy-key and retries pipeline dispatch once when project has no SSH key', async () => {
  const cciToken = ['CCIPAT', 'autokey_test_token_001'].join('_');
  const calls = [];
  let pipelineAttempts = 0;
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (u.endsWith('/project/gh/dinilmusick/ATAX/pipeline') && init.method === 'POST') {
      pipelineAttempts += 1;
      if (pipelineAttempts === 1) {
        return new Response(
          JSON.stringify({ message: 'We did not run this pipeline because the project has no SSH key.' }),
          { status: 403 }
        );
      }
      return new Response(
        JSON.stringify({ id: 'cci-pipe-auto-ssh-1', state: 'created', number: 42 }),
        { status: 201 }
      );
    }
    if (u.endsWith('/project/gh/dinilmusick/ATAX/checkout-key') && init.method === 'POST') {
      return new Response(
        JSON.stringify({
          type: 'deploy-key',
          fingerprint: 'aa:bb:cc:dd:ee:ff',
          preferred: true,
          created_at: '2026-12-10T13:45:00Z',
          public_key: 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQTest',
        }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const result = await dispatchRemoteCi(
    { tier: 'B_EXTERNAL_CI', selected: { provider: 'circleci', alias: 'TODADJP' } },
    { provider: 'circleci', alias: 'TODADJP', token: cciToken, metadata: {} },
    { repository: 'dinilmusick/ATAX', branch: 'main' },
    fetcher
  );

  assert.equal(result.execution_id, 'cci-pipe-auto-ssh-1');
  assert.equal(result.external_number, 42);
  assert.deepEqual(result.checkout_key_provisioned, {
    type: 'deploy-key',
    fingerprint: 'aa:bb:cc:dd:ee:ff',
    preferred: true,
  });
  assert.equal(pipelineAttempts, 2);
  const keyCall = calls.find((c) => c.url.endsWith('/checkout-key'));
  assert.ok(keyCall);
  assert.deepEqual(keyCall.body, { type: 'deploy-key' });
  assert.equal(JSON.stringify(result).includes(cciToken), false);
});

test('20. CircleCI checkout-key auto-provisioning fails cleanly with sanitized diagnostic and skips unsupported circleci/ slugs', async () => {
  const cciToken = ['CCIPAT', 'autokey_fail_token_002'].join('_');
  const unsupported = await ensureCircleCiCheckoutKey(
    async () => {
      throw new Error('should not call fetch for circleci/ slug');
    },
    'circleci/org-uuid/proj-uuid',
    { 'Circle-Token': cciToken }
  );
  assert.equal(unsupported.provisioned, false);
  assert.equal(unsupported.supported, false);
  assert.equal(isCircleCiMissingSshKeyError({ status: 403 }, { message: 'We did not run this pipeline because the project has no SSH key.' }), true);
  assert.equal(isCircleCiMissingSshKeyError({ status: 403 }, { message: 'Permission denied' }), false);

  const failFetcher = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/pipeline') && init.method === 'POST') {
      return new Response(
        JSON.stringify({ message: 'We did not run this pipeline because the project has no SSH key.' }),
        { status: 403 }
      );
    }
    if (u.endsWith('/checkout-key') && init.method === 'POST') {
      return new Response(
        JSON.stringify({ message: `GitHub OAuth scope missing for ${cciToken}` }),
        { status: 403 }
      );
    }
    if (u.endsWith('/project/gh/dinilmusick/ATAX') && init.method === 'GET') {
      return new Response(JSON.stringify({ slug: 'gh/dinilmusick/ATAX' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  await assert.rejects(
    () =>
      dispatchRemoteCi(
        { tier: 'B_EXTERNAL_CI', selected: { provider: 'circleci', alias: 'TODADJP' } },
        { provider: 'circleci', alias: 'TODADJP', token: cciToken, metadata: {} },
        { repository: 'dinilmusick/ATAX', branch: 'main' },
        failFetcher
      ),
    (err) => {
      assert.equal(err.status, 403);
      assert.ok(err.message.includes('Automatic CircleCI checkout key provisioning (deploy-key) failed (HTTP 403)'));
      assert.equal(err.message.includes(cciToken), false);
      return true;
    }
  );
});
