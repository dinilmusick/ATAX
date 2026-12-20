import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GRAVITY_STORAGE_PROFILE_ID,
  GRAVITY_STORAGE_PLACEMENT_ALGORITHM,
  GRAVITY_STORAGE_ROUTING_PROFILE,
  GRAVITY_STORAGE_EXCLUDED_PROVIDERS,
  evaluateStorageCandidateEligibility,
  routeStoragePlacement,
  planStorageDistribution,
  routeStorageOperation,
} from '../gravity-router.mjs';
import {
  HYDRA_ROUTING_ENGINE,
  HYDRA_ROUTING_PROFILE_ID,
  selectDeterministicMirrorPlacement,
  planAutonomousMirrorDistribution,
} from '../../../shared/elements/hydra/contract.mjs';
import {
  HydraService,
  InMemoryHydraStore,
  HydraServiceError,
} from '../../../server/elements/hydra/service.ts';
import {
  createHydraAdapterRegistry,
  HydraAdapterError,
} from '../../../server/elements/hydra/adapters.ts';
import { hydraTools } from './hydra-tools.mjs';

function makeShard(overrides = {}) {
  return {
    shardId: 'sh_default',
    driveId: 'hdrv_test',
    ownerSubject: 'owner_gravity',
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    providerFamily: overrides.providerFamily ?? overrides.provider ?? 'gitlab',
    accountAlias: 'GL_A',
    providerAccountId: 'acct_gl_a',
    targetNamespace: 'gl-a/hydrive',
    basePrefix: '',
    workerId: null,
    enabled: true,
    writable: true,
    healthStatus: 'healthy',
    capacityStatus: 'verified',
    quotaTotalBytes: 1024 * 1024 * 100,
    quotaUsedBytes: 0,
    quotaAvailableBytes: 1024 * 1024 * 100,
    priority: 100,
    metadata: {},
    ...overrides,
  };
}

async function setupHydraService({
  adapters = createHydraAdapterRegistry(),
  extraMirrors = [],
  includePhysical = false,
} = {}) {
  const store = new InMemoryHydraStore();
  const service = new HydraService({ store, adapters });
  const owner = 'owner_gravity';

  const primaryGit = await service.upsertShard(owner, {
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'DINILMUSICK',
    targetNamespace: 'dinilmusick/hydrive',
    capacityStatus: 'verified',
    quotaTotalBytes: 50 * 1024 * 1024,
    quotaUsedBytes: 0,
    quotaAvailableBytes: 50 * 1024 * 1024,
  });

  const mirrorGitA = await service.upsertShard(owner, {
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'GL_MIRROR_1',
    targetNamespace: 'gl1/hydrive',
    capacityStatus: 'verified',
    quotaTotalBytes: 50 * 1024 * 1024,
    quotaUsedBytes: 0,
    quotaAvailableBytes: 50 * 1024 * 1024,
  });

  const mirrors = [mirrorGitA.shard];
  for (const spec of extraMirrors) {
    const saved = await service.upsertShard(owner, spec);
    mirrors.push(saved.shard);
  }

  let primaryPhysical = null;
  let mirrorPhysical = null;
  if (includePhysical) {
    primaryPhysical = (
      await service.upsertShard(owner, {
        role: 'primary',
        category: 'physical',
        provider: 'atax_remote',
        workerId: 'worker-alpha',
        targetNamespace: '/srv/hydrive-primary',
        capacityStatus: 'verified',
        quotaTotalBytes: 50 * 1024 * 1024,
        quotaUsedBytes: 0,
        quotaAvailableBytes: 50 * 1024 * 1024,
      })
    ).shard;
    mirrorPhysical = (
      await service.upsertShard(owner, {
        role: 'mirror',
        category: 'physical',
        provider: 'atax_remote',
        workerId: 'worker-beta',
        targetNamespace: '/srv/hydrive-mirror',
        capacityStatus: 'verified',
        quotaTotalBytes: 50 * 1024 * 1024,
        quotaUsedBytes: 0,
        quotaAvailableBytes: 50 * 1024 * 1024,
      })
    ).shard;
  }

  return {
    owner,
    store,
    service,
    adapters,
    primaryGit: primaryGit.shard,
    mirrorGitA: mirrorGitA.shard,
    mirrors,
    primaryPhysical,
    mirrorPhysical,
  };
}

// ============================================================================
// 1. ROUTING TESTS — Gravity Storage-Routing Profile & Zero Separate Engine
// ============================================================================

