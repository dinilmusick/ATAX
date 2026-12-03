import { inspectSupabaseConnection, VaultError } from './supabaseVault.ts';

export const THEME_PACK_BUCKET = 'atax-theme-packs';
export const THEME_PACK_ROOT = 'theme-packs';
export const THEME_ASSET_MAX_BYTES = 8 * 1024 * 1024;
export const THEME_ALLOWED_MIME_TYPES = [
  'image/png',
  'image/webp',
  'image/jpeg',
  'image/gif',
  'image/svg+xml',
];

export type ThemeMode = 'light' | 'dark';

export interface ThemeAssetRecord {
  path: string;
  mode: ThemeMode;
  kind: 'node-body' | 'icon' | 'ui';
  role: string;
  url: string;
  contentType: string | null;
  size: number | null;
}

export interface DiscoveredThemePack {
  id: string;
  label: string;
  modes: ThemeMode[];
  assets: ThemeAssetRecord[];
}

type StorageObject = {
  name?: string;
  id?: string | null;
  metadata?: { mimetype?: string; size?: number | string } | null;
};

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const EXTENSIONS = new Set(['png', 'webp', 'jpg', 'jpeg', 'gif', 'svg']);

function assertThemeSegment(value: string, label: string): string {
  const normalized = value.trim().toLowerCase();
  if (!SAFE_SEGMENT.test(normalized)) throw new VaultError(`Invalid ${label}.`, 400);
  return normalized;
}

function extension(path: string): string {
  return path.split('.').pop()?.toLowerCase() || '';
}

function parseAssetPath(path: string): Omit<ThemeAssetRecord, 'url' | 'contentType' | 'size'> | null {
  const match = path.match(/^theme-packs\/([^/]+)\/(light|dark)\/(nodes|icons|ui)\/([^/]+)\.([a-z0-9]+)$/i);
  if (!match) return null;
  const [, id, mode, folder, filename, ext] = match;
  if (!SAFE_SEGMENT.test(id) || !EXTENSIONS.has(ext.toLowerCase())) return null;

  if (folder === 'nodes' && !/^([a-z0-9_-]+)\\.body$/i.test(filename)) return null;
  if (folder === 'icons' && !/^([a-z0-9_-]+)\\.sprite$/i.test(filename)) return null;
  if (folder === 'ui' && !/^([a-z0-9_-]+)$/i.test(filename)) return null;

  return {
    path,
    mode: mode as ThemeMode,
    kind: folder === 'nodes' ? 'node-body' : folder === 'icons' ? 'icon' : 'ui',
    role: folder === 'nodes'
      ? filename.replace(/\\.body$/i, '')
      : folder === 'icons'
        ? filename.replace(/\\.sprite$/i, '')
        : filename,
  };
}

function storageHeaders(apiKey: string, contentType?: string): Headers {
  const headers = new Headers({
    apikey: apiKey,
    Authorization: `Bearer ${apiKey}`,
  });
  if (contentType) headers.set('content-type', contentType);
  return headers;
}

async function storageRequest(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const inspection = inspectSupabaseConnection(env);
  if (!inspection.configured || !inspection.baseUrl || !inspection.apiKey) {
    throw new VaultError('Supabase backend is not configured.', 503);
  }
  const url = `${inspection.baseUrl.replace(/\\/$/, '')}/storage/v1${path}`;
  const headers = new Headers(init.headers);
  headers.set('apikey', inspection.apiKey);
  headers.set('authorization', `Bearer ${inspection.apiKey}`);
  return fetcher(url, { ...init, headers });
}

export async function ensureThemePackBucket(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch
): Promise<void> {
  const response = await storageRequest(env, fetcher, '/bucket/atax-theme-packs', { method: 'GET' });
  if (response.ok) return;
  if (response.status !== 404) {
    throw new VaultError(`Unable to inspect theme asset bucket (HTTP ${response.status}).`, 502);
  }

  const create = await storageRequest(env, fetcher, '/bucket', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: THEME_PACK_BUCKET,
      name: THEME_PACK_BUCKET,
      public: false,
      file_size_limit: THEME_ASSET_MAX_BYTES,
      allowed_mime_types: THEME_ALLOWED_MIME_TYPES,
    }),
  });

  if (!create.ok && create.status !== 409) {
    throw new VaultError(`Unable to create theme asset bucket (HTTP ${create.status}).`, 502);
  }
}

