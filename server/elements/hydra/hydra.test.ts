import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertNoHydraCredentials,
  classifyHydraAsset,
  computeHydraCapacitySummary,
  hasForbiddenHydraCredentials,
  mapLogicalPathToBackendKey,
  normalizeHydraProvider,
  resolveProviderFamily,
  planAutonomousMirrorDistribution,
  selectDeterministicMirrorPlacement,
  validateProviderIndependence,
} from '../../../shared/elements/hydra/contract.mjs';
import {
  createHydraAdapterRegistry,
  InMemoryHydraShardAdapter,
  LiveGitHydraAdapter,
} from './adapters.ts';
import {
  createHydraService,
  HydraServiceError,
  InMemoryHydraStore,
  SupabaseHydraStore,
} from './service.ts';
import {
  createHydraRouteRuntime,
  dispatchHydraRequest,
} from './routes.ts';

function buildConfiguredService(nowRef = { current: new Date('2026-12-17T12:00:00.000Z') }) {
  const gitAdapter = new InMemoryHydraShardAdapter('git');
  const bucketAdapter = new InMemoryHydraShardAdapter('bucket');
  const physicalAdapter = new InMemoryHydraShardAdapter('physical');
  const store = new InMemoryHydraStore();
  const service = createHydraService({
    store,
    adapters: createHydraAdapterRegistry({
      git: gitAdapter,
      bucket: bucketAdapter,
      physical: physicalAdapter,
    }),
    now: () => nowRef.current,
    discoverConnectedAccounts: async () => [
      { provider: 'github', providerFamily: 'github', category: 'git', accountAlias: 'DINILMUSICK', label: 'GitHub (DINILMUSICK)', healthy: true },
      { provider: 'gitlab', providerFamily: 'gitlab', category: 'git', accountAlias: 'MIRROR_GL', label: 'GitLab (MIRROR_GL)', healthy: true },
      { provider: 'cloudflare_r2', providerFamily: 'cloudflare', category: 'bucket', accountAlias: 'TODADJP', label: 'Cloudflare R2 (TODADJP)', healthy: true },
      { provider: 'backblaze_b2', providerFamily: 'backblaze', category: 'bucket', accountAlias: 'TODADJP', label: 'Backblaze B2 (TODADJP)', healthy: true },
    ],
    discoverRemoteWorkers: async () => [
      { workerId: 'linux-primary-01', displayName: 'Primary Linux Box', platform: 'linux', online: true, lastHeartbeatAt: nowRef.current.toISOString() },
      { workerId: 'macos-mirror-02', displayName: 'Mirror Mac Mini', platform: 'macos', online: true, lastHeartbeatAt: nowRef.current.toISOString() },
    ],
  });
  return { service, store, gitAdapter, bucketAdapter, physicalAdapter, nowRef };
}

async function seedFullIndependentShards(service: ReturnType<typeof createHydraService>, owner = 'owner-1') {
  const GB = 1024 * 1024 * 1024;
  const pGit = await service.upsertShard(owner, {
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'DINILMUSICK',
    targetNamespace: 'dinilmusick/hydrive-git',
    quotaTotalBytes: 10 * GB,
    quotaAvailableBytes: 10 * GB,
    capacityStatus: 'verified',
  });
  const mGit = await service.upsertShard(owner, {
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'MIRROR_GL',
    targetNamespace: 'mirror-org/hydrive-git',
    quotaTotalBytes: 10 * GB,
    quotaAvailableBytes: 10 * GB,
    capacityStatus: 'verified',
  });
  const pBucket = await service.upsertShard(owner, {
    role: 'primary',
    category: 'bucket',
    provider: 'cloudflare_r2',
    accountAlias: 'TODADJP',
    targetNamespace: 'hydrive-primary-r2',
    quotaTotalBytes: 50 * GB,
    quotaAvailableBytes: 50 * GB,
    capacityStatus: 'verified',
  });
  const mBucket = await service.upsertShard(owner, {
    role: 'mirror',
    category: 'bucket',
    provider: 'backblaze_b2',
    accountAlias: 'TODADJP',
    targetNamespace: 'hydrive-mirror-b2',
    quotaTotalBytes: 50 * GB,
    quotaAvailableBytes: 50 * GB,
    capacityStatus: 'verified',
  });
  const pPhys = await service.upsertShard(owner, {
    role: 'primary',
    category: 'physical',
    provider: 'atax_remote',
    workerId: 'linux-primary-01',
    targetNamespace: '/srv/hydrive/primary',
    quotaTotalBytes: 100 * GB,
    quotaAvailableBytes: 100 * GB,
    capacityStatus: 'verified',
  });
  const mPhys = await service.upsertShard(owner, {
    role: 'mirror',
    category: 'physical',
    provider: 'atax_remote',
    workerId: 'macos-mirror-02',
    targetNamespace: '/Volumes/HydriveMirror',
    quotaTotalBytes: 100 * GB,
    quotaAvailableBytes: 100 * GB,
    capacityStatus: 'verified',
  });
  return { pGit: pGit.shard, mGit: mGit.shard, pBucket: pBucket.shard, mBucket: mBucket.shard, pPhys: pPhys.shard, mPhys: mPhys.shard };
}

test('H1: provider independence rejects same provider across different accounts and same physical worker', async () => {
  assert.equal(normalizeHydraProvider('b2'), 'backblaze_b2');
  assert.equal(resolveProviderFamily('cloudflare'), 'cloudflare');

  const { service } = buildConfiguredService();
  await service.upsertShard('owner-1', {
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'ACCOUNT_ALPHA',
    targetNamespace: 'alpha/repo',
  });

  await assert.rejects(
    () =>
      service.upsertShard('owner-1', {
        role: 'mirror',
        category: 'git',
        provider: 'github',
        accountAlias: 'ACCOUNT_BETA',
        targetNamespace: 'beta/repo',
      }),
    (err: any) => err instanceof HydraServiceError && err.code === 'PROVIDER_INDEPENDENCE_VIOLATION' && err.statusCode === 409
  );

  await service.upsertShard('owner-1', {
    role: 'primary',
    category: 'physical',
    provider: 'atax_remote',
    workerId: 'linux-primary-01',
    targetNamespace: '/srv/hydrive',
  });

  await assert.rejects(
    () =>
      service.upsertShard('owner-1', {
        role: 'mirror',
        category: 'physical',
        provider: 'atax_remote',
        workerId: 'linux-primary-01',
        targetNamespace: '/srv/hydrive-mirror',
      }),
    (err: any) => err instanceof HydraServiceError && err.code === 'PROVIDER_INDEPENDENCE_VIOLATION' && err.statusCode === 409
  );

  const okGit = await service.upsertShard('owner-1', {
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'GL_MIRROR',
    targetNamespace: 'gl/repo',
  });
  assert.equal(okGit.independence.independent, true);

  const okPhys = await service.upsertShard('owner-1', {
    role: 'mirror',
    category: 'physical',
    provider: 'atax_remote',
    workerId: 'macos-mirror-02',
    targetNamespace: '/Volumes/Mirror',
  });
  assert.equal(okPhys.independence.independent, true);
});

test('H2: capacity parity computes min(primary, mirror), never fabricates unknown capacity, and flags mismatches', () => {
  const GB = 1024 * 1024 * 1024;
  const unknownCap = computeHydraCapacitySummary(
    [{ shardId: 'p1', category: 'bucket', provider: 'cloudflare_r2', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'unknown', quotaAvailableBytes: null }],
    [{ shardId: 'm1', category: 'bucket', provider: 'backblaze_b2', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'verified', quotaAvailableBytes: 50 * GB, quotaTotalBytes: 50 * GB }]
  );
  assert.equal(unknownCap.aggregateVerified, false);
  assert.equal(unknownCap.parityStatus, 'unknown');
  assert.equal(unknownCap.usableAvailableBytes, null);
  assert.ok(unknownCap.warnings.some((w) => w.code === 'CAPACITY_UNKNOWN'));

  const mismatchCap = computeHydraCapacitySummary(
    [
      { shardId: 'p1', category: 'bucket', provider: 'cloudflare_r2', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'verified', quotaAvailableBytes: 100 * GB, quotaTotalBytes: 100 * GB },
      { shardId: 'p2', category: 'git', provider: 'github', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'verified', quotaAvailableBytes: 10 * GB, quotaTotalBytes: 10 * GB },
    ],
    [
      { shardId: 'm1', category: 'bucket', provider: 'backblaze_b2', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'verified', quotaAvailableBytes: 40 * GB, quotaTotalBytes: 40 * GB },
    ]
  );
  assert.equal(mismatchCap.parityStatus, 'mismatch');
  assert.equal(mismatchCap.usableAvailableBytes, 40 * GB);
  assert.ok(mismatchCap.warnings.some((w) => w.code === 'CAPACITY_MISMATCH'));
  assert.ok(mismatchCap.warnings.some((w) => w.code === 'MISSING_MIRROR_CATEGORY' && w.category === 'git'));
});

test('H3: credential sanitizer rejects raw tokens, keys, passwords, and JWTs', () => {
  assert.equal(hasForbiddenHydraCredentials({ accountAlias: 'TODADJP', credentialRef: 'vault:ref:1' }), false);
  assert.equal(hasForbiddenHydraCredentials({ token: 'ghp_1234567890abcdefghijklmnop' }), true);
  assert.equal(hasForbiddenHydraCredentials({ metadata: { note: 'K003secretApplicationKeyValue12345' } }), true);
  assert.throws(() => assertNoHydraCredentials({ apiKey: 'sk_live_1234567890abcdef1234' }), /must never include raw credentials/);
});

