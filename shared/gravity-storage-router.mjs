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
  const input = `${assetIdentity}\\u0000${shardId}`;
  const h1 = storageFnv1a32(input, 0x811c9dc5);
  const h2 = storageFnv1a32(`${shardId}\\u0000${assetIdentity}`, 0x9e3779b1);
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
// __ATAX_TAIL_PLACEHOLDER__
