import { wrapHandlerWithWorkflowBridge } from './test-session-bootstrap.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHandler as _rawCreateHandler } from './worker.mjs';
const createHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateHandler(...args));
import { ensureTestWorkingBrainSession, createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';
import { ataxRemoteTools, localWorkerTools } from './local-worker-tools.mjs';
import { PROVIDER_MANIFESTS } from './provider-manifests.mjs';
import { normalizeProviderManifestToServices } from './service-environment-adapter.mjs';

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

async function readSseUntil(response, predicate, timeoutMs = 4000) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const events = [];
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      const remaining = Math.max(50, deadline - Date.now());
      const chunk = await Promise.race([
        reader.read(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('SSE read timeout')), remaining)),
      ]);
      if (chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      const frames = buf.split(/\r?\n\r?\n/);
      buf = frames.pop() || '';
      for (const frame of frames) {
        if (!frame.trim()) continue;
        let event = 'message';
        const dataLines = [];
        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length > 0) {
          const raw = dataLines.join('\n');
          let parsed = raw;
          try { parsed = JSON.parse(raw); } catch {}
          events.push({ event, data: parsed });
          if (predicate(events)) return events;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return events;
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

test('multi-worker fleet: /api/local-workers/fleet discovers active Workers', async () => {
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
  const fleetHandler = createHandler(fetch, async (bEnv) => bEnv);
  const fleetRes = await fleetHandler(
    new Request('https://atax.local/api/local-workers/fleet', {
      method: 'GET',
      headers: { authorization: `Bearer ${env.ATAX_LOCAL_WORKER_TOKEN}` },
    }),
    { ...env, __localWorkerFleetUrls: ['https://atax-3.example.workers.dev'] }
  );
  assert.equal(fleetRes.status, 200);
  const fleetJson = await fleetRes.json();
  assert.ok(fleetJson.fleetUrls.includes('https://atax-3.example.workers.dev'));
});

test('event-driven SSE: /api/local-workers/events pushes connected, fleet_event, and job_event in real time', async () => {
  const env = makeTestEnv();
  const handler = createHandler(fetch, async () => env);
  const { port, close: closeServer } = await startStreamingTestServer(handler, env);

  try {
    const sseRes = await fetch(`http://127.0.0.1:${port}/api/local-workers/events?workerId=sse-push-worker`, {
      headers: { authorization: `Bearer ${env.ATAX_LOCAL_WORKER_TOKEN}` },
    });
    assert.equal(sseRes.status, 200);

    const ssePromise = readSseUntil(
      sseRes,
      (events) => events.some((e) => e.event === 'fleet_event') && events.some((e) => e.event === 'job_event')
    );

    const start = Date.now();
    while (Date.now() - start < 3000) {
      if ((env.__localWorkerMemoryStore.listeners?.size || 0) > 0) break;
      await new Promise((r) => setTimeout(r, 30));
    }

    for (const listener of env.__localWorkerMemoryStore.listeners) {
      listener({
        table: 'atax_workers',
        eventType: 'INSERT',
        record: { app_url: 'https://atax-new-edge.workers.dev', status: 'active' },
      });
    }

    const { createLocalWorkerStore } = await import('./local-worker-store.mjs');
    const store = createLocalWorkerStore(env);
    const job = await store.submitJob({
      repoUrl: 'https://github.com/test/sse-app.git',
      repoName: 'sse-app',
      ref: 'main',
      workerId: 'sse-push-worker',
      steps: [{ name: 'run', cmd: 'node index.js' }],
    });

    const events = await ssePromise;
    assert.ok(events.some((e) => e.event === 'connected'));
    const fleetEvt = events.find((e) => e.event === 'fleet_event');
    assert.equal(fleetEvt?.data?.appUrl, 'https://atax-new-edge.workers.dev');
    const jobEvt = events.find((e) => e.event === 'job_event' && e.data?.jobId === job.job_id);
    assert.equal(jobEvt?.data?.preferredWorkerId, 'sse-push-worker');
  } finally {
    closeServer();
  }
});

test('device auto-enrollment: /api/local-workers/enroll/events delivers scoped token on owner approval and supports revocation', async () => {
  const { createHash } = await import('node:crypto');
  const ownerToken = 'owner-admin-secret-token-for-test';
  const ownerHash = createHash('sha256').update(ownerToken).digest('hex');
  const env = {
    ...makeTestEnv(),
    MCP_SHARED_TOKEN_SHA256: ownerHash,
    MCP_SHARED_SUBJECT: 'owner-admin',
    MCP_SHARED_SCOPES: 'atax:read atax:write',
    MCP_OWNER_SUBJECT: 'owner-admin',
    MCP_TOOL_SURFACE: 'modules',
    __ledgerDb: (() => {
      const handleSessionRpc = createSessionBindingRpcHandler();
      return {
        rpc: async (n, p = {}) => { const o = handleSessionRpc(n, p); return o.handled ? o.value : null; },
        skills: async () => [],
        skill: async () => null,
        request: async () => [],
        ping: async () => true,
      };
    })(),
  };
  const handler = createHandler(fetch, async () => env);
  const { port, close: closeServer } = await startStreamingTestServer(handler, env);

  try {
    const startRes = await fetch(`http://127.0.0.1:${port}/api/local-workers/enroll/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workerId: 'enrolled-mac-x64',
        hostname: 'macbook-pro',
        platform: 'darwin',
        arch: 'x64',
      }),
    });
    assert.equal(startRes.status, 200);
    const started = await startRes.json();
    const { userCode, sessionId, pairSecret } = started;
    assert.ok(userCode && sessionId && pairSecret);

    const enrollSseRes = await fetch(
      `http://127.0.0.1:${port}/api/local-workers/enroll/events?sessionId=${encodeURIComponent(sessionId)}&pairSecret=${encodeURIComponent(pairSecret)}`
    );
    assert.equal(enrollSseRes.status, 200);
    const enrollSsePromise = readSseUntil(enrollSseRes, (events) => events.some((e) => e.event === 'approved'));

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
          name: 'atax_module_ferna',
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

    const enrollEvents = await enrollSsePromise;
    const approvedEvt = enrollEvents.find((e) => e.event === 'approved');
    const mintedToken = approvedEvt?.data?.token || '';
    assert.ok(mintedToken.startsWith('atw_'), 'Expected minted per-device atw_ token over SSE');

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

test('GET /api/remote/downloads resolves desktop macos/linux manifests and mobile apkUrl/ipaUrl manifests', async () => {
  const { handleLocalWorkerRequest } = await import('./local-worker-routes.mjs');
  const mockFetcher = async (url) => {
    const s = String(url);
    if (s.includes('raw.githubusercontent.com/test-desktop/apps/main/macos-latest.json')) {
      return new Response(
        JSON.stringify({
          version: '1.2.1',
          downloadUrl: 'https://github.com/test-desktop/apps/releases/download/macos-v1.2.1/ATAX-Remote-macOS-universal.zip',
          sha256: 'macsha256',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (s.includes('raw.githubusercontent.com/test-desktop/apps/main/linux-latest.json')) {
      return new Response(
        JSON.stringify({
          version: '1.1.0',
          downloadUrl: 'https://github.com/test-desktop/apps/releases/download/linux-v1.1.0/atax-remote-linux.tar.gz',
          sha256: 'linuxsha256',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (s.includes('raw.githubusercontent.com/test-mobile2/apps/main/android-latest.json')) {
      return new Response(
        JSON.stringify({
          versionCode: 2,
          versionName: '1.1',
          apkUrl: 'https://github.com/test-mobile2/apps/releases/download/v1.1/atax-remote-android-v1.1.apk',
          sha256: 'androidsha256',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (s.includes('raw.githubusercontent.com/test-mobile2/apps/main/ios-latest.json')) {
      return new Response(
        JSON.stringify({
          version: '1.0.12',
          buildNumber: 12,
          testFlightUrl: null,
          ipaUrl: 'https://github.com/test-mobile2/apps/releases/download/ios-v1.0.12-b12/AtaxRemoteiOS-1.0.12-b12-unsigned.ipa',
          sha256: 'iossha256',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('Not Found', { status: 404 });
  };
  const env = {
    ATAX_REMOTE_RELEASES_REPO: 'test-desktop/apps',
    ATAX_MOBILE_APPS_REPO: 'test-mobile2/apps',
  };
  const req = new Request('https://atax.local/api/remote/downloads', { method: 'GET' });
  const res = await handleLocalWorkerRequest(req, env, mockFetcher);
  assert.equal(res.status, 200);
  const body = await res.json();
  const byId = Object.fromEntries(body.downloads.map((d) => [d.id, d]));

  assert.equal(byId.macos.available, true);
  assert.equal(byId.macos.filename, 'ATAX-Remote-macOS-universal.zip');
  assert.equal(byId.macos.version, '1.2.1');
  assert.equal(byId.macos.sha256, 'macsha256');

  assert.equal(byId.linux.available, true);
  assert.equal(byId.linux.filename, 'atax-remote-linux.tar.gz');
  assert.equal(byId.linux.version, '1.1.0');
  assert.equal(byId.linux.sha256, 'linuxsha256');

  assert.equal(byId.android.available, true);
  assert.equal(byId.android.filename, 'atax-remote-android-v1.1.apk');
  assert.equal(byId.android.sha256, 'androidsha256');

  assert.equal(byId.ios.available, true);
  assert.equal(byId.ios.filename, 'AtaxRemoteiOS-1.0.12-b12-unsigned.ipa');
  assert.equal(byId.ios.sha256, 'iossha256');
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

test('atax_remote_workers_availability returns heartbeat-verified fresh availability, stale detection, and filters', async () => {
  const availabilityTool = ataxRemoteTools.find((t) => t.name === 'atax_remote_workers_availability');
  assert.ok(availabilityTool, 'atax_remote_workers_availability should be registered in ataxRemoteTools');

  const now = Date.now();
  const freshIso = new Date(now - 15_000).toISOString();
  const staleIso = new Date(now - 600_000).toISOString();

  const memStore = {
    workers: new Map([
      [
        'mac-studio-fresh',
        {
          worker_id: 'mac-studio-fresh',
          hostname: 'mac-studio.local',
          platform: 'darwin',
          arch: 'arm64',
          status: 'idle',
          last_heartbeat_at: freshIso,
          capabilities: ['shell', 'docker', 'xcode'],
          metadata: { maxConcurrency: 2, activeInvocations: 0 },
        },
      ],
      [
        'linux-box-busy',
        {
          worker_id: 'linux-box-busy',
          hostname: 'linux-box',
          platform: 'linux',
          arch: 'x64',
          status: 'busy',
          current_job_id: 'ljob_running_1',
          last_heartbeat_at: freshIso,
          capabilities: ['shell', 'gpu'],
          metadata: { maxConcurrency: 1, activeInvocations: 1 },
        },
      ],
      [
        'linux-box-stale',
        {
          worker_id: 'linux-box-stale',
          hostname: 'stale-box',
          platform: 'linux',
          arch: 'x64',
          status: 'online',
          last_heartbeat_at: staleIso,
          capabilities: ['shell'],
        },
      ],
      [
        'win-box-offline',
        {
          worker_id: 'win-box-offline',
          hostname: 'win-box',
          platform: 'win32',
          arch: 'x64',
          status: 'offline',
          last_heartbeat_at: freshIso,
          capabilities: ['shell'],
        },
      ],
    ]),
    jobs: new Map(),
    tokens: new Map(),
    enrollments: new Map(),
    listeners: new Set(),
  };

  const env = { __localWorkerMemoryStore: memStore };
  const ctx = { env, fetcher: fetch };

  const full = await availabilityTool.invoke({}, null, { id: 'agent-1', scopes: new Set(['atax:read']) }, ctx);
  assert.equal(full.staleAfterSeconds, 120);
  assert.equal(full.totalCount, 4);
  assert.equal(full.onlineCount, 2);
  assert.equal(full.availableCount, 1);
  assert.equal(full.busyCount, 1);
  assert.equal(full.staleCount, 1);
  assert.equal(full.offlineCount, 1);
  assert.equal(full.workers.length, 4);

  const byId = Object.fromEntries(full.workers.map((w) => [w.workerId, w]));
  assert.equal(byId['mac-studio-fresh'].available, true);
  assert.equal(byId['mac-studio-fresh'].heartbeatFresh, true);
  assert.equal(byId['mac-studio-fresh'].platform, 'darwin');

  assert.equal(byId['linux-box-busy'].online, true);
  assert.equal(byId['linux-box-busy'].available, false);
  assert.equal(byId['linux-box-busy'].currentJobId, 'ljob_running_1');

  assert.equal(byId['linux-box-stale'].online, false);
  assert.equal(byId['linux-box-stale'].available, false);
  assert.equal(byId['linux-box-stale'].heartbeatFresh, false);
  assert.equal(byId['linux-box-stale'].availabilityState, 'stale');

  assert.equal(byId['win-box-offline'].online, false);
  assert.equal(byId['win-box-offline'].available, false);

  const onlyAvail = await availabilityTool.invoke(
    { onlyAvailable: true },
    null,
    { id: 'agent-1', scopes: new Set(['atax:read']) },
    ctx
  );
  assert.equal(onlyAvail.totalCount, 4);
  assert.equal(onlyAvail.availableCount, 1);
  assert.deepEqual(onlyAvail.workers.map((w) => w.workerId), ['mac-studio-fresh']);

  const linuxGpu = await availabilityTool.invoke(
    { platform: 'linux', capability: 'gpu' },
    null,
    { id: 'agent-1', scopes: new Set(['atax:read']) },
    ctx
  );
  assert.equal(linuxGpu.totalCount, 1);
  assert.deepEqual(linuxGpu.workers.map((w) => w.workerId), ['linux-box-busy']);

  const macosWorkers = await availabilityTool.invoke(
    { platform: 'macos' },
    null,
    { id: 'agent-1', scopes: new Set(['atax:read']) },
    ctx
  );
  assert.deepEqual(macosWorkers.workers.map((w) => w.workerId), ['mac-studio-fresh']);
});

test('atax_compute_remote_local_mcp_discover & _call emit valid envelopes and observe cross-isolate succeeded receipts', async () => {
  const { createWorkflowDispatchStore } = await import('./distributed-workflow-dispatcher.mjs');
  const { DISTRIBUTED_WORKFLOW_PROTOCOL } = await import('../../shared/distributed-workflow-contract.mjs');

  const discoverTool = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_local_mcp_discover');
  const callTool = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_local_mcp_call');
  assert.ok(discoverTool, 'atax_compute_remote_local_mcp_discover should be registered');
  assert.ok(callTool, 'atax_compute_remote_local_mcp_call should be registered');

  // Shared fake Supabase table simulating two isolated Cloudflare Worker instances.
  const rows = new Map();
  const makeDb = (onInsert = null) => ({
    async rpc(name, params = {}) {
      if (name === 'atax_mcp_workflow_dispatch_create_v1') {
        const p = params.payload;
        assert.ok(p.dispatchId, 'dispatchId must be provided');
        assert.ok(p.idempotencyKey, 'idempotencyKey must be provided');
        assert.ok(p.envelope && typeof p.envelope === 'object', 'envelope must be provided');
        const row = {
          dispatch_id: p.dispatchId,
          workflow_id: p.workflowId,
          run_id: p.runId,
          node_id: p.nodeId,
          owner_subject: params.owner_subject_in,
          attempt: p.attempt || 1,
          idempotency_key: p.idempotencyKey,
          logical_key: p.logicalKey,
          target_class: p.targetClass || 'remote_device',
          target_worker_id: p.targetWorkerId,
          status: 'pending',
          fencing_token: 1,
          envelope: p.envelope,
          receipt: null,
        };
        rows.set(row.dispatch_id, structuredClone(row));
        if (onInsert) setTimeout(() => onInsert(row), 20);
        return structuredClone(row);
      }
      if (name === 'atax_mcp_workflow_dispatch_claim_for_consumer_v1') {
        const target = Array.from(rows.values()).find(
          (r) => r.status === 'pending' && r.target_worker_id === params.consumer_id_in
        );
        if (!target) return null;
        target.status = 'accepted';
        target.fencing_token += 1;
        return structuredClone(target);
      }
      if (name === 'atax_mcp_workflow_dispatch_complete_v1') {
        const target = rows.get(params.dispatch_id_in);
        if (!target) return { accepted: false, reason: 'not_found' };
        if (target.target_worker_id !== params.worker_id_in) return { accepted: false, reason: 'worker_mismatch' };
        if (target.fencing_token !== params.fencing_token_in) return { accepted: false, reason: 'stale_fencing_token' };
        target.status = params.status_in;
        target.receipt = params.receipt_in;
        return { accepted: true, duplicate: false, dispatch: structuredClone(target) };
      }
      if (name === 'atax_mcp_workflow_dispatch_reconcile_expired_v1') {
        return [];
      }
      throw new Error(`unexpected rpc ${name}`);
    },
    async request(path) {
      const m = /^workflow_node_dispatches\?dispatch_id=eq\.([^&]+)/.exec(path);
      if (m) {
        const row = rows.get(decodeURIComponent(m[1]));
        return row ? [structuredClone(row)] : [];
      }
      return [];
    },
  });

  // Separate isolate store simulates the remote worker polling & posting receipt on a different CF isolate.
  const remoteIsolateStore = createWorkflowDispatchStore();
  let capturedInputs = [];
  let nextOutput = null;

  const db = makeDb(async () => {
    const claimed = await remoteIsolateStore.claimDispatchForConsumer(db, {
      consumerId: 'mac-mini-test',
      targetClasses: ['remote_device'],
    });
    assert.ok(claimed, 'remote isolate should claim pending dispatch');
    capturedInputs.push(claimed.envelope.inputs.value);
    const receipt = {
      protocol: DISTRIBUTED_WORKFLOW_PROTOCOL,
      dispatchId: claimed.dispatchId,
      workflowId: claimed.workflowId,
      runId: claimed.runId,
      nodeId: claimed.nodeId,
      workerId: 'mac-mini-test',
      status: 'succeeded',
      attempt: 1,
      fenceToken: claimed.fencingToken,
      output: { mode: 'inline', value: nextOutput },
      error: null,
    };
    const done = await remoteIsolateStore.completeDispatch(db, {
      workerId: 'mac-mini-test',
      dispatchId: claimed.dispatchId,
      fencingToken: claimed.fencingToken,
      receipt,
    });
    assert.equal(done.accepted, true);
  });

  const principal = { id: 'owner-1', scopes: new Set(['atax:read', 'atax:write']) };
  const ctx = { env: {}, fetcher: fetch };

  nextOutput = { ok: true, workerId: 'mac-mini-test', endpoints: [{ appId: 'vscode', port: 3000, healthy: true }] };
  const discRes = await discoverTool.invoke({ workerId: 'mac-mini-test', probe: true, timeoutMs: 3000 }, db, principal, ctx);
  assert.equal(discRes.ok, true);
  assert.equal(discRes.status, 'succeeded');
  assert.deepEqual(discRes.result, nextOutput);
  assert.equal(discRes.error, null);
  assert.equal(capturedInputs[0].op, 'mcp.discover');
  assert.equal(capturedInputs[0].probe, true);

  nextOutput = { ok: true, httpStatus: 200, rpc: { jsonrpc: '2.0', id: 7, result: { tools: [{ name: 'list_files_code' }] } } };
  const callRes = await callTool.invoke(
    { workerId: 'mac-mini-test', appId: 'vscode', method: 'tools/list', params: {}, rpcId: 7, timeoutMs: 3000 },
    db,
    principal,
    ctx
  );
  assert.equal(callRes.ok, true);
  assert.equal(callRes.status, 'succeeded');
  assert.deepEqual(callRes.result, nextOutput);
  assert.equal(callRes.error, null);
  assert.equal(capturedInputs[1].op, 'mcp.call');
  assert.equal(capturedInputs[1].appId, 'vscode');
  assert.equal(capturedInputs[1].method, 'tools/list');
  assert.equal(capturedInputs[1].id, 7);

  // Default-deny response (ok: false inside receipt.output.value) must surface ok: false cleanly.
  nextOutput = { ok: false, status: 'not_allowlisted', error: 'Endpoint port 9999 is not allowlisted.' };
  const deniedRes = await callTool.invoke(
    { workerId: 'mac-mini-test', port: 9999, method: 'tools/list', timeoutMs: 3000 },
    db,
    principal,
    ctx
  );
  assert.equal(deniedRes.ok, false);
  assert.equal(deniedRes.status, 'succeeded');
  assert.equal(deniedRes.result.status, 'not_allowlisted');
  assert.match(deniedRes.error, /9999/);
});

test('atax_compute_remote_self_update dispatches to Linux/macOS/Android/iOS workers and drains via heartbeat', async () => {
  const env = makeTestEnv();
  const handler = createHandler(fetch, async () => env);
  const authHeader = { authorization: `Bearer ${env.ATAX_LOCAL_WORKER_TOKEN}`, 'content-type': 'application/json' };

  // Register 4 workers across all platforms
  for (const w of [
    { workerId: 'linux-test-1', platform: 'linux', arch: 'x64' },
    { workerId: 'mac-test-1', platform: 'darwin', arch: 'arm64' },
    { workerId: 'android-test-1', platform: 'android', arch: 'arm64' },
    { workerId: 'ios-test-1', platform: 'ios', arch: 'arm64' },
  ]) {
    const reg = await handler(
      new Request('http://127.0.0.1/api/local-workers/register', {
        method: 'POST',
        headers: authHeader,
        body: JSON.stringify(w),
      }),
      env
    );
    assert.equal(reg.status, 200);
  }

  const selfUpdateTool = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_self_update');
  assert.ok(selfUpdateTool, 'atax_compute_remote_self_update tool must be registered');

  const principal = { id: 'owner-1', scopes: new Set(['atax:read', 'atax:write']) };
  const fakeFetcher = async (url) => {
    if (String(url).includes('android-latest.json')) {
      return new Response(
        JSON.stringify({
          appName: 'ATAX Remote',
          version: '1.2.5',
          apkUrl: 'https://github.com/dinilsmobileapps/apps/releases/download/android-v1.2.5/atax-remote.apk',
          packageName: 'com.atax.localworker',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  };
  const ctx = { env, fetcher: fakeFetcher };

  // Trigger across all platforms
  const allRes = await selfUpdateTool.invoke({ all: true, force: true, reason: 'fleet-rollout' }, null, principal, ctx);
  assert.equal(allRes.ok, true);
  assert.equal(allRes.dispatchedCount, 4);
  const androidItem = allRes.results.find((r) => r.workerId === 'android-test-1');
  assert.ok(androidItem?.command?.triggerId);
  assert.ok(androidItem?.androidInstallCommand?.installId, 'Android workers should also receive compat android_app_install');

  // Heartbeat on linux-test-1 drains pendingSelfUpdates once
  const hb1 = await handler(
    new Request('http://127.0.0.1/api/local-workers/heartbeat', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ workerId: 'linux-test-1', status: 'idle' }),
    }),
    env
  );
  assert.equal(hb1.status, 200);
  const hb1Json = await hb1.json();
  assert.equal(hb1Json.pendingSelfUpdates.length, 1);
  assert.equal(hb1Json.pendingSelfUpdates[0].force, true);
  assert.equal(hb1Json.pendingSelfUpdates[0].reason, 'fleet-rollout');

  const hb2 = await handler(
    new Request('http://127.0.0.1/api/local-workers/heartbeat', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ workerId: 'linux-test-1', status: 'idle' }),
    }),
    env
  );
  const hb2Json = await hb2.json();
  assert.equal(hb2Json.pendingSelfUpdates.length, 0);

  // Platform filter macos -> darwin
  const macRes = await selfUpdateTool.invoke({ platform: 'macos' }, null, principal, ctx);
  assert.equal(macRes.ok, true);
  assert.equal(macRes.dispatchedCount, 1);
  assert.equal(macRes.results[0].workerId, 'mac-test-1');
});
