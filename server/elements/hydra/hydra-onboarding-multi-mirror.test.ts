import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  HydraService,
  InMemoryHydraStore,
  SupabaseHydraStore,
} from './service.ts';
import { SupabaseHydraMultiLaneStore } from './onboarding.ts';
import {
  createProductionHydraAdapterRegistry,
  InMemoryHydraShardAdapter,
  LivePostgresBackupHydraAdapter,
  LiveRemoteVolumeHydraAdapter,
  LiveS3CompatibleHydraAdapter,
  sha256Hex,
  signAwsV4Request,
} from './adapters.ts';
import {
  validateHydraWorkflowNode,
} from '../../../shared/elements/hydra/workflow-node-adapter.mjs';

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * Realistic in-memory S3 + Cloudflare R2 + Supabase + Neon mock HTTP server
 * that validates AWS SigV4 Authorization headers, supports ListBuckets, HeadBucket,
 * PutObject, GetObject, HeadObject, DeleteObject, and full S3 Multipart Upload.
 */
function createMockProviderHttp(config: {
  b2Buckets?: string[];
  r2Buckets?: string[];
  tigrisBuckets?: string[];
  failHosts?: Record<string, number>;
  failPutCount?: Record<string, number>;
} = {}) {
  const objects = new Map<string, { body: Uint8Array; headers: Record<string, string>; etag: string }>();
  const multipartUploads = new Map<string, { key: string; headers: Record<string, string>; parts: Map<number, Uint8Array> }>();
  const requests: Array<{ method: string; url: string; auth: string | null }> = [];
  let uploadSeq = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const hdrs = new Headers(init?.headers || {});
    const auth = hdrs.get('authorization');
    requests.push({ method, url: urlStr, auth });

    const parsed = new URL(urlStr);

    // Simulated host failure injection
    if (config.failHosts?.[parsed.host]) {
      return new Response('Simulated provider failure', { status: config.failHosts[parsed.host] });
    }

    // Cloudflare R2 REST API bucket discovery
    if (parsed.host === 'api.cloudflare.com' && parsed.pathname.endsWith('/r2/buckets')) {
      const buckets = (config.r2Buckets || []).map((name) => ({ name, location: 'auto' }));
      return new Response(JSON.stringify({ success: true, result: { buckets } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    // Supabase Management API project discovery & SQL
    if (parsed.host === 'api.supabase.com') {
      if (parsed.pathname === '/v1/projects') {
        return new Response(
          JSON.stringify([{ id: 'vcaerawuwffziufvpbvw', ref: 'vcaerawuwffziufvpbvw', name: 'Atax Substrate', region: 'ap-south-1', status: 'ACTIVE_HEALTHY' }]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (parsed.pathname.endsWith('/database/query')) {
        return new Response(
          JSON.stringify([{ engine_version: 'PostgreSQL 16.4 (Supabase)', db_name: 'postgres' }]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    }

    // Neon API project discovery & SQL-over-HTTP
    if (parsed.host === 'console.neon.tech' && parsed.pathname === '/api/v2/projects') {
      return new Response(
        JSON.stringify({ projects: [{ id: 'neon-proj-1', name: 'ATAX Neon Mirror', region_id: 'aws-us-east-1', pg_version: 16 }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (parsed.host.endsWith('.neon.tech') && parsed.pathname === '/sql') {
      return new Response(
        JSON.stringify({ rows: [{ engine_version: 'PostgreSQL 16.3 (Neon)', db_name: 'neondb' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    // S3 endpoints MUST carry AWS4-HMAC-SHA256 signature
    if (!auth || !auth.startsWith('AWS4-HMAC-SHA256 ')) {
      return new Response('Missing SigV4 signature', { status: 401 });
    }

    const hostBuckets = parsed.host.includes('backblazeb2.com')
      ? (config.b2Buckets || [])
      : parsed.host.includes('r2.cloudflarestorage.com')
        ? (config.r2Buckets || [])
        : parsed.host.includes('tigris.dev')
          ? (config.tigrisBuckets || [])
          : [];

    const segments = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent);

    // ListBuckets: GET /
    if (method === 'GET' && segments.length === 0) {
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?><ListAllMyBucketsResult><Buckets>` +
        hostBuckets.map((b) => `<Bucket><Name>${b}</Name></Bucket>`).join('') +
        `</Buckets></ListAllMyBucketsResult>`;
      return new Response(xml, { status: 200, headers: { 'content-type': 'application/xml' } });
    }

    const bucket = segments[0];
    if (!hostBuckets.includes(bucket)) {
      return new Response('NoSuchBucket', { status: 404 });
    }

    // HeadBucket: HEAD /<bucket>
    if (method === 'HEAD' && segments.length === 1) {
      return new Response(null, { status: 200 });
    }

    const objectKey = segments.slice(1).join('/');
    const fullKey = `${parsed.host}/${bucket}/${objectKey}`;

    // Multipart upload init: POST ?uploads
    if (method === 'POST' && parsed.searchParams.has('uploads')) {
      uploadSeq += 1;
      const uploadId = `mpu_${uploadSeq}`;
      const metaHeaders: Record<string, string> = {};
      hdrs.forEach((v, k) => {
        if (k.startsWith('x-amz-meta-') || k === 'content-type') metaHeaders[k] = v;
      });
      multipartUploads.set(uploadId, { key: fullKey, headers: metaHeaders, parts: new Map() });
      return new Response(
        `<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`,
        { status: 200, headers: { 'content-type': 'application/xml' } }
      );
    }

    // Multipart upload part: PUT ?partNumber=N&uploadId=...
    if (method === 'PUT' && parsed.searchParams.has('uploadId') && parsed.searchParams.has('partNumber')) {
      const uploadId = parsed.searchParams.get('uploadId')!;
      const partNumber = Number(parsed.searchParams.get('partNumber'));
      const mpu = multipartUploads.get(uploadId);
      if (!mpu) return new Response('NoSuchUpload', { status: 404 });
      const bodyBytes = init?.body instanceof Uint8Array
        ? new Uint8Array(init.body)
        : new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer());
      mpu.parts.set(partNumber, bodyBytes);
      return new Response(null, { status: 200, headers: { etag: `"part-${partNumber}"` } });
    }

    // Multipart complete: POST ?uploadId=...
    if (method === 'POST' && parsed.searchParams.has('uploadId')) {
      const uploadId = parsed.searchParams.get('uploadId')!;
      const mpu = multipartUploads.get(uploadId);
      if (!mpu) return new Response('NoSuchUpload', { status: 404 });
      const ordered = Array.from(mpu.parts.entries()).sort((a, b) => a[0] - b[0]);
      const totalLen = ordered.reduce((sum, [, b]) => sum + b.byteLength, 0);
      const merged = new Uint8Array(totalLen);
      let offset = 0;
      for (const [, chunk] of ordered) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const etag = `"mpu-${ordered.length}"`;
      objects.set(mpu.key, { body: merged, headers: mpu.headers, etag });
      multipartUploads.delete(uploadId);
      return new Response(`<CompleteMultipartUploadResult><ETag>${etag}</ETag></CompleteMultipartUploadResult>`, {
        status: 200,
        headers: { 'content-type': 'application/xml', etag },
      });
    }

    // Multipart abort: DELETE ?uploadId=...
    if (method === 'DELETE' && parsed.searchParams.has('uploadId')) {
      multipartUploads.delete(parsed.searchParams.get('uploadId')!);
      return new Response(null, { status: 204 });
    }

    // Standard PutObject
    if (method === 'PUT') {
      if (config.failPutCount?.[parsed.host] && config.failPutCount[parsed.host] > 0) {
        config.failPutCount[parsed.host] -= 1;
        return new Response('Transient 503', { status: 503 });
      }
      const bodyBytes = init?.body instanceof Uint8Array
        ? new Uint8Array(init.body)
        : new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer());
      const metaHeaders: Record<string, string> = {};
      hdrs.forEach((v, k) => {
        if (k.startsWith('x-amz-meta-') || k === 'content-type') metaHeaders[k] = v;
      });
      const etag = `"etag-${bodyBytes.byteLength}"`;
      objects.set(fullKey, { body: bodyBytes, headers: metaHeaders, etag });
      return new Response(null, { status: 200, headers: { etag } });
    }

    // HeadObject
    if (method === 'HEAD') {
      const entry = objects.get(fullKey);
      if (!entry) return new Response(null, { status: 404 });
      return new Response(null, {
        status: 200,
        headers: {
          ...entry.headers,
          'content-length': String(entry.body.byteLength),
          etag: entry.etag,
        },
      });
    }

    // GetObject
    if (method === 'GET') {
      const entry = objects.get(fullKey);
      if (!entry) return new Response('NoSuchKey', { status: 404 });
      return new Response(new Uint8Array(entry.body) as unknown as BodyInit, {
        status: 200,
        headers: {
          ...entry.headers,
          'content-length': String(entry.body.byteLength),
          etag: entry.etag,
        },
      });
    }

    // DeleteObject
    if (method === 'DELETE') {
      const existed = objects.delete(fullKey);
      return new Response(null, { status: existed ? 204 : 404 });
    }

    return new Response('Method Not Allowed', { status: 405 });
  };

  return { mockFetch, objects, requests, multipartUploads };
}

function buildMultiMirrorEnv() {
  return {
    BACKBLAZE_B2_KEY_ID_TODADJP: 'b2-key-id-todadjp',
    BACKBLAZE_B2_APPLICATION_KEY_TODADJP: 'b2-app-key-secret-todadjp',
    BACKBLAZE_B2_REGION_TODADJP: 'eu-central-003',
    CLOUDFLARE_API_TOKEN_BLUEPRINT_NINJASTUDIOS: 'cf-api-token-blueprint',
    CLOUDFLARE_ACCOUNT_ID_BLUEPRINT_NINJASTUDIOS: '3ced7a0e0996deafca4c82c62d10a1ea',
    CLOUDFLARE_R2_ACCESS_KEY_ID_BLUEPRINT_NINJASTUDIOS: 'r2-ak-blueprint',
    CLOUDFLARE_R2_SECRET_ACCESS_KEY_BLUEPRINT_NINJASTUDIOS: 'r2-sk-blueprint',
    TIGRIS_ACCESS_KEY_ID_TODADJP: 'tigris-ak-todadjp',
    TIGRIS_SECRET_ACCESS_KEY_TODADJP: 'tigris-sk-todadjp',
    SUPABASE_TOKEN_TODADJP: 'sbp-token-todadjp',
    NEON_TOKEN_TODADJP: 'neon-token-todadjp',
    HYDRA_DB_BACKUP_ENCRYPTION_KEY: 'test-vault-db-encryption-master-key',
  };
}

// ============================================================================
// Acceptance Test A, B, C, E, H: Full Multi-Mirror Onboarding, Lifecycle & Backfill
// ============================================================================
test('Acceptance Tests A, B, C, E, H: Auto-onboard Backblaze B2 (Primary), Cloudflare R2 BLUEPRINT_NINJASTUDIOS (Mirror 1), Tigris (Mirror 2), backfill, and full object lifecycle', async () => {
  const env = buildMultiMirrorEnv();
  const mock = createMockProviderHttp({
    b2Buckets: ['atax-b2-primary'],
    r2Buckets: ['blueprint-r2-mirror'],
    tigrisBuckets: ['atax-tigris-mirror2'],
  });

  const bucketAdapter = new LiveS3CompatibleHydraAdapter({
    env,
    fetchImpl: mock.mockFetch,
    multipartThresholdBytes: 1024, // Exercise multipart upload on payloads >= 1 KiB
    multipartChunkBytes: 512,
  });
  const adapters = createProductionHydraAdapterRegistry({
    env,
    fetchImpl: mock.mockFetch,
    bucketAdapter,
  });
  const service = new HydraService({
    store: new InMemoryHydraStore(),
    adapters,
    env,
    productionMode: true,
  });

  // TEST A: Connect Backblaze B2 -> auto-discovers bucket -> assigns Primary -> provisions shard
  const b2Res = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'backblaze_b2',
    accountAlias: 'TODADJP',
    idempotencyKey: 'evt-b2-add-1',
  });
  assert.equal(b2Res.event.status, 'completed');
  assert.equal(b2Res.shard?.laneKey, 'primary');
  assert.equal(b2Res.shard?.targetNamespace, 'atax-b2-primary');
  assert.equal(b2Res.shard?.onboardingStatus, 'auto_provisioned');

  // TEST H (Phase 1): Write an existing asset (including >1 KiB multipart payload) to Primary BEFORE mirrors exist
  const largePayload = enc.encode('A'.repeat(1600) + '-hydra-multipart-v1');
  const firstWrite = await service.writeAsset('atax-operator', {
    logicalPath: 'media/hero-video.bin',
    content: largePayload,
    mimeType: 'application/octet-stream',
  });
  assert.equal(firstWrite.asset.primaryShardId, b2Res.shard!.shardId);
  assert.equal(firstWrite.protected, false); // No mirror yet -> cannot claim protected!

  // TEST B: Connect existing Cloudflare R2 BLUEPRINT_NINJASTUDIOS -> discovers bucket -> assigns Mirror 1 -> auto-backfills existing asset
  const r2Res = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'cloudflare_r2',
    accountAlias: 'BLUEPRINT_NINJASTUDIOS',
    idempotencyKey: 'evt-r2-add-1',
  });
  assert.equal(r2Res.event.status, 'completed');
  assert.equal(r2Res.shard?.laneKey, 'mirror_1');
  assert.equal(r2Res.shard?.targetNamespace, 'blueprint-r2-mirror');
  assert.equal(r2Res.backfillSummary?.backfilled, 1);
  assert.equal(r2Res.backfillSummary?.verified, 1);

  // TEST C: Connect Tigris -> discovers bucket -> assigns Mirror 2 (separate independent lane, NOT inside Mirror 1) -> auto-backfills
  const tigrisRes = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'tigris',
    accountAlias: 'TODADJP',
    idempotencyKey: 'evt-tigris-add-1',
  });
  assert.equal(tigrisRes.event.status, 'completed');
  assert.equal(tigrisRes.shard?.laneKey, 'mirror_2');
  assert.equal(tigrisRes.shard?.targetNamespace, 'atax-tigris-mirror2');
  assert.equal(tigrisRes.backfillSummary?.backfilled, 1);
  assert.equal(tigrisRes.backfillSummary?.verified, 1);

  // Verify overview shows 3 separate lane tiles (primary, mirror_1, mirror_2) and 3 distinct failure domains
  const overview = await service.getOverview('atax-operator');
  assert.equal(overview.laneTiles?.length, 3);
  assert.deepEqual(overview.laneTiles?.map((l) => l.laneKey), ['primary', 'mirror_1', 'mirror_2']);
  assert.equal(overview.multiLaneDiversity?.diverse, true);
  assert.equal(overview.multiLaneDiversity?.distinctFailureDomains, 3);

  // Verify Mirror 3 can also be independently configured
  const mirror3 = await service.upsertLane('atax-operator', { laneKey: 'mirror_3', label: 'Mirror 3 (Archive)', required: false });
  assert.equal(mirror3.laneKey, 'mirror_3');

  // TEST E: Full Object Lifecycle (Create -> Read -> Edit -> Propagate across all 3 lanes -> Delete/Tombstone -> Restore)
  const v1Content = enc.encode('lifecycle-binary-v1');
  const created = await service.writeAsset('atax-operator', {
    logicalPath: 'archives/release.zip',
    content: v1Content,
    mimeType: 'application/zip',
  });
  assert.equal(created.protected, true);
  const placementsV1 = await service.listLanePlacements('atax-operator', { assetId: created.asset.assetId });
  assert.equal(placementsV1.filter((p) => p.placementState === 'aligned').length, 3);

  // Edit v2 -> propagates & verifies across Primary + Mirror 1 + Mirror 2
  const v2Content = enc.encode('lifecycle-binary-v2-updated');
  const edited = await service.writeAsset('atax-operator', {
    logicalPath: 'archives/release.zip',
    content: v2Content,
    mimeType: 'application/zip',
  });
  assert.equal(edited.protected, true);
  const readAfterEdit = await service.readAsset('atax-operator', { logicalPath: 'archives/release.zip' });
  assert.equal(Buffer.from(readAfterEdit.contentBase64, 'base64').toString('utf8'), 'lifecycle-binary-v2-updated');

  const placementsV2 = await service.listLanePlacements('atax-operator', { assetId: edited.asset.assetId });
  const expectedV2Sha = await sha256Hex(v2Content);
  for (const laneKey of ['primary', 'mirror_1', 'mirror_2']) {
    const p = placementsV2.find((x) => x.laneKey === laneKey);
    assert.ok(p, `Missing placement for lane ${laneKey}`);
    assert.equal(p.placementState, 'aligned');
    assert.equal(p.observedSha256, expectedV2Sha);
  }

  // Delete (tombstone) retains mirror copy -> Restore verifies checksum and recovers v2
  const delRes = await service.deleteAsset('atax-operator', edited.asset.assetId, { reason: 'accidental delete' });
  assert.equal(delRes.tombstone.mirrorDeleteStatus, 'retained');
  const restored = await service.restoreAsset('atax-operator', edited.asset.assetId);
  assert.equal(restored.restoredFrom, 'mirror');
  const readRestored = await service.readAsset('atax-operator', { logicalPath: 'archives/release.zip' });
  assert.equal(Buffer.from(readRestored.contentBase64, 'base64').toString('utf8'), 'lifecycle-binary-v2-updated');
});

// ============================================================================
// Acceptance Test D: Supabase -> Neon Database Backup, Encryption & Isolated Restore Verification
// ============================================================================
test('Acceptance Test D: Supabase -> Neon database backup uses encrypted snapshots, schema metadata, and independent isolated restore verification', async () => {
  const env = buildMultiMirrorEnv();
  const mock = createMockProviderHttp();
  const executedSql: Array<{ provider: string; sql: string }> = [];

  const dbAdapter = new LivePostgresBackupHydraAdapter({
    env,
    fetchImpl: mock.mockFetch,
    pgExecutor: {
      async query(shard, sql) {
        executedSql.push({ provider: shard.provider, sql });
        if (sql.includes('SELECT version()')) {
          return { rows: [{ engine_version: `PostgreSQL 16.4 (${shard.provider})`, db_name: shard.targetNamespace }] };
        }
        return { rows: [] };
      },
    },
  });

  const adapters = createProductionHydraAdapterRegistry({
    env,
    fetchImpl: mock.mockFetch,
    databaseAdapter: dbAdapter,
  });
  const service = new HydraService({
    store: new InMemoryHydraStore(),
    adapters,
    env,
    productionMode: true,
  });

  const supaRes = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'supabase',
    accountAlias: 'TODADJP',
    idempotencyKey: 'evt-supa-1',
  });
  assert.equal(supaRes.event.status, 'completed');
  assert.equal(supaRes.shard?.provider, 'supabase_db');
  assert.equal(supaRes.shard?.laneKey, 'primary');

  const neonRes = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'neon',
    accountAlias: 'TODADJP',
    idempotencyKey: 'evt-neon-1',
  });
  assert.equal(neonRes.event.status, 'completed');
  assert.equal(neonRes.shard?.provider, 'neon');
  assert.equal(neonRes.shard?.laneKey, 'mirror_1');

  const snapshotPayload = enc.encode(
    JSON.stringify({
      engineVersion: 'PostgreSQL 16.4 (Supabase)',
      schemaVersion: '20261221_v1',
      tables: {
        users: [{ id: 1, role: 'owner' }, { id: 2, role: 'member' }],
        orders: [{ id: 101, total: 4200 }],
      },
    })
  );

  const dbWrite = await service.writeAsset('atax-operator', {
    logicalPath: 'db/atax-substrate-snapshot.sql',
    content: snapshotPayload,
    mimeType: 'application/sql',
    structuredRecord: true,
  });
  assert.equal(dbWrite.protected, true);
  assert.equal(dbWrite.asset.primaryShardId, supaRes.shard!.shardId);
  assert.equal(dbWrite.asset.mirrorShardId, neonRes.shard!.shardId);

  // Verify encryption envelope metadata on Neon mirror
  const neonEnvelope = dbAdapter.getSnapshotEnvelope(neonRes.shard!.shardId, dbWrite.asset.mirrorObjectKey!);
  assert.ok(neonEnvelope);
  assert.equal(neonEnvelope.encrypted, true);
  assert.equal(neonEnvelope.algorithm, 'AES-256-GCM');
  assert.equal(neonEnvelope.tableCount, 2);
  assert.equal(neonEnvelope.rowCount, 3);
  assert.ok(neonEnvelope.schemaHash.length === 64);
  assert.ok(neonEnvelope.retainUntil);

  // Perform isolated restore and independent restore verification on Neon
  const restoreCheck = await dbAdapter.restoreSnapshotToIsolatedTarget(
    neonRes.shard!,
    dbWrite.asset.mirrorObjectKey!
  );
  assert.equal(restoreCheck.restored, true);
  assert.equal(restoreCheck.restoreVerified, true);
  assert.equal(restoreCheck.verifiedTables, 2);
  assert.equal(restoreCheck.verifiedRows, 3);
  assert.match(restoreCheck.isolatedSchema, /^hydra_restore_verify_/);
  assert.ok(executedSql.some((q) => q.provider === 'neon' && q.sql.includes('CREATE SCHEMA IF NOT EXISTS')));
});

// ============================================================================
// Acceptance Test F: Duplicate Event Idempotency
// ============================================================================
test('Acceptance Test F: Repeated onboarding and reconciliation events never create duplicate shards', async () => {
  const env = buildMultiMirrorEnv();
  const mock = createMockProviderHttp({ b2Buckets: ['atax-b2-primary'] });
  const service = new HydraService({
    store: new InMemoryHydraStore(),
    adapters: createProductionHydraAdapterRegistry({ env, fetchImpl: mock.mockFetch }),
    env,
    productionMode: true,
  });

  const r1 = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'backblaze_b2',
    accountAlias: 'TODADJP',
    idempotencyKey: 'dup-evt-1',
  });
  const r2 = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'backblaze_b2',
    accountAlias: 'TODADJP',
    idempotencyKey: 'dup-evt-1',
  });
  const r3 = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_updated',
    provider: 'backblaze_b2',
    accountAlias: 'TODADJP',
    idempotencyKey: 'dup-evt-2',
  });

  assert.equal(r1.deduplicated, false);
  assert.equal(r2.deduplicated, true);
  assert.equal(r1.shard?.shardId, r2.shard?.shardId);
  assert.equal(r1.shard?.shardId, r3.shard?.shardId);

  const { drive } = await service.ensureDrive('atax-operator');
  const shards = await service.store.listShards(drive.driveId);
  assert.equal(shards.length, 1);
});

// ============================================================================
// Acceptance Test G: Provider Failure Simulations, Unsupported Adapters & Last-Verified-Backup Guard
// ============================================================================
test('Acceptance Test G: Provider failures, unsupported adapters, failure-domain conflicts, and last-verified-backup guard', async () => {
  const env = buildMultiMirrorEnv();
  const mock = createMockProviderHttp({
    b2Buckets: ['atax-b2-primary'],
    r2Buckets: [], // Missing bucket!
    tigrisBuckets: ['tigris-1', 'tigris-2'], // Multiple buckets -> awaiting_selection
  });
  const service = new HydraService({
    store: new InMemoryHydraStore(),
    adapters: createProductionHydraAdapterRegistry({ env, fetchImpl: mock.mockFetch }),
    env,
    productionMode: true,
  });

  // 1. Unsupported adapter -> blocked with unsupported_adapter (never silently InMemory)
  const unsup = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'firebase_storage',
    accountAlias: 'FIREBASE_1',
    idempotencyKey: 'fail-unsup',
  });
  assert.equal(unsup.event.status, 'blocked');
  assert.equal(unsup.event.reasonCode, 'unsupported_adapter');
  assert.equal(unsup.shard, null);

  // 2. Invalid credentials -> blocked with invalid_credentials
  const badCreds = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'backblaze_b2',
    accountAlias: 'UNKNOWN_ALIAS',
    idempotencyKey: 'fail-creds',
  });
  assert.equal(badCreds.event.status, 'blocked');
  assert.equal(badCreds.event.reasonCode, 'invalid_credentials');

  // 3. Missing bucket -> blocked with missing_resource
  const missingRes = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'cloudflare_r2',
    accountAlias: 'BLUEPRINT_NINJASTUDIOS',
    idempotencyKey: 'fail-missing',
  });
  assert.equal(missingRes.event.status, 'blocked');
  assert.equal(missingRes.event.reasonCode, 'missing_resource');

  // 4. Multiple buckets discovered -> awaiting_selection with discovered choices exposed
  const multiChoice = await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'tigris',
    accountAlias: 'TODADJP',
    idempotencyKey: 'multi-choice',
  });
  assert.equal(multiChoice.event.status, 'awaiting_selection');
  assert.equal(multiChoice.event.reasonCode, 'awaiting_resource_selection');
  assert.equal(multiChoice.event.discoveredResources.length, 2);

  // 5. Same provider family across Primary and Mirror 1 is rejected (failure_domain_conflict)
  await service.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'backblaze_b2',
    accountAlias: 'TODADJP',
    idempotencyKey: 'b2-prim',
  });
  const envWithSecondB2 = {
    ...env,
    BACKBLAZE_B2_KEY_ID_SECOND: 'b2-key-2',
    BACKBLAZE_B2_APPLICATION_KEY_SECOND: 'b2-app-2',
  };
  const service2 = new HydraService({
    store: service.store,
    multiLaneStore: service.onboarding.store,
    adapters: createProductionHydraAdapterRegistry({ env: envWithSecondB2, fetchImpl: mock.mockFetch }),
    env: envWithSecondB2,
    productionMode: true,
  });
  const fdConflict = await service2.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_added',
    provider: 'backblaze_b2',
    accountAlias: 'SECOND',
    preferredLaneKey: 'mirror_1',
    idempotencyKey: 'b2-second-conflict',
  });
  assert.equal(fdConflict.event.status, 'blocked');
  assert.equal(fdConflict.event.reasonCode, 'failure_domain_conflict');

  // 6. Account revocation disables shard without deleting last verified copy
  const rev = await service2.handleAccountLifecycleEvent('atax-operator', {
    eventType: 'account_revoked',
    provider: 'backblaze_b2',
    accountAlias: 'TODADJP',
    idempotencyKey: 'b2-revoke',
  });
  assert.equal(rev.event.status, 'completed');
  assert.equal(rev.shard?.enabled, false);
  assert.equal(rev.shard?.onboardingStatus, 'revoked');
});

// ============================================================================
// Production Registry Guard, Migration SQL RLS, Stale Schedule Repair & Workflow Node
// ============================================================================
test('Production registry never uses InMemoryHydraShardAdapter, migration enforces RLS with zero raw secrets, stale schedule repairs, and hydra_drive node supports new ops', async () => {
  const reg = createProductionHydraAdapterRegistry({ env: {} });
  assert.equal(reg.git instanceof InMemoryHydraShardAdapter, false);
  assert.equal(reg.bucket instanceof InMemoryHydraShardAdapter, false);
  assert.equal(reg.database instanceof InMemoryHydraShardAdapter, false);
  assert.equal(reg.physical instanceof InMemoryHydraShardAdapter, false);
  assert.ok(reg.bucket instanceof LiveS3CompatibleHydraAdapter);
  assert.ok(reg.database instanceof LivePostgresBackupHydraAdapter);
  assert.ok(reg.physical instanceof LiveRemoteVolumeHydraAdapter);

  // Verify SigV4 produces canonical AWS4-HMAC-SHA256 authorization header
  const signed = await signAwsV4Request({
    method: 'PUT',
    url: 'https://s3.eu-central-003.backblazeb2.com/my-bucket/test.bin',
    region: 'eu-central-003',
    accessKeyId: 'AKIAEXAMPLE',
    secretAccessKey: 'SECRETEXAMPLE',
    body: enc.encode('hello'),
  });
  assert.match(signed.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/\d{8}\/eu-central-003\/s3\/aws4_request/);

  // Verify new SQL migration enables RLS on all 4 new tables and has zero raw secret columns
  const sqlPath = path.resolve('supabase/migrations/20261221120000_hydra_multi_mirror_lanes_and_onboarding.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  for (const tbl of ['hydra_lanes', 'hydra_routing_policies', 'hydra_asset_lane_placements', 'hydra_onboarding_events']) {
    assert.ok(sql.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY;`), `Missing RLS on ${tbl}`);
  }
  assert.equal(/\b(access_token|secret_key|password|private_key)\b/i.test(sql), false, 'Migration must never contain raw secret columns');

  // Verify stale next_sync_at detection & repair
  const now = new Date('2026-12-21T10:00:00.000Z');
  const svc = new HydraService({
    store: new InMemoryHydraStore(),
    now: () => now,
  });
  const { drive } = await svc.ensureDrive('atax-operator');
  await svc.store.saveDrive({
    ...drive,
    syncScheduleMode: 'daily',
    syncIntervalMinutes: 1440,
    lastSyncAt: '2026-12-19T17:16:26.172Z',
    nextSyncAt: '2026-12-19T07:16:54.154Z', // Stale (earlier than lastSyncAt, matching production finding)
  });
  const ov = await svc.getOverview('atax-operator');
  assert.equal(ov.scheduleHealth?.stale, true);

  // Verify existing hydra_drive workflow node accepts all new safe operations without new node types
  for (const op of ['preview_onboarding', 'reconcile_accounts', 'backfill', 'rebalance', 'verify', 'lane_health']) {
    const val = validateHydraWorkflowNode({ id: `node-${op}`, operation: op });
    assert.equal(val.valid, true, `hydra_drive operation ${op} should be valid: ${val.errors.join(', ')}`);
  }
});

test('Production hardening: SupabaseHydraMultiLaneStore CRUD, auto-wiring on SupabaseHydraStore, and honest shard health guard', async () => {
  const requests: Array<{ url: string; method: string; body?: any }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method, body });

    if (url.includes('/rest/v1/hydra_lanes')) {
      return new Response(JSON.stringify(method === 'POST' ? [body] : [
        {
          lane_id: 'hlane_d1_mirror_1',
          drive_id: 'd1',
          owner_subject: 'owner-1',
          lane_key: 'mirror_1',
          lane_role: 'mirror',
          lane_index: 1,
          label: 'Mirror 1',
          required: true,
          enabled: true,
          min_verified_copies: 1,
          failure_domain_policy: { requireProviderIndependence: true, requireDistinctWorker: true },
          health_status: 'healthy',
          last_verified_at: null,
          metadata: {},
          created_at: '2026-12-21T00:00:00Z',
          updated_at: '2026-12-21T00:00:00Z',
        },
      ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('/rest/v1/hydra_routing_policies')) {
      return new Response(JSON.stringify(method === 'POST' ? [body] : []), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('/rest/v1/hydra_asset_lane_placements')) {
      return new Response(JSON.stringify(method === 'POST' ? [body] : []), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('/rest/v1/hydra_onboarding_events')) {
      return new Response(JSON.stringify(method === 'POST' ? [body] : []), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('/rest/v1/hydra_shards')) {
      return new Response(JSON.stringify([
        {
          shard_id: 'hshd_unbound_r2',
          drive_id: 'd1',
          layout_id: 'hlay_m1',
          owner_subject: 'owner-1',
          role: 'mirror',
          category: 'bucket',
          provider: 'cloudflare_r2',
          provider_family: 'cloudflare',
          account_alias: 'TYPO_ALIAS',
          provider_account_id: null,
          credential_ref: null,
          worker_id: null,
          target_namespace: 'hydrive-bucket',
          base_path: '',
          enabled: true,
          writable: true,
          health_status: 'healthy',
          capacity_status: 'unknown',
          priority: 100,
          lane_key: 'mirror_1',
          metadata: {},
          created_at: '2026-12-21T00:00:00Z',
          updated_at: '2026-12-21T00:00:00Z',
        },
      ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const supaStore = new SupabaseHydraStore('https://example.supabase.co', 'svc-key', fakeFetch);
  const service = new HydraService({ store: supaStore, productionMode: true });
  assert.ok(service.onboarding.store instanceof SupabaseHydraMultiLaneStore, 'HydraService must wire SupabaseHydraMultiLaneStore when backed by SupabaseHydraStore');

  const lanes = await service.onboarding.store.listLanes('d1');
  assert.equal(lanes.length, 1);
  assert.equal(lanes[0].laneKey, 'mirror_1');

  await service.onboarding.store.saveLanePlacement({
    placementId: 'hplc_a1_mirror_1',
    driveId: 'd1',
    assetId: 'a1',
    ownerSubject: 'owner-1',
    laneKey: 'mirror_1',
    desiredShardId: 's1',
    observedShardId: 's1',
    observedObjectKey: 'obj/a1',
    observedSha256: 'abc',
    observedSizeBytes: 12,
    verifiedAt: '2026-12-21T00:00:00Z',
    placementState: 'aligned',
    migrationTargetShardId: null,
    migrationTargetObjectKey: null,
    retryCount: 0,
    lastErrorCode: null,
    lastErrorMessage: null,
    nextRetryAt: null,
    checkpoint: {},
    createdAt: '2026-12-21T00:00:00Z',
    updatedAt: '2026-12-21T00:00:00Z',
  });
  assert.ok(requests.some((r) => r.url.includes('/rest/v1/hydra_asset_lane_placements') && r.method === 'POST'));

  const shards = await supaStore.listShards('d1');
  assert.equal(shards.length, 1);
  assert.equal(shards[0].healthStatus, 'degraded', 'Unbound cloud shard must never report healthy');

  const hydraToolsSrc = fs.readFileSync(path.join(process.cwd(), 'tools/atax-mcp/elements/hydra-tools.mjs'), 'utf8');
  assert.ok(!hydraToolsSrc.includes("const status = assetsFailed === 0 ? 'completed' : 'degraded';"));
  assert.ok(hydraToolsSrc.includes("'completed_with_warnings'"));
});
