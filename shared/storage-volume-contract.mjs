/**
 * Canonical Storage Volume contract for ATAX Capability Workflows.
 *
 * Storage Volumes are native workflow nodes (`kind: 'storage_volume'`) that
 * allow workflows to read, write, list, and delete files across Backblaze B2,
 * Cloudflare R2, Remote macOS folders, Remote Linux folders, and custom
 * storage providers without ever exposing provider credentials to agents.
 */

export const STORAGE_VOLUME_NODE_KIND = 'storage_volume';

export const STORAGE_VOLUME_PROVIDERS = Object.freeze([
  'backblaze_b2',
  'cloudflare_r2',
  'remote_macos',
  'remote_linux',
  's3_compatible',
  'supabase_storage',
  'google_drive',
  'custom',
]);

export const STORAGE_VOLUME_OPERATIONS = Object.freeze([
  'read',
  'write',
  'list',
  'delete',
]);

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  'secret',
  'secretKey',
  'secret_key',
  'accessKey',
  'access_key',
  'accessKeyId',
  'access_key_id',
  'applicationKey',
  'application_key',
  'applicationKeyId',
  'application_key_id',
  'apiKey',
  'api_key',
  'token',
  'password',
  'passwd',
  'privateKey',
  'private_key',
  'credentials',
  'authorization',
]);

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function normalizeVolumePath(rawPath, { allowEmpty = true } = {}) {
  if (rawPath === undefined || rawPath === null || rawPath === '') {
    if (allowEmpty) return '';
    throw new TypeError('Storage Volume path is required.');
  }
  if (typeof rawPath !== 'string') {
    throw new TypeError('Storage Volume path must be a string.');
  }
  if (rawPath.includes('\0')) {
    throw new TypeError('Storage Volume path must not contain null bytes.');
  }
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/').filter((s) => s.length > 0);
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new TypeError(`Storage Volume path traversal segment "${seg}" is not allowed.`);
    }
  }
  return segments.join('/');
}

export function hasForbiddenVolumeCredentials(value, seen = new WeakSet()) {
  if (value === null || value === undefined || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenVolumeCredentials(item, seen));
  }
  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_CREDENTIAL_KEYS.has(key)) return true;
    if (hasForbiddenVolumeCredentials(val, seen)) return true;
  }
  return false;
}

export function normalizeVolumePermissions(permissions) {
  if (!Array.isArray(permissions) || permissions.length === 0) {
    return [];
  }
  const unique = [];
  for (const raw of permissions) {
    const op = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!STORAGE_VOLUME_OPERATIONS.includes(op)) {
      throw new TypeError(
        `Unsupported Storage Volume permission "${raw}". Allowed: ${STORAGE_VOLUME_OPERATIONS.join(', ')}.`
      );
    }
    if (!unique.includes(op)) unique.push(op);
  }
  return unique;
}

export function createStorageVolumeDescriptor({
  volumeId,
  name,
  provider,
  accountAlias = null,
  bucketOrRoot = '',
  basePath = '',
  workerId = null,
  permissions = ['read', 'list'],
  providerConfig = {},
} = {}) {
  const cleanId = typeof volumeId === 'string' ? volumeId.trim() : '';
  if (!cleanId) throw new TypeError('Storage Volume volumeId is required.');
  const cleanProvider = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
  if (!STORAGE_VOLUME_PROVIDERS.includes(cleanProvider)) {
    throw new TypeError(
      `Unsupported Storage Volume provider "${provider}". Allowed: ${STORAGE_VOLUME_PROVIDERS.join(', ')}.`
    );
  }
  if (hasForbiddenVolumeCredentials(providerConfig)) {
    throw new TypeError('Storage Volume descriptor must never embed raw provider credentials.');
  }
  const cleanPermissions = normalizeVolumePermissions(permissions);
  if (cleanPermissions.length === 0) {
    throw new TypeError('Storage Volume descriptor requires at least one explicit permission.');
  }
  const cleanBasePath = normalizeVolumePath(basePath, { allowEmpty: true });
  return Object.freeze({
    volumeId: cleanId,
    name: typeof name === 'string' && name.trim() ? name.trim() : cleanId,
    provider: cleanProvider,
    accountAlias: typeof accountAlias === 'string' && accountAlias.trim() ? accountAlias.trim() : null,
    bucketOrRoot: typeof bucketOrRoot === 'string' ? bucketOrRoot.trim() : '',
    basePath: cleanBasePath,
    workerId: typeof workerId === 'string' && workerId.trim() ? workerId.trim() : null,
    permissions: Object.freeze(cleanPermissions),
    providerConfig: Object.freeze({ ...(isRecord(providerConfig) ? providerConfig : {}) }),
  });
}

