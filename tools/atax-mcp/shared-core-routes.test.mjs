import test from 'node:test';
import assert from 'node:assert/strict';

import { handleLocalWorkerRequest } from './local-worker-routes.mjs';
import * as mainGravityRouter from './gravity-router.mjs';
import * as mainIntelligenceRouting from './intelligence-routing.mjs';
import {
  gravity,
  indra,
  SHARED_CORE_CONTRACT_DIGEST,
  SHARED_CORE_CONTRACT_VERSION,
  SHARED_CORE_ERROR_CODES,
  SHARED_CORE_HEADERS,
  SHARED_CORE_PACKAGE_NAME,
  SHARED_CORE_VERSION,
} from '../../shared/core/index.mjs';

const noopFetcher = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
const noopAuthenticate = async () => ({ authenticated: false });

test('GET /api/remote/core/manifest returns canonical shared-core metadata and version headers without secrets', async () => {
  const req = new Request('https://atax.example.com/api/remote/core/manifest', { method: 'GET' });
  const res = await handleLocalWorkerRequest(req, {}, noopFetcher, noopAuthenticate);

  assert.equal(res.status, 200);
  assert.equal(res.headers.get(SHARED_CORE_HEADERS.VERSION), SHARED_CORE_VERSION);
  assert.equal(res.headers.get(SHARED_CORE_HEADERS.CONTRACT), SHARED_CORE_CONTRACT_VERSION);
  assert.equal(res.headers.get(SHARED_CORE_HEADERS.CONTRACT_DIGEST), SHARED_CORE_CONTRACT_DIGEST);

  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.packageName, SHARED_CORE_PACKAGE_NAME);
  assert.equal(body.version, SHARED_CORE_VERSION);
  assert.equal(body.contractVersion, SHARED_CORE_CONTRACT_VERSION);
  assert.equal(body.contractDigest, SHARED_CORE_CONTRACT_DIGEST);
  assert.equal(body.canonicalStateAuthority, 'supabase');
  assert.equal(body.controlPlaneOrigin, 'https://atax.example.com');
  assert.deepEqual(
    Object.keys(body.modules).sort(),
    ['agora', 'christos', 'ferna', 'gravity', 'hydra', 'indra', 'neura', 'techne', 'terra', 'vault'],
  );

  // Verify no secret-like strings leak in manifest payload
  const serialized = JSON.stringify(body);
  assert.doesNotMatch(serialized, /ghp_|sk-|service_role|Bearer\s+[A-Za-z0-9]/i);
});

test('GET /api/local-workers/core/manifest legacy alias matches /api/remote/core/manifest', async () => {
  const req = new Request('https://atax.example.com/api/local-workers/core/manifest', { method: 'GET' });
  const res = await handleLocalWorkerRequest(req, {}, noopFetcher, noopAuthenticate);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.contractDigest, SHARED_CORE_CONTRACT_DIGEST);
});

test('POST /api/remote/core/compatibility accepts compatible versions for all four Remote platforms', async () => {
  for (const platform of ['android', 'ios', 'macos', 'linux']) {
    const req = new Request('https://atax.example.com/api/remote/core/compatibility', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientVersion: SHARED_CORE_VERSION,
        clientContractVersion: SHARED_CORE_CONTRACT_VERSION,
        platform,
      }),
    });
    const res = await handleLocalWorkerRequest(req, {}, noopFetcher, noopAuthenticate);
    assert.equal(res.status, 200, `Expected 200 for platform ${platform}`);
    const body = await res.json();
    assert.equal(body.compatible, true);
    assert.equal(body.status, 'compatible');
    assert.equal(body.platform, platform);
  }
});

test('POST /api/remote/core/compatibility supports header-based client negotiation', async () => {
  const req = new Request('https://atax.example.com/api/remote/core/compatibility', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [SHARED_CORE_HEADERS.CLIENT_VERSION]: SHARED_CORE_VERSION,
      [SHARED_CORE_HEADERS.PLATFORM]: 'macos',
    },
    body: JSON.stringify({}),
  });
  const res = await handleLocalWorkerRequest(req, {}, noopFetcher, noopAuthenticate);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.compatible, true);
  assert.equal(body.platform, 'macos');
});

test('POST /api/remote/core/compatibility fails closed with HTTP 426 on incompatible major version or contract mismatch', async () => {
  const cases = [
    { clientVersion: '0.9.0', platform: 'android' },
    { clientVersion: '2.0.0', platform: 'ios' },
    { clientVersion: SHARED_CORE_VERSION, clientContractVersion: 'atax-shared-core-v99', platform: 'linux' },
  ];

  for (const payload of cases) {
    const req = new Request('https://atax.example.com/api/remote/core/compatibility', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const res = await handleLocalWorkerRequest(req, {}, noopFetcher, noopAuthenticate);
    assert.equal(res.status, 426);
    const body = await res.json();
    assert.equal(body.compatible, false);
    assert.equal(body.errorEnvelope?.error?.code, SHARED_CORE_ERROR_CODES.INCOMPATIBLE_VERSION);
  }
});

test('POST /api/remote/core/compatibility rejects unknown platforms with HTTP 400', async () => {
  const req = new Request('https://atax.example.com/api/remote/core/compatibility', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientVersion: SHARED_CORE_VERSION, platform: 'windows-phone' }),
  });
  const res = await handleLocalWorkerRequest(req, {}, noopFetcher, noopAuthenticate);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.compatible, false);
  assert.equal(body.errorEnvelope?.error?.code, SHARED_CORE_ERROR_CODES.CONTRACT_VIOLATION);
});

test('Main ATAX control-plane modules reuse the exact canonical @atax/shared-core functions (zero duplication)', () => {
  assert.strictEqual(mainGravityRouter.routeGravityStorageOperation, gravity.routeGravityStorageOperation);
  assert.strictEqual(mainGravityRouter.resolveStorageAccountRouting, gravity.resolveStorageAccountRouting);
  assert.strictEqual(mainGravityRouter.STORAGE_GRAVITY_PROFILE_ID, gravity.STORAGE_GRAVITY_PROFILE_ID);

  assert.strictEqual(mainIntelligenceRouting.classifyIntelligenceOperation, indra.classifyIntelligenceOperation);
  assert.strictEqual(mainIntelligenceRouting.resolveIntelligenceRouting, indra.resolveIntelligenceRouting);
  assert.strictEqual(mainIntelligenceRouting.scoreModelForIntelligence, indra.scoreModelForIntelligence);
  assert.strictEqual(mainIntelligenceRouting.INTELLIGENCE_ROUTING_VERSION, indra.INTELLIGENCE_ROUTING_VERSION);
});
