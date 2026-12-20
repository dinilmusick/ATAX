import test from 'node:test';
import assert from 'node:assert/strict';
import { routeCicdExecution } from './gravity-router.mjs';
import { executeCiWithFailover, createCiAllocationState } from './ci-allocator.mjs';
import { dispatchRemoteCi, inspectRemoteCi } from './provider-adapters.mjs';
import { executeFmrlClosedLoop } from './fmrl-orchestrator.mjs';
import { githubTools } from './github-tools.mjs';
import { unifiedTools } from './unified-tools.mjs';
import { buildStockCapabilityCatalog } from '../../shared/stock-capabilities.mjs';
import {
  FMRL_USER_APPROVAL_PROMPT,
  FMRL_STATUS,
  computeFmrlWorkloadFingerprint,
  createFmrlAuthorization,
  createFmrlReplayRegistry,
} from './fmrl-authorization.mjs';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const SHA_1 = '1111111111111111111111111111111111111111';
const SHA_2 = '2222222222222222222222222222222222222222';
const REPO_A = 'acme/private-service';
const REPO_B = 'acme/other-private-service';

function makeAccount(provider, alias, extra = {}) {
  return {
    provider,
    alias,
    accountId: `${provider}-${alias.toLowerCase()}`,
    identity: `@${alias.toLowerCase()}`,
    enabled: true,
    health: { ok: true, state: 'healthy' },
    usageSnapshots: {
      ci_cd: {
        capability: 'ci_cd',
        provider,
        alias,
        quota_total: 2000,
        quota_used: 100,
        quota_remaining: 1900,
        unit: 'minutes',
        confidence: 'authoritative',
        observed_at: new Date(NOW - 60_000).toISOString(),
      },
    },
    ...extra,
  };
}

function makeFakePoolDb(poolRepo = 'host-owner/FMRL-POOL-HOST_B-001', poolId = 'pool-fmrl-1') {
  const rpcCalls = [];
  let lastReqId = null;
  const db = {
    rpcCalls,
    getLastReqId: () => lastReqId,
    rpc: async (name, params) => {
      rpcCalls.push({ name, params });
      if (name === 'atax_fmrl_pool_lease_v1') {
        return {
          status: 'active',
          pool_id: poolId,
          repository_full_name: poolRepo,
          source_repository: params?.source_repository_in || REPO_A,
          expires_at: '2026-12-27T12:00:00.000Z',
        };
      }
      if (name === 'atax_fmrl_run_register_v1') {
        lastReqId = params.request_id_in;
        return { status: 'dispatched', request_id: lastReqId };
      }
      if (name === 'atax_fmrl_run_get_v1') {
        return {
          request_id: params.request_id_in,
          pool_id: poolId,
          account_alias: 'HOST_B',
          repository_full_name: poolRepo,
          pool_expires_at: '2026-12-27T12:00:00.000Z',
        };
      }
      if (name === 'atax_fmrl_pool_release_v1') {
        return { status: 'idle', released: true };
      }
      if (name === 'atax_fmrl_run_update_v1') {
        return { status: params.status_in };
      }
      return null;
    },
  };
  return db;
}

// 1. An eligible local provider wins over FMRL.
test('1. eligible local provider wins over FMRL', async () => {
  const accounts = [
    makeAccount('circleci', 'CIRCLE_1'),
    makeAccount('github', 'HOST_A'),
  ];
  let fetchCalled = 0;
  const result = await executeCiWithFailover({
    accounts,
    request: {
      repository: REPO_A,
      ref: SHA_1,
      visibility: 'private',
      sourceProvider: 'github',
      localRuntimeAvailable: true,
      localRuntimeAuthorized: true,
      localRuntimeSufficient: true,
    },
    resolveCredential: () => {
      throw new Error('Should not resolve remote credentials when local runtime wins');
    },
    fetcher: async () => {
      fetchCalled += 1;
      throw new Error('Should not call network');
    },
    allocationState: createCiAllocationState(),
    nowMs: NOW,
  });

  assert.equal(result.ok, true);
  assert.equal(result.tier, 'A_LOCAL_RUNTIME');
  assert.equal(result.fmrl_used, false);
  assert.equal(result.fmrl_status, FMRL_STATUS.NORMAL_PROVIDER_EXECUTION);
  assert.equal(fetchCalled, 0);
});