async function listFolder(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch,
  prefix: string
): Promise<StorageObject[]> {
  const all: StorageObject[] = [];
  let offset = 0;

  while (true) {
    const response = await storageRequest(env, fetcher, `/object/list/${THEME_PACK_BUCKET}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prefix,
        limit: 1000,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      }),
    });

    if (!response.ok) {
      throw new VaultError(`Unable to list theme assets (HTTP ${response.status}).`, 502);
    }

    const rows = (await response.json()) as StorageObject[];
    if (!Array.isArray(rows) || rows.length === 0) break;
    all.push(...rows);
    if (rows.length < 1000) break;
    offset += rows.length;
  }

  return all;
}

export async function discoverThemePacks(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch
): Promise<DiscoveredThemePack[]> {
  await ensureThemePackBucket(env, fetcher);
  const root = await listFolder(env, fetcher, `${THEME_PACK_ROOT}/`);

  // The Storage API returns folder entries at the requested prefix. If a deployment
  // returns only files, parse their complete paths instead; both forms converge here.
  const themeIds = new Set<string>();
  for (const entry of root) {
    const name = String(entry.name || '');
    const match = name.match(/^([^/]+)\//);
    if (match && SAFE_SEGMENT.test(match[1])) themeIds.add(match[1]);
  }

  // Also inspect the canonical root one level deeper when the provider returns
  // flattened object names instead of folder entries.
  const packs = new Map<string, DiscoveredThemePack>();
  for (const themeId of themeIds) {
    const objects = await listFolder(env, fetcher, `${THEME_PACK_ROOT}/${themeId}/`);
    const pack: DiscoveredThemePack = {
      id: themeId,
      label: themeId.replace(/[-_]+/g, ' ').replace(/\\b\\w/g, (c) => c.toUpperCase()),
      modes: [],
      assets: [],
    };

    for (const object of objects) {
      const relative = String(object.name || '');
      const parsed = parseAssetPath(relative);
      if (!parsed) continue;
      const asset: ThemeAssetRecord = {
        ...parsed,
        url: `/api/theme-assets/${encodeURIComponent(relative)}`,
        contentType: typeof object.metadata?.mimetype === 'string' ? object.metadata.mimetype : null,
        size: object.metadata?.size == null ? null : Number(object.metadata.size),
      };
      if (!pack.modes.includes(asset.mode)) pack.modes.push(asset.mode);
      pack.assets.push(asset);
    }

    if (pack.assets.length > 0) packs.set(themeId, pack);
  }

  return [...packs.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function validateThemeAssetPath(rawPath: string): string {
  const path = decodeURIComponent(rawPath).replace(/^\\/+|\\/+$/g, '');
  const parsed = parseAssetPath(path);
  if (!parsed || !path.startsWith(`${THEME_PACK_ROOT}/`)) {
    throw new VaultError('Invalid theme asset path.', 400);
  }
  return path;
}

export async function downloadThemeAsset(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch,
  rawPath: string
): Promise<Response> {
  const path = validateThemeAssetPath(rawPath);
  const response = await storageRequest(
    env,
    fetcher,
    `/object/${THEME_PACK_BUCKET}/${path}`,
    { method: 'GET' }
  );

  if (!response.ok) {
    if (response.status === 404) return new Response('Not found', { status: 404 });
    return new Response('Theme asset unavailable', { status: 502 });
  }

  const headers = new Headers();
  headers.set('cache-control', 'public, max-age=3600, stale-while-revalidate=86400');
  headers.set('content-type', response.headers.get('content-type') || 'application/octet-stream');
  headers.set('x-content-type-options', 'nosniff');
  return new Response(response.body, { status: 200, headers });
}

export function findThemeAsset(
  pack: DiscoveredThemePack,
  mode: ThemeMode,
  kind: ThemeAssetRecord['kind'],
  role: string
): ThemeAssetRecord | null {
  const normalizedRole = role.trim().toLowerCase();
  return pack.assets.find(
    (asset) => asset.mode === mode && asset.kind === kind && asset.role === normalizedRole
  ) || null;
}
