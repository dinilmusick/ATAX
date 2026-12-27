/**
 * Canonical Storage-Routing Profile (Hydra Integration) on Unified Gravity Engine.
 *
 * Pure zero-dependency ESM module shared by Main ATAX and all ATAX Remote platforms.
 * Eliminates any inverted dependency from shared/elements/hydra/ into tools/atax-mcp/.
 */
import { GRAVITY_CONTRACT_VERSION, GRAVITY_DOMAINS } from './gravity/contract.mjs';
import { GRAVITY_DOMAIN_PROFILE_IDS } from './gravity-policy.mjs';

// ============================================================================
// Section 9: Dedicated Storage-Routing Profile (Hydra Integration)
// ============================================================================
// Gravity is the single routing engine for eligible storage placement and
// storage provider operations. Hydra delegates placement, distribution, failover
// source ranking, and safe mirror-retirement gating to this profile rather than
// maintaining a separate routing engine.

export const GRAVITY_STORAGE_PROFILE_ID = 'hydra_storage_v1';
export const GRAVITY_STORAGE_PLACEMENT_ALGORITHM = 'weighted_rendezvous_v1';
export const GRAVITY_STORAGE_DEFAULT_GIT_SIZE_LIMIT_BYTES = 10 * 1024 * 1024; // 10 MiB

export const GRAVITY_STORAGE_CATEGORIES = Object.freeze(['git', 'bucket', 'database', 'physical']);

export const GRAVITY_STORAGE_OPERATIONS = Object.freeze([
  'write',
  'read',
  'verify',
  'replicate',
  'heal',
  'restore',
  'delete',
  'retire_mirror',
  'redistribute',
  'sync',
]);

/**
 * Explicit hard exclusions for the storage-routing profile:
 * CI-only, disposable, or ephemeral compute providers must NEVER be selected
 * as durable storage or backup mirror targets.
 */
export const GRAVITY_STORAGE_EXCLUDED_PROVIDERS = Object.freeze([
  'circleci',
  'buildkite',
  'semaphore',
  'appveyor',
  'fmrl',
  'fmrl_disposable_workspace',
  'github_actions',
  'gitlab_ci',
  'gitea_actions',
  'bitbucket_pipelines',
  'cloud_shell',
  'ephemeral_ci',
]);

const GRAVITY_STORAGE_EXCLUDED_SET = new Set(GRAVITY_STORAGE_EXCLUDED_PROVIDERS);

export const GRAVITY_STORAGE_ROUTING_PROFILE = Object.freeze({
  engine: 'gravity',
  contractVersion: GRAVITY_CONTRACT_VERSION,
  gravityDomain: GRAVITY_DOMAINS.STORAGE,
  gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.hydra_storage,
  profileId: GRAVITY_STORAGE_PROFILE_ID,
  domain: 'storage',
  placementAlgorithm: GRAVITY_STORAGE_PLACEMENT_ALGORITHM,
  categories: GRAVITY_STORAGE_CATEGORIES,
  operations: GRAVITY_STORAGE_OPERATIONS,
  hardExclusions: Object.freeze({
    nonStorageProviders: GRAVITY_STORAGE_EXCLUDED_PROVIDERS,
    rejectEphemeralShards: true,
    rejectDisabledShards: true,
    rejectUnhealthyShardsForWrites: true,
    rejectReadOnlyShardsForWrites: true,
    enforceH1MirrorIndependence: true,
    enforceH2PrivatePhysicalOnly: true,
    rejectFabricatedCapacity: true,
    enforceLastVerifiedBackupGuard: true,
  }),
  invariants: Object.freeze({
    mandatoryPrimaryHydrive: true,
    noExtraPrimaryClones: true,
    independentMirrorRequired: true,
    deterministicOrderIndependentPlacement: true,
    sha256VerificationRequired: true,
    copyAndVerifyBeforeRetire: true,
    lastVerifiedBackupProtected: true,
  }),
});

