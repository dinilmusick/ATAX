/**
 * Hydra Account-Wide Inventory, Canonical Logical Asset Hierarchy,
 * Cross-Class Intra-Drive Backup Plane, and Honest Two-Plane Health Contract.
 *
 * Pure, runtime-agnostic (Cloudflare Workers + Node + Browser) domain rules:
 *  - Normalized shard classes (`git`, `bucket`, `database`, `physical`).
 *  - Strict cross-class intra-drive compatibility (same normalized class is FORBIDDEN).
 *  - Persisted default eligibility rules (GitHub repos default-eligible; bucket/DB opt-in;
 *    generated backup copies excluded from recursion by default).
 *  - Deterministic, collision-safe, traversal-safe path normalization & manifest construction.
 *  - Distinct failure/state classification (never conflates auth/rate-limit/transient errors
 *    with true provider deletion).
 *  - Honest two-plane health & coverage aggregation (one plane never masks the other;
 *    unknown capacity/adapter/verification never reports top-level `healthy`).
 */

export const HYDRA_SHARD_CLASSES = Object.freeze(['git', 'bucket', 'database', 'physical']);

export const HYDRA_ASSET_KINDS = Object.freeze([
  'repository',
  'folder',
  'file',
  'database_export',
  'bucket',
  'backup_manifest',
]);

export const HYDRA_INTRA_BACKUP_ROOT_PREFIX = '_hydrive_intra_backup';
export const HYDRA_INTER_MIRROR_ROOT_PREFIX = '_hydrive_mirror';

/**
 * Normalized cross-class compatibility matrix for intra-drive backup.
 * Key = source normalized shard class; value = ordered preferred target shard classes
 * within the SAME drive. Same-class entries are strictly prohibited.
 */
export const HYDRA_INTRA_DRIVE_COMPATIBILITY_MATRIX = Object.freeze({
  git: Object.freeze(['bucket', 'physical']),
  database: Object.freeze(['git', 'bucket', 'physical']),
  bucket: Object.freeze(['git', 'physical']),
  physical: Object.freeze(['bucket', 'git']),
});

const PROVIDER_TO_SHARD_CLASS = Object.freeze({
  github: 'git',
  gitlab: 'git',
  bitbucket: 'git',
  gitea: 'git',
  git: 'git',
  backblaze_b2: 'bucket',
  backblaze: 'bucket',
  cloudflare_r2: 'bucket',
  tigris: 'bucket',
  s3_compatible: 'bucket',
  aws_s3: 'bucket',
  bucket: 'bucket',
  object_storage: 'bucket',
  supabase_db: 'database',
  supabase: 'database',
  neon: 'database',
  postgres: 'database',
  postgresql: 'database',
  database: 'database',
  atax_remote: 'physical',
  physical: 'physical',
  remote_volume: 'physical',
});

/**
 * Normalize a provider name or category into a canonical Hydra shard class.
 */
export function normalizeHydraShardClass(input) {
  const key = String(input || '').trim().toLowerCase();
  return PROVIDER_TO_SHARD_CLASS[key] || null;
}

/**
 * Check whether an intra-drive backup from `sourceClass` to `targetClass` is valid.
 * Same normalized shard class is ALWAYS forbidden (Git->Git, bucket->bucket, DB->DB).
 */
export function isIntraDriveClassCompatible(sourceClass, targetClass) {
  const src = normalizeHydraShardClass(sourceClass);
  const dst = normalizeHydraShardClass(targetClass);
  if (!src || !dst) return false;
  if (src === dst) return false;
  const allowed = HYDRA_INTRA_DRIVE_COMPATIBILITY_MATRIX[src] || [];
  return allowed.includes(dst);
}

/**
 * Assert cross-class compatibility for intra-drive backup, throwing a deterministic
 * error code when same-class or unsupported mapping is attempted.
 */
export function assertIntraDriveCrossClassCompatibility(sourceClass, targetClass) {
  const src = normalizeHydraShardClass(sourceClass);
  const dst = normalizeHydraShardClass(targetClass);
  if (!src || !dst) {
    const err = new Error(
      `Unsupported intra-drive shard class mapping: ${String(sourceClass)} -> ${String(targetClass)}.`
    );
    err.code = 'INTRA_DRIVE_UNSUPPORTED_CLASS';
    throw err;
  }
  if (src === dst) {
    const err = new Error(
      `Intra-drive backup forbids same-class copying (${src} -> ${dst}). Choose a shard of a different normalized class within the same drive.`
    );
    err.code = 'INTRA_DRIVE_SAME_CLASS_FORBIDDEN';
    throw err;
  }
  if (!isIntraDriveClassCompatible(src, dst)) {
    const err = new Error(
      `Intra-drive backup target class "${dst}" is not compatible with source class "${src}".`
    );
    err.code = 'INTRA_DRIVE_INCOMPATIBLE_CLASS';
    throw err;
  }
  return { sourceClass: src, targetClass: dst };
}

