/**
 * Canonical Hydra / Hydrive Domain Contract & Invariant Engine.
 *
 * Enforces non-negotiable architectural invariants from docs/HYDRA_ARCHITECTURE.md:
 *   - H1: Strict provider-family independence between primary and mirror layouts,
 *         plus distinct enrolled ATAX Remote worker IDs for physical shards.
 *   - H2: Equal usable logical capacity computed dynamically from enabled, healthy,
 *         writable shards with verified capacity. Unknown/stale capacity is never
 *         fabricated or reported as verified zero.
 *   - H3: Zero raw credentials in Hydra records, descriptors, or responses.
 *   - Deterministic, explainable asset classification (git / bucket / physical)
 *     where explicitly private/offline assets NEVER fall back to cloud shards.
 *   - Logical folder -> backend namespace mapping with path-traversal protection.
 */

import {
  hasForbiddenVolumeCredentials,
  normalizeVolumePath,
} from '../../storage-volume-contract.mjs';

export const HYDRA_CATEGORIES = Object.freeze(['git', 'bucket', 'database', 'physical']);
export const HYDRA_DRIVE_NODE_KIND = 'hydra_drive';
export const HYDRA_DRIVE_OPERATIONS = Object.freeze([
  'overview',
  'read',
  'write',
  'list',
  'delete',
  'restore',
  'sync',
]);
export const HYDRA_LAYOUT_ROLES = Object.freeze(['primary', 'mirror']);
export const HYDRA_SYNC_SCHEDULE_MODES = Object.freeze([
  'manual',
  'daily',
  'three_times_daily',
  'custom',
]);
export const HYDRA_DEFAULT_GIT_SIZE_LIMIT_BYTES = 10 * 1024 * 1024; // 10 MiB
export const HYDRA_DEFAULT_CAPACITY_IMBALANCE_THRESHOLD = 0.15; // 15% warning threshold

