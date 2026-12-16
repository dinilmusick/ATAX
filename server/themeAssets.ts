import { inspectSupabaseConnection, VaultError } from './supabaseVault.ts';
import {
  formatThemePackLabel,
  resolveCanonicalThemePackMetadata,
  type CanonicalFontPack,
  type CanonicalThemeTokens,
  type ThemePackCompleteness,
} from '../src/theme/themePackCatalog.ts';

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
  description?: string;
  modes: ThemeMode[];
  fontPack?: CanonicalFontPack;
  tokens?: Record<ThemeMode, CanonicalThemeTokens>;
  modeAssets?: Record<ThemeMode, Record<string, string>>;
  assetUrls?: Record<string, string>;
  completeness?: ThemePackCompleteness;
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

async function listThemeObjectsViaRpc(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch,
  prefix: string
): Promise<StorageObject[] | null> {
  const inspection = inspectSupabaseConnection(env);
  if (!inspection.configured || !inspection.baseUrl || !inspection.apiKey) {
    throw new VaultError('Supabase backend is not configured.', 503);
  }
  const url = `${inspection.baseUrl.replace(/\/$/, '')}/rest/v1/rpc/atax_list_theme_pack_objects`;
  try {
    const response = await fetcher(url, {
      method: 'POST',
      headers: {
        apikey: inspection.apiKey,
        authorization: `Bearer ${inspection.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ p_prefix: prefix }),
    });
    if (!response.ok) return null;
    const rows = (await response.json()) as StorageObject[];
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

export async function discoverThemePacks(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch
): Promise<DiscoveredThemePack[]> {
  const rpcObjects = await listThemeObjectsViaRpc(env, fetcher, `${THEME_PACK_ROOT}/`);
  let objects: StorageObject[];
  if (rpcObjects !== null) {
    objects = rpcObjects;
  } else {
    await ensureThemePackBucket(env, fetcher);
    objects = await walkThemeObjects(env, fetcher, `${THEME_PACK_ROOT}/`);
  }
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
      label: formatThemePackLabel(packId),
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
  return [...packs.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((pack) => ({
      ...pack,
      ...resolveCanonicalThemePackMetadata(pack.id, pack.assets, THEME_PACK_SPEC.requiredRoles),
    }));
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

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

const FORBIDDEN_FETCH_HOSTS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
  /\.local$/i,
  /\.internal$/i,
];

export const THEME_PACK_SPEC = {
  bucket: THEME_PACK_BUCKET,
  root: THEME_PACK_ROOT,
  maxBytes: THEME_ASSET_MAX_BYTES,
  allowedMimeTypes: THEME_ALLOWED_MIME_TYPES,
  modes: ['light', 'dark'] as const,
  roles: {
    'node-body': [
      'default', 'vision', 'goal', 'agent_task', 'human_task', 'system', 'subsystem',
      'capability', 'capability_aspect', 'sub_workflow', 'branching', 'multi_in_single_out',
      'single_in_multi_out', 'fan_out', 'object_variable', 'field_break', 'eval_node',
      'attached_capability', 'script_node', 'task_checklist',
    ],
    icon: [
      'vision', 'goal', 'task', 'agent_task', 'human_task', 'system', 'subsystem',
      'capability', 'capability_aspect', 'sub_workflow', 'object_variable', 'field_break',
      'eval_node', 'attached_capability', 'script_node', 'task_checklist',
      'multi_in_single_out', 'single_in_multi_out', 'fan_out',
      'worksocket_task', 'worksocket_agent_task', 'worksocket_human_task',
      'worksocket_coord_task', 'worksocket_worker', 'capability_tile',
      'unbound_agent', 'bound_agent',
    ],
    ui: [
      'tile',
      'button',
      'panel',
      'section',
      'topbar',
      'toolbar',
      'canvas',
      'canvas_visions',
      'canvas_systems',
      'canvas_workflows',
      'space_backdrop',
    ],
    font: ['display', 'body', 'mono'],
  },
  requiredRoles: {
    'node-body': [
      'default', 'vision', 'goal', 'agent_task', 'human_task', 'system', 'subsystem',
      'capability', 'capability_aspect', 'sub_workflow', 'multi_in_single_out',
      'single_in_multi_out', 'fan_out', 'object_variable', 'field_break', 'eval_node',
      'attached_capability', 'script_node', 'task_checklist',
    ],
    ui: [
      'tile',
      'button',
      'panel',
      'section',
      'canvas_visions',
      'canvas_systems',
      'canvas_workflows',
      'space_backdrop',
    ],
    font: ['display', 'body', 'mono'],
  },
};

function assertSafeId(raw: unknown, label: string): string {
  const val = String(raw || '').trim().toLowerCase();
  if (!SAFE_SEGMENT.test(val)) {
    throw new VaultError(`Invalid ${label}.`, 400);
  }
  return val;
}

export function buildCanonicalThemeAssetPath(input: {
  themeId: string;
  mode: unknown;
  kind: unknown;
  role: unknown;
  extension: unknown;
}): { path: string; mode: ThemeMode; kind: ThemeAssetRecord['kind']; role: string; ext: string } {
  const id = assertSafeId(input.themeId, 'themeId');
  const mode = input.mode === 'light' || input.mode === 'dark' ? input.mode : null;
  if (!mode) throw new VaultError('mode must be "light" or "dark".', 400);

  const kind =
    input.kind === 'node-body' || input.kind === 'icon' || input.kind === 'ui' || input.kind === 'font'
      ? input.kind
      : null;
  if (!kind) throw new VaultError('kind must be "node-body", "icon", "ui", or "font".', 400);

  const role = assertSafeId(input.role, 'role');
  const ext = String(input.extension || '').trim().toLowerCase().replace(/^\./, '');

  if (kind === 'font') {
    if (!FONT_EXTENSIONS.has(ext)) {
      throw new VaultError(`Unsupported font extension ".${ext}".`, 400);
    }
    return { path: `${THEME_PACK_ROOT}/${id}/${mode}/fonts/${role}.${ext}`, mode, kind, role, ext };
  }

  if (!IMAGE_EXTENSIONS.has(ext)) {
    throw new VaultError(`Unsupported image extension ".${ext}".`, 400);
  }
  if (kind === 'node-body') {
    return { path: `${THEME_PACK_ROOT}/${id}/${mode}/nodes/${role}.body.${ext}`, mode, kind, role, ext };
  }
  if (kind === 'icon') {
    return { path: `${THEME_PACK_ROOT}/${id}/${mode}/icons/${role}.sprite.${ext}`, mode, kind, role, ext };
  }
  return { path: `${THEME_PACK_ROOT}/${id}/${mode}/ui/${role}.body.${ext}`, mode, kind, role, ext };
}

function decodeBase64Payload(raw: string): Uint8Array {
  const cleaned = raw.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!cleaned || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
    throw new VaultError('Invalid base64 asset payload.', 400);
  }
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export interface UpsertThemeAssetInput {
  mode: ThemeMode;
  kind: ThemeAssetRecord['kind'];
  role: string;
  extension: string;
  content_utf8?: string;
  content_base64?: string;
  source_url?: string;
  content_type?: string;
  upsert?: boolean;
}

async function resolveUploadBytes(
  item: UpsertThemeAssetInput,
  ext: string,
  fetcher: typeof fetch
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const hasUtf8 = typeof item.content_utf8 === 'string' && item.content_utf8.length > 0;
  const hasB64 = typeof item.content_base64 === 'string' && item.content_base64.length > 0;
  const hasUrl = typeof item.source_url === 'string' && item.source_url.trim().length > 0;
  if (Number(hasUtf8) + Number(hasB64) + Number(hasUrl) !== 1) {
    throw new VaultError('Provide exactly one of content_utf8, content_base64, or source_url.', 400);
  }

  let bytes: Uint8Array;
  let detectedMime: string | null = null;

  if (hasUtf8) {
    if (ext !== 'svg') {
      throw new VaultError('content_utf8 is only supported for SVG assets.', 400);
    }
    const text = item.content_utf8!.trim();
    if (!/<svg[\s>]/i.test(text) || /<script[\s>]/i.test(text)) {
      throw new VaultError('SVG content_utf8 must contain a valid <svg> root without <script> tags.', 400);
    }
    bytes = new TextEncoder().encode(text);
    detectedMime = 'image/svg+xml';
  } else if (hasB64) {
    bytes = decodeBase64Payload(item.content_base64!);
  } else {
    let parsed: URL;
    try {
      parsed = new URL(item.source_url!.trim());
    } catch {
      throw new VaultError('Invalid source_url.', 400);
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || FORBIDDEN_FETCH_HOSTS.some((re) => re.test(parsed.hostname))) {
      throw new VaultError('source_url must be a public HTTPS URL.', 400);
    }
    const res = await fetcher(parsed.toString(), { method: 'GET', redirect: 'manual' });
    if (!res.ok) {
      throw new VaultError(`Failed to download source_url (HTTP ${res.status}).`, 400);
    }
    const len = Number(res.headers.get('content-length') || 0);
    if (Number.isFinite(len) && len > THEME_ASSET_MAX_BYTES) {
      throw new VaultError('Remote asset exceeds maximum allowed size.', 413);
    }
    detectedMime = normalizeMimeType(res.headers.get('content-type'));
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  if (bytes.byteLength === 0) throw new VaultError('Asset payload must not be empty.', 400);
  if (bytes.byteLength > THEME_ASSET_MAX_BYTES) {
    throw new VaultError('Asset payload exceeds maximum allowed size.', 413);
  }

  const contentType = normalizeMimeType(item.content_type) || detectedMime || EXT_TO_MIME[ext];
  if (!contentType || !ALLOWED_MIME_SET.has(contentType)) {
    throw new VaultError('Unsupported theme asset media type.', 415);
  }
  return { bytes, contentType };
}

export async function upsertThemePackAssets(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
  rawThemeId: string,
  items: UpsertThemeAssetInput[]
): Promise<{ themeId: string; uploaded: ThemeAssetRecord[] }> {
  const themeId = assertSafeId(rawThemeId, 'themeId');
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
    throw new VaultError('assets must be a non-empty array (max 50 items).', 400);
  }
  await ensureThemePackBucket(env, fetcher);

  const uploaded: ThemeAssetRecord[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new VaultError('Each asset entry must be an object.', 400);
    }
    const { path, mode, kind, role, ext } = buildCanonicalThemeAssetPath({
      themeId,
      mode: item.mode,
      kind: item.kind,
      role: item.role,
      extension: item.extension,
    });
    const { bytes, contentType } = await resolveUploadBytes(item, ext, fetcher);
    const res = await storageRequest(env, fetcher, `/object/${THEME_PACK_BUCKET}/${path}`, {
      method: 'POST',
      headers: {
        'content-type': contentType,
        'x-upsert': item.upsert === false ? 'false' : 'true',
      },
      body: bytes as unknown as BodyInit,
    });
    if (!res.ok) {
      throw new VaultError(`Failed to store theme asset ${path} (HTTP ${res.status}).`, 502);
    }
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    uploaded.push({
      path,
      mode,
      kind,
      role,
      url: `/api/theme-assets/${encodedPath}`,
      contentType,
      size: bytes.byteLength,
    });
  }

  return { themeId, uploaded };
}

export async function moveOrCopyThemeAsset(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
  rawThemeId: string,
  input: {
    from: { mode: ThemeMode; kind: ThemeAssetRecord['kind']; role: string; extension: string };
    to: { mode: ThemeMode; kind: ThemeAssetRecord['kind']; role: string; extension: string };
    copy?: boolean;
  }
): Promise<{ themeId: string; fromPath: string; toPath: string; copied: boolean; url: string }> {
  const themeId = assertSafeId(rawThemeId, 'themeId');
  const fromSpec = buildCanonicalThemeAssetPath({ themeId, ...input.from });
  const toSpec = buildCanonicalThemeAssetPath({ themeId, ...input.to });
  await ensureThemePackBucket(env, fetcher);

  const endpoint = input.copy ? '/object/copy' : '/object/move';
  const res = await storageRequest(env, fetcher, endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      bucketId: THEME_PACK_BUCKET,
      sourceKey: fromSpec.path,
      destinationKey: toSpec.path,
    }),
  });
  if (!res.ok) {
    const status = res.status === 404 ? 404 : 502;
    throw new VaultError(`Unable to ${input.copy ? 'copy' : 'move'} theme asset (HTTP ${res.status}).`, status);
  }
  const encoded = toSpec.path.split('/').map(encodeURIComponent).join('/');
  return {
    themeId,
    fromPath: fromSpec.path,
    toPath: toSpec.path,
    copied: Boolean(input.copy),
    url: `/api/theme-assets/${encoded}`,
  };
}

export async function deleteThemePackAsset(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
  rawThemeId: string,
  input: { mode: ThemeMode; kind: ThemeAssetRecord['kind']; role: string; extension: string }
): Promise<{ themeId: string; deletedPath: string }> {
  const themeId = assertSafeId(rawThemeId, 'themeId');
  const spec = buildCanonicalThemeAssetPath({ themeId, ...input });
  await ensureThemePackBucket(env, fetcher);
  const res = await storageRequest(env, fetcher, `/object/${THEME_PACK_BUCKET}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prefixes: [spec.path] }),
  });
  if (!res.ok) {
    throw new VaultError(`Unable to delete theme asset (HTTP ${res.status}).`, 502);
  }
  return { themeId, deletedPath: spec.path };
}