function normalizeStorageProvider(rawProvider) {
  return String(rawProvider || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function resolveStorageProviderFamily(rawProvider) {
  const normalized = normalizeStorageProvider(rawProvider);
  if (!normalized) return '';
  if (normalized.startsWith('github')) return 'github';
  if (normalized.startsWith('gitlab')) return 'gitlab';
  if (normalized.startsWith('bitbucket')) return 'bitbucket';
  if (normalized.startsWith('azure_devops')) return 'azure_devops';
  if (normalized.startsWith('gitea')) return 'gitea';
  if (normalized.startsWith('codeberg')) return 'codeberg';
  if (normalized.startsWith('cloudflare') || normalized === 'r2') return 'cloudflare';
  if (normalized.startsWith('backblaze') || normalized === 'b2') return 'backblaze';
  if (normalized.startsWith('aws') || normalized === 's3') return 'aws';
  if (normalized.startsWith('firebase')) return 'firebase';
  if (normalized.startsWith('supabase')) return 'supabase';
  if (normalized.startsWith('neon')) return 'neon';
  if (normalized.startsWith('turso')) return 'turso';
  if (normalized.startsWith('planetscale')) return 'planetscale';
  if (normalized.startsWith('upstash')) return 'upstash';
  if (normalized.startsWith('remote_') || normalized === 'atax_remote') return 'atax_remote';
  return normalized;
}

function storageFnv1a32(str, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Pure, deterministic, runtime-agnostic hash mapping (assetIdentity, shardId)
 * to a uniform open-interval float u in (0, 1] with 53-bit mantissa precision.
 */
function deterministicStorageUnitFloat(assetIdentity, shardId) {
  const nul = String.fromCharCode(0);
  const input = `${assetIdentity}${nul}${shardId}`;
  const h1 = storageFnv1a32(input, 0x811c9dc5);
  const h2 = storageFnv1a32(`${shardId}${nul}${assetIdentity}`, 0x9e3779b1);
  const combined = ((h1 >>> 11) * 4294967296) + h2;
  const max53 = 9007199254740992; // 2^53
  return (combined + 1) / (max53 + 1);
}

function normalizeStorageAssetIdentity(asset) {
  const rawPath = String(asset?.logicalPath || '').trim().replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  if (rawPath) return rawPath;
  return String(asset?.assetId || '').trim();
}

function isPrivateOrLocalOnlyAsset(asset, request = {}) {
  const sensitivity = String(request?.sensitivity ?? asset?.sensitivity ?? '').trim().toLowerCase();
  if (sensitivity === 'private' || sensitivity === 'local_only') return true;
  if (request?.localOnly === true || asset?.localOnly === true) return true;
  return false;
}

function isExcludedNonStorageShard(shard) {
  const normalizedProvider = normalizeStorageProvider(shard?.provider);
  if (GRAVITY_STORAGE_EXCLUDED_SET.has(normalizedProvider)) {
    return 'EXCLUDED_NON_STORAGE_PROVIDER';
  }
  if (shard?.ephemeral === true || shard?.metadata?.ephemeral === true || shard?.metadata?.ciOnly === true) {
    return 'EXCLUDED_EPHEMERAL_SHARD';
  }
  return null;
}

export function evaluateStorageFailureDomainDiversity(mirrorShards = []) {
  const active = (mirrorShards || []).filter(
    (s) =>
      s &&
      s.role === 'mirror' &&
      s.enabled !== false &&
      s.writable !== false &&
      s.healthStatus === 'healthy' &&
      !isExcludedNonStorageShard(s)
  );
  const families = new Set();
  const accounts = new Set();
  for (const s of active) {
    if (s.category === 'physical') {
      const workerKey = String(s.workerId || s.shardId || '').trim().toLowerCase();
      if (workerKey) {
        families.add(`physical:${workerKey}`);
        accounts.add(`physical:${workerKey}`);
      }
    } else {
      const fam = s.providerFamily || resolveStorageProviderFamily(s.provider);
      if (fam) families.add(fam);
      const acct = `${fam}:${String(s.accountAlias || s.providerAccountId || s.shardId).trim().toLowerCase()}`;
      accounts.add(acct);
    }
  }
  const mirrorProviderFamilyCount = families.size;
  const mirrorAccountCount = accounts.size;
  const sameProviderMultiAccount = mirrorProviderFamilyCount === 1 && mirrorAccountCount > 1;
  let level = 'none';
  if (mirrorProviderFamilyCount >= 2) level = 'cross_provider';
  else if (sameProviderMultiAccount) level = 'multi_account_same_provider';
  else if (mirrorAccountCount === 1) level = 'single_account';

  return {
    eligibleMirrorShardCount: active.length,
    mirrorAccountCount,
    mirrorProviderFamilyCount,
    sameProviderMultiAccount,
    level,
    providerFamilies: Array.from(families).sort(),
    accounts: Array.from(accounts).sort(),
  };
}

/**
 * Evaluate a single storage shard candidate against Gravity's storage-routing
 * profile hard exclusions, H1/H2 invariants, object size limits, and capacity rules.
 */
export function evaluateStorageCandidateEligibility(shard, request = {}) {
  const {
    role = 'mirror',
    category = '',
    assetSizeBytes = 0,
    sensitivity = null,
    localOnly = false,
    operation = 'write',
    requireWritable = true,
    requireHealthy = true,
    requireVerifiedCapacity = false,
    currentShardId = null,
    projectedUsageByShard = {},
    primaryCloudFamilies = new Set(),
    primaryWorkerIds = new Set(),
    excludedShardIds = new Set(),
    gitSizeLimitBytes = GRAVITY_STORAGE_DEFAULT_GIT_SIZE_LIMIT_BYTES,
  } = request;

  const baseDiag = {
    shardId: shard?.shardId || '',
    provider: shard?.provider || '',
    providerFamily: shard?.providerFamily || resolveStorageProviderFamily(shard?.provider),
    accountAlias: shard?.accountAlias ?? null,
  };

  if (!shard || !shard.shardId) {
    return { eligible: false, reason: 'INVALID_SHARD', diag: baseDiag };
  }

  const excludedSet = excludedShardIds instanceof Set ? excludedShardIds : new Set((excludedShardIds || []).filter(Boolean));
  if (excludedSet.has(shard.shardId)) {
    return { eligible: false, reason: 'EXCLUDED_BY_CALLER', diag: baseDiag };
  }

  const nonStorageReason = isExcludedNonStorageShard(shard);
  if (nonStorageReason) {
    return { eligible: false, reason: nonStorageReason, diag: baseDiag };
  }

  if (role && shard.role !== role) {
    return { eligible: false, reason: `ROLE_MISMATCH:${shard.role || 'unknown'}`, diag: baseDiag };
  }

  if (category && shard.category !== category) {
    return { eligible: false, reason: `CATEGORY_MISMATCH:${shard.category || 'unknown'}`, diag: baseDiag };
  }

  const privateOnly = isPrivateOrLocalOnlyAsset({ sensitivity, localOnly }, { sensitivity, localOnly });
  if (privateOnly && shard.category !== 'physical') {
    return { eligible: false, reason: 'H2_PRIVATE_PHYSICAL_ONLY', diag: baseDiag };
  }

  if (shard.enabled === false) {
    return { eligible: false, reason: 'SHARD_DISABLED', diag: baseDiag };
  }

  const isReadLike = operation === 'read' || operation === 'verify';
  if (!isReadLike && requireWritable && shard.writable === false) {
    return { eligible: false, reason: 'SHARD_READ_ONLY', diag: baseDiag };
  }

  if (requireHealthy && !isReadLike) {
    if (shard.healthStatus !== 'healthy') {
      return { eligible: false, reason: `SHARD_UNHEALTHY:${shard.healthStatus || 'unknown'}`, diag: baseDiag };
    }
  } else if (isReadLike) {
    if (shard.healthStatus === 'offline' || shard.healthStatus === 'error' || shard.healthStatus === 'unreachable') {
      return { eligible: false, reason: `SHARD_UNAVAILABLE:${shard.healthStatus}`, diag: baseDiag };
    }
  }

  // H1 independence check for mirrors
  if (role === 'mirror') {
    const cloudFams = primaryCloudFamilies instanceof Set ? primaryCloudFamilies : new Set(primaryCloudFamilies || []);
    const workerIds = primaryWorkerIds instanceof Set ? primaryWorkerIds : new Set(primaryWorkerIds || []);
    if (shard.category === 'physical') {
      const wId = String(shard.workerId || '').trim().toLowerCase();
      if (!wId) {
        return { eligible: false, reason: 'MISSING_WORKER_ID', diag: baseDiag };
      }
      if (workerIds.has(wId)) {
        return { eligible: false, reason: 'H1_PHYSICAL_WORKER_OVERLAP', diag: baseDiag };
      }
    } else {
      const mFam = shard.providerFamily || resolveStorageProviderFamily(shard.provider);
      if (cloudFams.has(mFam)) {
        return { eligible: false, reason: 'H1_PROVIDER_FAMILY_OVERLAP', diag: baseDiag };
      }
    }
  }

  if (isReadLike) {
    return {
      eligible: true,
      reason: null,
      diag: baseDiag,
      tier: shard.healthStatus === 'healthy' ? 1 : 2,
      weight: 1.0,
      capacityVerified: shard.capacityStatus === 'verified',
      effectiveAvailableBytes:
        typeof shard.quotaAvailableBytes === 'number' && Number.isFinite(shard.quotaAvailableBytes)
          ? shard.quotaAvailableBytes
          : null,
    };
  }

  // Provider-specific object size limit check
  const customMaxBytes = Number(shard.metadata?.maxObjectBytes);
  const effectiveMaxBytes =
    Number.isFinite(customMaxBytes) && customMaxBytes > 0
      ? customMaxBytes
      : shard.category === 'git'
        ? gitSizeLimitBytes
        : null;
  if (effectiveMaxBytes !== null && assetSizeBytes > effectiveMaxBytes) {
    return { eligible: false, reason: 'EXCEEDS_PROVIDER_OBJECT_LIMIT', diag: baseDiag };
  }

  // Capacity check (never fabricate unknown capacity)
  const isCurrentShard = Boolean(currentShardId && currentShardId === shard.shardId);
  const projectedAdded = Math.max(0, Number(projectedUsageByShard?.[shard.shardId] || 0));
  const hasVerifiedCapacity =
    shard.capacityStatus === 'verified' &&
    typeof shard.quotaAvailableBytes === 'number' &&
    Number.isFinite(shard.quotaAvailableBytes);

  let tier = 2; // Tier 2 = unverified capacity
  let weight = 1.0;
  let effectiveAvailableBytes = null;

  if (hasVerifiedCapacity) {
    effectiveAvailableBytes = Math.max(0, shard.quotaAvailableBytes - projectedAdded);
    const requiredAdditionalBytes = isCurrentShard ? 0 : assetSizeBytes;
    if (effectiveAvailableBytes < requiredAdditionalBytes) {
      return { eligible: false, reason: 'INSUFFICIENT_CAPACITY', diag: baseDiag };
    }
    tier = 1; // Tier 1 = verified sufficient capacity
    const basisBytes = effectiveAvailableBytes + (isCurrentShard ? assetSizeBytes : 0);
    const basisMb = Math.max(1, basisBytes / (1024 * 1024));
    weight = Math.log2(basisMb + 2);
  } else if (requireVerifiedCapacity) {
    return { eligible: false, reason: 'CAPACITY_UNVERIFIED', diag: baseDiag };
  }

  return {
    eligible: true,
    reason: null,
    diag: baseDiag,
    tier,
    weight,
    capacityVerified: hasVerifiedCapacity,
    effectiveAvailableBytes,
  };
}

/**
 * Dedicated Gravity Storage-Routing Profile placement entrypoint.
 *
 * Supports both:
 * - role='primary': owner-controlled Primary Hydrive selection (honors pinned/preferred shard,
 *   H2 private physical-only, capacity, health, no extra primary clones).
 * - role='mirror': deterministic order-independent Capacity-Aware Weighted Rendezvous Hashing
 *   (weighted_rendezvous_v1) with H1 failure-domain independence, H2 private enforcement,
 *   minimal churn, and deterministic tie-breaking.
 */
export function routeStoragePlacement(input = {}) {
  const {
    role = 'mirror',
    asset = {},
    category: explicitCategory = null,
    sensitivity = null,
    localOnly = false,
    primaryShard = null,
    primaryShards = [],
    mirrorShards = [],
    shards = [],
    preferredShardId = null,
    currentMirrorShardId = null,
    projectedUsageByShard = {},
    requireVerifiedCapacity = false,
    gitSizeLimitBytes = GRAVITY_STORAGE_DEFAULT_GIT_SIZE_LIMIT_BYTES,
    excludeShardIds = [],
  } = input;

  const assetIdentity = normalizeStorageAssetIdentity(asset);
  const privateOnly = isPrivateOrLocalOnlyAsset(asset, { sensitivity, localOnly });
  const rawCategory = String(
    explicitCategory || asset?.classificationCategory || primaryShard?.category || ''
  ).trim().toLowerCase();
  const category = privateOnly ? 'physical' : rawCategory;
  const assetSizeBytes = Math.max(0, Number(asset?.sizeBytes ?? 0) || 0);
  const excludedSet = new Set((excludeShardIds || []).filter(Boolean));

  const allPrimaryPool = [
    ...(primaryShards || []),
    ...(shards || []).filter((s) => s && s.role === 'primary'),
  ].filter(Boolean);
  const dedupPrimaryById = new Map();
  for (const p of allPrimaryPool) {
    if (p?.shardId && !dedupPrimaryById.has(p.shardId)) dedupPrimaryById.set(p.shardId, p);
  }
  const uniquePrimaryShards = Array.from(dedupPrimaryById.values());

  const allMirrorPool = [
    ...(mirrorShards || []),
    ...(shards || []).filter((s) => s && s.role === 'mirror'),
  ].filter(Boolean);
  const dedupMirrorById = new Map();
  for (const m of allMirrorPool) {
    if (m?.shardId && !dedupMirrorById.has(m.shardId)) dedupMirrorById.set(m.shardId, m);
  }
  const uniqueMirrorShards = Array.from(dedupMirrorById.values());

  if (role === 'primary') {
    const categoryPrimaries = uniquePrimaryShards.filter((s) =>
      category ? s.category === category : true
    );
    const eligibleScored = [];
    const ineligibleShards = [];

    for (const shard of categoryPrimaries) {
      const check = evaluateStorageCandidateEligibility(shard, {
        role: 'primary',
        category: category || shard.category,
        assetSizeBytes,
        sensitivity: sensitivity ?? asset?.sensitivity ?? null,
        localOnly: localOnly || asset?.localOnly === true,
        operation: 'write',
        requireWritable: true,
        requireHealthy: true,
        requireVerifiedCapacity,
        currentShardId: preferredShardId || asset?.primaryShardId || null,
        projectedUsageByShard,
        excludedShardIds: excludedSet,
        gitSizeLimitBytes,
      });

      if (!check.eligible) {
        ineligibleShards.push({ ...check.diag, reason: check.reason });
        continue;
      }

      const isPinned = Boolean(preferredShardId && shard.shardId === preferredShardId);
      eligibleScored.push({
        shard,
        isPinned,
        tier: check.tier,
        weight: check.weight,
        hrwScore: check.weight,
        capacityVerified: check.capacityVerified,
        effectiveAvailableBytes: check.effectiveAvailableBytes,
        priority: Number(shard.priority ?? 100),
      });
    }

    eligibleScored.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.tier !== b.tier) return a.tier - b.tier;
      return String(a.shard.shardId).localeCompare(String(b.shard.shardId));
    });
    ineligibleShards.sort((a, b) => String(a.shardId).localeCompare(String(b.shardId)));

    const rankedCandidates = eligibleScored.map((entry) => entry.shard);
    const selected = eligibleScored.length > 0 ? eligibleScored[0] : null;

    return {
      engine: 'gravity',
      profileId: GRAVITY_STORAGE_PROFILE_ID,
      algorithm: GRAVITY_STORAGE_PLACEMENT_ALGORITHM,
      role: 'primary',
      assetIdentity,
      category,
      selectedShard: selected ? selected.shard : null,
      selectedCapacityVerified: selected ? selected.capacityVerified : false,
      selectedScore: selected ? Number(selected.hrwScore.toFixed(6)) : null,
      rankedCandidates,
      ineligibleShards,
      failureDomainDiversity: evaluateStorageFailureDomainDiversity(
        uniqueMirrorShards.filter((s) => !category || s.category === category)
      ),
    };
  }

  // role === 'mirror': collect all primary failure domains to enforce H1 independence
  const primaryList = [...uniquePrimaryShards, ...(primaryShard ? [primaryShard] : [])].filter(Boolean);
  const primaryCloudFamilies = new Set();
  const primaryWorkerIds = new Set();
  for (const p of primaryList) {
    if (p.category === 'physical') {
      if (p.workerId) primaryWorkerIds.add(String(p.workerId).trim().toLowerCase());
    } else {
      const fam = p.providerFamily || resolveStorageProviderFamily(p.provider);
      if (fam) primaryCloudFamilies.add(fam);
    }
  }

  const eligibleScored = [];
  const ineligibleShards = [];
  const categoryMirrors = uniqueMirrorShards.filter((s) => s && s.role === 'mirror' && (!category || s.category === category));

  for (const shard of categoryMirrors) {
    const check = evaluateStorageCandidateEligibility(shard, {
      role: 'mirror',
      category: category || shard.category,
      assetSizeBytes,
      sensitivity: sensitivity ?? asset?.sensitivity ?? null,
      localOnly: localOnly || asset?.localOnly === true,
      operation: 'write',
      requireWritable: true,
      requireHealthy: true,
      requireVerifiedCapacity,
      currentShardId: currentMirrorShardId || null,
      projectedUsageByShard,
      primaryCloudFamilies,
      primaryWorkerIds,
      excludedShardIds: excludedSet,
      gitSizeLimitBytes,
    });

    if (!check.eligible) {
      ineligibleShards.push({ ...check.diag, reason: check.reason });
      continue;
    }

    const u = deterministicStorageUnitFloat(assetIdentity || 'default', shard.shardId);
    // Weighted Rendezvous Hashing: score = -weight / ln(u) (since u in (0,1), ln(u) < 0, score > 0)
    const hrwScore = u >= 1 ? check.weight * 1e9 : -check.weight / Math.log(u);

    eligibleScored.push({
      shard,
      tier: check.tier,
      weight: check.weight,
      hrwScore,
      capacityVerified: check.capacityVerified,
      effectiveAvailableBytes: check.effectiveAvailableBytes,
      priority: Number(shard.priority ?? 100),
    });
  }

  eligibleScored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (Math.abs(b.hrwScore - a.hrwScore) > 1e-12) return b.hrwScore - a.hrwScore;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return String(a.shard.shardId).localeCompare(String(b.shard.shardId));
  });

  ineligibleShards.sort((a, b) => String(a.shardId).localeCompare(String(b.shardId)));

  const rankedCandidates = eligibleScored.map((entry) => entry.shard);
  const selected = eligibleScored.length > 0 ? eligibleScored[0] : null;

  return {
    engine: 'gravity',
    profileId: GRAVITY_STORAGE_PROFILE_ID,
    algorithm: GRAVITY_STORAGE_PLACEMENT_ALGORITHM,
    role: 'mirror',
    assetIdentity,
    category,
    selectedShard: selected ? selected.shard : null,
    selectedCapacityVerified: selected ? selected.capacityVerified : false,
    selectedScore: selected ? Number(selected.hrwScore.toFixed(6)) : null,
    rankedCandidates,
    ineligibleShards,
    failureDomainDiversity: evaluateStorageFailureDomainDiversity(categoryMirrors),
  };
}