export const HYDRA_PROVIDER_CATALOG = Object.freeze({
  github: Object.freeze({
    provider: 'github',
    family: 'github',
    category: 'git',
    label: 'GitHub',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  gitlab: Object.freeze({
    provider: 'gitlab',
    family: 'gitlab',
    category: 'git',
    label: 'GitLab',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  bitbucket: Object.freeze({
    provider: 'bitbucket',
    family: 'bitbucket',
    category: 'git',
    label: 'Bitbucket',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  azure_devops: Object.freeze({
    provider: 'azure_devops',
    family: 'azure_devops',
    category: 'git',
    label: 'Azure DevOps',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  gitea: Object.freeze({
    provider: 'gitea',
    family: 'gitea',
    category: 'git',
    label: 'Gitea / Forgejo',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  backblaze_b2: Object.freeze({
    provider: 'backblaze_b2',
    family: 'backblaze',
    category: 'bucket',
    label: 'Backblaze B2',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  cloudflare_r2: Object.freeze({
    provider: 'cloudflare_r2',
    family: 'cloudflare',
    category: 'bucket',
    label: 'Cloudflare R2',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  s3_compatible: Object.freeze({
    provider: 's3_compatible',
    family: 's3_compatible',
    category: 'bucket',
    label: 'S3-Compatible',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  aws_s3: Object.freeze({
    provider: 'aws_s3',
    family: 'aws',
    category: 'bucket',
    label: 'AWS S3',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  tigris: Object.freeze({
    provider: 'tigris',
    family: 'tigris',
    category: 'bucket',
    label: 'Tigris Object Storage',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  firebase_storage: Object.freeze({
    provider: 'firebase_storage',
    family: 'firebase',
    category: 'bucket',
    label: 'Firebase Storage',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  gcs: Object.freeze({
    provider: 'gcs',
    family: 'google_cloud',
    category: 'bucket',
    label: 'Google Cloud Storage',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  supabase_storage: Object.freeze({
    provider: 'supabase_storage',
    family: 'supabase',
    category: 'bucket',
    label: 'Supabase Storage',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  supabase_db: Object.freeze({
    provider: 'supabase_db',
    family: 'supabase',
    category: 'database',
    label: 'Supabase Database (Managed Account)',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  neon: Object.freeze({
    provider: 'neon',
    family: 'neon',
    category: 'database',
    label: 'Neon Serverless Postgres',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  turso: Object.freeze({
    provider: 'turso',
    family: 'turso',
    category: 'database',
    label: 'Turso LibSQL',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  postgres: Object.freeze({
    provider: 'postgres',
    family: 'postgres',
    category: 'database',
    label: 'PostgreSQL',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  planetscale: Object.freeze({
    provider: 'planetscale',
    family: 'planetscale',
    category: 'database',
    label: 'PlanetScale',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  mongodb: Object.freeze({
    provider: 'mongodb',
    family: 'mongodb',
    category: 'database',
    label: 'MongoDB',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  atax_remote: Object.freeze({
    provider: 'atax_remote',
    family: 'atax_remote',
    category: 'physical',
    label: 'ATAX Remote Worker',
    supportsChecksum: true,
    requiresAccountAlias: false,
    requiresWorkerId: true,
  }),
});

const PROVIDER_ALIASES = Object.freeze({
  gh: 'github',
  github: 'github',
  'github-enterprise': 'github',
  gitlab: 'gitlab',
  gl: 'gitlab',
  bitbucket: 'bitbucket',
  bb: 'bitbucket',
  gitea: 'gitea',
  forgejo: 'gitea',
  b2: 'backblaze_b2',
  backblaze: 'backblaze_b2',
  backblaze_b2: 'backblaze_b2',
  'backblaze-b2': 'backblaze_b2',
  r2: 'cloudflare_r2',
  cloudflare: 'cloudflare_r2',
  cloudflare_r2: 'cloudflare_r2',
  'cloudflare-r2': 'cloudflare_r2',
  s3: 'aws_s3',
  aws: 'aws_s3',
  aws_s3: 'aws_s3',
  'aws-s3': 'aws_s3',
  s3_compatible: 's3_compatible',
  's3-compatible': 's3_compatible',
  tigris: 'tigris',
  firebase: 'firebase_storage',
  firebase_storage: 'firebase_storage',
  azure_devops: 'azure_devops',
  ado: 'azure_devops',
  gcs: 'gcs',
  google_cloud: 'gcs',
  google_cloud_storage: 'gcs',
  supabase: 'supabase_db',
  supabase_db: 'supabase_db',
  'supabase-db': 'supabase_db',
  supabase_storage: 'supabase_storage',
  'supabase-storage': 'supabase_storage',
  neon: 'neon',
  neon_db: 'neon',
  'neon-db': 'neon',
  turso: 'turso',
  libsql: 'turso',
  postgres: 'postgres',
  postgresql: 'postgres',
  pg: 'postgres',
  planetscale: 'planetscale',
  mongodb: 'mongodb',
  mongo: 'mongodb',
  atax_remote: 'atax_remote',
  remote_linux: 'atax_remote',
  remote_macos: 'atax_remote',
  remote_windows: 'atax_remote',
  physical: 'atax_remote',
});

const SECRET_VALUE_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/,
  /\bK00[0-9A-Za-z+/=_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

const EXTRA_FORBIDDEN_KEY_PATTERN =
  /(secret|token|password|passwd|private_?key|access_?key|application_?key|api_?key|auth_?header|bearer|cookie|credential_?value)/i;

const GIT_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt',
  'c', 'cc', 'cpp', 'h', 'hpp', 'cs', 'swift', 'php', 'sh', 'bash', 'zsh',
  'sql', 'md', 'markdown', 'txt', 'json', 'yaml', 'yml', 'toml', 'ini', 'cfg',
  'xml', 'html', 'htm', 'css', 'scss', 'less', 'svg', 'csv', 'tsv', 'env.example',
  'gitignore', 'dockerfile', 'makefile', 'lock', 'graphql', 'gql', 'proto', 'tf',
]);

const DATABASE_EXTENSIONS = new Set([
  'sql', 'sqlite', 'sqlite3', 'db', 'parquet', 'avro', 'orc', 'ndjson', 'jsonl',
]);

const BUCKET_EXTENSIONS = new Set([
  'mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mp3', 'wav', 'flac', 'aac', 'ogg',
  'm4a', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'heic', 'avif',
  'psd', 'ai', 'raw', 'cr2', 'nef', 'dng', 'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz',
  '7z', 'rar', 'iso', 'dmg', 'img', 'bin', 'exe', 'msi', 'deb', 'rpm', 'apk',
  'ipa', 'wasm', 'parquet', 'avro', 'orc', 'sqlite', 'db', 'dump', 'bak', 'pdf',
  'blend', 'fbx', 'obj', 'glb', 'gltf', 'stl',
]);

export function normalizeHydraProvider(rawProvider, categoryHint = null) {
  const cleaned = typeof rawProvider === 'string'
    ? rawProvider.trim().toLowerCase().replace(/\s+/g, '_')
    : '';
  if (!cleaned) return '';
  if (cleaned === 'supabase' && categoryHint === 'bucket') {
    return 'supabase_storage';
  }
  if (cleaned === 'supabase' && categoryHint === 'database') {
    return 'supabase_db';
  }
  return PROVIDER_ALIASES[cleaned] || cleaned;
}

export function resolveProviderFamily(rawProvider) {
  const normalized = normalizeHydraProvider(rawProvider);
  if (!normalized) return '';
  const entry = HYDRA_PROVIDER_CATALOG[normalized];
  if (entry) return entry.family;
  if (normalized.startsWith('github')) return 'github';
  if (normalized.startsWith('gitlab')) return 'gitlab';
  if (normalized.startsWith('bitbucket')) return 'bitbucket';
  if (normalized.startsWith('cloudflare')) return 'cloudflare';
  if (normalized.startsWith('backblaze')) return 'backblaze';
  if (normalized.startsWith('aws')) return 'aws';
  if (normalized.startsWith('firebase')) return 'firebase';
  if (normalized.startsWith('supabase')) return 'supabase';
  if (normalized.startsWith('remote_') || normalized === 'atax_remote') return 'atax_remote';
  return normalized;
}

export function getHydraProviderMeta(rawProvider) {
  const normalized = normalizeHydraProvider(rawProvider);
  return HYDRA_PROVIDER_CATALOG[normalized] || null;
}

export function hasForbiddenHydraCredentials(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') {
    return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value));
  }
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (hasForbiddenVolumeCredentials(value)) return true;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenHydraCredentials(item, seen));
  }
  for (const [key, val] of Object.entries(value)) {
    if (key !== 'credentialRef' && key !== 'credential_ref' && EXTRA_FORBIDDEN_KEY_PATTERN.test(key)) {
      if (val !== null && val !== undefined && val !== '') return true;
    }
    if (hasForbiddenHydraCredentials(val, seen)) return true;
  }
  return false;
}

export function assertNoHydraCredentials(value, contextLabel = 'Hydra payload') {
  if (hasForbiddenHydraCredentials(value)) {
    throw new Error(
      `${contextLabel} must never include raw credentials, tokens, passwords, or private keys; pass Vault account aliases or credential references only.`
    );
  }
}

export function validateHydraShardInput(shard) {
  const errors = [];
  if (!shard || typeof shard !== 'object' || Array.isArray(shard)) {
    return { valid: false, errors: ['Shard configuration must be an object.'] };
  }
  if (hasForbiddenHydraCredentials(shard)) {
    errors.push('Shard configuration must never contain raw credentials or tokens.');
  }
  const role = typeof shard.role === 'string' ? shard.role.trim().toLowerCase() : '';
  if (!HYDRA_LAYOUT_ROLES.includes(role)) {
    errors.push(`Invalid shard role "${shard.role}". Must be "primary" or "mirror".`);
  }
  const category = typeof shard.category === 'string' ? shard.category.trim().toLowerCase() : '';
  if (!HYDRA_CATEGORIES.includes(category)) {
    errors.push(`Invalid shard category "${shard.category}". Must be one of: ${HYDRA_CATEGORIES.join(', ')}.`);
  }
  const provider = normalizeHydraProvider(shard.provider, shard.category || null);
  if (!provider) {
    errors.push('Shard provider is required.');
  } else {
    const meta = getHydraProviderMeta(provider);
    if (meta && category && meta.category !== category) {
      errors.push(
        `Provider "${provider}" belongs to category "${meta.category}", not "${category}".`
      );
    }
  }
  const targetNamespace = typeof shard.targetNamespace === 'string' ? shard.targetNamespace.trim() : '';
  if (!targetNamespace) {
    errors.push('Shard targetNamespace (repository, bucket name, or rooted directory) is required.');
  }
  if (category === 'physical') {
    const workerId = typeof shard.workerId === 'string' ? shard.workerId.trim() : '';
    if (!workerId) {
      errors.push('Physical shards require an enrolled ATAX Remote workerId.');
    }
  } else if (category === 'git' || category === 'bucket') {
    const accountAlias = typeof shard.accountAlias === 'string' ? shard.accountAlias.trim() : '';
    const credentialRef = typeof shard.credentialRef === 'string' ? shard.credentialRef.trim() : '';
    if (!accountAlias && !credentialRef) {
      errors.push(`Category "${category}" shards require a Vault accountAlias or credentialRef.`);
    }
  }
  if (shard.basePath !== undefined && shard.basePath !== null && shard.basePath !== '') {
    try {
      normalizeVolumePath(shard.basePath, { allowEmpty: true });
    } catch (err) {
      errors.push(`Invalid shard basePath: ${err.message}`);
    }
  }
  return { valid: errors.length === 0, errors };
}

export function validateProviderIndependence(primaryShards = [], mirrorShards = []) {
  const primaryCloudFamilies = new Map();
  const mirrorCloudFamilies = new Map();
  const primaryWorkers = new Map();
  const mirrorWorkers = new Map();

  for (const shard of primaryShards) {
    if (!shard) continue;
    const category = String(shard.category || '').toLowerCase();
    const family = resolveProviderFamily(shard.providerFamily || shard.provider);
    if (category === 'physical' || family === 'atax_remote') {
      const workerId = String(shard.workerId || '').trim().toLowerCase();
      if (workerId) {
        const list = primaryWorkers.get(workerId) || [];
        list.push(shard.shardId || shard.id || 'primary-physical');
        primaryWorkers.set(workerId, list);
      }
    } else if (family) {
      const list = primaryCloudFamilies.get(family) || [];
      list.push(shard.shardId || shard.id || 'primary-shard');
      primaryCloudFamilies.set(family, list);
    }
  }

  for (const shard of mirrorShards) {
    if (!shard) continue;
    const category = String(shard.category || '').toLowerCase();
    const family = resolveProviderFamily(shard.providerFamily || shard.provider);
    if (category === 'physical' || family === 'atax_remote') {
      const workerId = String(shard.workerId || '').trim().toLowerCase();
      if (workerId) {
        const list = mirrorWorkers.get(workerId) || [];
        list.push(shard.shardId || shard.id || 'mirror-physical');
        mirrorWorkers.set(workerId, list);
      }
    } else if (family) {
      const list = mirrorCloudFamilies.get(family) || [];
      list.push(shard.shardId || shard.id || 'mirror-shard');
      mirrorCloudFamilies.set(family, list);
    }
  }

  const overlappingProviders = [];
  const overlappingWorkers = [];
  const violations = [];

  for (const [family, mirrorIds] of mirrorCloudFamilies.entries()) {
    const primaryIds = primaryCloudFamilies.get(family);
    if (primaryIds && primaryIds.length > 0) {
      overlappingProviders.push(family);
      violations.push({
        code: 'PROVIDER_FAMILY_OVERLAP',
        providerFamily: family,
        primaryShardIds: primaryIds,
        mirrorShardIds: mirrorIds,
        message: `Mirror layout cannot use provider family "${family}" because it is already used by the primary layout (different accounts on the same provider do not satisfy Hydra independence).`,
      });
    }
  }

  for (const [workerId, mirrorIds] of mirrorWorkers.entries()) {
    const primaryIds = primaryWorkers.get(workerId);
    if (primaryIds && primaryIds.length > 0) {
      overlappingWorkers.push(workerId);
      violations.push({
        code: 'PHYSICAL_WORKER_OVERLAP',
        workerId,
        primaryShardIds: primaryIds,
        mirrorShardIds: mirrorIds,
        message: `Mirror physical shard cannot use ATAX Remote worker "${workerId}" because primary already uses that worker.`,
      });
    }
  }

  return {
    independent: violations.length === 0,
    primaryProviderFamilies: [...primaryCloudFamilies.keys()].sort(),
    mirrorProviderFamilies: [...mirrorCloudFamilies.keys()].sort(),
    primaryWorkerIds: [...primaryWorkers.keys()].sort(),
    mirrorWorkerIds: [...mirrorWorkers.keys()].sort(),
    overlappingProviders: overlappingProviders.sort(),
    overlappingWorkers: overlappingWorkers.sort(),
    violations,
  };
}

function summarizeLayoutShards(shards = []) {
  let totalShards = 0;
  let enabledShards = 0;
  let healthyWritableShards = 0;
  let verifiedCapacityShards = 0;
  let unknownCapacityShards = 0;
  let staleCapacityShards = 0;
  let unhealthyShards = 0;
  let verifiedTotalBytes = 0;
  let verifiedUsedBytes = 0;
  let verifiedAvailableBytes = 0;

  const accountKeys = new Set();
  const byCategory = {
    git: {
      totalShards: 0,
      enabledShards: 0,
      healthyWritableShards: 0,
      verifiedCapacityShards: 0,
      unknownCapacityShards: 0,
      verifiedTotalBytes: null,
      verifiedUsedBytes: null,
      verifiedAvailableBytes: null,
      capacityVerified: false,
    },
    bucket: {
      totalShards: 0,
      enabledShards: 0,
      healthyWritableShards: 0,
      verifiedCapacityShards: 0,
      unknownCapacityShards: 0,
      verifiedTotalBytes: null,
      verifiedUsedBytes: null,
      verifiedAvailableBytes: null,
      capacityVerified: false,
    },
    database: {
      totalShards: 0,
      enabledShards: 0,
      healthyWritableShards: 0,
      verifiedCapacityShards: 0,
      unknownCapacityShards: 0,
      verifiedTotalBytes: null,
      verifiedUsedBytes: null,
      verifiedAvailableBytes: null,
      capacityVerified: false,
    },
    physical: {
      totalShards: 0,
      enabledShards: 0,
      healthyWritableShards: 0,
      verifiedCapacityShards: 0,
      unknownCapacityShards: 0,
      verifiedTotalBytes: null,
      verifiedUsedBytes: null,
      verifiedAvailableBytes: null,
      capacityVerified: false,
    },
  };

  for (const shard of shards) {
    if (!shard) continue;
    totalShards += 1;
    const cat = HYDRA_CATEGORIES.includes(shard.category) ? shard.category : 'bucket';
    const catBucket = byCategory[cat];
    catBucket.totalShards += 1;

    if (shard.accountAlias) {
      accountKeys.add(`${resolveProviderFamily(shard.provider)}:${shard.accountAlias}`);
    } else if (shard.workerId) {
      accountKeys.add(`worker:${shard.workerId}`);
    }

    if (!shard.enabled) continue;
    enabledShards += 1;
    catBucket.enabledShards += 1;

    const isHealthyWritable = shard.writable !== false && shard.healthStatus === 'healthy';
    if (!isHealthyWritable) {
      unhealthyShards += 1;
      continue;
    }

    healthyWritableShards += 1;
    catBucket.healthyWritableShards += 1;

    const capStatus = shard.capacityStatus || 'unknown';
    const avail = typeof shard.quotaAvailableBytes === 'number' && Number.isFinite(shard.quotaAvailableBytes) && shard.quotaAvailableBytes >= 0
      ? shard.quotaAvailableBytes
      : null;
    const total = typeof shard.quotaTotalBytes === 'number' && Number.isFinite(shard.quotaTotalBytes) && shard.quotaTotalBytes >= 0
      ? shard.quotaTotalBytes
      : null;
    const used = typeof shard.quotaUsedBytes === 'number' && Number.isFinite(shard.quotaUsedBytes) && shard.quotaUsedBytes >= 0
      ? shard.quotaUsedBytes
      : (total !== null && avail !== null ? Math.max(0, total - avail) : null);

    if (capStatus === 'verified' && avail !== null) {
      verifiedCapacityShards += 1;
      catBucket.verifiedCapacityShards += 1;
      verifiedAvailableBytes += avail;
      verifiedTotalBytes += total ?? avail;
      verifiedUsedBytes += used ?? 0;

      catBucket.verifiedAvailableBytes = (catBucket.verifiedAvailableBytes ?? 0) + avail;
      catBucket.verifiedTotalBytes = (catBucket.verifiedTotalBytes ?? 0) + (total ?? avail);
      catBucket.verifiedUsedBytes = (catBucket.verifiedUsedBytes ?? 0) + (used ?? 0);
    } else {
      unknownCapacityShards += 1;
      catBucket.unknownCapacityShards += 1;
      if (capStatus === 'stale') staleCapacityShards += 1;
    }
  }

  for (const cat of HYDRA_CATEGORIES) {
    const b = byCategory[cat];
    b.capacityVerified = b.healthyWritableShards > 0 && b.verifiedCapacityShards === b.healthyWritableShards;
  }

  const allHealthyVerified = healthyWritableShards > 0 && verifiedCapacityShards === healthyWritableShards;
  return {
    totalShards,
    enabledShards,
    healthyWritableShards,
    connectedAccountCount: accountKeys.size,
    verifiedCapacityShards,
    unknownCapacityShards,
    staleCapacityShards,
    unhealthyShards,
    capacityVerified: allHealthyVerified,
    verifiedTotalBytes: verifiedCapacityShards > 0 ? verifiedTotalBytes : null,
    verifiedUsedBytes: verifiedCapacityShards > 0 ? verifiedUsedBytes : null,
    verifiedAvailableBytes: verifiedCapacityShards > 0 ? verifiedAvailableBytes : null,
    byCategory,
  };
}

export function computeHydraCapacitySummary(
  primaryShards = [],
  mirrorShards = [],
  { imbalanceThreshold = HYDRA_DEFAULT_CAPACITY_IMBALANCE_THRESHOLD } = {}
) {
  const primary = summarizeLayoutShards(primaryShards);
  const mirror = summarizeLayoutShards(mirrorShards);

  const primaryAvail = primary.verifiedAvailableBytes;
  const mirrorAvail = mirror.verifiedAvailableBytes;
  const primaryTotal = primary.verifiedTotalBytes;
  const mirrorTotal = mirror.verifiedTotalBytes;

  const aggregateVerified = primary.capacityVerified && mirror.capacityVerified;
  const usableAvailableBytes =
    primaryAvail !== null && mirrorAvail !== null ? Math.min(primaryAvail, mirrorAvail) : null;
  const usableTotalBytes =
    primaryTotal !== null && mirrorTotal !== null ? Math.min(primaryTotal, mirrorTotal) : null;

  const warnings = [];
  let parityStatus = 'verified';
  let imbalanceRatio = null;

  if (primary.healthyWritableShards === 0 || mirror.healthyWritableShards === 0) {
    parityStatus = 'unconfigured';
  } else if (!aggregateVerified) {
    parityStatus = 'unknown';
    warnings.push({
      code: 'CAPACITY_UNKNOWN',
      severity: 'warning',
      message:
        'One or more enabled healthy shards have unverified or stale capacity. Unknown capacity is not counted toward verified Hydrive capacity.',
    });
  } else if (primaryAvail !== null && mirrorAvail !== null) {
    const maxSide = Math.max(primaryAvail, mirrorAvail);
    const diff = Math.abs(primaryAvail - mirrorAvail);
    imbalanceRatio = maxSide > 0 ? Number((diff / maxSide).toFixed(4)) : 0;
    if (imbalanceRatio > imbalanceThreshold) {
      parityStatus = 'mismatch';
      const limitingSide = primaryAvail < mirrorAvail ? 'primary' : 'mirror';
      warnings.push({
        code: 'CAPACITY_MISMATCH',
        severity: 'warning',
        limitingSide,
        imbalanceRatio,
        message: `Primary and mirror verified available capacity differ by ${Math.round(imbalanceRatio * 100)}%. Effective usable Hydrive capacity is capped by ${limitingSide}.`,
      });
    }
  }

  const categoryParity = {};
  const missingCategories = [];
  for (const cat of HYDRA_CATEGORIES) {
    const p = primary.byCategory[cat];
    const m = mirror.byCategory[cat];
    const pAvail = p.verifiedAvailableBytes;
    const mAvail = m.verifiedAvailableBytes;
    const catUsable = pAvail !== null && mAvail !== null ? Math.min(pAvail, mAvail) : null;
    let status = 'unconfigured';

    if (p.healthyWritableShards > 0 && m.healthyWritableShards === 0) {
      status = 'missing_mirror';
      missingCategories.push({ category: cat, missingOn: 'mirror' });
      warnings.push({
        code: 'MISSING_MIRROR_CATEGORY',
        severity: 'error',
        category: cat,
        message: `Category "${cat}" has healthy primary shard(s) but no healthy writable mirror shard.`,
      });
    } else if (p.healthyWritableShards === 0 && m.healthyWritableShards > 0) {
      status = 'missing_primary';
      missingCategories.push({ category: cat, missingOn: 'primary' });
      warnings.push({
        code: 'MISSING_PRIMARY_CATEGORY',
        severity: 'warning',
        category: cat,
        message: `Category "${cat}" has mirror shard(s) but no healthy writable primary shard.`,
      });
    } else if (p.healthyWritableShards > 0 && m.healthyWritableShards > 0) {
      if (!p.capacityVerified || !m.capacityVerified) {
        status = 'unknown';
      } else {
        const maxSide = Math.max(pAvail ?? 0, mAvail ?? 0);
        const ratio = maxSide > 0 ? Math.abs((pAvail ?? 0) - (mAvail ?? 0)) / maxSide : 0;
        status = ratio > imbalanceThreshold ? 'mismatch' : 'verified';
        if (status === 'mismatch') {
          warnings.push({
            code: 'CATEGORY_CAPACITY_MISMATCH',
            severity: 'warning',
            category: cat,
            message: `Category "${cat}" primary and mirror available capacity differ by ${Math.round(ratio * 100)}%.`,
          });
        }
      }
    }

    categoryParity[cat] = {
      category: cat,
      status,
      primaryAvailableBytes: pAvail,
      mirrorAvailableBytes: mAvail,
      usableAvailableBytes: catUsable,
      primaryShards: p.totalShards,
      mirrorShards: m.totalShards,
      primaryHealthyShards: p.healthyWritableShards,
      mirrorHealthyShards: m.healthyWritableShards,
      capacityVerified: p.capacityVerified && m.capacityVerified,
    };
  }

  return {
    parityStatus,
    aggregateVerified,
    usableTotalBytes,
    usableAvailableBytes,
    imbalanceRatio,
    primary,
    mirror,
    categoryParity,
    missingCategories,
    warnings,
  };
}

export function classifyHydraAsset({
  logicalPath = '',
  filename = '',
  mimeType = '',
  sizeBytes = 0,
  sensitivity = 'standard',
  explicitCategory = null,
  folderRule = null,
  structuredRecord = false,
  tableName = null,
  gitSizeLimitBytes = HYDRA_DEFAULT_GIT_SIZE_LIMIT_BYTES,
} = {}) {
  const safePath = logicalPath ? normalizeVolumePath(logicalPath, { allowEmpty: true }) : '';
  const resolvedName = (filename || safePath.split('/').pop() || '').trim();
  const lowerName = resolvedName.toLowerCase();
  const lowerPath = safePath.toLowerCase();
  const lowerMime = String(mimeType || '').trim().toLowerCase();
  const numericSize = Number.isFinite(Number(sizeBytes)) && Number(sizeBytes) >= 0 ? Number(sizeBytes) : 0;

  const isPrivate =
    sensitivity === 'private_local_only' ||
    folderRule?.sensitivity === 'private_local_only' ||
    /(^|\/)(private|offline|local-only|vault-local|confidential)(\/|$)/i.test(lowerPath);

  if (isPrivate) {
    return {
      category: 'physical',
      sensitivity: 'private_local_only',
      cloudAllowed: false,
      reason: 'Explicitly private, offline, or local-only asset; restricted strictly to physical ATAX Remote worker shards (never cloud).',
    };
  }

  if (explicitCategory && HYDRA_CATEGORIES.includes(explicitCategory)) {
    return {
      category: explicitCategory,
      sensitivity: 'standard',
      cloudAllowed: explicitCategory !== 'physical',
      reason: `Explicitly assigned to "${explicitCategory}" category by caller.`,
    };
  }

  if (folderRule?.defaultCategory && HYDRA_CATEGORIES.includes(folderRule.defaultCategory)) {
    return {
      category: folderRule.defaultCategory,
      sensitivity: 'standard',
      cloudAllowed: folderRule.defaultCategory !== 'physical',
      reason: `Matched logical folder rule "${folderRule.logicalPath}" -> "${folderRule.defaultCategory}".`,
    };
  }

  const ext = lowerName.includes('.') ? lowerName.split('.').pop() || '' : '';

  if (
    structuredRecord === true ||
    (typeof tableName === 'string' && tableName.trim().length > 0) ||
    lowerMime === 'application/sql' ||
    lowerMime === 'application/x-sqlite3' ||
    lowerMime === 'application/vnd.apache.parquet' ||
    lowerMime === 'application/x-ndjson' ||
    DATABASE_EXTENSIONS.has(ext)
  ) {
    return {
      category: 'database',
      sensitivity: 'standard',
      cloudAllowed: true,
      reason: `Structured database or tabular asset (${tableName || ext || lowerMime || 'record'}) routed to database storage.`,
    };
  }

  if (numericSize > gitSizeLimitBytes) {
    return {
      category: 'bucket',
      sensitivity: 'standard',
      cloudAllowed: true,
      reason: `Asset size (${numericSize} bytes) exceeds Git shard threshold (${gitSizeLimitBytes} bytes); routed to bucket storage.`,
    };
  }

  if (
    lowerMime.startsWith('video/') ||
    lowerMime.startsWith('audio/') ||
    (lowerMime.startsWith('image/') && lowerMime !== 'image/svg+xml') ||
    lowerMime === 'application/zip' ||
    lowerMime === 'application/gzip' ||
    lowerMime === 'application/pdf' ||
    BUCKET_EXTENSIONS.has(ext)
  ) {
    return {
      category: 'bucket',
      sensitivity: 'standard',
      cloudAllowed: true,
      reason: `Media, archive, or binary asset (${ext || lowerMime || 'binary'}) routed to bucket storage.`,
    };
  }

  if (
    lowerMime.startsWith('text/') ||
    lowerMime === 'application/json' ||
    lowerMime === 'application/xml' ||
    lowerMime === 'application/javascript' ||
    lowerMime === 'image/svg+xml' ||
    GIT_EXTENSIONS.has(ext) ||
    lowerName === 'dockerfile' ||
    lowerName === 'makefile' ||
    lowerName === 'readme'
  ) {
    return {
      category: 'git',
      sensitivity: 'standard',
      cloudAllowed: true,
      reason: `Code, document, or small text asset (${ext || lowerMime || 'text'}) within size limit routed to Git storage.`,
    };
  }

  return {
    category: 'bucket',
    sensitivity: 'standard',
    cloudAllowed: true,
    reason: 'General binary/unclassified asset routed to bucket storage.',
  };
}

export function mapLogicalPathToBackendKey({ logicalPath, shard }) {
  if (!shard || typeof shard !== 'object') {
    throw new Error('Shard descriptor is required to map logical path.');
  }
  const safeLogical = normalizeVolumePath(logicalPath, { allowEmpty: false });
  const safeBase = normalizeVolumePath(shard.basePath || '', { allowEmpty: true });
  const combined = safeBase ? `${safeBase}/${safeLogical}` : safeLogical;

  if (shard.category === 'git') {
    return {
      category: 'git',
      namespace: shard.targetNamespace,
      objectKey: combined,
      displayUri: `git://${shard.provider}/${shard.targetNamespace}/${combined}`,
    };
  }
  if (shard.category === 'bucket') {
    return {
      category: 'bucket',
      namespace: shard.targetNamespace,
      objectKey: combined,
      displayUri: `${shard.provider}://${shard.targetNamespace}/${combined}`,
    };
  }
  if (shard.category === 'database') {
    return {
      category: 'database',
      namespace: shard.targetNamespace,
      objectKey: combined,
      displayUri: `db://${shard.provider}/${shard.targetNamespace}/${combined}`,
    };
  }
  if (shard.category === 'physical') {
    const cleanRoot = String(shard.targetNamespace || '').replace(/\/+$/, '');
    if (!cleanRoot || cleanRoot.includes('\0') || cleanRoot.includes('..')) {
      throw new Error('Physical shard root directory is invalid or unsafe.');
    }
    return {
      category: 'physical',
      workerId: shard.workerId,
      rootDir: cleanRoot,
      objectKey: combined,
      resolvedAbsolutePath: `${cleanRoot}/${combined}`,
      displayUri: `atax-remote://${shard.workerId}${cleanRoot.startsWith('/') ? '' : '/'}${cleanRoot}/${combined}`,
    };
  }
  throw new Error(`Unsupported Hydra category "${shard.category}".`);
}

export function resolveScheduleIntervalMinutes(scheduleMode, customMinutes = 1440) {
  if (scheduleMode === 'manual') return null;
  if (scheduleMode === 'daily') return 1440;
  if (scheduleMode === 'three_times_daily') return 480;
  const mins = Number(customMinutes);
  if (!Number.isFinite(mins) || mins < 15) return 15;
  if (mins > 43200) return 43200;
  return Math.round(mins);
}

export function computeNextSyncAt(scheduleMode, customMinutes = 1440, fromDate = new Date()) {
  const interval = resolveScheduleIntervalMinutes(scheduleMode, customMinutes);
  if (interval === null) return null;
  return new Date(fromDate.getTime() + interval * 60 * 1000).toISOString();
}

/**
 * Validates a `hydra_drive` node inside an ATAX Capability Workflow graph.
 * Ensures workflows can access Hydrive and select automatic classification,
 * a shard category (git / bucket / database / physical), or a specific shardId
 * without ever embedding raw credentials in the workflow definition.
 */
export function validateHydraDriveNode(node) {
  const errors = [];
  if (!node || typeof node !== 'object') {
    return { valid: false, errors: ['Hydra Drive node must be an object.'] };
  }
  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  if (hasForbiddenHydraCredentials(node)) {
    errors.push(`Hydra Drive node "${id}" contains forbidden raw credential fields or secret tokens.`);
  }
  const op = typeof node.operation === 'string' ? node.operation.trim().toLowerCase() : 'read';
  if (!HYDRA_DRIVE_OPERATIONS.includes(op)) {
    errors.push(
      `Hydra Drive node "${id}" has invalid operation "${node.operation}". Expected one of: ${HYDRA_DRIVE_OPERATIONS.join(', ')}.`,
    );
  }
  if (node.shardCategory !== undefined && node.shardCategory !== null && node.shardCategory !== '' && node.shardCategory !== 'auto') {
    if (!HYDRA_CATEGORIES.includes(node.shardCategory)) {
      errors.push(
        `Hydra Drive node "${id}" has invalid shardCategory "${node.shardCategory}". Expected "auto" or one of: ${HYDRA_CATEGORIES.join(', ')}.`,
      );
    }
  }
  if (node.sensitivity !== undefined && node.sensitivity !== null && node.sensitivity !== '') {
    if (node.sensitivity !== 'standard' && node.sensitivity !== 'private_local_only') {
      errors.push(`Hydra Drive node "${id}" has invalid sensitivity "${node.sensitivity}".`);
    }
    if (node.sensitivity === 'private_local_only' && node.shardCategory && node.shardCategory !== 'auto' && node.shardCategory !== 'physical') {
      errors.push(`Hydra Drive node "${id}" cannot route private_local_only assets to cloud category "${node.shardCategory}".`);
    }
  }
  if (node.logicalPath !== undefined && node.logicalPath !== null && String(node.logicalPath).trim() !== '') {
    try {
      normalizeVolumePath(node.logicalPath, { allowEmpty: false });
    } catch (err) {
      errors.push(`Hydra Drive node "${id}" has unsafe logicalPath: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Maps a Vault provider_id (from provider-manifests / provider_accounts) to the
 * Hydra shard provider definitions it can fulfill so all storage & database accounts
 * are consolidated into Hydra.
 */
export function mapVaultProviderToHydraProviders(vaultProviderId) {
  const cleaned = typeof vaultProviderId === 'string' ? vaultProviderId.trim().toLowerCase() : '';
  const map = {
    github: ['github'],
    gitlab: ['gitlab'],
    bitbucket: ['bitbucket'],
    azure_devops: ['azure_devops'],
    gitea: ['gitea'],
    backblaze_b2: ['backblaze_b2'],
    cloudflare: ['cloudflare_r2'],
    cloudflare_r2: ['cloudflare_r2'],
    tigris: ['tigris'],
    firebase: ['firebase_storage'],
    firebase_storage: ['firebase_storage'],
    google_cloud: ['gcs'],
    gcs: ['gcs'],
    aws_s3: ['aws_s3'],
    s3_compatible: ['s3_compatible'],
    supabase: ['supabase_db', 'supabase_storage'],
    supabase_db: ['supabase_db'],
    supabase_storage: ['supabase_storage'],
    neon: ['neon'],
    turso: ['turso'],
    postgres: ['postgres'],
    planetscale: ['planetscale'],
    mongodb: ['mongodb'],
    atax_remote: ['atax_remote'],
  };
  const keys = map[cleaned] || [];
  return keys.map((k) => HYDRA_PROVIDER_CATALOG[k]).filter(Boolean);
}

export const HYDRA_PRIMARY_DRIVE_ALIAS = 'primary';

export const HYDRA_MANDATORY_INVARIANTS = Object.freeze({
  primaryDriveRequired: true,
  primaryDriveDeletable: false,
  mirrorRequired: true,
  workflowDefaultDrive: HYDRA_PRIMARY_DRIVE_ALIAS,
});

export function resolveMandatoryDriveAlias(driveId) {
  const cleaned = typeof driveId === 'string' ? driveId.trim() : '';
  if (!cleaned || cleaned.toLowerCase() === 'main' || cleaned.toLowerCase() === 'default' || cleaned.toLowerCase() === 'primary') {
    return HYDRA_PRIMARY_DRIVE_ALIAS;
  }
  return cleaned;
}

/**
 * Evaluates mandatory primary-drive + mandatory provider-independent mirror compliance.
 * Every active primary shard category must have at least one enabled mirror shard on an
 * independent provider family (H1) so ATAX workflows always operate on a protected main drive.
 */
export function evaluateMandatoryMirrorCompliance(primaryShards = [], mirrorShards = []) {
  const activePrimary = (primaryShards || []).filter((s) => s && s.enabled !== false);
  const activeMirror = (mirrorShards || []).filter((s) => s && s.enabled !== false);
  const primaryCategories = Array.from(new Set(activePrimary.map((s) => s.category).filter(Boolean)));
  const mirrorCategories = new Set(activeMirror.map((s) => s.category).filter(Boolean));
  const coveredMirrorCategories = primaryCategories.filter((c) => mirrorCategories.has(c));
  const missingMirrorCategories = primaryCategories.filter((c) => !mirrorCategories.has(c));
  const independence = validateProviderIndependence(activePrimary, activeMirror);

  const warnings = [];
  if (activePrimary.length === 0) {
    warnings.push({
      code: 'MANDATORY_PRIMARY_SHARDS_MISSING',
      severity: 'error',
      message: 'Mandatory Primary Hydrive has no enabled primary shards configured.',
    });
  }
  for (const category of missingMirrorCategories) {
    warnings.push({
      code: 'MANDATORY_MIRROR_MISSING',
      severity: 'warning',
      category,
      message: `Mandatory mirror shard missing for primary "${category}" category; add an independent ${category} mirror shard to achieve full mirror compliance.`,
    });
  }

  return {
    primaryDriveRequired: true,
    primaryDriveDeletable: false,
    mirrorRequired: true,
    hasPrimaryShards: activePrimary.length > 0,
    hasMirrorShards: activeMirror.length > 0,
    providerIndependent: independence.independent,
    primaryCategories,
    coveredMirrorCategories,
    missingMirrorCategories,
    compliant: activePrimary.length > 0 && missingMirrorCategories.length === 0 && independence.independent,
    warnings,
  };
}

export const HYDRA_AUTO_BACKUP_POLICY = Object.freeze({
  enabled: true,
  mandatory: true,
  default: true,
  deterministic: true,
  mode: 'automatic_deterministic',
  direction: 'primary_to_mirror_analogous',
});

function deterministicShardSort(a, b) {
  const prioDiff = Number(a?.priority ?? 100) - Number(b?.priority ?? 100);
  if (prioDiff !== 0) return prioDiff;
  return String(a?.shardId || '').localeCompare(String(b?.shardId || ''));
}

/**
 * Deterministically links every enabled primary shard to an analogous,
 * provider-independent mirror shard of the same category (git <-> git,
 * bucket <-> bucket, database <-> database, physical <-> physical).
 *
 * Pure & deterministic: independent of input ordering.
 */
export function computeDeterministicAnalogousLinks(primaryShards = [], mirrorShards = [], driveId = '') {
  const activePrimary = (primaryShards || []).filter((s) => s && s.role === 'primary' && s.enabled !== false);
  const activeMirror = (mirrorShards || []).filter((s) => s && s.role === 'mirror' && s.enabled !== false);

  const links = [];
  const unlinkedPrimaryShards = [];

  for (const category of HYDRA_CATEGORIES) {
    const pList = activePrimary.filter((s) => s.category === category).sort(deterministicShardSort);
    const mList = activeMirror.filter((s) => s.category === category).sort(deterministicShardSort);

    for (let i = 0; i < pList.length; i += 1) {
      const primary = pList[i];
      const eligibleMirrors = mList.filter((m) => {
        if (category === 'physical') {
          return !primary.workerId || !m.workerId || primary.workerId !== m.workerId;
        }
        return resolveProviderFamily(primary.provider) !== resolveProviderFamily(m.provider);
      });

      if (eligibleMirrors.length === 0) {
        unlinkedPrimaryShards.push({
          shardId: primary.shardId,
          category,
          provider: primary.provider,
          accountAlias: primary.accountAlias ?? null,
          reason: `No independent mirror shard configured for "${category}" category.`,
        });
        continue;
      }

      const mirror = eligibleMirrors[i % eligibleMirrors.length];
      links.push({
        linkId: `hlnk_${primary.shardId}__${mirror.shardId}`,
        driveId: driveId || primary.driveId || '',
        category,
        primaryShardId: primary.shardId,
        primaryProvider: primary.provider,
        primaryAccountAlias: primary.accountAlias ?? null,
        mirrorShardId: mirror.shardId,
        mirrorProvider: mirror.provider,
        mirrorAccountAlias: mirror.accountAlias ?? null,
        autoReplicate: true,
        replicationMode: 'automatic_deterministic',
        isMandatory: true,
        status: mirror.healthStatus === 'offline' ? 'degraded' : 'active',
      });
    }
  }

  return {
    policy: HYDRA_AUTO_BACKUP_POLICY,
    links,
    unlinkedPrimaryShards,
    fullyLinked: activePrimary.length > 0 && unlinkedPrimaryShards.length === 0,
  };
}

/**
 * Deterministically resolves the analogous mirror shard linked to a primary shard.
 * Prefers persisted active shard links, then falls back to deterministic category linkage.
 */
export function resolveLinkedMirrorShard(primaryShard, mirrorShards = [], existingLinks = []) {
  if (!primaryShard) return null;
  const activeMirrors = (mirrorShards || []).filter(
    (m) => m && m.role === 'mirror' && m.category === primaryShard.category && m.enabled !== false
  );
  if (activeMirrors.length === 0) return null;

  const persistedLink = (existingLinks || []).find(
    (l) => l && l.primaryShardId === primaryShard.shardId && l.category === primaryShard.category
  );
  if (persistedLink) {
    const match = activeMirrors.find((m) => m.shardId === persistedLink.mirrorShardId);
    if (match) return match;
  }

  const computed = computeDeterministicAnalogousLinks([primaryShard], activeMirrors, primaryShard.driveId || '');
  const link = computed.links.find((l) => l.primaryShardId === primaryShard.shardId);
  if (!link) return null;
  return activeMirrors.find((m) => m.shardId === link.mirrorShardId) || null;
}
