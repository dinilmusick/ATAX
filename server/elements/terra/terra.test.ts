import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TERRA_PROVIDER_CATALOG,
  TERRA_SHARD_CATEGORIES,
  mapVaultProviderToTerraProviders,
  normalizeTerraProvider,
  validateBurrowCapabilityLinkInput,
  validateBurrowInput,
  validateTerraShardInput,
} from '../../../shared/elements/terra/contract.mjs';
import { InMemoryTerraRepository, TerraService } from './service.ts';
import { dispatchTerraRequest } from './routes.ts';

test('Terra contract validates Burrows, Terra shards, and Capability links', () => {
  assert.deepEqual([...TERRA_SHARD_CATEGORIES], ['edge', 'hosting', 'container', 'worker']);
  assert.equal(validateBurrowInput({ name: 'My Deployed App', appUrl: 'https://app.example.com' }).ok, true);
  assert.equal(validateBurrowInput({ name: 'Bad URL App', appUrl: 'ftp://bad' }).ok, false);

  assert.equal(normalizeTerraProvider('cloudflare', 'edge'), 'cloudflare_workers');
  assert.equal(normalizeTerraProvider('fly', 'hosting'), 'fly_io');
  assert.equal(TERRA_PROVIDER_CATALOG.docker.supportsDualUse, true);

  const cfMatches = mapVaultProviderToTerraProviders('cloudflare');
  assert.ok(cfMatches.some((p) => p.id === 'cloudflare_workers'));
  assert.ok(cfMatches.some((p) => p.id === 'cloudflare_pages'));

  assert.equal(validateTerraShardInput({ category: 'edge', provider: 'cloudflare_workers' }).ok, true);
  assert.equal(validateTerraShardInput({ category: 'hosting', provider: 'vercel' }).ok, true);
  assert.equal(validateTerraShardInput({ category: 'edge', provider: 'vercel' }).ok, false);

  assert.equal(
    validateBurrowCapabilityLinkInput({ capabilityId: 'cap_1', linkMode: 'mcp' }).ok,
    true
  );
  assert.equal(
    validateBurrowCapabilityLinkInput({ capabilityId: '', linkMode: 'mcp' }).ok,
    false
  );
});

test('TerraService creates Burrows, attaches shards, links Capabilities directly, and executes controls', async () => {
  const service = new TerraService({
    repo: new InMemoryTerraRepository(),
    listConsolidatedAccounts: async () => [
      {
        id: 'acc_cf:cloudflare_workers',
        source: 'vault',
        vaultProvider: 'cloudflare',
        terraProvider: 'cloudflare_workers',
        providerLabel: 'Cloudflare Workers',
        category: 'edge',
        alias: 'PROD-CF',
        enabled: true,
        supportsDualUse: false,
      },
    ],
  });

  const burrow = await service.createBurrow({
    name: 'Invoice Studio',
    appUrl: 'https://invoices.atax.app',
    coreRepoUrl: 'https://github.com/dinilmusick/invoice-studio',
    uiEnabled: true,
  });
  assert.equal(burrow.uiEnabled, true);
  assert.equal(burrow.healthStatus, 'healthy');

  await service.addShard(burrow.id, {
    category: 'edge',
    provider: 'cloudflare_workers',
    providerAccountId: 'acc_cf',
    quotaUsed: 50000,
    quotaTotal: 100000,
    quotaUnit: 'requests',
  });

  const link = await service.linkCapability(burrow.id, {
    capabilityId: 'cap_invoice_gen',
    capabilitySlug: 'invoice-generator',
    capabilityName: 'Invoice Generator',
    linkMode: 'endpoint',
    endpointPath: '/api/generate',
  });
  assert.equal(link.capabilitySlug, 'invoice-generator');

  const paused = await service.performAction(burrow.id, 'pause');
  assert.equal(paused.burrow.status, 'paused');

  const resumed = await service.performAction(burrow.id, 'resume');
  assert.equal(resumed.burrow.status, 'active');

  const overview = await service.getOverview();
  assert.equal(overview.summary.burrowCount, 1);
  assert.equal(overview.summary.linkedCapabilityCount, 1);
  assert.equal(overview.summary.usagePercent, 50);

  const unlinked = await service.unlinkCapability(burrow.id, 'cap_invoice_gen');
  assert.equal(unlinked.unlinked, true);
});

test('dispatchTerraRequest handles Burrow CRUD, capability linking, actions, and origin checks', async () => {
  const service = new TerraService({ repo: new InMemoryTerraRepository(), listConsolidatedAccounts: async () => [] });
  const runtime = { service };

  const created = await dispatchTerraRequest(
    new Request('https://atax.local/api/terra/burrows', {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Edge Portal', appUrl: 'https://portal.atax.app' }),
    }),
    runtime
  );
  assert.equal(created?.status, 201);
  const burrowId = (created?.body as any).burrow.id;

  const linked = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${burrowId}/capabilities`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ capabilityId: 'cap_portal', capabilityName: 'Portal API', linkMode: 'mcp' }),
    }),
    runtime
  );
  assert.equal(linked?.status, 201);

  const actionRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${burrowId}/action`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'redeploy' }),
    }),
    runtime
  );
  assert.equal(actionRes?.status, 200);
  assert.equal((actionRes?.body as any).action, 'redeploy');
});