test('Routing: Hydra delegates exclusively to Gravity storage-routing profile (no separate engine)', () => {
  assert.equal(HYDRA_ROUTING_ENGINE, 'gravity');
  assert.equal(HYDRA_ROUTING_PROFILE_ID, GRAVITY_STORAGE_PROFILE_ID);
  assert.equal(GRAVITY_STORAGE_PROFILE_ID, 'hydra_storage_v1');
  assert.equal(GRAVITY_STORAGE_ROUTING_PROFILE.engine, 'gravity');
  assert.equal(GRAVITY_STORAGE_ROUTING_PROFILE.domain, 'storage');
  assert.equal(GRAVITY_STORAGE_ROUTING_PROFILE.placementAlgorithm, GRAVITY_STORAGE_PLACEMENT_ALGORITHM);
  assert.equal(GRAVITY_STORAGE_ROUTING_PROFILE.invariants.mandatoryPrimaryHydrive, true);
  assert.equal(GRAVITY_STORAGE_ROUTING_PROFILE.invariants.lastVerifiedBackupProtected, true);
  assert.ok(GRAVITY_STORAGE_EXCLUDED_PROVIDERS.includes('circleci'));
  assert.ok(GRAVITY_STORAGE_EXCLUDED_PROVIDERS.includes('fmrl'));
  assert.ok(GRAVITY_STORAGE_EXCLUDED_PROVIDERS.includes('github_actions'));

  const primary = makeShard({ shardId: 'p_gh', role: 'primary', provider: 'github', providerFamily: 'github' });
  const mirrors = [
    makeShard({ shardId: 'm_gl_1', provider: 'gitlab', providerFamily: 'gitlab', accountAlias: 'GL1' }),
    makeShard({ shardId: 'm_bb_1', provider: 'bitbucket', providerFamily: 'bitbucket', accountAlias: 'BB1' }),
  ];

  const viaHydra = selectDeterministicMirrorPlacement({
    asset: { assetId: 'a1', logicalPath: 'docs/spec.md', sizeBytes: 4096, classificationCategory: 'git' },
    category: 'git',
    primaryShard: primary,
    primaryShards: [primary],
    mirrorShards: mirrors,
  });
  const viaGravity = routeStoragePlacement({
    role: 'mirror',
    asset: { assetId: 'a1', logicalPath: 'docs/spec.md', sizeBytes: 4096, classificationCategory: 'git' },
    category: 'git',
    primaryShard: primary,
    primaryShards: [primary],
    mirrorShards: mirrors,
  });

  assert.equal(viaHydra.engine, 'gravity');
  assert.equal(viaHydra.profileId, 'hydra_storage_v1');
  assert.deepEqual(viaHydra, viaGravity);

  const planHydra = planAutonomousMirrorDistribution({
    assets: [{ assetId: 'a1', logicalPath: 'docs/spec.md', classificationCategory: 'git', sizeBytes: 4096, primaryShardId: 'p_gh' }],
    primaryShards: [primary],
    mirrorShards: mirrors,
  });
  const planGravity = planStorageDistribution({
    assets: [{ assetId: 'a1', logicalPath: 'docs/spec.md', classificationCategory: 'git', sizeBytes: 4096, primaryShardId: 'p_gh' }],
    primaryShards: [primary],
    mirrorShards: mirrors,
  });
  assert.equal(planHydra.engine, 'gravity');
  assert.equal(planHydra.profileId, 'hydra_storage_v1');
  assert.deepEqual(planHydra, planGravity);
});