test('Placement & folders: routes git, bucket, and physical accurately; private never falls back to cloud', async () => {
  const codeClass = classifyHydraAsset({ logicalPath: 'repos/app/index.ts', sizeBytes: 1024, mimeType: 'text/plain' });
  assert.equal(codeClass.category, 'git');
  assert.equal(codeClass.cloudAllowed, true);

  const mediaClass = classifyHydraAsset({ logicalPath: 'media/demo.mp4', sizeBytes: 50 * 1024 * 1024, mimeType: 'video/mp4' });
  assert.equal(mediaClass.category, 'bucket');

  const privClass = classifyHydraAsset({ logicalPath: 'docs/tax-2026.pdf', sizeBytes: 4096, sensitivity: 'private_local_only' });
  assert.equal(privClass.category, 'physical');
  assert.equal(privClass.cloudAllowed, false);

  assert.throws(() =>
    mapLogicalPathToBackendKey({
      logicalPath: '../../etc/passwd',
      shard: { category: 'physical', provider: 'atax_remote', targetNamespace: '/srv/hydrive', basePath: '', workerId: 'w1' },
    })
  );

  const { service } = buildConfiguredService();
  await service.upsertShard('owner-1', {
    role: 'primary',
    category: 'bucket',
    provider: 'cloudflare_r2',
    accountAlias: 'TODADJP',
    targetNamespace: 'bucket-a',
  });
  await assert.rejects(
    () =>
      service.writeAsset('owner-1', {
        logicalPath: 'private/passport.pdf',
        content: 'confidential-bytes',
        sensitivity: 'private_local_only',
      }),
    (err: any) => err instanceof HydraServiceError && err.code === 'PHYSICAL_SHARD_UNAVAILABLE'
  );
});

test('H4 & H6: dual-write verifies both copies, degrades on mirror outage, heals on sync, and enforces idempotency', async () => {
  const { service, bucketAdapter } = buildConfiguredService();
  const { mBucket } = await seedFullIndependentShards(service);

  const res1 = await service.writeAsset('owner-1', {
    logicalPath: 'repos/service/README.md',
    content: '# Hydrive README',
    mimeType: 'text/markdown',
    idempotencyKey: 'idem-readme-1',
  });
  assert.equal(res1.protected, true);
  assert.equal(res1.degraded, false);
  assert.equal(res1.asset.classificationCategory, 'git');
  assert.equal(res1.asset.protectionStatus, 'protected');

  const res1Retry = await service.writeAsset('owner-1', {
    logicalPath: 'repos/service/README.md',
    content: '# Hydrive README',
    mimeType: 'text/markdown',
    idempotencyKey: 'idem-readme-1',
  });
  assert.equal(res1Retry.idempotentHit, true);
  assert.equal(res1Retry.asset.assetId, res1.asset.assetId);

  bucketAdapter.setFault(mBucket.shardId, { offline: true });
  const res2 = await service.writeAsset('owner-1', {
    logicalPath: 'media/render.png',
    content: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    mimeType: 'image/png',
  });
  assert.equal(res2.protected, false);
  assert.equal(res2.degraded, true);
  assert.equal(res2.asset.protectionStatus, 'degraded_mirror_pending');
  assert.equal(res2.replication.status, 'retrying');

  bucketAdapter.setFault(mBucket.shardId, null);
  const syncRun = await service.runSync('owner-1', { triggerType: 'manual' });
  assert.equal(syncRun.assetsFailed, 0);
  assert.ok(syncRun.status === 'completed' || syncRun.status === 'completed_with_warnings');
  assert.equal(syncRun.assetsSynced, 1);
  assert.equal(syncRun.assetsVerified, 2);

  const overview = await service.getOverview('owner-1');
  const healed = overview.assets.find((a) => a.logicalPath === 'media/render.png');
  assert.equal(healed?.protectionStatus, 'protected');
});

test('H5: safe tombstone deletion retains mirror copy, verified restore recovers it, and corrupted mirror aborts restore', async () => {
  const nowRef = { current: new Date('2026-12-17T12:00:00.000Z') };
  const { service, physicalAdapter } = buildConfiguredService(nowRef);
  const { mPhys } = await seedFullIndependentShards(service);

  const written = await service.writeAsset('owner-1', {
    logicalPath: 'private/keys-backup.txt',
    content: 'local-only-private-payload',
    sensitivity: 'private_local_only',
  });
  assert.equal(written.protected, true);
  assert.equal(written.asset.classificationCategory, 'physical');

  const del = await service.deleteAsset('owner-1', written.asset.assetId, { reason: 'accidental delete' });
  assert.equal(del.asset.protectionStatus, 'tombstoned');
  assert.equal(del.tombstone.mirrorDeleteStatus, 'retained');

  const earlySync = await service.runSync('owner-1');
  assert.equal(earlySync.tombstonesProcessed, 0);

  physicalAdapter.setFault(mPhys.shardId, { corruptReadContent: true });
  await assert.rejects(
    () => service.restoreAsset('owner-1', written.asset.assetId),
    (err: any) => err instanceof HydraServiceError && err.code === 'RESTORE_CHECKSUM_MISMATCH'
  );

  physicalAdapter.setFault(mPhys.shardId, null);
  const restored = await service.restoreAsset('owner-1', written.asset.assetId);
  assert.equal(restored.asset.protectionStatus, 'protected');
  assert.equal(restored.verifiedChecksum, written.asset.sha256Checksum);

  await service.deleteAsset('owner-1', written.asset.assetId, { reason: 'permanent cleanup' });
  nowRef.current = new Date('2027-01-25T12:00:00.000Z');
  const purgeSync = await service.runSync('owner-1');
  assert.equal(purgeSync.tombstonesProcessed, 1);
});

test('H6: interrupted sync resumes from checkpoint, scheduled sync respects cadence, and lease prevents overlap', async () => {
  const nowRef = { current: new Date('2026-12-17T12:00:00.000Z') };
  const { service } = buildConfiguredService(nowRef);
  await seedFullIndependentShards(service);

  await service.writeAsset('owner-1', { logicalPath: 'docs/a.md', content: 'alpha', mimeType: 'text/markdown' });
  await service.writeAsset('owner-1', { logicalPath: 'docs/b.md', content: 'beta', mimeType: 'text/markdown' });

  const interrupted = await service.runSync('owner-1', { interruptAfterCount: 1 });
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.checkpointCursor, 'docs/a.md');

  const resumed = await service.runSync('owner-1');
  assert.equal(resumed.triggerType, 'recovery');
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.assetsSkipped, 1);
  assert.equal(resumed.assetsScanned, 1);

  const { drive } = await service.ensureDrive('owner-1');
  await service.store.saveDrive({
    ...drive,
    activeSyncLeaseId: 'hlease_active',
    activeSyncLeaseExpiresAt: new Date(nowRef.current.getTime() + 60_000).toISOString(),
  });
  await assert.rejects(
    () => service.runSync('owner-1'),
    (err: any) => err instanceof HydraServiceError && err.code === 'SYNC_ALREADY_RUNNING' && err.statusCode === 409
  );
  await service.store.saveDrive({ ...drive, activeSyncLeaseId: null, activeSyncLeaseExpiresAt: null });

  await service.updateDriveConfig('owner-1', { syncScheduleMode: 'three_times_daily' });
  const notDue = await service.runScheduledSyncIfDue('owner-1');
  assert.equal(notDue.triggered, false);

  nowRef.current = new Date(nowRef.current.getTime() + 9 * 60 * 60 * 1000);
  const due = await service.runScheduledSyncIfDue('owner-1');
  assert.equal(due.triggered, true);
  assert.equal(due.run?.triggerType, 'scheduled');
});

test('LiveGitHydraAdapter writes, verifies, and deletes via GitHub API without leaking Vault token', async () => {
  const store = new Map<string, { content: string; sha: string }>();
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const auth = (init?.headers as Record<string, string>)?.Authorization || '';
    assert.equal(auth, 'Bearer ghp_superSecretVaultToken1234567890');
    if (method === 'GET') {
      const item = store.get(url);
      if (!item) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      return new Response(JSON.stringify(item), { status: 200 });
    }
    if (method === 'PUT') {
      const body = JSON.parse(String(init?.body || '{}'));
      const sha = 'abc123sha';
      store.set(url, { content: body.content, sha });
      return new Response(JSON.stringify({ content: { sha } }), { status: 201 });
    }
    if (method === 'DELETE') {
      store.delete(url);
      return new Response(JSON.stringify({ commit: { sha: 'del123' } }), { status: 200 });
    }
    return new Response('Method Not Allowed', { status: 405 });
  };

  const adapter = new LiveGitHydraAdapter(
    { GH_KEY_DINILMUSICK: 'ghp_superSecretVaultToken1234567890' },
    mockFetch
  );
  const shard: any = {
    shardId: 's-gh',
    category: 'git',
    provider: 'github',
    accountAlias: 'DINILMUSICK',
    targetNamespace: 'dinilmusick/hydrive',
    basePath: 'notes',
    writable: true,
    quotaTotalBytes: null,
    quotaUsedBytes: null,
    quotaAvailableBytes: null,
  };
  const payload = new TextEncoder().encode('hello hydra github');
  const wr = await adapter.writeObject({ shard, logicalPath: 'welcome.md', content: payload });
  assert.equal(wr.objectKey, 'notes/welcome.md');
  const ver = await adapter.verifyObject(shard, wr.objectKey, wr.sha256Checksum, payload.byteLength);
  assert.equal(ver.exists, true);
  assert.equal(ver.checksumMatches, true);
  assert.equal(ver.sizeMatches, true);
  const del = await adapter.deleteObject(shard, wr.objectKey);
  assert.equal(del.deleted, true);
});

