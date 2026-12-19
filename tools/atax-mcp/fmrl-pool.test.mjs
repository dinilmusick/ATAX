import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureGithubFmrlPool,
  configureGithubFmrlRun,
  releaseGithubFmrlPool,
  cleanupExpiredGithubFmrlPools,
  resolvePoolTtlHours,
  isFmrlPoolEligibleForDeletion,
  fmrlPoolConstants,
} from './fmrl-pool.mjs';

test('resolvePoolTtlHours enforces 7-day (168h) minimum retention and rejects invalid values', () => {
  assert.equal(resolvePoolTtlHours({}), 168);
  assert.equal(resolvePoolTtlHours({ FMRL_POOL_TTL_HOURS: '12' }), 168);
  assert.equal(resolvePoolTtlHours({ FMRL_RETENTION_HOURS: '6' }), 168);
  assert.equal(resolvePoolTtlHours({ FMRL_POOL_TTL_HOURS: '12' }, 240), 240);
  assert.throws(() => resolvePoolTtlHours({}, 0), /> 0/);
  assert.throws(() => resolvePoolTtlHours({}, 1000), /<= 720/);
});

test('isFmrlPoolEligibleForDeletion requires BOTH >= 7 days age AND >= 2000 PR runs', () => {
  const now = Date.parse('2026-12-20T00:00:00.000Z');
  const eightDaysAgo = new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString();
  const threeDaysAgo = new Date(now - 3 * 24 * 60 * 60 * 1000).toISOString();

  // Under 7 days even with 2500 runs -> NOT eligible
  const tooYoung = isFmrlPoolEligibleForDeletion({ created_at: threeDaysAgo, pr_run_count: 2500 }, now);
  assert.equal(tooYoung.eligible, false);
  assert.match(tooYoung.reason, /retained_under_min_age/);

  // Over 7 days but under 2000 runs -> NOT eligible
  const underRuns = isFmrlPoolEligibleForDeletion({ created_at: eightDaysAgo, pr_run_count: 1999 }, now);
  assert.equal(underRuns.eligible, false);
  assert.match(underRuns.reason, /retained_under_min_pr_runs/);

  // Over 7 days AND >= 2000 runs -> eligible
  const eligible = isFmrlPoolEligibleForDeletion({ created_at: eightDaysAgo, pr_run_count: 2000 }, now);
  assert.equal(eligible.eligible, true);
});

test('ensureGithubFmrlPool rejects concurrent mutation when pool is busy', async () => {
  const db = {
    rpc: async (name) => {
      if (name === 'atax_fmrl_pool_lease_v1') {
        return {
          status: 'busy',
          pool_id: 'pool-1',
          repository_full_name: 'dinilmusick/FMRL-POOL-PERSONAL-BUSY',
          active_run_id: '11111111-1111-4111-8111-111111111111',
        };
      }
      throw new Error('Unexpected RPC: ' + name);
    },
  };
  await assert.rejects(
    ensureGithubFmrlPool({
      db,
      fetcher: async () => { throw new Error('Must not call GitHub when busy'); },
      selected: { alias: 'PERSONAL', token: 'tok' },
      sourceRepository: 'dinilmusick/KONE',
      requestId: '22222222-2222-4222-8222-222222222222',
    }),
    /refusing concurrent mutation/
  );
});

test('configureGithubFmrlRun refuses cross-source repository reuse', async () => {
  await assert.rejects(
    configureGithubFmrlRun({
      db: { rpc: async () => ({}) },
      fetcher: async () => new Response('{}', { status: 200 }),
      selected: { alias: 'PERSONAL', token: 'tok' },
      pool: {
        pool_id: 'pool-1',
        repository_full_name: 'dinilmusick/FMRL-POOL-PERSONAL-KONE',
        source_repository: 'dinilmusick/KONE',
      },
      requestId: '22222222-2222-4222-8222-222222222222',
      repository: 'dinilmusick/Luth',
      ref: 'a'.repeat(40),
      secretWriter: async () => {},
    }),
    /bound to a different source repository/
  );
});

test('releaseGithubFmrlPool reuses active pool on normal CI failure when checkout cleanup succeeded', async () => {
  const calls = [];
  const fetcher = async (url, options = {}) => {
    calls.push(`${options.method || 'GET'} ${url}`);
    throw new Error('Must not delete active pool on normal CI failure with clean checkout');
  };
  const db = {
    rpc: async (name) => {
      calls.push(`RPC ${name}`);
      if (name === 'atax_fmrl_pool_release_v1') {
        return { status: 'active', pool_id: 'pool-1', repository_full_name: 'dinilmusick/FMRL-POOL-PERSONAL-1' };
      }
      throw new Error('Unexpected RPC: ' + name);
    },
  };
  const res = await releaseGithubFmrlPool({
    db,
    fetcher,
    selected: { alias: 'PERSONAL', token: 'tok' },
    poolId: 'pool-1',
    requestId: '22222222-2222-4222-8222-222222222222',
    repositoryFullName: 'dinilmusick/FMRL-POOL-PERSONAL-1',
    outcome: 'failure',
    checkoutCleaned: true,
  });
  assert.equal(res.status, 'active');
  assert.deepEqual(calls, ['RPC atax_fmrl_pool_release_v1']);
});

