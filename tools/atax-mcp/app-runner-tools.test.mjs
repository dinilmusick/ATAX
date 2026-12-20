import test from 'node:test';
import assert from 'node:assert/strict';
import { appRunnerTools } from './app-runner-tools.mjs';
import { resetAccountUsage } from './resource-telemetry.mjs';

const findTool = (name) => appRunnerTools.find((t) => t.name === name);
const owner = { id: 'owner', authMethod: 'shared', scopes: ['atax:read', 'atax:write'] };
const outsider = { id: 'other', authMethod: 'oauth', scopes: ['atax:read', 'atax:write'] };

const baseEnv = {
  MCP_SHARED_SUBJECT: 'owner',
  MCP_SHARED_TOKEN_SHA256: 'test-hash',
  FRNES_COMPUTE_ACCOUNTS_JSON: JSON.stringify([
    { providerId: 'render', alias: 'PRIMARY', token: 'rnd-secret-fixture-value-1', weight: 1 },
    { providerId: 'fly', alias: 'MAIN', token: 'fly-secret-fixture-value-2', weight: 1 },
  ]),
};

test('appRunnerTools exposes 8 strict-schema tools under atax_compute_ prefix', () => {
  assert.deepEqual(
    appRunnerTools.map((t) => t.name),
    [
      'atax_compute_app_providers',
      'atax_compute_app_list',
      'atax_compute_app_run',
      'atax_compute_app_status',
      'atax_compute_app_control',
      'atax_compute_app_destroy',
      'atax_compute_pr_preview_launch',
      'atax_compute_pr_verify',
    ]
  );
  assert.equal(
    appRunnerTools.every((t) => t.inputSchema.additionalProperties === false),
    true
  );
});

test('Render lifecycle: auto-selects Render for GitHub repo, inspects status, controls, and 404-verifies delete', async () => {
  resetAccountUsage();
  let deleted = false;
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.startsWith('https://api.render.com/v1/owners')) {
      return Response.json([{ owner: { id: 'own-123' } }]);
    }
    if (url === 'https://api.render.com/v1/services' && init.method === 'POST') {
      return Response.json({
        deployId: 'dep-1',
        service: {
          id: 'srv-node-1',
          name: 'my-node-api',
          type: 'web_service',
          serviceDetails: { url: 'https://my-node-api.onrender.com', runtime: 'node', plan: 'free' },
        },
      });
    }
    if (url === 'https://api.render.com/v1/services/srv-node-1' && init.method === 'GET') {
      if (deleted) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      return Response.json({
        id: 'srv-node-1',
        name: 'my-node-api',
        type: 'web_service',
        suspended: 'not_suspended',
        serviceDetails: { url: 'https://my-node-api.onrender.com' },
      });
    }
    if (url.startsWith('https://api.render.com/v1/services/srv-node-1/deploys') && init.method === 'GET') {
      return Response.json([{ deploy: { id: 'dep-1', status: 'live', commit: { id: 'abc123' } } }]);
    }
    if (url === 'https://api.render.com/v1/services/srv-node-1/suspend' && init.method === 'POST') {
      return new Response('', { status: 202 });
    }
    if (url === 'https://api.render.com/v1/services/srv-node-1' && init.method === 'DELETE') {
      deleted = true;
      return new Response(null, { status: 204 });
    }
    return new Response('unexpected', { status: 500 });
  };

  // Auto-selects Render when repo is provided
  const launched = await findTool('atax_compute_app_run').invoke(
    {
      name: 'my-node-api',
      repo: 'dinilmusick/sample-node-app',
      runtime: 'node',
      startCommand: 'node server.js',
    },
    null,
    owner,
    { env: baseEnv, fetcher: fakeFetch }
  );
  assert.equal(launched.provider, 'render');
  assert.equal(launched.account, 'PRIMARY');
  assert.equal(launched.id, 'srv-node-1');
  assert.equal(launched.url, 'https://my-node-api.onrender.com');
  assert.equal(JSON.stringify(launched).includes('rnd-secret-fixture'), false);

  const status = await findTool('atax_compute_app_status').invoke(
    { provider: 'render', serviceId: 'srv-node-1' },
    null,
    owner,
    { env: baseEnv, fetcher: fakeFetch }
  );
  assert.equal(status.latestDeploy.status, 'live');

  const suspended = await findTool('atax_compute_app_control').invoke(
    { provider: 'render', serviceId: 'srv-node-1', action: 'suspend' },
    null,
    owner,
    { env: baseEnv, fetcher: fakeFetch }
  );
  assert.equal(suspended.status, 'suspended');

  const destroyed = await findTool('atax_compute_app_destroy').invoke(
    { provider: 'render', serviceId: 'srv-node-1' },
    null,
    owner,
    { env: baseEnv, fetcher: fakeFetch }
  );
  assert.equal(destroyed.deleted, true);
  assert.equal(destroyed.verified404, true);
});