/**
 * Return ordered preferred target shard classes for intra-drive backup of `sourceClass`.
 */
export function getPreferredIntraDriveTargetClasses(sourceClass) {
  const src = normalizeHydraShardClass(sourceClass);
  if (!src) return [];
  return [...(HYDRA_INTRA_DRIVE_COMPATIBILITY_MATRIX[src] || [])];
}

/**
 * Pure FNV-1a 32-bit hex digest (8 hex chars) for deterministic collision-safe suffixes.
 */
export function shortDeterministicHash(input) {
  const str = String(input || '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Detect whether a key/path represents a generated Hydra backup copy or manifest.
 * Used for anti-recursion protection so generated backups never become new source assets.
 */
export function isGeneratedBackupPath(pathOrKey) {
  const normalized = String(pathOrKey || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!normalized) return false;
  return (
    normalized === HYDRA_INTRA_BACKUP_ROOT_PREFIX ||
    normalized.startsWith(`${HYDRA_INTRA_BACKUP_ROOT_PREFIX}/`) ||
    normalized === HYDRA_INTER_MIRROR_ROOT_PREFIX ||
    normalized.startsWith(`${HYDRA_INTER_MIRROR_ROOT_PREFIX}/`) ||
    normalized.includes(`/${HYDRA_INTRA_BACKUP_ROOT_PREFIX}/`) ||
    normalized.includes(`/${HYDRA_INTER_MIRROR_ROOT_PREFIX}/`)
  );
}

/**
 * Evaluate default intra-drive eligibility for a logical asset.
 * - Generated backup copies are excluded by default (anti-recursion).
 * - GitHub / Git repositories are eligible by default.
 * - Bucket folders, bucket files, and database exports require explicit user opt-in.
 */
export function evaluateDefaultIntraDriveEligibility(asset) {
  const sourceClass = normalizeHydraShardClass(asset?.sourceShardClass || asset?.category || asset?.provider);
  const assetKind = String(asset?.assetKind || '').trim().toLowerCase();
  const isBackupCopy = Boolean(
    asset?.isBackupCopy ||
      isGeneratedBackupPath(asset?.logicalPath || '') ||
      isGeneratedBackupPath(asset?.sourceLocator || '')
  );

  if (isBackupCopy) {
    return {
      eligible: false,
      policySource: 'system_excluded',
      policyReason: 'Generated backup copies and manifests are excluded from recursive intra-drive backup by default.',
      sourceShardClass: sourceClass || 'bucket',
      defaultTargetClasses: [],
    };
  }

  if (assetKind === 'repository' || sourceClass === 'git') {
    return {
      eligible: true,
      policySource: 'default_policy',
      policyReason: 'Git repositories are eligible for cross-class intra-drive backup by default.',
      sourceShardClass: 'git',
      defaultTargetClasses: getPreferredIntraDriveTargetClasses('git'),
    };
  }

  return {
    eligible: false,
    policySource: 'default_policy',
    policyReason: 'Asset requires explicit user opt-in for cross-class intra-drive backup.',
    sourceShardClass: sourceClass || 'bucket',
    defaultTargetClasses: sourceClass ? getPreferredIntraDriveTargetClasses(sourceClass) : [],
  };
}

/**
 * Normalize and escape a single path segment deterministically and safely.
 * Prevents path traversal (`..`, `.`, null bytes, control chars) and appends a short
 * deterministic hash suffix whenever normalization alters the segment to prevent collisions.
 */
export function sanitizeHydraPathSegment(segment, fallback = 'item') {
  const raw = String(segment || '').replace(/\0/g, '').trim();
  if (!raw || raw === '.' || raw === '..') {
    return `${fallback}-${shortDeterministicHash(raw || fallback)}`;
  }
  const safe = raw
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 96);

  if (!safe) {
    return `${fallback}-${shortDeterministicHash(raw)}`;
  }
  if (safe !== raw) {
    return `${safe}-${shortDeterministicHash(raw)}`;
  }
  return safe;
}

/**
 * Normalize a relative logical path into collision-safe, traversal-safe segments.
 */
export function normalizeDeterministicLogicalPath(rawPath) {
  const input = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!input) return 'root';
  const rawSegments = input.split('/').filter((s) => s.length > 0);
  const safeSegments = rawSegments.map((seg) => sanitizeHydraPathSegment(seg, 'seg'));
  return safeSegments.join('/');
}