// 2. An eligible external CI provider wins over FMRL.
test('2. eligible external CI provider wins over FMRL', () => {
  const accounts = [
    makeAccount('circleci', 'CIRCLE_1'),
    makeAccount('github', 'HOST_A'),
  ];
  const decision = routeCicdExecution(
    accounts,
    {
      repository: REPO_A,
      ref: SHA_1,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
    },
    NOW
  );
  assert.equal(decision.tier, 'B_EXTERNAL_CI');
  assert.equal(decision.selected?.provider, 'circleci');
  assert.equal(decision.fmrl_used, false);
  assert.equal(decision.fmrl_status, FMRL_STATUS.NORMAL_PROVIDER_EXECUTION);
  assert.ok(
    decision.ranked_candidates.every((c) => c.tier !== 'D_FMRL_LAST_RESORT'),
    'FMRL must never be appended to automatic failover queue'
  );
});

// 3. An eligible permitted GitHub Actions route wins over FMRL.
test('3. eligible permitted GitHub Actions route wins over FMRL', () => {
  const accounts = [makeAccount('github', 'HOST_A')];
  const decision = routeCicdExecution(
    accounts,
    {
      repository: REPO_A,
      ref: SHA_1,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: true,
    },
    NOW
  );
  assert.equal(decision.tier, 'C_GITHUB_ACTIONS');
  assert.equal(decision.ci_execution_provider, 'github_actions');
  assert.equal(decision.fmrl_used, false);
  assert.equal(decision.fmrl_status, FMRL_STATUS.NORMAL_PROVIDER_EXECUTION);
});

// 4. FMRL is offered only when all eligible non-FMRL routes are unavailable or insufficient.
test('4. FMRL is offered only when all eligible non-FMRL routes are unavailable or insufficient', () => {
  const accounts = [
    makeAccount('circleci', 'CIRCLE_EXHAUSTED', {
      usageSnapshots: {
        ci_cd: {
          capability: 'ci_cd',
          provider: 'circleci',
          alias: 'CIRCLE_EXHAUSTED',
          quota_total: 1000,
          quota_used: 1000,
          quota_remaining: 0,
          unit: 'credits',
          confidence: 'authoritative',
          observed_at: new Date(NOW - 60_000).toISOString(),
        },
      },
    }),
    makeAccount('github', 'HOST_A'),
    makeAccount('github', 'HOST_B'),
  ];
  const decision = routeCicdExecution(
    accounts,
    {
      repository: REPO_A,
      ref: SHA_1,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      localRuntimeAvailable: false,
    },
    NOW
  );
  assert.equal(decision.tier, 'D_FMRL_LAST_RESORT');
  assert.equal(decision.fmrl_status, FMRL_STATUS.FMRL_DECISION_REQUIRED);
  assert.equal(decision.requires_user_decision, true);
  assert.equal(decision.fmrl_prompt, FMRL_USER_APPROVAL_PROMPT);
  assert.equal(decision.fmrl_used, false);
  assert.equal(decision.selected, null);
  assert.deepEqual(decision.ranked_candidates, []);
});

// 5. No user approval means no FMRL side effects.
test('5. no user approval means zero FMRL side effects', async () => {
  const accounts = [makeAccount('github', 'HOST_A')];
  let dispatchCalls = 0;
  let credCalls = 0;
  const result = await executeCiWithFailover({
    accounts,
    request: {
      repository: REPO_A,
      ref: SHA_1,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
    },
    resolveCredential: () => {
      credCalls += 1;
      return { token: 'tok-a' };
    },
    dispatchFn: async () => {
      dispatchCalls += 1;
      return { ok: true };
    },
    allocationState: createCiAllocationState(),
    nowMs: NOW,
  });

  assert.equal(result.ok, false);
  assert.equal(result.fmrl_status, FMRL_STATUS.FMRL_DECISION_REQUIRED);
  assert.equal(result.requires_user_decision, true);
  assert.equal(result.fmrl_prompt, FMRL_USER_APPROVAL_PROMPT);
  assert.equal(result.fmrl_used, false);
  assert.equal(dispatchCalls, 0);
  assert.equal(credCalls, 0);
});

