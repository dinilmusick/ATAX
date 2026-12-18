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
  assert.equal(syncRun.status, 'completed');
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

  // 1. Write once -> Hydra fans out verified copies across ALL 5 heads (1 primary + 2 mirrors + 2 extra primaries)
  const payload = 'immortal-hydra-data-payload-v1';
  const written = await service.writeAsset('owner-hydra-heads', {
    logicalPath: 'repos/core/immortal.ts',
    content: payload,
    mimeType: 'text/plain',
    targetShardId: gh1.shard.shardId,
  });
  assert.equal(written.protected, true);
  assert.equal(written.replicaCount, 5);
  assert.equal((written.replicas || []).length, 5);

  // 2. Catastrophic double-failure: wipe primary shard AND take primary linked GitLab mirror offline!
  await gitAdapter.deleteObject(gh1.shard, written.asset.primaryObjectKey!);
  gitAdapter.setFault(glMirror.shard.shardId, { offline: true });

  // Reading still succeeds with SHA-256-verified bytes from a surviving head (Bitbucket mirror)
  // AND automatically regrows ("self-heals") the wiped primary head!
  const readAfterDisaster = await service.readAsset('owner-hydra-heads', {
    assetId: written.asset.assetId,
  });
  assert.equal(readAfterDisaster.contentText, payload);
  assert.equal(readAfterDisaster.verifiedChecksum, written.asset.sha256Checksum);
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

  // 3. Bring GitLab mirror back online (after wiping its copy) and call POST /api/hydra/assets/:id/heal
  gitAdapter.setFault(glMirror.shard.shardId, null);
  await gitAdapter.deleteObject(glMirror.shard, written.asset.mirrorObjectKey!);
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
  assert.equal(healRes.body.replicaCount, 5);
  assert.ok((healRes.body.healedShards as string[]).includes(glMirror.shard.shardId));

  // 4. Delete (tombstone) + take linked GitLab mirror offline -> restoreAsset STILL recovers from surviving Bitbucket head!
  await service.deleteAsset('owner-hydra-heads', written.asset.assetId, { reason: 'accidental-delete' });
  gitAdapter.setFault(glMirror.shard.shardId, { offline: true });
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