test('Fly.io lifecycle: auto-selects Fly for container image, ensures app, exposes HTTP port, and verifies destroy', async () => {
  resetAccountUsage();
  let appExists = false;
  let machineDestroyed = false;

  const fakeFetch = async (url, init = {}) => {
    if (url === 'https://api.fly.io/graphql') {
      return Response.json({ data: { currentUser: { organizations: { nodes: [{ slug: 'personal' }] } } } });
    }
    if (url === 'https://api.machines.dev/v1/apps/atax-demo-app' && init.method === 'GET') {
      if (!appExists) return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      return Response.json({ name: 'atax-demo-app', status: 'deployed' });
    }
    if (url === 'https://api.machines.dev/v1/apps' && init.method === 'POST') {
      appExists = true;
      return Response.json({ name: 'atax-demo-app' }, { status: 201 });
    }
    if (url === 'https://api.machines.dev/v1/apps/atax-demo-app/machines' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      assert.equal(body.config.image, 'node:22-alpine');
      assert.equal(body.config.services[0].internal_port, 3000);
      return Response.json({ id: 'mach-99', name: 'web-1', state: 'started', region: 'sin' });
    }
    if (url === 'https://api.machines.dev/v1/apps/atax-demo-app/machines/mach-99' && init.method === 'GET') {
      if (machineDestroyed) return new Response(JSON.stringify({ state: 'destroyed' }), { status: 200 });
      return Response.json({
        id: 'mach-99',
        state: 'started',
        region: 'sin',
        config: { services: [{ internal_port: 3000 }] },
      });
    }
    if (url.startsWith('https://api.machines.dev/v1/apps/atax-demo-app/machines/mach-99') && init.method === 'DELETE') {
      machineDestroyed = true;
      return Response.json({ ok: true });
    }
    return new Response('unexpected', { status: 500 });
  };

  // Auto-selects Fly.io when image is provided
  const launched = await findTool('atax_compute_app_run').invoke(
    {
      name: 'atax-demo-app',
      image: 'node:22-alpine',
      cmd: ['node', '-e', 'console.log("ok")'],
      internalPort: 3000,
      region: 'sin',
    },
    null,
    owner,
    { env: baseEnv, fetcher: fakeFetch }
  );
  assert.equal(launched.provider, 'fly');
  assert.equal(launched.appCreated, true);
  assert.equal(launched.machineId, 'mach-99');
  assert.equal(launched.url, 'https://atax-demo-app.fly.dev');
  assert.equal(JSON.stringify(launched).includes('fly-secret-fixture'), false);

  const status = await findTool('atax_compute_app_status').invoke(
    { provider: 'fly', appName: 'atax-demo-app', machineId: 'mach-99' },
    null,
    owner,
    { env: baseEnv, fetcher: fakeFetch }
  );
  assert.equal(status.state, 'started');
  assert.equal(status.url, 'https://atax-demo-app.fly.dev');

  const destroyed = await findTool('atax_compute_app_destroy').invoke(
    { provider: 'fly', appName: 'atax-demo-app', machineId: 'mach-99' },
    null,
    owner,
    { env: baseEnv, fetcher: fakeFetch }
  );
  assert.equal(destroyed.deleted, true);
  assert.equal(destroyed.machineDeleted, true);
});

test('Enforces owner-only principal authorization without exposing tokens', async () => {
  await assert.rejects(
    () =>
      findTool('atax_compute_app_run').invoke(
        { name: 'unauth-app', repo: 'dinilmusick/test' },
        null,
        outsider,
        { env: baseEnv, fetcher: async () => new Response('nope', { status: 500 }) }
      ),
    /No configured|not authorized/
  );
});