test('Routing: Gravity hard-excludes CI/ephemeral providers, H1 overlaps, H2 cloud leaks, object limits, and read-only writes', () => {
  const primaryGh = makeShard({ shardId: 'p_gh', role: 'primary', provider: 'github', providerFamily: 'github' });
  const primaryPhys = makeShard({
    shardId: 'p_phys',
    role: 'primary',
    category: 'physical',
    provider: 'atax_remote',
    providerFamily: 'atax_remote',
    workerId: 'worker-1',
  });

  const candidates = [
    makeShard({ shardId: 'm_circleci', provider: 'circleci', providerFamily: 'circleci' }),
    makeShard({ shardId: 'm_fmrl', provider: 'fmrl', providerFamily: 'fmrl' }),
    makeShard({ shardId: 'm_ephemeral', provider: 'gitlab', providerFamily: 'gitlab', metadata: { ephemeral: true } }),
    makeShard({ shardId: 'm_same_fam', provider: 'github', providerFamily: 'github', accountAlias: 'OTHER_GH' }),
    makeShard({ shardId: 'm_disabled', provider: 'gitlab', providerFamily: 'gitlab', enabled: false }),
    makeShard({ shardId: 'm_readonly', provider: 'gitlab', providerFamily: 'gitlab', writable: false }),
    makeShard({ shardId: 'm_unhealthy', provider: 'gitlab', providerFamily: 'gitlab', healthStatus: 'offline' }),
    makeShard({ shardId: 'm_tiny_limit', provider: 'gitlab', providerFamily: 'gitlab', metadata: { maxObjectBytes: 100 } }),
    makeShard({ shardId: 'm_valid', provider: 'gitlab', providerFamily: 'gitlab', accountAlias: 'VALID' }),
  ];

  const decision = routeStoragePlacement({
    role: 'mirror',
    asset: { logicalPath: 'notes/readme.md', sizeBytes: 512, classificationCategory: 'git' },
    category: 'git',
    primaryShard: primaryGh,
    primaryShards: [primaryGh],
    mirrorShards: candidates,
  });

  assert.equal(decision.selectedShard?.shardId, 'm_valid');
  const reasonById = Object.fromEntries(decision.ineligibleShards.map((i) => [i.shardId, i.reason]));
  assert.equal(reasonById.m_circleci, 'EXCLUDED_NON_STORAGE_PROVIDER');
  assert.equal(reasonById.m_fmrl, 'EXCLUDED_NON_STORAGE_PROVIDER');
  assert.equal(reasonById.m_ephemeral, 'EXCLUDED_EPHEMERAL_SHARD');
  assert.equal(reasonById.m_same_fam, 'H1_PROVIDER_FAMILY_OVERLAP');
  assert.equal(reasonById.m_disabled, 'SHARD_DISABLED');
  assert.equal(reasonById.m_readonly, 'SHARD_READ_ONLY');
  assert.equal(reasonById.m_unhealthy, 'SHARD_UNHEALTHY:offline');
  assert.equal(reasonById.m_tiny_limit, 'EXCEEDS_PROVIDER_OBJECT_LIMIT');

  // Read-only shard IS eligible for read/verify operations
  const readCheck = evaluateStorageCandidateEligibility(
    makeShard({ shardId: 'm_readonly', provider: 'gitlab', writable: false }),
    { role: 'mirror', category: 'git', operation: 'read', primaryCloudFamilies: new Set(['github']) }
  );
  assert.equal(readCheck.eligible, true);

  // H2: Private/local-only asset MUST never route to cloud shards, and physical mirror must have distinct workerId
  const privateCheckCloud = evaluateStorageCandidateEligibility(
    makeShard({ shardId: 'm_cloud', category: 'git', provider: 'gitlab' }),
    { role: 'mirror', category: 'git', sensitivity: 'private', localOnly: true }
  );
  assert.equal(privateCheckCloud.eligible, false);
  assert.equal(privateCheckCloud.reason, 'H2_PRIVATE_PHYSICAL_ONLY');

  const physDecision = routeStoragePlacement({
    role: 'mirror',
    asset: { logicalPath: 'private/keys.txt', sizeBytes: 256, classificationCategory: 'physical', sensitivity: 'private' },
    category: 'physical',
    sensitivity: 'private',
    primaryShard: primaryPhys,
    primaryShards: [primaryPhys],
    mirrorShards: [
      makeShard({ shardId: 'm_phys_same', category: 'physical', provider: 'atax_remote', workerId: 'worker-1' }),
      makeShard({ shardId: 'm_phys_diff', category: 'physical', provider: 'atax_remote', workerId: 'worker-2' }),
    ],
  });
  assert.equal(physDecision.selectedShard?.shardId, 'm_phys_diff');
  assert.equal(physDecision.ineligibleShards[0].reason, 'H1_PHYSICAL_WORKER_OVERLAP');
});

test('Routing: deterministic order-independence, minimal churn on shard addition, and capacity tiering without fabrication', () => {
  const primary = makeShard({ shardId: 'p_gh', role: 'primary', provider: 'github', providerFamily: 'github' });
  const m1 = makeShard({ shardId: 'm_gl_1', provider: 'gitlab', providerFamily: 'gitlab', quotaAvailableBytes: 100 * 1024 * 1024 });
  const m2 = makeShard({ shardId: 'm_bb_1', provider: 'bitbucket', providerFamily: 'bitbucket', quotaAvailableBytes: 100 * 1024 * 1024 });
  const m3 = makeShard({ shardId: 'm_gt_1', provider: 'gitea', providerFamily: 'gitea', quotaAvailableBytes: 100 * 1024 * 1024 });

  // Order-independence across 40 assets
  const assets = Array.from({ length: 40 }, (_, i) => ({
    assetId: `asset_${i}`,
    logicalPath: `projects/item-${String(i).padStart(2, '0')}.md`,
    classificationCategory: 'git',
    sizeBytes: 2048,
    primaryShardId: 'p_gh',
  }));

  const planAB = planStorageDistribution({ assets, primaryShards: [primary], mirrorShards: [m1, m2] });
  const planBA = planStorageDistribution({ assets: [...assets].reverse(), primaryShards: [primary], mirrorShards: [m2, m1] });
  assert.deepEqual(
    planAB.placements.map((p) => [p.logicalPath, p.desiredMirrorShardId]),
    planBA.placements.map((p) => [p.logicalPath, p.desiredMirrorShardId])
  );

  // Minimal churn: adding 3rd mirror moves only assets that now hash to m3 (never between m1 <-> m2)
  const planABC = planStorageDistribution({ assets, primaryShards: [primary], mirrorShards: [m1, m2, m3] });
  let movedToM3 = 0;
  let movedBetweenOld = 0;
  for (let i = 0; i < assets.length; i += 1) {
    const before = planAB.placements[i].desiredMirrorShardId;
    const after = planABC.placements[i].desiredMirrorShardId;
    if (before !== after) {
      if (after === 'm_gt_1') movedToM3 += 1;
      else movedBetweenOld += 1;
    }
  }
  assert.equal(movedBetweenOld, 0, 'HRW must never churn assets between existing mirrors when adding a new mirror');
  assert.ok(movedToM3 > 0 && movedToM3 < assets.length, 'Adding a 3rd shard should migrate a bounded subset to the new shard');

  // Capacity tiering: Tier 1 verified always beats Tier 2 unverified; unknown capacity is never fabricated
  const verifiedMirror = makeShard({ shardId: 'm_ver', provider: 'gitlab', capacityStatus: 'verified', quotaAvailableBytes: 10_000 });
  const unverifiedMirror = makeShard({ shardId: 'm_unv', provider: 'bitbucket', capacityStatus: 'unknown', quotaAvailableBytes: null });
  const capDecision = routeStoragePlacement({
    role: 'mirror',
    asset: { logicalPath: 'docs/cap.md', sizeBytes: 1024, classificationCategory: 'git' },
    primaryShard: primary,
    mirrorShards: [unverifiedMirror, verifiedMirror],
  });
  assert.equal(capDecision.selectedShard?.shardId, 'm_ver');
  assert.equal(capDecision.selectedCapacityVerified, true);

  const strictUnverified = routeStoragePlacement({
    role: 'mirror',
    asset: { logicalPath: 'docs/cap.md', sizeBytes: 1024, classificationCategory: 'git' },
    primaryShard: primary,
    mirrorShards: [unverifiedMirror],
    requireVerifiedCapacity: true,
  });
  assert.equal(strictUnverified.selectedShard, null);
  assert.equal(strictUnverified.ineligibleShards[0].reason, 'CAPACITY_UNVERIFIED');
});

