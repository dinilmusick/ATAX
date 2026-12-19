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
  'search',
  'delete',
  'restore',
  'sync',
]);
export const HYDRA_ASSET_KINDS = Object.freeze([
  'folder_repo',
  'document',
  'script',
  'media',
  'database',
  'file',
]);
export const HYDRA_LAYOUT_ROLES = Object.freeze(['primary', 'mirror', 'physical_mirror']);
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
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 'github',
    category: 'git',
    label: 'GitHub',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  gitlab: Object.freeze({
    provider: 'gitlab',
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 'gitlab',
    category: 'git',
    label: 'GitLab',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  bitbucket: Object.freeze({
    provider: 'bitbucket',
    freeTierGb: 1,
    defaultFreeTierBytes: 1 * 1024 * 1024 * 1024,
    family: 'bitbucket',
    category: 'git',
    label: 'Bitbucket',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  azure_devops: Object.freeze({
    provider: 'azure_devops',
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 'azure_devops',
    category: 'git',
    label: 'Azure DevOps',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  gitea: Object.freeze({
    provider: 'gitea',
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 'gitea',
    category: 'git',
    label: 'Gitea / Forgejo',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  backblaze_b2: Object.freeze({
    provider: 'backblaze_b2',
    freeTierGb: 10,
    defaultFreeTierBytes: 10 * 1024 * 1024 * 1024,
    family: 'backblaze',
    category: 'bucket',
    label: 'Backblaze B2',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  cloudflare_r2: Object.freeze({
    provider: 'cloudflare_r2',
    freeTierGb: 10,
    defaultFreeTierBytes: 10 * 1024 * 1024 * 1024,
    family: 'cloudflare',
    category: 'bucket',
    label: 'Cloudflare R2',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  s3_compatible: Object.freeze({
    provider: 's3_compatible',
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 's3_compatible',
    category: 'bucket',
    label: 'S3-Compatible',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  aws_s3: Object.freeze({
    provider: 'aws_s3',
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 'aws',
    category: 'bucket',
    label: 'AWS S3',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  tigris: Object.freeze({
    provider: 'tigris',
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 'tigris',
    category: 'bucket',
    label: 'Tigris Object Storage',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  firebase_storage: Object.freeze({
    provider: 'firebase_storage',
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 'firebase',
    category: 'bucket',
    label: 'Firebase Storage',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  gcs: Object.freeze({
    provider: 'gcs',
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 'google_cloud',
    category: 'bucket',
    label: 'Google Cloud Storage',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  supabase_storage: Object.freeze({
    provider: 'supabase_storage',
    freeTierGb: 1,
    defaultFreeTierBytes: 1 * 1024 * 1024 * 1024,
    family: 'supabase',
    category: 'bucket',
    label: 'Supabase Storage',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  supabase_db: Object.freeze({
    provider: 'supabase_db',
    freeTierGb: 0.5,
    defaultFreeTierBytes: 512 * 1024 * 1024,
    family: 'supabase',
    category: 'database',
    label: 'Supabase Database (Managed Account)',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  neon: Object.freeze({
    provider: 'neon',
    freeTierGb: 0.5,
    defaultFreeTierBytes: 512 * 1024 * 1024,
    family: 'neon',
    category: 'database',
    label: 'Neon Serverless Postgres',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  turso: Object.freeze({
    provider: 'turso',
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 'turso',
    category: 'database',
    label: 'Turso LibSQL',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  postgres: Object.freeze({
    provider: 'postgres',
    freeTierGb: 1,
    defaultFreeTierBytes: 1 * 1024 * 1024 * 1024,
    family: 'postgres',
    category: 'database',
    label: 'PostgreSQL',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  planetscale: Object.freeze({
    provider: 'planetscale',
    freeTierGb: 5,
    defaultFreeTierBytes: 5 * 1024 * 1024 * 1024,
    family: 'planetscale',
    category: 'database',
    label: 'PlanetScale',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  mongodb: Object.freeze({
    provider: 'mongodb',
    freeTierGb: 0.5,
    defaultFreeTierBytes: 512 * 1024 * 1024,
    family: 'mongodb',
    category: 'database',
    label: 'MongoDB',
    supportsChecksum: true,
    requiresAccountAlias: true,
    requiresWorkerId: false,
  }),
  atax_remote: Object.freeze({
    provider: 'atax_remote',
    freeTierGb: null,
    defaultFreeTierBytes: null,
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
    errors.push(`Invalid shard role "${shard.role}". Must be "primary", "mirror", or "physical_mirror".`);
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
  if (role === 'physical_mirror' && category !== 'physical') {
    errors.push('Third Mirror ("physical_mirror") shards must use category "physical" (ATAX Remote workspace directories).');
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

export function getHydraProviderFreeTierBytes(rawProvider) {
  const meta = getHydraProviderMeta(rawProvider);
  if (!meta || typeof meta.defaultFreeTierBytes !== 'number') return null;
  return meta.defaultFreeTierBytes;
}

function formatGb(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return 0;
  return Number((bytes / (1024 * 1024 * 1024)).toFixed(2));
}

function resolveShardEffectiveBytes(shard) {
  if (!shard) return { bytes: 0, source: 'unknown' };
  if (
    shard.capacityStatus === 'verified' &&
    typeof shard.quotaTotalBytes === 'number' &&
    Number.isFinite(shard.quotaTotalBytes) &&
    shard.quotaTotalBytes > 0
  ) {
    return { bytes: shard.quotaTotalBytes, source: 'verified' };
  }
  if (
    typeof shard.quotaTotalBytes === 'number' &&
    Number.isFinite(shard.quotaTotalBytes) &&
    shard.quotaTotalBytes > 0
  ) {
    return { bytes: shard.quotaTotalBytes, source: 'declared' };
  }
  const freeTier = getHydraProviderFreeTierBytes(shard.provider);
  if (freeTier !== null && freeTier > 0) {
    return { bytes: freeTier, source: 'provider_free_tier_default' };
  }
  return { bytes: 0, source: 'unknown' };
}

/**
 * Evaluates Mirror Capacity Parity & Account-Count Planning across Primary,
 * Cloud Mirror (Mirror 1), and Third Mirror (Physical ATAX Remote Backup).
 *
 * Uses verified quota when probed, or known provider free-tier defaults
 * (Backblaze B2 = 10 GB, Cloudflare R2 = 10 GB, Tigris = 5 GB, etc.) so
 * adding storage to Primary immediately alerts how many independent mirror
 * accounts are needed to maintain full capacity parity.
 */
export function evaluateHydraMirrorCapacityParity(
  primaryShards = [],
  mirrorShards = [],
  physicalMirrorShards = []
) {
  const activePrimary = (primaryShards || []).filter((s) => s && s.enabled !== false);
  const activeMirror = (mirrorShards || []).filter((s) => s && s.enabled !== false);
  const activeThirdMirror = (physicalMirrorShards || []).filter((s) => s && s.enabled !== false);

  const alerts = [];
  const categories = {};
  let totalPrimaryBytes = 0;
  let totalMirrorBytes = 0;
  let totalDeficitBytes = 0;

  // Warn if physical ATAX Remote shards are placed in the cloud mirror instead of the Third Mirror
  const misplacedPhysicalInCloudMirror = activeMirror.filter(
    (s) => s.category === 'physical' || resolveProviderFamily(s.provider) === 'atax_remote'
  );
  if (misplacedPhysicalInCloudMirror.length > 0) {
    alerts.push({
      code: 'PHYSICAL_SHARD_IN_CLOUD_MIRROR_NOT_ADVISED',
      severity: 'warning',
      category: 'physical',
      shardIds: misplacedPhysicalInCloudMirror.map((s) => s.shardId),
      message:
        'ATAX Remote worker workspace directories are not advised in the cloud mirror ("mirror"). Move them to the Third Mirror ("physical_mirror") and use independent cloud storage accounts (e.g., Cloudflare R2 or Tigris) for cloud mirror parity.',
    });
  }

  for (const cat of ['bucket', 'git', 'database']) {
    const pShards = activePrimary.filter((s) => s.category === cat);
    const mShards = activeMirror.filter((s) => s.category === cat);

    let pBytes = 0;
    let mBytes = 0;
    const pSources = new Set();
    const mSources = new Set();
    const primaryFamilies = new Set();

    for (const s of pShards) {
      const eff = resolveShardEffectiveBytes(s);
      pBytes += eff.bytes;
      pSources.add(eff.source);
      primaryFamilies.add(resolveProviderFamily(s.provider));
    }
    for (const s of mShards) {
      const eff = resolveShardEffectiveBytes(s);
      mBytes += eff.bytes;
      mSources.add(eff.source);
    }

    totalPrimaryBytes += pBytes;
    totalMirrorBytes += mBytes;

    const deficitBytes = Math.max(0, pBytes - mBytes);
    totalDeficitBytes += deficitBytes;

    // Recommend independent mirror providers & exact account counts needed to close the deficit
    const recommendedAccountAdditions = [];
    if (deficitBytes > 0) {
      const candidates = Object.values(HYDRA_PROVIDER_CATALOG)
        .filter(
          (meta) =>
            meta.category === cat &&
            typeof meta.defaultFreeTierBytes === 'number' &&
            meta.defaultFreeTierBytes > 0 &&
            !primaryFamilies.has(meta.family)
        )
        .sort((a, b) => {
          // Prefer Cloudflare R2, Tigris, GitLab, Neon first, then highest free tier
          const pref = { cloudflare_r2: 1, tigris: 2, gitlab: 1, bitbucket: 2, neon: 1, turso: 2 };
          const pa = pref[a.provider] ?? 10;
          const pb = pref[b.provider] ?? 10;
          if (pa !== pb) return pa - pb;
          return (b.defaultFreeTierBytes || 0) - (a.defaultFreeTierBytes || 0);
        });

      for (const meta of candidates) {
        const accountsNeeded = Math.ceil(deficitBytes / meta.defaultFreeTierBytes);
        recommendedAccountAdditions.push({
          provider: meta.provider,
          label: meta.label,
          freeTierGb: meta.freeTierGb,
          freeTierBytes: meta.defaultFreeTierBytes,
          accountsNeeded,
          addedCapacityGb: Number((accountsNeeded * meta.freeTierGb).toFixed(2)),
        });
      }

      const topRecs = recommendedAccountAdditions
        .slice(0, 3)
        .map((r) => `${r.accountsNeeded} ${r.label} account(s) (${r.freeTierGb} GB/account)`)
        .join(' or ');

      alerts.push({
        code: 'MIRROR_CAPACITY_DEFICIT',
        severity: mShards.length === 0 ? 'error' : 'warning',
        category: cat,
        primaryCapacityGb: formatGb(pBytes),
        mirrorCapacityGb: formatGb(mBytes),
        deficitGb: formatGb(deficitBytes),
        deficitBytes,
        recommendedAccountAdditions,
        message: `${cat.toUpperCase()} mirror capacity deficit: Primary has ${formatGb(pBytes)} GB across ${pShards.length} shard(s), but cloud Mirror has ${formatGb(mBytes)} GB across ${mShards.length} shard(s) (short by ${formatGb(deficitBytes)} GB). Add ${topRecs || 'independent cloud mirror accounts'} to achieve full capacity parity. (ATAX Remote worker workspaces are not advised for the cloud mirror — attach them to the Third Mirror "physical_mirror" instead.)`,
      });
    }

    categories[cat] = {
      category: cat,
      primaryShardCount: pShards.length,
      mirrorShardCount: mShards.length,
      primaryCapacityBytes: pBytes,
      primaryCapacityGb: formatGb(pBytes),
      mirrorCapacityBytes: mBytes,
      mirrorCapacityGb: formatGb(mBytes),
      deficitBytes,
      deficitGb: formatGb(deficitBytes),
      parityMet: pShards.length === 0 || deficitBytes === 0,
      capacitySource: pSources.has('provider_free_tier_default') || mSources.has('provider_free_tier_default')
        ? 'provider_free_tier_default'
        : 'verified',
      recommendedAccountAdditions,
    };
  }

  let thirdMirrorBytes = 0;
  const thirdMirrorWorkers = [];
  for (const s of activeThirdMirror) {
    if (s.workerId) thirdMirrorWorkers.push(s.workerId);
    const eff = resolveShardEffectiveBytes(s);
    thirdMirrorBytes += eff.bytes;
  }

  if (activePrimary.length > 0 && activeThirdMirror.length === 0) {
    alerts.push({
      code: 'THIRD_MIRROR_UNCONFIGURED',
      severity: 'warning',
      category: 'physical',
      message:
        'Third Mirror (Physical ATAX Remote Backup) has no workspace directories attached yet. Attach one or more ATAX Remote worker directories to role "physical_mirror" for offline-resilient 3rd-tier backup.',
    });
  }

  return {
    parityMet: totalDeficitBytes === 0 && misplacedPhysicalInCloudMirror.length === 0,
    totalPrimaryBytes,
    totalPrimaryGb: formatGb(totalPrimaryBytes),
    totalMirrorBytes,
    totalMirrorGb: formatGb(totalMirrorBytes),
    totalDeficitBytes,
    totalDeficitGb: formatGb(totalDeficitBytes),
    categories,
    thirdMirror: {
      role: 'physical_mirror',
      configured: activeThirdMirror.length > 0,
      shardCount: activeThirdMirror.length,
      workerIds: Array.from(new Set(thirdMirrorWorkers)).sort(),
      capacityBytes: thirdMirrorBytes > 0 ? thirdMirrorBytes : null,
      capacityGb: thirdMirrorBytes > 0 ? formatGb(thirdMirrorBytes) : null,
    },
    alerts,
  };
}


const HYDRA_SEARCH_SYNONYM_GROUPS = Object.freeze([
  ['resume', 'cv', 'curriculum', 'vitae', 'bio', 'profile', 'portfolio'],
  ['invoice', 'receipt', 'bill', 'statement', 'payment', 'tax'],
  ['repo', 'repository', 'folder', 'project', 'codebase', 'app', 'package', 'git'],
  ['script', 'code', 'program', 'source', 'cli', 'automation', 'module'],
  ['document', 'doc', 'docs', 'report', 'notes', 'spec', 'proposal', 'contract', 'readme', 'markdown'],
  ['media', 'image', 'photo', 'picture', 'screenshot', 'video', 'audio', 'song', 'music', 'clip', 'asset'],
  ['database', 'db', 'table', 'sql', 'dataset', 'records', 'schema'],
  ['config', 'configuration', 'settings', 'manifest', 'yaml', 'json'],
]);

const HYDRA_SYNONYM_MAP = (() => {
  const map = new Map();
  for (const group of HYDRA_SEARCH_SYNONYM_GROUPS) {
    for (const term of group) {
      map.set(term, new Set(group));
    }
  }
  return map;
})();

const DOC_EXTENSIONS = new Set(['pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'markdown', 'pages', 'csv', 'xlsx', 'pptx']);
const SCRIPT_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'sh', 'bash', 'zsh', 'go', 'rs', 'rb', 'java', 'kt', 'swift', 'c', 'cpp', 'h', 'sql']);
const MEDIA_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'mp4', 'mov', 'webm', 'mkv', 'mp3', 'wav', 'flac', 'ogg', 'm4a']);

function getPathExtension(logicalPath) {
  const base = String(logicalPath || '').split('/').pop() || '';
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return base.slice(idx + 1).toLowerCase();
}

export function classifyHydraAssetKind(asset = {}) {
  const explicitKind = String(asset?.metadata?.assetKind || asset?.assetKind || '').trim().toLowerCase();
  if (HYDRA_ASSET_KINDS.includes(explicitKind)) return explicitKind;
  const logicalPath = String(asset?.logicalPath || '').trim();
  const ext = getPathExtension(logicalPath);
  const category = String(asset?.classificationCategory || asset?.category || '').trim().toLowerCase();
  const mime = String(asset?.mimeType || '').trim().toLowerCase();
  const rawTags = Array.isArray(asset?.metadata?.tags) ? asset.metadata.tags.map((t) => String(t).toLowerCase()) : [];

  if (rawTags.includes('repo') || rawTags.includes('folder') || logicalPath.endsWith('/') || (!ext && category === 'git')) {
    return 'folder_repo';
  }
  if (category === 'database') return 'database';
  if (MEDIA_EXTENSIONS.has(ext) || mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/')) {
    return 'media';
  }
  if (SCRIPT_EXTENSIONS.has(ext)) return 'script';
  if (DOC_EXTENSIONS.has(ext) || mime.includes('pdf') || mime.includes('document') || mime.includes('text/markdown') || mime === 'text/plain') {
    return 'document';
  }
  if (category === 'git') return 'folder_repo';
  return 'file';
}

export function deriveHydraAssetTags(asset = {}) {
  const tags = new Set();
  const kind = classifyHydraAssetKind(asset);
  if (kind === 'folder_repo') {
    tags.add('repo');
    tags.add('folder');
  } else {
    tags.add(kind);
  }
  const category = String(asset?.classificationCategory || asset?.category || '').trim().toLowerCase();
  if (category) tags.add(category);

  const logicalPath = String(asset?.logicalPath || '').trim();
  const ext = getPathExtension(logicalPath);
  if (ext) tags.add(ext);

  const segments = logicalPath.split('/').filter(Boolean);
  for (let i = 0; i < Math.min(segments.length - 1, 3); i += 1) {
    const clean = segments[i].toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    if (clean && clean.length >= 2 && clean.length <= 32) tags.add(clean);
  }

  const rawMetaTags = Array.isArray(asset?.metadata?.tags)
    ? asset.metadata.tags
    : Array.isArray(asset?.tags)
      ? asset.tags
      : [];
  for (const raw of rawMetaTags) {
    const clean = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_.:-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    if (clean) tags.add(clean);
  }
  return Array.from(tags);
}

/**
 * Builds a direct, credential-free human-navigable URL for an asset stored on a Hydra shard
 * (Primary Drive, Cloud Mirror, or Third Physical Mirror).
 */
export function buildHydraShardObjectUrl(shard, objectKey = '') {
  if (!shard || typeof shard !== 'object') return null;
  const provider = String(shard.provider || '').trim().toLowerCase();
  const ns = String(shard.targetNamespace || '').trim().replace(/^\/+|\/+$/g, '');
  const key = String(objectKey || '').trim().replace(/^\/+/, '');
  const branch = String(shard.metadata?.branch || shard.metadata?.defaultBranch || 'main').trim() || 'main';
  const publicBaseUrl = typeof shard.metadata?.publicBaseUrl === 'string'
    ? shard.metadata.publicBaseUrl.trim().replace(/\/+$/, '')
    : '';

  if (publicBaseUrl) {
    return key ? `${publicBaseUrl}/${key}` : publicBaseUrl;
  }

  if (provider === 'github') {
    if (!ns) return null;
    return key ? `https://github.com/${ns}/blob/${encodeURIComponent(branch)}/${key}` : `https://github.com/${ns}`;
  }
  if (provider === 'gitlab') {
    if (!ns) return null;
    return key ? `https://gitlab.com/${ns}/-/blob/${encodeURIComponent(branch)}/${key}` : `https://gitlab.com/${ns}`;
  }
  if (provider === 'bitbucket') {
    if (!ns) return null;
    return key ? `https://bitbucket.org/${ns}/src/${encodeURIComponent(branch)}/${key}` : `https://bitbucket.org/${ns}`;
  }
  if (provider === 'azure_devops') {
    return ns ? `https://dev.azure.com/${ns}` : null;
  }
  if (provider === 'gitea') {
    const host = String(shard.metadata?.baseUrl || 'https://gitea.com').trim().replace(/\/+$/, '');
    if (!ns) return null;
    return key ? `${host}/${ns}/src/branch/${encodeURIComponent(branch)}/${key}` : `${host}/${ns}`;
  }
  if (provider === 'backblaze_b2') {
    if (!ns) return null;
    return key
      ? `https://secure.backblaze.com/b2_browse_files.htm?bucket=${encodeURIComponent(ns)}&prefix=${encodeURIComponent(key)}`
      : `https://secure.backblaze.com/b2_browse_files.htm?bucket=${encodeURIComponent(ns)}`;
  }
  if (provider === 'cloudflare_r2') {
    if (!ns) return null;
    const accountId = String(shard.metadata?.accountId || ':account').trim();
    return key
      ? `https://dash.cloudflare.com/${encodeURIComponent(accountId)}/r2/default/buckets/${encodeURIComponent(ns)}/objects/${encodeURIComponent(key)}`
      : `https://dash.cloudflare.com/${encodeURIComponent(accountId)}/r2/default/buckets/${encodeURIComponent(ns)}`;
  }
  if (provider === 'tigris') {
    if (!ns) return null;
    return key
      ? `https://console.tigris.dev/buckets/${encodeURIComponent(ns)}?prefix=${encodeURIComponent(key)}`
      : `https://console.tigris.dev/buckets/${encodeURIComponent(ns)}`;
  }
  if (provider === 'gcs') {
    if (!ns) return null;
    return key
      ? `https://console.cloud.google.com/storage/browser/_details/${encodeURIComponent(ns)}/${key}`
      : `https://console.cloud.google.com/storage/browser/${encodeURIComponent(ns)}`;
  }
  if (provider === 'aws_s3' || provider === 's3_compatible') {
    if (!ns) return null;
    return key
      ? `https://s3.console.aws.amazon.com/s3/object/${encodeURIComponent(ns)}?prefix=${encodeURIComponent(key)}`
      : `https://s3.console.aws.amazon.com/s3/buckets/${encodeURIComponent(ns)}`;
  }
  if (provider === 'firebase_storage') {
    return ns ? `https://console.firebase.google.com/project/${encodeURIComponent(ns)}/storage` : null;
  }
  if (provider === 'supabase_storage' || provider === 'supabase_db') {
    const ref = String(shard.metadata?.projectRef || ns || '').trim();
    return ref ? `https://supabase.com/dashboard/project/${encodeURIComponent(ref)}` : 'https://supabase.com/dashboard';
  }
  if (provider === 'atax_remote' || shard.category === 'physical') {
    const worker = String(shard.workerId || 'local-worker').trim();
    const base = String(shard.basePath || ns || '').trim().replace(/^\/+|\/+$/g, '');
    const joined = [base, key].filter(Boolean).join('/');
    return `atax-remote://${worker}/${joined}`;
  }
  return ns ? `hydra://${provider}/${ns}${key ? `/${key}` : ''}` : null;
}

export function buildHydraAssetLinks(asset, shards = []) {
  const shardById = new Map((shards || []).filter(Boolean).map((s) => [s.shardId, s]));
  const makeLink = (role, shardId, objectKey) => {
    if (!shardId) return null;
    const shard = shardById.get(shardId);
    if (!shard) {
      return {
        role,
        shardId,
        provider: null,
        label: shardId,
        objectKey: objectKey || null,
        url: null,
      };
    }
    return {
      role,
      shardId: shard.shardId,
      provider: shard.provider,
      label: shard.accountAlias || shard.targetNamespace || shard.provider,
      targetNamespace: shard.targetNamespace,
      workerId: shard.workerId || null,
      objectKey: objectKey || null,
      url: buildHydraShardObjectUrl(shard, objectKey || ''),
    };
  };

  const primary = makeLink('primary', asset?.primaryShardId, asset?.primaryObjectKey);
  const mirror = makeLink('mirror', asset?.mirrorShardId, asset?.mirrorObjectKey);
  const physicalMirrors = [];
  const seenPhysical = new Set();
  const rawReplicas = [
    ...(Array.isArray(asset?.metadata?.hydraReplicas) ? asset.metadata.hydraReplicas : []),
    ...(Array.isArray(asset?.metadata?.replicas) ? asset.metadata.replicas : []),
  ];
  for (const r of rawReplicas) {
    if (r && r.role === 'physical_mirror' && r.shardId && !seenPhysical.has(r.shardId)) {
      seenPhysical.add(r.shardId);
      const link = makeLink('physical_mirror', r.shardId, r.objectKey);
      if (link) physicalMirrors.push(link);
    }
  }
  return { primary, mirror, physicalMirrors };
}

function tokenizeSearchText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function levenshteinDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

function buildTrigrams(str) {
  const clean = `  ${String(str || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}  `;
  const set = new Set();
  for (let i = 0; i <= clean.length - 3; i += 1) {
    set.add(clean.slice(i, i + 3));
  }
  return set;
}

function trigramSimilarity(a, b) {
  const ta = buildTrigrams(a);
  const tb = buildTrigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const g of ta) {
    if (tb.has(g)) inter += 1;
  }
  return inter / (ta.size + tb.size - inter);
}

export function scoreHydraAssetSearchMatch(asset, rawQuery, options = {}) {
  const query = String(rawQuery || '').trim().toLowerCase();
  const logicalPath = String(asset?.logicalPath || '').trim();
  const pathLower = logicalPath.toLowerCase();
  const fileName = (logicalPath.split('/').pop() || logicalPath).toLowerCase();
  const tags = deriveHydraAssetTags(asset);
  const description = String(asset?.metadata?.description || asset?.metadata?.title || '').toLowerCase();

  if (!query) {
    return { score: 1, matchReasons: ['all'], tags, assetKind: classifyHydraAssetKind(asset) };
  }

  const reasons = new Set();
  let bestScore = 0;

  if (pathLower === query || fileName === query) {
    bestScore = 1.0;
    reasons.add('exact');
  } else if (fileName.startsWith(query) || pathLower.startsWith(query)) {
    bestScore = Math.max(bestScore, 0.94);
    reasons.add('prefix');
  } else if (fileName.includes(query)) {
    bestScore = Math.max(bestScore, 0.88);
    reasons.add('substring');
  } else if (pathLower.includes(query) || description.includes(query)) {
    bestScore = Math.max(bestScore, 0.82);
    reasons.add('path');
  }

  const queryTokens = tokenizeSearchText(query);
  const candidateTokens = Array.from(
    new Set([
      ...tokenizeSearchText(fileName),
      ...tokenizeSearchText(pathLower),
      ...tokenizeSearchText(description),
      ...tags,
    ])
  );

  if (queryTokens.length > 0 && candidateTokens.length > 0) {
    let tokenScoreSum = 0;
    for (const qt of queryTokens) {
      let bestTokenScore = 0;
      const qtSyns = HYDRA_SYNONYM_MAP.get(qt) || null;
      for (const ct of candidateTokens) {
        if (ct === qt) {
          bestTokenScore = Math.max(bestTokenScore, 1.0);
          reasons.add(tags.includes(ct) ? 'tag' : 'exact');
        } else if (ct.startsWith(qt) || qt.startsWith(ct)) {
          bestTokenScore = Math.max(bestTokenScore, 0.86);
          reasons.add('prefix');
        } else if (qtSyns && qtSyns.has(ct)) {
          bestTokenScore = Math.max(bestTokenScore, 0.84);
          reasons.add('similarity');
        } else if (qt.length >= 3 && ct.length >= 3) {
          const dist = levenshteinDistance(qt, ct);
          const maxLen = Math.max(qt.length, ct.length);
          const sim = 1 - dist / maxLen;
          if (sim >= 0.65) {
            bestTokenScore = Math.max(bestTokenScore, sim * 0.9);
            reasons.add('fuzzy');
          }
        }
      }
      tokenScoreSum += bestTokenScore;
    }
    const avgTokenScore = tokenScoreSum / queryTokens.length;
    bestScore = Math.max(bestScore, avgTokenScore * 0.92);
  }

  // Trigram similarity for typo-tolerant similarity search across filename & path
  const triFile = trigramSimilarity(query, fileName);
  const triPath = trigramSimilarity(query, `${pathLower} ${tags.join(' ')} ${description}`);
  const triMax = Math.max(triFile, triPath);
  if (triMax >= 0.25) {
    bestScore = Math.max(bestScore, Math.min(0.89, triMax * 1.15));
    reasons.add('similarity');
  }

  return {
    score: Number(Math.max(0, Math.min(1, bestScore)).toFixed(4)),
    matchReasons: Array.from(reasons),
    tags,
    assetKind: classifyHydraAssetKind(asset),
  };
}

export function searchHydraAssets(assets = [], shards = [], options = {}) {
  const query = String(options.query || '').trim();
  const category = options.category ? String(options.category).trim().toLowerCase() : null;
  const shardId = options.shardId ? String(options.shardId).trim() : null;
  const requiredTags = Array.isArray(options.tags)
    ? options.tags.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const includeDeleted = Boolean(options.includeDeleted);
  const minScore = Number.isFinite(Number(options.minScore)) ? Number(options.minScore) : (query ? 0.28 : 0);
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
    ? Math.min(200, Math.floor(Number(options.limit)))
    : 50;

  const matches = [];
  for (const asset of assets || []) {
    if (!asset) continue;
    if (!includeDeleted && (asset.protectionStatus === 'tombstoned' || asset.protectionStatus === 'deleted')) continue;
    if (category && asset.classificationCategory !== category) continue;
    if (shardId) {
      const replicaMatch = Array.isArray(asset?.metadata?.hydraReplicas)
        && asset.metadata.hydraReplicas.some((r) => r && r.shardId === shardId);
      if (
        asset.primaryShardId !== shardId &&
        asset.mirrorShardId !== shardId &&
        asset.desiredMirrorShardId !== shardId &&
        !replicaMatch
      ) {
        continue;
      }
    }

    const scored = scoreHydraAssetSearchMatch(asset, query, options);
    if (requiredTags.length > 0 && !requiredTags.every((t) => scored.tags.includes(t))) continue;
    if (scored.score < minScore) continue;

    const links = buildHydraAssetLinks(asset, shards);
    matches.push({
      asset,
      assetId: asset.assetId,
      logicalPath: asset.logicalPath,
      classificationCategory: asset.classificationCategory,
      assetKind: scored.assetKind,
      tags: scored.tags,
      score: scored.score,
      matchReasons: scored.matchReasons,
      links,
      primaryUrl: links.primary?.url || null,
      mirrorUrl: links.mirror?.url || null,
    });
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return String(a.logicalPath).localeCompare(String(b.logicalPath));
  });

  return matches.slice(0, limit);
}
// ============================================================================
// Autonomous Deterministic Mirror Placement Engine (Weighted Rendezvous / HRW)
// ============================================================================

export const HYDRA_PLACEMENT_ALGORITHM = 'weighted_rendezvous_v1';

export const HYDRA_PLACEMENT_STATES = Object.freeze([
  'aligned',
  'pending_migration',
  'migrating',
  'verifying',
  'retiring_old',
  'degraded',
  'unprotected',
]);

function fnv1a32(str, seed = 0x811c9dc5) {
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
function deterministicUnitFloat(assetIdentity, shardId) {
  const input = `${assetIdentity}\u0000${shardId}`;
  const h1 = fnv1a32(input, 0x811c9dc5);
  const h2 = fnv1a32(`${shardId}\u0000${assetIdentity}`, 0x9e3779b1);
  // Combine top 21 bits of h1 and 32 bits of h2 into a 53-bit integer in [1, 2^53]
  const combined = ((h1 >>> 11) * 4294967296) + h2;
  const max53 = 9007199254740992; // 2^53
  return (combined + 1) / (max53 + 1);
}

function normalizeAssetIdentity(asset) {
  const rawPath = String(asset?.logicalPath || '').trim().replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  if (rawPath) return rawPath;
  return String(asset?.assetId || '').trim();
}

export function evaluateMirrorFailureDomainDiversity(mirrorShards = []) {
  const active = (mirrorShards || []).filter(
    (s) => s && s.role === 'mirror' && s.enabled !== false && s.writable !== false && s.healthStatus === 'healthy'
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
      const fam = s.providerFamily || resolveProviderFamily(s.provider);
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
 * Deterministically rank and select the optimal compatible backup mirror shard
 * for a single logical asset using Capacity-Aware Weighted Rendezvous Hashing (HRW).
 *
 * Guarantees:
 * - Order-independent: identical output regardless of mirrorShards input order.
 * - Minimal churn: adding 1 shard to a pool of K shards moves only ~1/(K+1) assets.
 * - Capacity-aware: respects verified usable capacity without fabricating unknown capacity.
 * - Enforces H1 provider-family / physical-worker independence and provider object limits.
 * - Deterministic tie-breaking: tier -> HRW score -> priority asc -> shardId asc.
 */
export function selectDeterministicMirrorPlacement(input = {}) {
  const {
    asset = {},
    category: explicitCategory = null,
    primaryShard = null,
    primaryShards = [],
    mirrorShards = [],
    currentMirrorShardId = null,
    projectedUsageByShard = {},
    requireVerifiedCapacity = false,
    gitSizeLimitBytes = HYDRA_DEFAULT_GIT_SIZE_LIMIT_BYTES,
    excludeShardIds = [],
  } = input;

  const assetIdentity = normalizeAssetIdentity(asset);
  const category = String(
    explicitCategory || asset?.classificationCategory || primaryShard?.category || ''
  ).trim().toLowerCase();
  const assetSizeBytes = Math.max(0, Number(asset?.sizeBytes ?? 0) || 0);
  const excludedSet = new Set((excludeShardIds || []).filter(Boolean));

  // Collect all primary failure domains to enforce H1 independence
  const primaryList = [...(primaryShards || []), ...(primaryShard ? [primaryShard] : [])].filter(Boolean);
  const primaryCloudFamilies = new Set();
  const primaryWorkerIds = new Set();
  for (const p of primaryList) {
    if (p.category === 'physical') {
      if (p.workerId) primaryWorkerIds.add(String(p.workerId).trim().toLowerCase());
    } else {
      const fam = p.providerFamily || resolveProviderFamily(p.provider);
      if (fam) primaryCloudFamilies.add(fam);
    }
  }

  const eligibleScored = [];
  const ineligibleShards = [];
  const categoryMirrors = (mirrorShards || []).filter((s) => s && s.role === 'mirror' && s.category === category);

  for (const shard of categoryMirrors) {
    const baseDiag = {
      shardId: shard.shardId,
      provider: shard.provider,
      providerFamily: shard.providerFamily || resolveProviderFamily(shard.provider),
      accountAlias: shard.accountAlias ?? null,
    };

    if (excludedSet.has(shard.shardId)) {
      ineligibleShards.push({ ...baseDiag, reason: 'EXCLUDED_BY_CALLER' });
      continue;
    }
    if (shard.enabled === false) {
      ineligibleShards.push({ ...baseDiag, reason: 'SHARD_DISABLED' });
      continue;
    }
    if (shard.writable === false) {
      ineligibleShards.push({ ...baseDiag, reason: 'SHARD_READ_ONLY' });
      continue;
    }
    if (shard.healthStatus !== 'healthy') {
      ineligibleShards.push({ ...baseDiag, reason: `SHARD_UNHEALTHY:${shard.healthStatus || 'unknown'}` });
      continue;
    }

    // H1 independence check
    if (category === 'physical') {
      const wId = String(shard.workerId || '').trim().toLowerCase();
      if (!wId) {
        ineligibleShards.push({ ...baseDiag, reason: 'MISSING_WORKER_ID' });
        continue;
      }
      if (primaryWorkerIds.has(wId)) {
        ineligibleShards.push({ ...baseDiag, reason: 'H1_PHYSICAL_WORKER_OVERLAP' });
        continue;
      }
    } else {
      const mFam = shard.providerFamily || resolveProviderFamily(shard.provider);
      if (primaryCloudFamilies.has(mFam)) {
        ineligibleShards.push({ ...baseDiag, reason: 'H1_PROVIDER_FAMILY_OVERLAP' });
        continue;
      }
    }

    // Provider-specific object size limit check
    const customMaxBytes = Number(shard.metadata?.maxObjectBytes);
    const effectiveMaxBytes =
      Number.isFinite(customMaxBytes) && customMaxBytes > 0
        ? customMaxBytes
        : category === 'git'
          ? gitSizeLimitBytes
          : null;
    if (effectiveMaxBytes !== null && assetSizeBytes > effectiveMaxBytes) {
      ineligibleShards.push({ ...baseDiag, reason: 'EXCEEDS_PROVIDER_OBJECT_LIMIT' });
      continue;
    }

    // Capacity check (never fabricate unknown capacity)
    const isCurrentMirror = Boolean(currentMirrorShardId && currentMirrorShardId === shard.shardId);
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
      const requiredAdditionalBytes = isCurrentMirror ? 0 : assetSizeBytes;
      if (effectiveAvailableBytes < requiredAdditionalBytes) {
        ineligibleShards.push({ ...baseDiag, reason: 'INSUFFICIENT_CAPACITY' });
        continue;
      }
      tier = 1; // Tier 1 = verified sufficient capacity
      // Smooth logarithmic capacity weight (MB scale) so larger shards hold more assets
      // while avoiding excessive churn on small usage fluctuations.
      const basisBytes = effectiveAvailableBytes + (isCurrentMirror ? assetSizeBytes : 0);
      const basisMb = Math.max(1, basisBytes / (1024 * 1024));
      weight = Math.log2(basisMb + 2);
    } else if (requireVerifiedCapacity) {
      ineligibleShards.push({ ...baseDiag, reason: 'CAPACITY_UNVERIFIED' });
      continue;
    }

    const u = deterministicUnitFloat(assetIdentity || 'default', shard.shardId);
    // Weighted Rendezvous Hashing: score = -weight / ln(u) (since u in (0,1), ln(u) < 0, score > 0)
    const hrwScore = u >= 1 ? weight * 1e9 : -weight / Math.log(u);

    eligibleScored.push({
      shard,
      tier,
      weight,
      hrwScore,
      capacityVerified: hasVerifiedCapacity,
      effectiveAvailableBytes,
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
    algorithm: HYDRA_PLACEMENT_ALGORITHM,
    assetIdentity,
    category,
    selectedShard: selected ? selected.shard : null,
    selectedCapacityVerified: selected ? selected.capacityVerified : false,
    selectedScore: selected ? Number(selected.hrwScore.toFixed(6)) : null,
    rankedCandidates,
    ineligibleShards,
    failureDomainDiversity: evaluateMirrorFailureDomainDiversity(categoryMirrors),
  };
}

/**
 * Compute deterministic desired backup placement across all active assets in a drive.
 * Assets are processed in canonical sorted order (logicalPath asc, assetId asc)
 * so batch capacity reservation is 100% deterministic and order-independent.
 */
export function planAutonomousMirrorDistribution(input = {}) {
  const {
    assets = [],
    primaryShards = [],
    mirrorShards = [],
    requireVerifiedCapacity = false,
    gitSizeLimitBytes = HYDRA_DEFAULT_GIT_SIZE_LIMIT_BYTES,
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
    const decision = selectDeterministicMirrorPlacement({
      asset,
      category: asset.classificationCategory,
      primaryShard,
      primaryShards,
      mirrorShards,
      currentMirrorShardId: asset.mirrorShardId || null,
      projectedUsageByShard,
      requireVerifiedCapacity,
      gitSizeLimitBytes,
    });

    const desiredMirrorShardId = decision.selectedShard ? decision.selectedShard.shardId : null;
    const observedMirrorShardId = asset.mirrorShardId || null;
    const needsMigration = Boolean(desiredMirrorShardId && desiredMirrorShardId !== observedMirrorShardId);
    const isUnprotected = !desiredMirrorShardId;

    if (desiredMirrorShardId) {
      distributionByShard[desiredMirrorShardId] = (distributionByShard[desiredMirrorShardId] || 0) + 1;
      // Reserve capacity for assets that will newly move onto desiredMirrorShardId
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
  for (const cat of HYDRA_CATEGORIES) {
    const catMirrors = (mirrorShards || []).filter((s) => s && s.role === 'mirror' && s.category === cat);
    failureDomainByCategory[cat] = evaluateMirrorFailureDomainDiversity(catMirrors);
  }

  return {
    algorithm: HYDRA_PLACEMENT_ALGORITHM,
    totalActiveAssets: activeAssets.length,
    alignedCount,
    migrationsNeeded,
    unprotectedCount,
    distributionByShard,
    failureDomainByCategory,
    placements,
  };
}
