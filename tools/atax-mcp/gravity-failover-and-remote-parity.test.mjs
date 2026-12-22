import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createGravityFailoverState,
  classifyGravityFailure,
  recordGravityAccountOutcome,
  selectBestAccountForCapability,
  executeWithGravityFailover,
} from './gravity-router.mjs';
import {
  createAccountRotatorState,
  selectRotatedAccount,
  executeWithAccountRotation,
} from './account-rotator.mjs';
import { dispatchRemoteCi } from './provider-adapters.mjs';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import { createRemoteControlStore } from './remote-control-store.mjs';
import { ataxRemoteTools } from './local-worker-tools.mjs';
import { loadMcpRuntimeConfig, invalidateMcpRuntimeConfigCache } from './ledger-config.mjs';

function makeAccount(provider, alias, capability, quotaRemaining = 1000) {
  return {
    provider,
    alias,
    enabled: true,
    health: { ok: true, authVerified: true, state: 'healthy' },
    capabilities: {
      [capability]: {
        enabled: true,
        default_monthly_quota: 1000,
        unit: 'units',
      },
    },
    usageSnapshots: {
      [capability]: {
        capability,
        quota_total: 1000,
        quota_remaining: quotaRemaining,
        confidence: 'fresh',
        observed_at: new Date().toISOString(),
      },
    },
  };
}

test('Area 1: classifyGravityFailure categorizes suspended, auth, rate-limit, missing_project, and client errors', () => {
  const suspended = classifyGravityFailure({ status: 402, message: 'Organization account is suspended' });
  assert.equal(suspended.kind, 'suspended');
  assert.equal(suspended.failoverEligible, true);
  assert.ok(suspended.cooldownMs >= 60 * 60_000);

  const auth = classifyGravityFailure({ status: 401, message: 'Unauthorized token' });
  assert.equal(auth.kind, 'auth_failed');
  assert.equal(auth.failoverEligible, true);

  const rl = classifyGravityFailure({
    status: 429,
    message: 'Too many requests',
    headers: { 'retry-after': '45' },
  });
  assert.equal(rl.kind, 'rate_limited');
  assert.equal(rl.failoverEligible, true);
  assert.ok(rl.cooldownMs > 0);

  const missing = classifyGravityFailure({ status: 404, message: 'Project not found' });
  assert.equal(missing.kind, 'missing_project');
  assert.equal(missing.failoverEligible, true);

  const clientErr = classifyGravityFailure({ status: 400, message: 'Invalid input parameter' });
  assert.equal(clientErr.kind, 'client_error');
  assert.equal(clientErr.failoverEligible, false);
});

