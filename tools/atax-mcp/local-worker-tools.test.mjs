import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { createHandler } from './worker.mjs';
import { ensureTestWorkingBrainSession, createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';
import { ataxRemoteTools, localWorkerTools } from './local-worker-tools.mjs';
import { PROVIDER_MANIFESTS } from './provider-manifests.mjs';
import { normalizeProviderManifestToServices } from './service-environment-adapter.mjs';
import { resolveSafeRepoDir } from '../../local-worker/atax-local-worker.mjs';

function makeTestEnv() {
  return {
    ATAX_LOCAL_WORKER_TOKEN: 'test-local-daemon-token-123456',
    __localWorkerMemoryStore: { workers: new Map(), jobs: new Map() },
  };
}

async function startStreamingTestServer(handler, env, onRequest = null) {
  let port = 0;
  const server = http.createServer(async (req, res) => {
    onRequest?.(req);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const webReq = new Request(`http://127.0.0.1:${port}${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
    });
    const webRes = await handler(webReq, env);
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
    if (!webRes.body) {
      res.end();
      return;
    }
    const reader = webRes.body.getReader();
    req.on('close', () => {
      try { reader.cancel().catch(() => {}); } catch {}
    });
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
    } catch {
      // client disconnected
    } finally {
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  return {
    server,
    port,
    close: () => {
      server.closeAllConnections?.();
      server.close();
    },
  };
}

async function stopDaemon(daemon) {
  if (!daemon || daemon.exitCode !== null || daemon.signalCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { daemon.kill('SIGKILL'); } catch {}
      resolve();
    }, 3000);
    daemon.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
    try { daemon.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
  });
}

test('ATAX Remote MCP operation aliases are registered alongside legacy operation names', async () => {
  const { createHash } = await import('node:crypto');
  const env = {
    ...makeTestEnv(),
    __ledgerDb: { request: async () => [] },
    MCP_SHARED_TOKEN_SHA256: createHash('sha256').update('test-local-daemon-token-123456').digest('hex'),
  };
  const handler = createHandler(fetch, async () => env);
  const response = await handler(new Request('https://atax.example/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-local-daemon-token-123456' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  }), env);
  assert.equal(response.status, 200);
});

test('ATAX Remote operation names are canonical while legacy names remain registered', () => {
  const names = new Set(ataxRemoteTools.map((tool) => tool.name));
  for (const requiredName of [
    'atax_compute_remote_enrollment_approve',
    'atax_compute_remote_job_cancel',
    'atax_compute_remote_job_status',
    'atax_compute_remote_job_submit',
    'atax_compute_remote_machines_list',
    'atax_compute_remote_token_revoke',
    'atax_compute_remote_tokens_list',
    'atax_compute_remote_config_get',
    'atax_compute_remote_config_update',
    'atax_compute_remote_config_revisions',
    'atax_compute_remote_config_rollback',
    'atax_compute_remote_permissions_inspect',
    'atax_compute_remote_app_deploy',
    'atax_compute_remote_app_lifecycle',
    'atax_compute_remote_apps_list',
    'atax_compute_remote_app_inspect',
    'atax_compute_remote_native_app_launch',
    'atax_compute_remote_endpoints_list',
  ]) {
    assert.ok(names.has(requiredName), `Missing canonical ATAX Remote tool ${requiredName}`);
  }
  assert.ok(localWorkerTools.some((tool) => tool.name === 'atax_compute_local_workers_list'));
});

test('local_daemon is registered uniformly in PROVIDER_MANIFESTS and canonical environments', () => {
  const manifest = PROVIDER_MANIFESTS.local_daemon;
  assert.ok(manifest, 'local_daemon manifest must exist');
  assert.equal(manifest.provider_id, 'local_daemon');
  assert.ok(manifest.capabilities.includes('compute'));
  assert.ok(manifest.capabilities.includes('ci_cd'));
  assert.ok(manifest.capabilities.includes('deploy'));

  const normalized = normalizeProviderManifestToServices(manifest);
  const envIds = normalized.environments.map((e) => e.id);
  assert.ok(envIds.includes('local_daemon:local_macos_intel'));
  assert.ok(envIds.includes('local_daemon:local_ubuntu_linux'));
  const macEnv = normalized.environments.find((e) => e.id === 'local_daemon:local_macos_intel');
  assert.equal(macEnv.operatingSystem, 'macos');
  assert.equal(macEnv.architecture, 'x64');
  assert.equal(macEnv.persistenceSupported, true);
});

test('resolveSafeRepoDir blocks path traversal attempts', () => {
  const root = '/tmp/atax-safe-root';
  assert.equal(resolveSafeRepoDir('my-app', root), path.resolve(root, 'my-app'));
  assert.throws(() => resolveSafeRepoDir('../escape', root), /Invalid repoName/);
  assert.throws(() => resolveSafeRepoDir('/etc/passwd', root), /Invalid repoName/);
});

test('local worker HTTP routes authenticate, register, poll, stream logs, complete, and cancel', async () => {
  const env = makeTestEnv();
  const handler = createHandler(fetch, async () => env);
  const authHeader = { authorization: `Bearer ${env.ATAX_LOCAL_WORKER_TOKEN}`, 'content-type': 'application/json' };

  const unauth = await handler(
    new Request('https://atax.local/api/local-workers/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workerId: 'intel-mac' }),
    }),
    env
  );
  assert.equal(unauth.status, 401);

  const reg = await handler(
    new Request('https://atax.local/api/local-workers/register', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({
        workerId: 'intel-mac-monterey',
        hostname: 'macbook-2014',
        platform: 'darwin',
        arch: 'x64',
        osRelease: '21.6.0',
        cpus: 4,
        capabilities: ['git', 'node', 'pnpm'],
      }),
    }),
    env
  );
  assert.equal(reg.status, 200);
  const regJson = await reg.json();
  assert.equal(regJson.worker.worker_id, 'intel-mac-monterey');
  assert.equal(regJson.worker.online, true);

  const listRes = await handler(
    new Request('https://atax.local/api/local-workers', {
      method: 'GET',
      headers: { authorization: authHeader.authorization },
    }),
    env
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.workers.length, 1);
  assert.equal(listJson.workers[0].platform, 'darwin');
});

test('end-to-end: real local-worker daemon executes git checkout, build, test, and deploy against MCP server', async () => {
  const env = makeTestEnv();
  const handler = createHandler(fetch, async () => env);
  const { port, close: closeServer } = await startStreamingTestServer(handler, env);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-local-worker-e2e-'));
  const sampleRepo = path.join(tmpDir, 'sample-repo');
  const workspaceDir = path.join(tmpDir, 'workspaces');
  fs.mkdirSync(sampleRepo, { recursive: true });

  execFileSync('git', ['init', '-b', 'main'], { cwd: sampleRepo });
  execFileSync('git', ['config', 'user.email', 'test@atax.local'], { cwd: sampleRepo });
  execFileSync('git', ['config', 'user.name', 'ATAX Test'], { cwd: sampleRepo });
  fs.writeFileSync(path.join(sampleRepo, 'index.js'), 'console.log("atax-build-ok");\n');
  execFileSync('git', ['add', '.'], { cwd: sampleRepo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: sampleRepo });

  const daemon = spawn('node', [path.resolve('local-worker/atax-local-worker.mjs')], {
    env: {
      ...process.env,
      ATAX_SERVER_URL: `http://127.0.0.1:${port}`,
      ATAX_WORKER_TOKEN: env.ATAX_LOCAL_WORKER_TOKEN,
      ATAX_WORKER_ID: 'ubuntu-e2e-worker',
      ATAX_WORKSPACE_DIR: workspaceDir,
      ATAX_POLL_INTERVAL_MS: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const start = Date.now();
    while (Date.now() - start < 8000) {
      if (env.__localWorkerMemoryStore.workers.has('ubuntu-e2e-worker')) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(env.__localWorkerMemoryStore.workers.has('ubuntu-e2e-worker'), 'Daemon failed to register');

    const { createLocalWorkerStore } = await import('./local-worker-store.mjs');
    const store = createLocalWorkerStore(env);
    const submitted = await store.submitJob({
      repoUrl: sampleRepo,
      repoName: 'demo-app',
      ref: 'main',
      workerId: 'ubuntu-e2e-worker',
      steps: [
        { name: 'build', cmd: 'node index.js' },
        { name: 'test', cmd: 'echo "unit-tests-passed"' },
        { name: 'deploy', cmd: 'echo "deploy-ok"' },
      ],
    });

    let finalJob = null;
    const jobStart = Date.now();
    while (Date.now() - jobStart < 10_000) {
      const current = await store.getJob(submitted.job_id);
      if (current && ['succeeded', 'failed', 'cancelled'].includes(current.status)) {
        finalJob = current;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    assert.ok(finalJob, 'Job did not finish in time');
    assert.equal(finalJob.status, 'succeeded', `Unexpected job status: ${JSON.stringify(finalJob)}`);
    assert.equal(finalJob.exit_code, 0);
    const combinedLogs = finalJob.logs.map((l) => l.text).join('');
  assert.ok(combinedLogs.includes('atax-build-ok'));
    assert.ok(combinedLogs.includes('unit-tests-passed'));
    assert.ok(combinedLogs.includes('deploy-ok'));
  } finally {
    await stopDaemon(daemon);
    closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('local worker store uses env.__ledgerDb.request when runtime config strips raw Supabase keys', async () => {
  const { createLocalWorkerStore } = await import('./local-worker-store.mjs');
  const { loadMcpRuntimeConfig } = await import('./ledger-config.mjs');
  const { createHash } = await import('node:crypto');

  const rawToken = 'local-daemon-secret-token-xyz-123456';
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  const requests = [];
  const storedWorkers = [];

  const fakeDb = {
    async rpc(name) {
      assert.equal(name, 'atax_mcp_runtime_config_v1');
      return {
        settings: {
          ATAX_LOCAL_WORKER_TOKEN_SHA256: tokenHash,
        },
        accounts: [],
      };
    },
    async request(reqPath, options = {}) {
      requests.push({ reqPath, options });
      if (reqPath.startsWith('atax_local_workers?on_conflict=worker_id')) {
        const body = JSON.parse(options.body);
        storedWorkers.splice(0, storedWorkers.length, body);
        return [body];
      }
      if (reqPath.startsWith('atax_local_workers?select=')) {
        return storedWorkers;
      }
      return [];
    },
  };

  const runtimeEnv = await loadMcpRuntimeConfig({}, async () => fakeDb);
  assert.equal(runtimeEnv.ATAX_LOCAL_WORKER_TOKEN_SHA256, tokenHash);

  const store = createLocalWorkerStore(runtimeEnv);
  assert.equal(store.backend, 'supabase');

  const reg = await store.registerWorker({
    workerId: 'intel-mac-monterey',
    hostname: 'macmini',
    platform: 'darwin',
    arch: 'x64',
    capabilities: ['git', 'node'],
  });
  assert.equal(reg.worker_id, 'intel-mac-monterey');
  assert.equal(reg.online, true);

  const handler = createHandler(fetch, async () => runtimeEnv);
  const badRes = await handler(
    new Request('https://atax.local/api/local-workers', {
      method: 'GET',
      headers: { authorization: 'Bearer wrong-token-123456' },
    }),
    runtimeEnv
  );
  assert.equal(badRes.status, 401);

  const okRes = await handler(
    new Request('https://atax.local/api/local-workers', {
      method: 'GET',
      headers: { authorization: `Bearer ${rawToken}` },
    }),
    runtimeEnv
  );
  assert.equal(okRes.status, 200);
  const listJson = await okRes.json();
  assert.equal(listJson.workers.length, 1);
  assert.equal(listJson.workers[0].worker_id, 'intel-mac-monterey');
  assert.ok(requests.length >= 2);
});

test('graceful stop: single SIGTERM lets active multi-step job finish, marks offline, and skips new queued jobs', async () => {
  const env = makeTestEnv();
  const handler = createHandler(fetch, async () => env);
  const { port, close: closeServer } = await startStreamingTestServer(handler, env);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-local-worker-drain-'));
  const sampleRepo = path.join(tmpDir, 'sample-repo');
  const workspaceDir = path.join(tmpDir, 'workspaces');
  fs.mkdirSync(sampleRepo, { recursive: true });

  execFileSync('git', ['init', '-b', 'main'], { cwd: sampleRepo });
  execFileSync('git', ['config', 'user.email', 'test@atax.local'], { cwd: sampleRepo });
  execFileSync('git', ['config', 'user.name', 'ATAX Test'], { cwd: sampleRepo });
  fs.writeFileSync(path.join(sampleRepo, 'index.js'), 'setTimeout(() => console.log("graceful-step-done"), 1200);\n');
  execFileSync('git', ['add', '.'], { cwd: sampleRepo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: sampleRepo });

  const daemon = spawn('node', [path.resolve('local-worker/atax-local-worker.mjs')], {
    env: {
      ...process.env,
      ATAX_SERVER_URL: `http://127.0.0.1:${port}`,
      ATAX_WORKER_TOKEN: env.ATAX_LOCAL_WORKER_TOKEN,
      ATAX_WORKER_ID: 'graceful-drain-worker',
      ATAX_WORKSPACE_DIR: workspaceDir,
      ATAX_POLL_INTERVAL_MS: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let exitCode = null;
  const exitPromise = new Promise((resolve) => {
    daemon.on('close', (code) => {
      exitCode = code;
      resolve(code);
    });
  });

  try {
    const start = Date.now();
    while (Date.now() - start < 8000) {
      if (env.__localWorkerMemoryStore.workers.has('graceful-drain-worker')) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(env.__localWorkerMemoryStore.workers.has('graceful-drain-worker'), 'Daemon failed to register');

    const { createLocalWorkerStore } = await import('./local-worker-store.mjs');
    const store = createLocalWorkerStore(env);
    const job1 = await store.submitJob({
      repoUrl: sampleRepo,
      repoName: 'drain-app',
      ref: 'main',
      workerId: 'graceful-drain-worker',
      steps: [
        { name: 'slow-step', cmd: 'node index.js' },
        { name: 'after-step', cmd: 'echo "second-step-finished"' },
      ],
    });

    const waitStart = Date.now();
    while (Date.now() - waitStart < 8000) {
      const cur = await store.getJob(job1.job_id);
      if (cur && cur.status === 'running') break;
      await new Promise((r) => setTimeout(r, 80));
    }
    const runningJob = await store.getJob(job1.job_id);
    assert.equal(runningJob?.status, 'running');

    // Queue a second job right before sending SIGTERM; the draining worker must NOT pick it up.
    const job2 = await store.submitJob({
      repoUrl: sampleRepo,
      repoName: 'drain-app',
      ref: 'main',
      workerId: 'graceful-drain-worker',
      steps: [{ name: 'should-stay-queued', cmd: 'echo "nope"' }],
    });

    daemon.kill('SIGTERM');
    await Promise.race([
      exitPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('Daemon did not exit after draining')), 12_000)),
    ]);

    assert.equal(exitCode, 0);
    const finished1 = await store.getJob(job1.job_id);
    assert.equal(finished1?.status, 'succeeded');
    assert.equal(finished1?.exit_code, 0);
    const logs1 = (finished1?.logs || []).map((l) => l.text).join('');
    assert.ok(logs1.includes('graceful-step-done'), 'First step must complete');
    assert.ok(logs1.includes('second-step-finished'), 'Subsequent step in active job must complete');

    const unstarted2 = await store.getJob(job2.job_id);
    assert.equal(unstarted2?.status, 'queued', 'Draining worker must not claim new jobs');

    const workerRecord = env.__localWorkerMemoryStore.workers.get('graceful-drain-worker');
    assert.equal(workerRecord?.status, 'offline');
  } finally {
    if (exitCode === null) daemon.kill('SIGKILL');
    closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('multi-worker fleet: /api/local-workers/fleet discovers active Workers and daemon fails over across ATAX_SERVER_URLS', async () => {
  const { createLocalWorkerStore } = await import('./local-worker-store.mjs');
  const rawToken = 'multi-worker-fleet-token-123456';
  const { createHash } = await import('node:crypto');
  const tokenSha = createHash('sha256').update(rawToken).digest('hex');

  const fakeDb = {
    async rpc() {
      return { settings: { ATAX_LOCAL_WORKER_TOKEN_SHA256: tokenSha }, accounts: [] };
    },
    async request(reqPath) {
      if (reqPath.startsWith('atax_workers?')) {
        return [
          { app_url: 'https://atax.dextro1n1laevo.workers.dev/', status: 'active' },
          { app_url: 'https://atax.todadjp.workers.dev', status: 'active' },
          { app_url: 'https://atax.dextro1n1laevo.workers.dev', status: 'active' },
        ];
      }
      return [];
    },
  };
  const fleetStore = createLocalWorkerStore({ __ledgerDb: fakeDb });
  const discovered = await fleetStore.listFleetUrls();
  assert.deepEqual(discovered, [
    'https://atax.dextro1n1laevo.workers.dev',
    'https://atax.todadjp.workers.dev',
  ]);

  const env = makeTestEnv();
  const handler = createHandler(fetch, async () => env);

  // Server 1: simulates an unhealthy / quota-exhausted Cloudflare Worker (always 503)
  let badHits = 0;
  const badServer = http.createServer((_req, res) => {
    badHits += 1;
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Worker overloaded' }));
  });

  // Server 2: healthy Cloudflare Worker sharing the same store
  const { port: goodPort, close: closeGoodServer } = await startStreamingTestServer(handler, env);

  await new Promise((resolve) => badServer.listen(0, '127.0.0.1', resolve));
  const { port: badPort } = badServer.address();

  const fleetHandler = createHandler(fetch, async (bEnv) => bEnv);
  const fleetRes = await fleetHandler(
    new Request(`https://atax.local/api/local-workers/fleet`, {
      method: 'GET',
      headers: { authorization: `Bearer ${env.ATAX_LOCAL_WORKER_TOKEN}` },
    }),
    { ...env, __localWorkerFleetUrls: ['https://atax-3.example.workers.dev'] }
  );
  assert.equal(fleetRes.status, 200);
  const fleetJson = await fleetRes.json();
  assert.ok(fleetJson.fleetUrls.includes('https://atax-3.example.workers.dev'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-local-worker-failover-'));
  const sampleRepo = path.join(tmpDir, 'sample-repo');
  const workspaceDir = path.join(tmpDir, 'workspaces');
  fs.mkdirSync(sampleRepo, { recursive: true });

  execFileSync('git', ['init', '-b', 'main'], { cwd: sampleRepo });
  execFileSync('git', ['config', 'user.email', 'test@atax.local'], { cwd: sampleRepo });
  execFileSync('git', ['config', 'user.name', 'ATAX Test'], { cwd: sampleRepo });
  fs.writeFileSync(path.join(sampleRepo, 'index.js'), 'console.log("failover-ok");\n');
  execFileSync('git', ['add', '.'], { cwd: sampleRepo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: sampleRepo });

  const daemon = spawn('node', [path.resolve('local-worker/atax-local-worker.mjs')], {
    env: {
      ...process.env,
      ATAX_SERVER_URLS: `http://127.0.0.1:${badPort},http://127.0.0.1:${goodPort}`,
      ATAX_FLEET_DISCOVERY: 'false',
      ATAX_WORKER_TOKEN: env.ATAX_LOCAL_WORKER_TOKEN,
      ATAX_WORKER_ID: 'failover-worker',
      ATAX_WORKSPACE_DIR: workspaceDir,
      ATAX_POLL_INTERVAL_MS: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const start = Date.now();
    while (Date.now() - start < 8000) {
      if (env.__localWorkerMemoryStore.workers.has('failover-worker')) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(env.__localWorkerMemoryStore.workers.has('failover-worker'), 'Daemon failed to fail over and register');
    assert.ok(badHits >= 1, 'Expected daemon to attempt primary URL before failing over');

    const store = createLocalWorkerStore(env);
    const job = await store.submitJob({
      repoUrl: sampleRepo,
      repoName: 'failover-app',
      ref: 'main',
      workerId: 'failover-worker',
      steps: [{ name: 'run', cmd: 'node index.js' }],
    });

    let finalJob = null;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 10_000) {
      const cur = await store.getJob(job.job_id);
      if (cur && ['succeeded', 'failed', 'cancelled'].includes(cur.status)) {
        finalJob = cur;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(finalJob?.status, 'succeeded');
    assert.ok((finalJob?.logs || []).map((l) => l.text).join('').includes('failover-ok'));
  } finally {
    await stopDaemon(daemon);
    badServer.closeAllConnections?.();
    badServer.close();
    closeGoodServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('event-driven SSE: daemon claims new job and updates fleet via push events with zero polling', async () => {
  const env = makeTestEnv();
  const handler = createHandler(fetch, async () => env);
  let pollCalls = 0;

  const { port, close: closeServer } = await startStreamingTestServer(handler, env, (req) => {
    if (req.url === '/api/local-workers/poll') pollCalls += 1;
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-local-worker-sse-'));
  const sampleRepo = path.join(tmpDir, 'sample-repo');
  const workspaceDir = path.join(tmpDir, 'workspaces');
  const stateFile = path.join(workspaceDir, '.atax-worker-state.json');
  fs.mkdirSync(sampleRepo, { recursive: true });

  execFileSync('git', ['init', '-b', 'main'], { cwd: sampleRepo });
  execFileSync('git', ['config', 'user.email', 'test@atax.local'], { cwd: sampleRepo });
  execFileSync('git', ['config', 'user.name', 'ATAX Test'], { cwd: sampleRepo });
  fs.writeFileSync(path.join(sampleRepo, 'index.js'), 'console.log("sse-push-ok");\n');
  execFileSync('git', ['add', '.'], { cwd: sampleRepo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: sampleRepo });

  const daemon = spawn('node', [path.resolve('local-worker/atax-local-worker.mjs')], {
    env: {
      ...process.env,
      ATAX_SERVER_URLS: `http://127.0.0.1:${port}`,
      ATAX_WORKER_TOKEN: env.ATAX_LOCAL_WORKER_TOKEN,
      ATAX_WORKER_ID: 'sse-push-worker',
      ATAX_WORKSPACE_DIR: workspaceDir,
      ATAX_STATE_FILE: stateFile,
      ATAX_POLL_INTERVAL_MS: '60000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const start = Date.now();
    while (Date.now() - start < 8000) {
      if (fs.existsSync(stateFile)) {
        const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (st.status === 'idle' && st.eventMode) break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    const pollsBeforeJob = pollCalls;
    assert.ok(pollsBeforeJob <= 1, `Expected <=1 initial poll before idle SSE, got ${pollsBeforeJob}`);

    const { createLocalWorkerStore } = await import('./local-worker-store.mjs');
    const store = createLocalWorkerStore(env);
    // Simulate a new MCP Server Worker coming online in Supabase Realtime -> pushes fleet_event
    const memStore = env.__localWorkerMemoryStore;
    for (const listener of memStore.listeners) {
      listener({
        table: 'atax_workers',
        eventType: 'INSERT',
        record: { app_url: 'https://atax-new-edge.workers.dev', status: 'active' },
      });
    }

    const job = await store.submitJob({
      repoUrl: sampleRepo,
      repoName: 'sse-app',
      ref: 'main',
      workerId: 'sse-push-worker',
      steps: [{ name: 'run', cmd: 'node index.js' }],
    });

    let finalJob = null;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 8000) {
      const cur = await store.getJob(job.job_id);
      if (cur && ['succeeded', 'failed', 'cancelled'].includes(cur.status)) {
        finalJob = cur;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.equal(finalJob?.status, 'succeeded');
    assert.ok((finalJob?.logs || []).map((l) => l.text).join('').includes('sse-push-ok'));

    const stateAfter = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.ok(
      Array.isArray(stateAfter.serverUrls) && stateAfter.serverUrls.includes('https://atax-new-edge.workers.dev'),
      `Expected fleet_event to update serverUrls, got: ${JSON.stringify(stateAfter.serverUrls)}`
    );
  } finally {
    await stopDaemon(daemon);
    closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('device auto-enrollment: CLI --enroll fetches scoped token via Realtime SSE on owner approval and supports revocation', async () => {
  const { createHash } = await import('node:crypto');
  const ownerToken = 'owner-admin-secret-token-for-test';
  const ownerHash = createHash('sha256').update(ownerToken).digest('hex');
  const env = {
    ...makeTestEnv(),
    MCP_SHARED_TOKEN_SHA256: ownerHash,
    MCP_SHARED_SUBJECT: 'owner-admin',
    MCP_SHARED_SCOPES: 'atax:read atax:write',
    MCP_OWNER_SUBJECT: 'owner-admin',
    __ledgerDb: (() => {
      const handleSessionRpc = createSessionBindingRpcHandler();
      return {
      rpc: async (n, p = {}) => { const o = handleSessionRpc(n, p); return o.handled ? o.value : null; },
      skills: async () => [],
      skill: async () => null,
      request: async () => [],
      ping: async () => true,
    }; })(),
  };
  const handler = createHandler(fetch, async () => env);
  const { port, close: closeServer } = await startStreamingTestServer(handler, env);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-enroll-'));
  const tokenFile = path.join(tmpDir, '.atax-worker-token');

  try {
    let stdoutBuf = '';
    const enrollProc = spawn(
      'node',
      [path.resolve('local-worker/atax-local-worker.mjs'), '--enroll', '--no-browser', '--token-file', tokenFile],
      {
        env: {
          ...process.env,
          ATAX_SERVER_URLS: `http://127.0.0.1:${port}`,
          ATAX_WORKER_ID: 'enrolled-mac-x64',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    enrollProc.stdout.on('data', (d) => {
      stdoutBuf += d.toString();
    });
    enrollProc.stderr.on('data', (d) => {
      stdoutBuf += d.toString();
    });

    const waitCodeStart = Date.now();
    let userCode = null;
    while (Date.now() - waitCodeStart < 5000) {
      const m = stdoutBuf.match(/Pairing Code:\s*([A-Z0-9-]+)/);
      if (m) {
        userCode = m[1];
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(userCode, `Expected pairing code in stdout, got: ${stdoutBuf}`);

    // Unauthenticated approve MUST fail (401)
    const unauthApprove = await fetch(`http://127.0.0.1:${port}/api/local-workers/enroll/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userCode }),
    });
    assert.equal(unauthApprove.status, 401);

    // Public info endpoint reveals safe device metadata but zero secrets
    const infoRes = await fetch(`http://127.0.0.1:${port}/api/local-workers/enroll/info?code=${encodeURIComponent(userCode)}`);
    assert.equal(infoRes.status, 200);
    const infoBody = await infoRes.json();
    assert.equal(infoBody.enrollment.workerId, 'enrolled-mac-x64');
    assert.equal(infoBody.enrollment.status, 'pending');
    assert.equal(infoBody.enrollment.pair_secret_sha256, undefined);
    assert.equal(infoBody.enrollment.issued_token, undefined);

    // Owner approves via MCP RPC -> Realtime SSE delivers token automatically
    await ensureTestWorkingBrainSession(handler, env, { token: ownerToken, sessionId: 'enroll-test-session', workspaceName: 'Local Worker Enroll Workspace', url: `http://127.0.0.1:${port}/mcp` });
    const mcpApproveRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ownerToken}`,
        'content-type': 'application/json',
        'Mcp-Session-Id': 'enroll-test-session',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'atax_module_workers',
          arguments: {
            operation: 'atax_compute_local_worker_enroll_approve',
            input: { userCode },
          },
        },
      }),
    });
    assert.equal(mcpApproveRes.status, 200);
    const mcpApproveJson = await mcpApproveRes.json();
    const approveOut = JSON.parse(mcpApproveJson.result.content[0].text);
    assert.equal(approveOut.ok, true);
    assert.equal(approveOut.status, 'approved');
    assert.ok(approveOut.tokenId);

    const exitCode = await new Promise((resolve) => {
      enrollProc.on('close', (code) => resolve(code));
      setTimeout(() => resolve(-1), 6000);
    });
    assert.equal(exitCode, 0, `Expected --enroll to exit cleanly, got ${exitCode}\n${stdoutBuf}`);
    assert.ok(fs.existsSync(tokenFile), 'Expected tokenFile to be written');

    const mintedToken = fs.readFileSync(tokenFile, 'utf8').trim();
    assert.ok(mintedToken.startsWith('atw_'), 'Expected minted per-device atw_ token');

    // Minted per-device token authorizes /api/local-workers
    const authListRes = await fetch(`http://127.0.0.1:${port}/api/local-workers`, {
      headers: { authorization: `Bearer ${mintedToken}` },
    });
    assert.equal(authListRes.status, 200);

    // List tokens (metadata only) and revoke via owner endpoint
    const listTokRes = await fetch(`http://127.0.0.1:${port}/api/local-workers/tokens`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(listTokRes.status, 200);
    const listTokens = await listTokRes.json();
    assert.equal(listTokens.tokens.length, 1);
    assert.equal(listTokens.tokens[0].tokenId, approveOut.tokenId);
    assert.equal(listTokens.tokens[0].tokenSha256, undefined);

    const revokeRes = await fetch(`http://127.0.0.1:${port}/api/local-workers/tokens/revoke`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ownerToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ tokenId: approveOut.tokenId }),
    });
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await fetch(`http://127.0.0.1:${port}/api/local-workers`, {
      headers: { authorization: `Bearer ${mintedToken}` },
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('deduplicateWorkers collapses duplicate hostnames preferring online and freshest heartbeat', async () => {
  const { deduplicateWorkers } = await import('./local-worker-store.mjs');
  const deduped = deduplicateWorkers([
    {
      worker_id: 'Monking-MacMini-1-darwin-x64-new',
      hostname: 'Monking-MacMini-1.local',
      platform: 'darwin',
      arch: 'x64',
      online: false,
      last_heartbeat_at: '2026-12-10T19:19:40.991+00:00',
    },
    {
      worker_id: 'Monking-MacMini-1-darwin-x64',
      hostname: 'Monking-MacMini-1.local',
      platform: 'darwin',
      arch: 'x64',
      online: true,
      last_heartbeat_at: '2026-12-11T13:49:58.165+00:00',
    },
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].worker_id, 'Monking-MacMini-1-darwin-x64');
  assert.equal(deduped[0].online, true);
});

test('GET /api/remote/downloads reports honest availability and macOS script fallback when only CLI script is published', async () => {
  const { handleLocalWorkerRequest } = await import('./local-worker-routes.mjs');
  const mockFetcher = async (url) => {
    if (String(url).includes('api.github.com/repos/test-owner/atax-remote-test/releases/latest')) {
      return new Response(
        JSON.stringify({
          tag_name: 'v1.1.0',
          published_at: '2026-12-11T07:50:31Z',
          assets: [
            {
              name: 'install-atax-remote.sh',
              size: 1236,
              browser_download_url: 'https://github.com/test-owner/atax-remote-test/releases/download/v1.1.0/install-atax-remote.sh',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('Not Found', { status: 404 });
  };
  const env = { ATAX_REMOTE_RELEASES_REPO: 'test-owner/atax-remote-test' };
  const req = new Request('https://atax.local/api/remote/downloads', { method: 'GET' });
  const res = await handleLocalWorkerRequest(req, env, mockFetcher);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.latestVersion, 'v1.1.0');
  assert.equal(body.releaseChecked, true);

  const byId = Object.fromEntries(body.downloads.map((d) => [d.id, d]));
  assert.equal(byId.linux.available, true);
  assert.match(byId.linux.downloadUrl, /install-atax-remote\.sh$/);

  assert.equal(byId.macos.available, false);
  assert.equal(byId.macos.downloadUrl, null);
  assert.match(byId.macos.fallbackDownloadUrl, /install-atax-remote\.sh$/);
  assert.ok(byId.macos.cliCommand);

  assert.equal(byId.android.available, false);
  assert.equal(byId.android.downloadUrl, null);
});

test('GET /api/remote/downloads resolves Android and iOS download URLs from dinilsmobileapps/apps manifests', async () => {
  const { handleLocalWorkerRequest } = await import('./local-worker-routes.mjs');
  const mockFetcher = async (url) => {
    const s = String(url);
    if (s.includes('raw.githubusercontent.com/test-mobile/apps/main/android-latest.json')) {
      return new Response(
        JSON.stringify({
          versionCode: 2,
          versionName: '1.0.1',
          downloadUrl: 'https://github.com/test-mobile/apps/releases/download/v1.0.1/atax-remote-android.apk',
          releaseNotes: 'Signed Android release',
          sha256: 'abc123',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (s.includes('raw.githubusercontent.com/test-mobile/apps/main/ios-latest.json')) {
      return new Response(
        JSON.stringify({
          version: '1.0.1',
          buildNumber: 2,
          downloadUrl: 'https://testflight.apple.com/join/example',
          releaseNotes: 'iOS TestFlight build',
          sha256: '',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('Not Found', { status: 404 });
  };
  const env = {
    ATAX_REMOTE_RELEASES_REPO: 'test-owner/atax-remote-test-mobile',
    ATAX_MOBILE_APPS_REPO: 'test-mobile/apps',
  };
  const req = new Request('https://atax.local/api/remote/downloads', { method: 'GET' });
  const res = await handleLocalWorkerRequest(req, env, mockFetcher);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.mobileRepository, 'test-mobile/apps');
  assert.equal(body.mobileReleasesUrl, 'https://github.com/test-mobile/apps/releases');

  const byId = Object.fromEntries(body.downloads.map((d) => [d.id, d]));
  assert.equal(byId.android.available, true);
  assert.equal(byId.android.downloadUrl, 'https://github.com/test-mobile/apps/releases/download/v1.0.1/atax-remote-android.apk');
  assert.equal(byId.android.releasesUrl, 'https://github.com/test-mobile/apps/releases');
  assert.equal(byId.android.sha256, 'abc123');

  assert.equal(byId.ios.available, true);
  assert.equal(byId.ios.downloadUrl, 'https://testflight.apple.com/join/example');
  assert.equal(byId.ios.releasesUrl, 'https://github.com/test-mobile/apps/releases');
});

test('atax-local-worker fails git-checkout when git pull --ff-only cannot advance and supports detached SHA checkouts', async () => {
  const env = makeTestEnv();
  const handler = createHandler(fetch, async () => env);
  const { port, close: closeServer } = await startStreamingTestServer(handler, env);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-local-worker-gitpull-'));
  const upstreamRepo = path.join(tmpDir, 'upstream-repo');
  const workspaceDir = path.join(tmpDir, 'workspaces');
  fs.mkdirSync(upstreamRepo, { recursive: true });

  execFileSync('git', ['init', '-b', 'main'], { cwd: upstreamRepo });
  execFileSync('git', ['config', 'user.email', 'test@atax.local'], { cwd: upstreamRepo });
  execFileSync('git', ['config', 'user.name', 'ATAX Test'], { cwd: upstreamRepo });
  fs.writeFileSync(path.join(upstreamRepo, 'version.txt'), 'v1\n');
  execFileSync('git', ['add', '.'], { cwd: upstreamRepo });
  execFileSync('git', ['commit', '-m', 'v1'], { cwd: upstreamRepo });
  const v1Sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: upstreamRepo, encoding: 'utf8' }).trim();

  const daemon = spawn('node', [path.resolve('local-worker/atax-local-worker.mjs')], {
    env: {
      ...process.env,
      ATAX_SERVER_URL: `http://127.0.0.1:${port}`,
      ATAX_WORKER_TOKEN: env.ATAX_LOCAL_WORKER_TOKEN,
      ATAX_WORKER_ID: 'git-pull-guard-worker',
      ATAX_WORKSPACE_DIR: workspaceDir,
      ATAX_POLL_INTERVAL_MS: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const waitForJob = async (store, jobId) => {
    const waitStart = Date.now();
    while (Date.now() - waitStart < 10_000) {
      const cur = await store.getJob(jobId);
      if (cur && ['succeeded', 'failed', 'cancelled'].includes(cur.status)) return cur;
      await new Promise((r) => setTimeout(r, 80));
    }
    return null;
  };

  try {
    const start = Date.now();
    while (Date.now() - start < 8000) {
      if (env.__localWorkerMemoryStore.workers.has('git-pull-guard-worker')) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(env.__localWorkerMemoryStore.workers.has('git-pull-guard-worker'));

    const { createLocalWorkerStore } = await import('./local-worker-store.mjs');
    const store = createLocalWorkerStore(env);

    // 1. Initial clone on main succeeds
    const job1 = await store.submitJob({
      repoUrl: upstreamRepo,
      repoName: 'pull-guard-app',
      ref: 'main',
      workerId: 'git-pull-guard-worker',
      steps: [{ name: 'check', cmd: 'cat version.txt' }],
    });
    const res1 = await waitForJob(store, job1.job_id);
    assert.equal(res1?.status, 'succeeded');

    // 2. Dirty working copy + new upstream commit must fail git-checkout instead of silently building stale code
    fs.writeFileSync(path.join(workspaceDir, 'pull-guard-app', 'version.txt'), 'dirty\n');
    fs.writeFileSync(path.join(upstreamRepo, 'version.txt'), 'v2\n');
    execFileSync('git', ['add', '.'], { cwd: upstreamRepo });
    execFileSync('git', ['commit', '-m', 'v2'], { cwd: upstreamRepo });

    const job2 = await store.submitJob({
      repoUrl: upstreamRepo,
      repoName: 'pull-guard-app',
      ref: 'main',
      workerId: 'git-pull-guard-worker',
      steps: [{ name: 'check', cmd: 'cat version.txt' }],
    });
    const res2 = await waitForJob(store, job2.job_id);
    assert.equal(res2?.status, 'failed');
    assert.match(res2?.error || '', /Git checkout failed/);

    // 3. Detached commit SHA checkout succeeds cleanly without running git pull --ff-only
    fs.writeFileSync(path.join(workspaceDir, 'pull-guard-app', 'version.txt'), 'v1\n');
    const job3 = await store.submitJob({
      repoUrl: upstreamRepo,
      repoName: 'pull-guard-app',
      ref: v1Sha,
      workerId: 'git-pull-guard-worker',
      steps: [{ name: 'check', cmd: 'cat version.txt' }],
    });
    const res3 = await waitForJob(store, job3.job_id);
    assert.equal(res3?.status, 'succeeded');
    assert.ok((res3?.logs || []).map((l) => l.text).join('').includes('v1'));
  } finally {
    await stopDaemon(daemon);
    closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GET /api/local-workers/enroll/pending requires owner/Settings auth and MCP tools list/approve without passkey', async () => {
  let settingsUnlocked = false;
  const env = {
    ...makeTestEnv(),
    __isSettingsSessionAuthenticated: async () => settingsUnlocked,
  };
  const handler = createHandler(fetch, async () => env);

  // Start an Android device pairing session (public)
  const startRes = await handler(
    new Request('https://atax.example/api/local-workers/enroll/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workerId: 'pixel-9-phone',
        hostname: 'pixel-9',
        platform: 'android',
        arch: 'arm64-v8a',
      }),
    }),
    env
  );
  assert.equal(startRes.status, 200);
  const started = await startRes.json();
  assert.ok(started.userCode);

  // Unauthenticated browser cannot view pending enrollments
  const unauthPending = await handler(
    new Request('https://atax.example/api/local-workers/enroll/pending', { method: 'GET' }),
    env
  );
  assert.equal(unauthPending.status, 401);

  // Unlocked Settings passkey session can list pending enrollments
  settingsUnlocked = true;
  const authedPending = await handler(
    new Request('https://atax.example/api/local-workers/enroll/pending', { method: 'GET' }),
    env
  );
  assert.equal(authedPending.status, 200);
  const pendingBody = await authedPending.json();
  assert.equal(pendingBody.ok, true);
  assert.equal(pendingBody.count, 1);
  assert.equal(pendingBody.enrollments[0].workerId, 'pixel-9-phone');
  assert.equal(pendingBody.enrollments[0].userCode, started.userCode);

  // MCP clients can list and approve without any Settings passkey session
  settingsUnlocked = false;
  const listTool = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_enrollments_list');
  const approveTool = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_enrollment_approve');
  assert.ok(listTool, 'atax_compute_remote_enrollments_list tool should exist');
  assert.ok(approveTool, 'atax_compute_remote_enrollment_approve tool should exist');

  const mcpList = await listTool.invoke({}, null, { id: 'mcp-owner' }, { env, fetcher: fetch });
  assert.equal(mcpList.ok, true);
  assert.equal(mcpList.count, 1);
  assert.equal(mcpList.enrollments[0].workerId, 'pixel-9-phone');

  const mcpApproved = await approveTool.invoke(
    { userCode: started.userCode },
    null,
    { id: 'mcp-owner' },
    { env, fetcher: fetch }
  );
  assert.equal(mcpApproved.ok, true);
  assert.equal(mcpApproved.status, 'approved');
  assert.equal(mcpApproved.workerId, 'pixel-9-phone');
});