test('HTTP Control Plane enforces authentication, CSRF same-origin, H1/H3, and secret redaction', async () => {
  const { service } = buildConfiguredService();
  const runtime = createHydraRouteRuntime({}, {
    service,
    authenticate: async (req) =>
      req.headers.get('x-test-auth') === 'valid'
        ? { authenticated: true, ownerSubject: 'atax-operator' }
        : { authenticated: false },
  });

  // Dashboard read-only overview loads without Settings unlock (consistent with Ferna & Terra tabs)
  const overviewUnauth = await dispatchHydraRequest(new Request('https://atax.test/api/hydra/overview'), runtime);
  assert.equal(overviewUnauth?.status, 200);

  // Mutating requests and direct asset content reads strictly enforce operator authentication
  const unauthMutation = await dispatchHydraRequest(
    new Request('https://atax.test/api/hydra/shards', {
      method: 'POST',
      headers: {
        origin: 'https://atax.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ role: 'primary', category: 'git', provider: 'github', accountAlias: 'DINILMUSICK', targetNamespace: 'a/b' }),
    }),
    runtime
  );
  assert.equal(unauthMutation?.status, 401);

  const unauthRead = await dispatchHydraRequest(
    new Request('https://atax.test/api/hydra/assets/read?logicalPath=docs/a.md'),
    runtime
  );
  assert.equal(unauthRead?.status, 401);

  const csrf = await dispatchHydraRequest(
    new Request('https://atax.test/api/hydra/shards', {
      method: 'POST',
      headers: {
        'x-test-auth': 'valid',
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ role: 'primary', category: 'git', provider: 'github', accountAlias: 'DINILMUSICK', targetNamespace: 'a/b' }),
    }),
    runtime
  );
  assert.equal(csrf?.status, 403);

  const rawCred = await dispatchHydraRequest(
    new Request('https://atax.test/api/hydra/shards', {
      method: 'POST',
      headers: {
        'x-test-auth': 'valid',
        origin: 'https://atax.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        role: 'primary',
        category: 'git',
        provider: 'github',
        accountAlias: 'DINILMUSICK',
        targetNamespace: 'a/b',
        token: 'ghp_1234567890abcdefghijklmnop',
      }),
    }),
    runtime
  );
  assert.equal(rawCred?.status, 400);
  assert.equal(JSON.stringify(rawCred?.body).includes('ghp_1234567890'), false);

  const ov = await dispatchHydraRequest(
    new Request('https://atax.test/api/hydra/overview', {
      headers: { 'x-test-auth': 'valid' },
    }),
    runtime
  );
  assert.equal(ov?.status, 200);
  assert.equal(ov?.body.ok, true);
});

test('Folder Explorer API creates owner-scoped logical folders without provisioning storage', async () => {
  const { service } = buildConfiguredService();
  const runtime = createHydraRouteRuntime({}, {
    service,
    authenticate: async (req) => ({
      authenticated: req.headers.get('x-test-auth') === 'valid',
      ownerSubject: req.headers.get('x-test-owner') || 'owner-1',
    }),
  });

  const created = await dispatchHydraRequest(
    new Request('https://atax.test/api/hydra/folders', {
      method: 'POST',
      headers: {
        'x-test-auth': 'valid',
        'x-test-owner': 'owner-1',
        origin: 'https://atax.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ logicalPath: 'Projects/ATAX/Source', sensitivity: 'standard' }),
    }),
    runtime
  );
  assert.equal(created?.status, 201);
  assert.equal(created?.body.ok, true);
  assert.equal((created?.body.folder as any).logicalPath, 'Projects/ATAX/Source');

  const ownerOverview = await service.getOverview('owner-1');
  assert.equal(ownerOverview.folders.some((folder) => folder.logicalPath === 'Projects/ATAX/Source'), true);

  const otherOwnerOverview = await service.getOverview('owner-2');
  assert.equal(otherOwnerOverview.folders.some((folder) => folder.logicalPath === 'Projects/ATAX/Source'), false);
  assert.equal(ownerOverview.shards.primary.length, 0, 'folder creation must not initialize or provision storage shards');
});

test('Hydra catalogue migration adds database category support and defers external provisioning', () => {
  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261229100000_hydra_catalogue_bindings.sql'
  );
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /hydra_catalogue_bindings/);
  assert.match(sql, /UNIQUE REFERENCES public\.hydra_drives/);
  assert.match(sql, /'supabase_db', 'neon'/);
  assert.match(sql, /'git', 'bucket', 'database', 'physical'/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.doesNotMatch(sql, /CREATE DATABASE|CREATE SCHEMA|CREATE PROJECT/i);
  assert.doesNotMatch(sql, /password|connection_string|api_key|secret_key/i);
});

test('Supabase migration enforces RLS on all 8 Hydra tables and contains zero raw credential columns', () => {
  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261217120000_hydra_hydrive_foundation.sql'
  );
  const sql = fs.readFileSync(migrationPath, 'utf8');
  const tables = [
    'hydra_drives',
    'hydra_layouts',
    'hydra_shards',
    'hydra_folders',
    'hydra_assets',
    'hydra_replications',
    'hydra_tombstones',
    'hydra_sync_runs',
  ];
  for (const t of tables) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS public.${t}`), `Missing table ${t}`);
    assert.ok(sql.includes(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`), `Missing RLS on ${t}`);
  }
  assert.ok(sql.includes('UNIQUE (drive_id, role)'), 'Missing v1 single-primary/single-mirror topology constraint');
  assert.equal(/\b(raw_token|access_token|secret_key|password_hash|api_key)\b/i.test(sql), false);
});

test('Database shard category: Supabase primary + Neon mirror enforces H1 independence, routes structured records, and supports read fallback', async () => {
  const adapters = createHydraAdapterRegistry();
  const service = createHydraService({ adapters });
  const owner = 'owner-db-test';

  // Primary Supabase managed DB shard + Mirror Neon DB shard
  const { shard: primaryDb } = await service.upsertShard(owner, {
    role: 'primary',
    category: 'database',
    provider: 'supabase',
    accountAlias: 'SUPA_APP_PRIMARY',
    targetNamespace: 'public.hydra_records',
    quotaTotalBytes: 10 * 1024 * 1024 * 1024,
    quotaUsedBytes: 1 * 1024 * 1024 * 1024,
    quotaAvailableBytes: 9 * 1024 * 1024 * 1024,
    capacityStatus: 'verified',
  });
  assert.equal(primaryDb.provider, 'supabase_db');
  assert.equal(primaryDb.providerFamily, 'supabase');

  // H1: Reject another Supabase account on mirror even with different alias or supabase_storage
  await assert.rejects(
    () =>
      service.upsertShard(owner, {
        role: 'mirror',
        category: 'database',
        provider: 'supabase_db',
        accountAlias: 'SUPA_SECOND_ACCOUNT',
        targetNamespace: 'public.hydra_mirror',
      }),
    /independence/i
  );

  const { shard: mirrorDb } = await service.upsertShard(owner, {
    role: 'mirror',
    category: 'database',
    provider: 'neon',
    accountAlias: 'NEON_MIRROR_1',
    targetNamespace: 'main.hydra_records',
    quotaTotalBytes: 10 * 1024 * 1024 * 1024,
    quotaUsedBytes: 1 * 1024 * 1024 * 1024,
    quotaAvailableBytes: 9 * 1024 * 1024 * 1024,
    capacityStatus: 'verified',
  });
  assert.equal(mirrorDb.provider, 'neon');

  // Write structured record -> auto-classifies to database category
  const writeRes = await service.writeAsset(owner, {
    logicalPath: 'analytics/orders-2026.ndjson',
    content: '{"orderId":"ord_1","total":42}\n',
    mimeType: 'application/x-ndjson',
    structuredRecord: true,
    tableName: 'orders',
  });
  assert.equal(writeRes.protected, true);
  assert.equal(writeRes.asset.classificationCategory, 'database');
  assert.equal(writeRes.asset.primaryShardId, primaryDb.shardId);
  assert.equal(writeRes.asset.mirrorShardId, mirrorDb.shardId);

  // Read asset back with SHA-256 verification
  const readRes = await service.readAsset(owner, { logicalPath: 'analytics/orders-2026.ndjson' });
  assert.equal(readRes.servedFromRole, 'primary');
  assert.equal(readRes.verifiedChecksum, writeRes.asset.sha256Checksum);
  assert.match(readRes.contentText || '', /ord_1/);

  // List assets filtered by database category
  const listRes = await service.listAssets(owner, { category: 'database' });
  assert.equal(listRes.assets.length, 1);
  assert.equal(listRes.assets[0].logicalPath, 'analytics/orders-2026.ndjson');
});

test('HTTP /api/hydra/accounts consolidates Git, Bucket, Database, and Physical Vault accounts without leaking secrets', async () => {
  const runtime = createHydraRouteRuntime({}, {
    authenticate: async () => ({ authenticated: true, ownerSubject: 'owner-acct-test' }),
    listConnectedStorageAccounts: async () => [
      {
        accountId: 'acc_supa',
        vaultProvider: 'supabase',
        accountAlias: 'SUPA_USER_1',
        label: 'User Supabase DB',
        status: 'active',
        hydraProviders: [{ provider: 'supabase_db', family: 'supabase', category: 'database', label: 'Supabase Database (Managed Account)' }],
        categories: ['database'],
        persistentStorageMb: 500,
      },
      {
        accountId: 'acc_neon',
        vaultProvider: 'neon',
        accountAlias: 'NEON_USER_1',
        label: 'Neon Postgres',
        status: 'active',
        hydraProviders: [{ provider: 'neon', family: 'neon', category: 'database', label: 'Neon Serverless Postgres' }],
        categories: ['database'],
        persistentStorageMb: 512,
      },
      {
        accountId: 'acc_b2',
        vaultProvider: 'backblaze_b2',
        accountAlias: 'B2_MAIN',
        label: 'Backblaze B2',
        status: 'active',
        hydraProviders: [{ provider: 'backblaze_b2', family: 'backblaze', category: 'bucket', label: 'Backblaze B2' }],
        categories: ['bucket'],
        persistentStorageMb: 10240,
      },
    ],
  });

  const resp = await dispatchHydraRequest(new Request('https://atax.test/api/hydra/accounts'), runtime);
  assert.ok(resp);
  assert.equal(resp.status, 200);
  const byCat = resp.body.byCategory as Record<string, unknown[]>;
  assert.equal(byCat.database.length, 2);
  assert.equal(byCat.bucket.length, 1);
});

