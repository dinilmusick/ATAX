/**
 * ATAX MCP Theme Pack Capability.
 * Guides AI agents through the deterministic ATAX theme-pack asset specification,
 * validates and normalizes submitted assets (SVG/UTF-8, base64, or HTTPS source_url),
 * and stores them directly into the canonical Supabase Storage bucket (`atax-theme-packs`).
 */
import { assertSafePublicHttpsUrl } from './capability-adapter.mjs';
import { parseDataApiConfig } from './data-api-ledger.mjs';

export const THEME_PACK_BUCKET = 'atax-theme-packs';
export const THEME_PACK_ROOT = 'theme-packs';
export const THEME_ASSET_MAX_BYTES = 8 * 1024 * 1024;
export const THEME_MODES = Object.freeze(['light', 'dark']);

export const THEME_ALLOWED_MIME_TYPES = Object.freeze([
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
]);

const ALLOWED_MIME_SET = new Set(THEME_ALLOWED_MIME_TYPES);
const IMAGE_EXTENSIONS = new Set(['png', 'webp', 'jpg', 'jpeg', 'gif', 'svg']);
const FONT_EXTENSIONS = new Set(['woff2', 'woff', 'ttf', 'otf']);
const SAFE_SEGMENT = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const EXT_TO_MIME = Object.freeze({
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
});

export const NODE_BODY_ROLES = Object.freeze({
  required: [
    'default',
    'vision',
    'goal',
    'agent_task',
    'human_task',
    'system',
    'subsystem',
    'capability',
    'capability_aspect',
    'sub_workflow',
    'multi_in_single_out',
    'single_in_multi_out',
    'fan_out',
    'object_variable',
    'field_break',
    'eval_node',
    'attached_capability',
    'script_node',
    'task_checklist',
  ],
  recommended: ['branching'],
});

export const ICON_SPRITE_ROLES = Object.freeze({
  required: ['vision', 'goal', 'task', 'agent_task', 'human_task', 'system', 'subsystem'],
  recommended: [
    'capability',
    'capability_aspect',
    'sub_workflow',
    'object_variable',
    'field_break',
    'eval_node',
    'attached_capability',
    'script_node',
    'task_checklist',
    'multi_in_single_out',
    'single_in_multi_out',
    'fan_out',
    'worksocket_task',
    'worksocket_agent_task',
    'worksocket_human_task',
    'worksocket_coord_task',
    'worksocket_worker',
    'capability_tile',
  ],
});

export const UI_SURFACE_ROLES = Object.freeze({
  required: ['tile', 'button', 'panel', 'section', 'canvas_visions', 'canvas_systems', 'canvas_workflows', 'space_backdrop'],
  recommended: ['topbar', 'toolbar', 'canvas'],
});

export const FONT_ROLES = Object.freeze({
  required: ['display', 'body', 'mono'],
  recommended: [],
});

const KNOWN_ROLES_BY_KIND = Object.freeze({
  'node-body': new Set([...NODE_BODY_ROLES.required, ...NODE_BODY_ROLES.recommended]),
  icon: new Set([...ICON_SPRITE_ROLES.required, ...ICON_SPRITE_ROLES.recommended]),
  ui: new Set([...UI_SURFACE_ROLES.required, ...UI_SURFACE_ROLES.recommended]),
  font: new Set([...FONT_ROLES.required, ...FONT_ROLES.recommended]),
});

