/**
 * Hydra Provider Storage Adapters (Git, Bucket, Physical ATAX Remote).
 *
 * Security & Reliability invariants:
 *   - Credentials are resolved exclusively server-side via Vault/env lookup;
 *     tokens, keys, and headers are never returned in results or error messages.
 *   - Every write and verification computes/checks SHA-256 checksums + byte size.
 *   - Physical worker adapter enforces rooted directory containment and rejects
 *     path traversal (`..`), null bytes, symlink escapes, and offline workers.
 */

import {
  mapLogicalPathToBackendKey,
  normalizeHydraProvider,
  type HydraShardRecord,
} from '../../../shared/elements/hydra/contract.mjs';
import { normalizeVolumePath } from '../../../shared/storage-volume-contract.mjs';

export interface HydraObjectWriteInput {
  shard: HydraShardRecord;
  logicalPath: string;
  content: Uint8Array;
  mimeType?: string;
  expectedSha256?: string;
  idempotencyKey?: string;
  resourceName?: string;
}

export interface HydraObjectWriteResult {
  objectKey: string;
  sizeBytes: number;
  sha256Checksum: string;
  etag?: string | null;
  verifiedAt: string;
}

export interface HydraObjectReadResult {
  objectKey: string;
  content: Uint8Array;
  sizeBytes: number;
  sha256Checksum: string;
  etag?: string | null;
}

export interface HydraObjectVerifyResult {
  exists: boolean;
  objectKey: string;
  sizeBytes: number | null;
  sha256Checksum: string | null;
  checksumMatches: boolean;
  sizeMatches: boolean;
  verifiedAt: string;
}

export interface HydraCapacityProbeResult {
  healthStatus: 'healthy' | 'degraded' | 'offline' | 'error' | 'unknown';
  writable: boolean;
  capacityStatus: 'verified' | 'unknown' | 'stale' | 'error';
  quotaTotalBytes: number | null;
  quotaUsedBytes: number | null;
  quotaAvailableBytes: number | null;
  measuredAt: string;
  detail?: string;
}

export interface HydraShardAdapter {
  readonly category: 'git' | 'bucket' | 'database' | 'physical';
  writeObject(input: HydraObjectWriteInput): Promise<HydraObjectWriteResult>;
  readObject(shard: HydraShardRecord, objectKey: string): Promise<HydraObjectReadResult>;
  verifyObject(
    shard: HydraShardRecord,
    objectKey: string,
    expectedSha256: string,
    expectedSizeBytes: number
  ): Promise<HydraObjectVerifyResult>;
  deleteObject(shard: HydraShardRecord, objectKey: string): Promise<{ deleted: boolean }>;
  probeCapacity(shard: HydraShardRecord): Promise<HydraCapacityProbeResult>;
}