test('Area 1: executeWithGravityFailover fails over from suspended CircleCI account and quarantines globally across routers', async () => {
  const failoverState = createGravityFailoverState();
  const rotatorState = createAccountRotatorState();
  const nowMs = Date.now();
  const accounts = [
    makeAccount('circleci', 'DEXTRO1N1LAEVO', 'ci_cd', 950),
    makeAccount('circleci', 'TODADJP', 'ci_cd', 900),
  ];

  const seen = [];
  const res = await executeWithGravityFailover({
    accounts,
    capability: 'ci_cd',
    failoverState,
    nowMs,
    invokeFn: async (candidate) => {
      seen.push(`${candidate.provider}:${candidate.alias}`);
      if (candidate.alias === 'DEXTRO1N1LAEVO') {
        const err = new Error('Account is suspended');
        err.status = 402;
        throw err;
      }
      return { pipelineId: 'pipe-123', account: candidate.alias };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.failover_used, true);
  assert.equal(res.account, 'TODADJP');
  assert.deepEqual(seen, ['circleci:DEXTRO1N1LAEVO', 'circleci:TODADJP']);

  // Subsequent core Gravity selection skips suspended account automatically
  const nextEval = selectBestAccountForCapability(accounts, 'ci_cd', { gravityFailoverState: failoverState }, nowMs + 1000);
  assert.equal(nextEval.selected.alias, 'TODADJP');
  const dextro = nextEval.candidates.find((c) => c.alias === 'DEXTRO1N1LAEVO');
  assert.equal(dextro.eligible, false);
  assert.ok(dextro.reasons.includes('account_suspended'));

  // Account Rotator also honors unified Gravity failover state automatically
  const rotated = selectRotatedAccount(accounts, 'ci_cd', {}, { state: rotatorState, gravityFailoverState: failoverState, nowMs: nowMs + 1000 });
  assert.equal(rotated.selected.alias, 'TODADJP');
});

test('Area 1: executeWithAccountRotation fails over on suspended GitHub account and updates unified Gravity failover state', async () => {
  const failoverState = createGravityFailoverState();
  const rotatorState = createAccountRotatorState();
  const nowMs = Date.now();
  const accounts = [
    makeAccount('github', 'PRIMARY_GH', 'repository', 950),
    makeAccount('github', 'BACKUP_GH', 'repository', 800),
  ];

  const res = await executeWithAccountRotation({
    accounts,
    capability: 'repository',
    state: rotatorState,
    gravityFailoverState: failoverState,
    nowMs,
    resolveCredential: (_provider, alias) => ({ token: `synthetic-${alias}` }),
    invokeFn: async (candidate) => {
      if (candidate.alias === 'PRIMARY_GH') {
        const err = new Error('Account suspended by provider');
        err.status = 403;
        throw err;
      }
      return { statusCode: 200, data: { ok: true, used: candidate.alias } };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.failoverUsed, true);
  assert.equal(res.routedAccount.alias, 'BACKUP_GH');

  // Verify unified Gravity Router sees PRIMARY_GH as quarantined
  const nextEval = selectBestAccountForCapability(accounts, 'repository', { gravityFailoverState: failoverState }, nowMs + 1000);
  assert.equal(nextEval.selected.alias, 'BACKUP_GH');
});

test('Area 2: CircleCI 404 auto-follows project using provider Vault token and retries dispatch with zero env var writes', async () => {
  const calls = [];
  let pipelineAttempts = 0;
  let followed = false;
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    calls.push({ method, url: u });
    if (u.includes('/api/v1.1/project/github/dinilmusick/ATAX/follow')) {
      followed = true;
      return new Response(JSON.stringify({ following: true }), { status: 200 });
    }
    if (u.includes('/api/v2/project/gh/dinilmusick/ATAX/pipeline')) {
      pipelineAttempts += 1;
      if (!followed) {
        return new Response(JSON.stringify({ message: 'Project not found' }), { status: 404 });
      }
      return new Response(JSON.stringify({ id: 'cci-pipe-1', number: 42, state: 'pending' }), { status: 201 });
    }
    if (u.includes('/api/v2/project/gh/dinilmusick/ATAX') && method === 'GET') {
      return followed
        ? new Response(JSON.stringify({ slug: 'gh/dinilmusick/ATAX' }), { status: 200 })
        : new Response(JSON.stringify({ message: 'Project not found' }), { status: 404 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const res = await dispatchRemoteCi(
    { selected: { provider: 'circleci', alias: 'TODADJP' } },
    { token: 'synthetic-circleci-cred' },
    { repository: 'dinilmusick/ATAX', branch: 'main' },
    mockFetch,
  );

  assert.equal(res.status, 'dispatched');
  assert.equal(pipelineAttempts, 2);
  assert.ok(calls.some((c) => c.method === 'POST' && c.url.includes('/api/v1.1/project/github/dinilmusick/ATAX/follow')));
  // Verify Vault Sole-Provider invariant: no envvar write endpoints called
  assert.equal(calls.some((c) => c.url.includes('/envvar')), false);
});

test('Area 4: heartbeatWorker preserves installedApps/workspacePolicy and atax_compute_remote_native_apps_list returns filtered apps + launch results', async () => {
  const env = {};
  const workerStore = createLocalWorkerStore(env);
  const controlStore = createRemoteControlStore(env);
  const workerId = 'Test-Mac-darwin-arm64';

  await workerStore.registerWorker({
    workerId,
    hostname: 'test-mac',
    platform: 'darwin',
    arch: 'arm64',
    version: '1.2.4',
    capabilities: ['git', 'node'],
    metadata: {
      installedApps: [
        { appId: 'vscode', name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode', path: '/Applications/Visual Studio Code.app' },
        { appId: 'safari', name: 'Safari', bundleId: 'com.apple.Safari', path: '/Applications/Safari.app' },
      ],
      workspacePolicy: { defaultPath: '/Users/test/ATAX/Workspaces', revision: 2 },
    },
  });

  // Minimal heartbeat must NOT wipe installedApps or workspacePolicy
  const hb = await workerStore.heartbeatWorker(workerId, { status: 'online' });
  assert.equal(hb.metadata.installedApps.length, 2);
  assert.equal(hb.metadata.workspacePolicy.defaultPath, '/Users/test/ATAX/Workspaces');

  // Record a native app launch result
  const launchRes = await controlStore.recordNativeAppLaunchResult(workerId, 'napp_test_1', {
    appId: 'vscode',
    bundleId: 'com.microsoft.VSCode',
    status: 'launched',
    ok: true,
    pid: 4321,
  });
  assert.equal(launchRes.ok, true);
  assert.equal(launchRes.launchId, 'napp_test_1');

  const listTool = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_native_apps_list');
  assert.ok(listTool, 'atax_compute_remote_native_apps_list tool must be registered');

  const out = await listTool.invoke(
    { workerId, query: 'code', limit: 10 },
    null,
    { id: 'test-owner', scopes: new Set(['*']) },
    { env },
  );
  assert.equal(out.ok, true);
  assert.equal(out.installedAppCount, 2);
  assert.equal(out.matchedCount, 1);
  assert.equal(out.installedApps[0].appId, 'vscode');
  assert.equal(out.recentNativeLaunchResults.length, 1);
  assert.equal(out.recentNativeLaunchResults[0].launchId, 'napp_test_1');
});

test('Area 5: loadMcpRuntimeConfig retries transient transport errors and serves cached config on outage', async () => {
  invalidateMcpRuntimeConfigCache();
  const origFetch = globalThis.fetch;
  let calls = 0;
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
  };

  try {
    globalThis.fetch = async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed: ECONNRESET');
      return new Response(
        JSON.stringify({
          settings: {},
          accounts: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const first = await loadMcpRuntimeConfig(env);
    assert.equal(calls, 2);
    assert.ok(first && typeof first === 'object');

    let failCalls = 0;
    globalThis.fetch = async () => {
      failCalls += 1;
      throw new TypeError('Upstream Supabase timeout');
    };
    const cached = await loadMcpRuntimeConfig(env);
    assert.equal(failCalls, 0);
    assert.ok(cached && typeof cached === 'object');
  } finally {
    globalThis.fetch = origFetch;
    invalidateMcpRuntimeConfigCache();
  }
});
