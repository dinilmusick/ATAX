import test from 'node:test';
import assert from 'node:assert/strict';
import { fernaTools } from './elements/ferna-tools.mjs';
import { terraTools } from './elements/terra-tools.mjs';
import {
  createLocalWorkerStore,
  DEFAULT_STALE_HEARTBEAT_SECONDS,
} from './local-worker-store.mjs';

const findTool = (list, name) => {
  const match = list.find((t) => t.name === name);
  assert.ok(match, `Expected tool ${name}`);
  return match;
};

test('fernaTools handles 4-arg MCP invoke and prefers in-process __dispatchFerna', async () => {
  const calls = [];
  const runtimeCtx = {
    env: {
      __dispatchFerna: async (path, opts) => {
        calls.push({ path, opts });
        return {
          status: 200,
          body: { furnace: { id: 'furnace_test1', name: 'Calculator Furnace' } },
        };
      },
    },
  };
  const upsert = findTool(fernaTools, 'atax_ferna_furnace_upsert');
  const res = await upsert.invoke(
    { name: 'Calculator Furnace', stackProfile: 'node_ts' },
    { isDb: true },
    { id: 'operator' },
    runtimeCtx
  );
  assert.equal(res.ok, true);
  assert.equal(res.furnace.id, 'furnace_test1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/ferna/furnaces');
  assert.equal(calls[0].opts.method, 'POST');
});

test('fernaTools falls back to __appOrigin with Origin header and ctx.fetcher', async () => {
  const seen = [];
  const runtimeCtx = {
    env: { __appOrigin: 'https://atax.todadjp.workers.dev/' },
    fetcher: async (url, init) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ element: 'ferna', furnaces: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
  const overview = findTool(fernaTools, 'atax_ferna_overview');
  const res = await overview.invoke({}, { isDb: true }, { id: 'op' }, runtimeCtx);
  assert.equal(res.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://atax.todadjp.workers.dev/api/ferna/overview?ownerKey=default');
  assert.equal(seen[0].init.headers.Origin, 'https://atax.todadjp.workers.dev');
});

test('terraTools handles 4-arg MCP invoke, in-process __dispatchTerra, shards, and actions', async () => {
  const calls = [];
  const runtimeCtx = {
    env: {
      __dispatchTerra: async (path, opts) => {
        calls.push({ path, opts });
        return { status: 200, body: { action: opts?.body?.action || 'ok', burrow: { id: 'burrow_1', healthStatus: 'healthy' } } };
      },
    },
  };
  const actionTool = findTool(terraTools, 'atax_terra_burrow_action');
  const res = await actionTool.invoke(
    { burrowId: 'burrow_1', action: 'health_check' },
    { isDb: true },
    { id: 'op' },
    runtimeCtx
  );
  assert.equal(res.ok, true);
  assert.equal(res.action, 'health_check');
  assert.equal(calls[0].path, '/api/terra/burrows/burrow_1/actions');
  assert.equal(calls[0].opts.method, 'POST');

  const execTool = findTool(terraTools, 'atax_terra_burrow_exec');
  const execRes = await execTool.invoke(
    { burrowId: 'burrow_1', command: 'GET /health' },
    { isDb: true },
    { id: 'op' },
    runtimeCtx
  );
  assert.equal(execRes.ok, true);
  assert.equal(calls[1].path, '/api/terra/burrows/burrow_1/exec');
  assert.equal(calls[1].opts.method, 'POST');
  assert.equal(calls[1].opts.body.command, 'GET /health');
});

test('fernaTools exposes atax_ferna_furnace_activity and atax_ferna_furnace_exec for MCP clients', async () => {
  const calls = [];
  const runtimeCtx = {
    env: {
      __dispatchFerna: async (path, opts) => {
        calls.push({ path, opts });
        return {
          status: 200,
          body: path.endsWith('/activity')
            ? { furnaceId: 'f_1', events: [], loadedRepo: { url: 'https://github.com/dinilmusick/calculator', branch: 'main' } }
            : { ok: true, command: opts?.body?.command, exitCode: 0, output: 'Validated Skipo CLI command' },
        };
      },
    },
  };
  const actTool = findTool(fernaTools, 'atax_ferna_furnace_activity');
  const actRes = await actTool.invoke({ furnaceId: 'f_1' }, { isDb: true }, { id: 'op' }, runtimeCtx);
  assert.equal(actRes.ok, true);
  assert.equal(calls[0].path, '/api/ferna/furnaces/f_1/activity');

  const execTool = findTool(fernaTools, 'atax_ferna_furnace_exec');
  const execRes = await execTool.invoke(
    { furnaceId: 'f_1', command: 'skipo check .' },
    { isDb: true },
    { id: 'op' },
    runtimeCtx
  );
  assert.equal(execRes.ok, true);
  assert.equal(calls[1].path, '/api/ferna/furnaces/f_1/exec');
  assert.equal(calls[1].opts.method, 'POST');
  assert.equal(calls[1].opts.body.command, 'skipo check .');
});

test('localWorkerStore listWorkers defaults to 120s staleness parity and clears stale busy state', async () => {
  assert.equal(DEFAULT_STALE_HEARTBEAT_SECONDS, 120);
  const store = createLocalWorkerStore({});
  const workerId = 'test-macmini-parity';

  await store.registerWorker({
    workerId,
    hostname: 'MacMini.local',
    platform: 'darwin',
    arch: 'x64',
    capabilities: ['git', 'node'],
  });

  const fresh = (await store.listWorkers()).find((w) => (w.worker_id || w.workerId) === workerId);
  assert.equal(fresh.online, true);
  assert.equal(fresh.connection_state || fresh.connectionState, 'connected');
  assert.equal(fresh.execution_state || fresh.executionState, 'available');

  await store.heartbeatWorker(workerId, {
    status: 'busy',
    currentJobId: 'job_123',
    executionState: 'busy',
    metadata: { executionState: 'busy', activeInvocations: 1 },
  });
  await store.releaseWorkerSlotIfMatches(workerId, 'job_123');

  const afterRelease = (await store.listWorkers()).find((w) => (w.worker_id || w.workerId) === workerId);
  assert.equal(afterRelease.status, 'idle');
  assert.equal(afterRelease.current_job_id, null);
  assert.equal(afterRelease.execution_state || afterRelease.executionState, 'available');

  await store.heartbeatWorker(workerId, {
    status: 'idle',
    executionState: 'busy',
    metadata: { executionState: 'busy', activeInvocations: 0 },
  });
  const wAfter = (await store.listWorkers({ staleAfterSeconds: 120 })).find((w) => (w.worker_id || w.workerId) === workerId);
  assert.equal(wAfter.execution_state || wAfter.executionState, 'available');
});