test('Routing: mandatory Primary Hydrive honors owner-pinned primary shard without extra primary clones', () => {
  const p1 = makeShard({ shardId: 'p_owner_1', role: 'primary', provider: 'github', priority: 10 });
  const p2 = makeShard({ shardId: 'p_owner_2', role: 'primary', provider: 'github', priority: 1 });
  const m1 = makeShard({ shardId: 'm_gl_1', role: 'mirror', provider: 'gitlab' });

  const writeRoute = routeStorageOperation({
    operation: 'write',
    asset: { logicalPath: 'apps/main.ts', sizeBytes: 1024, classificationCategory: 'git' },
    category: 'git',
    preferredPrimaryShardId: 'p_owner_1',
    primaryShards: [p1, p2],
    mirrorShards: [m1],
  });

  assert.equal(writeRoute.engine, 'gravity');
  assert.equal(writeRoute.profileId, 'hydra_storage_v1');
  assert.equal(writeRoute.allowed, true);
  assert.equal(writeRoute.mandatoryPrimaryHydrive, true);
  assert.equal(writeRoute.primaryShard.shardId, 'p_owner_1');
  assert.equal(writeRoute.mirrorShard.shardId, 'm_gl_1');
});

// ============================================================================
// 2. BACKUP, SAFE REDISTRIBUTION & LAST-VERIFIED-BACKUP PROTECTION TESTS
// ============================================================================

