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
  'font/woff2',
  'font/woff',
  'font/ttf',
  'font/otf',
  'application/font-woff',
  'application/font-woff2',
];

export type ThemeMode = 'light' | 'dark';

export interface ThemeAssetRecord {
  path: string;
  mode: ThemeMode;
  kind: 'node-body' | 'icon' | 'ui' | 'font';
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
const IMAGE_EXTENSIONS = new Set(['png', 'webp', 'jpg', 'jpeg', 'gif', 'svg']);
const FONT_EXTENSIONS = new Set(['woff2', 'woff', 'ttf', 'otf']);
const ALLOWED_MIME_SET = new Set(THEME_ALLOWED_MIME_TYPES);

function normalizeMimeType(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const base = raw.split(';')[0]?.trim().toLowerCase();
  return base || null;
}

function parseAssetPath(path: string): Omit<ThemeAssetRecord, 'url' | 'contentType' | 'size'> | null {
  const match = path.match(/^theme-packs\/([^/]+)\/(light|dark)\/(nodes|icons|ui|fonts)\/([^/]+)\.([a-z0-9]+)$/i);
  if (!match) return null;
  const [, id, mode, folder, filename, ext] = match;
  const lowerExt = ext.toLowerCase();
  if (!SAFE_SEGMENT.test(id)) return null;

  if (folder === 'fonts') {
    if (!FONT_EXTENSIONS.has(lowerExt) || !/^([a-z0-9_-]+)$/i.test(filename)) return null;
    return {
      path,
      mode: mode.toLowerCase() as ThemeMode,
      kind: 'font',
      role: filename.toLowerCase(),
    };
  }

  if (!IMAGE_EXTENSIONS.has(lowerExt)) return null;
  if (folder === 'nodes' && !/^([a-z0-9_-]+)\.body$/i.test(filename)) return null;
  if (folder === 'icons' && !/^([a-z0-9_-]+)\.sprite$/i.test(filename)) return null;
  if (folder === 'ui' && !/^([a-z0-9_-]+)(?:\.body)?$/i.test(filename)) return null;

  return {
    path,
    mode: mode.toLowerCase() as ThemeMode,
    kind: folder === 'nodes' ? 'node-body' : folder === 'icons' ? 'icon' : 'ui',
    role: (folder === 'nodes'
      ? filename.replace(/\.body$/i, '')
      : folder === 'icons'
        ? filename.replace(/\.sprite$/i, '')
        : filename.replace(/\.body$/i, '')
    ).toLowerCase(),
  };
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
  const url = `${inspection.baseUrl.replace(/\/$/, '')}/storage/v1${path}`;
  const headers = new Headers(init.headers);
  headers.set('apikey', inspection.apiKey);
  headers.set('authorization', `Bearer ${inspection.apiKey}`);
  return fetcher(url, { ...init, headers });
}

export async function ensureThemePackBucket(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch
): Promise<void> {
  const response = await storageRequest(env, fetcher, `/bucket/${THEME_PACK_BUCKET}`, { method: 'GET' });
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
    if (!response.ok) throw new VaultError(`Unable to list theme assets (HTTP ${response.status}).`, 502);
    const rows = (await response.json()) as StorageObject[];
    if (!Array.isArray(rows) || rows.length === 0) break;
    all.push(...rows);
    if (rows.length < 1000) break;
    offset += rows.length;
  }
  return all;
}

async function walkThemeObjects(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch,
  prefix: string
): Promise<StorageObject[]> {
  const direct = await listFolder(env, fetcher, prefix);
  const files: StorageObject[] = [];
  for (const entry of direct) {
    const name = String(entry.name || '').replace(/^\/+/, '');
    if (!name) continue;
    const fullPath = `${prefix}${name}`;
    if (entry.id == null) {
      files.push(...await walkThemeObjects(env, fetcher, fullPath.endsWith('/') ? fullPath : `${fullPath}/`));
    } else {
      files.push({ ...entry, name: fullPath });
    }
  }
  return files;
}

export async function discoverThemePacks(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch
): Promise<DiscoveredThemePack[]> {
  await ensureThemePackBucket(env, fetcher);
  const objects = await walkThemeObjects(env, fetcher, `${THEME_PACK_ROOT}/`);
  const packs = new Map<string, DiscoveredThemePack>();

  for (const object of objects) {
    const relative = String(object.name || '');
    const parsed = parseAssetPath(relative);
    if (!parsed) continue;
    const size = object.metadata?.size == null ? null : Number(object.metadata.size);
    if (size !== null && (!Number.isFinite(size) || size > THEME_ASSET_MAX_BYTES)) continue;
    const mime = normalizeMimeType(typeof object.metadata?.mimetype === 'string' ? object.metadata.mimetype : null);
    if (mime && !ALLOWED_MIME_SET.has(mime)) continue;

    const packId = relative.split('/')[1];
    const pack = packs.get(packId) || {
      id: packId,
      label: packId.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      modes: [],
      assets: [],
    };
    const encodedPath = relative.split('/').map(encodeURIComponent).join('/');
    const asset: ThemeAssetRecord = {
      ...parsed,
      url: `/api/theme-assets/${encodedPath}`,
      contentType: mime,
      size,
    };
    if (!pack.modes.includes(asset.mode)) pack.modes.push(asset.mode);
    pack.assets.push(asset);
    packs.set(packId, pack);
  }
  return [...packs.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function validateThemeAssetPath(rawPath: string): string {
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    throw new VaultError('Invalid theme asset path.', 400);
  }
  const path = decoded.replace(/^\/+|\/+$/g, '');
  if (path.includes('..') || path.includes('\\') || path.includes('\0')) {
    throw new VaultError('Invalid theme asset path.', 400);
  }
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

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > THEME_ASSET_MAX_BYTES) {
      return new Response('Theme asset exceeds maximum allowed size.', { status: 413 });
    }
  }

  const contentType = normalizeMimeType(response.headers.get('content-type'));
  if (contentType && !ALLOWED_MIME_SET.has(contentType)) {
    return new Response('Unsupported theme asset media type.', { status: 415 });
  }

  const headers = new Headers();
  headers.set('cache-control', 'private, max-age=3600, stale-while-revalidate=86400');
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
