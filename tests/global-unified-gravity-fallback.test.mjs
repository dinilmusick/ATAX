import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_ATAX_FALLBACK_POLICY,
  createAtaxGravityRuntime,
  getGlobalAtaxGravityRuntime,
  recordGlobalGravityOutcome,
  resetGlobalAtaxGravityRuntime,
} from '../shared/gravity/atax-runtime.mjs';
import {
  classifyGravityFailure,
  defaultGravityFailoverState,
  recordGravityAccountOutcome,
  resetGravityFailoverState,
} from '../tools/atax-mcp/gravity-router.mjs';
import {
  executeUnifiedComputeWithFallback as executeRemotePoolWithFallback,
  routeUnifiedComputeViaGravity as routeRemotePoolViaGravity,
} from '../tools/atax-mcp/gravity-remote-compute-pool.mjs';
import {
  executeUnifiedComputeWithFallback as executeUnifiedPoolWithFallback,
  routeUnifiedComputeViaGravity as routeUnifiedPoolViaGravity,
} from '../tools/atax-mcp/gravity-resource-sources.mjs';
import { githubTools } from '../tools/atax-mcp/github-tools.mjs';

function findTool(name) {
  const list = Array.isArray(githubTools) ? githubTools : githubTools();
  const t = list.find((item) => item.name === name);
  assert.ok(t, `Expected tool ${name} to be registered`);
  return t;
}

test('Gravity engine retries quota/billing/runner/cancelled failures and stops on 401', async () => {
  resetGravityFailoverState();
  const runtime = createAtaxGravityRuntime();
  assert.ok(Array.isArray(DEFAULT_ATAX_FALLBACK_POLICY.strategies));
  assert.ok(DEFAULT_ATAX_FALLBACK_POLICY.maxAttempts >= 3);

  const candidates = [
    {
      id: 'compute:circleci:PRIMARY', domain: 'compute', provider: 'circleci', account: 'PRIMARY',
      enabled: true, priority: 100, capabilities: ['compute', 'ci_cd', 'non_repo_ci'],
      tags: ['non_repo_ci', 'ci_cd'], tier: 'free', health: { state: 'healthy' },
    },
    {
      id: 'compute:buildkite:BACKUP', domain: 'compute', provider: 'buildkite', account: 'BACKUP',
      enabled: true, priority: 80, capabilities: ['compute', 'ci_cd', 'non_repo_ci'],
      tags: ['non_repo_ci', 'ci_cd'], tier: 'free', health: { state: 'healthy' },
    },
  ];

  const res402 = await runtime.executeWithFallback('techne_workflow', { candidates }, async (r) => {
    if (r.provider === 'circleci') { const e = new Error('Quota exhausted'); e.statusCode = 402; throw e; }
    return { dispatchedOn: r.id };
  });
  assert.equal(res402.ok, true);
  assert.equal(res402.attempts.length, 2);
  assert.equal(res402.selected.resource.id, 'compute:buildkite:BACKUP');

  const resRunner = await createAtaxGravityRuntime().executeWithFallback('techne_workflow', { candidates }, async (r) => {
    if (r.provider === 'circleci') { const e = new Error('Cancelled 0 steps'); e.code = 'ACTIONS_CANCELLED_ZERO_STEPS'; throw e; }
    return { dispatchedOn: r.id };
  });
  assert.equal(resRunner.ok, true);
  assert.equal(resRunner.attempts.length, 2);

  const res401 = await createAtaxGravityRuntime().executeWithFallback('techne_workflow', { candidates }, async () => {
    const e = new Error('Unauthorized'); e.statusCode = 401; throw e;
  });
  assert.equal(res401.ok, false);
  assert.equal(res401.attempts.length, 1);
});