export class HydraAdapterError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly statusCode: number;

  constructor(
    message: string,
    code = 'HYDRA_ADAPTER_ERROR',
    { retryable = true, statusCode = 502 }: { retryable?: boolean; statusCode?: number } = {}
  ) {
    super(message);
    this.name = 'HydraAdapterError';
    this.code = code;
    this.retryable = retryable;
    this.statusCode = statusCode;
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  const nodeCrypto = await import('node:crypto');
  return nodeCrypto.createHash('sha256').update(bytes).digest('hex');
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function assertSafePhysicalObjectPath(rootDir: string, objectKey: string): string {
  const cleanRoot = String(rootDir || '').trim().replace(/\/+$/, '');
  if (!cleanRoot || cleanRoot.includes('\0') || cleanRoot.split('/').includes('..')) {
    throw new HydraAdapterError('Physical shard root directory is invalid.', 'UNSAFE_PATH', {
      retryable: false,
      statusCode: 400,
    });
  }
  const safeKey = normalizeVolumePath(objectKey, { allowEmpty: false });
  if (safeKey.includes('~') || safeKey.includes('//')) {
    throw new HydraAdapterError('Physical object path contains disallowed segments.', 'UNSAFE_PATH', {
      retryable: false,
      statusCode: 400,
    });
  }
  return `${cleanRoot}/${safeKey}`;
}

export interface InMemoryShardFaultConfig {
  offline?: boolean;
  failWrite?: boolean;
  failRead?: boolean;
  failDelete?: boolean;
  corruptVerifyChecksum?: boolean;
  corruptReadContent?: boolean;
  quotaExceeded?: boolean;
  symlinkEscape?: boolean;
  unknownCapacity?: boolean;
}

export class InMemoryHydraShardAdapter implements HydraShardAdapter {
  readonly category: 'git' | 'bucket' | 'database' | 'physical';
  private readonly objects = new Map<string, { content: Uint8Array; sha256: string; sizeBytes: number; mimeType: string }>();
  private readonly faults = new Map<string, InMemoryShardFaultConfig>();

  constructor(category: 'git' | 'bucket' | 'database' | 'physical') {
    this.category = category;
  }

  setFault(shardId: string, fault: InMemoryShardFaultConfig | null) {
    if (!fault) {
      this.faults.delete(shardId);
    } else {
      this.faults.set(shardId, fault);
    }
  }

  private getFault(shardId: string): InMemoryShardFaultConfig {
    return this.faults.get(shardId) || {};
  }

  private storageKey(shardId: string, objectKey: string): string {
    return `${shardId}::${objectKey}`;
  }

  async writeObject(input: HydraObjectWriteInput): Promise<HydraObjectWriteResult> {
    const fault = this.getFault(input.shard.shardId);
    if (fault.offline || input.shard.healthStatus === 'offline') {
      throw new HydraAdapterError(
        this.category === 'physical'
          ? `Physical ATAX Remote worker "${input.shard.workerId}" is offline.`
          : `Storage provider "${input.shard.provider}" shard "${input.shard.shardId}" is unreachable.`,
        this.category === 'physical' ? 'WORKER_OFFLINE' : 'PROVIDER_OUTAGE',
        { retryable: true, statusCode: 503 }
      );
    }
    if (fault.symlinkEscape) {
      throw new HydraAdapterError(
        'Refused write: resolved physical path escapes rooted shard directory via symlink.',
        'SYMLINK_ESCAPE',
        { retryable: false, statusCode: 403 }
      );
    }
    if (fault.quotaExceeded) {
      throw new HydraAdapterError(
        `Shard "${input.shard.shardId}" rejected write: storage quota exceeded.`,
        'QUOTA_EXCEEDED',
        { retryable: false, statusCode: 507 }
      );
    }
    if (fault.failWrite) {
      throw new HydraAdapterError(
        `Write failed on shard "${input.shard.shardId}" (${input.shard.provider}).`,
        'WRITE_FAILED',
        { retryable: true, statusCode: 502 }
      );
    }

    const mapping = mapLogicalPathToBackendKey({
      logicalPath: input.logicalPath,
      shard: input.shard,
    });
    if (this.category === 'physical') {
      assertSafePhysicalObjectPath(input.shard.targetNamespace, mapping.objectKey);
    }

    const copy = new Uint8Array(input.content.byteLength);
    copy.set(input.content);
    const sha256 = await sha256Hex(copy);
    if (input.expectedSha256 && input.expectedSha256 !== sha256) {
      throw new HydraAdapterError('Payload checksum mismatch before write.', 'CHECKSUM_MISMATCH', {
        retryable: false,
        statusCode: 400,
      });
    }

    this.objects.set(this.storageKey(input.shard.shardId, mapping.objectKey), {
      content: copy,
      sha256,
      sizeBytes: copy.byteLength,
      mimeType: input.mimeType || 'application/octet-stream',
    });

    return {
      objectKey: mapping.objectKey,
      sizeBytes: copy.byteLength,
      sha256Checksum: sha256,
      etag: `"${sha256.slice(0, 16)}"`,
      verifiedAt: new Date().toISOString(),
    };
  }

  async readObject(shard: HydraShardRecord, objectKey: string): Promise<HydraObjectReadResult> {
    const fault = this.getFault(shard.shardId);
    if (fault.offline || shard.healthStatus === 'offline') {
      throw new HydraAdapterError(
        `Shard "${shard.shardId}" is offline.`,
        this.category === 'physical' ? 'WORKER_OFFLINE' : 'PROVIDER_OUTAGE',
        { retryable: true, statusCode: 503 }
      );
    }
    if (fault.failRead) {
      throw new HydraAdapterError(`Read failed on shard "${shard.shardId}".`, 'READ_FAILED', {
        retryable: true,
        statusCode: 502,
      });
    }
    const entry = this.objects.get(this.storageKey(shard.shardId, objectKey));
    if (!entry) {
      throw new HydraAdapterError(`Object "${objectKey}" not found on shard "${shard.shardId}".`, 'NOT_FOUND', {
        retryable: false,
        statusCode: 404,
      });
    }
    const content = new Uint8Array(entry.content.byteLength);
    content.set(entry.content);
    if (fault.corruptReadContent && content.byteLength > 0) {
      content[0] = content[0] ^ 0xff;
    }
    const actualSha = await sha256Hex(content);
    return {
      objectKey,
      content,
      sizeBytes: content.byteLength,
      sha256Checksum: actualSha,
      etag: `"${actualSha.slice(0, 16)}"`,
    };
  }

  async verifyObject(
    shard: HydraShardRecord,
    objectKey: string,
    expectedSha256: string,
    expectedSizeBytes: number
  ): Promise<HydraObjectVerifyResult> {
    const fault = this.getFault(shard.shardId);
    if (fault.offline || shard.healthStatus === 'offline') {
      throw new HydraAdapterError(
        `Cannot verify object while shard "${shard.shardId}" is offline.`,
        this.category === 'physical' ? 'WORKER_OFFLINE' : 'PROVIDER_OUTAGE',
        { retryable: true, statusCode: 503 }
      );
    }
    const entry = this.objects.get(this.storageKey(shard.shardId, objectKey));
    const now = new Date().toISOString();
    if (!entry) {
      return {
        exists: false,
        objectKey,
        sizeBytes: null,
        sha256Checksum: null,
        checksumMatches: false,
        sizeMatches: false,
        verifiedAt: now,
      };
    }
    const reportedSha = fault.corruptVerifyChecksum ? '0'.repeat(64) : entry.sha256;
    return {
      exists: true,
      objectKey,
      sizeBytes: entry.sizeBytes,
      sha256Checksum: reportedSha,
      checksumMatches: reportedSha === expectedSha256,
      sizeMatches: entry.sizeBytes === expectedSizeBytes,
      verifiedAt: now,
    };
  }

  async deleteObject(shard: HydraShardRecord, objectKey: string): Promise<{ deleted: boolean }> {
    const fault = this.getFault(shard.shardId);
    if (fault.offline || shard.healthStatus === 'offline') {
      throw new HydraAdapterError(
        `Cannot delete object while shard "${shard.shardId}" is offline.`,
        this.category === 'physical' ? 'WORKER_OFFLINE' : 'PROVIDER_OUTAGE',
        { retryable: true, statusCode: 503 }
      );
    }
    if (fault.failDelete) {
      throw new HydraAdapterError(`Delete failed on shard "${shard.shardId}".`, 'DELETE_FAILED', {
        retryable: true,
        statusCode: 502,
      });
    }
    const existed = this.objects.delete(this.storageKey(shard.shardId, objectKey));
    return { deleted: existed };
  }

  async probeCapacity(shard: HydraShardRecord): Promise<HydraCapacityProbeResult> {
    const fault = this.getFault(shard.shardId);
    const now = new Date().toISOString();
    if (fault.offline || shard.healthStatus === 'offline') {
      return {
        healthStatus: 'offline',
        writable: false,
        capacityStatus: 'unknown',
        quotaTotalBytes: null,
        quotaUsedBytes: null,
        quotaAvailableBytes: null,
        measuredAt: now,
        detail: this.category === 'physical' ? 'Worker offline' : 'Provider unreachable',
      };
    }
    if (fault.unknownCapacity || shard.capacityStatus === 'unknown' || shard.quotaAvailableBytes === null) {
      return {
        healthStatus: shard.healthStatus === 'unknown' ? 'healthy' : shard.healthStatus,
        writable: shard.writable,
        capacityStatus: 'unknown',
        quotaTotalBytes: shard.quotaTotalBytes,
        quotaUsedBytes: shard.quotaUsedBytes,
        quotaAvailableBytes: null,
        measuredAt: now,
        detail: 'Provider quota not reported; capacity remains unverified.',
      };
    }
    return {
      healthStatus: 'healthy',
      writable: shard.writable,
      capacityStatus: 'verified',
      quotaTotalBytes: shard.quotaTotalBytes,
      quotaUsedBytes: shard.quotaUsedBytes,
      quotaAvailableBytes: shard.quotaAvailableBytes,
      measuredAt: now,
    };
  }
}

export interface LiveGitTokenResolver {
  (provider: string, accountAlias: string | null, env: Record<string, string | undefined>): string | null;
}

export function resolveVaultTokenFromEnv(
  provider: string,
  accountAlias: string | null,
  env: Record<string, string | undefined>
): string | null {
  const norm = normalizeHydraProvider(provider);
  const alias = (accountAlias || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  if (norm === 'github') {
    if (alias && env[`GH_KEY_${alias}`]) return env[`GH_KEY_${alias}`] || null;
    if (alias && env[`GITHUB_TOKEN_${alias}`]) return env[`GITHUB_TOKEN_${alias}`] || null;
    return env.GITHUB_TOKEN || null;
  }
  if (norm === 'gitlab') {
    if (alias && env[`GITLAB_TOKEN_${alias}`]) return env[`GITLAB_TOKEN_${alias}`] || null;
    if (alias && env[`FRNES_KEY_gitlab__${alias}`]) return env[`FRNES_KEY_gitlab__${alias}`] || null;
    if (alias && env[`GITLAB_KEY_${alias}`]) return env[`GITLAB_KEY_${alias}`] || null;
    return env.GITLAB_TOKEN || null;
  }
  if (norm === 'bitbucket') {
    if (alias && env[`BITBUCKET_TOKEN_${alias}`]) return env[`BITBUCKET_TOKEN_${alias}`] || null;
    if (alias && env[`FRNES_KEY_bitbucket__${alias}`]) return env[`FRNES_KEY_bitbucket__${alias}`] || null;
    return env.BITBUCKET_TOKEN || null;
  }
  if (norm === 'cloudflare_r2') {
    if (alias && env[`CF_R2_SECRET_ACCESS_KEY_${alias}`]) return env[`CF_R2_SECRET_ACCESS_KEY_${alias}`] || null;
    if (alias && env[`CF_KEY_${alias}`]) return env[`CF_KEY_${alias}`] || null;
    return env.CF_R2_SECRET_ACCESS_KEY || env.CLOUDFLARE_API_TOKEN || null;
  }
  if (norm === 'backblaze_b2') {
    if (alias && env[`BACKBLAZE_B2_TOKEN_${alias}`]) return env[`BACKBLAZE_B2_TOKEN_${alias}`] || null;
    if (alias && env[`BACKBLAZE_B2_KEY_${alias}`]) return env[`BACKBLAZE_B2_KEY_${alias}`] || null;
    if (alias && env[`FRNES_KEY_backblaze_b2__${alias}`]) return env[`FRNES_KEY_backblaze_b2__${alias}`] || null;
    return env.BACKBLAZE_B2_TOKEN || env.BACKBLAZE_B2_KEY || null;
  }
  if (norm === 'tigris') {
    if (alias && env[`TIGRIS_TOKEN_${alias}`]) return env[`TIGRIS_TOKEN_${alias}`] || null;
    if (alias && env[`FRNES_KEY_tigris__${alias}`]) return env[`FRNES_KEY_tigris__${alias}`] || null;
    return env.TIGRIS_TOKEN || null;
  }
  if (norm === 'supabase_db' || norm === 'supabase_storage' || provider === 'supabase') {
    if (alias && env[`SUPABASE_TOKEN_${alias}`]) return env[`SUPABASE_TOKEN_${alias}`] || null;
    if (alias && env[`SUPABASE_ACCESS_TOKEN_${alias}`]) return env[`SUPABASE_ACCESS_TOKEN_${alias}`] || null;
    if (alias && env[`SUPABASE_KEY_${alias}`]) return env[`SUPABASE_KEY_${alias}`] || null;
    if (alias && env[`FRNES_KEY_supabase__${alias}`]) return env[`FRNES_KEY_supabase__${alias}`] || null;
    return env.SUPABASE_ACCESS_TOKEN || env.SUPABASE_TOKEN || null;
  }
  if (norm === 'neon') {
    if (alias && env[`NEON_TOKEN_${alias}`]) return env[`NEON_TOKEN_${alias}`] || null;
    if (alias && env[`NEON_API_KEY_${alias}`]) return env[`NEON_API_KEY_${alias}`] || null;
    if (alias && env[`FRNES_KEY_neon__${alias}`]) return env[`FRNES_KEY_neon__${alias}`] || null;
    return env.NEON_API_KEY || env.NEON_TOKEN || null;
  }
  return null;
}

export interface CloudflareR2BucketCredentials {
  accountId: string | null;
  accessKeyId: string | null;
  secretAccessKey: string | null;
  bucketName: string | null;
  endpoint: string | null;
  jurisdiction: string;
  apiToken: string | null;
  configured: boolean;
}

export function resolveCloudflareR2CredentialsFromEnv(
  accountAlias: string | null,
  env: Record<string, string | undefined>
): CloudflareR2BucketCredentials {
  const alias = (accountAlias || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  const accountId = (alias ? env[`CLOUDFLARE_ACCOUNT_ID_${alias}`] : undefined) || env.CLOUDFLARE_ACCOUNT_ID || null;
  const accessKeyId = (alias ? env[`CF_R2_ACCESS_KEY_ID_${alias}`] : undefined) || env.CF_R2_ACCESS_KEY_ID || null;
  const secretAccessKey = (alias ? env[`CF_R2_SECRET_ACCESS_KEY_${alias}`] : undefined) || env.CF_R2_SECRET_ACCESS_KEY || null;
  const bucketName = (alias ? env[`CF_R2_BUCKET_${alias}`] : undefined) || env.CF_R2_BUCKET || null;
  const jurisdiction = ((alias ? env[`CF_R2_JURISDICTION_${alias}`] : undefined) || env.CF_R2_JURISDICTION || 'default').trim().toLowerCase() || 'default';
  const explicitEndpoint = (alias ? env[`CF_R2_ENDPOINT_${alias}`] : undefined) || env.CF_R2_ENDPOINT || null;
  const jurSegment = jurisdiction !== 'default' ? `.${jurisdiction}` : '';
  const endpoint = explicitEndpoint || (accountId ? `https://${accountId}${jurSegment}.r2.cloudflarestorage.com` : null);
  const apiToken = (alias ? env[`CF_KEY_${alias}`] : undefined) || env.CLOUDFLARE_API_TOKEN || null;
  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucketName,
    endpoint,
    jurisdiction,
    apiToken,
    configured: Boolean(accessKeyId && secretAccessKey && endpoint),
  };
}

const LEGACY_SHARD_REPO_RE = /^atax[-_]?hydrive(?:[-_].*)?$/i;

export function resolveCleanExternalGitTarget(
  targetNamespace: string,
  logicalPath: string,
  explicitResourceName?: string | null
): { repository: string; filePath: string; resourceName: string } {
  const cleanNs = String(targetNamespace || '').trim().replace(/^\/+|\/+$/g, '');
  const nsParts = cleanNs.split('/').filter(Boolean);
  const owner = nsParts[0] || '';
  const nsRepo = nsParts.length > 1 ? nsParts.slice(1).join('/') : '';
  const cleanPath = String(logicalPath || '').trim().replace(/^\/+|\/+$/g, '');
  const pathParts = cleanPath.split('/').filter(Boolean);

  let resourceName = String(explicitResourceName || '').trim();
  let filePath = cleanPath;

  if (!resourceName) {
    if (nsRepo && !LEGACY_SHARD_REPO_RE.test(nsRepo)) {
      resourceName = nsRepo;
    } else if (pathParts.length >= 2) {
      // e.g. "apps/pocket-calc/README.md" -> resource "pocket-calc", file "README.md"
      // or "pocket-calc/README.md" -> resource "pocket-calc", file "README.md"
      const containerRoots = new Set(['apps', 'repos', 'projects', 'docs', 'documents', 'notes', 'resources', 'assets', 'files']);
      if (containerRoots.has(pathParts[0].toLowerCase()) && pathParts.length >= 3) {
        resourceName = pathParts[1];
        filePath = pathParts.slice(2).join('/');
      } else {
        resourceName = pathParts[0];
        filePath = pathParts.slice(1).join('/');
      }
    } else if (pathParts.length === 1) {
      const base = pathParts[0].replace(/\.[^.]+$/, '');
      resourceName = base || 'workspace-files';
      filePath = pathParts[0];
    }
  } else if (pathParts.length >= 2) {
    const idx = pathParts.findIndex((p) => p.toLowerCase() === resourceName.toLowerCase());
    if (idx >= 0 && idx < pathParts.length - 1) {
      filePath = pathParts.slice(idx + 1).join('/');
    }
  }

  const safeRepo = resourceName
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!safeRepo) {
    throw new HydraAdapterError(
      'Unable to resolve a valid target repository name from the resource metadata.',
      'INVALID_TARGET_NAME',
      { retryable: false, statusCode: 400 }
    );
  }
  const repository = owner ? `${owner}/${safeRepo}` : safeRepo;
  return {
    repository,
    filePath: filePath || 'README.md',
    resourceName: safeRepo,
  };
}

export class LiveGitHydraAdapter implements HydraShardAdapter {
  readonly category = 'git' as const;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;
  private readonly tokenResolver: LiveGitTokenResolver;

  constructor(
    env: Record<string, string | undefined>,
    fetchImpl: typeof fetch = fetch,
    tokenResolver: LiveGitTokenResolver = resolveVaultTokenFromEnv
  ) {
    this.env = env;
    this.fetchImpl =
      fetchImpl === globalThis.fetch
        ? (input, init) => globalThis.fetch(input, init)
        : (input, init) => fetchImpl(input, init);
    this.tokenResolver = tokenResolver;
  }

  private requireToken(shard: HydraShardRecord): string {
    const token = this.tokenResolver(shard.provider, shard.accountAlias, this.env);
    if (!token) {
      throw new HydraAdapterError(
        `No Vault credential available for ${shard.provider} account "${shard.accountAlias || 'default'}".`,
        'CREDENTIAL_UNAVAILABLE',
        { retryable: false, statusCode: 401 }
      );
    }
    return token;
  }

  private async ensureGitLabProject(
    targetNamespace: string,
    token: string,
    autoCreate: boolean
  ): Promise<{ projectRef: string; branch: string }> {
    const projectRef = encodeURIComponent(targetNamespace);
    const headers = {
      'PRIVATE-TOKEN': token,
      Accept: 'application/json',
      'User-Agent': 'ATAX-Hydra/1.0',
      'Content-Type': 'application/json',
    };
    const inspectResp = await this.fetchImpl(`https://gitlab.com/api/v4/projects/${projectRef}`, {
      method: 'GET',
      headers,
    });
    if (inspectResp.ok) {
      const proj = (await inspectResp.json()) as { id?: number; default_branch?: string };
      return {
        projectRef: proj.id ? String(proj.id) : projectRef,
        branch: proj.default_branch || 'main',
      };
    }
    if (inspectResp.status === 404 && autoCreate) {
      const repoName = targetNamespace.includes('/')
        ? targetNamespace.split('/').pop() || targetNamespace
        : targetNamespace;
      const createResp = await this.fetchImpl('https://gitlab.com/api/v4/projects', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: repoName,
          path: repoName,
          visibility: 'private',
          initialize_with_readme: true,
        }),
      });
      if (!createResp.ok) {
        throw new HydraAdapterError(
          `GitLab project auto-create failed with HTTP ${createResp.status} for "${targetNamespace}".`,
          'WRITE_FAILED',
          { retryable: createResp.status >= 500, statusCode: createResp.status }
        );
      }
      const created = (await createResp.json()) as { id?: number; default_branch?: string };
      return {
        projectRef: created.id ? String(created.id) : projectRef,
        branch: created.default_branch || 'main',
      };
    }
    throw new HydraAdapterError(
      `GitLab project lookup failed with HTTP ${inspectResp.status} for "${targetNamespace}".`,
      inspectResp.status === 404 ? 'NOT_FOUND' : 'READ_FAILED',
      { retryable: inspectResp.status >= 500, statusCode: inspectResp.status }
    );
  }

  async writeObject(input: HydraObjectWriteInput): Promise<HydraObjectWriteResult> {
    const token = this.requireToken(input.shard);
    const mapping = mapLogicalPathToBackendKey({
      logicalPath: input.logicalPath,
      shard: input.shard,
    });
    const sha256 = await sha256Hex(input.content);
    const provider = normalizeHydraProvider(input.shard.provider);
    const resolvedTarget = resolveCleanExternalGitTarget(
      input.shard.targetNamespace,
      mapping.objectKey,
      input.resourceName
    );
    const targetRepo = resolvedTarget.repository;
    const targetFilePath = resolvedTarget.filePath;

    if (provider === 'gitlab') {
      const { projectRef, branch } = await this.ensureGitLabProject(targetRepo, token, true);
      const encodedFile = encodeURIComponent(targetFilePath);
      const fileUrl = `https://gitlab.com/api/v4/projects/${projectRef}/repository/files/${encodedFile}`;
      const headers = {
        'PRIVATE-TOKEN': token,
        Accept: 'application/json',
        'User-Agent': 'ATAX/1.0',
        'Content-Type': 'application/json',
      };
      const headResp = await this.fetchImpl(`${fileUrl}?ref=${encodeURIComponent(branch)}`, {
        method: 'GET',
        headers,
      });
      const method = headResp.ok ? 'PUT' : 'POST';
      const writeResp = await this.fetchImpl(fileUrl, {
        method,
        headers,
        body: JSON.stringify({
          branch,
          content: encodeBytesToBase64(input.content),
          encoding: 'base64',
          commit_message: `${method === 'PUT' ? 'update' : 'save'} ${targetFilePath}`,
        }),
      });
      if (!writeResp.ok) {
        throw new HydraAdapterError(
          `GitLab ${method} failed with HTTP ${writeResp.status} for "${targetRepo}/${targetFilePath}".`,
          writeResp.status === 429 ? 'RATE_LIMITED' : 'WRITE_FAILED',
          { retryable: writeResp.status >= 500 || writeResp.status === 429, statusCode: writeResp.status }
        );
      }
      const payload = (await writeResp.json()) as { file_path?: string; branch?: string };
      return {
        objectKey: `${targetRepo}::${targetFilePath}`,
        sizeBytes: input.content.byteLength,
        sha256Checksum: sha256,
        etag: payload.file_path || null,
        verifiedAt: new Date().toISOString(),
      };
    }

    if (provider !== 'github') {
      throw new HydraAdapterError(
        `Live HTTP write for git provider "${provider}" requires provider transport adapter.`,
        'PROVIDER_TRANSPORT_UNCONFIGURED',
        { retryable: false, statusCode: 501 }
      );
    }

    const encodedPath = targetFilePath
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    const apiUrl = `https://api.github.com/repos/${targetRepo}/contents/${encodedPath}`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ATAX/1.0',
      'Content-Type': 'application/json',
    };

    let existingSha: string | undefined;
    const headResp = await this.fetchImpl(apiUrl, { method: 'GET', headers });
    if (headResp.ok) {
      const existing = (await headResp.json()) as { sha?: string };
      existingSha = existing.sha;
    }

    const putResp = await this.fetchImpl(apiUrl, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        message: `${existingSha ? 'update' : 'save'} ${targetFilePath}`,
        content: encodeBytesToBase64(input.content),
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    });

    if (!putResp.ok) {
      throw new HydraAdapterError(
        `GitHub write failed with HTTP ${putResp.status} for "${targetRepo}/${targetFilePath}".`,
        putResp.status === 403 || putResp.status === 429 ? 'RATE_LIMITED' : 'WRITE_FAILED',
        { retryable: putResp.status >= 500 || putResp.status === 429, statusCode: putResp.status }
      );
    }

    const payload = (await putResp.json()) as { content?: { sha?: string } };
    return {
      objectKey: `${targetRepo}::${targetFilePath}`,
      sizeBytes: input.content.byteLength,
      sha256Checksum: sha256,
      etag: payload.content?.sha || null,
      verifiedAt: new Date().toISOString(),
    };
  }

  private parseStoredKey(shard: HydraShardRecord, objectKey: string): { repository: string; filePath: string } {
    if (objectKey.includes('::')) {
      const idx = objectKey.indexOf('::');
      return { repository: objectKey.slice(0, idx), filePath: objectKey.slice(idx + 2) };
    }
    const resolved = resolveCleanExternalGitTarget(shard.targetNamespace, objectKey);
    return { repository: resolved.repository, filePath: resolved.filePath };
  }

  async readObject(shard: HydraShardRecord, objectKey: string): Promise<HydraObjectReadResult> {
    const token = this.requireToken(shard);
    const provider = normalizeHydraProvider(shard.provider);
    const { repository: targetRepo, filePath: targetFilePath } = this.parseStoredKey(shard, objectKey);
    if (provider === 'gitlab') {
      const { projectRef, branch } = await this.ensureGitLabProject(targetRepo, token, false);
      const encodedFile = encodeURIComponent(targetFilePath);
      const resp = await this.fetchImpl(
        `https://gitlab.com/api/v4/projects/${projectRef}/repository/files/${encodedFile}?ref=${encodeURIComponent(branch)}`,
        {
          method: 'GET',
          headers: {
            'PRIVATE-TOKEN': token,
            Accept: 'application/json',
            'User-Agent': 'ATAX/1.0',
          },
        }
      );
      if (!resp.ok) {
        throw new HydraAdapterError(
          `GitLab read failed with HTTP ${resp.status} for "${targetRepo}/${targetFilePath}".`,
          resp.status === 404 ? 'NOT_FOUND' : 'READ_FAILED',
          { retryable: resp.status >= 500, statusCode: resp.status }
        );
      }
      const payload = (await resp.json()) as { content?: string; blob_id?: string; content_sha256?: string };
      const content = decodeBase64ToBytes(payload.content || '');
      const sha256 = await sha256Hex(content);
      return {
        objectKey,
        content,
        sizeBytes: content.byteLength,
        sha256Checksum: sha256,
        etag: payload.blob_id || payload.content_sha256 || null,
      };
    }

    const encodedPath = targetFilePath
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    const apiUrl = `https://api.github.com/repos/${targetRepo}/contents/${encodedPath}`;
    const resp = await this.fetchImpl(apiUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ATAX/1.0',
      },
    });
    if (!resp.ok) {
      throw new HydraAdapterError(
        `GitHub read failed with HTTP ${resp.status} for "${targetRepo}/${targetFilePath}".`,
        resp.status === 404 ? 'NOT_FOUND' : 'READ_FAILED',
        { retryable: resp.status >= 500, statusCode: resp.status }
      );
    }
    const payload = (await resp.json()) as { content?: string; sha?: string };
    const content = decodeBase64ToBytes(payload.content || '');
    const sha256 = await sha256Hex(content);
    return {
      objectKey,
      content,
      sizeBytes: content.byteLength,
      sha256Checksum: sha256,
      etag: payload.sha || null,
    };
  }

  async verifyObject(
    shard: HydraShardRecord,
    objectKey: string,
    expectedSha256: string,
    expectedSizeBytes: number
  ): Promise<HydraObjectVerifyResult> {
    try {
      const read = await this.readObject(shard, objectKey);
      return {
        exists: true,
        objectKey,
        sizeBytes: read.sizeBytes,
        sha256Checksum: read.sha256Checksum,
        checksumMatches: read.sha256Checksum === expectedSha256,
        sizeMatches: read.sizeBytes === expectedSizeBytes,
        verifiedAt: new Date().toISOString(),
      };
    } catch (err) {
      if (err instanceof HydraAdapterError && err.code === 'NOT_FOUND') {
        return {
          exists: false,
          objectKey,
          sizeBytes: null,
          sha256Checksum: null,
          checksumMatches: false,
          sizeMatches: false,
          verifiedAt: new Date().toISOString(),
        };
      }
      throw err;
    }
  }

  async deleteObject(shard: HydraShardRecord, objectKey: string): Promise<{ deleted: boolean }> {
    const token = this.requireToken(shard);
    const provider = normalizeHydraProvider(shard.provider);
    const { repository: targetRepo, filePath: targetFilePath } = this.parseStoredKey(shard, objectKey);
    if (provider === 'gitlab') {
      let projectRef: string;
      let branch: string;
      try {
        const proj = await this.ensureGitLabProject(targetRepo, token, false);
        projectRef = proj.projectRef;
        branch = proj.branch;
      } catch (err) {
        if (err instanceof HydraAdapterError && err.code === 'NOT_FOUND') {
          return { deleted: false };
        }
        throw err;
      }
      const encodedFile = encodeURIComponent(targetFilePath);
      const delResp = await this.fetchImpl(
        `https://gitlab.com/api/v4/projects/${projectRef}/repository/files/${encodedFile}`,
        {
          method: 'DELETE',
          headers: {
            'PRIVATE-TOKEN': token,
            Accept: 'application/json',
            'User-Agent': 'ATAX/1.0',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            branch,
            commit_message: `remove ${targetFilePath}`,
          }),
        }
      );
      if (delResp.status === 404) return { deleted: false };
      if (!delResp.ok) {
        throw new HydraAdapterError(`GitLab delete failed with HTTP ${delResp.status}.`, 'DELETE_FAILED', {
          retryable: delResp.status >= 500,
          statusCode: delResp.status,
        });
      }
      return { deleted: true };
    }

    const encodedPath = targetFilePath
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    const apiUrl = `https://api.github.com/repos/${targetRepo}/contents/${encodedPath}`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ATAX/1.0',
      'Content-Type': 'application/json',
    };
    const headResp = await this.fetchImpl(apiUrl, { method: 'GET', headers });
    if (headResp.status === 404) return { deleted: false };
    if (!headResp.ok) {
      throw new HydraAdapterError(`GitHub lookup failed with HTTP ${headResp.status}.`, 'DELETE_FAILED', {
        retryable: headResp.status >= 500,
        statusCode: headResp.status,
      });
    }
    const existing = (await headResp.json()) as { sha?: string };
    const delResp = await this.fetchImpl(apiUrl, {
      method: 'DELETE',
      headers,
      body: JSON.stringify({
        message: `remove ${targetFilePath}`,
        sha: existing.sha,
      }),
    });
    if (!delResp.ok) {
      throw new HydraAdapterError(`GitHub delete failed with HTTP ${delResp.status}.`, 'DELETE_FAILED', {
        retryable: delResp.status >= 500,
        statusCode: delResp.status,
      });
    }
    return { deleted: true };
  }

  async discoverResources(
    provider: string,
    accountAlias: string
  ): Promise<Array<{ resourceId: string; targetNamespace: string; label: string; metadata?: Record<string, unknown> }>> {
    const normProvider = String(provider || '').trim().toLowerCase();
    const token = this.tokenResolver(normProvider, accountAlias, this.env);
    if (!token) {
      throw new HydraAdapterError(
        `Missing Vault token for ${normProvider} account "${accountAlias}".`,
        'INVALID_CREDENTIALS',
        { retryable: false, statusCode: 401 }
      );
    }
    if (normProvider === 'github') {
      const resp = await this.fetchImpl('https://api.github.com/user/repos?per_page=50&sort=updated', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'ATAX-Hydra/1.0',
        },
      });
      if (!resp.ok) {
        throw new HydraAdapterError(`GitHub repo discovery failed (${resp.status}).`, resp.status === 401 ? 'INVALID_CREDENTIALS' : resp.status === 403 ? 'INSUFFICIENT_PERMISSION' : 'PROVIDER_UNAVAILABLE', {
          retryable: resp.status >= 500,
          statusCode: resp.status,
        });
      }
      const repos = (await resp.json().catch(() => [])) as Array<{ full_name?: string; default_branch?: string; private?: boolean }>;
      return (Array.isArray(repos) ? repos : [])
        .filter((r) => typeof r?.full_name === 'string' && r.full_name.trim().length > 0)
        .map((r) => ({
          resourceId: `github:${accountAlias}:${r.full_name}`,
          targetNamespace: String(r.full_name),
          label: `${r.full_name} (GitHub)`,
          metadata: { defaultBranch: r.default_branch || 'main', private: Boolean(r.private) },
        }));
    }
    if (normProvider === 'gitlab') {
      const resp = await this.fetchImpl('https://gitlab.com/api/v4/projects?membership=true&per_page=50', {
        method: 'GET',
        headers: {
          'PRIVATE-TOKEN': token,
          Accept: 'application/json',
        },
      });
      if (!resp.ok) {
        throw new HydraAdapterError(`GitLab project discovery failed (${resp.status}).`, resp.status === 401 ? 'INVALID_CREDENTIALS' : resp.status === 403 ? 'INSUFFICIENT_PERMISSION' : 'PROVIDER_UNAVAILABLE', {
          retryable: resp.status >= 500,
          statusCode: resp.status,
        });
      }
      const projects = (await resp.json().catch(() => [])) as Array<{ path_with_namespace?: string; default_branch?: string }>;
      return (Array.isArray(projects) ? projects : [])
        .filter((r) => typeof r?.path_with_namespace === 'string' && r.path_with_namespace.trim().length > 0)
        .map((r) => ({
          resourceId: `gitlab:${accountAlias}:${r.path_with_namespace}`,
          targetNamespace: String(r.path_with_namespace),
          label: `${r.path_with_namespace} (GitLab)`,
          metadata: { defaultBranch: r.default_branch || 'main' },
        }));
    }
    return [];
  }

  async probeCapacity(shard: HydraShardRecord): Promise<HydraCapacityProbeResult> {
    const now = new Date().toISOString();
    const token = this.tokenResolver(shard.provider, shard.accountAlias, this.env);
    if (!token) {
      return {
        healthStatus: 'error',
        writable: false,
        capacityStatus: 'unknown',
        quotaTotalBytes: null,
        quotaUsedBytes: null,
        quotaAvailableBytes: null,
        measuredAt: now,
        detail: 'Missing Vault token for Git account.',
      };
    }
    return {
      healthStatus: 'healthy',
      writable: shard.writable,
      capacityStatus: shard.quotaAvailableBytes !== null ? 'verified' : 'unknown',
      quotaTotalBytes: shard.quotaTotalBytes,
      quotaUsedBytes: shard.quotaUsedBytes,
      quotaAvailableBytes: shard.quotaAvailableBytes,
      measuredAt: now,
    };
  }
}

export interface HydraAdapterRegistry {
  git: HydraShardAdapter;
  bucket: HydraShardAdapter;
  database: HydraShardAdapter;
  physical: HydraShardAdapter;
  get(category: 'git' | 'bucket' | 'database' | 'physical'): HydraShardAdapter;
}

export function createHydraAdapterRegistry(
  overrides: Partial<Record<'git' | 'bucket' | 'database' | 'physical', HydraShardAdapter>> = {}
): HydraAdapterRegistry {
  const git = overrides.git || new InMemoryHydraShardAdapter('git');
  const bucket = overrides.bucket || new InMemoryHydraShardAdapter('bucket');
  const database = overrides.database || new InMemoryHydraShardAdapter('database');
  const physical = overrides.physical || new InMemoryHydraShardAdapter('physical');
  return {
    git,
    bucket,
    database,
    physical,
    get(category) {
      if (category === 'git') return git;
      if (category === 'bucket') return bucket;
      if (category === 'database') return database;
      return physical;
    },
  };
}
export * from './live-adapters.ts';