export function validateStorageVolumeNode(node) {
  const errors = [];
  if (!isRecord(node)) {
    return { valid: false, errors: ['Storage Volume node must be an object.'] };
  }
  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  if (hasForbiddenVolumeCredentials(node)) {
    errors.push(`Storage Volume node "${id}" must not contain embedded provider credentials.`);
  }
  const volumeId = typeof node.volumeId === 'string' ? node.volumeId.trim() : '';
  if (!volumeId) {
    errors.push(`Storage Volume node "${id}" requires volumeId.`);
  }
  const provider = typeof node.provider === 'string' ? node.provider.trim().toLowerCase() : '';
  if (!STORAGE_VOLUME_PROVIDERS.includes(provider)) {
    errors.push(
      `Storage Volume node "${id}" has unsupported provider "${node.provider}". Allowed: ${STORAGE_VOLUME_PROVIDERS.join(', ')}.`
    );
  }
  const operation = typeof node.operation === 'string' ? node.operation.trim().toLowerCase() : '';
  if (!STORAGE_VOLUME_OPERATIONS.includes(operation)) {
    errors.push(
      `Storage Volume node "${id}" has invalid operation "${node.operation}". Allowed: ${STORAGE_VOLUME_OPERATIONS.join(', ')}.`
    );
  }
  if (!Array.isArray(node.permissions) || node.permissions.length === 0) {
    errors.push(`Storage Volume node "${id}" requires explicit non-empty permissions array.`);
  } else {
    try {
      const normalizedPerms = normalizeVolumePermissions(node.permissions);
      if (operation && !normalizedPerms.includes(operation)) {
        errors.push(
          `Storage Volume node "${id}" operation "${operation}" is not authorized by node permissions [${normalizedPerms.join(', ')}].`
        );
      }
    } catch (err) {
      errors.push(`Storage Volume node "${id}": ${err.message}`);
    }
  }
  if (node.path !== undefined) {
    try {
      normalizeVolumePath(node.path, { allowEmpty: operation === 'list' });
    } catch (err) {
      errors.push(`Storage Volume node "${id}": ${err.message}`);
    }
  } else if (operation && operation !== 'list') {
    errors.push(`Storage Volume node "${id}" requires path for "${operation}" operation.`);
  }
  if (node.basePath !== undefined) {
    try {
      normalizeVolumePath(node.basePath, { allowEmpty: true });
    } catch (err) {
      errors.push(`Storage Volume node "${id}": ${err.message}`);
    }
  }
  return { valid: errors.length === 0, errors };
}

export function assertStorageVolumeOperationAuthorized({
  volume,
  operation,
  path = '',
  grant = null,
  nowMs = Date.now(),
} = {}) {
  if (!isRecord(volume)) {
    throw new Error('Storage Volume descriptor is required for authorization.');
  }
  const op = typeof operation === 'string' ? operation.trim().toLowerCase() : '';
  if (!STORAGE_VOLUME_OPERATIONS.includes(op)) {
    throw new Error(`Unsupported Storage Volume operation "${operation}".`);
  }
  const volumePerms = normalizeVolumePermissions(volume.permissions || []);
  if (!volumePerms.includes(op)) {
    throw new Error(
      `Storage Volume "${volume.volumeId}" does not permit "${op}" (allowed: ${volumePerms.join(', ') || 'none'}).`
    );
  }
  const safePath = normalizeVolumePath(path, { allowEmpty: op === 'list' });
  const basePath = normalizeVolumePath(volume.basePath || '', { allowEmpty: true });
  if (basePath && safePath && safePath !== basePath && !safePath.startsWith(`${basePath}/`)) {
    throw new Error(
      `Path "${safePath}" escapes Storage Volume "${volume.volumeId}" basePath "${basePath}".`
    );
  }
  if (grant) {
    if (grant.revokedAt) {
      throw new Error(`Storage Volume grant "${grant.grantId || 'unknown'}" has been revoked.`);
    }
    if (grant.expiresAt && Date.parse(grant.expiresAt) <= nowMs) {
      throw new Error(`Storage Volume grant "${grant.grantId || 'unknown'}" has expired.`);
    }
    if (grant.resourceId && grant.resourceId !== volume.volumeId) {
      throw new Error(
        `Storage Volume grant targets "${grant.resourceId}", not "${volume.volumeId}".`
      );
    }
    const grantOps = normalizeVolumePermissions(grant.operations || grant.permissions || []);
    if (!grantOps.includes(op)) {
      throw new Error(
        `Scoped grant does not authorize "${op}" on Storage Volume "${volume.volumeId}" (granted: ${grantOps.join(', ') || 'none'}).`
      );
    }
  }
  return {
    authorized: true,
    volumeId: volume.volumeId,
    provider: volume.provider,
    operation: op,
    resolvedPath: basePath && !safePath.startsWith(basePath)
      ? (safePath ? `${basePath}/${safePath}` : basePath)
      : safePath,
  };
}