test('Global Gravity failover state syncs with global HealthTracker and both unified compute pools', async () => {
  resetGravityFailoverState();
  resetGlobalAtaxGravityRuntime();
  const nowMs = Date.now();

  const classified = classifyGravityFailure({ actionsCancelledZeroSteps: true, message: 'Cancelled with 0 steps' });
  assert.equal(classified.kind, 'runner_unavailable');
  assert.equal(classified.failoverEligible, true);

  recordGravityAccountOutcome(defaultGravityFailoverState, 'circleci', 'ACC1', { ok: false, statusCode: 429, error: 'Rate limit' }, nowMs);
  const rec = getGlobalAtaxGravityRuntime().healthTracker.getState('compute:circleci:ACC1');
  assert.ok(rec && rec.consecutiveFailures >= 1);

  const accounts = [
    { provider: 'circleci', alias: 'ACC1', enabled: true, health: { state: 'healthy' } },
    { provider: 'buildkite', alias: 'ACC2', enabled: true, health: { state: 'healthy' } },
  ];
  assert.equal((await routeRemotePoolViaGravity({ domain: 'techne_workflow', accounts, nowMs })).selectedProvider, 'buildkite');
  assert.equal((await routeUnifiedPoolViaGravity({ profile: 'techne_workflow', accounts, nowMs })).selected?.provider, 'buildkite');
  assert.equal(recordGlobalGravityOutcome('compute:buildkite:ACC2', { ok: true, latencyMs: 42 }).consecutiveFailures, 0);
  resetGravityFailoverState();
});