export const THEME_PACK_GUIDE = Object.freeze({
  title: 'ATAX Theme Pack Specification & Automated Creation Guide',
  bucket: THEME_PACK_BUCKET,
  bucket_visibility: 'private (auto-created by ATAX when missing; proxied via /api/theme-assets/*)',
  path_template: 'theme-packs/<theme_id>/<light|dark>/<nodes|icons|ui|fonts>/<canonical_filename>',
  theme_id_rule: 'Lowercase alphanumeric, hyphens, or underscores (1-64 chars, /^[a-z0-9][a-z0-9_-]{0,63}$/).',
  modes: THEME_MODES,
  max_asset_bytes: THEME_ASSET_MAX_BYTES,
  allowed_mime_types: THEME_ALLOWED_MIME_TYPES,
  categories: {
    'node-body': {
      folder: 'nodes',
      filename_pattern: '<role>.body.<ext>',
      allowed_extensions: [...IMAGE_EXTENSIONS],
      required_roles: NODE_BODY_ROLES.required,
      recommended_roles: NODE_BODY_ROLES.recommended,
      rendering_notes:
        'Each node type mandates its own distinct silhouette asset (do not reuse one asset across roles). Rendered full-bleed behind node content via CSS ::before (background-size: 100% 100%). For SVG, use preserveAspectRatio="none" and include full fill, inner bevel, and border; keep center readable for text-bearing nodes.',
    },
    icon: {
      folder: 'icons',
      filename_pattern: '<role>.sprite.<ext>',
      allowed_extensions: [...IMAGE_EXTENSIONS],
      required_roles: ICON_SPRITE_ROLES.required,
      recommended_roles: ICON_SPRITE_ROLES.recommended,
      rendering_notes:
        '4-row semantic sprite sheet: row 0 = idle, row 1 = active (animated), row 2 = finished, row 3 = blocked. Standard frame size is 64x64 px (e.g., 4 columns x 4 rows = 256x256 px).',
    },
    ui: {
      folder: 'ui',
      filename_pattern: '<role>.body.<ext>',
      allowed_extensions: [...IMAGE_EXTENSIONS],
      required_roles: UI_SURFACE_ROLES.required,
      recommended_roles: UI_SURFACE_ROLES.recommended,
      rendering_notes:
        'Applied to [data-theme-surface="tile|button|panel|section"], header (topbar), [role="toolbar"] (toolbar), and graph canvas backgrounds (.hayate-contour-bg[data-graph-bg="visions|systems|workflows"] using canvas_visions, canvas_systems, canvas_workflows with canvas fallback). Transparent outer edges with crisp border/fill work best.',
    },
    font: {
      folder: 'fonts',
      filename_pattern: '<role>.<ext>',
      allowed_extensions: [...FONT_EXTENSIONS],
      required_roles: FONT_ROLES.required,
      recommended_roles: FONT_ROLES.recommended,
      rendering_notes:
        'Loaded dynamically via @font-face into --atax-theme-font-display, --atax-theme-font-body, and --atax-theme-font-mono. Prefer .woff2 for smallest size and fastest loading.',
    },
  },
  submission_methods: [
    'content_utf8: Inline UTF-8 SVG markup (when extension is "svg").',
    'content_base64: Base64-encoded binary payload (for PNG, WebP, JPEG, GIF, WOFF2, WOFF, TTF, OTF).',
    'source_url: Public HTTPS URL; ATAX MCP fetches the asset server-side and stores it into Supabase Storage (useful for large spritesheets or fonts).',
  ],
  workflow: [
    '1. Call atax_theme_pack_guide (optionally with theme_id) to inspect required/recommended roles and current coverage.',
    '2. Generate or download assets matching the canonical roles and formats above.',
    '3. Submit assets in one or more calls to atax_theme_pack_upsert({ theme_id, assets: [...] }).',
    '4. Check the returned completeness checklist; repeat atax_theme_pack_upsert until required_complete is true for desired modes (light and/or dark).',
    '5. Verify discovery via atax_theme_packs_list; ATAX Settings -> Appearance automatically discovers packs from the bucket with no manifest JSON needed.',
  ],
});

const tool = (name, description, scope, inputSchema, invoke) => ({ name, description, scope, inputSchema, invoke });
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

function normalizeMimeType(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const base = raw.split(';')[0]?.trim().toLowerCase();
  return base || null;
}

function resolveStorageCaller(db, ctx) {
  if (db && typeof db.storage === 'function') {
    return (path, options = {}) => db.storage(path, options);
  }
  const cfg = parseDataApiConfig(ctx?.env || {});
  const fetcher = ctx?.fetcher || fetch;
  return async (path, options = {}) => {
    const headers = new Headers(options?.headers || {});
    headers.set('apikey', cfg.apiKey);
    headers.set('Authorization', `Bearer ${cfg.apiKey}`);
    return fetcher(`${cfg.baseUrl}/storage/v1${path}`, {
      ...options,
      headers,
      signal: options?.signal || AbortSignal.timeout(20000),
    });
  };
}

function assertSafeSegment(val, label) {
  const s = String(val || '').trim().toLowerCase();
  if (!SAFE_SEGMENT.test(s)) {
    throw new Error(`Invalid ${label}: must match /^[a-z0-9][a-z0-9_-]{0,63}$/`);
  }
  return s;
}