/**
 * Build deterministic, collision-safe destination mapping for an intra-drive backup.
 */
export function buildIntraDriveDestinationMapping(params) {
  const { sourceClass, targetClass } = assertIntraDriveCrossClassCompatibility(
    params.sourceClass,
    params.targetClass
  );
  const accountSeg = sanitizeHydraPathSegment(params.accountAlias || 'default', 'acct');
  const assetKey = String(params.logicalAssetId || params.sourceLocator || params.assetName || 'asset');
  const assetSlug = sanitizeHydraPathSegment(params.assetName || params.sourceLocator || assetKey, sourceClass);
  const stableSuffix = shortDeterministicHash(`${sourceClass}:${params.sourceProvider || ''}:${accountSeg}:${assetKey}`);

  let destinationPrefix;
  let payloadRelativePath;

  if (sourceClass === 'git' && targetClass === 'bucket') {
    destinationPrefix = `${HYDRA_INTRA_BACKUP_ROOT_PREFIX}/git/${accountSeg}/${assetSlug}-${stableSuffix}`;
    payloadRelativePath = 'snapshot/repository.bundle.json';
  } else if (sourceClass === 'database' && targetClass === 'git') {
    destinationPrefix = `${HYDRA_INTRA_BACKUP_ROOT_PREFIX}/database/${accountSeg}/${assetSlug}-${stableSuffix}`;
    payloadRelativePath = 'export/table_snapshot.json';
  } else if (sourceClass === 'bucket' && targetClass === 'git') {
    const normalizedSubPath = normalizeDeterministicLogicalPath(params.logicalPath || params.assetName || 'object');
    destinationPrefix = `${HYDRA_INTRA_BACKUP_ROOT_PREFIX}/bucket/${accountSeg}/${normalizedSubPath}-${stableSuffix}`;
    payloadRelativePath = 'payload/content.bin';
  } else {
    destinationPrefix = `${HYDRA_INTRA_BACKUP_ROOT_PREFIX}/${sourceClass}-to-${targetClass}/${accountSeg}/${assetSlug}-${stableSuffix}`;
    payloadRelativePath = 'payload/snapshot.bin';
  }

  return {
    sourceClass,
    targetClass,
    destinationPrefix,
    manifestObjectKey: `${destinationPrefix}/manifest.json`,
    payloadObjectKey: `${destinationPrefix}/${payloadRelativePath}`,
  };
}

/**
 * Build a secret-free JSON manifest for an intra-drive backup placement.
 */
export function buildIntraDriveBackupManifest(params) {
  const { sourceClass, targetClass } = assertIntraDriveCrossClassCompatibility(
    params.sourceClass,
    params.targetClass
  );
  return {
    schemaVersion: 'hydra.intra_drive_manifest.v1',
    plane: 'intra_drive',
    driveId: String(params.driveId || ''),
    logicalAssetId: String(params.logicalAssetId || ''),
    assetKind: String(params.assetKind || 'file'),
    assetName: String(params.assetName || ''),
    logicalPath: String(params.logicalPath || ''),
    parentAssetId: params.parentAssetId || null,
    source: {
      shardId: params.sourceShardId || null,
      shardClass: sourceClass,
      provider: String(params.sourceProvider || ''),
      accountAlias: String(params.sourceAccountAlias || ''),
      providerResourceId: params.sourceProviderResourceId || null,
      locator: String(params.sourceLocator || ''),
      revision: params.sourceRevision || null,
    },
    destination: {
      shardId: params.targetShardId || null,
      shardClass: targetClass,
      provider: String(params.targetProvider || ''),
      accountAlias: String(params.targetAccountAlias || ''),
      destinationPrefix: String(params.destinationPrefix || ''),
      manifestObjectKey: String(params.manifestObjectKey || ''),
      payloadObjectKey: String(params.payloadObjectKey || ''),
    },
    integrity: {
      contentSha256: String(params.contentSha256 || ''),
      sizeBytes: Number(params.sizeBytes || 0),
      mimeType: String(params.mimeType || 'application/octet-stream'),
    },
    lineage: {
      isBackupCopy: true,
      originAssetId: String(params.logicalAssetId || ''),
      backupPlane: 'intra_drive',
      excludeFromRecursiveBackup: true,
    },
    capturedAt: params.capturedAt || new Date().toISOString(),
    restoreInstructions: {
      strategy:
        sourceClass === 'git'
          ? 'restore_git_snapshot_from_bucket_manifest'
          : sourceClass === 'database'
            ? 'restore_database_export_from_git_manifest'
            : 'restore_bucket_object_from_cross_class_manifest',
      verifySha256BeforeRestore: true,
      payloadObjectKey: String(params.payloadObjectKey || ''),
      targetSourceLocator: String(params.sourceLocator || ''),
      targetAssetKind: String(params.assetKind || 'file'),
    },
  };
}