/**
 * Deterministic batch mirror distribution through Gravity's storage-routing profile.
 * Assets are processed in canonical sorted order (logicalPath asc, assetId asc)
 * so batch capacity reservation is 100% deterministic and order-independent.
 */
export function planStorageDistribution(input = {}) {
  const {
    assets = [],
    primaryShards = [],
    mirrorShards = [],
    requireVerifiedCapacity = false,
    gitSizeLimitBytes = GRAVITY_STORAGE_DEFAULT_GIT_SIZE_LIMIT_BYTES,
    excludeShardIds = [],
  } = input;

  const activeAssets = (assets || [])
    .filter((a) => a && a.protectionStatus !== 'tombstoned' && a.protectionStatus !== 'deleted')
    .sort((a, b) => {
      const pathCmp = String(a.logicalPath || '').localeCompare(String(b.logicalPath || ''));
      if (pathCmp !== 0) return pathCmp;
      return String(a.assetId || '').localeCompare(String(b.assetId || ''));
    });

  const primaryById = new Map((primaryShards || []).filter(Boolean).map((s) => [s.shardId, s]));
  const projectedUsageByShard = {};
  const placements = [];
  const distributionByShard = {};
  let migrationsNeeded = 0;
  let alignedCount = 0;
  let unprotectedCount = 0;

  for (const asset of activeAssets) {
    const primaryShard = primaryById.get(asset.primaryShardId) || null;
    const decision = routeStoragePlacement({
      role: 'mirror',
      asset,
      category: asset.classificationCategory,
      primaryShard,
      primaryShards,
      mirrorShards,
      currentMirrorShardId: asset.mirrorShardId || null,
      projectedUsageByShard,
      requireVerifiedCapacity,
      gitSizeLimitBytes,
      excludeShardIds,
    });

    const desiredMirrorShardId = decision.selectedShard ? decision.selectedShard.shardId : null;
    const observedMirrorShardId = asset.mirrorShardId || null;
    const needsMigration = Boolean(desiredMirrorShardId && desiredMirrorShardId !== observedMirrorShardId);
    const isUnprotected = !desiredMirrorShardId;

    if (desiredMirrorShardId) {
      distributionByShard[desiredMirrorShardId] = (distributionByShard[desiredMirrorShardId] || 0) + 1;
      if (desiredMirrorShardId !== observedMirrorShardId) {
        projectedUsageByShard[desiredMirrorShardId] =
          (projectedUsageByShard[desiredMirrorShardId] || 0) + Math.max(0, Number(asset.sizeBytes || 0));
      }
    }

    if (isUnprotected) unprotectedCount += 1;
    else if (needsMigration) migrationsNeeded += 1;
    else alignedCount += 1;

    placements.push({
      assetId: asset.assetId,
      logicalPath: asset.logicalPath,
      category: asset.classificationCategory,
      sizeBytes: Number(asset.sizeBytes || 0),
      observedMirrorShardId,
      desiredMirrorShardId,
      needsMigration,
      isUnprotected,
      rankedCandidateShardIds: decision.rankedCandidates.map((s) => s.shardId),
      ineligibleShards: decision.ineligibleShards,
      capacityVerified: decision.selectedCapacityVerified,
      score: decision.selectedScore,
    });
  }

  const failureDomainByCategory = {};
  for (const cat of GRAVITY_STORAGE_CATEGORIES) {
    const catMirrors = (mirrorShards || []).filter((s) => s && s.role === 'mirror' && s.category === cat);
    failureDomainByCategory[cat] = evaluateStorageFailureDomainDiversity(catMirrors);
  }

  return {
    engine: 'gravity',
    profileId: GRAVITY_STORAGE_PROFILE_ID,
    algorithm: GRAVITY_STORAGE_PLACEMENT_ALGORITHM,
    totalActiveAssets: activeAssets.length,
    alignedCount,
    migrationsNeeded,
    unprotectedCount,
    distributionByShard,
    failureDomainByCategory,
    placements,
  };
}