function parseAssetPath(path) {
  const match = String(path || '').match(
    /^theme-packs\/([^/]+)\/(light|dark)\/(nodes|icons|ui|fonts)\/([^/]+)\.([a-z0-9]+)$/i
  );
  if (!match) return null;
  const [, id, mode, folder, filename, ext] = match;
  const lowerExt = ext.toLowerCase();
  if (!SAFE_SEGMENT.test(id)) return null;

  if (folder === 'fonts') {
    if (!FONT_EXTENSIONS.has(lowerExt) || !/^[a-z0-9_-]+$/i.test(filename)) return null;
    return { path, mode: mode.toLowerCase(), kind: 'font', role: filename.toLowerCase() };
  }
  if (!IMAGE_EXTENSIONS.has(lowerExt)) return null;
  if (folder === 'nodes' && !/^[a-z0-9_-]+\.body$/i.test(filename)) return null;
  if (folder === 'icons' && !/^[a-z0-9_-]+\.sprite$/i.test(filename)) return null;
  if (folder === 'ui' && !/^[a-z0-9_-]+(?:\.body)?$/i.test(filename)) return null;

  const role =
    folder === 'nodes'
      ? filename.replace(/\.body$/i, '')
      : folder === 'icons'
        ? filename.replace(/\.sprite$/i, '')
        : filename.replace(/\.body$/i, '');

  return {
    path,
    mode: mode.toLowerCase(),
    kind: folder === 'nodes' ? 'node-body' : folder === 'icons' ? 'icon' : 'ui',
    role: role.toLowerCase(),
  };
}

function buildCanonicalAssetPath({ themeId, mode, kind, role, extension, allowCustomRole = false }) {
  const id = assertSafeSegment(themeId, 'theme_id');
  if (mode !== 'light' && mode !== 'dark') {
    throw new Error('mode must be "light" or "dark"');
  }
  const normalizedRole = assertSafeSegment(role, 'role');
  const known = KNOWN_ROLES_BY_KIND[kind];
  if (!known) {
    throw new Error(`Unsupported asset kind: ${kind}`);
  }
  if (!allowCustomRole && !known.has(normalizedRole)) {
    throw new Error(
      `Unknown ${kind} role "${normalizedRole}". Known roles: ${[...known].join(', ')}. Pass allow_custom_role: true to override.`
    );
  }

  const ext = String(extension || '').trim().toLowerCase().replace(/^\./, '');
  if (kind === 'font') {
    if (!FONT_EXTENSIONS.has(ext)) {
      throw new Error(`Invalid font extension ".${ext}". Allowed: ${[...FONT_EXTENSIONS].join(', ')}`);
    }
    return {
      path: `${THEME_PACK_ROOT}/${id}/${mode}/fonts/${normalizedRole}.${ext}`,
      ext,
      role: normalizedRole,
    };
  }

  if (!IMAGE_EXTENSIONS.has(ext)) {
    throw new Error(`Invalid image extension ".${ext}". Allowed: ${[...IMAGE_EXTENSIONS].join(', ')}`);
  }

  if (kind === 'node-body') {
    return {
      path: `${THEME_PACK_ROOT}/${id}/${mode}/nodes/${normalizedRole}.body.${ext}`,
      ext,
      role: normalizedRole,
    };
  }
  if (kind === 'icon') {
    return {
      path: `${THEME_PACK_ROOT}/${id}/${mode}/icons/${normalizedRole}.sprite.${ext}`,
      ext,
      role: normalizedRole,
    };
  }
  return {
    path: `${THEME_PACK_ROOT}/${id}/${mode}/ui/${normalizedRole}.body.${ext}`,
    ext,
    role: normalizedRole,
  };
}

async function isBucketNotFoundResponse(res) {
  if (!res) return false;
  if (res.status === 404) return true;
  if (res.status === 400) {
    try {
      const text = await res.clone().text();
      if (/bucket\s+not\s+found|"statusCode"\s*:\s*"404"|not\s+found/i.test(text)) return true;
    } catch {}
  }
  return false;
}

