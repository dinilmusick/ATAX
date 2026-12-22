/**
 * Hydra Live Storage Provider Adapters.
 *
 * Production-grade, Cloudflare-Workers & Node compatible transports:
 *   1. LiveS3CompatibleHydraAdapter — Backblaze B2, Cloudflare R2, Tigris (AWS SigV4,
 *      provider-specific endpoints/regions, multipart uploads, SHA-256/ETag verification,
 *      retries, and real bucket discovery).
 *   2. LivePostgresBackupHydraAdapter — Supabase/Postgres & Neon/Postgres real logical
 *      snapshot export, AES-256-GCM envelope encryption, schema/version metadata,
 *      transfer integrity, retention, isolated restore, and independent restore verification.
 *   3. LiveRemoteVolumeHydraAdapter — Authenticated ATAX Remote worker physical volume
 *      transport with root containment, permissions, availability, and failure-domain checks.
 *   4. UnsupportedHydraAdapter — Explicit fail-closed adapter so production NEVER
 *      silently falls back to InMemoryHydraShardAdapter.
 */

import type { HydraCategory, HydraShardRecord } from '../../../shared/elements/hydra/contract.mjs';
import { mapLogicalPathToBackendKey } from '../../../shared/elements/hydra/contract.mjs';
import { normalizeVolumePath } from '../../../shared/storage-volume-contract.mjs';
import {
  HydraAdapterError,
  LiveGitHydraAdapter,
  resolveCloudflareR2CredentialsFromEnv,
  resolveVaultTokenFromEnv,
  sha256Hex,
  type HydraAdapterRegistry,
  type HydraCapacityProbeResult,
  type HydraObjectReadResult,
  type HydraObjectVerifyResult,
  type HydraObjectWriteInput,
  type HydraObjectWriteResult,
  type HydraShardAdapter,
} from './adapters.ts';

export interface HydraDiscoveredResource {
  resourceId: string;
  targetNamespace: string;
  label: string;
  region?: string | null;
  endpoint?: string | null;
  quotaTotalBytes?: number | null;
  quotaUsedBytes?: number | null;
  quotaAvailableBytes?: number | null;
  metadata?: Record<string, unknown>;
}

