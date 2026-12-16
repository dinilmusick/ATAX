import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureGithubFmrlPool,
  configureGithubFmrlRun,
  releaseGithubFmrlPool,
  cleanupExpiredGithubFmrlPools,
  resolvePoolTtlHours,
  fmrlPoolConstants,
} from './fmrl-pool.mjs';

test('resolvePoolTtlHours supports configurable retention and rejects invalid values', () => {
  assert.equal(resolvePoolTtlHours({}), 168);
  assert.equal(resolvePoolTtlHours({ FMRL_POOL_TTL_HOURS: '12' }), 12);
  assert.equal(resolvePoolTtlHours({ FMRL_RETENTION_HOURS: '6' }), 6);
  assert.equal(resolvePoolTtlHours({ FMRL_POOL_TTL_HOURS: '12' }, 24), 24);
  assert.throws(() => resolvePoolTtlHours({}, 0), /> 0/);
  assert.throws(() => resolvePoolTtlHours({}, 1000), /<= 720/);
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

test('releaseGithubFmrlPool deletes and verifies 404 when pool is retiring (expired or unverified checkout cleanup)', async () => {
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
        return { status: 'retiring', pool_id: 'pool-1', repository_full_name: 'dinilmusick/FMRL-POOL-PERSONAL-1' };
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
  });
  assert.equal(res.status, 'retired');
  assert.equal(res.cleanup_verified, true);
  assert.ok(calls.includes('DELETE https://api.github.com/repos/dinilmusick/FMRL-POOL-PERSONAL-1'));
  assert.ok(calls.includes('GET https://api.github.com/repos/dinilmusick/FMRL-POOL-PERSONAL-1'));
});

test('cleanupExpiredGithubFmrlPools retires expired/abandoned pools and fails closed on 200', async () => {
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
          { pool_id: 'p1', repository_full_name: 'dinilmusick/FMRL-OK', status: 'expired' },
          { pool_id: 'p2', repository_full_name: 'dinilmusick/FMRL-STUCK', status: 'abandoned' },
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
    cleanupExpiredGithubFmrlPools({ db, fetcher, selected: { alias: 'PERSONAL', token: 'tok' } }),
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