async function ensureThemePackBucket(storageCall) {
  const inspect = await storageCall(`/bucket/${THEME_PACK_BUCKET}`, { method: 'GET' });
  if (inspect.ok) return { existed: true };
  if (!(await isBucketNotFoundResponse(inspect))) {
    throw new Error(`Unable to inspect theme asset bucket (HTTP ${inspect.status})`);
  }
  const create = await storageCall('/bucket', {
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
    throw new Error(`Unable to create theme asset bucket (HTTP ${create.status})`);
  }
  return { existed: false, created: true };
}

async function listStorageFolder(storageCall, prefix) {
  const all = [];
  let offset = 0;
  while (true) {
    const res = await storageCall(`/object/list/${THEME_PACK_BUCKET}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prefix,
        limit: 1000,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      }),
    });
    if (!res.ok) throw new Error(`Unable to list theme assets (HTTP ${res.status})`);
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) break;
    all.push(...rows);
    if (rows.length < 1000) break;
    offset += rows.length;
  }
  return all;
}

async function walkThemeObjects(storageCall, prefix) {
  const direct = await listStorageFolder(storageCall, prefix);
  const files = [];
  for (const entry of direct) {
    const name = String(entry?.name || '').replace(/^\/+/, '');
    if (!name) continue;
    const fullPath = `${prefix}${name}`;
    if (entry.id == null) {
      files.push(...(await walkThemeObjects(storageCall, fullPath.endsWith('/') ? fullPath : `${fullPath}/`)));
    } else {
      files.push({ ...entry, name: fullPath });
    }
  }
  return files;
}

function computeModeCompleteness(assets, mode) {
  const byKind = {
    'node-body': new Set(),
    icon: new Set(),
    ui: new Set(),
    font: new Set(),
  };
  for (const asset of assets) {
    if (asset.mode === mode && byKind[asset.kind]) {
      byKind[asset.kind].add(asset.role);
    }
  }
  const specMap = {
    'node-body': NODE_BODY_ROLES,
    icon: ICON_SPRITE_ROLES,
    ui: UI_SURFACE_ROLES,
    font: FONT_ROLES,
  };
  const categories = {};
  let requiredComplete = true;
  let fullComplete = true;
  for (const [kind, spec] of Object.entries(specMap)) {
    const present = [...byKind[kind]].sort();
    const missingRequired = spec.required.filter((r) => !byKind[kind].has(r));
    const missingRecommended = spec.recommended.filter((r) => !byKind[kind].has(r));
    if (missingRequired.length > 0) requiredComplete = false;
    if (missingRequired.length > 0 || missingRecommended.length > 0) fullComplete = false;
    categories[kind] = {
      present_roles: present,
      missing_required_roles: missingRequired,
      missing_recommended_roles: missingRecommended,
      required_complete: missingRequired.length === 0,
    };
  }
  return {
    mode,
    asset_count: assets.filter((a) => a.mode === mode).length,
    required_complete: requiredComplete,
    full_complete: fullComplete,
    categories,
  };
}

function summarizePackCompleteness(pack) {
  return {
    light: computeModeCompleteness(pack.assets, 'light'),
    dark: computeModeCompleteness(pack.assets, 'dark'),
  };
}

async function discoverThemePacks(storageCall, filterThemeId = null) {
  const inspect = await storageCall(`/bucket/${THEME_PACK_BUCKET}`, { method: 'GET' });
  if (!inspect.ok) {
    if (await isBucketNotFoundResponse(inspect)) return [];
    throw new Error(`Unable to inspect theme asset bucket (HTTP ${inspect.status})`);
  }
  const rootPrefix = filterThemeId ? `${THEME_PACK_ROOT}/${filterThemeId}/` : `${THEME_PACK_ROOT}/`;
  const objects = await walkThemeObjects(storageCall, rootPrefix);
  const packs = new Map();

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
    const asset = {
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
      completeness: summarizePackCompleteness(pack),
    }));
}

function decodeBase64Bytes(base64) {
  const cleaned = String(base64 || '')
    .replace(/^data:[^;]+;base64,/i, '')
    .replace(/\s+/g, '');
  if (!cleaned || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
    throw new Error('Invalid base64 payload');
  }
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function resolveAssetPayload(item, ext, fetcher) {
  const hasUtf8 = typeof item.content_utf8 === 'string' && item.content_utf8.length > 0;
  const hasB64 = typeof item.content_base64 === 'string' && item.content_base64.length > 0;
  const hasUrl = typeof item.source_url === 'string' && item.source_url.trim().length > 0;
  const count = Number(hasUtf8) + Number(hasB64) + Number(hasUrl);
  if (count !== 1) {
    throw new Error('Each asset must provide exactly one of content_utf8, content_base64, or source_url');
  }

  let bytes;
  let detectedMime = null;

  if (hasUtf8) {
    if (ext !== 'svg') {
      throw new Error('content_utf8 is only supported for svg assets; use content_base64 or source_url for binary formats');
    }
    const text = item.content_utf8.trim();
    if (!/<svg[\s>]/i.test(text) || /<script[\s>]/i.test(text)) {
      throw new Error('SVG content_utf8 must contain a valid <svg> root without <script> tags');
    }
    bytes = new TextEncoder().encode(text);
    detectedMime = 'image/svg+xml';
  } else if (hasB64) {
    bytes = decodeBase64Bytes(item.content_base64);
  } else {
    const safeUrl = assertSafePublicHttpsUrl(item.source_url.trim());
    const res = await fetcher(safeUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch source_url (HTTP ${res.status})`);
    }
    const contentLen = Number(res.headers.get('content-length') || 0);
    if (Number.isFinite(contentLen) && contentLen > THEME_ASSET_MAX_BYTES) {
      throw new Error(`Remote asset exceeds maximum allowed size (${THEME_ASSET_MAX_BYTES} bytes)`);
    }
    detectedMime = normalizeMimeType(res.headers.get('content-type'));
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  if (bytes.byteLength === 0) {
    throw new Error('Asset payload must not be empty');
  }
  if (bytes.byteLength > THEME_ASSET_MAX_BYTES) {
    throw new Error(`Asset payload exceeds maximum allowed size (${THEME_ASSET_MAX_BYTES} bytes)`);
  }

  const requestedMime = normalizeMimeType(item.content_type);
  const contentType = requestedMime || detectedMime || EXT_TO_MIME[ext];
  if (!contentType || !ALLOWED_MIME_SET.has(contentType)) {
    throw new Error(`Unsupported MIME type "${contentType || 'unknown'}". Allowed: ${THEME_ALLOWED_MIME_TYPES.join(', ')}`);
  }

  return { bytes, contentType };
}

async function themePackGuide(a, db, _p, ctx) {
  let currentPack = null;
  let bucketStatus = 'unchecked';
  if (a.theme_id) {
    const themeId = assertSafeSegment(a.theme_id, 'theme_id');
    try {
      const storageCall = resolveStorageCaller(db, ctx);
      const packs = await discoverThemePacks(storageCall, themeId);
      currentPack = packs[0] || {
        id: themeId,
        label: themeId.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        modes: [],
        assets: [],
        completeness: summarizePackCompleteness({ assets: [] }),
      };
      bucketStatus = 'ready';
    } catch (err) {
      bucketStatus = err instanceof Error ? err.message : 'unavailable';
    }
  }
  return {
    operation: 'atax_theme_pack_guide',
    guide: THEME_PACK_GUIDE,
    ...(a.theme_id
      ? {
          theme_id: String(a.theme_id).trim().toLowerCase(),
          bucket_status: bucketStatus,
          current_pack: currentPack,
        }
      : {}),
  };
}

async function themePacksList(a, db, _p, ctx) {
  const storageCall = resolveStorageCaller(db, ctx);
  const filterId = a.theme_id ? assertSafeSegment(a.theme_id, 'theme_id') : null;
  const themes = await discoverThemePacks(storageCall, filterId);
  return {
    operation: 'atax_theme_packs_list',
    bucket: THEME_PACK_BUCKET,
    count: themes.length,
    themes,
  };
}

async function themePackUpsert(a, db, _p, ctx) {
  const themeId = assertSafeSegment(a.theme_id, 'theme_id');
  const items = Array.isArray(a.assets) ? a.assets : [];
  if (items.length === 0) {
    throw new Error('assets array must contain at least 1 item');
  }

  const storageCall = resolveStorageCaller(db, ctx);
  const fetcher = ctx?.fetcher || fetch;
  await ensureThemePackBucket(storageCall);

  const uploaded = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Each item in assets must be an object');
    }
    const { path, ext, role } = buildCanonicalAssetPath({
      themeId,
      mode: item.mode,
      kind: item.kind,
      role: item.role,
      extension: item.extension,
      allowCustomRole: item.allow_custom_role === true,
    });
    const { bytes, contentType } = await resolveAssetPayload(item, ext, fetcher);
    const upsertFlag = item.upsert !== false ? 'true' : 'false';
    const res = await storageCall(`/object/${THEME_PACK_BUCKET}/${path}`, {
      method: 'POST',
      headers: {
        'content-type': contentType,
        'x-upsert': upsertFlag,
      },
      body: bytes,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Failed to store theme asset ${path} (HTTP ${res.status}${detail ? `: ${detail.slice(0, 120)}` : ''})`);
    }
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    uploaded.push({
      path,
      mode: item.mode,
      kind: item.kind,
      role,
      content_type: contentType,
      size: bytes.byteLength,
      url: `/api/theme-assets/${encodedPath}`,
    });
  }

  const packs = await discoverThemePacks(storageCall, themeId);
  const pack = packs[0] || {
    id: themeId,
    label: themeId.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    modes: [...new Set(uploaded.map((u) => u.mode))],
    assets: uploaded.map((u) => ({
      path: u.path,
      mode: u.mode,
      kind: u.kind,
      role: u.role,
      url: u.url,
      contentType: u.content_type,
      size: u.size,
    })),
    completeness: null,
  };
  const completeness = pack.completeness || summarizePackCompleteness(pack);
  const touchedModes = [...new Set(uploaded.map((u) => u.mode))];
  const allTouchedReady = touchedModes.every((m) => completeness[m]?.required_complete);

  return {
    operation: 'atax_theme_pack_upsert',
    bucket: THEME_PACK_BUCKET,
    theme_id: themeId,
    uploaded_count: uploaded.length,
    uploaded,
    completeness,
    next_step: allTouchedReady
      ? `Theme pack "${themeId}" satisfies all required roles for ${touchedModes.join(', ')}. Call atax_theme_packs_list to verify or submit optional recommended roles.`
      : `Theme pack "${themeId}" is missing required roles. Inspect completeness.<mode>.categories.<kind>.missing_required_roles and submit the remaining assets via atax_theme_pack_upsert.`,
  };
}

async function themePackDelete(a, db, _p, ctx) {
  const themeId = assertSafeSegment(a.theme_id, 'theme_id');
  const storageCall = resolveStorageCaller(db, ctx);
  await ensureThemePackBucket(storageCall);

  let prefixesToDelete = [];
  if (a.mode || a.kind || a.role) {
    if (!a.mode || !a.kind || !a.role || !a.extension) {
      throw new Error('Deleting a single asset requires mode, kind, role, and extension; omit them with confirm: true to delete the whole theme pack');
    }
    const { path } = buildCanonicalAssetPath({
      themeId,
      mode: a.mode,
      kind: a.kind,
      role: a.role,
      extension: a.extension,
      allowCustomRole: true,
    });
    prefixesToDelete = [path];
  } else {
    if (a.confirm !== true) {
      throw new Error('Explicit confirm: true is required to delete an entire theme pack');
    }
    const objects = await walkThemeObjects(storageCall, `${THEME_PACK_ROOT}/${themeId}/`);
    prefixesToDelete = objects.map((o) => String(o.name || '')).filter(Boolean);
  }

  if (prefixesToDelete.length === 0) {
    return {
      operation: 'atax_theme_pack_delete',
      bucket: THEME_PACK_BUCKET,
      theme_id: themeId,
      deleted_count: 0,
      deleted_paths: [],
    };
  }

  const res = await storageCall(`/object/${THEME_PACK_BUCKET}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prefixes: prefixesToDelete }),
  });
  if (!res.ok) {
    throw new Error(`Failed to delete theme pack assets (HTTP ${res.status})`);
  }

  return {
    operation: 'atax_theme_pack_delete',
    bucket: THEME_PACK_BUCKET,
    theme_id: themeId,
    deleted_count: prefixesToDelete.length,
    deleted_paths: prefixesToDelete,
  };
}