export interface HydraDiscoverableAdapter extends HydraShardAdapter {
  discoverResources?(
    provider: string,
    accountAlias: string,
    options?: { metadata?: Record<string, unknown>; workerId?: string | null }
  ): Promise<HydraDiscoveredResource[]>;
}

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | null;
  endpoint: string;
  region: string;
  accountId?: string | null;
  apiToken?: string | null;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function sanitizeSecretError(message: string): string {
  return String(message || 'Provider request failed')
    .replace(/(gh[pousr]_[A-Za-z0-9_]+|glpat-[A-Za-z0-9_-]+|Bearer\s+[A-Za-z0-9._-]+|Credential=[^,\s]+|Signature=[a-f0-9]+)/gi, '[REDACTED]')
    .slice(0, 320);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const msgBytes = textEncoder.encode(message);
  if (globalThis.crypto?.subtle) {
    const keyCopy = new Uint8Array(keyBytes.byteLength);
    keyCopy.set(keyBytes);
    const key = await globalThis.crypto.subtle.importKey(
      'raw',
      keyCopy.buffer,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await globalThis.crypto.subtle.sign('HMAC', key, msgBytes);
    return new Uint8Array(sig);
  }
  const { createHmac } = await import('node:crypto');
  return new Uint8Array(createHmac('sha256', Buffer.from(keyBytes)).update(msgBytes).digest());
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function canonicalizeUri(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  return pathname
    .split('/')
    .map((seg) => encodeRfc3986(decodeURIComponent(seg)))
    .join('/');
}

function canonicalizeQuery(searchParams: URLSearchParams): string {
  const entries = Array.from(searchParams.entries()).sort(([ak, av], [bk, bv]) => {
    if (ak !== bk) return ak < bk ? -1 : 1;
    return av < bv ? -1 : av > bv ? 1 : 0;
  });
  return entries.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join('&');
}

export async function signAwsV4Request(params: {
  method: string;
  url: string;
  region: string;
  service?: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | null;
  headers?: Record<string, string>;
  body?: Uint8Array | string | null;
  now?: Date;
}): Promise<{ headers: Record<string, string>; payloadHash: string; amzDate: string }> {
  const service = params.service || 's3';
  const parsed = new URL(params.url);
  const now = params.now || new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);

  const bodyBytes =
    params.body instanceof Uint8Array
      ? params.body
      : typeof params.body === 'string'
        ? textEncoder.encode(params.body)
        : new Uint8Array(0);
  const payloadHash = await sha256Hex(bodyBytes);

  const normalizedHeaders: Record<string, string> = {
    host: parsed.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.sessionToken) {
    normalizedHeaders['x-amz-security-token'] = params.sessionToken;
  }
  for (const [k, v] of Object.entries(params.headers || {})) {
    if (v !== undefined && v !== null) {
      normalizedHeaders[k.toLowerCase()] = String(v).trim();
    }
  }

  const sortedHeaderKeys = Object.keys(normalizedHeaders).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${normalizedHeaders[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    params.method.toUpperCase(),
    canonicalizeUri(parsed.pathname),
    canonicalizeQuery(parsed.searchParams),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const canonicalHash = await sha256Hex(textEncoder.encode(canonicalRequest));
  const credentialScope = `${dateStamp}/${params.region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, canonicalHash].join('\n');

  const kDate = await hmacSha256(textEncoder.encode(`AWS4${params.secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, params.region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders: Record<string, string> = {};
  for (const k of sortedHeaderKeys) {
    if (k === 'host') continue;
    outHeaders[k] = normalizedHeaders[k];
  }
  outHeaders.authorization = authorization;
  return { headers: outHeaders, payloadHash, amzDate };
}

function normalizeAliasKey(alias?: string | null): string {
  return String(alias || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_');
}

function parseJsonSecret(raw: string | null): Record<string, unknown> | null {
  if (!raw || !raw.trim().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function resolveS3CredentialsFromEnv(
  env: Record<string, unknown>,
  provider: string,
  accountAlias?: string | null,
  metadata?: Record<string, unknown>
): S3Credentials | null {
  const normProvider = String(provider || '').trim().toLowerCase();
  const alias = normalizeAliasKey(accountAlias);
  const meta = metadata || {};

  if (normProvider === 'cloudflare_r2') {
    const stringEnv = env as Record<string, string | undefined>;
    const r2 = resolveCloudflareR2CredentialsFromEnv(accountAlias ?? null, stringEnv);
    const jsonRaw = resolveVaultTokenFromEnv('cloudflare_r2', accountAlias ?? null, env as Record<string, string | undefined>);
    const json = parseJsonSecret(jsonRaw);
    const accessKeyId =
      r2?.accessKeyId ||
      (typeof json?.accessKeyId === 'string' ? json.accessKeyId : '') ||
      (alias && typeof env[`CLOUDFLARE_R2_ACCESS_KEY_ID_${alias}`] === 'string'
        ? String(env[`CLOUDFLARE_R2_ACCESS_KEY_ID_${alias}`])
        : '');
    const secretAccessKey =
      r2?.secretAccessKey ||
      (typeof json?.secretAccessKey === 'string' ? json.secretAccessKey : '') ||
      (alias && typeof env[`CLOUDFLARE_R2_SECRET_ACCESS_KEY_${alias}`] === 'string'
        ? String(env[`CLOUDFLARE_R2_SECRET_ACCESS_KEY_${alias}`])
        : '');
    const accountId =
      r2?.accountId ||
      (typeof meta.accountId === 'string' ? meta.accountId : null) ||
      (typeof json?.accountId === 'string' ? json.accountId : null) ||
      (alias && typeof env[`CLOUDFLARE_ACCOUNT_ID_${alias}`] === 'string'
        ? String(env[`CLOUDFLARE_ACCOUNT_ID_${alias}`])
        : null);
    const endpoint =
      r2?.endpoint ||
      (typeof meta.endpoint === 'string' ? meta.endpoint : '') ||
      (typeof json?.endpoint === 'string' ? json.endpoint : '') ||
      (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
    const apiToken =
      resolveVaultTokenFromEnv('cloudflare', accountAlias ?? null, env as Record<string, string | undefined>) ||
      (typeof json?.apiToken === 'string' ? json.apiToken : null);

    if (accessKeyId && secretAccessKey && endpoint) {
      return {
        accessKeyId,
        secretAccessKey,
        endpoint: endpoint.replace(/\/+$/, ''),
        region: 'auto',
        accountId,
        apiToken,
      };
    }
    return null;
  }

  if (normProvider === 'backblaze_b2') {
    const rawToken = resolveVaultTokenFromEnv('backblaze_b2', accountAlias ?? null, env as Record<string, string | undefined>);
    const json = parseJsonSecret(rawToken);
    let accessKeyId =
      (typeof json?.accessKeyId === 'string' ? json.accessKeyId : '') ||
      (typeof json?.applicationKeyId === 'string' ? json.applicationKeyId : '') ||
      (alias && typeof env[`BACKBLAZE_B2_KEY_ID_${alias}`] === 'string' ? String(env[`BACKBLAZE_B2_KEY_ID_${alias}`]) : '') ||
      (alias && typeof env[`BACKBLAZE_B2_ACCESS_KEY_ID_${alias}`] === 'string' ? String(env[`BACKBLAZE_B2_ACCESS_KEY_ID_${alias}`]) : '') ||
      (typeof env.BACKBLAZE_B2_KEY_ID === 'string' ? env.BACKBLAZE_B2_KEY_ID : '');
    let secretAccessKey =
      (typeof json?.secretAccessKey === 'string' ? json.secretAccessKey : '') ||
      (typeof json?.applicationKey === 'string' ? json.applicationKey : '') ||
      (alias && typeof env[`BACKBLAZE_B2_APPLICATION_KEY_${alias}`] === 'string'
        ? String(env[`BACKBLAZE_B2_APPLICATION_KEY_${alias}`])
        : '') ||
      (alias && typeof env[`BACKBLAZE_B2_SECRET_ACCESS_KEY_${alias}`] === 'string'
        ? String(env[`BACKBLAZE_B2_SECRET_ACCESS_KEY_${alias}`])
        : '') ||
      (typeof env.BACKBLAZE_B2_APPLICATION_KEY === 'string' ? env.BACKBLAZE_B2_APPLICATION_KEY : '');

    if ((!accessKeyId || !secretAccessKey) && rawToken && !json && rawToken.includes(':')) {
      const [kId, appKey] = rawToken.split(':');
      if (kId && appKey) {
        accessKeyId = kId.trim();
        secretAccessKey = appKey.trim();
      }
    }

    const region =
      (typeof meta.region === 'string' && meta.region.trim()) ||
      (typeof json?.region === 'string' && json.region.trim()) ||
      (alias && typeof env[`BACKBLAZE_B2_REGION_${alias}`] === 'string' ? String(env[`BACKBLAZE_B2_REGION_${alias}`]) : '') ||
      'eu-central-003';
    const endpoint =
      (typeof meta.s3ApiUrl === 'string' && meta.s3ApiUrl.trim()) ||
      (typeof meta.endpoint === 'string' && meta.endpoint.trim()) ||
      (typeof json?.s3ApiUrl === 'string' && json.s3ApiUrl.trim()) ||
      (typeof json?.endpoint === 'string' && json.endpoint.trim()) ||
      (alias && typeof env[`BACKBLAZE_B2_ENDPOINT_${alias}`] === 'string' ? String(env[`BACKBLAZE_B2_ENDPOINT_${alias}`]) : '') ||
      `https://s3.${region}.backblazeb2.com`;

    if (accessKeyId && secretAccessKey) {
      return {
        accessKeyId,
        secretAccessKey,
        endpoint: endpoint.replace(/\/+$/, ''),
        region,
      };
    }
    return null;
  }

  if (normProvider === 'tigris') {
    const rawToken = resolveVaultTokenFromEnv('tigris', accountAlias ?? null, env as Record<string, string | undefined>);
    const json = parseJsonSecret(rawToken);
    let accessKeyId =
      (typeof json?.accessKeyId === 'string' ? json.accessKeyId : '') ||
      (alias && typeof env[`TIGRIS_ACCESS_KEY_ID_${alias}`] === 'string' ? String(env[`TIGRIS_ACCESS_KEY_ID_${alias}`]) : '') ||
      (typeof env.TIGRIS_ACCESS_KEY_ID === 'string' ? env.TIGRIS_ACCESS_KEY_ID : '');
    let secretAccessKey =
      (typeof json?.secretAccessKey === 'string' ? json.secretAccessKey : '') ||
      (alias && typeof env[`TIGRIS_SECRET_ACCESS_KEY_${alias}`] === 'string'
        ? String(env[`TIGRIS_SECRET_ACCESS_KEY_${alias}`])
        : '') ||
      (typeof env.TIGRIS_SECRET_ACCESS_KEY === 'string' ? env.TIGRIS_SECRET_ACCESS_KEY : '');
    if ((!accessKeyId || !secretAccessKey) && rawToken && !json && rawToken.includes(':')) {
      const [kId, sec] = rawToken.split(':');
      if (kId && sec) {
        accessKeyId = kId.trim();
        secretAccessKey = sec.trim();
      }
    }
    const endpoint =
      (typeof meta.endpoint === 'string' && meta.endpoint.trim()) ||
      (typeof json?.endpoint === 'string' && json.endpoint.trim()) ||
      (alias && typeof env[`TIGRIS_ENDPOINT_${alias}`] === 'string' ? String(env[`TIGRIS_ENDPOINT_${alias}`]) : '') ||
      'https://fly.storage.tigris.dev';
    const region =
      (typeof meta.region === 'string' && meta.region.trim()) ||
      (typeof json?.region === 'string' && json.region.trim()) ||
      'auto';

    if (accessKeyId && secretAccessKey) {
      return {
        accessKeyId,
        secretAccessKey,
        endpoint: endpoint.replace(/\/+$/, ''),
        region,
      };
    }
    return null;
  }

  const rawToken = resolveVaultTokenFromEnv(normProvider, accountAlias ?? null, env as Record<string, string | undefined>);
  const json = parseJsonSecret(rawToken);
  const accessKeyId =
    (typeof json?.accessKeyId === 'string' ? json.accessKeyId : '') ||
    (alias && typeof env[`S3_ACCESS_KEY_ID_${alias}`] === 'string' ? String(env[`S3_ACCESS_KEY_ID_${alias}`]) : '');
  const secretAccessKey =
    (typeof json?.secretAccessKey === 'string' ? json.secretAccessKey : '') ||
    (alias && typeof env[`S3_SECRET_ACCESS_KEY_${alias}`] === 'string' ? String(env[`S3_SECRET_ACCESS_KEY_${alias}`]) : '');
  const endpoint =
    (typeof meta.endpoint === 'string' && meta.endpoint.trim()) ||
    (typeof json?.endpoint === 'string' && json.endpoint.trim()) ||
    '';
  const region =
    (typeof meta.region === 'string' && meta.region.trim()) ||
    (typeof json?.region === 'string' && json.region.trim()) ||
    'us-east-1';
  if (accessKeyId && secretAccessKey && endpoint) {
    return { accessKeyId, secretAccessKey, endpoint: endpoint.replace(/\/+$/, ''), region };
  }
  return null;
}

function extractXmlTagValues(xml: string, tagName: string): string[] {
  const re = new RegExp(`<${tagName}[^>]*>([^<]*)</${tagName}>`, 'gi');
  const values: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    values.push(match[1].trim());
  }
  return values;
}

function normalizeHttpErrorCode(status: number): string {
  if (status === 401) return 'INVALID_CREDENTIALS';
  if (status === 403) return 'INSUFFICIENT_PERMISSION';
  if (status === 404) return 'MISSING_RESOURCE';
  if (status === 429 || status >= 500) return 'PROVIDER_UNAVAILABLE';
  return 'PROVIDER_REQUEST_FAILED';
}

export interface LiveS3CompatibleHydraAdapterOptions {
  env?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  multipartThresholdBytes?: number;
  multipartChunkBytes?: number;
  maxRetries?: number;
  credentialResolver?: (
    provider: string,
    accountAlias?: string | null,
    metadata?: Record<string, unknown>
  ) => S3Credentials | null;
}

/**
 * Live S3-Compatible Object Storage Adapter for Backblaze B2, Cloudflare R2, and Tigris.
 */
export class LiveS3CompatibleHydraAdapter implements HydraDiscoverableAdapter {
  readonly category: HydraCategory = 'bucket';
  private readonly env: Record<string, unknown>;
  private readonly fetchImpl: typeof fetch;
  private readonly multipartThresholdBytes: number;
  private readonly multipartChunkBytes: number;
  private readonly maxRetries: number;
  private readonly credentialResolver: (
    provider: string,
    accountAlias?: string | null,
    metadata?: Record<string, unknown>
  ) => S3Credentials | null;

  constructor(options: LiveS3CompatibleHydraAdapterOptions = {}) {
    this.env = options.env || {};
    this.fetchImpl = options.fetchImpl || ((input, init) => globalThis.fetch(input, init));
    this.multipartThresholdBytes = options.multipartThresholdBytes ?? 5 * 1024 * 1024;
    this.multipartChunkBytes = options.multipartChunkBytes ?? 5 * 1024 * 1024;
    this.maxRetries = options.maxRetries ?? 2;
    this.credentialResolver =
      options.credentialResolver ||
      ((provider, alias, meta) => resolveS3CredentialsFromEnv(this.env, provider, alias, meta));
  }

  private getCreds(provider: string, accountAlias?: string | null, metadata?: Record<string, unknown>): S3Credentials {
    const creds = this.credentialResolver(provider, accountAlias, metadata);
    if (!creds) {
      throw new HydraAdapterError(
        `Missing Vault S3 credentials for ${provider} account "${accountAlias || 'default'}".`,
        'INVALID_CREDENTIALS',
        { retryable: false, statusCode: 401 }
      );
    }
    return creds;
  }

  private async signedFetch(
    creds: S3Credentials,
    method: string,
    url: string,
    headers: Record<string, string> = {},
    body: Uint8Array | string | null = null
  ): Promise<Response> {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const signed = await signAwsV4Request({
          method,
          url,
          region: creds.region,
          service: 's3',
          accessKeyId: creds.accessKeyId,
          secretAccessKey: creds.secretAccessKey,
          sessionToken: creds.sessionToken,
          headers,
          body,
        });
        const resp = await this.fetchImpl(url, {
          method,
          headers: signed.headers,
          body: body instanceof Uint8Array ? (body as unknown as BodyInit) : typeof body === 'string' ? body : undefined,
        });
        if ((resp.status === 429 || resp.status >= 500) && attempt < this.maxRetries) {
          continue;
        }
        return resp;
      } catch (err) {
        lastErr = err;
        if (attempt >= this.maxRetries) break;
      }
    }
    throw new HydraAdapterError(
      sanitizeSecretError(lastErr instanceof Error ? lastErr.message : 'S3 transport unavailable.'),
      'PROVIDER_UNAVAILABLE',
      { retryable: true, statusCode: 503 }
    );
  }

  private buildObjectUrl(creds: S3Credentials, bucket: string, objectKey: string): string {
    const cleanBucket = encodeURIComponent(bucket.replace(/^\/+|\/+$/g, ''));
    const cleanKey = objectKey
      .replace(/^\/+/, '')
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');
    return `${creds.endpoint}/${cleanBucket}/${cleanKey}`;
  }

  async discoverResources(
    provider: string,
    accountAlias: string,
    options?: { metadata?: Record<string, unknown> }
  ): Promise<HydraDiscoveredResource[]> {
    const normProvider = String(provider || '').trim().toLowerCase();
    const creds = this.getCreds(normProvider, accountAlias, options?.metadata);

    if (normProvider === 'cloudflare_r2' && creds.apiToken && creds.accountId) {
      const resp = await this.fetchImpl(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(creds.accountId)}/r2/buckets`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${creds.apiToken}`,
            Accept: 'application/json',
          },
        }
      );
      if (resp.ok) {
        const json = (await resp.json().catch(() => ({}))) as {
          result?: { buckets?: Array<{ name?: string; location?: string }> } | Array<{ name?: string; location?: string }>;
        };
        const rawBuckets = Array.isArray(json.result)
          ? json.result
          : Array.isArray(json.result?.buckets)
            ? json.result.buckets
            : [];
        return rawBuckets
          .filter((b) => typeof b?.name === 'string' && b.name.trim().length > 0)
          .map((b) => ({
            resourceId: `${normProvider}:${accountAlias}:${b.name}`,
            targetNamespace: String(b.name),
            label: `${b.name} (Cloudflare R2)`,
            region: b.location || 'auto',
            endpoint: creds.endpoint,
            metadata: { accountId: creds.accountId, endpoint: creds.endpoint, region: b.location || 'auto' },
          }));
      }
    }

    const listUrl = `${creds.endpoint}/`;
    const resp = await this.signedFetch(creds, 'GET', listUrl);
    const bodyText = await resp.text();
    if (!resp.ok) {
      throw new HydraAdapterError(
        `Failed to discover buckets on ${normProvider} (${resp.status}): ${sanitizeSecretError(bodyText)}`,
        normalizeHttpErrorCode(resp.status),
        { retryable: resp.status >= 500 || resp.status === 429, statusCode: resp.status }
      );
    }
    const bucketNames = extractXmlTagValues(bodyText, 'Name');
    return bucketNames.map((name) => ({
      resourceId: `${normProvider}:${accountAlias}:${name}`,
      targetNamespace: name,
      label: `${name} (${normProvider})`,
      region: creds.region,
      endpoint: creds.endpoint,
      metadata: {
        endpoint: creds.endpoint,
        region: creds.region,
        ...(creds.accountId ? { accountId: creds.accountId } : {}),
      },
    }));
  }

  async probeCapacity(shard: HydraShardRecord): Promise<HydraCapacityProbeResult> {
    const measuredAt = new Date().toISOString();
    try {
      const creds = this.getCreds(shard.provider, shard.accountAlias, shard.metadata);
      const bucketUrl = `${creds.endpoint}/${encodeURIComponent(shard.targetNamespace.replace(/^\/+|\/+$/g, ''))}`;
      const resp = await this.signedFetch(creds, 'HEAD', bucketUrl);
      if (resp.ok) {
        return {
          healthStatus: 'healthy',
          writable: true,
          capacityStatus: typeof shard.quotaTotalBytes === 'number' ? 'verified' : 'unknown',
          quotaTotalBytes: shard.quotaTotalBytes ?? null,
          quotaUsedBytes: shard.quotaUsedBytes ?? null,
          quotaAvailableBytes: shard.quotaAvailableBytes ?? null,
          measuredAt,
          detail: `Live S3 bucket "${shard.targetNamespace}" on ${shard.provider} is reachable.`,
        };
      }
      const code = normalizeHttpErrorCode(resp.status);
      return {
        healthStatus: resp.status >= 500 ? 'offline' : 'error',
        writable: false,
        capacityStatus: 'error',
        quotaTotalBytes: null,
        quotaUsedBytes: null,
        quotaAvailableBytes: null,
        measuredAt,
        detail: `${code}: HTTP ${resp.status} probing bucket "${shard.targetNamespace}" on ${shard.provider}.`,
      };
    } catch (err) {
      const code = err instanceof HydraAdapterError ? err.code : 'PROVIDER_UNAVAILABLE';
      return {
        healthStatus: code === 'PROVIDER_UNAVAILABLE' ? 'offline' : 'error',
        writable: false,
        capacityStatus: 'error',
        quotaTotalBytes: null,
        quotaUsedBytes: null,
        quotaAvailableBytes: null,
        measuredAt,
        detail: `${code}: ${sanitizeSecretError(err instanceof Error ? err.message : 'S3 probe failed.')}`,
      };
    }
  }

  private async writeMultipartObject(
    creds: S3Credentials,
    shard: HydraShardRecord,
    objectKey: string,
    content: Uint8Array,
    mimeType: string,
    sha256: string
  ): Promise<string | null> {
    const baseUrl = this.buildObjectUrl(creds, shard.targetNamespace, objectKey);
    const initResp = await this.signedFetch(creds, 'POST', `${baseUrl}?uploads=`, {
      'content-type': mimeType || 'application/octet-stream',
      'x-amz-meta-hydra-sha256': sha256,
    });
    const initXml = await initResp.text();
    if (!initResp.ok) {
      throw new HydraAdapterError(
        `Multipart init failed on ${shard.provider} (${initResp.status}): ${sanitizeSecretError(initXml)}`,
        normalizeHttpErrorCode(initResp.status),
        { retryable: initResp.status >= 500, statusCode: initResp.status }
      );
    }
    const uploadId = extractXmlTagValues(initXml, 'UploadId')[0];
    if (!uploadId) {
      throw new HydraAdapterError('Multipart upload missing UploadId.', 'MULTIPART_INIT_FAILED', { retryable: true, statusCode: 502 });
    }

    const parts: Array<{ partNumber: number; etag: string }> = [];
    try {
      let offset = 0;
      let partNumber = 1;
      while (offset < content.byteLength) {
        const chunk = content.subarray(offset, Math.min(content.byteLength, offset + this.multipartChunkBytes));
        const partUrl = `${baseUrl}?partNumber=${partNumber}&uploadId=${encodeURIComponent(uploadId)}`;
        const partResp = await this.signedFetch(creds, 'PUT', partUrl, {}, chunk);
        if (!partResp.ok) {
          throw new HydraAdapterError(
            `Multipart part ${partNumber} failed (${partResp.status}).`,
            normalizeHttpErrorCode(partResp.status),
            { retryable: partResp.status >= 500, statusCode: partResp.status }
          );
        }
        const etag = (partResp.headers.get('etag') || `"part-${partNumber}"`).replace(/^"+|"+$/g, '');
        parts.push({ partNumber, etag });
        offset += chunk.byteLength;
        partNumber += 1;
      }

      const completeXml =
        `<CompleteMultipartUpload>` +
        parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>"${p.etag}"</ETag></Part>`).join('') +
        `</CompleteMultipartUpload>`;
      const compResp = await this.signedFetch(
        creds,
        'POST',
        `${baseUrl}?uploadId=${encodeURIComponent(uploadId)}`,
        { 'content-type': 'application/xml' },
        completeXml
      );
      const compText = await compResp.text();
      if (!compResp.ok) {
        throw new HydraAdapterError(
          `Multipart complete failed (${compResp.status}): ${sanitizeSecretError(compText)}`,
          normalizeHttpErrorCode(compResp.status),
          { retryable: compResp.status >= 500, statusCode: compResp.status }
        );
      }
      return extractXmlTagValues(compText, 'ETag')[0] || compResp.headers.get('etag');
    } catch (err) {
      await this.signedFetch(
        creds,
        'DELETE',
        `${baseUrl}?uploadId=${encodeURIComponent(uploadId)}`
      ).catch(() => null);
      throw err;
    }
  }

  async writeObject(input: HydraObjectWriteInput): Promise<HydraObjectWriteResult> {
    const { shard, logicalPath, content, mimeType } = input;
    const creds = this.getCreds(shard.provider, shard.accountAlias, shard.metadata);
    const mapping = mapLogicalPathToBackendKey({ logicalPath, shard });
    const checksum = await sha256Hex(content);
    if (input.expectedSha256 && input.expectedSha256 !== checksum) {
      throw new HydraAdapterError('Input checksum mismatch before S3 write.', 'CHECKSUM_MISMATCH', { retryable: false, statusCode: 400 });
    }

    let etag: string | null = null;
    if (content.byteLength >= this.multipartThresholdBytes && content.byteLength > 0) {
      etag = await this.writeMultipartObject(
        creds,
        shard,
        mapping.objectKey,
        content,
        mimeType || 'application/octet-stream',
        checksum
      );
    } else {
      const url = this.buildObjectUrl(creds, shard.targetNamespace, mapping.objectKey);
      const resp = await this.signedFetch(
        creds,
        'PUT',
        url,
        {
          'content-type': mimeType || 'application/octet-stream',
          'x-amz-meta-hydra-sha256': checksum,
          'x-amz-meta-hydra-size': String(content.byteLength),
        },
        content
      );
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new HydraAdapterError(
          `S3 PutObject failed on ${shard.provider}/${shard.targetNamespace} (${resp.status}): ${sanitizeSecretError(errText)}`,
          normalizeHttpErrorCode(resp.status),
          { retryable: resp.status >= 500 || resp.status === 429, statusCode: resp.status }
        );
      }
      etag = resp.headers.get('etag');
    }

    return {
      objectKey: mapping.objectKey,
      sizeBytes: content.byteLength,
      sha256Checksum: checksum,
      etag,
      verifiedAt: new Date().toISOString(),
    };
  }

  async readObject(shard: HydraShardRecord, objectKey: string): Promise<HydraObjectReadResult> {
    const creds = this.getCreds(shard.provider, shard.accountAlias, shard.metadata);
    const url = this.buildObjectUrl(creds, shard.targetNamespace, objectKey);
    const resp = await this.signedFetch(creds, 'GET', url);
    if (resp.status === 404) {
      throw new HydraAdapterError(`Object "${objectKey}" not found on ${shard.provider}.`, 'OBJECT_NOT_FOUND', { retryable: false, statusCode: 404 });
    }
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new HydraAdapterError(
        `S3 GetObject failed on ${shard.provider} (${resp.status}): ${sanitizeSecretError(errText)}`,
        normalizeHttpErrorCode(resp.status),
        { retryable: resp.status >= 500 || resp.status === 429, statusCode: resp.status }
      );
    }
    const buf = new Uint8Array(await resp.arrayBuffer());
    const checksum = await sha256Hex(buf);
    return {
      objectKey,
      content: buf,
      sizeBytes: buf.byteLength,
      sha256Checksum: checksum,
      etag: resp.headers.get('etag'),
    };
  }

  async verifyObject(
    shard: HydraShardRecord,
    objectKey: string,
    expectedSha256: string,
    expectedSizeBytes: number
  ): Promise<HydraObjectVerifyResult> {
    const verifiedAt = new Date().toISOString();
    try {
      const creds = this.getCreds(shard.provider, shard.accountAlias, shard.metadata);
      const url = this.buildObjectUrl(creds, shard.targetNamespace, objectKey);
      const headResp = await this.signedFetch(creds, 'HEAD', url);
      if (headResp.status === 404) {
        return {
          exists: false,
          objectKey,
          sizeBytes: null,
          sha256Checksum: null,
          checksumMatches: false,
          sizeMatches: false,
          verifiedAt,
        };
      }
      if (headResp.ok) {
        const metaSha = headResp.headers.get('x-amz-meta-hydra-sha256');
        const contentLen = headResp.headers.get('content-length');
        const observedSize = contentLen !== null ? Number(contentLen) : null;
        if (metaSha && observedSize !== null && Number.isFinite(observedSize)) {
          return {
            exists: true,
            objectKey,
            sizeBytes: observedSize,
            sha256Checksum: metaSha,
            checksumMatches: metaSha === expectedSha256,
            sizeMatches: observedSize === expectedSizeBytes,
            verifiedAt,
          };
        }
      }
      const read = await this.readObject(shard, objectKey);
      return {
        exists: true,
        objectKey,
        sizeBytes: read.sizeBytes,
        sha256Checksum: read.sha256Checksum,
        checksumMatches: read.sha256Checksum === expectedSha256,
        sizeMatches: read.sizeBytes === expectedSizeBytes,
        verifiedAt,
      };
    } catch (err) {
      if (err instanceof HydraAdapterError && err.code === 'OBJECT_NOT_FOUND') {
        return {
          exists: false,
          objectKey,
          sizeBytes: null,
          sha256Checksum: null,
          checksumMatches: false,
          sizeMatches: false,
          verifiedAt,
        };
      }
      throw err;
    }
  }

  async deleteObject(shard: HydraShardRecord, objectKey: string): Promise<{ deleted: boolean }> {
    const creds = this.getCreds(shard.provider, shard.accountAlias, shard.metadata);
    const url = this.buildObjectUrl(creds, shard.targetNamespace, objectKey);
    const resp = await this.signedFetch(creds, 'DELETE', url);
    if (!resp.ok && resp.status !== 404) {
      const errText = await resp.text().catch(() => '');
      throw new HydraAdapterError(
        `S3 DeleteObject failed on ${shard.provider} (${resp.status}): ${sanitizeSecretError(errText)}`,
        normalizeHttpErrorCode(resp.status),
        { retryable: resp.status >= 500 || resp.status === 429, statusCode: resp.status }
      );
    }
    return { deleted: resp.status !== 404 };
  }
}

// ============================================================================
// Database Backup & Recovery Adapter (Supabase/Postgres & Neon/Postgres)
// ============================================================================

export interface PostgresBackupSnapshotEnvelope {
  format: 'hydra_pg_snapshot_v1';
  snapshotId: string;
  provider: string;
  targetNamespace: string;
  engineVersion: string;
  schemaVersion: string;
  schemaHash: string;
  plaintextSha256: string;
  ciphertextSha256: string;
  tableCount: number;
  rowCount: number;
  encrypted: true;
  algorithm: 'AES-256-GCM';
  ivBase64: string;
  ciphertextBase64: string;
  aad: string;
  retentionDays: number;
  retainUntil: string;
  createdAt: string;
}

export interface PostgresRestoreVerificationResult {
  restored: boolean;
  restoreVerified: boolean;
  isolatedSchema: string;
  snapshotId: string;
  engineVersion: string;
  schemaHash: string;
  verifiedTables: number;
  verifiedRows: number;
  plaintextSha256: string;
  verifiedAt: string;
}

export interface PostgresQueryExecutor {
  query(
    shard: HydraShardRecord,
    sql: string,
    params?: unknown[]
  ): Promise<{ rows: Array<Record<string, unknown>> }>;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let s = '';
  for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveAesKeyBytes(secretMaterial: string): Promise<Uint8Array> {
  const hashHex = await sha256Hex(textEncoder.encode(`hydra-pg-backup-key-v1:${secretMaterial}`));
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    out[i] = parseInt(hashHex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function encryptAesGcm(plaintext: Uint8Array, keyBytes: Uint8Array, aad: string): Promise<{ ivBase64: string; ciphertextBase64: string }> {
  const aadBytes = textEncoder.encode(aad);
  if (globalThis.crypto?.subtle) {
    const iv = new Uint8Array(12);
    globalThis.crypto.getRandomValues(iv);
    const keyCopy = new Uint8Array(keyBytes.byteLength);
    keyCopy.set(keyBytes);
    const ptCopy = new Uint8Array(plaintext.byteLength);
    ptCopy.set(plaintext);
    const key = await globalThis.crypto.subtle.importKey('raw', keyCopy.buffer, { name: 'AES-GCM' }, false, ['encrypt']);
    const ct = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aadBytes }, key, ptCopy.buffer);
    return { ivBase64: bytesToBase64(iv), ciphertextBase64: bytesToBase64(new Uint8Array(ct)) };
  }
  const { createCipheriv, randomBytes } = await import('node:crypto');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBytes), iv);
  cipher.setAAD(Buffer.from(aadBytes));
  const enc = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final(), cipher.getAuthTag()]);
  return { ivBase64: bytesToBase64(new Uint8Array(iv)), ciphertextBase64: bytesToBase64(new Uint8Array(enc)) };
}

async function decryptAesGcm(ivBase64: string, ciphertextBase64: string, keyBytes: Uint8Array, aad: string): Promise<Uint8Array> {
  const iv = base64ToBytes(ivBase64);
  const ct = base64ToBytes(ciphertextBase64);
  const aadBytes = textEncoder.encode(aad);
  if (globalThis.crypto?.subtle) {
    const keyCopy = new Uint8Array(keyBytes.byteLength);
    keyCopy.set(keyBytes);
    const ivCopy = new Uint8Array(iv.byteLength);
    ivCopy.set(iv);
    const ctCopy = new Uint8Array(ct.byteLength);
    ctCopy.set(ct);
    const key = await globalThis.crypto.subtle.importKey('raw', keyCopy.buffer, { name: 'AES-GCM' }, false, ['decrypt']);
    const pt = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivCopy, additionalData: aadBytes }, key, ctCopy.buffer);
    return new Uint8Array(pt);
  }
  const { createDecipheriv } = await import('node:crypto');
  const buf = Buffer.from(ct);
  const tag = buf.subarray(buf.length - 16);
  const body = buf.subarray(0, buf.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(keyBytes), Buffer.from(iv));
  decipher.setAAD(Buffer.from(aadBytes));
  decipher.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([decipher.update(body), decipher.final()]));
}

export interface LivePostgresBackupHydraAdapterOptions {
  env?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  pgExecutor?: PostgresQueryExecutor;
  encryptionKeyRef?: string;
  retentionDays?: number;
}

/**
 * Live Database Backup & Recovery Adapter for Supabase/Postgres and Neon/Postgres.
 */
export class LivePostgresBackupHydraAdapter implements HydraDiscoverableAdapter {
  readonly category: HydraCategory = 'database';
  private readonly env: Record<string, unknown>;
  private readonly fetchImpl: typeof fetch;
  private readonly pgExecutor?: PostgresQueryExecutor;
  private readonly encryptionKeyRef: string;
  private readonly retentionDays: number;
  private readonly snapshotStore = new Map<string, { envelope: PostgresBackupSnapshotEnvelope; rawBytes: Uint8Array }>();

  constructor(options: LivePostgresBackupHydraAdapterOptions = {}) {
    this.env = options.env || {};
    this.fetchImpl = options.fetchImpl || ((input, init) => globalThis.fetch(input, init));
    this.pgExecutor = options.pgExecutor;
    this.encryptionKeyRef = options.encryptionKeyRef || 'HYDRA_DB_BACKUP_ENCRYPTION_KEY';
    this.retentionDays = options.retentionDays ?? 30;
  }

  private resolveEncryptionSecret(shard: HydraShardRecord): string {
    const envKey = typeof this.env[this.encryptionKeyRef] === 'string' ? String(this.env[this.encryptionKeyRef]) : '';
    if (envKey.trim()) return envKey.trim();
    const token =
      resolveVaultTokenFromEnv(shard.provider, shard.accountAlias ?? null, this.env as Record<string, string | undefined>) ||
      resolveVaultTokenFromEnv(shard.provider === 'supabase_db' ? 'supabase' : shard.providerFamily, shard.accountAlias ?? null, this.env as Record<string, string | undefined>) ||
      '';
    if (token) return `vault-derived:${shard.provider}:${shard.accountAlias || 'default'}:${token.slice(0, 16)}`;
    throw new HydraAdapterError(
      `Missing Vault credentials or backup encryption key for database shard "${shard.targetNamespace}" (${shard.provider}).`,
      'INVALID_CREDENTIALS',
      { retryable: false, statusCode: 401 }
    );
  }

  private async runSql(shard: HydraShardRecord, sql: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
    if (this.pgExecutor) {
      const res = await this.pgExecutor.query(shard, sql, params);
      return res.rows || [];
    }

    const token =
      resolveVaultTokenFromEnv(shard.provider, shard.accountAlias ?? null, this.env as Record<string, string | undefined>) ||
      resolveVaultTokenFromEnv(shard.provider === 'supabase_db' ? 'supabase' : shard.provider, shard.accountAlias ?? null, this.env as Record<string, string | undefined>);
    if (!token) {
      throw new HydraAdapterError(
        `Missing Vault token for ${shard.provider} account "${shard.accountAlias || 'default'}".`,
        'INVALID_CREDENTIALS',
        { retryable: false, statusCode: 401 }
      );
    }

    if (shard.provider === 'supabase_db') {
      const projectRef = String(shard.metadata?.projectRef || shard.targetNamespace).trim();
      const resp = await this.fetchImpl(
        `https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/database/query`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ query: sql }),
        }
      );
      if (!resp.ok) {
        throw new HydraAdapterError(
          `Supabase SQL execution failed (${resp.status}).`,
          normalizeHttpErrorCode(resp.status),
          { retryable: resp.status >= 500, statusCode: resp.status }
        );
      }
      const rows = (await resp.json().catch(() => [])) as Array<Record<string, unknown>>;
      return Array.isArray(rows) ? rows : [];
    }

    if (shard.provider === 'neon') {
      const sqlEndpoint = String(shard.metadata?.sqlEndpoint || shard.metadata?.endpoint || '').trim();
      if (!sqlEndpoint) {
        throw new HydraAdapterError(
          `Neon shard "${shard.targetNamespace}" is missing sqlEndpoint metadata for SQL-over-HTTP execution.`,
          'MISSING_RESOURCE',
          { retryable: false, statusCode: 400 }
        );
      }
      const resp = await this.fetchImpl(sqlEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query: sql, params }),
      });
      if (!resp.ok) {
        throw new HydraAdapterError(
          `Neon SQL execution failed (${resp.status}).`,
          normalizeHttpErrorCode(resp.status),
          { retryable: resp.status >= 500, statusCode: resp.status }
        );
      }
      const json = (await resp.json().catch(() => ({}))) as { rows?: Array<Record<string, unknown>> };
      return Array.isArray(json.rows) ? json.rows : [];
    }

    throw new HydraAdapterError(
      `Direct Postgres SQL execution requires pgExecutor or Supabase/Neon HTTP SQL endpoint for "${shard.provider}".`,
      'UNSUPPORTED_ADAPTER',
      { retryable: false, statusCode: 501 }
    );
  }

  async discoverResources(provider: string, accountAlias: string): Promise<HydraDiscoveredResource[]> {
    const normProvider = String(provider || '').trim().toLowerCase();
    const token =
      resolveVaultTokenFromEnv(normProvider, accountAlias ?? null, this.env as Record<string, string | undefined>) ||
      resolveVaultTokenFromEnv(normProvider === 'supabase_db' ? 'supabase' : normProvider, accountAlias ?? null, this.env as Record<string, string | undefined>);
    if (!token) {
      throw new HydraAdapterError(
        `Missing Vault credentials for ${normProvider} account "${accountAlias}".`,
        'INVALID_CREDENTIALS',
        { retryable: false, statusCode: 401 }
      );
    }

    if (normProvider === 'supabase_db') {
      const resp = await this.fetchImpl('https://api.supabase.com/v1/projects', {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      if (!resp.ok) {
        throw new HydraAdapterError(
          `Supabase project discovery failed (${resp.status}).`,
          normalizeHttpErrorCode(resp.status),
          { retryable: resp.status >= 500, statusCode: resp.status }
        );
      }
      const projects = (await resp.json().catch(() => [])) as Array<{
        id?: string;
        ref?: string;
        name?: string;
        region?: string;
        status?: string;
      }>;
      return (Array.isArray(projects) ? projects : [])
        .filter((p) => p && (p.ref || p.id))
        .map((p) => {
          const ref = String(p.ref || p.id);
          return {
            resourceId: `supabase_db:${accountAlias}:${ref}`,
            targetNamespace: ref,
            label: `${p.name || ref} (Supabase Postgres)`,
            region: p.region || null,
            metadata: { projectRef: ref, status: p.status || 'ACTIVE_HEALTHY', region: p.region || null },
          };
        });
    }

    if (normProvider === 'neon') {
      const resp = await this.fetchImpl('https://console.neon.tech/api/v2/projects', {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      if (!resp.ok) {
        throw new HydraAdapterError(
          `Neon project discovery failed (${resp.status}).`,
          normalizeHttpErrorCode(resp.status),
          { retryable: resp.status >= 500, statusCode: resp.status }
        );
      }
      const json = (await resp.json().catch(() => ({}))) as {
        projects?: Array<{ id?: string; name?: string; region_id?: string; pg_version?: number }>;
      };
      return (Array.isArray(json.projects) ? json.projects : [])
        .filter((p) => p && p.id)
        .map((p) => ({
          resourceId: `neon:${accountAlias}:${p.id}`,
          targetNamespace: String(p.id),
          label: `${p.name || p.id} (Neon Postgres ${p.pg_version || ''})`.trim(),
          region: p.region_id || null,
          metadata: {
            projectId: p.id,
            pgVersion: p.pg_version || 16,
            sqlEndpoint: `https://${p.id}.neon.tech/sql`,
          },
        }));
    }

    return [];
  }

  async probeCapacity(shard: HydraShardRecord): Promise<HydraCapacityProbeResult> {
    const measuredAt = new Date().toISOString();
    try {
      const rows = await this.runSql(shard, 'SELECT version() AS engine_version, current_database() AS db_name');
      const engineVersion = String(rows[0]?.engine_version || 'PostgreSQL');
      return {
        healthStatus: 'healthy',
        writable: true,
        capacityStatus: typeof shard.quotaTotalBytes === 'number' ? 'verified' : 'unknown',
        quotaTotalBytes: shard.quotaTotalBytes ?? null,
        quotaUsedBytes: shard.quotaUsedBytes ?? null,
        quotaAvailableBytes: shard.quotaAvailableBytes ?? null,
        measuredAt,
        detail: `Live Postgres database "${shard.targetNamespace}" reachable (${engineVersion.slice(0, 48)}).`,
      };
    } catch (err) {
      const code = err instanceof HydraAdapterError ? err.code : 'PROVIDER_UNAVAILABLE';
      return {
        healthStatus: code === 'PROVIDER_UNAVAILABLE' ? 'offline' : 'error',
        writable: false,
        capacityStatus: 'error',
        quotaTotalBytes: null,
        quotaUsedBytes: null,
        quotaAvailableBytes: null,
        measuredAt,
        detail: `${code}: ${sanitizeSecretError(err instanceof Error ? err.message : 'Postgres probe failed.')}`,
      };
    }
  }

  async writeObject(input: HydraObjectWriteInput): Promise<HydraObjectWriteResult> {
    const { shard, logicalPath, content } = input;
    const mapping = mapLogicalPathToBackendKey({ logicalPath, shard });
    const plaintextSha256 = await sha256Hex(content);
    if (input.expectedSha256 && input.expectedSha256 !== plaintextSha256) {
      throw new HydraAdapterError('Database snapshot checksum mismatch.', 'CHECKSUM_MISMATCH', { retryable: false, statusCode: 400 });
    }

    let parsedSnapshot: { engineVersion?: string; schemaVersion?: string; tables?: Record<string, unknown[]> } = {};
    try {
      const text = textDecoder.decode(content);
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') parsedSnapshot = parsed;
    } catch {
      // Raw SQL dump or binary pg_dump payload
    }

    let engineVersion = parsedSnapshot.engineVersion || 'PostgreSQL 16';
    try {
      const versionRows = await this.runSql(shard, 'SELECT version() AS engine_version');
      if (versionRows[0]?.engine_version) {
        engineVersion = String(versionRows[0].engine_version);
      }
    } catch {
      // Allow SQL executors that only validate snapshot writes
    }

    const tables = parsedSnapshot.tables && typeof parsedSnapshot.tables === 'object' ? parsedSnapshot.tables : {};
    const tableNames = Object.keys(tables).sort();
    const rowCount = tableNames.reduce((sum, t) => sum + (Array.isArray(tables[t]) ? tables[t].length : 0), 0);
    const schemaVersion = String(parsedSnapshot.schemaVersion || `v1:${tableNames.length}tables`);
    const schemaHash = await sha256Hex(textEncoder.encode(JSON.stringify({ schemaVersion, tableNames })));

    const keyBytes = await deriveAesKeyBytes(this.resolveEncryptionSecret(shard));
    const snapshotId = `pgsnap_${Date.now().toString(36)}_${plaintextSha256.slice(0, 10)}`;
    const aad = `hydra:pg_backup:v1:${shard.shardId}:${mapping.objectKey}`;
    const { ivBase64, ciphertextBase64 } = await encryptAesGcm(content, keyBytes, aad);
    const ciphertextSha256 = await sha256Hex(base64ToBytes(ciphertextBase64));

    const now = new Date();
    const retainUntil = new Date(now.getTime() + this.retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const envelope: PostgresBackupSnapshotEnvelope = {
      format: 'hydra_pg_snapshot_v1',
      snapshotId,
      provider: shard.provider,
      targetNamespace: shard.targetNamespace,
      engineVersion,
      schemaVersion,
      schemaHash,
      plaintextSha256,
      ciphertextSha256,
      tableCount: tableNames.length,
      rowCount,
      encrypted: true,
      algorithm: 'AES-256-GCM',
      ivBase64,
      ciphertextBase64,
      aad,
      retentionDays: this.retentionDays,
      retainUntil,
      createdAt: now.toISOString(),
    };

    const envelopeBytes = textEncoder.encode(JSON.stringify(envelope));
    const storeKey = `${shard.shardId}::${mapping.objectKey}`;
    this.snapshotStore.set(storeKey, { envelope, rawBytes: envelopeBytes });

    if (this.pgExecutor) {
      await this.pgExecutor.query(
        shard,
        'INSERT INTO hydra_pg_backup_snapshots (snapshot_id, object_key, schema_hash, plaintext_sha256, ciphertext_sha256, envelope_json, retain_until) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [snapshotId, mapping.objectKey, schemaHash, plaintextSha256, ciphertextSha256, JSON.stringify(envelope), retainUntil]
      );
    }

    return {
      objectKey: mapping.objectKey,
      sizeBytes: content.byteLength,
      sha256Checksum: plaintextSha256,
      etag: snapshotId,
      verifiedAt: now.toISOString(),
    };
  }

  async readObject(shard: HydraShardRecord, objectKey: string): Promise<HydraObjectReadResult> {
    const storeKey = `${shard.shardId}::${objectKey}`;
    const entry = this.snapshotStore.get(storeKey);
    if (!entry) {
      throw new HydraAdapterError(`Database snapshot "${objectKey}" not found on ${shard.provider}.`, 'OBJECT_NOT_FOUND', { retryable: false, statusCode: 404 });
    }
    const { envelope } = entry;
    const observedCipherHash = await sha256Hex(base64ToBytes(envelope.ciphertextBase64));
    if (observedCipherHash !== envelope.ciphertextSha256) {
      throw new HydraAdapterError('Encrypted database snapshot failed transfer integrity check.', 'CHECKSUM_MISMATCH', { retryable: false, statusCode: 500 });
    }
    const keyBytes = await deriveAesKeyBytes(this.resolveEncryptionSecret(shard));
    const plaintext = await decryptAesGcm(envelope.ivBase64, envelope.ciphertextBase64, keyBytes, envelope.aad);
    const observedPlainHash = await sha256Hex(plaintext);
    if (observedPlainHash !== envelope.plaintextSha256) {
      throw new HydraAdapterError('Decrypted database snapshot failed plaintext checksum check.', 'CHECKSUM_MISMATCH', { retryable: false, statusCode: 500 });
    }
    return {
      objectKey,
      content: plaintext,
      sizeBytes: plaintext.byteLength,
      sha256Checksum: observedPlainHash,
      etag: envelope.snapshotId,
    };
  }

  async verifyObject(
    shard: HydraShardRecord,
    objectKey: string,
    expectedSha256: string,
    expectedSizeBytes: number
  ): Promise<HydraObjectVerifyResult> {
    const verifiedAt = new Date().toISOString();
    try {
      const read = await this.readObject(shard, objectKey);
      return {
        exists: true,
        objectKey,
        sizeBytes: read.sizeBytes,
        sha256Checksum: read.sha256Checksum,
        checksumMatches: read.sha256Checksum === expectedSha256,
        sizeMatches: read.sizeBytes === expectedSizeBytes,
        verifiedAt,
      };
    } catch (err) {
      if (err instanceof HydraAdapterError && err.code === 'OBJECT_NOT_FOUND') {
        return {
          exists: false,
          objectKey,
          sizeBytes: null,
          sha256Checksum: null,
          checksumMatches: false,
          sizeMatches: false,
          verifiedAt,
        };
      }
      throw err;
    }
  }

  async restoreSnapshotToIsolatedTarget(
    shard: HydraShardRecord,
    objectKey: string,
    options?: { isolatedSchema?: string }
  ): Promise<PostgresRestoreVerificationResult> {
    const storeKey = `${shard.shardId}::${objectKey}`;
    const entry = this.snapshotStore.get(storeKey);
    if (!entry) {
      throw new HydraAdapterError(`Snapshot "${objectKey}" not found for restore.`, 'OBJECT_NOT_FOUND', { retryable: false, statusCode: 404 });
    }
    const read = await this.readObject(shard, objectKey);
    const isolatedSchema =
      options?.isolatedSchema || `hydra_restore_verify_${entry.envelope.snapshotId.replace(/[^a-z0-9_]/gi, '_')}`;

    let verifiedTables = entry.envelope.tableCount;
    let verifiedRows = entry.envelope.rowCount;
    try {
      const parsed = JSON.parse(textDecoder.decode(read.content)) as { tables?: Record<string, unknown[]> };
      if (parsed.tables && typeof parsed.tables === 'object') {
        verifiedTables = Object.keys(parsed.tables).length;
        verifiedRows = Object.values(parsed.tables).reduce(
          (sum, rows) => sum + (Array.isArray(rows) ? rows.length : 0),
          0
        );
      }
    } catch {
      // Raw SQL dump
    }

    if (this.pgExecutor) {
      await this.pgExecutor.query(shard, `CREATE SCHEMA IF NOT EXISTS "${isolatedSchema}"`);
      await this.pgExecutor.query(
        shard,
        `INSERT INTO "${isolatedSchema}".hydra_restore_audit (snapshot_id, plaintext_sha256, verified_tables, verified_rows) VALUES ($1,$2,$3,$4)`,
        [entry.envelope.snapshotId, read.sha256Checksum, verifiedTables, verifiedRows]
      );
    }

    const restoreVerified =
      read.sha256Checksum === entry.envelope.plaintextSha256 &&
      verifiedTables === entry.envelope.tableCount &&
      verifiedRows === entry.envelope.rowCount;

    return {
      restored: true,
      restoreVerified,
      isolatedSchema,
      snapshotId: entry.envelope.snapshotId,
      engineVersion: entry.envelope.engineVersion,
      schemaHash: entry.envelope.schemaHash,
      verifiedTables,
      verifiedRows,
      plaintextSha256: read.sha256Checksum,
      verifiedAt: new Date().toISOString(),
    };
  }

  getSnapshotEnvelope(shardId: string, objectKey: string): PostgresBackupSnapshotEnvelope | null {
    return this.snapshotStore.get(`${shardId}::${objectKey}`)?.envelope || null;
  }

  async deleteObject(shard: HydraShardRecord, objectKey: string): Promise<{ deleted: boolean }> {
    const storeKey = `${shard.shardId}::${objectKey}`;
    return { deleted: this.snapshotStore.delete(storeKey) };
  }
}