test('SupabaseHydraStore and LiveGitHydraAdapter never invoke fetchImpl with class instance `this` (Cloudflare Workers Illegal invocation guard)', async () => {
  const strictFetch = (async function (this: unknown) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError('Illegal invocation: function called with incorrect `this` reference.');
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  const store = new SupabaseHydraStore('https://example.supabase.co', 'svc_key_test', strictFetch);
  const drive = await store.getDriveByOwner('atax-operator');
  assert.equal(drive, null);

  const adapter = new LiveGitHydraAdapter(
    { GH_KEY_MAIN: 'ghp_testtoken1234567890' },
    strictFetch,
    () => 'ghp_testtoken1234567890'
  );
  const nowIso = new Date().toISOString();
  const probe = await adapter.probeCapacity({
    shardId: 'sh_1',
    driveId: 'hd_1',
    layoutId: 'ly_1',
    ownerSubject: 'atax-operator',
    role: 'primary',
    category: 'git',
    provider: 'github',
    providerFamily: 'github',
    accountAlias: 'MAIN',
    providerAccountId: null,
    credentialRef: 'vault:github:MAIN',
    workerId: null,
    targetNamespace: 'dinilmusick/test-repo',
    basePath: '',
    enabled: true,
    writable: true,
    healthStatus: 'healthy',
    quotaTotalBytes: 1024,
    quotaUsedBytes: 0,
    quotaAvailableBytes: 1024,
    capacityStatus: 'verified',
    capacityMeasuredAt: nowIso,
    priority: 10,
    metadata: { branch: 'main' },
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  assert.equal(probe.healthStatus, 'healthy');
  assert.equal(probe.writable, true);
});

test('Mandatory Primary Hydrive + Mandatory Mirror enforcement and Cloudflare R2 credential resolution', async () => {
  const { resolveCloudflareR2CredentialsFromEnv } = await import('./adapters.ts');
  const { HydraService } = await import('./service.ts');
    const store = new InMemoryHydraStore();
  const service = new HydraService({ store });

  const maintained = await service.maintainPrimaryDrive('owner-mandatory');
  assert.equal(maintained.drive.isPrimary, true);
  assert.equal(maintained.drive.isMandatory, true);
  assert.equal(maintained.drive.mirrorRequired, true);

  // Deleting the mandatory primary Hydrive must be rejected
  await assert.rejects(
    () => service.deleteDrive('owner-mandatory'),
    (err: any) => err?.code === 'MANDATORY_PRIMARY_DRIVE' && err?.statusCode === 409
  );

  // Route-level DELETE /api/hydra/drive must also reject with 409
  const runtime = createHydraRouteRuntime({}, {
    service,
    authenticate: async () => ({ authenticated: true, ownerSubject: 'owner-mandatory' }),
  });
  const delRes = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/drive', {
      method: 'DELETE',
      headers: { origin: 'https://atax.local' },
    }),
    runtime
  );
  assert.ok(delRes);
  assert.equal(delRes.status, 409);
  assert.equal(delRes.body.code, 'MANDATORY_PRIMARY_DRIVE');

  // Attach GitHub primary + Backblaze B2 primary + GitLab mirror -> bucket mirror still missing
  await service.upsertShard('owner-mandatory', {
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'DINILMUSICK',
    targetNamespace: 'dinilmusick/atax-hydrive',
  });
  await service.upsertShard('owner-mandatory', {
    role: 'primary',
    category: 'bucket',
    provider: 'backblaze_b2',
    accountAlias: 'TODADJP',
    targetNamespace: 'atax-hydrive-primary',
  });
  await service.upsertShard('owner-mandatory', {
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'TODADJP',
    targetNamespace: 'todadjp/atax-hydrive-mirror',
  });

  const partialOverview = await service.getOverview('owner-mandatory');
  assert.equal(partialOverview.mandatoryPolicy.compliant, false);
  assert.deepEqual(partialOverview.mandatoryPolicy.missingMirrorCategories, ['bucket']);
  assert.ok(partialOverview.warnings.some((w) => w.code === 'MANDATORY_MIRROR_MISSING'));

  // Attach Cloudflare R2 mirror -> full mandatory mirror compliance achieved
  await service.upsertShard('owner-mandatory', {
    role: 'mirror',
    category: 'bucket',
    provider: 'cloudflare_r2',
    accountAlias: 'TODADJP',
    targetNamespace: 'atax-hydrive-mirror',
  });
  const fullOverview = await service.getOverview('owner-mandatory');
  assert.equal(fullOverview.mandatoryPolicy.compliant, true);
  assert.deepEqual(fullOverview.mandatoryPolicy.missingMirrorCategories, []);

  // Verify Cloudflare R2 credentials resolution from env
  const r2 = resolveCloudflareR2CredentialsFromEnv('TODADJP', {
    CLOUDFLARE_ACCOUNT_ID_TODADJP: 'acct123456',
    CF_R2_ACCESS_KEY_ID_TODADJP: 'ak_r2_123',
    CF_R2_SECRET_ACCESS_KEY_TODADJP: 'sk_r2_secret_123456',
    CF_R2_BUCKET_TODADJP: 'atax-hydrive-mirror',
  });
  assert.equal(r2.configured, true);
  assert.equal(r2.endpoint, 'https://acct123456.r2.cloudflarestorage.com');
  assert.equal(r2.bucketName, 'atax-hydrive-mirror');
});

test('Mandatory automatic deterministic backup links analogous git (GitHub->GitLab) and bucket (B2->R2) shards', async () => {
  const { HydraService } = await import('./service.ts');
  const store = new InMemoryHydraStore();
  const service = new HydraService({ store });

  // Disabling automatic backup must be rejected with 409 MANDATORY_AUTO_BACKUP
  await assert.rejects(
    () => service.updateDriveConfig('owner-auto-link', { autoBackupEnabled: false }),
    (err: any) => err?.code === 'MANDATORY_AUTO_BACKUP' && err?.statusCode === 409
  );

  // Add GitHub primary + GitLab mirror, and Backblaze B2 primary + Cloudflare R2 mirror
  const gh = await service.upsertShard('owner-auto-link', {
    shardId: 'sh_gh_1',
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'DINILMUSICK',
    targetNamespace: 'dinilmusick/atax-hydrive',
  });
  await service.upsertShard('owner-auto-link', {
    shardId: 'sh_gl_1',
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'TODADJP',
    targetNamespace: 'todadjp/atax-hydrive-mirror',
  });
  const b2 = await service.upsertShard('owner-auto-link', {
    shardId: 'sh_b2_1',
    role: 'primary',
    category: 'bucket',
    provider: 'backblaze_b2',
    accountAlias: 'TODADJP',
    targetNamespace: 'atax-hydrive-primary',
  });
  await service.upsertShard('owner-auto-link', {
    shardId: 'sh_r2_1',
    role: 'mirror',
    category: 'bucket',
    provider: 'cloudflare_r2',
    accountAlias: 'TODADJP',
    targetNamespace: 'atax-hydrive-mirror',
  });

  const ov = await service.getOverview('owner-auto-link');
  assert.equal(ov.autoBackup.enabled, true);
  assert.equal(ov.autoBackup.mandatory, true);
  assert.equal(ov.autoBackup.deterministic, true);
  assert.equal(ov.shardLinks.length, 2);
  assert.equal(ov.shardLinks.find((l) => l.primaryShardId === 'sh_gh_1')?.mirrorShardId, 'sh_gl_1');
  assert.equal(ov.shardLinks.find((l) => l.primaryShardId === 'sh_b2_1')?.mirrorShardId, 'sh_r2_1');

  // Edit in GitHub repo shard -> automatically propagates to linked GitLab mirror shard
  const gitRep = await service.replicateLinkedMutation('owner-auto-link', {
    primaryShardId: gh.shard.shardId,
    logicalPath: 'repos/app/README.md',
    operation: 'write',
    content: '# Synced automatically from GitHub to GitLab',
    mimeType: 'text/markdown',
  });
  assert.equal(gitRep.replicated, true);
  assert.equal(gitRep.mirrorShardId, 'sh_gl_1');

  // Edit in Backblaze B2 bucket shard -> automatically propagates to linked Cloudflare R2 mirror bucket shard
  const bucketRep = await service.replicateLinkedMutation('owner-auto-link', {
    primaryShardId: b2.shard.shardId,
    logicalPath: 'media/sample.bin',
    operation: 'write',
    content: 'binary-bucket-payload',
    mimeType: 'application/octet-stream',
  });
  assert.equal(bucketRep.replicated, true);
  assert.equal(bucketRep.mirrorShardId, 'sh_r2_1');

  // Route-level GET /api/hydra/links returns deterministic links
  const runtime = createHydraRouteRuntime({}, {
    service,
    authenticate: async () => ({ authenticated: true, ownerSubject: 'owner-auto-link' }),
  });
  const linksRes = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/links', { method: 'GET' }),
    runtime
  );
  assert.ok(linksRes);
  assert.equal(linksRes.status, 200);
  assert.equal((linksRes.body.links as any[]).length, 2);
});

