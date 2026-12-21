/**
 * Hydra Account-Wide Inventory, Canonical Logical Hierarchy, Cross-Class Intra-Drive Backup,
 * Honest Two-Plane Health, and Durable Bounded Scheduler Test Suite.
 *
 * NOTE ON VERIFICATION SCOPE:
 *   All tests in this file run against simulated / disposable in-memory stores and
 *   provider enumerators (zero production data is mutated). Live provider verification
 *   must be tracked separately from these automated simulated-adapter tests.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertIntraDriveCrossClassCompatibility,
  buildIntraDriveBackupManifest,
  buildIntraDriveDestinationMapping,
  buildManagedHydriveBucketName,
  classifyProviderInventoryFailure,
  evaluateDefaultIntraDriveEligibility,
  evaluateTwoPlaneDriveHealth,
  isGeneratedBackupPath,
  isIntraDriveClassCompatible,
  normalizeDeterministicLogicalPath,
  sanitizeHydraPathSegment,
} from '../../../shared/elements/hydra/inventory-intra-drive-contract.mjs';
import {
  HydraService,
  InMemoryHydraStore,
} from './service.ts';
import {
  InMemoryHydraInventoryStore,
  type HydraAccountInventoryEnumerator,
  type HydraEnumeratedAccountResource,
  type HydraEnumeratedResourceObject,
} from './inventory.ts';
import { createHydraAdapterRegistry } from './adapters.ts';
import { createHydraRouteRuntime, dispatchHydraRequest } from './routes.ts';

function createSimulatedEnumerator(initial: {
  buckets?: Record<string, HydraEnumeratedAccountResource[]>;
  objects?: Record<string, HydraEnumeratedResourceObject[]>;
  repos?: Record<string, HydraEnumeratedAccountResource[]>;
  failWith?: { statusCode: number; code: string; message: string } | null;
  expireCursorOnce?: boolean;
}) {
  const bucketsByAcct = new Map<string, HydraEnumeratedAccountResource[]>(
    Object.entries(initial.buckets || {})
  );
  const objectsByBucket = new Map<string, HydraEnumeratedResourceObject[]>(
    Object.entries(initial.objects || {})
  );
  const reposByAcct = new Map<string, HydraEnumeratedAccountResource[]>(
    Object.entries(initial.repos || {})
  );
  let failWith = initial.failWith || null;
  let expireCursorOnce = Boolean(initial.expireCursorOnce);
  let provisionedCount = 0;

  const enumerator: HydraAccountInventoryEnumerator = {
    async listAccountResourcesPage({ provider, accountAlias, cursorToken, pageSize }) {
      if (failWith) {
        const err: any = new Error(failWith.message);
        err.statusCode = failWith.statusCode;
        err.code = failWith.code;
        throw err;
      }
      const key = `${provider}:${accountAlias}`;
      const list =
        provider === 'github'
          ? reposByAcct.get(key) || []
          : bucketsByAcct.get(key) || [];
      const offset = cursorToken ? Number(cursorToken.replace('offset:', '')) : 0;
      const slice = list.slice(offset, offset + pageSize);
      const nextOffset = offset + slice.length;
      return {
        items: slice,
        nextCursorToken: nextOffset < list.length ? `offset:${nextOffset}` : null,
        totalHint: list.length,
      };
    },
    async listResourceObjectsPage({ resource, cursorToken, pageSize }) {
      if (failWith) {
        const err: any = new Error(failWith.message);
        err.statusCode = failWith.statusCode;
        err.code = failWith.code;
        throw err;
      }
      if (expireCursorOnce && cursorToken !== null) {
        expireCursorOnce = false;
        const err: any = new Error('Cursor expired during paginated scan');
        err.statusCode = 400;
        err.code = 'CURSOR_EXPIRED';
        throw err;
      }
      const list = objectsByBucket.get(resource.providerResourceId) || [];
      const offset = cursorToken ? Number(cursorToken.replace('obj:', '')) : 0;
      const slice = list.slice(offset, offset + pageSize);
      const nextOffset = offset + slice.length;
      return {
        items: slice,
        nextCursorToken: nextOffset < list.length ? `obj:${nextOffset}` : null,
        totalHint: list.length,
      };
    },
    async provisionManagedBucket({ provider, accountAlias, bucketName }) {
      provisionedCount += 1;
      const key = `${provider}:${accountAlias}`;
      const list = bucketsByAcct.get(key) || [];
      const existing = list.find((b) => b.targetNamespace === bucketName);
      if (existing) return existing;
      const created: HydraEnumeratedAccountResource = {
        providerResourceId: `b2_managed_${bucketName}`,
        resourceKind: 'bucket',
        resourceName: bucketName,
        targetNamespace: bucketName,
        region: 'us-west-004',
        managedByHydrive: true,
        metadata: { provisionedByHydrive: true },
      };
      bucketsByAcct.set(key, [...list, created]);
      return created;
    },
  };

  return {
    enumerator,
    setBuckets: (key: string, items: HydraEnumeratedAccountResource[]) => bucketsByAcct.set(key, items),
    setObjects: (bucketId: string, items: HydraEnumeratedResourceObject[]) => objectsByBucket.set(bucketId, items),
    setFailWith: (err: { statusCode: number; code: string; message: string } | null) => {
      failWith = err;
    },
    getProvisionedCount: () => provisionedCount,
  };
}

function createTestService(options: {
  enumerator?: HydraAccountInventoryEnumerator;
  nowRef?: { current: Date };
} = {}) {
  const nowRef = options.nowRef || { current: new Date('2026-12-21T10:00:00.000Z') };
  const store = new InMemoryHydraStore();
  const inventoryStore = new InMemoryHydraInventoryStore();
  const adapters = createHydraAdapterRegistry();
  const service = new HydraService({
    store,
    inventoryStore,
    inventoryEnumerator: options.enumerator,
    adapters,
    now: () => nowRef.current,
  });
  return { service, store, inventoryStore, adapters, nowRef };
}

test('1. Account-wide Backblaze multi-bucket discovery & pagination persists every bucket independently', async () => {
  const sim = createSimulatedEnumerator({
    buckets: {
      'backblaze_b2:B2_MAIN': [
        { providerResourceId: 'b2_id_1', resourceKind: 'bucket', resourceName: 'media-archive', targetNamespace: 'media-archive', region: 'us-west-004' },
        { providerResourceId: 'b2_id_2', resourceKind: 'bucket', resourceName: 'client-assets', targetNamespace: 'client-assets', region: 'us-west-004' },
        { providerResourceId: 'b2_id_3', resourceKind: 'bucket', resourceName: 'hydrive-default', targetNamespace: 'hydrive-default', region: 'us-west-004' },
      ],
    },
  });
  const { service } = createTestService({ enumerator: sim.enumerator });
  const { drive } = await service.ensureDrive('user-1');

  const res = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-1',
    provider: 'backblaze_b2',
    accountAlias: 'B2_MAIN',
    pageSize: 2,
  });

  assert.equal(res.completed, true);
  assert.equal(res.pagesScanned, 2);
  assert.equal(res.discoveredCount, 3);
  assert.equal(res.providerTotalHint, 3);
  assert.equal(res.provisionedManagedBucket, null);
  assert.equal(res.resources.length, 3);
  assert.deepEqual(
    res.resources.map((r) => r.resourceName).sort(),
    ['client-assets', 'hydrive-default', 'media-archive']
  );
});

test('2. Empty Backblaze account provisions deterministic managed bucket once (idempotent, no duplicates)', async () => {
  const sim = createSimulatedEnumerator({ buckets: { 'backblaze_b2:B2_EMPTY': [] } });
  const { service } = createTestService({ enumerator: sim.enumerator });
  const { drive } = await service.ensureDrive('user-2');

  const first = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-2',
    provider: 'backblaze_b2',
    accountAlias: 'B2_EMPTY',
  });
  assert.ok(first.provisionedManagedBucket);
  assert.equal(first.provisionedManagedBucket.managedByHydrive, true);
  assert.equal(
    first.provisionedManagedBucket.targetNamespace,
    buildManagedHydriveBucketName('backblaze_b2', 'B2_EMPTY', drive.driveId)
  );
  assert.equal(sim.getProvisionedCount(), 1);

  // Repeated onboarding creates zero duplicates
  const second = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-2',
    provider: 'backblaze_b2',
    accountAlias: 'B2_EMPTY',
  });
  assert.equal(second.provisionedManagedBucket, null);
  assert.equal(second.resources.length, 1);
  assert.equal(sim.getProvisionedCount(), 1);
});

test('3. Newly created bucket added later is automatically discovered without touching existing buckets', async () => {
  const sim = createSimulatedEnumerator({
    buckets: {
      'backblaze_b2:B2_GROW': [
        { providerResourceId: 'b2_1', resourceKind: 'bucket', resourceName: 'initial-bucket', targetNamespace: 'initial-bucket' },
      ],
    },
  });
  const { service } = createTestService({ enumerator: sim.enumerator });
  const { drive } = await service.ensureDrive('user-3');

  const r1 = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-3',
    provider: 'backblaze_b2',
    accountAlias: 'B2_GROW',
  });
  assert.equal(r1.resources.length, 1);

  sim.setBuckets('backblaze_b2:B2_GROW', [
    { providerResourceId: 'b2_1', resourceKind: 'bucket', resourceName: 'initial-bucket', targetNamespace: 'initial-bucket' },
    { providerResourceId: 'b2_2', resourceKind: 'bucket', resourceName: 'new-video-bucket', targetNamespace: 'new-video-bucket' },
  ]);

  const r2 = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-3',
    provider: 'backblaze_b2',
    accountAlias: 'B2_GROW',
  });
  assert.equal(r2.newResources, 1);
  assert.equal(r2.resources.length, 2);
});

test('4. Bucket rename, repeatable-confirmation tombstone, and auth/rate-limit errors are never conflated', async () => {
  const sim = createSimulatedEnumerator({
    buckets: {
      'backblaze_b2:B2_STATE': [
        { providerResourceId: 'b2_keep', resourceKind: 'bucket', resourceName: 'old-name', targetNamespace: 'old-name' },
        { providerResourceId: 'b2_drop', resourceKind: 'bucket', resourceName: 'to-remove', targetNamespace: 'to-remove' },
      ],
    },
  });
  const { service } = createTestService({ enumerator: sim.enumerator });
  const { drive } = await service.ensureDrive('user-4');

  await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-4',
    provider: 'backblaze_b2',
    accountAlias: 'B2_STATE',
  });

  // Auth error must mark auth_error and NEVER tombstone
  sim.setFailWith({ statusCode: 401, code: 'UNAUTHORIZED', message: 'Invalid Backblaze key' });
  const authRes = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-4',
    provider: 'backblaze_b2',
    accountAlias: 'B2_STATE',
  });
  assert.equal(authRes.errorCode, 'AUTH_ERROR');
  assert.equal(authRes.tombstonedResources, 0);
  assert.ok(authRes.resources.every((r) => r.status === 'auth_error'));

  // Rate limit must mark rate_limited and NEVER tombstone
  sim.setFailWith({ statusCode: 429, code: 'RATE_LIMIT', message: 'Too many requests' });
  const rateRes = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-4',
    provider: 'backblaze_b2',
    accountAlias: 'B2_STATE',
  });
  assert.equal(rateRes.errorCode, 'RATE_LIMITED');
  assert.ok(rateRes.resources.every((r) => r.status === 'rate_limited'));

  // Clear error: rename b2_keep, omit b2_drop once -> missing_unconfirmed (NOT tombstoned yet)
  sim.setFailWith(null);
  sim.setBuckets('backblaze_b2:B2_STATE', [
    { providerResourceId: 'b2_keep', resourceKind: 'bucket', resourceName: 'renamed-bucket', targetNamespace: 'renamed-bucket' },
  ]);
  const scan1 = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-4',
    provider: 'backblaze_b2',
    accountAlias: 'B2_STATE',
  });
  assert.equal(scan1.renamedResources, 1);
  assert.equal(scan1.tombstonedResources, 0);
  assert.equal(scan1.resources.find((r) => r.providerResourceId === 'b2_keep')?.status, 'renamed');
  assert.equal(scan1.resources.find((r) => r.providerResourceId === 'b2_drop')?.status, 'missing_unconfirmed');

  // Second consecutive missing scan -> confirmed tombstone
  const scan2 = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-4',
    provider: 'backblaze_b2',
    accountAlias: 'B2_STATE',
  });
  assert.equal(scan2.tombstonedResources, 1);
  assert.equal(scan2.resources.find((r) => r.providerResourceId === 'b2_drop')?.status, 'tombstoned');

  // Direct failure classifier sanity checks
  assert.equal(classifyProviderInventoryFailure(403, 'FORBIDDEN', 'Access Denied').resourceStatus, 'inaccessible');
  assert.equal(classifyProviderInventoryFailure(503, '', 'Service unavailable').isDeletionSignal, false);
});

test('5. Paginated bucket object & folder-prefix inventory resumes cursors and recovers from expired cursors', async () => {
  const sim = createSimulatedEnumerator({
    buckets: {
      'backblaze_b2:B2_OBJ': [
        { providerResourceId: 'b2_media', resourceKind: 'bucket', resourceName: 'studio-media', targetNamespace: 'studio-media' },
      ],
    },
    objects: {
      b2_media: [
        { key: 'projects/alpha/design.png', sizeBytes: 1024, mimeType: 'image/png' },
        { key: 'projects/alpha/spec.pdf', sizeBytes: 2048, mimeType: 'application/pdf' },
        { key: 'projects/beta/notes.txt', sizeBytes: 256, mimeType: 'text/plain' },
        { key: '_hydrive_intra_backup/git/acct/repo-12345678/manifest.json', sizeBytes: 512, mimeType: 'application/json' },
      ],
    },
    expireCursorOnce: true,
  });
  const { service, store } = createTestService({ enumerator: sim.enumerator });
  const { drive } = await service.ensureDrive('user-5');

  const disc = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-5',
    provider: 'backblaze_b2',
    accountAlias: 'B2_OBJ',
  });
  const bucketRes = disc.resources[0];

  const scan = await service.inventory.scanResourceContents({
    driveId: drive.driveId,
    ownerSubject: 'user-5',
    resource: bucketRes,
    pageSize: 2,
    maxPages: 10,
  });

  assert.equal(scan.completed, true);
  assert.equal(scan.cursorExpiredRecovered, true);
  assert.equal(scan.providerTotalHint, 4);
  assert.equal(scan.excludedBackupCopies, 1);

  const assets = await store.listAssets(drive.driveId);
  const designFile = assets.find((a) => a.filename === 'design.png');
  assert.ok(designFile);
  assert.ok((designFile.metadata as any).parentAssetId, 'File must have an explicit parent folder asset ID');
  const backupCopy = assets.find((a) => a.filename === 'manifest.json');
  assert.ok(backupCopy);
  assert.equal((backupCopy.metadata as any).isBackupCopy, true);
});

test('6. GitHub account-wide repository discovery reconciles pagination totals and sets default intra-drive eligibility', async () => {
  const sim = createSimulatedEnumerator({
    repos: {
      'github:DINILMUSICK': [
        { providerResourceId: 'gh_1', resourceKind: 'repository', resourceName: 'ATAX', targetNamespace: 'dinilmusick/ATAX', metadata: { headSha: 'abc123' } },
        { providerResourceId: 'gh_2', resourceKind: 'repository', resourceName: 'Hela', targetNamespace: 'dinilmusick/Hela', metadata: { headSha: 'def456' } },
        { providerResourceId: 'gh_3', resourceKind: 'repository', resourceName: 'Skipo', targetNamespace: 'dinilmusick/Skipo', metadata: { headSha: 'ghi789' } },
      ],
    },
  });
  const { service, store } = createTestService({ enumerator: sim.enumerator });
  const { drive } = await service.ensureDrive('user-6');

  const disc = await service.inventory.discoverAccountResources({
    driveId: drive.driveId,
    ownerSubject: 'user-6',
    provider: 'github',
    accountAlias: 'DINILMUSICK',
    pageSize: 2,
  });

  assert.equal(disc.completed, true);
  assert.equal(disc.discoveredCount, 3);
  assert.equal(disc.providerTotalHint, 3);

  const assets = await store.listAssets(drive.driveId);
  assert.equal(assets.length, 3);
  for (const repo of assets) {
    assert.equal((repo.metadata as any).assetKind, 'repository');
    assert.equal((repo.metadata as any).intraDriveEligible, true);
  }
});

test('7 & 8. Deterministic collision-safe, traversal-safe path normalization and destination mapping', () => {
  assert.ok(!sanitizeHydraPathSegment('../etc/passwd').includes('..'));
  assert.notEqual(
    sanitizeHydraPathSegment('my repo!'),
    sanitizeHydraPathSegment('my repo?')
  );
  assert.equal(
    normalizeDeterministicLogicalPath('/folder/../secret/file.txt').includes('..'),
    false
  );

  const mapA = buildIntraDriveDestinationMapping({
    sourceClass: 'git',
    targetClass: 'bucket',
    accountAlias: 'DINILMUSICK',
    logicalAssetId: 'asset_1',
    assetName: 'ATAX',
  });
  const mapB = buildIntraDriveDestinationMapping({
    sourceClass: 'git',
    targetClass: 'bucket',
    accountAlias: 'DINILMUSICK',
    logicalAssetId: 'asset_1',
    assetName: 'ATAX',
  });
  assert.deepEqual(mapA, mapB);
  assert.equal(isGeneratedBackupPath(mapA.manifestObjectKey), true);
  assert.equal(isGeneratedBackupPath(mapA.payloadObjectKey), true);
});

test('9 & 10. Default eligibility & strict same-class intra-drive prohibition (Git->Git, bucket->bucket, DB->DB rejected)', async () => {
  assert.equal(isIntraDriveClassCompatible('git', 'git'), false);
  assert.equal(isIntraDriveClassCompatible('bucket', 'bucket'), false);
  assert.equal(isIntraDriveClassCompatible('database', 'database'), false);
  assert.equal(isIntraDriveClassCompatible('git', 'bucket'), true);
  assert.equal(isIntraDriveClassCompatible('database', 'git'), true);
  assert.equal(isIntraDriveClassCompatible('bucket', 'git'), true);

  assert.throws(
    () => assertIntraDriveCrossClassCompatibility('git', 'git'),
    (err: any) => err?.code === 'INTRA_DRIVE_SAME_CLASS_FORBIDDEN'
  );
  assert.throws(
    () => assertIntraDriveCrossClassCompatibility('bucket', 'bucket'),
    (err: any) => err?.code === 'INTRA_DRIVE_SAME_CLASS_FORBIDDEN'
  );
  assert.throws(
    () => assertIntraDriveCrossClassCompatibility('database', 'database'),
    (err: any) => err?.code === 'INTRA_DRIVE_SAME_CLASS_FORBIDDEN'
  );

  assert.equal(evaluateDefaultIntraDriveEligibility({ category: 'git', assetKind: 'repository' }).eligible, true);
  assert.equal(evaluateDefaultIntraDriveEligibility({ category: 'bucket', assetKind: 'file' }).eligible, false);
  assert.equal(evaluateDefaultIntraDriveEligibility({ category: 'database', assetKind: 'database_export' }).eligible, false);
  assert.equal(
    evaluateDefaultIntraDriveEligibility({ category: 'git', assetKind: 'repository', isBackupCopy: true }).eligible,
    false
  );
});

test('11. Missing compatible cross-class shard keeps policy pending_destination (never silently copies same-class)', async () => {
  const { service } = createTestService();
  const owner = 'user-11';
  await service.ensureDrive(owner);

  // Only Git shards exist in primary drive (two Git shards, zero bucket shards)
  await service.upsertShard(owner, {
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'GH_1',
    targetNamespace: 'org/repo-primary',
  });
  await service.upsertShard(owner, {
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'GH_2',
    targetNamespace: 'org/repo-other',
  });
  await service.upsertShard(owner, {
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'GL_MIRROR',
    targetNamespace: 'org/mirror-lane',
  });

  const written = await service.writeAsset(owner, {
    logicalPath: '/repos/core-repo',
    content: '{"files":["index.ts"]}',
    explicitCategory: 'git',
  });

  const outcome = await service.runIntraDriveBackup(owner, { assetId: written.asset.assetId });
  assert.equal((outcome as any).status, 'pending_destination');
  assert.equal((outcome as any).placement, null);

  // Attempting to force same-class target throws INTRA_DRIVE_SAME_CLASS_FORBIDDEN
  await assert.rejects(
    () =>
      service.setIntraDrivePolicy(owner, {
        assetId: written.asset.assetId,
        eligible: true,
        reason: 'Attempt forbidden same-class',
        targetShardClass: 'git',
      }),
    (err: any) => err?.code === 'INTRA_DRIVE_SAME_CLASS_FORBIDDEN'
  );
});

test('12, 13, 14, 15. Cross-class intra-drive backups (Git->Bucket, DB->Git, Bucket->Git), manifest verification, restore & anti-recursion', async () => {
  const { service } = createTestService();
  const owner = 'user-12';
  await service.ensureDrive(owner);

  // Set up primary shards across all three classes + mirror shards for inter-drive
  await service.upsertShard(owner, { role: 'primary', category: 'git', provider: 'github', accountAlias: 'GH_P', targetNamespace: 'org/primary-git' });
  await service.upsertShard(owner, { role: 'mirror', category: 'git', provider: 'gitlab', accountAlias: 'GL_M', targetNamespace: 'org/mirror-git' });
  await service.upsertShard(owner, { role: 'primary', category: 'bucket', provider: 'backblaze_b2', accountAlias: 'B2_P', targetNamespace: 'b2-primary' });
  await service.upsertShard(owner, { role: 'mirror', category: 'bucket', provider: 'cloudflare_r2', accountAlias: 'R2_M', targetNamespace: 'r2-mirror' });
  await service.upsertShard(owner, { role: 'primary', category: 'database', provider: 'supabase_db', accountAlias: 'SB_P', targetNamespace: 'public' });
  await service.upsertShard(owner, { role: 'mirror', category: 'database', provider: 'neon', accountAlias: 'NEON_M', targetNamespace: 'public' });

  // 12. GitHub repo -> Bucket folder (default eligible)
  const gitPayload = JSON.stringify({ repo: 'dinilmusick/ATAX', branch: 'main', commit: '111aaa' });
  const gitAsset = await service.writeAsset(owner, {
    logicalPath: '/repos/ATAX',
    content: gitPayload,
    explicitCategory: 'git',
  });
  const gitBackup = (await service.runIntraDriveBackup(owner, { assetId: gitAsset.asset.assetId })) as any;
  assert.equal(gitBackup.status, 'verified');
  assert.equal(gitBackup.placement.sourceShardClass, 'git');
  assert.equal(gitBackup.placement.targetShardClass, 'bucket');
  assert.equal(gitBackup.placement.verificationStatus, 'verified');

  const gitRestored = await service.restoreIntraDriveBackup(owner, gitAsset.asset.assetId);
  assert.equal(new TextDecoder().decode(gitRestored.content), gitPayload);
  assert.equal((gitRestored.manifest as any).plane, 'intra_drive');

  // 13. Opted-in Database export -> Git repository folder + manifest + restore
  const dbPayload = JSON.stringify({ table: 'ledger_entries', rows: [{ id: 1, amount: 42 }] });
  const dbAsset = await service.writeAsset(owner, {
    logicalPath: '/db/ledger_entries.json',
    content: dbPayload,
    explicitCategory: 'database',
    structuredRecord: true,
    tableName: 'ledger_entries',
  });
  // Not eligible before opt-in
  const dbBefore = (await service.runIntraDriveBackup(owner, { assetId: dbAsset.asset.assetId })) as any;
  assert.equal(dbBefore.status, 'skipped_ineligible');

  await service.setIntraDrivePolicy(owner, {
    assetId: dbAsset.asset.assetId,
    eligible: true,
    reason: 'Critical financial table opted into Git intra-drive backup',
    targetShardClass: 'git',
  });
  const dbBackup = (await service.runIntraDriveBackup(owner, { assetId: dbAsset.asset.assetId })) as any;
  assert.equal(dbBackup.status, 'verified');
  assert.equal(dbBackup.placement.sourceShardClass, 'database');
  assert.equal(dbBackup.placement.targetShardClass, 'git');

  const dbRestored = await service.restoreIntraDriveBackup(owner, dbAsset.asset.assetId);
  assert.equal(new TextDecoder().decode(dbRestored.content), dbPayload);

  // 14. Opted-in Bucket file -> Git repository preserving hierarchy + restore
  const bucketPayload = 'important-contract-bytes-v1';
  const bucketAsset = await service.writeAsset(owner, {
    logicalPath: '/legal/2026/contract-v1.txt',
    content: bucketPayload,
    explicitCategory: 'bucket',
  });
  await service.setIntraDrivePolicy(owner, {
    assetId: bucketAsset.asset.assetId,
    eligible: true,
    reason: 'Legal contract opted into cross-class Git backup',
    targetShardClass: 'git',
  });
  const bucketBackup = (await service.runIntraDriveBackup(owner, { assetId: bucketAsset.asset.assetId })) as any;
  assert.equal(bucketBackup.status, 'verified');
  assert.equal(bucketBackup.placement.sourceShardClass, 'bucket');
  assert.equal(bucketBackup.placement.targetShardClass, 'git');
  assert.ok(bucketBackup.placement.destinationPrefix.includes('legal/2026/contract-v1.txt'));

  const bucketRestored = await service.restoreIntraDriveBackup(owner, bucketAsset.asset.assetId);
  assert.equal(new TextDecoder().decode(bucketRestored.content), bucketPayload);

  // 15. Anti-recursion: generated backup copies cannot become new intra-drive sources
  const generatedCopy = await service.writeAsset(owner, {
    logicalPath: '/_hydrive_intra_backup/git/GH_P/ATAX-12345678/manifest.json',
    content: '{}',
    explicitCategory: 'bucket',
  });
  const recOutcome = (await service.runIntraDriveBackup(owner, { assetId: generatedCopy.asset.assetId })) as any;
  assert.equal(recOutcome.status, 'skipped_backup_copy');
  await assert.rejects(
    () =>
      service.setIntraDrivePolicy(owner, {
        assetId: generatedCopy.asset.assetId,
        eligible: true,
        reason: 'Should fail anti-recursion',
      }),
    (err: any) => err?.code === 'INTRA_DRIVE_RECURSION_FORBIDDEN'
  );
});

test('16 & 17. Two-plane independence and honest top-level health (one plane never masks the other; unknown capacity blocks healthy)', () => {
  // Case A: Inter-drive healthy, intra-drive pending destination -> top-level degraded (NOT healthy)
  const h1 = evaluateTwoPlaneDriveHealth({
    logicalAssets: [{ assetId: 'a1', protectionStatus: 'protected', mirrorVerifiedAt: '2026-12-21T00:00:00Z' }],
    interDrivePlacements: [{ assetId: 'a1', laneKey: 'mirror_1', placementState: 'aligned', verifiedAt: '2026-12-21T00:00:00Z' }],
    intraDrivePolicies: [{ assetId: 'a1', eligible: true, status: 'pending_destination' }],
    intraDrivePlacements: [],
    providerResources: [{ status: 'active' }],
    shards: [{ enabled: true, capacityStatus: 'verified', adapterSupported: true }],
  });
  assert.equal(h1.interDrive.status, 'healthy');
  assert.equal(h1.intraDrive.status, 'pending');
  assert.equal(h1.topLevelStatus, 'degraded');

  // Case B: Intra-drive verified, inter-drive uncovered -> top-level degraded (NOT healthy)
  const h2 = evaluateTwoPlaneDriveHealth({
    logicalAssets: [{ assetId: 'a1', protectionStatus: 'pending_mirror', mirrorVerifiedAt: null }],
    interDrivePlacements: [],
    intraDrivePolicies: [{ assetId: 'a1', eligible: true, status: 'active' }],
    intraDrivePlacements: [{ assetId: 'a1', placementState: 'verified', verificationStatus: 'verified', verifiedAt: '2026-12-21T00:00:00Z' }],
    providerResources: [{ status: 'active' }],
    shards: [{ enabled: true, capacityStatus: 'verified', adapterSupported: true }],
  });
  assert.equal(h2.interDrive.status, 'degraded');
  assert.equal(h2.intraDrive.status, 'healthy');
  assert.equal(h2.topLevelStatus, 'degraded');

  // Case C: Unknown shard capacity -> top-level degraded even when placements verified
  const h3 = evaluateTwoPlaneDriveHealth({
    logicalAssets: [{ assetId: 'a1', protectionStatus: 'protected', mirrorVerifiedAt: '2026-12-21T00:00:00Z' }],
    interDrivePlacements: [{ assetId: 'a1', laneKey: 'mirror_1', placementState: 'aligned', verifiedAt: '2026-12-21T00:00:00Z' }],
    intraDrivePolicies: [{ assetId: 'a1', eligible: true, status: 'active' }],
    intraDrivePlacements: [{ assetId: 'a1', placementState: 'verified', verificationStatus: 'verified', verifiedAt: '2026-12-21T00:00:00Z' }],
    providerResources: [{ status: 'active' }],
    shards: [{ enabled: true, capacityStatus: 'unknown', adapterSupported: true }],
  });
  assert.equal(h3.topLevelStatus, 'degraded');
  assert.equal(h3.inventory.unknownCapacityShards, 1);
});

test('18 & 19. Durable bounded scheduler proves >= 2 due cycles AND mid-cycle interruption + restart/resume', async () => {
  const nowRef = { current: new Date('2026-12-21T00:00:00.000Z') };
  const { service } = createTestService({ nowRef });
  const owner = 'user-19';
  await service.ensureDrive(owner);

  await service.upsertShard(owner, { role: 'primary', category: 'git', provider: 'github', accountAlias: 'GH_S', targetNamespace: 'org/sched-git' });
  await service.upsertShard(owner, { role: 'mirror', category: 'git', provider: 'gitlab', accountAlias: 'GL_S', targetNamespace: 'org/sched-mirror' });
  await service.upsertShard(owner, { role: 'primary', category: 'bucket', provider: 'backblaze_b2', accountAlias: 'B2_S', targetNamespace: 'sched-b2' });
  await service.upsertShard(owner, { role: 'mirror', category: 'bucket', provider: 'cloudflare_r2', accountAlias: 'R2_S', targetNamespace: 'sched-r2' });

  await service.writeAsset(owner, {
    logicalPath: '/repos/scheduled-repo',
    content: '{"scheduled":true}',
    explicitCategory: 'git',
  });

  // Dry-run preview must not increment cycle count
  const preview = await service.runDurableScheduledCycle(owner, { dryRun: true, force: true });
  assert.equal(preview.triggered, true);
  assert.equal(preview.cycleCount, 0);

  // Cycle 1: Interrupt mid-cycle after 2 stages (inventory, reconcile), then resume to completion
  const part1 = await service.runDurableScheduledCycle(owner, {
    scheduleMode: 'hourly',
    intervalMinutes: 60,
    maxStagesThisTick: 2,
  });
  assert.equal(part1.triggered, true);
  assert.equal(part1.cycleCompleted, false);
  assert.deepEqual(part1.stagesExecuted, ['inventory', 'reconcile']);
  assert.equal(part1.nextStage, 'inter_drive');

  // Resume from durable checkpoint (simulating process/worker restart)
  const part2 = await service.runDurableScheduledCycle(owner, {
    maxStagesThisTick: 10,
  });
  assert.equal(part2.triggered, true);
  assert.equal(part2.resumed, true);
  assert.equal(part2.cycleCompleted, true);
  assert.deepEqual(part2.stagesExecuted, ['inter_drive', 'intra_drive', 'verify']);
  assert.equal(part2.cycleCount, 1);
  assert.ok(part2.nextDueAt);

  // Before nextDueAt, tick should NOT trigger
  nowRef.current = new Date('2026-12-21T00:30:00.000Z');
  const tooEarly = await service.runDurableScheduledCycle(owner);
  assert.equal(tooEarly.triggered, false);

  // Advance clock past nextDueAt -> Cycle 2 executes automatically
  nowRef.current = new Date('2026-12-21T01:05:00.000Z');
  const cycle2 = await service.runDurableScheduledCycle(owner);
  assert.equal(cycle2.triggered, true);
  assert.equal(cycle2.cycleCompleted, true);
  assert.equal(cycle2.cycleCount, 2);
});

test('20. Secret hygiene in manifests/API routes and zero raw credentials accepted or returned', async () => {
  const manifest = buildIntraDriveBackupManifest({
    driveId: 'hdrv_1',
    logicalAssetId: 'hasset_1',
    sourceClass: 'git',
    targetClass: 'bucket',
    sourceProvider: 'github',
    sourceAccountAlias: 'DINILMUSICK',
    targetProvider: 'backblaze_b2',
    targetAccountAlias: 'B2_MAIN',
    destinationPrefix: '_hydrive_intra_backup/git/DINILMUSICK/ATAX-12345678',
    manifestObjectKey: '_hydrive_intra_backup/git/DINILMUSICK/ATAX-12345678/manifest.json',
    payloadObjectKey: '_hydrive_intra_backup/git/DINILMUSICK/ATAX-12345678/snapshot/repository.bundle.json',
    contentSha256: 'deadbeef',
    sizeBytes: 128,
  });
  const serialized = JSON.stringify(manifest).toLowerCase();
  assert.equal(serialized.includes('secret'), false);
  assert.equal(serialized.includes('token'), false);
  assert.equal(serialized.includes('password'), false);

  const { service } = createTestService();
  const runtime = createHydraRouteRuntime({}, {
    service,
    authenticate: async () => ({ authenticated: true, ownerSubject: 'user-20' }),
  });

  // Submitting raw credentials to new /api/hydra/inventory/scan must be rejected with 400
  const badReq = new Request('https://atax.local/api/hydra/inventory/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://atax.local' },
    body: JSON.stringify({ provider: 'backblaze_b2', accountAlias: 'B2', apiKey: 'secret_should_fail' }),
  });
  const badResp = await dispatchHydraRequest(badReq, runtime);
  assert.ok(badResp);
  assert.equal(badResp.status, 400);

  // GET /api/hydra/inventory, /api/hydra/intra-drive, /api/hydra/scheduler succeed cleanly
  for (const path of ['/api/hydra/inventory', '/api/hydra/intra-drive', '/api/hydra/scheduler']) {
    const resp = await dispatchHydraRequest(new Request(`https://atax.local${path}`), runtime);
    assert.ok(resp);
    assert.equal(resp.status, 200);
    assert.equal(resp.body.ok, true);
  }
});