/**
 * Deterministic, DNS/S3-safe, collision-resistant managed bucket name for an empty account.
 * Repeated onboarding for the same (provider, accountAlias, driveId) always yields the same name.
 */
export function buildManagedHydriveBucketName(provider, accountAlias, driveId = 'primary') {
  const normProvider = String(provider || 'bucket')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 12);
  const normAlias = String(accountAlias || 'acct')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);
  const digest = shortDeterministicHash(`${provider}:${accountAlias}:${driveId}`);
  const raw = `hydrive-${normProvider}-${normAlias}-${digest}`
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
  return raw;
}

/**
 * Classify provider API errors distinctly so transient/auth/rate-limit failures are
 * NEVER conflated with true resource deletion.
 */
export function classifyProviderInventoryFailure(statusCode, errorCode = '', message = '') {
  const code = String(errorCode || '').toUpperCase();
  const msg = String(message || '').toLowerCase();
  const status = Number(statusCode || 0);

  if (status === 401 || code.includes('AUTH') || code.includes('INVALID_CREDENTIAL') || msg.includes('unauthorized')) {
    return { resourceStatus: 'auth_error', retryable: false, isDeletionSignal: false, errorCode: 'AUTH_ERROR' };
  }
  if (
    msg.includes('suspended') ||
    msg.includes('account_suspended') ||
    code.includes('SUSPENDED')
  ) {
    return { resourceStatus: 'suspended', retryable: false, isDeletionSignal: false, errorCode: 'ACCOUNT_SUSPENDED' };
  }
  if (status === 403 || code.includes('FORBIDDEN') || code.includes('PERMISSION') || msg.includes('access denied')) {
    return { resourceStatus: 'inaccessible', retryable: false, isDeletionSignal: false, errorCode: 'PERMISSION_DENIED' };
  }
  if (status === 429 || code.includes('RATE_LIMIT') || msg.includes('too many requests')) {
    return { resourceStatus: 'rate_limited', retryable: true, isDeletionSignal: false, errorCode: 'RATE_LIMITED' };
  }
  if (status === 404 || code === 'NOT_FOUND' || code === 'NO_SUCH_BUCKET') {
    return { resourceStatus: 'missing_unconfirmed', retryable: true, isDeletionSignal: true, errorCode: 'NOT_FOUND' };
  }
  return {
    resourceStatus: 'unknown',
    retryable: true,
    isDeletionSignal: false,
    errorCode: code || 'TRANSIENT_PROVIDER_ERROR',
  };
}

/**
 * Honest two-plane health & coverage evaluator.
 * - Inter-drive health and intra-drive health are computed independently.
 * - Top-level status CANNOT be `healthy` if:
 *   * any logical user asset is uncovered in inter-drive replication,
 *   * any eligible asset has a failed/unverified/pending intra-drive backup,
 *   * any discovered provider resource has auth/inaccessible/rate-limit/error status,
 *   * any active shard has unknown capacity or unsupported adapter.
 */