test('Hydra multi-head redundancy & self-healing: survives primary wipe + mirror outage and regrows severed heads', async () => {
  const { HydraService } = await import('./service.ts');
  const { createHydraAdapterRegistry, InMemoryHydraShardAdapter } = await import('./adapters.ts');
  const store = new InMemoryHydraStore();
  const gitAdapter = new InMemoryHydraShardAdapter('git');
  const adapters = createHydraAdapterRegistry({ git: gitAdapter });
  const service = new HydraService({ store, adapters });

  // Configure 3 GitHub primary shards + 2 independent mirror shards (GitLab + Bitbucket)
  const gh1 = await service.upsertShard('owner-hydra-heads', {
    shardId: 'sh_gh_head1',
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'DINILMUSICK',
    targetNamespace: 'dinilmusick/atax-primary-1',
    priority: 10,
  });
  await service.upsertShard('owner-hydra-heads', {
    shardId: 'sh_gh_head2',
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'SUNILGOVINDA',
    targetNamespace: 'sunilgovinda/atax-primary-2',
    priority: 20,
  });
  await service.upsertShard('owner-hydra-heads', {
    shardId: 'sh_gh_head3',
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'THESHROOMROOM',
    targetNamespace: 'theshroomroom/atax-primary-3',
    priority: 30,
  });
  const glMirror = await service.upsertShard('owner-hydra-heads', {
    shardId: 'sh_gl_mirror1',
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'TODADJP',
    targetNamespace: 'todadjp/atax-mirror-1',
    priority: 10,
  });
  await service.upsertShard('owner-hydra-heads', {
    shardId: 'sh_bb_mirror2',
    role: 'mirror',
    category: 'git',
    provider: 'bitbucket',
    accountAlias: 'BACKUP_BB',
    targetNamespace: 'backup/atax-mirror-2',
    priority: 20,
  });

  // 1. Write once -> Hydrive stores strictly 1 primary copy + 1 deterministically placed verified mirror copy
  //    (zero extra primary-side copies and zero blanket fan-out to all mirror shards).
  const payload = 'immortal-hydra-data-payload-v1';
  const written = await service.writeAsset('owner-hydra-heads', {
    logicalPath: 'repos/core/immortal.ts',
    content: payload,
    mimeType: 'text/plain',
    targetShardId: gh1.shard.shardId,
  });
  assert.equal(written.protected, true);
  assert.equal(written.replicaCount, 2);
  assert.equal((written.replicas || []).length, 2);
  assert.equal((written.replicas || []).filter((r) => r.role === 'primary').length, 1);
  assert.equal((written.replicas || []).filter((r) => r.role === 'mirror').length, 1);

  const chosenMirrorId = written.asset.mirrorShardId!;
  const chosenMirrorShard = chosenMirrorId === glMirror.shard.shardId
    ? glMirror.shard
    : (await service.store.listShards(written.asset.driveId)).find((s) => s.shardId === chosenMirrorId)!;

  // 2. Wipe primary shard -> readAsset falls back to verified mirror copy with SHA-256 verification
  //    AND automatically regrows ("self-heals") the wiped primary shard!
  await gitAdapter.deleteObject(gh1.shard, written.asset.primaryObjectKey!);
  const readAfterDisaster = await service.readAsset('owner-hydra-heads', {
    assetId: written.asset.assetId,
  });
  assert.equal(readAfterDisaster.contentText, payload);
  assert.equal(readAfterDisaster.verifiedChecksum, written.asset.sha256Checksum);
  assert.equal(readAfterDisaster.servedFromRole, 'mirror');
  assert.ok(readAfterDisaster.healedShards.includes(gh1.shard.shardId));

  // Verify the wiped primary head was actually regrown and now passes independent verification
  const primaryCheck = await gitAdapter.verifyObject(
    gh1.shard,
    readAfterDisaster.asset.primaryObjectKey!,
    written.asset.sha256Checksum,
    written.asset.sizeBytes
  );
  assert.equal(primaryCheck.exists, true);
  assert.equal(primaryCheck.checksumMatches, true);

  // 3. Wipe the assigned mirror copy and call POST /api/hydra/assets/:id/heal -> regrows strictly 2 copies (primary + mirror)
  await gitAdapter.deleteObject(chosenMirrorShard, written.asset.mirrorObjectKey!);
  const runtime = createHydraRouteRuntime({}, {
    service,
    authenticate: async () => ({ authenticated: true, ownerSubject: 'owner-hydra-heads' }),
  });
  const healRes = await dispatchHydraRequest(
    new Request(`https://atax.local/api/hydra/assets/${written.asset.assetId}/heal`, {
      method: 'POST',
      headers: { origin: 'https://atax.local' },
    }),
    runtime
  );
  assert.ok(healRes);
  assert.equal(healRes.status, 200);
  assert.equal(healRes.body.replicaCount, 2);
  assert.ok((healRes.body.healedShards as string[]).includes(chosenMirrorId));

  // 4. Delete (tombstone) -> restoreAsset recovers verified bytes from the retained mirror copy
  await service.deleteAsset('owner-hydra-heads', written.asset.assetId, { reason: 'accidental-delete' });
  const restored = await service.restoreAsset('owner-hydra-heads', written.asset.assetId);
  assert.equal(restored.verifiedChecksum, written.asset.sha256Checksum);
  assert.equal(restored.asset.protectionStatus, 'protected');
});

test('Capacity parity alerts compute exact free-tier mirror account counts (B2 10GB vs R2 10GB vs Tigris 5GB) and Third Mirror physical backup', async () => {
  const { HydraService } = await import('./service.ts');
  const { createHydraAdapterRegistry, InMemoryHydraShardAdapter } = await import('./adapters.ts');
  const store = new InMemoryHydraStore();
  const bucketAdapter = new InMemoryHydraShardAdapter('bucket');
  const physicalAdapter = new InMemoryHydraShardAdapter('physical');
  const adapters = createHydraAdapterRegistry({ bucket: bucketAdapter, physical: physicalAdapter });
  const service = new HydraService({ store, adapters });

  // Add 2 Backblaze B2 accounts (10 GB free each = 20 GB primary bucket drive)
  await service.upsertShard('owner-parity', {
    shardId: 'sh_b2_1',
    role: 'primary',
    category: 'bucket',
    provider: 'backblaze_b2',
    accountAlias: 'B2_ONE',
    targetNamespace: 'atax-bucket-1',
  });
  const secondB2 = await service.upsertShard('owner-parity', {
    shardId: 'sh_b2_2',
    role: 'primary',
    category: 'bucket',
    provider: 'backblaze_b2',
    accountAlias: 'B2_TWO',
    targetNamespace: 'atax-bucket-2',
  });

  // Immediate parity alert: 20 GB deficit -> needs 2 Cloudflare R2 (10 GB) or 4 Tigris (5 GB)
  assert.equal(secondB2.capacityParity.categories.bucket.primaryCapacityGb, 20);
  assert.equal(secondB2.capacityParity.categories.bucket.deficitGb, 20);
  const r2Rec = secondB2.capacityParity.categories.bucket.recommendedAccountAdditions.find(
    (r) => r.provider === 'cloudflare_r2'
  );
  const tigrisRec = secondB2.capacityParity.categories.bucket.recommendedAccountAdditions.find(
    (r) => r.provider === 'tigris'
  );
  assert.equal(r2Rec?.accountsNeeded, 2);
  assert.equal(tigrisRec?.accountsNeeded, 4);
  assert.ok(secondB2.capacityParity.alerts.some((a) => a.code === 'MIRROR_CAPACITY_DEFICIT'));
  assert.ok(secondB2.capacityParity.alerts.some((a) => a.code === 'THIRD_MIRROR_UNCONFIGURED'));

  // Add 1 Cloudflare R2 mirror (10 GB) -> deficit drops to 10 GB -> needs 1 more R2 or 2 Tigris
  const r2One = await service.upsertShard('owner-parity', {
    shardId: 'sh_r2_1',
    role: 'mirror',
    category: 'bucket',
    provider: 'cloudflare_r2',
    accountAlias: 'CF_ONE',
    targetNamespace: 'atax-r2-mirror-1',
  });
  assert.equal(r2One.capacityParity.categories.bucket.deficitGb, 10);
  assert.equal(
    r2One.capacityParity.categories.bucket.recommendedAccountAdditions.find((r) => r.provider === 'cloudflare_r2')?.accountsNeeded,
    1
  );
  assert.equal(
    r2One.capacityParity.categories.bucket.recommendedAccountAdditions.find((r) => r.provider === 'tigris')?.accountsNeeded,
    2
  );

  // Add 2 Tigris mirror accounts (5 GB x 2 = 10 GB) -> total cloud mirror = 20 GB -> 0 GB deficit!
  await service.upsertShard('owner-parity', {
    shardId: 'sh_tig_1',
    role: 'mirror',
    category: 'bucket',
    provider: 'tigris',
    accountAlias: 'TIG_ONE',
    targetNamespace: 'atax-tigris-1',
  });
  const tigTwo = await service.upsertShard('owner-parity', {
    shardId: 'sh_tig_2',
    role: 'mirror',
    category: 'bucket',
    provider: 'tigris',
    accountAlias: 'TIG_TWO',
    targetNamespace: 'atax-tigris-2',
  });
  assert.equal(tigTwo.capacityParity.categories.bucket.mirrorCapacityGb, 20);
  assert.equal(tigTwo.capacityParity.categories.bucket.deficitGb, 0);
  assert.equal(tigTwo.capacityParity.categories.bucket.parityMet, true);

  // Attach ATAX Remote physical workspace directory to the Third Mirror (role: 'physical_mirror')
  const phys3 = await service.upsertShard('owner-parity', {
    shardId: 'sh_phys_third_1',
    role: 'physical_mirror',
    category: 'physical',
    provider: 'atax_remote',
    workerId: 'remote-macbook-studio',
    targetNamespace: '/atax-backups/hydrive-mirror',
  });
  assert.equal(phys3.capacityParity.thirdMirror.configured, true);
  assert.equal(phys3.capacityParity.thirdMirror.shardCount, 1);
  assert.equal(phys3.capacityParity.alerts.some((a) => a.code === 'THIRD_MIRROR_UNCONFIGURED'), false);

  // Write a bucket file -> replicates to Backblaze B2 + Cloudflare R2 + Tigris + Third Physical Mirror!
  const written = await service.writeAsset('owner-parity', {
    logicalPath: 'media/master-track.bin',
    content: 'lossless-studio-master-bytes',
    mimeType: 'application/octet-stream',
  });
  assert.equal(written.protected, true);
  assert.ok((written.replicas || []).some((r) => r.role === 'physical_mirror' && r.shardId === 'sh_phys_third_1'));

  // Even if ALL cloud shards (B2 primary + R2 + both Tigris mirrors) go offline, Third Physical Mirror still serves the verified file!
  bucketAdapter.setFault('sh_b2_1', { offline: true });
  bucketAdapter.setFault('sh_b2_2', { offline: true });
  bucketAdapter.setFault('sh_r2_1', { offline: true });
  bucketAdapter.setFault('sh_tig_1', { offline: true });
  bucketAdapter.setFault('sh_tig_2', { offline: true });
  const fromThirdMirror = await service.readAsset('owner-parity', { assetId: written.asset.assetId });
  assert.equal(fromThirdMirror.servedFromRole, 'physical_mirror');
  assert.equal(fromThirdMirror.shardId, 'sh_phys_third_1');
  assert.equal(fromThirdMirror.verifiedChecksum, written.asset.sha256Checksum);

  // Route-level GET /api/hydra/capacity-parity returns full parity report
  const runtime = createHydraRouteRuntime({}, {
    service,
    authenticate: async () => ({ authenticated: true, ownerSubject: 'owner-parity' }),
  });
  const parityRes = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/capacity-parity', { method: 'GET' }),
    runtime
  );
  assert.ok(parityRes);
  assert.equal(parityRes.status, 200);
  assert.equal((parityRes.body.capacityParity as any).parityMet, true);
});