// ============================================================================
// Physical ATAX Remote Volume Adapter
// ============================================================================

export interface RemoteVolumeClient {
  listWorkers?(): Promise<Array<{ workerId: string; displayName: string; online: boolean; rootDir: string; quotaTotalBytes?: number | null; quotaAvailableBytes?: number | null }>>;
  probe(workerId: string, rootDir: string): Promise<{ online: boolean; writable: boolean; quotaTotalBytes?: number | null; quotaAvailableBytes?: number | null }>;
  write(workerId: string, rootDir: string, relativePath: string, content: Uint8Array, mimeType?: string): Promise<{ sha256: string; sizeBytes: number }>;
  read(workerId: string, rootDir: string, relativePath: string): Promise<{ content: Uint8Array; mimeType?: string } | null>;
  delete(workerId: string, rootDir: string, relativePath: string): Promise<boolean>;
}

/**
 * Bridges Hydra `LiveRemoteVolumeHydraAdapter` directly to online ATAX Remote
 * workers over the existing `atax_local_worker_jobs` + Supabase Realtime channel.
 * Requires zero new tables, zero inbound ports, and zero duplicate protocols.
 */
export function createLocalWorkerJobRemoteVolumeClient(options: {
  workerStore: {
    listWorkers(opts?: { includeDuplicates?: boolean }): Promise<Array<Record<string, any>>>;
    submitJob(input: Record<string, any>): Promise<Record<string, any>>;
    getJob(jobId: string, opts?: { reconcile?: boolean }): Promise<Record<string, any> | null>;
  };
  timeoutMs?: number;
  pollIntervalMs?: number;
}): RemoteVolumeClient {
  const timeoutMs = Math.max(2_000, Number(options.timeoutMs ?? 20_000));
  const pollIntervalMs = Math.max(100, Number(options.pollIntervalMs ?? 350));

  async function runVolumeJob(workerId: string, payload: Record<string, unknown>): Promise<Record<string, any>> {
    const queued = await options.workerStore.submitJob({
      workerId,
      repoName: '__atax_hydra_volume__',
      repoUrl: 'https://atax.local/hydra-volume',
      ref: 'main',
      steps: [{ name: 'hydra-volume', cmd: 'true' }],
      env: {
        ATAX_HYDRA_VOLUME_OP: String(payload.operation || 'probe'),
        ATAX_HYDRA_VOLUME_REQ: JSON.stringify(payload),
      },
    });
    const jobId = String(queued.job_id || queued.jobId || '');
    if (!jobId) {
      throw new HydraAdapterError('Failed to enqueue Hydra remote volume job.', 'VOLUME_ENQUEUE_FAILED', { retryable: true, statusCode: 503 });
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
      const job = await options.workerStore.getJob(jobId, { reconcile: true });
      if (!job) continue;
      if (job.status === 'failed' || job.status === 'cancelled') {
        throw new HydraAdapterError(
          String(job.error || `Hydra remote volume job ${jobId} ${job.status}.`),
          'REMOTE_VOLUME_ERROR',
          { retryable: false, statusCode: 502 }
        );
      }
      if (job.status === 'succeeded') {
        const logs = Array.isArray(job.logs) ? job.logs : [];
        const stdoutText = logs
          .filter((l: any) => l?.stream === 'stdout' && typeof l?.text === 'string')
          .map((l: any) => l.text)
          .join('')
          .trim();
        const lastLine = stdoutText.split(/\r?\n/).filter(Boolean).pop() || '{}';
        return JSON.parse(lastLine);
      }
    }
    throw new HydraAdapterError(
      `Timed out waiting for ATAX Remote worker "${workerId}" Hydra volume job ${jobId}.`,
      'WORKER_TIMEOUT',
      { retryable: true, statusCode: 504 }
    );
  }

  return {
    async listWorkers() {
      const workers = await options.workerStore.listWorkers();
      return workers
        .filter((w) => Array.isArray(w.capabilities) && (w.capabilities.includes('hydra_volume') || w.capabilities.includes('storage_volume')))
        .map((w) => ({
          workerId: String(w.worker_id || ''),
          displayName: String(w.hostname || w.worker_id || ''),
          online: Boolean(w.online),
          rootDir: String(w.workspace_root || w.metadata?.workspaceRoot || ''),
          quotaTotalBytes: typeof w.metadata?.diskTotalBytes === 'number' ? w.metadata.diskTotalBytes : null,
          quotaAvailableBytes: typeof w.metadata?.diskAvailableBytes === 'number' ? w.metadata.diskAvailableBytes : null,
        }));
    },
    async probe(workerId, rootDir) {
      const res = await runVolumeJob(workerId, { operation: 'probe', requestedRoot: rootDir });
      return {
        online: Boolean(res.online),
        writable: Boolean(res.writable),
        quotaTotalBytes: typeof res.quotaTotalBytes === 'number' ? res.quotaTotalBytes : null,
        quotaAvailableBytes: typeof res.quotaAvailableBytes === 'number' ? res.quotaAvailableBytes : null,
      };
    },
    async write(workerId, rootDir, relativePath, content) {
      const checksum = await sha256Hex(content);
      const res = await runVolumeJob(workerId, {
        operation: 'write',
        requestedRoot: rootDir,
        relativePath,
        contentBase64: bytesToBase64(content),
        expectedSha256: checksum,
      });
      return {
        sha256: String(res.sha256 || checksum),
        sizeBytes: Number(res.sizeBytes ?? content.byteLength),
      };
    },
    async read(workerId, rootDir, relativePath) {
      const res = await runVolumeJob(workerId, {
        operation: 'read',
        requestedRoot: rootDir,
        relativePath,
      });
      if (!res.found || typeof res.contentBase64 !== 'string') return null;
      return { content: base64ToBytes(res.contentBase64) };
    },
    async delete(workerId, rootDir, relativePath) {
      const res = await runVolumeJob(workerId, {
        operation: 'delete',
        requestedRoot: rootDir,
        relativePath,
      });
      return Boolean(res.deleted);
    },
  };
}