export function evaluateTwoPlaneDriveHealth(input) {
  const userAssets = Array.isArray(input?.logicalAssets)
    ? input.logicalAssets.filter((a) => !a.isBackupCopy && a.protectionStatus !== 'deleted' && a.protectionStatus !== 'tombstoned')
    : [];
  const interDrivePlacements = Array.isArray(input?.interDrivePlacements) ? input.interDrivePlacements : [];
  const intraDrivePolicies = Array.isArray(input?.intraDrivePolicies) ? input.intraDrivePolicies : [];
  const intraDrivePlacements = Array.isArray(input?.intraDrivePlacements) ? input.intraDrivePlacements : [];
  const providerResources = Array.isArray(input?.providerResources) ? input.providerResources : [];
  const shards = Array.isArray(input?.shards) ? input.shards.filter((s) => s.enabled !== false) : [];

  // Inter-drive coverage (primary -> backup drive)
  const verifiedInterByAsset = new Set();
  for (const p of interDrivePlacements) {
    if (p.laneKey && p.laneKey !== 'primary' && p.placementState === 'aligned' && p.verifiedAt) {
      verifiedInterByAsset.add(p.assetId);
    }
  }
  const interTotal = userAssets.length;
  const interVerified = userAssets.filter(
    (a) => verifiedInterByAsset.has(a.assetId) || (a.protectionStatus === 'protected' && Boolean(a.mirrorVerifiedAt))
  ).length;
  const interUncovered = Math.max(0, interTotal - interVerified);
  const interStatus =
    interTotal === 0
      ? shards.length === 0
        ? 'unconfigured'
        : 'healthy'
      : interUncovered === 0
        ? 'healthy'
        : 'degraded';

  // Intra-drive coverage (same drive, cross-class)
  const eligiblePolicies = intraDrivePolicies.filter((p) => p.eligible === true);
  const intraPlacementByAsset = new Map();
  for (const p of intraDrivePlacements) {
    intraPlacementByAsset.set(p.assetId, p);
  }
  let intraVerified = 0;
  let intraPendingDestination = 0;
  let intraPendingBackup = 0;
  let intraFailed = 0;
  for (const pol of eligiblePolicies) {
    const plc = intraPlacementByAsset.get(pol.assetId);
    if (pol.status === 'pending_destination' || plc?.placementState === 'pending_destination') {
      intraPendingDestination += 1;
    } else if (plc && plc.placementState === 'verified' && plc.verificationStatus === 'verified' && plc.verifiedAt) {
      intraVerified += 1;
    } else if (plc && (plc.placementState === 'failed' || plc.verificationStatus === 'mismatch' || plc.verificationStatus === 'failed')) {
      intraFailed += 1;
    } else {
      intraPendingBackup += 1;
    }
  }
  const intraStatus =
    eligiblePolicies.length === 0
      ? 'not_applicable'
      : intraFailed > 0
        ? 'degraded'
        : intraPendingDestination > 0 || intraPendingBackup > 0
          ? 'pending'
          : 'healthy';

  // Inventory & shard honesty checks
  const resourceErrors = providerResources.filter((r) =>
    ['auth_error', 'inaccessible', 'rate_limited', 'suspended', 'unknown'].includes(r.status)
  );
  const unknownCapacityShards = shards.filter((s) => s.capacityStatus === 'unknown' || s.capacityStatus === 'error');
  const unsupportedAdapterShards = shards.filter((s) => s.adapterSupported === false);

  const blockers = [];
  if (interUncovered > 0) blockers.push(`${interUncovered} asset(s) lack verified inter-drive replication.`);
  if (intraFailed > 0) blockers.push(`${intraFailed} eligible asset(s) failed intra-drive backup or verification.`);
  if (intraPendingDestination > 0) {
    blockers.push(`${intraPendingDestination} eligible asset(s) awaiting a compatible cross-class intra-drive destination shard.`);
  }
  if (intraPendingBackup > 0) blockers.push(`${intraPendingBackup} eligible asset(s) pending intra-drive backup.`);
  if (resourceErrors.length > 0) {
    blockers.push(`${resourceErrors.length} discovered provider resource(s) have auth, permission, or API errors.`);
  }
  if (unknownCapacityShards.length > 0) {
    blockers.push(`${unknownCapacityShards.length} active shard(s) have unverified or errored capacity.`);
  }
  if (unsupportedAdapterShards.length > 0) {
    blockers.push(`${unsupportedAdapterShards.length} active shard(s) lack a supported live adapter.`);
  }

  let topLevelStatus = 'healthy';
  if (shards.length === 0) {
    topLevelStatus = 'unconfigured';
  } else if (blockers.length > 0) {
    topLevelStatus = 'degraded';
  }

  return {
    topLevelStatus,
    blockers,
    interDrive: {
      status: interStatus,
      totalAssets: interTotal,
      verifiedAssets: interVerified,
      uncoveredAssets: interUncovered,
    },
    intraDrive: {
      status: intraStatus,
      eligibleAssets: eligiblePolicies.length,
      verifiedAssets: intraVerified,
      pendingDestinationAssets: intraPendingDestination,
      pendingBackupAssets: intraPendingBackup,
      failedAssets: intraFailed,
    },
    inventory: {
      totalResources: providerResources.length,
      activeResources: providerResources.filter((r) => r.status === 'active' || r.status === 'renamed').length,
      errorResources: resourceErrors.length,
      unknownCapacityShards: unknownCapacityShards.length,
      unsupportedAdapterShards: unsupportedAdapterShards.length,
    },
  };
}