test('Test 18: Fuzzy & similarity search returns ranked assets with Primary and Mirror links + viewer payload', async () => {
  const { HydraService } = await import('./service.ts');
  const { createHydraAdapterRegistry, InMemoryHydraShardAdapter } = await import('./adapters.ts');
  const store = new InMemoryHydraStore();
  const adapters = createHydraAdapterRegistry({
    git: new InMemoryHydraShardAdapter('git'),
    bucket: new InMemoryHydraShardAdapter('bucket'),
    physical: new InMemoryHydraShardAdapter('physical'),
  });
  const service = new HydraService({ store, adapters });
  const owner = 'user-search';

  await service.upsertShard(owner, {
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'gh-main',
    targetNamespace: 'dinilmusick/my-docs',
    quotaTotalBytes: 5 * 1024 ** 3,
    quotaAvailableBytes: 5 * 1024 ** 3,
  });
  await service.upsertShard(owner, {
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'gl-mirror',
    targetNamespace: 'dinilmusick/my-docs-mirror',
    quotaTotalBytes: 5 * 1024 ** 3,
    quotaAvailableBytes: 5 * 1024 ** 3,
  });
  await service.upsertShard(owner, {
    role: 'primary',
    category: 'bucket',
    provider: 'backblaze_b2',
    accountAlias: 'b2-main',
    targetNamespace: 'atax-docs-b2',
    quotaTotalBytes: 10 * 1024 ** 3,
    quotaAvailableBytes: 10 * 1024 ** 3,
  });
  await service.upsertShard(owner, {
    role: 'mirror',
    category: 'bucket',
    provider: 'cloudflare_r2',
    accountAlias: 'r2-mirror',
    targetNamespace: 'atax-docs-r2',
    quotaTotalBytes: 10 * 1024 ** 3,
    quotaAvailableBytes: 10 * 1024 ** 3,
  });

  const resume = await service.writeAsset(owner, {
    logicalPath: 'docs/my_resume_2026.md',
    content: '# Dinil Resume\nPrincipal Engineer',
    mimeType: 'text/markdown',
    explicitCategory: 'bucket',
    tags: ['career', 'resume'],
  });
  await service.writeAsset(owner, {
    logicalPath: 'scripts/deploy_app.py',
    content: 'print("deploying")',
    mimeType: 'text/x-python',
    explicitCategory: 'git',
    tags: ['repo', 'automation'],
  });

  // Fuzzy typo query: "resumee"
  const fuzzy = await service.searchAssets(owner, { query: 'resumee' });
  assert.ok(fuzzy.hits.length >= 1, 'Expected fuzzy search to find resume');
  assert.equal(fuzzy.hits[0].assetId, resume.asset.assetId);
  assert.ok(fuzzy.hits[0].primaryUrl?.includes('backblaze.com'), `Expected primary Backblaze link, got ${fuzzy.hits[0].primaryUrl}`);
  assert.ok(fuzzy.hits[0].mirrorUrl?.includes('cloudflare.com'), `Expected mirror Cloudflare R2 link, got ${fuzzy.hits[0].mirrorUrl}`);

  // Semantic similarity query: "cv" -> resume
  const sim = await service.searchAssets(owner, { query: 'cv' });
  assert.ok(sim.hits.length >= 1, 'Expected similarity search "cv" to find resume');
  assert.equal(sim.hits[0].assetId, resume.asset.assetId);

  // Viewer read payload includes primary & mirror links + contentText
  const readRes = await service.readAsset(owner, { assetId: resume.asset.assetId });
  assert.equal(readRes.contentText, '# Dinil Resume\nPrincipal Engineer');
  assert.ok(readRes.primaryUrl?.includes('backblaze.com'));
  assert.ok(readRes.mirrorUrl?.includes('cloudflare.com'));
  assert.ok(readRes.tags.includes('document'));

  // HTTP route GET /api/hydra/assets/search
  const runtime = createHydraRouteRuntime({}, {
    service,
    authenticate: async () => ({ authenticated: true, ownerSubject: owner }),
  });
  const searchResp = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/assets/search?q=cv', { method: 'GET' }),
    runtime
  );
  assert.equal(searchResp?.status, 200);
  assert.equal((searchResp?.body as any).hits[0].assetId, resume.asset.assetId);
});
test('PR #2014: Deterministic placement is order-independent, capacity-aware, and reports failure-domain diversity', () => {
  const GB = 1024 ** 3;
  const primary: any = {
    shardId: 'p_gh_1',
    role: 'primary',
    category: 'git',
    provider: 'github',
    providerFamily: 'github',
    accountAlias: 'GH_MAIN',
    enabled: true,
    writable: true,
    healthStatus: 'healthy',
  };
  const mirrors: any[] = [
    { shardId: 'm_gl_a', role: 'mirror', category: 'git', provider: 'gitlab', providerFamily: 'gitlab', accountAlias: 'GL_A', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'verified', quotaAvailableBytes: 5 * GB, priority: 10 },
    { shardId: 'm_gl_b', role: 'mirror', category: 'git', provider: 'gitlab', providerFamily: 'gitlab', accountAlias: 'GL_B', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'verified', quotaAvailableBytes: 5 * GB, priority: 20 },
    { shardId: 'm_gl_c', role: 'mirror', category: 'git', provider: 'gitlab', providerFamily: 'gitlab', accountAlias: 'GL_C', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'verified', quotaAvailableBytes: 5 * GB, priority: 30 },
  ];

  const asset = { assetId: 'hast_1', logicalPath: 'repos/atax/README.md', sizeBytes: 4096, classificationCategory: 'git' as const };
  const d1 = selectDeterministicMirrorPlacement({ asset, primaryShard: primary, primaryShards: [primary], mirrorShards: mirrors });
  const d2 = selectDeterministicMirrorPlacement({ asset, primaryShard: primary, primaryShards: [primary], mirrorShards: [...mirrors].reverse() });

  assert.equal(d1.algorithm, 'weighted_rendezvous_v1');
  assert.equal(d1.selectedShard?.shardId, d2.selectedShard?.shardId);
  assert.deepEqual(
    d1.rankedCandidates.map((s) => s.shardId),
    d2.rankedCandidates.map((s) => s.shardId)
  );
  assert.equal(d1.failureDomainDiversity.level, 'multi_account_same_provider');
  assert.equal(d1.failureDomainDiversity.mirrorAccountCount, 3);
  assert.equal(d1.failureDomainDiversity.mirrorProviderFamilyCount, 1);
  assert.equal(d1.failureDomainDiversity.sameProviderMultiAccount, true);
});

test('PR #2014: Multiple compatible Git mirrors (3 GitLab accounts) & Bucket mirrors (3 Backblaze B2 accounts) distribute autonomously with 1 verified backup copy per asset', async () => {
  const { service, gitAdapter, bucketAdapter } = buildConfiguredService();
  const owner = 'owner-multi-pool';
  const GB = 1024 ** 3;

  // Git: 1 GitHub primary + 3 GitLab mirror accounts
  const pGit = await service.upsertShard(owner, {
    shardId: 'p_gh_main',
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'GH_MAIN',
    targetNamespace: 'dinilmusick/primary-git',
    quotaTotalBytes: 20 * GB,
    quotaAvailableBytes: 20 * GB,
    capacityStatus: 'verified',
  });
  const mGitIds = ['m_gl_1', 'm_gl_2', 'm_gl_3'];
  const mGitShards = [];
  for (let i = 0; i < mGitIds.length; i += 1) {
    const res = await service.upsertShard(owner, {
      shardId: mGitIds[i],
      role: 'mirror',
      category: 'git',
      provider: 'gitlab',
      accountAlias: `GL_ACC_${i + 1}`,
      targetNamespace: `mirror-org-${i + 1}/git-backup`,
      quotaTotalBytes: 10 * GB,
      quotaAvailableBytes: 10 * GB,
      capacityStatus: 'verified',
    });
    mGitShards.push(res.shard);
  }

  // Bucket: 1 Cloudflare R2 primary + 3 Backblaze B2 mirror accounts
  await service.upsertShard(owner, {
    shardId: 'p_r2_main',
    role: 'primary',
    category: 'bucket',
    provider: 'cloudflare_r2',
    accountAlias: 'R2_MAIN',
    targetNamespace: 'hydrive-primary-r2',
    quotaTotalBytes: 30 * GB,
    quotaAvailableBytes: 30 * GB,
    capacityStatus: 'verified',
  });
  const mBucketIds = ['m_b2_1', 'm_b2_2', 'm_b2_3'];
  const mBucketShards = [];
  for (let i = 0; i < mBucketIds.length; i += 1) {
    const res = await service.upsertShard(owner, {
      shardId: mBucketIds[i],
      role: 'mirror',
      category: 'bucket',
      provider: 'backblaze_b2',
      accountAlias: `B2_ACC_${i + 1}`,
      targetNamespace: `hydrive-b2-mirror-${i + 1}`,
      quotaTotalBytes: 10 * GB,
      quotaAvailableBytes: 10 * GB,
      capacityStatus: 'verified',
    });
    mBucketShards.push(res.shard);
  }

  // Write 18 Git assets and verify they distribute across all 3 GitLab accounts with strictly 1 mirror copy each
  const gitMirrorCounts: Record<string, number> = {};
  for (let i = 0; i < 18; i += 1) {
    const res = await service.writeAsset(owner, {
      logicalPath: `repos/service-${i}/index.ts`,
      content: `export const serviceId = ${i};`,
      mimeType: 'text/typescript',
      explicitCategory: 'git',
    });
    assert.equal(res.protected, true);
    assert.equal(res.replicaCount, 2, 'Expected strictly 1 primary + 1 mirror copy');
    assert.equal(res.asset.primaryShardId, pGit.shard.shardId);
    assert.equal(res.asset.placementState, 'aligned');
    const chosenId = res.asset.mirrorShardId!;
    gitMirrorCounts[chosenId] = (gitMirrorCounts[chosenId] || 0) + 1;

    // Verify actual bytes exist ONLY on the chosen mirror shard and NOT on unselected mirror shards
    for (const ms of mGitShards) {
      const check = await gitAdapter.verifyObject(ms, res.asset.mirrorObjectKey!, res.asset.sha256Checksum, res.asset.sizeBytes);
      assert.equal(check.exists, ms.shardId === chosenId);
    }
  }
  assert.equal(Object.keys(gitMirrorCounts).length, 3, `Expected distribution across all 3 GitLab shards, got ${JSON.stringify(gitMirrorCounts)}`);

  // Write 18 Bucket assets and verify they distribute across all 3 Backblaze B2 accounts with strictly 1 mirror copy each
  const bucketMirrorCounts: Record<string, number> = {};
  for (let i = 0; i < 18; i += 1) {
    const res = await service.writeAsset(owner, {
      logicalPath: `media/clip-${i}.bin`,
      content: new Uint8Array([i, i + 1, i + 2, 42, 99]),
      mimeType: 'application/octet-stream',
      explicitCategory: 'bucket',
    });
    assert.equal(res.protected, true);
    assert.equal(res.replicaCount, 2);
    const chosenId = res.asset.mirrorShardId!;
    bucketMirrorCounts[chosenId] = (bucketMirrorCounts[chosenId] || 0) + 1;

    for (const ms of mBucketShards) {
      const check = await bucketAdapter.verifyObject(ms, res.asset.mirrorObjectKey!, res.asset.sha256Checksum, res.asset.sizeBytes);
      assert.equal(check.exists, ms.shardId === chosenId);
    }
  }
  assert.equal(Object.keys(bucketMirrorCounts).length, 3, `Expected distribution across all 3 Backblaze B2 shards, got ${JSON.stringify(bucketMirrorCounts)}`);
});

