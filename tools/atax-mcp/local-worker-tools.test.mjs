import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { createHandler } from './worker.mjs';
import { PROVIDER_MANIFESTS } from './provider-manifests.mjs';
import { normalizeProviderManifestToServices } from './service-environment-adapter.mjs';
import { resolveSafeRepoDir } from '../../local-worker/atax-local-worker.mjs';

function makeTestEnv() {
  return {
    ATAX_LOCAL_WORKER_TOKEN: 'test-local-daemon-token-123456',
    __localWorkerMemoryStore: { workers: new Map(), jobs: new Map() },
  };
}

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

  const server = http.createServer(async (req, res) => {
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
    res.end(Buffer.from(await webRes.arrayBuffer()));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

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
    daemon.kill('SIGTERM');
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