test('Terra Burrow CLI exec supports status, same-origin HTTP/curl commands, and blocks cross-origin SSRF', async () => {
  const calls: { url: string; method?: string; body?: unknown }[] = [];
  const mockFetcher: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, method: init?.method, body: init?.body });
    return new Response(JSON.stringify({ ok: true, path: new URL(url).pathname }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const service = new TerraService({
    repo: new InMemoryTerraRepository(),
    listConsolidatedAccounts: async () => [],
    fetcher: mockFetcher,
  });
  const runtime = { service };

  const burrow = await service.createBurrow({
    name: 'Orders API',
    appUrl: 'https://orders-api.atax.app',
    uiEnabled: false,
  });

  const statusRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${burrow.id}/exec`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'status' }),
    }),
    runtime
  );
  assert.equal(statusRes?.status, 200);
  assert.equal((statusRes?.body as any).ok, true);
  assert.match((statusRes?.body as any).output, /Backend Service \/ CLI/);

  const getRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${burrow.id}/exec`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'GET /health' }),
    }),
    runtime
  );
  assert.equal(getRes?.status, 200);
  assert.equal((getRes?.body as any).ok, true);
  assert.equal((getRes?.body as any).statusCode, 200);
  assert.equal(calls[0]?.url, 'https://orders-api.atax.app/health');

  const curlRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${burrow.id}/exec`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: `curl -X POST /api/echo -d '{"ping":true}'` }),
    }),
    runtime
  );
  assert.equal(curlRes?.status, 200);
  assert.equal((curlRes?.body as any).ok, true);
  assert.equal(calls[1]?.method, 'POST');
  assert.equal(calls[1]?.url, 'https://orders-api.atax.app/api/echo');

  const ssrfRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${burrow.id}/exec`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'GET https://evil.example/secret' }),
    }),
    runtime
  );
  assert.equal(ssrfRes?.status, 200);
  assert.equal((ssrfRes?.body as any).ok, false);
  assert.equal((ssrfRes?.body as any).exitCode, 1);
  assert.match((ssrfRes?.body as any).output, /Blocked: target URL must match/);
  assert.equal(calls.length, 2);
});

test('Terra manages persistent Techne Burrow lifecycle and blocks accidental delete or pause', async () => {
  const service = new TerraService({
    repo: new InMemoryTerraRepository(),
    listConsolidatedAccounts: async () => [],
  });
  const runtime = {
    service,
    env: { ATAX_DASHBOARD_ORIGIN: 'https://atax.todadjp.workers.dev' },
  };

  const ensured1 = await dispatchTerraRequest(
    new Request('https://atax.local/api/terra/burrows/techne/ensure', {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }),
    runtime
  );
  assert.equal(ensured1?.status, 201);
  const body1 = ensured1?.body as any;
  assert.equal(body1.created, true);
  assert.equal(body1.persistent, true);
  assert.equal(body1.managedBy, 'terra');
  assert.equal(body1.canonicalExecutor, 'techne');
  assert.equal(body1.routingEngine, 'gravity');
  assert.equal(body1.burrow.slug, 'techne-workflow-runtime');
  assert.equal(body1.burrow.appUrl, 'https://atax.todadjp.workers.dev');

  // Second ensure is idempotent and returns existing Burrow without duplicating
  const ensured2 = await dispatchTerraRequest(
    new Request('https://atax.local/api/terra/burrows/techne/ensure', {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }),
    runtime
  );
  assert.equal(ensured2?.status, 200);
  assert.equal((ensured2?.body as any).created, false);
  assert.equal((ensured2?.body as any).burrow.id, body1.burrow.id);

  const inspectRes = await dispatchTerraRequest(
    new Request('https://atax.local/api/terra/burrows/techne', { method: 'GET' }),
    runtime
  );
  assert.equal(inspectRes?.status, 200);
  assert.equal((inspectRes?.body as any).burrow.id, body1.burrow.id);

  // Pause is blocked with 409 PERSISTENT_BURROW_PROTECTED
  const pauseRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${body1.burrow.id}/actions`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'pause' }),
    }),
    runtime
  );
  assert.equal(pauseRes?.status, 409);
  assert.equal((pauseRes?.body as any).code, 'PERSISTENT_BURROW_PROTECTED');

  // Delete is blocked with 409 PERSISTENT_BURROW_PROTECTED
  const deleteRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${body1.burrow.id}`, {
      method: 'DELETE',
      headers: { Origin: 'https://atax.local' },
    }),
    runtime
  );
  assert.equal(deleteRes?.status, 409);
  assert.equal((deleteRes?.body as any).code, 'PERSISTENT_BURROW_PROTECTED');

  // Non-destructive health_check still succeeds
  const healthRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${body1.burrow.id}/actions`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'health_check' }),
    }),
    runtime
  );
  assert.equal(healthRes?.status, 200);
  assert.equal((healthRes?.body as any).action, 'health_check');
});

test('TerraService health_check binds globalThis.fetch safely for Cloudflare Workers (no Illegal invocation)', async () => {
  const originalFetch = globalThis.fetch;
  let calledUrl = '';
  globalThis.fetch = (async function (this: unknown, input: RequestInfo | URL) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError("Illegal invocation: function called with incorrect 'this' reference");
    }
    calledUrl = String(input);
    return new Response(JSON.stringify({ status: 'ok' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    const service = new TerraService({ repo: new InMemoryTerraRepository(), env: {} });
    const runtime = { service };
    const createRes = await dispatchTerraRequest(
      new Request('https://atax.local/api/terra/burrows', {
        method: 'POST',
        headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Worker Fetch Test', appUrl: 'https://worker-test.example.dev' }),
      }),
      runtime
    );
    assert.equal(createRes?.status, 201);
    const burrowId = (createRes?.body as any).burrow.id;
    const healthRes = await dispatchTerraRequest(
      new Request(`https://atax.local/api/terra/burrows/${burrowId}/actions`, {
        method: 'POST',
        headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'health_check' }),
      }),
      runtime
    );
    assert.equal(healthRes?.status, 200);
    assert.equal((healthRes?.body as any).burrow?.healthStatus, 'healthy');
    assert.equal(calledUrl, 'https://worker-test.example.dev');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