test('PR #2014: Provisioning a new mirror shard triggers safe copy->verify->update->retire redistribution, preserves primary, maintains search continuity, and is idempotent', async () => {
  const { service, gitAdapter } = buildConfiguredService();
  const owner = 'owner-redistrib';
  const GB = 1024 ** 3;

  const pGit = await service.upsertShard(owner, {
    shardId: 'p_gh',
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'GH_1',
    targetNamespace: 'dinilmusick/repos',
    quotaTotalBytes: 20 * GB,
    quotaAvailableBytes: 20 * GB,
    capacityStatus: 'verified',
  });
  const m1 = await service.upsertShard(owner, {
    shardId: 'm_gl_1',
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'GL_1',
    targetNamespace: 'mirror1/repos',
    quotaTotalBytes: 20 * GB,
    quotaAvailableBytes: 20 * GB,
    capacityStatus: 'verified',
  });

  // Write 12 assets while only 1 GitLab mirror exists -> all 12 go to m_gl_1
  const writtenAssets = [];
  for (let i = 0; i < 12; i += 1) {
    const w = await service.writeAsset(owner, {
      logicalPath: `repos/project-${i}/app.ts`,
      content: `// project ${i} source code`,
      mimeType: 'text/typescript',
      explicitCategory: 'git',
    });
    assert.equal(w.asset.mirrorShardId, 'm_gl_1');
    writtenAssets.push(w.asset);
  }

  // Provision a 2nd compatible GitLab mirror shard -> upsertShard recalculates desired placement
  const m2 = await service.upsertShard(owner, {
    shardId: 'm_gl_2',
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'GL_2',
    targetNamespace: 'mirror2/repos',
    quotaTotalBytes: 20 * GB,
    quotaAvailableBytes: 20 * GB,
    capacityStatus: 'verified',
  });
  assert.ok(m2.placementPlan.migrationsNeeded > 0 && m2.placementPlan.migrationsNeeded < 12, 'Expected low-churn partial migration');

  // Execute reconciliation via runSync
  const syncRun = await service.runSync(owner, { triggerType: 'manual' });
  assert.equal(syncRun.assetsFailed, 0);
  assert.ok(syncRun.status === 'completed' || syncRun.status === 'completed_with_warnings');
  assert.equal(syncRun.placementReconciled, true);
  assert.equal(syncRun.assetsMigrated, m2.placementPlan.migrationsNeeded);
  assert.equal(syncRun.assetsRetired, m2.placementPlan.migrationsNeeded);

  // Verify actual stored bytes: moved assets exist on m_gl_2 and were retired from m_gl_1; primary is untouched
  const ov = await service.getOverview(owner);
  let onM1 = 0;
  let onM2 = 0;
  for (const a of ov.assets) {
    assert.equal(a.primaryShardId, pGit.shard.shardId);
    assert.equal(a.placementState, 'aligned');
    assert.equal(a.protectionStatus, 'protected');
    const inM1 = await gitAdapter.verifyObject(m1.shard, a.mirrorObjectKey!, a.sha256Checksum, a.sizeBytes);
    const inM2 = await gitAdapter.verifyObject(m2.shard, a.mirrorObjectKey!, a.sha256Checksum, a.sizeBytes);
    if (a.mirrorShardId === 'm_gl_1') {
      onM1 += 1;
      assert.equal(inM1.exists, true);
      assert.equal(inM2.exists, false);
    } else {
      onM2 += 1;
      assert.equal(a.mirrorShardId, 'm_gl_2');
      assert.equal(inM2.exists, true);
      assert.equal(inM1.exists, false);
    }
  }
  assert.ok(onM1 > 0 && onM2 > 0, `Expected balanced split across m_gl_1 (${onM1}) and m_gl_2 (${onM2})`);

  // Asset-search continuity: search finds moved asset with updated mirror URL pointing to mirror2/repos
  const movedAsset = ov.assets.find((a) => a.mirrorShardId === 'm_gl_2')!;
  const searchRes = await service.searchAssets(owner, { query: movedAsset.logicalPath });
  assert.ok(searchRes.hits.length >= 1);
  assert.equal(searchRes.hits[0].assetId, movedAsset.assetId);
  assert.ok(searchRes.hits[0].mirrorUrl?.includes('mirror2/repos'), `Expected updated mirrorUrl, got ${searchRes.hits[0].mirrorUrl}`);

  // Idempotency: re-running reconcileMirrorPlacement performs 0 migrations and 0 retirements
  const secondRec = await service.reconcileMirrorPlacement(owner);
  assert.equal(secondRec.assetsMigrated, 0);
  assert.equal(secondRec.assetsRetired, 0);
  assert.equal(secondRec.assetsAligned, 12);
});

test('PR #2014: Interrupted redistribution preserves old verified copy and resumes cleanly; checksum mismatch aborts migration without deleting old backup', async () => {
  const { service, bucketAdapter } = buildConfiguredService();
  const owner = 'owner-interrupt';
  const GB = 1024 ** 3;

  await service.upsertShard(owner, {
    shardId: 'p_r2',
    role: 'primary',
    category: 'bucket',
    provider: 'cloudflare_r2',
    accountAlias: 'R2_1',
    targetNamespace: 'primary-r2',
    quotaTotalBytes: 10 * GB,
    quotaAvailableBytes: 10 * GB,
    capacityStatus: 'verified',
  });
  const m1 = await service.upsertShard(owner, {
    shardId: 'm_b2_1',
    role: 'mirror',
    category: 'bucket',
    provider: 'backblaze_b2',
    accountAlias: 'B2_1',
    targetNamespace: 'b2-mirror-1',
    quotaTotalBytes: 10 * GB,
    quotaAvailableBytes: 10 * GB,
    capacityStatus: 'verified',
  });

  // Write 8 assets to m_b2_1
  for (let i = 0; i < 8; i += 1) {
    await service.writeAsset(owner, {
      logicalPath: `media/file-${i}.bin`,
      content: `payload-bytes-${i}`,
      explicitCategory: 'bucket',
    });
  }

  // Add m_b2_2
  const m2 = await service.upsertShard(owner, {
    shardId: 'm_b2_2',
    role: 'mirror',
    category: 'bucket',
    provider: 'backblaze_b2',
    accountAlias: 'B2_2',
    targetNamespace: 'b2-mirror-2',
    quotaTotalBytes: 10 * GB,
    quotaAvailableBytes: 10 * GB,
    capacityStatus: 'verified',
  });

  // 1. Corrupt verification on m_b2_2 -> migration must fail and MUST NOT delete old verified copies on m_b2_1!
  bucketAdapter.setFault('m_b2_2', { corruptVerifyChecksum: true });
  const failedRec = await service.reconcileMirrorPlacement(owner);
  assert.ok(failedRec.assetsFailed > 0);
  assert.equal(failedRec.assetsMigrated, 0);
  assert.equal(failedRec.assetsRetired, 0);

  const afterFail = await service.getOverview(owner);
  for (const a of afterFail.assets) {
    assert.equal(a.mirrorShardId, 'm_b2_1', 'Old mirror reference must remain intact on verification failure');
    const stillOnM1 = await bucketAdapter.verifyObject(m1.shard, a.mirrorObjectKey!, a.sha256Checksum, a.sizeBytes);
    assert.equal(stillOnM1.exists, true);
    assert.equal(stillOnM1.checksumMatches, true);
  }

  // 2. Clear fault and simulate interruption BEFORE retiring old copy
  bucketAdapter.setFault('m_b2_2', null);
  const interrupted = await service.reconcileMirrorPlacement(owner, { interruptBeforeRetire: true });
  assert.equal(interrupted.interrupted, true);
  assert.equal(interrupted.assetsMigrated, 1);
  assert.equal(interrupted.assetsRetired, 0);

  const midAssets = (await service.getOverview(owner)).assets;
  const retiringAsset = midAssets.find((a) => a.placementState === 'retiring_old')!;
  assert.ok(retiringAsset, 'Expected 1 asset in retiring_old state');
  // Both old copy on m_b2_1 AND new verified copy on m_b2_2 must exist right now!
  const oldStillPresent = await bucketAdapter.verifyObject(m1.shard, retiringAsset.mirrorObjectKey!, retiringAsset.sha256Checksum, retiringAsset.sizeBytes);
  const newPresent = await bucketAdapter.verifyObject(m2.shard, retiringAsset.mirrorObjectKey!, retiringAsset.sha256Checksum, retiringAsset.sizeBytes);
  assert.equal(oldStillPresent.exists, true);
  assert.equal(newPresent.exists, true);

  // 3. Resume reconciliation -> retires old copy and completes remaining migrations cleanly
  const resumed = await service.reconcileMirrorPlacement(owner);
  assert.equal(resumed.interrupted, false);
  assert.ok(resumed.assetsRetired >= 1);
  const oldAfterResume = await bucketAdapter.verifyObject(m1.shard, retiringAsset.mirrorObjectKey!, retiringAsset.sha256Checksum, retiringAsset.sizeBytes);
  assert.equal(oldAfterResume.exists, false, 'Old copy should be retired after resumed verification');
});