export async function deleteThemePack(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
  rawThemeId: string
): Promise<{ themeId: string; deletedCount: number; deletedPaths: string[] }> {
  const themeId = assertSafeId(rawThemeId, 'themeId');
  await ensureThemePackBucket(env, fetcher);
  const objects = await walkThemeObjects(env, fetcher, `${THEME_PACK_ROOT}/${themeId}/`);
  const prefixes = objects.map((o) => String(o.name || '')).filter(Boolean);
  if (prefixes.length === 0) {
    return { themeId, deletedCount: 0, deletedPaths: [] };
  }
  const res = await storageRequest(env, fetcher, `/object/${THEME_PACK_BUCKET}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prefixes }),
  });
  if (!res.ok) {
    throw new VaultError(`Unable to delete theme pack (HTTP ${res.status}).`, 502);
  }
  return { themeId, deletedCount: prefixes.length, deletedPaths: prefixes };
}

export async function cloneThemePack(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
  rawSourceId: string,
  rawTargetId: string,
  options: { mode?: ThemeMode } = {}
): Promise<{ sourceThemeId: string; targetThemeId: string; copiedCount: number; copiedPaths: string[] }> {
  const sourceThemeId = assertSafeId(rawSourceId, 'sourceThemeId');
  const targetThemeId = assertSafeId(rawTargetId, 'targetThemeId');
  if (sourceThemeId === targetThemeId) {
    throw new VaultError('targetThemeId must differ from sourceThemeId.', 400);
  }
  await ensureThemePackBucket(env, fetcher);
  const prefix = options.mode
    ? `${THEME_PACK_ROOT}/${sourceThemeId}/${options.mode}/`
    : `${THEME_PACK_ROOT}/${sourceThemeId}/`;
  const objects = await walkThemeObjects(env, fetcher, prefix);
  const sourcePaths = objects
    .map((o) => String(o.name || ''))
    .filter((p) => Boolean(parseAssetPath(p)));

  if (sourcePaths.length === 0) {
    throw new VaultError(`No assets found in theme pack "${sourceThemeId}".`, 404);
  }

  const copiedPaths: string[] = [];
  for (const srcPath of sourcePaths) {
    const dstPath = `${THEME_PACK_ROOT}/${targetThemeId}/${srcPath.slice(`${THEME_PACK_ROOT}/${sourceThemeId}/`.length)}`;
    const res = await storageRequest(env, fetcher, '/object/copy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        bucketId: THEME_PACK_BUCKET,
        sourceKey: srcPath,
        destinationKey: dstPath,
      }),
    });
    if (!res.ok) {
      throw new VaultError(`Failed to clone asset ${srcPath} (HTTP ${res.status}).`, 502);
    }
    copiedPaths.push(dstPath);
  }
  return { sourceThemeId, targetThemeId, copiedCount: copiedPaths.length, copiedPaths };
}