test('PR preview launch -> verify -> SHA-bound receipt -> merge gate enforcement', async () => {
  const { githubTools } = await import('./github-tools.mjs');
  const { buildPreemptiveGuidance } = await import('./preemptive-guidance.mjs');
  const mergeTool = githubTools.find((t) => t.name === 'atax_github_pull_request_merge');

  const prComments = [];
  const headSha = 'deadbeef1234567890abcdef1234567890abcdef';
  const envWithGh = {
    ...baseEnv,
    GH_KEY_PRIMARY: 'ghp-fixture-token-value',
  };

  const fakeFetch = async (url, init = {}) => {
    if (url === 'https://api.github.com/repos/dinilmusick/ATAX/pulls/1918' && (init.method || 'GET') === 'GET') {
      return Response.json({
        number: 1918,
        title: 'feat: capability UI & app runner',
        state: 'open',
        head: { ref: 'feat/capability-endpoints-ui', sha: headSha },
        base: { ref: 'main' },
        html_url: 'https://github.com/dinilmusick/ATAX/pull/1918',
      });
    }
    if (url.includes('/deployments?sha=')) {
      return Response.json([{ id: 42, environment: 'preview' }]);
    }
    if (url.includes('/deployments/42/statuses')) {
      return Response.json([{ state: 'success', environment_url: 'https://pr-1918.atax.workers.dev' }]);
    }
    if (url === 'https://pr-1918.atax.workers.dev/api/substrate/capabilities') {
      return Response.json({ capabilities: [{ slug: 'deploy' }] });
    }
    if (url.includes('/issues/1918/comments') && init.method === 'POST') {
      const body = JSON.parse(init.body);
      const comment = { id: 901, html_url: 'https://github.com/dinilmusick/ATAX/pull/1918#issuecomment-901', body: body.body, created_at: new Date().toISOString() };
      prComments.push(comment);
      return Response.json(comment, { status: 201 });
    }
    if (url.includes('/issues/1918/comments') && (init.method || 'GET') === 'GET') {
      return Response.json(prComments);
    }
    if (url === 'https://api.github.com/repos/dinilmusick/ATAX/pulls/1918/merge' && init.method === 'PUT') {
      return Response.json({ merged: true, sha: headSha, message: 'Pull Request successfully merged' });
    }
    return new Response('unexpected: ' + url, { status: 500 });
  };

  // 1. Merge gate blocks unverified PR when require_functional_verification is true
  await assert.rejects(
    () =>
      mergeTool.invoke(
        { repository: 'dinilmusick/ATAX', pull_number: 1918, require_functional_verification: true },
        null,
        owner,
        { env: envWithGh, fetcher: fakeFetch }
      ),
    /Merge blocked by PR functional verification gate/
  );

  // 2. Launch/resolve live preview URL
  const preview = await findTool('atax_compute_pr_preview_launch').invoke(
    { repository: 'dinilmusick/ATAX', pull_number: 1918 },
    null,
    owner,
    { env: envWithGh, fetcher: fakeFetch }
  );
  assert.equal(preview.preview_url, 'https://pr-1918.atax.workers.dev');
  assert.equal(preview.head_sha, headSha);

  // 3. Run functional HTTP verification and post SHA-bound receipt
  const verified = await findTool('atax_compute_pr_verify').invoke(
    {
      repository: 'dinilmusick/ATAX',
      pull_number: 1918,
      preview_url: preview.preview_url,
      http_checks: [{ path: '/api/substrate/capabilities', expectStatus: 200, expectIncludes: 'capabilities' }],
      summary: 'Verified capabilities endpoint on live PR preview',
    },
    null,
    owner,
    { env: envWithGh, fetcher: fakeFetch }
  );
  assert.equal(verified.passed, true);
  assert.equal(verified.receipt.commentId, 901);

  // 4. Merge gate now succeeds for the verified head SHA
  const merged = await mergeTool.invoke(
    { repository: 'dinilmusick/ATAX', pull_number: 1918, require_functional_verification: true },
    null,
    owner,
    { env: envWithGh, fetcher: fakeFetch }
  );
  assert.equal(merged.merged, true);

  // 5. Preemptive guidance prompts PR verification right after PR creation
  const guidance = buildPreemptiveGuidance('atax_github_pull_request_create', {}, { repository: 'dinilmusick/ATAX', number: 1918 });
  assert.equal(guidance.modality, 'pr_functional_verification');
  assert.equal(guidance.recommendedNextCalls[0].tool, 'atax_compute_pr_preview_launch');
});