function encodeBase64Bytes(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function themePackAssetGet(a, db, _p, ctx) {
  const themeId = assertSafeSegment(a.theme_id, 'theme_id');
  const { path, ext, role } = buildCanonicalAssetPath({
    themeId,
    mode: a.mode,
    kind: a.kind,
    role: a.role,
    extension: a.extension,
    allowCustomRole: true,
  });
  const storageCall = resolveStorageCaller(db, ctx);
  await ensureThemePackBucket(storageCall);
  const res = await storageCall(`/object/${THEME_PACK_BUCKET}/${path}`, { method: 'GET' });
  if (res.status === 404) {
    return {
      operation: 'atax_theme_pack_asset_get',
      found: false,
      theme_id: themeId,
      path,
    };
  }
  if (!res.ok) {
    throw new Error(`Failed to read theme asset ${path} (HTTP ${res.status})`);
  }
  const contentType = normalizeMimeType(res.headers.get('content-type')) || EXT_TO_MIME[ext];
  const bytes = new Uint8Array(await res.arrayBuffer());
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  const maxInlineBytes = 512 * 1024;
  let contentUtf8 = null;
  let contentBase64 = null;
  let truncated = false;

  if (ext === 'svg' || contentType === 'image/svg+xml') {
    if (bytes.byteLength <= maxInlineBytes) {
      contentUtf8 = new TextDecoder().decode(bytes);
    } else {
      truncated = true;
    }
  } else if (bytes.byteLength <= maxInlineBytes) {
    contentBase64 = encodeBase64Bytes(bytes);
  } else {
    truncated = true;
  }

  return {
    operation: 'atax_theme_pack_asset_get',
    found: true,
    bucket: THEME_PACK_BUCKET,
    theme_id: themeId,
    mode: a.mode,
    kind: a.kind,
    role,
    extension: ext,
    path,
    url: `/api/theme-assets/${encodedPath}`,
    content_type: contentType,
    size: bytes.byteLength,
    truncated,
    ...(contentUtf8 !== null ? { content_utf8: contentUtf8 } : {}),
    ...(contentBase64 !== null ? { content_base64: contentBase64 } : {}),
  };
}

async function themePackClone(a, db, _p, ctx) {
  const sourceThemeId = assertSafeSegment(a.source_theme_id, 'source_theme_id');
  const targetThemeId = assertSafeSegment(a.target_theme_id, 'target_theme_id');
  if (sourceThemeId === targetThemeId) {
    throw new Error('target_theme_id must differ from source_theme_id');
  }
  const storageCall = resolveStorageCaller(db, ctx);
  await ensureThemePackBucket(storageCall);
  const prefix = a.mode
    ? `${THEME_PACK_ROOT}/${sourceThemeId}/${a.mode}/`
    : `${THEME_PACK_ROOT}/${sourceThemeId}/`;
  const objects = await walkThemeObjects(storageCall, prefix);
  const sourcePaths = objects.map((o) => String(o.name || '')).filter((p) => Boolean(parseAssetPath(p)));
  if (sourcePaths.length === 0) {
    throw new Error(`No assets found in theme pack "${sourceThemeId}"`);
  }

  const copiedPaths = [];
  for (const srcPath of sourcePaths) {
    const dstPath = `${THEME_PACK_ROOT}/${targetThemeId}/${srcPath.slice(`${THEME_PACK_ROOT}/${sourceThemeId}/`.length)}`;
    const res = await storageCall('/object/copy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        bucketId: THEME_PACK_BUCKET,
        sourceKey: srcPath,
        destinationKey: dstPath,
      }),
    });
    if (!res.ok) {
      throw new Error(`Failed to clone asset ${srcPath} (HTTP ${res.status})`);
    }
    copiedPaths.push(dstPath);
  }

  const packs = await discoverThemePacks(storageCall, targetThemeId);
  return {
    operation: 'atax_theme_pack_clone',
    bucket: THEME_PACK_BUCKET,
    source_theme_id: sourceThemeId,
    target_theme_id: targetThemeId,
    copied_count: copiedPaths.length,
    copied_paths: copiedPaths,
    completeness: packs[0]?.completeness || null,
  };
}