// 6. Declining the prompt means no FMRL side effects.
test('6. declining the FMRL prompt stops execution with zero side effects', async () => {
  const accounts = [makeAccount('github', 'HOST_A')];
  let dispatchCalls = 0;
  const workload = { repository: REPO_A, ref: SHA_1, mode: 'direct' };
  const declined = createFmrlAuthorization({ workload, decision: 'declined', nowMs: NOW });

  const result = await executeCiWithFailover({
    accounts,
    request: {
      ...workload,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      fmrlAuthorization: declined,
    },
    resolveCredential: () => ({ token: 'tok-a' }),
    dispatchFn: async () => {
      dispatchCalls += 1;
      return { ok: true };
    },
    allocationState: createCiAllocationState(),
    nowMs: NOW,
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'FMRL_USER_DECLINED');
  assert.equal(result.fmrl_status, FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED);
  assert.equal(result.requires_user_decision, false);
  assert.equal(result.fmrl_used, false);
  assert.equal(dispatchCalls, 0);
});

// 7. Cancelling the prompt means no FMRL side effects.
test('7. cancelling the FMRL prompt stops execution with zero side effects', async () => {
  const accounts = [makeAccount('github', 'HOST_A')];
  let dispatchCalls = 0;
  const workload = { repository: REPO_A, ref: SHA_1, mode: 'direct' };
  const cancelled = createFmrlAuthorization({ workload, decision: 'cancelled', nowMs: NOW });

  const result = await executeCiWithFailover({
    accounts,
    request: {
      ...workload,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      fmrlAuthorization: cancelled,
    },
    resolveCredential: () => ({ token: 'tok-a' }),
    dispatchFn: async () => {
      dispatchCalls += 1;
      return { ok: true };
    },
    allocationState: createCiAllocationState(),
    nowMs: NOW,
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'FMRL_USER_CANCELLED');
  assert.equal(result.fmrl_status, FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED);
  assert.equal(dispatchCalls, 0);
});

// 8. Approval expiry means no FMRL side effects.
test('8. expired FMRL approval produces zero FMRL side effects', async () => {
  const accounts = [makeAccount('github', 'HOST_A')];
  let dispatchCalls = 0;
  const workload = { repository: REPO_A, ref: SHA_1, mode: 'direct' };
  const expired = createFmrlAuthorization({
    workload,
    decision: 'approved',
    selectedHostAccount: 'HOST_A',
    approvedAt: NOW - 20 * 60_000,
    expiresAt: NOW - 1_000,
    nowMs: NOW,
  });

  const result = await executeCiWithFailover({
    accounts,
    request: {
      ...workload,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      fmrlAuthorization: expired,
    },
    resolveCredential: () => ({ token: 'tok-a' }),
    dispatchFn: async () => {
      dispatchCalls += 1;
      return { ok: true };
    },
    allocationState: createCiAllocationState(),
    nowMs: NOW,
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'FMRL_APPROVAL_EXPIRED');
  assert.equal(result.fmrl_status, FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED);
  assert.equal(dispatchCalls, 0);
});

// 9. Approval without account selection means no FMRL side effects.
test('9. approval without explicit host-account selection triggers stage 2 with zero side effects', async () => {
  const accounts = [
    makeAccount('github', 'HOST_A'),
    makeAccount('github', 'HOST_B'),
  ];
  let dispatchCalls = 0;
  const workload = { repository: REPO_A, ref: SHA_1, mode: 'direct' };
  const approvedNoAccount = createFmrlAuthorization({
    workload,
    decision: 'approved',
    selectedHostAccount: null,
    nowMs: NOW,
  });

  const result = await executeCiWithFailover({
    accounts,
    request: {
      ...workload,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      fmrlAccount: 'HOST_A', // must NEVER be silently used as selectedHostAccount!
      fmrlAuthorization: approvedNoAccount,
    },
    resolveCredential: () => ({ token: 'tok-a' }),
    dispatchFn: async () => {
      dispatchCalls += 1;
      return { ok: true };
    },
    allocationState: createCiAllocationState(),
    nowMs: NOW,
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'FMRL_ACCOUNT_SELECTION_REQUIRED');
  assert.equal(result.fmrl_status, FMRL_STATUS.FMRL_ACCOUNT_SELECTION_REQUIRED);
  assert.equal(result.requires_user_decision, true);
  assert.equal(result.fmrl_authorization?.user_approval_received, true);
  assert.deepEqual(
    result.eligible_fmrl_host_accounts.map((a) => a.alias).sort(),
    ['HOST_A', 'HOST_B']
  );
  assert.equal(dispatchCalls, 0);
});

// 10. The explicitly selected host account is actually used.
test('10. explicitly selected host account is used by actual FMRL dispatch', async () => {
  const accounts = [
    makeAccount('github', 'HOST_A'),
    makeAccount('github', 'HOST_B'),
  ];
  const workload = { repository: REPO_A, ref: SHA_1, mode: 'direct', command: 'npm test' };
  const replayRegistry = createFmrlReplayRegistry();
  const auth = createFmrlAuthorization({
    workload,
    decision: 'approved',
    selectedHostAccount: 'HOST_B',
    nowMs: NOW,
  });
  const fakeDb = makeFakePoolDb('host-b/FMRL-POOL-HOST_B-1');
  const dispatchHeaders = [];
  const fetcher = async (url, init = {}) => {
    if (String(url).includes('/actions/workflows/fmrl-pool.yml/dispatches')) {
      dispatchHeaders.push(init.headers?.Authorization || init.headers?.authorization);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const result = await executeCiWithFailover({
    accounts,
    request: {
      ...workload,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      fmrlAuthorization: auth,
      replayRegistry,
      db: fakeDb,
      secretWriter: async () => {},
    },
    resolveCredential: (_prov, alias) => ({
      provider: 'github',
      alias,
      token: alias === 'HOST_B' ? 'tok-host-b' : 'tok-host-a',
    }),
    allocationState: createCiAllocationState(),
    fetcher,
    nowMs: NOW,
  });

  assert.equal(result.ok, true);
  assert.equal(result.tier, 'D_FMRL_LAST_RESORT');
  assert.equal(result.account, 'HOST_B');
  assert.equal(result.execution.host_account, 'HOST_B');
  assert.deepEqual(dispatchHeaders, ['Bearer tok-host-b']);
});

// 11. Source-account authorization is independently enforced.
test('11. independent source-account authorization is enforced when distinct from host account', async () => {
  const accounts = [
    makeAccount('github', 'HOST_B'),
    makeAccount('github', 'SOURCE_PRIV'),
  ];
  const workload = { repository: REPO_A, ref: SHA_1, mode: 'direct' };
  const replayRegistry = createFmrlReplayRegistry();

  // Selecting HOST_B does NOT authorize private-source access via SOURCE_PRIV
  const missingSourceAuth = createFmrlAuthorization({
    workload,
    decision: 'approved',
    selectedHostAccount: 'HOST_B',
    sourceAccountAuthorization: null,
    nowMs: NOW,
  });
  let dispatchCalls = 0;
  const blocked = await executeCiWithFailover({
    accounts,
    request: {
      ...workload,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      sourceAccount: 'SOURCE_PRIV',
      fmrlAuthorization: missingSourceAuth,
      replayRegistry,
    },
    resolveCredential: () => ({ token: 'tok' }),
    dispatchFn: async () => {
      dispatchCalls += 1;
      return { ok: true };
    },
    allocationState: createCiAllocationState(),
    nowMs: NOW,
  });

  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'FMRL_SOURCE_ACCOUNT_AUTHORIZATION_REQUIRED');
  assert.equal(blocked.fmrl_status, FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED);
  assert.equal(dispatchCalls, 0);

  // With independent source-account authorization, dispatch succeeds
  const withSourceAuth = createFmrlAuthorization({
    workload,
    decision: 'approved',
    selectedHostAccount: 'HOST_B',
    sourceAccountAuthorization: { authorized: true, account: 'SOURCE_PRIV' },
    nowMs: NOW,
  });
  const fakeDb = makeFakePoolDb('host-b/FMRL-POOL-HOST_B-2');
  const secrets = [];
  const permitted = await executeCiWithFailover({
    accounts,
    request: {
      ...workload,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      sourceAccount: 'SOURCE_PRIV',
      fmrlAuthorization: withSourceAuth,
      replayRegistry,
      db: fakeDb,
      secretWriter: async (_f, _repo, token, name, value) => secrets.push({ token, name, value }),
    },
    resolveCredential: (_prov, alias) => ({
      provider: 'github',
      alias,
      token: alias === 'HOST_B' ? 'tok-host-b' : 'tok-source-priv',
    }),
    allocationState: createCiAllocationState(),
    fetcher: async () => new Response(null, { status: 204 }),
    nowMs: NOW,
  });

  assert.equal(permitted.ok, true);
  assert.equal(permitted.execution.host_account, 'HOST_B');
  assert.equal(permitted.execution.source_account, 'SOURCE_PRIV');
  assert.equal(secrets.find((s) => s.name === 'FMRL_PRIVATE_REPO_TOKEN')?.value, 'tok-source-priv');
});

// 12. force_fmrl cannot bypass authorization or skip eligible non-FMRL providers.
test('12. force_fmrl cannot bypass authorization or skip non-FMRL providers', async () => {
  const accountsWithExternal = [
    makeAccount('circleci', 'CIRCLE_1'),
    makeAccount('github', 'HOST_A'),
  ];
  const externalDecision = routeCicdExecution(
    accountsWithExternal,
    {
      repository: REPO_A,
      ref: SHA_1,
      visibility: 'private',
      sourceProvider: 'github',
      forceFmrl: true,
    },
    NOW
  );
  assert.equal(externalDecision.tier, 'B_EXTERNAL_CI');
  assert.equal(externalDecision.fmrl_used, false);

  // Even when only GitHub FMRL remains and force_fmrl=true, authorization is still mandatory
  const githubOnly = [makeAccount('github', 'HOST_A')];
  let dispatchCalls = 0;
  const res = await executeFmrlClosedLoop({
    accounts: githubOnly,
    mode: 'dispatch_ci',
    repository: REPO_A,
    ref: SHA_1,
    visibility: 'private',
    sourceProvider: 'github',
    forceFmrl: true,
    fmrlAccount: 'HOST_A',
    resolveCredential: () => ({ token: 'tok-a' }),
    dispatchCiFn: async () => {
      dispatchCalls += 1;
      return { ok: true };
    },
    nowMs: NOW,
  });
  // Direct GitHub Actions (Tier C) wins over forceFmrl when permitted
  assert.equal(res.ciExecution.tier, 'C_GITHUB_ACTIONS');
  assert.equal(dispatchCalls, 1);

  // When direct GitHub Actions is disabled, forceFmrl STILL requires user approval
  let fmrlDispatchCalls = 0;
  const blocked = await executeCiWithFailover({
    accounts: githubOnly,
    request: {
      repository: REPO_A,
      ref: SHA_1,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      forceFmrl: true,
      fmrlAccount: 'HOST_A',
    },
    resolveCredential: () => ({ token: 'tok-a' }),
    dispatchFn: async () => {
      fmrlDispatchCalls += 1;
      return { ok: true };
    },
    allocationState: createCiAllocationState(),
    nowMs: NOW,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.fmrl_status, FMRL_STATUS.FMRL_DECISION_REQUIRED);
  assert.equal(fmrlDispatchCalls, 0);
});

// 13. Retry and timeout paths cannot bypass authorization.
test('13. provider timeouts, 429s, and errors never automatically activate FMRL', async () => {
  const accounts = [
    makeAccount('circleci', 'CIRCLE_1'),
    makeAccount('github', 'HOST_A'),
  ];
  const attemptedTiers = [];
  const result = await executeCiWithFailover({
    accounts,
    request: {
      repository: REPO_A,
      ref: SHA_1,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
    },
    resolveCredential: (_prov, alias) => ({ token: `tok-${alias}` }),
    dispatchFn: async (candidateDecision) => {
      attemptedTiers.push(candidateDecision.tier);
      const err = new Error('CircleCI upstream timeout (HTTP 504)');
      err.status = 504;
      throw err;
    },
    allocationState: createCiAllocationState(),
    nowMs: NOW,
  });

  assert.equal(result.ok, false);
  assert.equal(result.fmrl_used, false);
  assert.deepEqual(attemptedTiers, ['B_EXTERNAL_CI']);
  assert.ok(!attemptedTiers.includes('D_FMRL_LAST_RESORT'));
});

// 14. Account rotation cannot silently substitute another FMRL account.
test('14. account rotation cannot silently substitute another FMRL host account after failure', async () => {
  const accounts = [
    makeAccount('github', 'HOST_A'),
    makeAccount('github', 'HOST_B'),
  ];
  const workload = { repository: REPO_A, ref: SHA_1, mode: 'direct' };
  const auth = createFmrlAuthorization({
    workload,
    decision: 'approved',
    selectedHostAccount: 'HOST_A',
    nowMs: NOW,
  });
  const attemptedAliases = [];

  const result = await executeCiWithFailover({
    accounts,
    request: {
      ...workload,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      fmrlAuthorization: auth,
    },
    resolveCredential: (_prov, alias) => ({ token: `tok-${alias}` }),
    dispatchFn: async (candidateDecision) => {
      attemptedAliases.push(candidateDecision.selected.alias);
      const err = new Error('GitHub rate limit 429 on HOST_A');
      err.status = 429;
      throw err;
    },
    allocationState: createCiAllocationState(),
    maxAttempts: 5,
    nowMs: NOW,
  });

  assert.equal(result.ok, false);
  assert.deepEqual(attemptedAliases, ['HOST_A'], 'Must NEVER silently rotate to HOST_B after HOST_A fails');

  // Even calling dispatchRemoteCi directly with a different account than selectedHostAccount rejects!
  await assert.rejects(
    () =>
      dispatchRemoteCi(
        { tier: 'D_FMRL_LAST_RESORT', selected: { provider: 'github', alias: 'HOST_B' } },
        { token: 'tok-b', metadata: {} },
        { ...workload, fmrlAuthorization: auth, nowMs: NOW, replayRegistry: createFmrlReplayRegistry() },
        async () => {
          throw new Error('Should not perform HTTP call on mismatched host account');
        }
      ),
    (err) => err?.code === 'FMRL_HOST_ACCOUNT_INELIGIBLE'
  );
});

// 15. Approval cannot be replayed against a different repository, commit, or second dispatch.
test('15. approval cannot be replayed against a different repository, commit, or repeated run', async () => {
  const replayRegistry = createFmrlReplayRegistry();
  const workloadA = { repository: REPO_A, ref: SHA_1, mode: 'direct', command: 'npm test' };
  const auth = createFmrlAuthorization({
    workload: workloadA,
    decision: 'approved',
    selectedHostAccount: 'HOST_B',
    nonce: 'unique-nonce-15',
    nowMs: NOW,
  });

  // Different commit SHA invalidates approval
  await assert.rejects(
    () =>
      dispatchRemoteCi(
        { tier: 'D_FMRL_LAST_RESORT', selected: { provider: 'github', alias: 'HOST_B' } },
        { token: 'tok-b', metadata: {} },
        { ...workloadA, ref: SHA_2, fmrlAuthorization: auth, nowMs: NOW, replayRegistry },
        async () => {
          throw new Error('Must not fetch on commit mismatch');
        }
      ),
    (err) => err?.code === 'FMRL_WORKLOAD_FINGERPRINT_MISMATCH'
  );

  // Different repository invalidates approval
  await assert.rejects(
    () =>
      dispatchRemoteCi(
        { tier: 'D_FMRL_LAST_RESORT', selected: { provider: 'github', alias: 'HOST_B' } },
        { token: 'tok-b', metadata: {} },
        { ...workloadA, repository: REPO_B, fmrlAuthorization: auth, nowMs: NOW, replayRegistry },
        async () => {
          throw new Error('Must not fetch on repo mismatch');
        }
      ),
    (err) => err?.code === 'FMRL_WORKLOAD_FINGERPRINT_MISMATCH'
  );

  // First valid dispatch consumes the nonce
  const fakeDb = makeFakePoolDb('host-b/FMRL-POOL-HOST_B-3');
  const first = await dispatchRemoteCi(
    { tier: 'D_FMRL_LAST_RESORT', selected: { provider: 'github', alias: 'HOST_B' } },
    { token: 'tok-b', metadata: {} },
    { ...workloadA, fmrlAuthorization: auth, nowMs: NOW, replayRegistry, db: fakeDb, secretWriter: async () => {} },
    async () => new Response(null, { status: 204 })
  );
  assert.equal(first.status, 'dispatch_accepted_not_executed');

  // Replaying the exact same approval a second time is rejected
  await assert.rejects(
    () =>
      dispatchRemoteCi(
        { tier: 'D_FMRL_LAST_RESORT', selected: { provider: 'github', alias: 'HOST_B' } },
        { token: 'tok-b', metadata: {} },
        { ...workloadA, fmrlAuthorization: auth, nowMs: NOW, replayRegistry, db: fakeDb, secretWriter: async () => {} },
        async () => {
          throw new Error('Must not fetch on replayed approval');
        }
      ),
    (err) => err?.code === 'FMRL_APPROVAL_REPLAYED'
  );
});

// 16. An MCP client without interactive approval fails closed.
test('16. non-interactive MCP client fails closed across router, allocator, and tool endpoints', async () => {
  const accounts = [makeAccount('github', 'HOST_A')];
  let dispatchCalls = 0;

  const allocResult = await executeCiWithFailover({
    accounts,
    request: {
      repository: REPO_A,
      ref: SHA_1,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      interactiveClient: false,
    },
    resolveCredential: () => ({ token: 'tok-a' }),
    dispatchFn: async () => {
      dispatchCalls += 1;
      return { ok: true };
    },
    allocationState: createCiAllocationState(),
    nowMs: NOW,
  });

  assert.equal(allocResult.ok, false);
  assert.equal(allocResult.error, 'FMRL_NON_INTERACTIVE_CLIENT_BLOCKED');
  assert.equal(allocResult.fmrl_status, FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED);
  assert.equal(allocResult.requires_user_decision, false);
  assert.equal(dispatchCalls, 0);

  // Direct tool invocation with interactive_client: false also fails closed with zero side effects
  const fmrlTool = githubTools.find((t) => t.name === 'atax_fmrl_create_run_dispose');
  assert.ok(fmrlTool);
  assert.equal(fmrlTool.confirmationRequired, true);
  let httpCalls = 0;
  const toolRes = await fmrlTool.invoke(
    {
      repository: REPO_A,
      ref: SHA_1,
      interactive_client: false,
    },
    { rpc: async () => null },
    { id: 'owner-1', authMethod: 'jwt', scopes: new Set(['atax:fmrl:execute', 'atax:admin']) },
    {
      env: { MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1', MCP_GITHUB_OWNER: 'acme', GH_KEY_HOST_A: 'tok-a' },
      fetcher: async () => {
        httpCalls += 1;
        return new Response(null, { status: 204 });
      },
    }
  );
  assert.equal(toolRes.ok, false);
  assert.equal(toolRes.code, 'FMRL_NON_INTERACTIVE_CLIENT_BLOCKED');
  assert.equal(toolRes.execution, 'not_started');
  assert.equal(httpCalls, 0);
});

// 17. Cleanup is attempted on every terminal execution path (success, failure, timeout, cancellation).
test('17. cleanup is attempted on success, failure, timed_out, and cancelled terminal paths', async () => {
  const terminalCases = [
    { status: 'completed', conclusion: 'success', steps: [{ name: 'Remove private checkout', conclusion: 'success' }], expectVerified: true },
    { status: 'completed', conclusion: 'failure', steps: [{ name: 'Remove private checkout', conclusion: 'success' }], expectVerified: true },
    { status: 'completed', conclusion: 'timed_out', steps: [{ name: 'Remove private checkout', conclusion: 'success' }], expectVerified: true },
    { status: 'completed', conclusion: 'cancelled', steps: [], expectVerified: true },
  ];

  for (const tc of terminalCases) {
    const fakeDb = makeFakePoolDb('host-b/FMRL-POOL-HOST_B-CLEAN', 'pool-clean-1');
    const reqId = '11111111-1111-4111-8111-111111111111';
    const fetcher = async (url) => {
      if (String(url).includes('/actions/workflows/fmrl-pool.yml/runs')) {
        return Response.json({
          workflow_runs: [{ id: 501, name: `FMRL ${reqId}`, status: tc.status, conclusion: tc.conclusion, html_url: 'https://github.com/example/run/501' }],
        });
      }
      if (String(url).includes('/actions/runs/501/jobs')) {
        return Response.json({ jobs: [{ steps: tc.steps }] });
      }
      return new Response('Not found', { status: 404 });
    };

    const inspected = await inspectRemoteCi(
      {
        provider: 'github',
        alias: 'HOST_B',
        execution_id: reqId,
        tier: 'D_FMRL_LAST_RESORT',
        pool_repository: 'host-b/FMRL-POOL-HOST_B-CLEAN',
        pool_id: 'pool-clean-1',
        db: fakeDb,
      },
      { token: 'tok-host-b', metadata: {} },
      fetcher
    );

    assert.equal(inspected.cleanup_attempted, true, `cleanup_attempted must be true for conclusion=${tc.conclusion}`);
    assert.equal(inspected.cleanup_verified, tc.expectVerified);
    assert.ok(
      fakeDb.rpcCalls.some((c) => c.name === 'atax_fmrl_pool_release_v1'),
      `releaseGithubFmrlPool must be called for conclusion=${tc.conclusion}`
    );
  }
});

// 18. Cleanup is independently verified before success is reported + capability metadata advertises confirmationRequired: true.
test('18. cleanup is independently verified (never assumed) and capability contract advertises confirmationRequired: true', async () => {
  const reqId = '22222222-2222-4222-8222-222222222222';
  const fakeDb = makeFakePoolDb('host-b/FMRL-POOL-HOST_B-VERIFY', 'pool-verify-1');

  // Case A: Run not yet discovered -> cleanup_verified MUST be false (never hardcoded true)
  const pending = await inspectRemoteCi(
    {
      provider: 'github',
      alias: 'HOST_B',
      execution_id: reqId,
      tier: 'D_FMRL_LAST_RESORT',
      pool_repository: 'host-b/FMRL-POOL-HOST_B-VERIFY',
      db: fakeDb,
    },
    { token: 'tok-host-b', metadata: {} },
    async () => Response.json({ workflow_runs: [] })
  );
  assert.equal(pending.status, 'awaiting_github_run_discovery');
  assert.equal(pending.cleanup_verified, false);

  // Case B: Run succeeded, but cleanup step FAILED -> cleanup_verified MUST be false
  const failedCleanup = await inspectRemoteCi(
    {
      provider: 'github',
      alias: 'HOST_B',
      execution_id: reqId,
      tier: 'D_FMRL_LAST_RESORT',
      pool_repository: 'host-b/FMRL-POOL-HOST_B-VERIFY',
      pool_id: 'pool-verify-1',
      db: fakeDb,
    },
    { token: 'tok-host-b', metadata: {} },
    async (url) => {
      if (String(url).includes('/runs?')) {
        return Response.json({
          workflow_runs: [{ id: 601, name: `FMRL ${reqId}`, status: 'completed', conclusion: 'success' }],
        });
      }
      if (String(url).includes('/actions/runs/601/jobs')) {
        return Response.json({
          jobs: [{ steps: [{ name: 'Remove private checkout', conclusion: 'failure' }] }],
        });
      }
      return new Response('Not found', { status: 404 });
    }
  );
  assert.equal(failedCleanup.conclusion, 'success');
  assert.equal(failedCleanup.cleanup_attempted, true);
  assert.equal(failedCleanup.cleanup_verified, false);

  // Case C: Bridge repo still returns HTTP 200 -> cleanup_verified MUST be false
  const bridgeStillExists = await inspectRemoteCi(
    {
      provider: 'github',
      alias: 'HOST_B',
      execution_id: reqId,
      tier: 'D_FMRL_LAST_RESORT',
      pool_repository: 'host-b/FMRL-POOL-HOST_B-VERIFY',
      bridge_repository: 'host-b/FMRL-TEMP-BRIDGE-999',
      db: fakeDb,
    },
    { token: 'tok-host-b', metadata: {} },
    async (url) => {
      if (String(url).includes('/runs?')) {
        return Response.json({
          workflow_runs: [{ id: 602, name: `FMRL ${reqId}`, status: 'completed', conclusion: 'success' }],
        });
      }
      if (String(url).includes('/actions/runs/602/jobs')) {
        return Response.json({
          jobs: [{ steps: [{ name: 'Remove private checkout', conclusion: 'success' }] }],
        });
      }
      if (String(url).includes('/repos/host-b/FMRL-TEMP-BRIDGE-999')) {
        return Response.json({ full_name: 'host-b/FMRL-TEMP-BRIDGE-999' }, { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }
  );
  assert.equal(bridgeStillExists.cleanup_verified, false);

  // Capability contract: atax_fmrl_create_run_dispose MUST advertise confirmationRequired: true
  const catalog = buildStockCapabilityCatalog({ tools: [...githubTools, ...unifiedTools] });
  const platformCap = catalog.find((c) => c.slug === 'atax-platform' || c.id === 'stock:atax-platform');
  assert.ok(platformCap, 'atax-platform stock capability must exist');
  const fmrlEndpoint = platformCap.endpoints.find((e) => e.id === 'atax_fmrl_create_run_dispose');
  assert.ok(fmrlEndpoint, 'atax_fmrl_create_run_dispose endpoint must exist in catalog');
  assert.equal(fmrlEndpoint.confirmationRequired, true, 'atax_fmrl_create_run_dispose must advertise confirmationRequired: true');
  const allEndpoints = catalog.flatMap((c) => c.endpoints || []);
  const skillEndpoint = allEndpoints.find((e) => e.id === 'atax_skill_execute');
  assert.ok(skillEndpoint, 'atax_skill_execute endpoint must exist in catalog');
  assert.equal(skillEndpoint.confirmationRequired, true, 'atax_skill_execute must advertise confirmationRequired: true');

  // Workload fingerprint changes when material parameters change
  const fp1 = computeFmrlWorkloadFingerprint({ repository: REPO_A, ref: SHA_1, command: 'npm test', runner_os: 'ubuntu-latest' });
  const fp2 = computeFmrlWorkloadFingerprint({ repository: REPO_A, ref: SHA_1, command: 'npm run build', runner_os: 'ubuntu-latest' });
  const fp3 = computeFmrlWorkloadFingerprint({ repository: REPO_A, ref: SHA_1, command: 'npm test', runner_os: 'macos-15' });
  assert.notEqual(fp1, fp2);
  assert.notEqual(fp1, fp3);
});