test('executeUnifiedComputeWithFallback fails over across CI accounts and online ATAX Remote workers', async () => {
  resetGravityFailoverState();
  const nowMs = Date.now();
  const accounts = [
    { provider: 'circleci', alias: 'TODADJP', enabled: true, health: { state: 'healthy' } },
    { provider: 'buildkite', alias: 'TODADJP', enabled: true, health: { state: 'healthy' } },
  ];
  const remoteWorkers = [{
    worker_id: 'Monking-MacMini-1-darwin-x64', hostname: 'Monking-MacMini-1.local',
    platform: 'darwin', arch: 'x64', status: 'idle', online: true, maxConcurrency: 4, activeInvocations: 0,
    capabilities: ['bash', 'node', 'git', 'ferna_worker'], last_heartbeat_at: new Date(nowMs).toISOString(),
  }];

  const seen1 = [];
  const res1 = await executeRemotePoolWithFallback({
    domain: 'techne_workflow', accounts, remoteWorkers, nowMs,
    executor: async (r) => {
      seen1.push(r.id);
      if (seen1.length === 1) { const e = new Error('Runner unavailable'); e.code = 'RUNNER_UNAVAILABLE'; throw e; }
      return { ranOn: r.id };
    },
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.failoverUsed, true);
  assert.equal(res1.attempts.length, 2);

  resetGravityFailoverState();
  const seen2 = [];
  const res2 = await executeUnifiedPoolWithFallback({
    profile: 'techne_workflow', accounts, remoteWorkers, nowMs,
    executor: async (r) => {
      seen2.push(r.id);
      if (seen2.length === 1) { const e = new Error('503'); e.statusCode = 503; throw e; }
      return { ranOn: r.id };
    },
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.failoverUsed, true);
  assert.equal(res2.attempts.length, 2);
  resetGravityFailoverState();
});

test('atax_github_workflow_dispatch fails over to external CI on GitHub failure and after 0-step cancellation', async () => {
  resetGravityFailoverState();
  const dispatchTool = findTool('atax_github_workflow_dispatch');
  const runsTool = findTool('atax_github_workflow_runs');
  const env = {
    MCP_SHARED_TOKEN_SHA256: 'test-sha256',
    GH_KEY_SUNILGOVINDA: 'ghp_test',
    CIRCLECI_KEY_TODADJP: 'cci_test',
  };
  const principal = {
    authMethod: 'shared',
    id: 'atax-mcp-operator',
    scopes: ['atax:github:create', 'atax:github:read'],
  };

  let ghCalls = 0;
  let cciCalls = 0;
  const mockFetcher = async (url) => {
    const u = String(url);
    if (u.includes('/repos/dinilsdesktopapps/atax-remote-macos') && !u.includes('/dispatches') && !u.includes('/runs')) {
      return new Response(JSON.stringify({ full_name: 'dinilsdesktopapps/atax-remote-macos', private: false, default_branch: 'main' }), { status: 200 });
    }
    if (u.includes('/dispatches')) {
      ghCalls += 1;
      return new Response(JSON.stringify({ message: 'spending limit needs to be increased' }), { status: 403 });
    }
    if (u.startsWith('https://circleci.com/api/v2/project/')) {
      cciCalls += 1;
      return new Response(JSON.stringify({ id: 'cci-pipe-123', number: 42, state: 'pending' }), { status: 201 });
    }
    return new Response('{}', { status: 404 });
  };

  const invokeDispatch = dispatchTool.invoke || dispatchTool.run || dispatchTool.handler;
  const invokeRuns = runsTool.invoke || runsTool.run || runsTool.handler;
  const out = await invokeDispatch(
    { repository: 'dinilsdesktopapps/atax-remote-macos', workflow: 'build-and-publish-release.yml', ref: 'main', account: 'SUNILGOVINDA' },
    null, principal, { env, fetcher: mockFetcher }
  );
  assert.equal(ghCalls, 1);
  assert.equal(cciCalls, 1);
  assert.equal(out.status, 'dispatched_via_gravity_fallback');
  assert.equal(out.fallback_used, true);
  assert.equal(out.provider, 'circleci');

  resetGravityFailoverState();
  await assert.rejects(
    () => invokeDispatch(
      { repository: 'dinilsdesktopapps/atax-remote-macos', workflow: 'build-and-publish-release.yml', ref: 'main', account: 'SUNILGOVINDA', strict_github_only: true },
      null, principal, { env, fetcher: mockFetcher }
    ),
    /GitHub Actions workflow dispatch/
  );

  resetGravityFailoverState();
  let ghAfter = 0;
  let cciAfter = 0;
  const qFetcher = async (url) => {
    const u = String(url);
    if (u.endsWith('/actions/runs/51309009056')) {
      return new Response(JSON.stringify({ id: 51309009056, name: 'macOS', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/dinilsdesktopapps/atax-remote-macos/actions/runs/51309009056' }), { status: 200 });
    }
    if (u.includes('/actions/runs/51309009056/jobs')) {
      return new Response(JSON.stringify({ jobs: [{ id: 1, name: 'build', status: 'completed', conclusion: 'cancelled', steps: [] }] }), { status: 200 });
    }
    if (u.includes('/dispatches')) { ghAfter += 1; return new Response('', { status: 204 }); }
    if (u.startsWith('https://circleci.com/api/v2/project/')) { cciAfter += 1; return new Response(JSON.stringify({ id: 'cci-pipe-456', number: 43, state: 'pending' }), { status: 201 }); }
    return new Response('{}', { status: 200 });
  };

  const runDetail = await invokeRuns(
    { repository: 'dinilsdesktopapps/atax-remote-macos', run_id: 51309009056, account: 'SUNILGOVINDA' },
    null, principal, { env, fetcher: qFetcher }
  );
  assert.equal(runDetail.actions_cancelled_zero_steps, true);
  assert.equal(runDetail.gravity_failover_recorded, true);

  const out2 = await invokeDispatch(
    { repository: 'dinilsdesktopapps/atax-remote-macos', workflow: 'build-and-publish-release.yml', ref: 'main', account: 'SUNILGOVINDA' },
    null, principal, { env, fetcher: qFetcher }
  );
  assert.equal(ghAfter, 0);
  assert.equal(cciAfter, 1);
  assert.equal(out2.status, 'dispatched_via_gravity_fallback');
  assert.equal(out2.provider, 'circleci');
  resetGravityFailoverState();
});