export const themeTools = [
  tool(
    'atax_theme_pack_guide',
    'Get the deterministic ATAX theme-pack specification (required/recommended node-body, icon sprite, UI surface, and font roles, exact folder structure, formats, and workflow). Optionally pass theme_id to inspect live completeness in Supabase Storage.',
    'atax:read',
    schema({
      theme_id: {
        type: 'string',
        minLength: 1,
        maxLength: 64,
        description: 'Optional theme ID to inspect live upload completeness in Supabase Storage',
      },
    }),
    themePackGuide
  ),
  tool(
    'atax_theme_packs_list',
    'List theme packs stored in the canonical Supabase Storage bucket (atax-theme-packs) along with asset URLs and completeness checklists.',
    'atax:read',
    schema({
      theme_id: {
        type: 'string',
        minLength: 1,
        maxLength: 64,
        description: 'Optional theme ID filter',
      },
    }),
    themePacksList
  ),
  tool(
    'atax_theme_pack_upsert',
    'Create or update an ATAX theme pack in the canonical Supabase Storage bucket (atax-theme-packs). Automatically creates the private bucket if missing, maps each asset to its deterministic theme-packs/<theme_id>/<mode>/<folder>/<filename> path, accepts SVG UTF-8, base64, or HTTPS source_url, and returns the remaining missing-asset checklist.',
    'atax:write',
    schema(
      {
        theme_id: {
          type: 'string',
          minLength: 1,
          maxLength: 64,
          description: 'Theme pack identifier (lowercase alphanumeric, hyphens, underscores)',
        },
        assets: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          description: 'Batch of theme assets to validate and store',
          items: {
            type: 'object',
            properties: {
              mode: { type: 'string', enum: ['light', 'dark'], description: 'Target color mode' },
              kind: {
                type: 'string',
                enum: ['node-body', 'icon', 'ui', 'font'],
                description: 'Asset category',
              },
              role: {
                type: 'string',
                minLength: 1,
                maxLength: 64,
                description: 'Canonical role name (call atax_theme_pack_guide for full list)',
              },
              extension: {
                type: 'string',
                minLength: 2,
                maxLength: 8,
                description: 'File extension (png, webp, jpg, jpeg, gif, svg for images; woff2, woff, ttf, otf for fonts)',
              },
              content_utf8: {
                type: 'string',
                minLength: 1,
                maxLength: 524288,
                description: 'Inline UTF-8 SVG markup (only when extension is svg)',
              },
              content_base64: {
                type: 'string',
                minLength: 1,
                maxLength: 1048576,
                description: 'Base64-encoded binary asset content',
              },
              source_url: {
                type: 'string',
                minLength: 10,
                maxLength: 2048,
                description: 'Public HTTPS URL for server-side download into Supabase Storage',
              },
              content_type: {
                type: 'string',
                minLength: 3,
                maxLength: 128,
                description: 'Optional MIME type override',
              },
              upsert: {
                type: 'boolean',
                description: 'Overwrite existing asset at the same canonical path (default true)',
              },
              allow_custom_role: {
                type: 'boolean',
                description: 'Allow a non-standard role name (default false)',
              },
            },
            required: ['mode', 'kind', 'role', 'extension'],
            additionalProperties: false,
          },
        },
      },
      ['theme_id', 'assets']
    ),
    themePackUpsert
  ),
  tool(
    'atax_theme_pack_delete',
    'Delete a single asset or an entire theme pack (requires confirm: true) from the canonical Supabase Storage bucket (atax-theme-packs).',
    'atax:write',
    schema(
      {
        theme_id: { type: 'string', minLength: 1, maxLength: 64, description: 'Theme pack identifier' },
        mode: { type: 'string', enum: ['light', 'dark'], description: 'Mode for single-asset deletion' },
        kind: {
          type: 'string',
          enum: ['node-body', 'icon', 'ui', 'font'],
          description: 'Kind for single-asset deletion',
        },
        role: { type: 'string', minLength: 1, maxLength: 64, description: 'Role for single-asset deletion' },
        extension: { type: 'string', minLength: 2, maxLength: 8, description: 'Extension for single-asset deletion' },
        confirm: { type: 'boolean', description: 'Required true when deleting an entire theme pack' },
      },
      ['theme_id']
    ),
    themePackDelete
  ),
  tool(
    'atax_theme_pack_asset_get',
    'Read an existing asset from the canonical Supabase Storage bucket (atax-theme-packs) so an agent can inspect or edit SVG/binary assets and re-submit updates.',
    'atax:read',
    schema(
      {
        theme_id: { type: 'string', minLength: 1, maxLength: 64, description: 'Theme pack identifier' },
        mode: { type: 'string', enum: ['light', 'dark'], description: 'Color mode' },
        kind: { type: 'string', enum: ['node-body', 'icon', 'ui', 'font'], description: 'Asset category' },
        role: { type: 'string', minLength: 1, maxLength: 64, description: 'Canonical role name' },
        extension: { type: 'string', minLength: 2, maxLength: 8, description: 'File extension' },
      },
      ['theme_id', 'mode', 'kind', 'role', 'extension']
    ),
    themePackAssetGet
  ),
  tool(
    'atax_theme_pack_clone',
    'Clone an existing theme pack (or a single mode) in Supabase Storage to a new target_theme_id so an agent can fork and customize an existing theme pack.',
    'atax:write',
    schema(
      {
        source_theme_id: { type: 'string', minLength: 1, maxLength: 64, description: 'Source theme pack ID' },
        target_theme_id: { type: 'string', minLength: 1, maxLength: 64, description: 'New target theme pack ID' },
        mode: { type: 'string', enum: ['light', 'dark'], description: 'Optional single mode to clone' },
      },
      ['source_theme_id', 'target_theme_id']
    ),
    themePackClone
  ),
];