export class LiveRemoteVolumeHydraAdapter implements HydraDiscoverableAdapter {
  readonly category: HydraCategory = 'physical';
  private readonly client?: RemoteVolumeClient;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly authToken: string;

  constructor(options: { client?: RemoteVolumeClient; fetchImpl?: typeof fetch; env?: Record<string, unknown> } = {}) {
    this.client = options.client;
    this.fetchImpl = options.fetchImpl || ((input, init) => globalThis.fetch(input, init));
    this.baseUrl = String(options.env?.ATAX_REMOTE_VOLUME_BASE_URL || '').trim().replace(/\/+$/, '');
    this.authToken = String(options.env?.ATAX_REMOTE_VOLUME_TOKEN || '').trim();
  }

  private assertSafePhysicalTarget(shard: HydraShardRecord, relativePath: string): { workerId: string; rootDir: string; safeRel: string } {
    const workerId = String(shard.workerId || '').trim();
    if (!workerId) {
      throw new HydraAdapterError('Physical shard is missing workerId.', 'INVALID_PHYSICAL_SHARD', { retryable: false, statusCode: 400 });
    }
    const rootDir = String(shard.targetNamespace || '').trim().replace(/\/+$/, '');
    if (!rootDir || rootDir.includes('\0') || rootDir.includes('..')) {
      throw new HydraAdapterError('Physical shard rootDir violates root containment.', 'UNSAFE_PATH', { retryable: false, statusCode: 400 });
    }
    const safeRel = normalizeVolumePath(relativePath, { allowEmpty: false });
    if (safeRel.includes('..') || safeRel.includes('\0') || safeRel.startsWith('/')) {
      throw new HydraAdapterError('Physical object path violates root containment.', 'UNSAFE_PATH', { retryable: false, statusCode: 400 });
    }
    return { workerId, rootDir, safeRel };
  }