test('releaseGithubFmrlPool retains retiring pool when under 7 days or under 2000 PR runs, and deletes only when both thresholds are met', async () => {
  const now = Date.parse('2026-12-20T00:00:00.000Z');
  const eightDaysAgo = new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString();

  // Case 1: >= 7 days old, but only 150 PR runs -> must NOT delete
  const retainedRes = await releaseGithubFmrlPool({
    db: {
      rpc: async (name) => {
        if (name === 'atax_fmrl_pool_release_v1') {
          return { status: 'retiring', pool_id: 'pool-1', repository_full_name: 'dinilmusick/FMRL-POOL-PERSONAL-1', created_at: eightDaysAgo, pr_run_count: 150 };
        }
        throw new Error('Must not retire under 2000 runs: ' + name);
      },
    },
    fetcher: async () => { throw new Error('Must not call GitHub DELETE when under 2000 PR runs'); },
    selected: { alias: 'PERSONAL', token: 'tok' },
    poolId: 'pool-1',
    requestId: '22222222-2222-4222-8222-222222222222',
    repositoryFullName: 'dinilmusick/FMRL-POOL-PERSONAL-1',
    outcome: 'failure',
    checkoutCleaned: true,
    nowMs: now,
  });
  assert.equal(retainedRes.status, 'retained');
  assert.equal(retainedRes.deletion_deferred, true);

  // Case 2: >= 7 days old AND >= 2000 PR runs -> deletes and verifies 404
  const calls = [];
  const fetcher = async (url, options = {}) => {
    const method = options.method || 'GET';
    calls.push(`${method} ${url}`);
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (method === 'GET' && url.endsWith('/FMRL-POOL-PERSONAL-1')) return new Response(null, { status: 404 });
    throw new Error('Unexpected fetch: ' + url);
  };
  const db = {
    rpc: async (name) => {
      calls.push(`RPC ${name}`);
      if (name === 'atax_fmrl_pool_release_v1') {
        return { status: 'retiring', pool_id: 'pool-1', repository_full_name: 'dinilmusick/FMRL-POOL-PERSONAL-1', created_at: eightDaysAgo, pr_run_count: 2000 };
      }
      if (name === 'atax_fmrl_pool_retire_v1') {
        return { status: 'retired', pool_id: 'pool-1' };
      }
      throw new Error('Unexpected RPC: ' + name);
    },
  };
  const res = await releaseGithubFmrlPool({
    db,
    fetcher,
    selected: { alias: 'PERSONAL', token: 'tok' },
    poolId: 'pool-1',
    requestId: '22222222-2222-4222-8222-222222222222',
    repositoryFullName: 'dinilmusick/FMRL-POOL-PERSONAL-1',
    outcome: 'failure',
    checkoutCleaned: true,
    nowMs: now,
  });
  assert.equal(res.status, 'retired');
  assert.equal(res.cleanup_verified, true);
  assert.ok(calls.includes('DELETE https://api.github.com/repos/dinilmusick/FMRL-POOL-PERSONAL-1'));
  assert.ok(calls.includes('GET https://api.github.com/repos/dinilmusick/FMRL-POOL-PERSONAL-1'));
});

test('cleanupExpiredGithubFmrlPools skips pools under 7d/2000 runs and retires eligible pools (failing closed on 200)', async () => {
  const now = Date.parse('2026-12-20T00:00:00.000Z');
  const eightDaysAgo = new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString();
  const fetcher = async (url, options = {}) => {
    const method = options.method || 'GET';
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (method === 'GET' && url.endsWith('/FMRL-OK')) return new Response(null, { status: 404 });
    if (method === 'GET' && url.endsWith('/FMRL-STUCK')) return new Response('{}', { status: 200 });
    throw new Error('Unexpected fetch: ' + url);
  };
  const retired = [];
  const db = {
    rpc: async (name, params) => {
      if (name === 'atax_fmrl_pool_cleanup_candidates_v1') {
        return [
          { pool_id: 'p0', repository_full_name: 'dinilmusick/FMRL-KEEP', status: 'expired', created_at: eightDaysAgo, pr_run_count: 500 },
          { pool_id: 'p1', repository_full_name: 'dinilmusick/FMRL-OK', status: 'expired', created_at: eightDaysAgo, pr_run_count: 2100 },
          { pool_id: 'p2', repository_full_name: 'dinilmusick/FMRL-STUCK', status: 'abandoned', created_at: eightDaysAgo, pr_run_count: 2500 },
        ];
      }
      if (name === 'atax_fmrl_pool_retire_v1') {
        retired.push(params.pool_id_in);
        return { status: 'retired' };
      }
      throw new Error('Unexpected RPC: ' + name);
    },
  };
  await assert.rejects(
    cleanupExpiredGithubFmrlPools({ db, fetcher, selected: { alias: 'PERSONAL', token: 'tok' }, nowMs: now }),
    /FMRL pool cleanup verification failed/
  );
  assert.deepEqual(retired, ['p1']);
});

test('POOL_WORKFLOW suppresses raw clone and CI logs and always removes target checkout', () => {
  const wf = fmrlPoolConstants.POOL_WORKFLOW;
  assert.ok(wf.includes('GIT_ASKPASS'));
  assert.ok(wf.includes('/tmp/fmrl-clone-private.log'));
  assert.ok(wf.includes('/tmp/fmrl-direct-raw.log'));
  assert.ok(wf.includes('/tmp/fmrl-nested-raw.log'));
  assert.ok(wf.includes('sudo rm -rf -- target'));
  assert.ok(wf.includes('test ! -e target'));
  assert.ok(!wf.includes('actions/checkout'));
});