test('PR #2014: Capacity exhaustion, offline mirror failover, and last-verified-backup guard on deleteShard', async () => {
  const { service, bucketAdapter } = buildConfiguredService();
  const owner = 'owner-cap-guard';

  await service.upsertShard(owner, {
    shardId: 'p_r2',
    role: 'primary',
    category: 'bucket',
    provider: 'cloudflare_r2',
    accountAlias: 'R2_1',
    targetNamespace: 'p-r2',
    quotaTotalBytes: 10_000,
    quotaAvailableBytes: 10_000,
    capacityStatus: 'verified',
  });
  // m_small has only 10 bytes available
  await service.upsertShard(owner, {
    shardId: 'm_small',
    role: 'mirror',
    category: 'bucket',
    provider: 'backblaze_b2',
    accountAlias: 'B2_SMALL',
    targetNamespace: 'b2-small',
    quotaTotalBytes: 100,
    quotaAvailableBytes: 10,
    capacityStatus: 'verified',
  });

  // Write 50-byte asset -> capacity exhausted on all mirrors -> degraded_mirror_pending, NEVER protected
  const exhaustedWrite = await service.writeAsset(owner, {
    logicalPath: 'media/too-big-for-small.bin',
    content: 'x'.repeat(50),
    explicitCategory: 'bucket',
  });
  assert.equal(exhaustedWrite.protected, false);
  assert.equal(exhaustedWrite.degraded, true);
  assert.equal(exhaustedWrite.asset.protectionStatus, 'degraded_mirror_pending');
  assert.equal(exhaustedWrite.asset.lastErrorCode, 'MIRROR_CAPACITY_EXHAUSTED');
  assert.equal(exhaustedWrite.asset.retryCount, 1);

  // Add m_large (5000 bytes) and m_backup (5000 bytes)
  await service.upsertShard(owner, {
    shardId: 'm_large',
    role: 'mirror',
    category: 'bucket',
    provider: 'backblaze_b2',
    accountAlias: 'B2_LARGE',
    targetNamespace: 'b2-large',
    quotaTotalBytes: 5000,
    quotaAvailableBytes: 5000,
    capacityStatus: 'verified',
  });
  await service.upsertShard(owner, {
    shardId: 'm_backup',
    role: 'mirror',
    category: 'bucket',
    provider: 'tigris',
    accountAlias: 'TIG_1',
    targetNamespace: 'tig-backup',
    quotaTotalBytes: 5000,
    quotaAvailableBytes: 5000,
    capacityStatus: 'verified',
  });

  // Sync heals the previously degraded asset onto m_large or m_backup (skipping m_small)
  const syncHeal = await service.runSync(owner);
  assert.equal(syncHeal.status, 'completed');
  const healed = (await service.getOverview(owner)).assets[0];
  assert.equal(healed.protectionStatus, 'protected');
  assert.notEqual(healed.mirrorShardId, 'm_small');

  // Offline failover during write: take m_large offline -> write succeeds deterministically on m_backup
  bucketAdapter.setFault('m_large', { offline: true });
  const failoverWrite = await service.writeAsset(owner, {
    logicalPath: 'media/failover-test.bin',
    content: 'y'.repeat(50),
    explicitCategory: 'bucket',
  });
  assert.equal(failoverWrite.protected, true);
  assert.equal(failoverWrite.asset.mirrorShardId, 'm_backup');
  bucketAdapter.setFault('m_large', null);

  // Deleting m_backup when m_large is healthy automatically evacuates/migrates assets safely first!
  const delBackup = await service.deleteShard(owner, 'm_backup');
  assert.equal(delBackup.deleted, true);
  assert.ok(delBackup.migratedAssets >= 1);

  // Now m_large holds the LAST verified backup for 50-byte assets (m_small cannot fit them).
  // Deleting m_large without force MUST be rejected with 409 LAST_VERIFIED_BACKUP_GUARD!
  await assert.rejects(
    () => service.deleteShard(owner, 'm_large'),
    (err: any) => err instanceof HydraServiceError && err.code === 'LAST_VERIFIED_BACKUP_GUARD' && err.statusCode === 409
  );
});

test('PR #2014: All 4 supported categories (git, bucket, database, physical) verify actual backup, redistribution, and restoration', async () => {
  const gitAdapter = new InMemoryHydraShardAdapter('git');
  const bucketAdapter = new InMemoryHydraShardAdapter('bucket');
  const dbAdapter = new InMemoryHydraShardAdapter('database');
  const physicalAdapter = new InMemoryHydraShardAdapter('physical');
  const service = createHydraService({
    store: new InMemoryHydraStore(),
    adapters: createHydraAdapterRegistry({
      git: gitAdapter,
      bucket: bucketAdapter,
      database: dbAdapter,
      physical: physicalAdapter,
    }),
  });
  const owner = 'owner-all-4';
  const GB = 1024 ** 3;

  // Seed 1 primary + 2 independent mirrors for EVERY category
  await service.upsertShard(owner, { shardId: 'p_git', role: 'primary', category: 'git', provider: 'github', accountAlias: 'GH', targetNamespace: 'u/git', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });
  await service.upsertShard(owner, { shardId: 'm_git_1', role: 'mirror', category: 'git', provider: 'gitlab', accountAlias: 'GL1', targetNamespace: 'm1/git', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });
  await service.upsertShard(owner, { shardId: 'm_git_2', role: 'mirror', category: 'git', provider: 'gitlab', accountAlias: 'GL2', targetNamespace: 'm2/git', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });

  await service.upsertShard(owner, { shardId: 'p_bkt', role: 'primary', category: 'bucket', provider: 'cloudflare_r2', accountAlias: 'R2', targetNamespace: 'u-bkt', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });
  await service.upsertShard(owner, { shardId: 'm_bkt_1', role: 'mirror', category: 'bucket', provider: 'backblaze_b2', accountAlias: 'B2_1', targetNamespace: 'm1-bkt', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });
  await service.upsertShard(owner, { shardId: 'm_bkt_2', role: 'mirror', category: 'bucket', provider: 'backblaze_b2', accountAlias: 'B2_2', targetNamespace: 'm2-bkt', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });

  await service.upsertShard(owner, { shardId: 'p_db', role: 'primary', category: 'database', provider: 'supabase_db', accountAlias: 'SUPA', targetNamespace: 'public.records', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });
  await service.upsertShard(owner, { shardId: 'm_db_1', role: 'mirror', category: 'database', provider: 'neon', accountAlias: 'NEON1', targetNamespace: 'main.records_1', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });
  await service.upsertShard(owner, { shardId: 'm_db_2', role: 'mirror', category: 'database', provider: 'turso', accountAlias: 'TURSO1', targetNamespace: 'main.records_2', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });

  await service.upsertShard(owner, { shardId: 'p_phys', role: 'primary', category: 'physical', provider: 'atax_remote', workerId: 'worker-primary', targetNamespace: '/srv/p', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });
  await service.upsertShard(owner, { shardId: 'm_phys_1', role: 'mirror', category: 'physical', provider: 'atax_remote', workerId: 'worker-m1', targetNamespace: '/srv/m1', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });
  await service.upsertShard(owner, { shardId: 'm_phys_2', role: 'mirror', category: 'physical', provider: 'atax_remote', workerId: 'worker-m2', targetNamespace: '/srv/m2', quotaTotalBytes: 10 * GB, quotaAvailableBytes: 10 * GB, capacityStatus: 'verified' });

  const samples = [
    { path: 'repos/core/main.ts', content: 'export const ok = true;', category: 'git' as const, sensitivity: 'standard' as const },
    { path: 'media/photo.bin', content: 'binary-media-bytes', category: 'bucket' as const, sensitivity: 'standard' as const },
    { path: 'tables/users.ndjson', content: '{"id":1,"role":"admin"}\n', category: 'database' as const, sensitivity: 'standard' as const },
    { path: 'private/vault-note.txt', content: 'local-only-secret-note', category: 'physical' as const, sensitivity: 'private_local_only' as const },
  ];

  for (const s of samples) {
    const w = await service.writeAsset(owner, {
      logicalPath: s.path,
      content: s.content,
      explicitCategory: s.category,
      sensitivity: s.sensitivity,
    });
    assert.equal(w.protected, true, `Expected protected write for ${s.category}`);
    assert.equal(w.replicaCount, 2, `Expected 1 primary + 1 mirror for ${s.category}`);
    assert.equal(w.asset.classificationCategory, s.category);

    // Tombstone & restore from mirror to prove end-to-end backup & recovery for every category
    await service.deleteAsset(owner, w.asset.assetId, { reason: 'verify-restore' });
    const restored = await service.restoreAsset(owner, w.asset.assetId);
    assert.equal(restored.verifiedChecksum, w.asset.sha256Checksum);
    const readBack = await service.readAsset(owner, { assetId: w.asset.assetId });
    assert.equal(Buffer.from(readBack.contentBase64, 'base64').toString('utf8'), s.content);
  }
});

test('PR #2014: Autonomous placement Supabase migration preserves RLS and contains zero raw credential columns', () => {
  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261219120000_hydra_autonomous_mirror_placement.sql'
  );
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.ok(sql.includes('desired_mirror_shard_id'));
  assert.ok(sql.includes('placement_state'));
  assert.ok(sql.includes('migration_target_shard_id'));
  assert.ok(sql.includes('retry_count'));
  assert.ok(sql.includes("'rebalance'"));
  assert.ok(sql.includes("'retire'"));
  assert.ok(sql.includes('ALTER TABLE public.hydra_assets ENABLE ROW LEVEL SECURITY'));
  assert.ok(sql.includes('ALTER TABLE public.hydra_replications ENABLE ROW LEVEL SECURITY'));
  assert.ok(sql.includes('ALTER TABLE public.hydra_sync_runs ENABLE ROW LEVEL SECURITY'));
  assert.equal(/\b(raw_token|access_token|secret_key|password_hash|api_key)\b/i.test(sql), false);
});