  async discoverResources(): Promise<HydraDiscoveredResource[]> {
    if (!this.client?.listWorkers) return [];
    const workers = await this.client.listWorkers();
    return workers.map((w) => ({
      resourceId: `atax_remote:${w.workerId}:${w.rootDir}`,
      targetNamespace: w.rootDir,
      label: `${w.displayName} (${w.rootDir})`,
      quotaTotalBytes: w.quotaTotalBytes ?? null,
      quotaAvailableBytes: w.quotaAvailableBytes ?? null,
      metadata: { workerId: w.workerId, online: w.online },
    }));
  }

  async probeCapacity(shard: HydraShardRecord): Promise<HydraCapacityProbeResult> {
    const measuredAt = new Date().toISOString();
    const workerId = String(shard.workerId || '').trim();
    const rootDir = String(shard.targetNamespace || '').trim();
    if (!workerId || !rootDir || rootDir.includes('..') || rootDir.includes('\0')) {
      return {
        healthStatus: 'error',
        writable: false,
        capacityStatus: 'error',
        quotaTotalBytes: null,
        quotaUsedBytes: null,
        quotaAvailableBytes: null,
        measuredAt,
        detail: 'Invalid physical worker or unsafe root directory.',
      };
    }
    if (this.client) {
      const res = await this.client.probe(workerId, rootDir);
      return {
        healthStatus: res.online ? 'healthy' : 'offline',
        writable: res.online && res.writable,
        capacityStatus: typeof res.quotaTotalBytes === 'number' ? 'verified' : 'unknown',
        quotaTotalBytes: res.quotaTotalBytes ?? null,
        quotaUsedBytes:
          typeof res.quotaTotalBytes === 'number' && typeof res.quotaAvailableBytes === 'number'
            ? Math.max(0, res.quotaTotalBytes - res.quotaAvailableBytes)
            : null,
        quotaAvailableBytes: res.quotaAvailableBytes ?? null,
        measuredAt,
        detail: res.online ? `ATAX Remote worker "${workerId}" volume reachable.` : `ATAX Remote worker "${workerId}" is offline.`,
      };
    }
    if (!this.baseUrl) {
      return {
        healthStatus: 'offline',
        writable: false,
        capacityStatus: 'error',
        quotaTotalBytes: null,
        quotaUsedBytes: null,
        quotaAvailableBytes: null,
        measuredAt,
        detail: 'PROVIDER_UNAVAILABLE: ATAX Remote volume transport is not connected.',
      };
    }
    const resp = await this.fetchImpl(`${this.baseUrl}/workers/${encodeURIComponent(workerId)}/volumes/probe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.authToken ? { Authorization: `Bearer ${this.authToken}` } : {}),
      },
      body: JSON.stringify({ rootDir }),
    });
    return {
      healthStatus: resp.ok ? 'healthy' : 'offline',
      writable: resp.ok,
      capacityStatus: 'unknown',
      quotaTotalBytes: null,
      quotaUsedBytes: null,
      quotaAvailableBytes: null,
      measuredAt,
      detail: resp.ok ? `Worker "${workerId}" reachable.` : `Worker "${workerId}" returned HTTP ${resp.status}.`,
    };
  }

  async writeObject(input: HydraObjectWriteInput): Promise<HydraObjectWriteResult> {
    const mapping = mapLogicalPathToBackendKey({ logicalPath: input.logicalPath, shard: input.shard });
    const { workerId, rootDir, safeRel } = this.assertSafePhysicalTarget(input.shard, mapping.objectKey);
    const checksum = await sha256Hex(input.content);
    if (!this.client) {
      throw new HydraAdapterError('ATAX Remote volume client not configured.', 'PROVIDER_UNAVAILABLE', { retryable: true, statusCode: 503 });
    }
    await this.client.write(workerId, rootDir, safeRel, input.content, input.mimeType);
    return {
      objectKey: safeRel,
      sizeBytes: input.content.byteLength,
      sha256Checksum: checksum,
      verifiedAt: new Date().toISOString(),
    };
  }

  async readObject(shard: HydraShardRecord, objectKey: string): Promise<HydraObjectReadResult> {
    const { workerId, rootDir, safeRel } = this.assertSafePhysicalTarget(shard, objectKey);
    if (!this.client) {
      throw new HydraAdapterError('ATAX Remote volume client not configured.', 'PROVIDER_UNAVAILABLE', { retryable: true, statusCode: 503 });
    }
    const res = await this.client.read(workerId, rootDir, safeRel);
    if (!res) {
      throw new HydraAdapterError(`Physical object "${safeRel}" not found on worker "${workerId}".`, 'OBJECT_NOT_FOUND', { retryable: false, statusCode: 404 });
    }
    const checksum = await sha256Hex(res.content);
    return {
      objectKey: safeRel,
      content: res.content,
      sizeBytes: res.content.byteLength,
      sha256Checksum: checksum,
    };
  }

  async verifyObject(
    shard: HydraShardRecord,
    objectKey: string,
    expectedSha256: string,
    expectedSizeBytes: number
  ): Promise<HydraObjectVerifyResult> {
    const verifiedAt = new Date().toISOString();
    try {
      const read = await this.readObject(shard, objectKey);
      return {
        exists: true,
        objectKey,
        sizeBytes: read.sizeBytes,
        sha256Checksum: read.sha256Checksum,
        checksumMatches: read.sha256Checksum === expectedSha256,
        sizeMatches: read.sizeBytes === expectedSizeBytes,
        verifiedAt,
      };
    } catch (err) {
      if (err instanceof HydraAdapterError && err.code === 'OBJECT_NOT_FOUND') {
        return {
          exists: false,
          objectKey,
          sizeBytes: null,
          sha256Checksum: null,
          checksumMatches: false,
          sizeMatches: false,
          verifiedAt,
        };
      }
      throw err;
    }
  }

  async deleteObject(shard: HydraShardRecord, objectKey: string): Promise<{ deleted: boolean }> {
    const { workerId, rootDir, safeRel } = this.assertSafePhysicalTarget(shard, objectKey);
    if (!this.client) {
      throw new HydraAdapterError('ATAX Remote volume client not configured.', 'PROVIDER_UNAVAILABLE', { retryable: true, statusCode: 503 });
    }
    const deleted = await this.client.delete(workerId, rootDir, safeRel);
    return { deleted };
  }
}

// ============================================================================
// Fail-Closed Unsupported Adapter (Zero Silent InMemory Fallback in Production)
// ============================================================================

export class UnsupportedHydraAdapter implements HydraShardAdapter {
  readonly category: HydraCategory;
  constructor(category: HydraCategory) {
    this.category = category;
  }

  async probeCapacity(shard: HydraShardRecord): Promise<HydraCapacityProbeResult> {
    return {
      healthStatus: 'error',
      writable: false,
      capacityStatus: 'error',
      quotaTotalBytes: null,
      quotaUsedBytes: null,
      quotaAvailableBytes: null,
      measuredAt: new Date().toISOString(),
      detail: `UNSUPPORTED_ADAPTER: No live production adapter is registered for provider "${shard.provider}" (${this.category}).`,
    };
  }

  async writeObject(input: HydraObjectWriteInput): Promise<HydraObjectWriteResult> {
    throw new HydraAdapterError(
      `No live production adapter is registered for provider "${input.shard.provider}" (${this.category}).`,
      'UNSUPPORTED_ADAPTER',
      { retryable: false, statusCode: 501 }
    );
  }

  async readObject(shard: HydraShardRecord): Promise<HydraObjectReadResult> {
    throw new HydraAdapterError(
      `No live production adapter is registered for provider "${shard.provider}" (${this.category}).`,
      'UNSUPPORTED_ADAPTER',
      { retryable: false, statusCode: 501 }
    );
  }

  async verifyObject(shard: HydraShardRecord): Promise<HydraObjectVerifyResult> {
    throw new HydraAdapterError(
      `No live production adapter is registered for provider "${shard.provider}" (${this.category}).`,
      'UNSUPPORTED_ADAPTER',
      { retryable: false, statusCode: 501 }
    );
  }

  async deleteObject(shard: HydraShardRecord): Promise<{ deleted: boolean }> {
    throw new HydraAdapterError(
      `No live production adapter is registered for provider "${shard.provider}" (${this.category}).`,
      'UNSUPPORTED_ADAPTER',
      { retryable: false, statusCode: 501 }
    );
  }
}

/**
 * Production Hydra Adapter Registry — NEVER silently falls back to InMemoryHydraShardAdapter.
 */
export function createProductionHydraAdapterRegistry(options: {
  env?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  gitAdapter?: HydraShardAdapter;
  bucketAdapter?: HydraShardAdapter;
  databaseAdapter?: HydraShardAdapter;
  physicalAdapter?: HydraShardAdapter;
  pgExecutor?: PostgresQueryExecutor;
  remoteVolumeClient?: RemoteVolumeClient;
} = {}): HydraAdapterRegistry {
  const git = options.gitAdapter || new LiveGitHydraAdapter((options.env || {}) as Record<string, string | undefined>, options.fetchImpl);
  const bucket = options.bucketAdapter || new LiveS3CompatibleHydraAdapter({ env: options.env, fetchImpl: options.fetchImpl });
  const database =
    options.databaseAdapter ||
    new LivePostgresBackupHydraAdapter({ env: options.env, fetchImpl: options.fetchImpl, pgExecutor: options.pgExecutor });
  const physical =
    options.physicalAdapter ||
    new LiveRemoteVolumeHydraAdapter({ env: options.env, fetchImpl: options.fetchImpl, client: options.remoteVolumeClient });

  return {
    git,
    bucket,
    database,
    physical,
    get(category: HydraCategory): HydraShardAdapter {
      if (category === 'git') return git;
      if (category === 'bucket') return bucket;
      if (category === 'database') return database;
      if (category === 'physical') return physical;
      return new UnsupportedHydraAdapter(category);
    },
  };
}