/**
 * Route eligible Hydra storage provider operations through Gravity's
 * storage-routing profile (`hydra_storage_v1`).
 */
export function routeStorageOperation(input = {}) {
  const operation = String(input?.operation || '').trim().toLowerCase();
  const baseMeta = {
    engine: 'gravity',
    profileId: GRAVITY_STORAGE_PROFILE_ID,
    algorithm: GRAVITY_STORAGE_PLACEMENT_ALGORITHM,
    operation,
    requiresSha256Verification: true,
    evaluatedAt: new Date(input?.nowMs ?? Date.now()).toISOString(),
  };

  if (!GRAVITY_STORAGE_OPERATIONS.includes(operation)) {
    return {
      ...baseMeta,
      allowed: false,
      blockedReason: `UNSUPPORTED_STORAGE_OPERATION:${operation || 'empty'}`,
    };
  }

  const shards = input.shards || [];
  const primaryShards = input.primaryShards || shards.filter((s) => s && s.role === 'primary');
  const mirrorShards = input.mirrorShards || shards.filter((s) => s && s.role === 'mirror');
  const shardById = new Map([...shards, ...primaryShards, ...mirrorShards].filter(Boolean).map((s) => [s.shardId, s]));
  const excludedSet = new Set((input.excludeShardIds || []).filter(Boolean));

  if (operation === 'write') {
    const primaryDecision = routeStoragePlacement({
      ...input,
      role: 'primary',
      primaryShards,
      mirrorShards,
      preferredShardId: input.preferredPrimaryShardId || input.asset?.primaryShardId || null,
    });
    const chosenPrimary = primaryDecision.selectedShard;
    const mirrorDecision = routeStoragePlacement({
      ...input,
      role: 'mirror',
      primaryShard: chosenPrimary,
      primaryShards,
      mirrorShards,
      currentMirrorShardId: input.currentMirrorShardId || input.asset?.mirrorShardId || null,
    });

    const allowed = Boolean(chosenPrimary);
    return {
      ...baseMeta,
      allowed,
      blockedReason: allowed ? null : 'NO_ELIGIBLE_PRIMARY_SHARD',
      primary: primaryDecision,
      mirror: mirrorDecision,
      primaryShard: chosenPrimary,
      mirrorShard: mirrorDecision.selectedShard,
      mirrorFallbackChain: mirrorDecision.rankedCandidates,
      mandatoryPrimaryHydrive: true,
    };
  }

  if (operation === 'replicate' || operation === 'sync') {
    const primaryShard =
      input.primaryShard ||
      (input.asset?.primaryShardId ? shardById.get(input.asset.primaryShardId) || null : null);
    const mirrorDecision = routeStoragePlacement({
      ...input,
      role: 'mirror',
      primaryShard,
      primaryShards,
      mirrorShards,
      currentMirrorShardId: input.currentMirrorShardId || input.asset?.mirrorShardId || null,
    });
    return {
      ...baseMeta,
      allowed: Boolean(mirrorDecision.selectedShard),
      blockedReason: mirrorDecision.selectedShard ? null : 'NO_ELIGIBLE_MIRROR_SHARD',
      primaryShard,
      mirror: mirrorDecision,
      mirrorShard: mirrorDecision.selectedShard,
      mirrorFallbackChain: mirrorDecision.rankedCandidates,
    };
  }

  if (operation === 'read' || operation === 'verify' || operation === 'heal' || operation === 'restore') {
    const asset = input.asset || {};
    const preferMirror = operation === 'restore' || input.preferMirror === true;
    const rawCandidates = [];
    const seenKeys = new Set();

    const pushReplica = (role, shardId, objectKey, verifiedAt = null) => {
      if (!shardId || !objectKey) return;
      const dedupeKey = `${shardId}::${objectKey}`;
      if (seenKeys.has(dedupeKey)) return;
      seenKeys.add(dedupeKey);
      const shard = shardById.get(shardId) || null;
      rawCandidates.push({
        role,
        shardId,
        objectKey,
        shard,
        verifiedAt: verifiedAt || null,
      });
    };

    if (preferMirror) {
      pushReplica('mirror', asset.mirrorShardId, asset.mirrorObjectKey, asset.mirrorVerifiedAt);
      for (const replica of input.replicas || asset.replicas || []) {
        if (replica?.role === 'mirror') {
          pushReplica('mirror', replica.shardId, replica.objectKey, replica.verifiedAt);
        }
      }
      pushReplica('primary', asset.primaryShardId, asset.primaryObjectKey, asset.primaryVerifiedAt);
    } else {
      pushReplica('primary', asset.primaryShardId, asset.primaryObjectKey, asset.primaryVerifiedAt);
      pushReplica('mirror', asset.mirrorShardId, asset.mirrorObjectKey, asset.mirrorVerifiedAt);
    }

    for (const replica of input.replicas || asset.replicas || []) {
      pushReplica(replica?.role || 'mirror', replica?.shardId, replica?.objectKey, replica?.verifiedAt);
    }

    const orderedSources = [];
    const ineligibleSources = [];

    for (const entry of rawCandidates) {
      if (!entry.shard) {
        ineligibleSources.push({
          shardId: entry.shardId,
          role: entry.role,
          objectKey: entry.objectKey,
          reason: 'SHARD_NOT_FOUND',
        });
        continue;
      }
      const check = evaluateStorageCandidateEligibility(entry.shard, {
        role: entry.shard.role,
        category: entry.shard.category,
        sensitivity: input.sensitivity ?? asset?.sensitivity ?? null,
        localOnly: input.localOnly === true || asset?.localOnly === true,
        operation: 'read',
        requireWritable: false,
        requireHealthy: false,
        excludedShardIds: excludedSet,
      });
      if (!check.eligible) {
        ineligibleSources.push({
          shardId: entry.shardId,
          role: entry.role,
          objectKey: entry.objectKey,
          provider: entry.shard.provider,
          reason: check.reason,
        });
        continue;
      }
      const roleRank = preferMirror
        ? entry.role === 'mirror'
          ? 0
          : entry.role === 'primary'
            ? 1
            : 2
        : entry.role === 'primary'
          ? 0
          : entry.role === 'mirror'
            ? 1
            : 2;
      orderedSources.push({
        ...entry,
        roleRank,
        healthRank: check.tier,
        verifiedRank: entry.verifiedAt ? 0 : 1,
        priority: Number(entry.shard.priority ?? 100),
      });
    }

    orderedSources.sort((a, b) => {
      if (a.roleRank !== b.roleRank) return a.roleRank - b.roleRank;
      if (a.healthRank !== b.healthRank) return a.healthRank - b.healthRank;
      if (a.verifiedRank !== b.verifiedRank) return a.verifiedRank - b.verifiedRank;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return String(a.shardId).localeCompare(String(b.shardId));
    });

    let targetPrimary = null;
    let targetMirror = null;
    if (operation === 'restore' || operation === 'heal') {
      targetPrimary = routeStoragePlacement({
        ...input,
        role: 'primary',
        primaryShards,
        mirrorShards,
        preferredShardId: asset.primaryShardId || null,
      });
      targetMirror = routeStoragePlacement({
        ...input,
        role: 'mirror',
        primaryShard: targetPrimary.selectedShard,
        primaryShards,
        mirrorShards,
        currentMirrorShardId: asset.mirrorShardId || null,
      });
    }

    return {
      ...baseMeta,
      allowed: orderedSources.length > 0,
      blockedReason: orderedSources.length > 0 ? null : 'NO_ELIGIBLE_REPLICA_SOURCE',
      orderedSources,
      selectedSource: orderedSources.length > 0 ? orderedSources[0] : null,
      ineligibleSources,
      ...(targetPrimary ? { targetPrimary } : {}),
      ...(targetMirror ? { targetMirror } : {}),
    };
  }

  if (operation === 'delete') {
    const retainMirrorOnDelete = input.retainMirrorOnDelete !== false;
    return {
      ...baseMeta,
      allowed: true,
      blockedReason: null,
      tombstoneRequired: true,
      mirrorDeleteStatus: retainMirrorOnDelete ? 'retained' : 'pending_purge',
      lastVerifiedBackupProtected: retainMirrorOnDelete,
    };
  }

  if (operation === 'retire_mirror') {
    const oldMirrorShardId = input.oldMirrorShardId || null;
    const replacementShardId = input.replacementShardId || null;
    const replacementVerified = input.replacementVerified === true;
    const replacementExists = input.replacementExists !== false;
    const replacementChecksumMatches = input.replacementChecksumMatches !== false;
    const replacementSizeMatches = input.replacementSizeMatches !== false;

    if (!oldMirrorShardId) {
      return {
        ...baseMeta,
        allowed: false,
        blockedReason: 'MISSING_OLD_MIRROR_SHARD',
        lastVerifiedBackupProtected: true,
      };
    }
    if (replacementShardId && replacementShardId === oldMirrorShardId) {
      return {
        ...baseMeta,
        allowed: false,
        blockedReason: 'NO_OP_SAME_MIRROR_SHARD',
        lastVerifiedBackupProtected: true,
      };
    }
    if (
      !replacementShardId ||
      !replacementVerified ||
      !replacementExists ||
      !replacementChecksumMatches ||
      !replacementSizeMatches
    ) {
      return {
        ...baseMeta,
        allowed: false,
        blockedReason: 'LAST_VERIFIED_BACKUP_PROTECTED',
        lastVerifiedBackupProtected: true,
        detail:
          'Refusing to retire old mirror copy before a replacement mirror copy is independently verified (exists, size, and SHA-256 checksum).',
      };
    }
    return {
      ...baseMeta,
      allowed: true,
      blockedReason: null,
      lastVerifiedBackupProtected: true,
      oldMirrorShardId,
      replacementShardId,
    };
  }

  if (operation === 'redistribute') {
    const plan = planStorageDistribution(input);
    return {
      ...baseMeta,
      allowed: true,
      blockedReason: null,
      copyAndVerifyBeforeRetire: true,
      lastVerifiedBackupProtected: true,
      plan,
    };
  }

  return {
    ...baseMeta,
    allowed: false,
    blockedReason: `UNSUPPORTED_STORAGE_OPERATION:${operation}`,
  };
}