test('Backup & Safe Redistribution: Gravity gates retire_mirror and blocks unsafe retirement of last verified backup', () => {
  // Missing verification -> blocked
  const blockedUnverified = routeStorageOperation({
    operation: 'retire_mirror',
    oldMirrorShardId: 'm_old',
    replacementShardId: 'm_new',
    replacementVerified: false,
  });
  assert.equal(blockedUnverified.allowed, false);
  assert.equal(blockedUnverified.blockedReason, 'LAST_VERIFIED_BACKUP_PROTECTED');

  // Checksum mismatch -> blocked
  const blockedChecksum = routeStorageOperation({
    operation: 'retire_mirror',
    oldMirrorShardId: 'm_old',
    replacementShardId: 'm_new',
    replacementVerified: true,
    replacementExists: true,
    replacementChecksumMatches: false,
    replacementSizeMatches: true,
  });
  assert.equal(blockedChecksum.allowed, false);
  assert.equal(blockedChecksum.blockedReason, 'LAST_VERIFIED_BACKUP_PROTECTED');

  // Verified replacement -> allowed
  const allowed = routeStorageOperation({
    operation: 'retire_mirror',
    oldMirrorShardId: 'm_old',
    replacementShardId: 'm_new',
    replacementVerified: true,
    replacementExists: true,
    replacementChecksumMatches: true,
    replacementSizeMatches: true,
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.blockedReason, null);
});

test('Backup & Safe Redistribution: HydraService copy->verify->retire via Gravity is idempotent, resumable, and protects last verified backup', async () => {
  const { owner, service, adapters, mirrorGitA } = await setupHydraService();

  // Write 6 assets onto initial single mirror
  const written = [];
  for (let i = 0; i < 6; i += 1) {
    const res = await service.writeAsset(owner, {
      logicalPath: `specs/doc-${i}.md`,
      content: `Gravity-routed Hydra payload #${i}`,
      mimeType: 'text/markdown',
    });
    assert.equal(res.asset.protectionStatus, 'protected');
    assert.equal(res.asset.mirrorShardId, mirrorGitA.shardId);
    written.push(res.asset);
  }

  // Last-verified-backup guard: cannot delete the only compatible mirror shard
  await assert.rejects(
    () => service.deleteShard(owner, mirrorGitA.shardId),
    (err) => err instanceof HydraServiceError && err.code === 'LAST_VERIFIED_BACKUP_GUARD'
  );

  // Add a 2nd independent mirror (Bitbucket) -> triggers Gravity redistribution plan
  await service.upsertShard(owner, {
    role: 'mirror',
    category: 'git',
    provider: 'bitbucket',
    accountAlias: 'BB_MIRROR_2',
    targetNamespace: 'bb2/hydrive',
    capacityStatus: 'verified',
    quotaTotalBytes: 50 * 1024 * 1024,
    quotaUsedBytes: 0,
    quotaAvailableBytes: 50 * 1024 * 1024,
  });

  // Interrupt before retiring old copy -> old verified copy MUST remain intact
  const partial = await service.reconcileMirrorPlacement(owner, { interruptBeforeRetire: true });
  assert.ok(partial.assetsMigrated >= 1);
  assert.equal(partial.interrupted, true);
  const pendingOutcome = partial.outcomes.find((o) => o.outcome === 'migrated_pending_retire');
  assert.ok(pendingOutcome, 'Should record migrated_pending_retire outcome');

  // Resume reconciliation -> completes retirement and reaches idempotent steady state
  const resumed = await service.reconcileMirrorPlacement(owner);
  assert.ok(resumed.assetsRetired >= 1);

  const idempotent = await service.reconcileMirrorPlacement(owner);
  assert.equal(idempotent.assetsMigrated, 0);
  assert.equal(idempotent.assetsRetired, 0);

  // Verify every asset still reads back with intact SHA-256
  for (const a of written) {
    const read = await service.readAsset(owner, { assetId: a.assetId });
    assert.equal(read.asset.sha256Checksum, a.sha256Checksum);
  }
});

// ============================================================================
// 3. RECOVERY TESTS — Failover Read, Self-Heal, Tombstone Restore & PR #2022 Live Path
// ============================================================================

test('Recovery: primary corruption fails over to Gravity-ranked mirror, self-heals primary, and tombstone restore verifies SHA-256', async () => {
  const { owner, service, adapters, primaryGit } = await setupHydraService();

  const written = await service.writeAsset(owner, {
    logicalPath: 'recovery/important.md',
    content: 'Critical Hydra payload protected by Gravity',
    mimeType: 'text/markdown',
  });
  assert.equal(written.asset.protectionStatus, 'protected');

  // Corrupt primary object directly in adapter storage
  const gitAdapter = adapters.get('git');
  await gitAdapter.writeObject({
    shard: primaryGit,
    logicalPath: 'recovery/important.md',
    content: new TextEncoder().encode('CORRUPTED BYTES ON PRIMARY'),
    mimeType: 'text/markdown',
  });

  // Read must detect primary checksum mismatch, fail over to mirror, and self-heal primary
  const readRes = await service.readAsset(owner, { assetId: written.asset.assetId });
  assert.equal(readRes.contentText, 'Critical Hydra payload protected by Gravity');
  assert.equal(readRes.servedFromRole, 'mirror');

  // Tombstone delete retains verified mirror copy; restore recovers primary with SHA-256 verification
  const delRes = await service.deleteAsset(owner, written.asset.assetId, { reason: 'accidental_delete' });
  assert.equal(delRes.tombstone.mirrorDeleteStatus, 'retained');

  const restored = await service.restoreAsset(owner, written.asset.assetId);
  assert.equal(restored.asset.protectionStatus, 'protected');
  const postRestoreRead = await service.readAsset(owner, { assetId: written.asset.assetId });
  assert.equal(postRestoreRead.contentText, 'Critical Hydra payload protected by Gravity');
});

test('Recovery (PR #2022 live hydra-tools): write, edit propagation, failover read on primary outage, and sync route via Gravity', async () => {
  const byName = Object.fromEntries(hydraTools.map((t) => [t.name, t]));
  const writeTool = byName.atax_hydra_asset_write;
  const readTool = byName.atax_hydra_asset_read;
  const syncTool = byName.atax_hydra_sync;

  const githubFiles = new Map();
  const gitlabFiles = new Map();
  let simulatePrimaryOutage = false;

  const driveRow = {
    drive_id: 'hdrv_live_1',
    owner_subject: 'dinilmusick',
    name: 'Hydrive',
    tombstone_retention_days: 30,
  };
  const shardRows = [
    {
      shard_id: 'sh_gh_primary',
      drive_id: 'hdrv_live_1',
      owner_subject: 'dinilmusick',
      role: 'primary',
      category: 'git',
      provider: 'github',
      provider_family: 'github',
      account_alias: 'DINILMUSICK',
      repository_or_bucket: 'dinilmusick/gravity-demo',
      base_prefix: '',
      enabled: true,
      writable: true,
      health_status: 'healthy',
      capacity_status: 'verified',
      quota_available_bytes: 50 * 1024 * 1024,
      priority: 10,
      metadata: { owner: 'dinilmusick', repo: 'gravity-demo', branch: 'main' },
    },
    {
      shard_id: 'sh_gl_mirror',
      drive_id: 'hdrv_live_1',
      owner_subject: 'dinilmusick',
      role: 'mirror',
      category: 'git',
      provider: 'gitlab',
      provider_family: 'gitlab',
      account_alias: 'TODADJP',
      repository_or_bucket: 'todadjp/gravity-demo',
      base_prefix: '',
      enabled: true,
      writable: true,
      health_status: 'healthy',
      capacity_status: 'verified',
      quota_available_bytes: 50 * 1024 * 1024,
      priority: 10,
      metadata: { projectPath: 'todadjp/gravity-demo', branch: 'main' },
    },
  ];
  const assetRows = [];

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();

    // Supabase REST mocks
    if (u.includes('/rest/v1/hydra_drives')) {
      return new Response(JSON.stringify([driveRow]), { status: 200 });
    }
    if (u.includes('/rest/v1/hydra_shards')) {
      return new Response(JSON.stringify(shardRows), { status: 200 });
    }
    if (u.includes('/rest/v1/hydra_assets')) {
      if (method === 'GET') {
        return new Response(JSON.stringify(assetRows), { status: 200 });
      }
      if (method === 'POST') {
        const body = JSON.parse(init.body);
        const idx = assetRows.findIndex((r) => r.asset_id === body.asset_id);
        if (idx >= 0) assetRows[idx] = { ...assetRows[idx], ...body };
        else assetRows.push(body);
        return new Response(JSON.stringify([body]), { status: 201 });
      }
      if (method === 'PATCH') {
        const body = JSON.parse(init.body);
        if (assetRows[0]) Object.assign(assetRows[0], body);
        return new Response(JSON.stringify(assetRows), { status: 200 });
      }
    }
    if (u.includes('/rest/v1/hydra_replications') || u.includes('/rest/v1/hydra_sync_runs')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }

    // GitHub API mocks
    if (u.startsWith('https://api.github.com/repos/')) {
      if (simulatePrimaryOutage) {
        return new Response(JSON.stringify({ message: 'Primary temporarily unavailable' }), { status: 503 });
      }
      if (u.includes('/contents/')) {
        const key = decodeURIComponent(u.split('/contents/')[1].split('?')[0]);
        if (method === 'GET') {
          if (!githubFiles.has(key)) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
          return new Response(JSON.stringify({ sha: 'gh_sha_1', content: githubFiles.get(key) }), { status: 200 });
        }
        if (method === 'PUT') {
          const body = JSON.parse(init.body);
          githubFiles.set(key, body.content);
          return new Response(JSON.stringify({ content: { sha: 'gh_sha_2', path: key } }), { status: 200 });
        }
      }
      return new Response(JSON.stringify({ full_name: 'dinilmusick/gravity-demo', default_branch: 'main' }), { status: 200 });
    }

    // GitLab API mocks
    if (u.startsWith('https://gitlab.com/api/v4/projects/')) {
      if (u.includes('/repository/files/')) {
        const key = decodeURIComponent(u.split('/repository/files/')[1].split('?')[0]);
        if (method === 'GET') {
          if (!gitlabFiles.has(key)) return new Response(JSON.stringify({ message: '404 File Not Found' }), { status: 404 });
          return new Response(JSON.stringify({ content: gitlabFiles.get(key) }), { status: 200 });
        }
        if (method === 'POST' || method === 'PUT') {
          const body = JSON.parse(init.body);
          gitlabFiles.set(key, body.content);
          return new Response(JSON.stringify({ file_path: key, branch: 'main' }), { status: 200 });
        }
      }
      return new Response(JSON.stringify({ id: 42, path_with_namespace: 'todadjp/gravity-demo' }), { status: 200 });
    }

    return new Response(JSON.stringify({}), { status: 200 });
  };

  const ctx = {
    fetchImpl: mockFetch,
    env: {
      SUPABASE_URL: 'https://supabase.test',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
      GITHUB_TOKEN_DINILMUSICK: 'test_github_token_fixture',
      GITLAB_TOKEN_TODADJP: 'test_gitlab_token_fixture',
    },
    principal: { subject: 'dinilmusick' },
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
  // Write via Gravity storage profile
  const writeRes = await writeTool.invoke(
    { logical_path: 'docs/hello.md', content: 'v1 content', mime_type: 'text/markdown' },
    null,
    ctx.principal,
    ctx
  );
  assert.equal(writeRes.ok, true);
  assert.equal(writeRes.routingEngine, 'gravity');
  assert.equal(writeRes.routingProfile, GRAVITY_STORAGE_PROFILE_ID);

  // Edit propagation -> version 2
  const editRes = await writeTool.invoke(
    { logical_path: 'docs/hello.md', content: 'v2 updated content', mime_type: 'text/markdown' },
    null,
    ctx.principal,
    ctx
  );
  assert.equal(editRes.ok, true);
  assert.equal(editRes.version, 2);

  // Simulate primary outage -> Gravity read routing fails over to GitLab mirror
  simulatePrimaryOutage = true;
  const failoverRead = await readTool.invoke({ logical_path: 'docs/hello.md' }, null, ctx.principal, ctx);
  assert.equal(failoverRead.ok, true);
  assert.equal(failoverRead.routingEngine, 'gravity');
  assert.equal(failoverRead.routingProfile, GRAVITY_STORAGE_PROFILE_ID);
  assert.equal(failoverRead.readSource, 'mirror_failover');
  assert.equal(failoverRead.checksumVerified, true);
  assert.equal(failoverRead.content, 'v2 updated content');

  // Restore primary and run sync routed through Gravity
  simulatePrimaryOutage = false;
  const syncRes = await syncTool.invoke({}, null, ctx.principal, ctx);
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.routingEngine, 'gravity');
  assert.equal(syncRes.routingProfile, GRAVITY_STORAGE_PROFILE_ID);
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ============================================================================
// 4. FAILURE-INJECTION TESTS
// ============================================================================

test('Failure Injection: mirror write failure fails over along Gravity ranked fallback chain to 2nd independent mirror', async () => {
  const baseRegistry = createHydraAdapterRegistry();
  const baseGit = baseRegistry.get('git');

  let failShardId = null;
  const injectedGit = {
    ...baseGit,
    async writeObject(args) {
      if (failShardId && args.shard.shardId === failShardId) {
        throw new HydraAdapterError('Injected mirror write outage', 'INJECTED_MIRROR_OUTAGE');
      }
      return baseGit.writeObject(args);
    },
    readObject: (...a) => baseGit.readObject(...a),
    verifyObject: (...a) => baseGit.verifyObject(...a),
    deleteObject: (...a) => baseGit.deleteObject(...a),
  };
  const injectedRegistry = {
    get: (cat) => (cat === 'git' ? injectedGit : baseRegistry.get(cat)),
  };

  const { owner, service, primaryGit, mirrors } = await setupHydraService({
    adapters: injectedRegistry,
    extraMirrors: [
      {
        role: 'mirror',
        category: 'git',
        provider: 'bitbucket',
        accountAlias: 'BB_FALLBACK',
        targetNamespace: 'bb/hydrive',
        capacityStatus: 'verified',
        quotaTotalBytes: 50 * 1024 * 1024,
        quotaUsedBytes: 0,
        quotaAvailableBytes: 50 * 1024 * 1024,
      },
    ],
  });

  // Ask Gravity which mirror ranks #1 for this asset, then inject a failure on #1
  const decision = routeStoragePlacement({
    role: 'mirror',
    asset: { logicalPath: 'failover/target.md', sizeBytes: 32, classificationCategory: 'git' },
    primaryShard: primaryGit,
    mirrorShards: mirrors,
  });
  assert.equal(decision.rankedCandidates.length, 2);
  failShardId = decision.rankedCandidates[0].shardId;
  const expectedFallbackShardId = decision.rankedCandidates[1].shardId;

  const res = await service.writeAsset(owner, {
    logicalPath: 'failover/target.md',
    content: 'Must fail over to 2nd mirror',
    mimeType: 'text/markdown',
  });
  assert.equal(res.asset.protectionStatus, 'protected');
  assert.equal(res.asset.mirrorShardId, expectedFallbackShardId);
});

test('Failure Injection: primary verification failure aborts write cleanly', async () => {
  const baseRegistry = createHydraAdapterRegistry();
  const baseGit = baseRegistry.get('git');
  const injectedGit = {
    ...baseGit,
    writeObject: (...a) => baseGit.writeObject(...a),
    readObject: (...a) => baseGit.readObject(...a),
    deleteObject: (...a) => baseGit.deleteObject(...a),
    async verifyObject(shard, key, expectedSha, expectedSize) {
      if (shard.role === 'primary') {
        return {
          exists: true,
          checksumMatches: false,
          sizeMatches: true,
          verifiedAt: new Date().toISOString(),
        };
      }
      return baseGit.verifyObject(shard, key, expectedSha, expectedSize);
    },
  };
  const injectedRegistry = {
    get: (cat) => (cat === 'git' ? injectedGit : baseRegistry.get(cat)),
  };

  const { owner, service } = await setupHydraService({ adapters: injectedRegistry });
  await assert.rejects(
    () =>
      service.writeAsset(owner, {
        logicalPath: 'broken/primary.md',
        content: 'Should abort on primary verify failure',
        mimeType: 'text/markdown',
      }),
    (err) => err instanceof HydraServiceError && err.code === 'PRIMARY_VERIFICATION_FAILED'
  );
});

test('Failure Injection: checksum corruption on replacement mirror during redistribution preserves old verified backup', async () => {
  const baseRegistry = createHydraAdapterRegistry();
  const baseGit = baseRegistry.get('git');
  let corruptProvider = null;

  const injectedGit = {
    ...baseGit,
    writeObject: (...a) => baseGit.writeObject(...a),
    readObject: (...a) => baseGit.readObject(...a),
    deleteObject: (...a) => baseGit.deleteObject(...a),
    async verifyObject(shard, key, expectedSha, expectedSize) {
      if (corruptProvider && shard.provider === corruptProvider) {
        return {
          exists: true,
          checksumMatches: false,
          sizeMatches: true,
          verifiedAt: new Date().toISOString(),
        };
      }
      return baseGit.verifyObject(shard, key, expectedSha, expectedSize);
    },
  };
  const injectedRegistry = {
    get: (cat) => (cat === 'git' ? injectedGit : baseRegistry.get(cat)),
  };

  const { owner, service, mirrorGitA } = await setupHydraService({ adapters: injectedRegistry });

  // Write several assets onto mirrorGitA
  const assets = [];
  for (let i = 0; i < 6; i += 1) {
    const r = await service.writeAsset(owner, {
      logicalPath: `safe/doc-${i}.md`,
      content: `Immutable backup payload ${i}`,
      mimeType: 'text/markdown',
    });
    assets.push(r.asset);
  }

  // Inject verification corruption on the incoming Bitbucket mirror BEFORE provisioning
  corruptProvider = 'bitbucket';
  await service.upsertShard(owner, {
    role: 'mirror',
    category: 'git',
    provider: 'bitbucket',
    accountAlias: 'BB_CORRUPT',
    targetNamespace: 'bb-corrupt/hydrive',
    capacityStatus: 'verified',
    quotaTotalBytes: 50 * 1024 * 1024,
    quotaUsedBytes: 0,
    quotaAvailableBytes: 50 * 1024 * 1024,
  });

  const rec = await service.reconcileMirrorPlacement(owner);
  assert.ok(rec.assetsFailed >= 1, 'Corrupted replacement mirror must fail migration');
  assert.equal(rec.assetsRetired, 0, 'Old verified mirror copy must NEVER be retired when replacement fails SHA-256');

  // Verify every asset still points to and verifies on the original mirrorGitA
  for (const a of assets) {
    const verify = await baseGit.verifyObject(mirrorGitA, a.mirrorObjectKey, a.sha256Checksum, a.sizeBytes);
    assert.equal(verify.exists, true);
    assert.equal(verify.checksumMatches, true);
  }
});

test('Failure Injection: capacity exhaustion mid-batch spills overflowing assets without fabricating capacity', () => {
  const primary = makeShard({ shardId: 'p_gh', role: 'primary', provider: 'github', providerFamily: 'github' });
  const smallMirror = makeShard({ shardId: 'm_small', provider: 'gitlab', providerFamily: 'gitlab', quotaAvailableBytes: 1500 });
  const largeMirror = makeShard({ shardId: 'm_large', provider: 'bitbucket', providerFamily: 'bitbucket', quotaAvailableBytes: 5000 });

  const assets = [
    { assetId: 'a1', logicalPath: 'cap/01.bin', classificationCategory: 'git', sizeBytes: 1000, primaryShardId: 'p_gh' },
    { assetId: 'a2', logicalPath: 'cap/02.bin', classificationCategory: 'git', sizeBytes: 1000, primaryShardId: 'p_gh' },
    { assetId: 'a3', logicalPath: 'cap/03.bin', classificationCategory: 'git', sizeBytes: 1000, primaryShardId: 'p_gh' },
    { assetId: 'a4', logicalPath: 'cap/04.bin', classificationCategory: 'git', sizeBytes: 5000, primaryShardId: 'p_gh' },
  ];

  const plan = planStorageDistribution({
    assets,
    primaryShards: [primary],
    mirrorShards: [smallMirror, largeMirror],
  });

  // First 3 assets (3000 bytes total) fit across 1500 + 5000 = 6500 bytes,
  // while the 4th asset (5000 bytes) cannot fit in remaining capacity on either shard -> unprotected
  assert.equal(plan.unprotectedCount, 1);
  const fourth = plan.placements.find((p) => p.assetId === 'a4');
  assert.equal(fourth.isUnprotected, true);
  assert.ok(fourth.ineligibleShards.every((i) => i.reason === 'INSUFFICIENT_CAPACITY'));
});

test('Failure Injection: corrupted mirror aborts tombstone restore instead of writing bad bytes to primary', async () => {
  const { owner, service, adapters, mirrorGitA } = await setupHydraService();

  const written = await service.writeAsset(owner, {
    logicalPath: 'restore/check.md',
    content: 'Verified content before delete',
    mimeType: 'text/markdown',
  });
  await service.deleteAsset(owner, written.asset.assetId, { reason: 'test_delete' });

  // Corrupt the retained mirror copy
  const gitAdapter = adapters.get('git');
  await gitAdapter.writeObject({
    shard: mirrorGitA,
    logicalPath: 'restore/check.md',
    content: new TextEncoder().encode('TAMPERED MIRROR CONTENT'),
    mimeType: 'text/markdown',
  });

  await assert.rejects(
    () => service.restoreAsset(owner, written.asset.assetId),
    (err) => err instanceof HydraServiceError && err.code === 'RESTORE_CHECKSUM_MISMATCH'
  );
});
