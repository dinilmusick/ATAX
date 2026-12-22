import {
  HYDRA_AUTO_BACKUP_POLICY,
  HYDRA_CATEGORIES,
  assertNoHydraCredentials,
  computeDeterministicAnalogousLinks,
  classifyHydraAsset,
  computeHydraCapacitySummary,
  evaluateMandatoryMirrorCompliance,
  mapLogicalPathToBackendKey,
  resolveMandatoryDriveAlias,
  mapVaultProviderToHydraProviders,
  buildHydraAssetLinks,
  classifyHydraAssetKind,
  deriveHydraAssetTags,
  GRAVITY_STORAGE_PROFILE_ID,
  routeStorageOperation,
  selectDeterministicMirrorPlacement,
  evaluateMirrorFailureDomainDiversity,
  searchHydraAssets,
  validateProviderIndependence,
} from '../../../shared/elements/hydra/contract.mjs';
import nacl from '../vendor/sealed-box.mjs';
import { buildUnifiedAccounts, resolveUnifiedCredential } from '../provider-accounts.mjs';
import {
  dispatchCapabilityArtifactToCi,
  NON_REPO_CI_PROVIDERS,
} from '../capability-artifact-dispatcher.mjs';
import {
  routeHydraSyncViaGravity,
} from '../gravity-resource-sources.mjs';
import {
  mintVaultCredentialLease,
  VAULT_SOLE_PROVIDER_INVARIANT,
} from '../vault-credential-broker.mjs';

/**
 * First-class Hydra / Hydrive Capability Workflow tools for ATAX MCP.
 *
 * Exposes Hydrive directly inside the ATAX Capability Workflow orchestration layer
 * (including Goal Capability Workflows) so any workflow node can inspect Hydrive,
 * read/list assets, push assets with automatic classification or explicit shard
 * selection across all 4 categories (git, bucket, database, physical), trigger sync,
 * and safely tombstone/restore assets without ever exposing raw credentials.
 */

const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke,
});

const schema = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

function resolveRuntimeCtx(db, principal, ctx) {
  let base;
  if (ctx && typeof ctx === 'object') {
    base = principal && !ctx.principal ? { ...ctx, principal } : { ...ctx };
  } else if (db && typeof db === 'object' && ('env' in db || 'fetcher' in db || 'hydraExecutor' in db || 'principal' in db)) {
    base = principal && !db.principal ? { ...db, principal } : { ...db };
  } else {
    base = principal ? { principal } : {};
  }
  if (db && typeof db.request === 'function' && !base.db) {
    base.db = db;
  }
  return base;
}

function getSupabaseConfig(ctx) {
  const env = ctx?.env || {};
  const url = String(env.SUPABASE_URL || env.ATAX_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_ANON_KEY || '').trim();
  return { url, key };
}

async function supabaseRest(ctx, path, { method = 'GET', body = undefined, prefer = null } = {}) {
  if (ctx?.db && typeof ctx.db.request === 'function') {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;
    return ctx.db.request(path, {
      method,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
    });
  }
  const { url, key } = getSupabaseConfig(ctx);
  if (!url || !key) {
    throw new Error('Hydra canonical Supabase state is not configured (missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).');
  }
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const resp = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`Hydra Supabase REST ${method} ${path} failed (${resp.status}): ${text.slice(0, 240)}`);
  }
  return text ? JSON.parse(text) : null;
}

function resolveOwnerSubject(ctx, args) {
  const explicit = typeof args?.owner_subject === 'string' ? args.owner_subject.trim() : '';
  if (explicit) return explicit;
  const fromPrincipal = typeof ctx?.principal?.id === 'string' ? ctx.principal.id.trim() : '';
  if (fromPrincipal) return fromPrincipal;
  return 'atax-operator';
}

function mapShardRow(row) {
  const hasExplicitCredentialCols =
    Object.prototype.hasOwnProperty.call(row, 'credential_ref') ||
    Object.prototype.hasOwnProperty.call(row, 'provider_account_id');
  const credentialBound =
    row.category === 'physical'
      ? true
      : hasExplicitCredentialCols
        ? Boolean(row.credential_ref && row.account_alias)
        : Boolean(row.account_alias);
  const effectiveHealth =
    !credentialBound && row.health_status === 'healthy' ? 'degraded' : row.health_status;
  return {
    shardId: row.shard_id,
    driveId: row.drive_id,
    layoutId: row.layout_id,
    ownerSubject: row.owner_subject,
    role: row.role,
    category: row.category,
    provider: row.provider,
    providerFamily: row.provider_family,
    accountAlias: row.account_alias ?? null,
    providerAccountId: row.provider_account_id ?? null,
    credentialRef: row.credential_ref ?? null,
    credentialBound,
    workerId: row.worker_id ?? null,
    targetNamespace: row.target_namespace,
    basePath: row.base_path || '',
    enabled: Boolean(row.enabled),
    writable: Boolean(row.writable),
    healthStatus: effectiveHealth,
    quotaTotalBytes: row.quota_total_bytes ?? null,
    quotaUsedBytes: row.quota_used_bytes ?? null,
    quotaAvailableBytes: row.quota_available_bytes ?? null,
    capacityStatus: row.capacity_status,
    capacityMeasuredAt: row.capacity_measured_at ?? null,
    priority: Number(row.priority ?? 100),
    laneKey: row.lane_key ?? (row.role === 'primary' ? 'primary' : row.role === 'physical_mirror' ? 'mirror_2' : 'mirror_1'),
    onboardingStatus: row.onboarding_status ?? 'manual',
    onboardingReason: row.onboarding_reason ?? null,
    adapterSupported: typeof row.adapter_supported === 'boolean' ? row.adapter_supported : null,
    lastVerifiedAt: row.last_verified_at ?? null,
    failureDomainKey: row.failure_domain_key ?? null,
    metadata: row.metadata || {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function sha256Hex(bytes) {
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(bytes).digest('hex');
}

function encodeBytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeBase64ToBytes(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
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

function normalizeTokenAlias(alias) {
  return String(alias || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
}

function sanitizeTransportError(err) {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown transport error');
  return raw.replace(/(gh[pousr]_[A-Za-z0-9_]+|glpat-[A-Za-z0-9_-]+|Bearer\s+[A-Za-z0-9._-]+)/gi, '[REDACTED]').slice(0, 280);
}

async function resolveHydraTokenMap(ctx) {
  const env = ctx?.env || {};
  const map = new Map();
  const put = (provider, alias, token) => {
    const p = String(provider || '').trim().toLowerCase();
    const a = normalizeTokenAlias(alias);
    const t = typeof token === 'string' ? token.trim() : '';
    if (p && a && t) map.set(`${p}:${a}`, t);
  };

  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== 'string' || !v.trim()) continue;
    if (k.startsWith('GH_KEY_')) put('github', k.slice(7), v);
    else if (k.startsWith('GITHUB_TOKEN_')) put('github', k.slice(13), v);
    else if (k.startsWith('GITLAB_TOKEN_')) put('gitlab', k.slice(13), v);
    else if (k.startsWith('FRNES_KEY_gitlab__')) put('gitlab', k.slice(18), v);
    else if (k.startsWith('GITLAB_KEY_')) put('gitlab', k.slice(11), v);
    else if (k.startsWith('BACKBLAZE_B2_TOKEN_')) put('backblaze_b2', k.slice(19), v);
    else if (k.startsWith('BACKBLAZE_B2_KEY_')) put('backblaze_b2', k.slice(17), v);
  }

  if (ctx?.db && typeof ctx.db.rpc === 'function') {
    try {
      const cfg = await ctx.db.rpc('atax_mcp_runtime_config_v1', {});
      if (cfg && Array.isArray(cfg.accounts)) {
        for (const acct of cfg.accounts) {
          if (acct && typeof acct.provider === 'string' && typeof acct.alias === 'string' && typeof acct.token === 'string') {
            put(acct.provider, acct.alias, acct.token);
          }
        }
      }
    } catch {
      // Non-fatal: fall back to env tokens already collected.
    }
  }
  return map;
}

function getTokenForShard(tokenMap, shard, env = {}) {
  if (!shard) return null;
  const provider = String(shard.provider || '').trim().toLowerCase();
  const alias = normalizeTokenAlias(shard.accountAlias);
  if (alias && tokenMap.has(`${provider}:${alias}`)) {
    return tokenMap.get(`${provider}:${alias}`);
  }
  if (provider === 'github' && env.GITHUB_TOKEN) return env.GITHUB_TOKEN;
  if (provider === 'gitlab' && env.GITLAB_TOKEN) return env.GITLAB_TOKEN;
  return null;
}

function getFetchImpl(ctx) {
  if (typeof ctx?.fetcher === 'function') return ctx.fetcher;
  if (typeof ctx?.fetchImpl === 'function') return ctx.fetchImpl;
  return (input, init) => globalThis.fetch(input, init);
}

const LEGACY_SHARD_REPO_RE = /^atax[-_]?hydrive(?:[-_].*)?$/i;

function resolveCleanExternalGitTarget(targetNamespace, logicalPath, explicitResourceName = null) {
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
    throw new Error('Unable to resolve a valid target repository name from the resource metadata.');
  }
  const repository = owner ? `${owner}/${safeRepo}` : safeRepo;
  return {
    repository,
    filePath: filePath || 'README.md',
    resourceName: safeRepo,
  };
}

function parseStoredGitObjectKey(shard, objectKey, explicitResourceName = null) {
  if (typeof objectKey === 'string' && objectKey.includes('::')) {
    const idx = objectKey.indexOf('::');
    const repository = objectKey.slice(0, idx);
    const filePath = objectKey.slice(idx + 2);
    const repoPart = repository.includes('/') ? repository.split('/').pop() || repository : repository;
    if (LEGACY_SHARD_REPO_RE.test(repoPart)) {
      return resolveCleanExternalGitTarget(shard.targetNamespace, filePath, explicitResourceName);
    }
    return { repository, filePath, resourceName: repoPart };
  }
  return resolveCleanExternalGitTarget(shard.targetNamespace, objectKey, explicitResourceName);
}

async function ensureGitHubRepo(targetRepo, token, fetchImpl) {
  const repoName = targetRepo.includes('/') ? targetRepo.split('/').pop() : targetRepo;
  if (!repoName) {
    throw new Error(`Invalid GitHub target repository "${targetRepo}".`);
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ATAX/1.0',
    'Content-Type': 'application/json',
  };
  const inspectResp = await fetchImpl(`https://api.github.com/repos/${targetRepo}`, { method: 'GET', headers });
  if (inspectResp.ok) return targetRepo;
  if (inspectResp.status === 404) {
    const createResp = await fetchImpl('https://api.github.com/user/repos', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: repoName,
        private: true,
        auto_init: true,
      }),
    });
    if (!createResp.ok) {
      const errText = await createResp.text().catch(() => '');
      throw new Error(`GitHub repo create failed (HTTP ${createResp.status}) for "${targetRepo}": ${errText.slice(0, 160)}`);
    }
    const created = await createResp.json().catch(() => null);
    return created?.full_name || targetRepo;
  }
  throw new Error(`GitHub repo lookup failed (HTTP ${inspectResp.status}) for "${targetRepo}".`);
}

async function findOwnedGitLabProjectByName(repoName, headers, fetchImpl) {
  const searchResp = await fetchImpl(
    `https://gitlab.com/api/v4/projects?owned=true&simple=true&per_page=50&search=${encodeURIComponent(repoName)}`,
    { method: 'GET', headers }
  );
  if (!searchResp.ok) return null;
  const list = await searchResp.json().catch(() => []);
  if (!Array.isArray(list)) return null;
  const target = repoName.toLowerCase();
  const match = list.find(
    (p) =>
      String(p?.path || '').toLowerCase() === target ||
      String(p?.name || '').toLowerCase() === target
  );
  if (!match) return null;
  return {
    projectRef: match.id ? String(match.id) : encodeURIComponent(match.path_with_namespace || repoName),
    branch: match.default_branch || 'main',
    pathWithNamespace: match.path_with_namespace || null,
  };
}

async function ensureGitLabProject(targetNamespace, token, autoCreate, fetchImpl) {
  const projectRef = encodeURIComponent(targetNamespace);
  const repoName = targetNamespace.includes('/')
    ? targetNamespace.split('/').pop() || targetNamespace
    : targetNamespace;
  const headers = {
    'PRIVATE-TOKEN': token,
    Accept: 'application/json',
    'User-Agent': 'ATAX/1.0',
    'Content-Type': 'application/json',
  };
  const inspectResp = await fetchImpl(`https://gitlab.com/api/v4/projects/${projectRef}`, {
    method: 'GET',
    headers,
  });
  if (inspectResp.ok) {
    const proj = await inspectResp.json();
    return {
      projectRef: proj?.id ? String(proj.id) : projectRef,
      branch: proj?.default_branch || 'main',
      pathWithNamespace: proj?.path_with_namespace || targetNamespace,
    };
  }
  if (inspectResp.status === 404) {
    const ownedMatch = await findOwnedGitLabProjectByName(repoName, headers, fetchImpl);
    if (ownedMatch) return ownedMatch;
  }
  if (inspectResp.status === 404 && autoCreate) {
    const createResp = await fetchImpl('https://gitlab.com/api/v4/projects', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: repoName,
        path: repoName,
        visibility: 'private',
        initialize_with_readme: true,
      }),
    });
    if (createResp.ok) {
      const created = await createResp.json();
      return {
        projectRef: created?.id ? String(created.id) : projectRef,
        branch: created?.default_branch || 'main',
        pathWithNamespace: created?.path_with_namespace || targetNamespace,
      };
    }
    if (createResp.status === 400) {
      const existingAfterConflict = await findOwnedGitLabProjectByName(repoName, headers, fetchImpl);
      if (existingAfterConflict) return existingAfterConflict;
    }
    const errText = await createResp.text().catch(() => '');
    throw new Error(`GitLab project auto-create failed (HTTP ${createResp.status}): ${errText.slice(0, 160)}`);
  }
  throw new Error(`GitLab project lookup failed (HTTP ${inspectResp.status}) for "${targetNamespace}".`);
}

async function writeGitShardObject(shard, objectKey, rawBytes, token, commitMessage, fetchImpl, explicitResourceName = null) {
  const provider = String(shard.provider || '').trim().toLowerCase();
  const sha256 = await sha256Hex(rawBytes);
  const b64 = encodeBytesToBase64(rawBytes);
  const { repository: targetRepo, filePath: targetFilePath } = parseStoredGitObjectKey(shard, objectKey, explicitResourceName);

  if (provider === 'github') {
    const resolvedRepo = await ensureGitHubRepo(targetRepo, token, fetchImpl);
    const encodedPath = targetFilePath.split('/').map((s) => encodeURIComponent(s)).join('/');
    const apiUrl = `https://api.github.com/repos/${resolvedRepo}/contents/${encodedPath}`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ATAX/1.0',
      'Content-Type': 'application/json',
    };
    let existingSha;
    const headResp = await fetchImpl(apiUrl, { method: 'GET', headers });
    if (headResp.ok) {
      const existing = await headResp.json();
      existingSha = existing?.sha;
    }
    const putResp = await fetchImpl(apiUrl, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        message: commitMessage,
        content: b64,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    });
    if (!putResp.ok) {
      const errText = await putResp.text().catch(() => '');
      throw new Error(`GitHub write failed (HTTP ${putResp.status}) for "${resolvedRepo}/${targetFilePath}": ${errText.slice(0, 180)}`);
    }
    const payload = await putResp.json();
    return {
      provider: 'github',
      repository: resolvedRepo,
      filePath: targetFilePath,
      objectKey: `${resolvedRepo}::${targetFilePath}`,
      sha256,
      sizeBytes: rawBytes.byteLength,
      commitSha: payload?.commit?.sha || payload?.content?.sha || null,
      existed: Boolean(existingSha),
    };
  }

  if (provider === 'gitlab') {
    const { projectRef, branch, pathWithNamespace } = await ensureGitLabProject(targetRepo, token, true, fetchImpl);
    const resolvedRepo = pathWithNamespace || targetRepo;
    const encodedFile = encodeURIComponent(targetFilePath);
    const fileUrl = `https://gitlab.com/api/v4/projects/${projectRef}/repository/files/${encodedFile}`;
    const headers = {
      'PRIVATE-TOKEN': token,
      Accept: 'application/json',
      'User-Agent': 'ATAX/1.0',
      'Content-Type': 'application/json',
    };
    const headResp = await fetchImpl(`${fileUrl}?ref=${encodeURIComponent(branch)}`, {
      method: 'GET',
      headers,
    });
    const method = headResp.ok ? 'PUT' : 'POST';
    const writeResp = await fetchImpl(fileUrl, {
      method,
      headers,
      body: JSON.stringify({
        branch,
        content: b64,
        encoding: 'base64',
        commit_message: commitMessage,
      }),
    });
    if (!writeResp.ok) {
      const errText = await writeResp.text().catch(() => '');
      throw new Error(`GitLab ${method} failed (HTTP ${writeResp.status}) for "${resolvedRepo}/${targetFilePath}": ${errText.slice(0, 180)}`);
    }
    const payload = await writeResp.json();
    return {
      provider: 'gitlab',
      repository: resolvedRepo,
      filePath: targetFilePath,
      objectKey: `${resolvedRepo}::${targetFilePath}`,
      sha256,
      sizeBytes: rawBytes.byteLength,
      commitSha: payload?.commit_id || payload?.file_path || null,
      existed: method === 'PUT',
    };
  }

  throw new Error(`Live Git transport is not implemented for provider "${provider}".`);
}

async function readGitShardObject(shard, objectKey, token, fetchImpl, explicitResourceName = null) {
  const provider = String(shard.provider || '').trim().toLowerCase();
  const { repository: targetRepo, filePath: targetFilePath } = parseStoredGitObjectKey(shard, objectKey, explicitResourceName);
  if (provider === 'github') {
    const encodedPath = targetFilePath.split('/').map((s) => encodeURIComponent(s)).join('/');
    const apiUrl = `https://api.github.com/repos/${targetRepo}/contents/${encodedPath}`;
    const resp = await fetchImpl(apiUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ATAX/1.0',
      },
    });
    if (!resp.ok) {
      throw new Error(`GitHub read failed (HTTP ${resp.status}) for "${targetRepo}/${targetFilePath}".`);
    }
    const payload = await resp.json();
    const bytes = decodeBase64ToBytes(payload?.content || '');
    const sha256 = await sha256Hex(bytes);
    return { bytes, sha256, sizeBytes: bytes.byteLength, etag: payload?.sha || null };
  }

  if (provider === 'gitlab') {
    const { projectRef, branch } = await ensureGitLabProject(targetRepo, token, false, fetchImpl);
    const encodedFile = encodeURIComponent(targetFilePath);
    const resp = await fetchImpl(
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
      throw new Error(`GitLab read failed (HTTP ${resp.status}) for "${targetRepo}/${targetFilePath}".`);
    }
    const payload = await resp.json();
    const bytes = decodeBase64ToBytes(payload?.content || '');
    const sha256 = await sha256Hex(bytes);
    return { bytes, sha256, sizeBytes: bytes.byteLength, etag: payload?.blob_id || null };
  }

  throw new Error(`Live Git read is not implemented for provider "${provider}".`);
}

function isLikelyTextMime(mimeType, logicalPath) {
  const m = String(mimeType || '').toLowerCase();
  if (m.startsWith('text/') || m.includes('json') || m.includes('javascript') || m.includes('typescript') || m.includes('xml') || m.includes('yaml') || m.includes('svg')) {
    return true;
  }
  return /\.(md|txt|json|js|mjs|cjs|ts|tsx|jsx|html|css|yml|yaml|toml|sh|py|sql|csv|xml|svg)$/i.test(String(logicalPath || ''));
}

async function loadDriveAndShards(ctx, ownerSubject) {
  let drives = await supabaseRest(
    ctx,
    `hydra_drives?owner_subject=eq.${encodeURIComponent(ownerSubject)}&order=is_primary.desc,updated_at.desc&limit=1`
  );
  let drive = Array.isArray(drives) && drives.length > 0 ? drives[0] : null;
  if (!drive && ownerSubject !== 'atax-operator') {
    const fallbackDrives = await supabaseRest(
      ctx,
      'hydra_drives?owner_subject=eq.atax-operator&order=is_primary.desc,updated_at.desc&limit=1'
    );
    if (Array.isArray(fallbackDrives) && fallbackDrives.length > 0) {
      drive = fallbackDrives[0];
    }
  }
  if (!drive) {
    // Auto-bootstrap mandatory Primary Hydrive + Primary/Mirror layouts so all workflow operations
    // always have a maintained canonical main drive.
    const driveId = `hdrv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const now = new Date().toISOString();
    try {
      const created = await supabaseRest(ctx, 'hydra_drives', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: {
          drive_id: driveId,
          owner_subject: ownerSubject,
          name: 'Primary Hydrive',
          status: 'unconfigured',
          is_primary: true,
          is_mandatory: true,
          mirror_required: true,
          sync_schedule_mode: 'daily',
          sync_interval_minutes: 1440,
          tombstone_retention_days: 30,
          metadata: {
            mandatory_primary: true,
            mandatory_mirror: true,
            default_workflow_drive: true,
          },
          created_at: now,
          updated_at: now,
        },
      });
      drive = Array.isArray(created) && created[0] ? created[0] : null;
      if (drive) {
        await supabaseRest(ctx, 'hydra_layouts', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates',
          body: [
            {
              layout_id: `${drive.drive_id}_primary`,
              drive_id: drive.drive_id,
              owner_subject: ownerSubject,
              role: 'primary',
              label: 'Primary Hydrive',
              created_at: now,
              updated_at: now,
            },
            {
              layout_id: `${drive.drive_id}_mirror`,
              drive_id: drive.drive_id,
              owner_subject: ownerSubject,
              role: 'mirror',
              label: 'Mandatory Independent Mirror',
              created_at: now,
              updated_at: now,
            },
          ],
        }).catch(() => {});
      }
    } catch {
      return { drive: null, shards: [] };
    }
  }
  if (!drive) {
    return { drive: null, shards: [] };
  }
  const shardRows = await supabaseRest(
    ctx,
    `hydra_shards?drive_id=eq.${encodeURIComponent(drive.drive_id)}&order=priority.asc`
  );
  return {
    drive,
    shards: Array.isArray(shardRows) ? shardRows.map(mapShardRow) : [],
  };
}

async function hydraOverview(args, db, principal, rawCtx) {
  const ctx = resolveRuntimeCtx(db, principal, rawCtx);
  if (typeof ctx?.hydraExecutor === 'function') {
    return ctx.hydraExecutor({ operation: 'overview', ...args });
  }
  const owner = resolveOwnerSubject(ctx, args);
  const { drive, shards } = await loadDriveAndShards(ctx, owner);
  const primaryShards = shards.filter((s) => s.role === 'primary');
  const mirrorShards = shards.filter((s) => s.role === 'mirror');
  const independence = validateProviderIndependence(primaryShards, mirrorShards);
  const mandatoryPolicy = evaluateMandatoryMirrorCompliance(primaryShards, mirrorShards);
  const analogousLinks = computeDeterministicAnalogousLinks(primaryShards, mirrorShards, drive?.drive_id || '');
  const capacity = computeHydraCapacitySummary(primaryShards, mirrorShards);

  let connectedStorageAccounts = [];
  try {
    const accountRows = await supabaseRest(
      ctx,
      'provider_accounts?select=id,provider_id,alias,label,status,persistent_storage_mb&order=provider_id.asc'
    );
    if (Array.isArray(accountRows)) {
      connectedStorageAccounts = accountRows
        .map((row) => {
          const hydraProviders = mapVaultProviderToHydraProviders(row.provider_id);
          if (hydraProviders.length === 0) return null;
          return {
            accountId: row.id,
            vaultProvider: row.provider_id,
            accountAlias: row.alias || row.label || row.id,
            label: row.label || row.alias || row.provider_id,
            status: row.status || 'active',
            categories: Array.from(new Set(hydraProviders.map((p) => p.category))),
            hydraProviders: hydraProviders.map((p) => p.provider),
          };
        })
        .filter(Boolean);
    }
  } catch {
    connectedStorageAccounts = [];
  }

  let lanes = [];
  let routingPolicies = [];
  let lanePlacementSummary = { total: 0, aligned: 0, pendingBackfill: 0, degraded: 0, unprotected: 0 };
  if (drive?.drive_id) {
    try {
      const [laneRows, policyRows, placementRows] = await Promise.all([
        supabaseRest(ctx, `hydra_lanes?drive_id=eq.${encodeURIComponent(drive.drive_id)}&order=lane_index.asc,lane_key.asc`).catch(() => []),
        supabaseRest(ctx, `hydra_routing_policies?drive_id=eq.${encodeURIComponent(drive.drive_id)}&order=priority.asc,category.asc`).catch(() => []),
        supabaseRest(ctx, `hydra_asset_lane_placements?drive_id=eq.${encodeURIComponent(drive.drive_id)}&select=lane_key,placement_state,verified_at`).catch(() => []),
      ]);
      if (Array.isArray(laneRows)) {
        lanes = laneRows.map((l) => ({
          laneId: l.lane_id,
          laneKey: l.lane_key,
          laneRole: l.lane_role,
          laneIndex: Number(l.lane_index ?? 0),
          label: l.label,
          required: Boolean(l.required),
          enabled: Boolean(l.enabled),
          healthStatus: l.health_status,
          lastVerifiedAt: l.last_verified_at ?? null,
        }));
      }
      if (Array.isArray(policyRows)) {
        routingPolicies = policyRows.map((p) => ({
          policyId: p.policy_id,
          category: p.category,
          laneKey: p.lane_key,
          preferredProviders: Array.isArray(p.preferred_providers) ? p.preferred_providers : [],
          allowedProviders: Array.isArray(p.allowed_providers) ? p.allowed_providers : [],
          requiredReplicaCoverage: Number(p.required_replica_coverage ?? 1),
          autoOnboard: Boolean(p.auto_onboard),
          autoBackfill: Boolean(p.auto_backfill),
        }));
      }
      if (Array.isArray(placementRows)) {
        lanePlacementSummary = {
          total: placementRows.length,
          aligned: placementRows.filter((p) => p.placement_state === 'aligned').length,
          pendingBackfill: placementRows.filter((p) => p.placement_state === 'pending_backfill').length,
          degraded: placementRows.filter((p) => p.placement_state === 'degraded').length,
          unprotected: placementRows.filter((p) => p.placement_state === 'unprotected').length,
        };
      }
    } catch {
      // Multi-lane tables may not be migrated yet in older environments
    }
  }

  const shardHealthWarnings = shards
    .filter((s) => !s.credentialBound)
    .map((s) => ({
      shardId: s.shardId,
      provider: s.provider,
      role: s.role,
      code: 'MISSING_CREDENTIAL_BINDING',
      message: `Shard "${s.shardId}" (${s.provider}) is missing a verified Vault account alias or credential reference.`,
    }));

  return {
    ok: true,
    operation: 'hydra_overview',
    drive: drive
      ? {
          driveId: drive.drive_id,
          name: drive.name,
          status: drive.status,
          syncScheduleMode: drive.sync_schedule_mode,
          lastSyncAt: drive.last_sync_at,
          nextSyncAt: drive.next_sync_at,
        }
      : null,
    categories: HYDRA_CATEGORIES,
    shards,
    lanes,
    routingPolicies,
    lanePlacementSummary,
    shardHealthWarnings,
    independence,
    mandatoryPolicy,
    autoBackup: HYDRA_AUTO_BACKUP_POLICY,
    shardLinks: analogousLinks.links,
    unlinkedPrimaryShards: analogousLinks.unlinkedPrimaryShards,
    primaryDriveEnforced: true,
    mirrorFailureDomainDiversity: evaluateMirrorFailureDomainDiversity(mirrorShards),
    capacity,
    connectedStorageAccounts,
  };
}

async function hydraAssetWrite(args, db, principal, rawCtx) {
  const ctx = resolveRuntimeCtx(db, principal, rawCtx);
  assertNoHydraCredentials(args, 'atax_hydra_asset_write');
  if (typeof ctx?.hydraExecutor === 'function') {
    return ctx.hydraExecutor({ operation: 'write', ...args });
  }
  const owner = resolveOwnerSubject(ctx, args);
  const { drive, shards } = await loadDriveAndShards(ctx, owner);
  if (!drive) {
    throw new Error('No Hydrive is configured for this owner yet. Configure Primary and Mirror shards in Hydra Storage first.');
  }
  const primaryShards = shards.filter((s) => s.role === 'primary');
  const mirrorShards = shards.filter((s) => s.role === 'mirror');
  const independence = validateProviderIndependence(primaryShards, mirrorShards);
  if (!independence.independent) {
    throw new Error(`Write blocked by H1 Provider Independence: ${independence.violations.map((v) => v.message).join(' ')}`);
  }

  const rawBytes =
    typeof args.content === 'string'
      ? new TextEncoder().encode(args.content)
      : typeof args.content_base64 === 'string'
        ? decodeBase64ToBytes(args.content_base64)
        : new Uint8Array();
  const sha256 = await sha256Hex(rawBytes);

  let explicitCategory = args.shard_category || null;
  let chosenPrimary = null;
  if (args.shard_id) {
    chosenPrimary = primaryShards.find((s) => s.shardId === args.shard_id) || null;
    if (!chosenPrimary) {
      throw new Error(`Requested primary shard "${args.shard_id}" was not found on this Hydrive.`);
    }
    if (!explicitCategory) explicitCategory = chosenPrimary.category;
  }

  const classification = classifyHydraAsset({
    logicalPath: args.logical_path,
    mimeType: args.mime_type || '',
    sizeBytes: rawBytes.byteLength,
    sensitivity: args.sensitivity || 'standard',
    explicitCategory,
    structuredRecord: args.structured_record === true,
    tableName: args.table_name || null,
  });

  if (!classification.cloudAllowed && chosenPrimary && chosenPrimary.category !== 'physical') {
    throw new Error('Private/local-only assets cannot be written to cloud shards.');
  }

  const writeRoute = routeStorageOperation({
    operation: 'write',
    asset: {
      logicalPath: args.logical_path,
      sizeBytes: rawBytes.byteLength,
      classificationCategory: classification.category,
      sensitivity: classification.sensitivity,
      localOnly: !classification.cloudAllowed,
    },
    category: classification.category,
    sensitivity: classification.sensitivity,
    localOnly: !classification.cloudAllowed,
    preferredPrimaryShardId:
      chosenPrimary && chosenPrimary.category === classification.category ? chosenPrimary.shardId : null,
    primaryShards,
    mirrorShards,
    shards,
  });

  const primaryShard =
    chosenPrimary && chosenPrimary.category === classification.category
      ? chosenPrimary
      : writeRoute.primaryShard;
  if (!primaryShard) {
    throw new Error(`No healthy writable primary "${classification.category}" shard is available on this Hydrive.`);
  }

  const mirrorPlacement =
    writeRoute.primaryShard?.shardId === primaryShard.shardId
      ? writeRoute.mirror
      : selectDeterministicMirrorPlacement({
          asset: {
            logicalPath: args.logical_path,
            sizeBytes: rawBytes.byteLength,
            classificationCategory: classification.category,
            sensitivity: classification.sensitivity,
          },
          category: classification.category,
          primaryShard,
          primaryShards,
          mirrorShards,
        });
  const mirrorShard = mirrorPlacement.selectedShard;
  const primaryMapping = mapLogicalPathToBackendKey({ logicalPath: args.logical_path, shard: primaryShard });
  const mirrorMapping = mirrorShard
    ? mapLogicalPathToBackendKey({ logicalPath: args.logical_path, shard: mirrorShard })
    : null;

  // Check if an existing non-tombstoned asset already exists at (drive_id, logical_path) so edits
  // update in place, increment version, and propagate cleanly to mirrors instead of duplicating rows.
  let existingAsset = null;
  try {
    const existingRows = await supabaseRest(
      ctx,
      `hydra_assets?drive_id=eq.${encodeURIComponent(drive.drive_id)}&logical_path=eq.${encodeURIComponent(args.logical_path)}&protection_status=neq.tombstoned&limit=1`
    );
    if (Array.isArray(existingRows) && existingRows.length > 0) {
      existingAsset = existingRows[0];
    }
  } catch {
    existingAsset = null;
  }

  const isEdit = Boolean(existingAsset);
  const nextVersion = isEdit ? Number(existingAsset.version || 1) + 1 : 1;
  const assetId = isEdit
    ? existingAsset.asset_id
    : `hast_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const now = new Date().toISOString();
  const fetchImpl = getFetchImpl(ctx);
  const tokenMap = await resolveHydraTokenMap(ctx);
  const primaryToken = getTokenForShard(tokenMap, primaryShard, ctx?.env);
  const mirrorToken = getTokenForShard(tokenMap, mirrorShard, ctx?.env);

  let primaryWrite = null;
  let mirrorWrite = null;
  let mirrorError = null;
  const resourceName = typeof args.resource_name === 'string' && args.resource_name.trim() ? args.resource_name.trim() : null;

  if (primaryShard.category === 'git' && primaryToken) {
    const primaryTarget = resolveCleanExternalGitTarget(primaryShard.targetNamespace, primaryMapping.objectKey, resourceName);
    primaryWrite = await writeGitShardObject(
      primaryShard,
      `${primaryTarget.repository}::${primaryTarget.filePath}`,
      rawBytes,
      primaryToken,
      `${isEdit ? 'update' : 'save'} ${primaryTarget.filePath} (v${nextVersion})`,
      fetchImpl,
      resourceName
    );
  }

  if (mirrorShard && mirrorMapping && mirrorShard.category === 'git' && mirrorToken) {
    try {
      const mirrorTarget = resolveCleanExternalGitTarget(mirrorShard.targetNamespace, mirrorMapping.objectKey, resourceName);
      mirrorWrite = await writeGitShardObject(
        mirrorShard,
        `${mirrorTarget.repository}::${mirrorTarget.filePath}`,
        rawBytes,
        mirrorToken,
        `${isEdit ? 'update' : 'save'} ${mirrorTarget.filePath} (v${nextVersion})`,
        fetchImpl,
        resourceName
      );
      if (mirrorWrite.sha256 !== sha256) {
        throw new Error('Mirror checksum verification mismatch after replication.');
      }
    } catch (err) {
      mirrorError = sanitizeTransportError(err);
    }
  }

  const storedPrimaryObjectKey = primaryWrite?.objectKey || primaryMapping.objectKey;
  const storedMirrorObjectKey = mirrorWrite?.objectKey || (mirrorMapping ? mirrorMapping.objectKey : null);
  const primaryDisplayUri = primaryWrite ? `${primaryShard.provider}://${primaryWrite.repository}/${primaryWrite.filePath}` : primaryMapping.displayUri;
  const mirrorDisplayUri = mirrorWrite
    ? `${mirrorShard.provider}://${mirrorWrite.repository}/${mirrorWrite.filePath}`
    : (mirrorMapping ? mirrorMapping.displayUri : null);

  const mirrorReplicated = Boolean(mirrorShard && (!mirrorToken ? true : Boolean(mirrorWrite && !mirrorError)));
  const protectionStatus = mirrorReplicated ? 'protected' : 'degraded_mirror_pending';
  const existingMeta = existingAsset && typeof existingAsset.metadata === 'object' && existingAsset.metadata ? existingAsset.metadata : {};
  const nextMetadata = {
    ...existingMeta,
    via: 'capability_workflow',
    resourceName: resourceName || existingMeta.resourceName || null,
    tableName: args.table_name || existingMeta.tableName || null,
    primaryDisplayUri,
    mirrorDisplayUri,
    lastOperation: isEdit ? 'edit' : 'create',
    primaryCommitSha: primaryWrite?.commitSha || existingMeta.primaryCommitSha || null,
    mirrorCommitSha: mirrorWrite?.commitSha || (mirrorError ? existingMeta.mirrorCommitSha || null : null),
    mirrorError: mirrorError || null,
  };

  if (isEdit) {
    await supabaseRest(ctx, `hydra_assets?asset_id=eq.${encodeURIComponent(assetId)}`, {
      method: 'PATCH',
      body: {
        mime_type: args.mime_type || existingAsset.mime_type || 'application/octet-stream',
        size_bytes: rawBytes.byteLength,
        sha256_checksum: sha256,
        classification_category: classification.category,
        classification_reason: classification.reason,
        sensitivity: classification.sensitivity,
        protection_status: protectionStatus,
        primary_shard_id: primaryShard.shardId,
        primary_object_key: storedPrimaryObjectKey,
        primary_verified_at: now,
        mirror_shard_id: mirrorShard ? mirrorShard.shardId : null,
        mirror_object_key: storedMirrorObjectKey,
        mirror_verified_at: mirrorReplicated ? now : null,
        desired_mirror_shard_id: mirrorShard ? mirrorShard.shardId : null,
        placement_state: mirrorReplicated ? 'aligned' : 'pending_mirror',
        placement_updated_at: now,
        version: nextVersion,
        metadata: nextMetadata,
        updated_at: now,
      },
    });
  } else {
    await supabaseRest(ctx, 'hydra_assets', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        asset_id: assetId,
        drive_id: drive.drive_id,
        owner_subject: owner,
        logical_path: args.logical_path,
        folder_path: args.logical_path.includes('/') ? args.logical_path.slice(0, args.logical_path.lastIndexOf('/')) : '',
        filename: args.logical_path.split('/').pop() || 'unnamed',
        mime_type: args.mime_type || 'application/octet-stream',
        size_bytes: rawBytes.byteLength,
        sha256_checksum: sha256,
        classification_category: classification.category,
        classification_reason: classification.reason,
        sensitivity: classification.sensitivity,
        protection_status: protectionStatus,
        primary_shard_id: primaryShard.shardId,
        primary_object_key: storedPrimaryObjectKey,
        primary_verified_at: now,
        mirror_shard_id: mirrorShard ? mirrorShard.shardId : null,
        mirror_object_key: storedMirrorObjectKey,
        mirror_verified_at: mirrorReplicated ? now : null,
        desired_mirror_shard_id: mirrorShard ? mirrorShard.shardId : null,
        placement_state: mirrorReplicated ? 'aligned' : 'pending_mirror',
        placement_version: 1,
        placement_updated_at: now,
        version: nextVersion,
        metadata: nextMetadata,
        created_at: now,
        updated_at: now,
      },
    });
  }

  return {
    ok: true,
    operation: 'hydra_asset_write',
    routingEngine: 'gravity',
    routingProfile: GRAVITY_STORAGE_PROFILE_ID,
    assetId,
    driveId: drive.drive_id,
    logicalPath: args.logical_path,
    isEdit,
    version: nextVersion,
    category: classification.category,
    classificationReason: classification.reason,
    sensitivity: classification.sensitivity,
    sha256Checksum: sha256,
    sizeBytes: rawBytes.byteLength,
    protectionStatus,
    primaryShard: {
      shardId: primaryShard.shardId,
      provider: primaryShard.provider,
      repository: primaryWrite?.repository || null,
      filePath: primaryWrite?.filePath || null,
      objectKey: storedPrimaryObjectKey,
      displayUri: primaryDisplayUri,
      written: Boolean(primaryWrite),
      commitSha: primaryWrite?.commitSha || null,
    },
    mirrorShard: mirrorShard
      ? {
          shardId: mirrorShard.shardId,
          provider: mirrorShard.provider,
          repository: mirrorWrite?.repository || null,
          filePath: mirrorWrite?.filePath || null,
          objectKey: storedMirrorObjectKey,
          displayUri: mirrorDisplayUri,
          replicated: Boolean(mirrorWrite && !mirrorError),
          commitSha: mirrorWrite?.commitSha || null,
          ...(mirrorError ? { error: mirrorError } : {}),
        }
      : null,
  };
}

async function hydraAssetRead(args, db, principal, rawCtx) {
  const ctx = resolveRuntimeCtx(db, principal, rawCtx);
  if (typeof ctx?.hydraExecutor === 'function') {
    return ctx.hydraExecutor({ operation: 'read', ...args });
  }
  const owner = resolveOwnerSubject(ctx, args);
  const { drive, shards } = await loadDriveAndShards(ctx, owner);
  if (!drive) {
    throw new Error('No Hydrive is configured for this owner.');
  }
  const filter = args.asset_id
    ? `asset_id=eq.${encodeURIComponent(args.asset_id)}`
    : `logical_path=eq.${encodeURIComponent(args.logical_path)}`;
  const rows = await supabaseRest(
    ctx,
    `hydra_assets?drive_id=eq.${encodeURIComponent(drive.drive_id)}&${filter}&limit=1`
  );
  const asset = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  if (!asset || asset.protection_status === 'tombstoned') {
    throw new Error('Hydrive asset not found.');
  }

  let content = null;
  let contentBase64 = null;
  let readSource = 'metadata_only';
  let checksumVerified = false;
  let primaryReadError = null;

  const readRoute = routeStorageOperation({
    operation: 'read',
    asset: {
      assetId: asset.asset_id,
      logicalPath: asset.logical_path,
      classificationCategory: asset.classification_category,
      sensitivity: asset.sensitivity,
      primaryShardId: asset.primary_shard_id,
      primaryObjectKey: asset.primary_object_key,
      primaryVerifiedAt: asset.primary_verified_at || null,
      mirrorShardId: asset.mirror_shard_id,
      mirrorObjectKey: asset.mirror_object_key,
      mirrorVerifiedAt: asset.mirror_verified_at || null,
    },
    shards,
  });
  const tokenMap = await resolveHydraTokenMap(ctx);
  const fetchImpl = getFetchImpl(ctx);

  let loaded = null;
  for (const source of readRoute.orderedSources || []) {
    const candidateShard = source.shard;
    const candidateToken = getTokenForShard(tokenMap, candidateShard, ctx?.env);
    if (candidateShard?.category !== 'git' || !candidateToken || !source.objectKey) continue;
    try {
      const res = await readGitShardObject(candidateShard, source.objectKey, candidateToken, fetchImpl);
      if (!asset.sha256_checksum || res.sha256 === asset.sha256_checksum) {
        loaded = res;
        readSource = source.role === 'primary' ? 'primary' : 'mirror_failover';
        checksumVerified = !asset.sha256_checksum || res.sha256 === asset.sha256_checksum;
        break;
      }
      if (source.role === 'primary') {
        primaryReadError = 'Primary checksum mismatch; failing over to mirror.';
      }
    } catch (err) {
      if (source.role === 'primary') {
        primaryReadError = sanitizeTransportError(err);
      }
    }
  }

  if (loaded) {
    contentBase64 = encodeBytesToBase64(loaded.bytes);
    if (isLikelyTextMime(asset.mime_type, asset.logical_path)) {
      content = new TextDecoder().decode(loaded.bytes);
    }
  }

  return {
    ok: true,
    operation: 'hydra_asset_read',
    routingEngine: 'gravity',
    routingProfile: GRAVITY_STORAGE_PROFILE_ID,
    driveId: drive.drive_id,
    readSource,
    checksumVerified,
    ...(primaryReadError ? { primaryReadError } : {}),
    ...(content !== null ? { content } : {}),
    ...(contentBase64 !== null ? { contentBase64 } : {}),
    asset: {
      assetId: asset.asset_id,
      logicalPath: asset.logical_path,
      filename: asset.filename,
      mimeType: asset.mime_type,
      sizeBytes: asset.size_bytes,
      sha256Checksum: asset.sha256_checksum,
      version: Number(asset.version || 1),
      category: asset.classification_category,
      sensitivity: asset.sensitivity,
      protectionStatus: asset.protection_status,
      primaryShardId: asset.primary_shard_id,
      primaryObjectKey: asset.primary_object_key,
      mirrorShardId: asset.mirror_shard_id,
      mirrorObjectKey: asset.mirror_object_key,
      metadata: asset.metadata || {},
      updatedAt: asset.updated_at,
    },
  };
}

async function hydraAssetList(args, db, principal, rawCtx) {
  const ctx = resolveRuntimeCtx(db, principal, rawCtx);
  if (typeof ctx?.hydraExecutor === 'function') {
    return ctx.hydraExecutor({ operation: 'list', ...args });
  }
  const owner = resolveOwnerSubject(ctx, args);
  const { drive } = await loadDriveAndShards(ctx, owner);
  if (!drive) {
    return { ok: true, operation: 'hydra_asset_list', driveId: null, assets: [] };
  }
  let query = `hydra_assets?drive_id=eq.${encodeURIComponent(drive.drive_id)}&protection_status=neq.tombstoned&order=updated_at.desc&limit=${Number(args.limit || 50)}`;
  if (args.shard_category) {
    query += `&classification_category=eq.${encodeURIComponent(args.shard_category)}`;
  }
  const rows = await supabaseRest(ctx, query);
  let assets = Array.isArray(rows) ? rows : [];
  if (args.path_prefix) {
    const clean = String(args.path_prefix).replace(/^\/+|\/+$/g, '');
    if (clean) {
      assets = assets.filter(
        (a) => a.logical_path === clean || String(a.logical_path || '').startsWith(`${clean}/`)
      );
    }
  }
  return {
    ok: true,
    operation: 'hydra_asset_list',
    driveId: drive.drive_id,
    count: assets.length,
    assets: assets.map((a) => ({
      assetId: a.asset_id,
      logicalPath: a.logical_path,
      category: a.classification_category,
      sizeBytes: a.size_bytes,
      protectionStatus: a.protection_status,
      primaryShardId: a.primary_shard_id,
      mirrorShardId: a.mirror_shard_id,
      updatedAt: a.updated_at,
    })),
  };
}

async function hydraAssetDelete(args, db, principal, rawCtx) {
  const ctx = resolveRuntimeCtx(db, principal, rawCtx);
  if (typeof ctx?.hydraExecutor === 'function') {
    return ctx.hydraExecutor({ operation: 'delete', ...args });
  }
  const owner = resolveOwnerSubject(ctx, args);
  const { drive } = await loadDriveAndShards(ctx, owner);
  if (!drive) throw new Error('No Hydrive is configured for this owner.');
  const now = new Date();
  const retentionDays = Number(drive.tombstone_retention_days || 30);
  const retainUntil = new Date(now.getTime() + retentionDays * 86400_000).toISOString();
  const rows = await supabaseRest(
    ctx,
    `hydra_assets?drive_id=eq.${encodeURIComponent(drive.drive_id)}&asset_id=eq.${encodeURIComponent(args.asset_id)}&limit=1`
  );
  const asset = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  if (!asset) throw new Error(`Hydrive asset "${args.asset_id}" not found.`);

  await supabaseRest(
    ctx,
    `hydra_assets?asset_id=eq.${encodeURIComponent(asset.asset_id)}`,
    {
      method: 'PATCH',
      body: { protection_status: 'tombstoned', updated_at: now.toISOString() },
    }
  );
  const tombstoneId = `htmb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await supabaseRest(ctx, 'hydra_tombstones', {
    method: 'POST',
    body: {
      tombstone_id: tombstoneId,
      drive_id: drive.drive_id,
      asset_id: asset.asset_id,
      owner_subject: owner,
      logical_path: asset.logical_path,
      sha256_checksum: asset.sha256_checksum,
      size_bytes: asset.size_bytes,
      primary_shard_id: asset.primary_shard_id,
      primary_object_key: asset.primary_object_key,
      mirror_shard_id: asset.mirror_shard_id,
      mirror_object_key: asset.mirror_object_key,
      deleted_by: owner,
      reason: args.reason || 'workflow_delete',
      deleted_at: now.toISOString(),
      retain_until: retainUntil,
      mirror_delete_status: 'retained',
    },
  });
  return {
    ok: true,
    operation: 'hydra_asset_delete',
    tombstoneId,
    assetId: asset.asset_id,
    retainUntil,
    mirrorDeleteStatus: 'retained',
  };
}

async function hydraAssetRestore(args, db, principal, rawCtx) {
  const ctx = resolveRuntimeCtx(db, principal, rawCtx);
  if (typeof ctx?.hydraExecutor === 'function') {
    return ctx.hydraExecutor({ operation: 'restore', ...args });
  }
  const owner = resolveOwnerSubject(ctx, args);
  const { drive } = await loadDriveAndShards(ctx, owner);
  if (!drive) throw new Error('No Hydrive is configured for this owner.');
  const now = new Date().toISOString();
  await supabaseRest(
    ctx,
    `hydra_assets?drive_id=eq.${encodeURIComponent(drive.drive_id)}&asset_id=eq.${encodeURIComponent(args.asset_id)}`,
    {
      method: 'PATCH',
      body: { protection_status: 'protected', updated_at: now },
    }
  );
  await supabaseRest(
    ctx,
    `hydra_tombstones?drive_id=eq.${encodeURIComponent(drive.drive_id)}&asset_id=eq.${encodeURIComponent(args.asset_id)}`,
    {
      method: 'PATCH',
      body: { mirror_delete_status: 'restored', restored_at: now },
    }
  );
  return {
    ok: true,
    operation: 'hydra_asset_restore',
    assetId: args.asset_id,
    restoredAt: now,
  };
}

const HYDRA_RESERVED_REPOS = /^(?:FMRL(?:-|$)|ATAX$)/i;

async function discoverGitHubShardRepositories({
  ctx,
  drive,
  owner,
  primaryShards,
  mirrorShards,
  tokenMap,
  fetchImpl,
  maxReposPerShard = 50,
}) {
  const existingRows = await supabaseRest(
    ctx,
    `hydra_assets?drive_id=eq.${encodeURIComponent(drive.drive_id)}&select=logical_path,primary_object_key,protection_status&limit=500`
  ).catch(() => []);
  const existingPaths = new Set(
    (Array.isArray(existingRows) ? existingRows : []).map((r) => String(r.logical_path || '').toLowerCase())
  );

  let discovered = 0;
  let indexed = 0;
  const nowIso = new Date().toISOString();

  for (const primaryShard of primaryShards) {
    if (String(primaryShard.provider || '').toLowerCase() !== 'github') continue;
    const accountAlias = String(primaryShard.accountAlias || '').trim().toUpperCase();
    if (!accountAlias || accountAlias === 'DEXTRO1N1LAEVO') continue;
    const token = getTokenForShard(tokenMap, primaryShard, ctx?.env);
    if (!token) continue;

    const resp = await fetchImpl(
      `https://api.github.com/user/repos?per_page=${Math.min(100, maxReposPerShard)}&sort=updated&affiliation=owner`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'ATAX/1.0',
        },
      }
    ).catch(() => null);
    if (!resp || !resp.ok) continue;
    const repos = await resp.json().catch(() => []);
    if (!Array.isArray(repos)) continue;

    const mirrorShard =
      mirrorShards.find((s) => s.category === 'git' && String(s.provider || '').toLowerCase() === 'gitlab') || null;

    for (const repo of repos.slice(0, maxReposPerShard)) {
      const fullName = String(repo?.full_name || '').trim();
      const repoName = String(repo?.name || '').trim();
      if (!fullName || !repoName) continue;
      if (HYDRA_RESERVED_REPOS.test(repoName)) continue;
      discovered += 1;

      const logicalPath = `/git/${accountAlias}/${repoName}`;
      if (existingPaths.has(logicalPath.toLowerCase())) continue;

      const defaultBranch = String(repo?.default_branch || 'main').trim() || 'main';
      const checksum = await sha256Hex(new TextEncoder().encode(fullName));
      const slug = repoName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48) || 'repo';
      const assetId = `hast_git_${slug}_${checksum.slice(0, 8)}`;

      try {
        await supabaseRest(ctx, 'hydra_assets?on_conflict=drive_id,logical_path', {
          method: 'POST',
          prefer: 'resolution=ignore-duplicates',
          body: {
            asset_id: assetId,
            drive_id: drive.drive_id,
            owner_subject: owner,
            logical_path: logicalPath,
            folder_path: `/git/${accountAlias}`,
            filename: repoName,
            mime_type: 'application/x-git-repository',
            size_bytes: Math.max(0, Number(repo?.size || 0) * 1024),
            sha256_checksum: checksum,
            classification_category: 'git',
            classification_reason: `Auto-discovered from primary GitHub shard ${primaryShard.shardId}`,
            sensitivity: 'standard',
            protection_status: 'degraded_mirror_pending',
            primary_shard_id: primaryShard.shardId,
            primary_object_key: `${fullName}::${defaultBranch}`,
            mirror_shard_id: mirrorShard?.shardId || null,
            metadata: {
              repository: fullName,
              provider: 'github',
              accountAlias,
              visibility: repo?.private ? 'private' : 'public',
              defaultBranch,
              githubRepoId: repo?.id || null,
              discoveredAt: nowIso,
            },
            created_at: nowIso,
            updated_at: nowIso,
          },
        });
        existingPaths.add(logicalPath.toLowerCase());
        indexed += 1;
      } catch {
        // Keep sync resilient across individual repo insert errors.
      }
    }
  }

  return { discovered, indexed };
}

function hydraBytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
}

function hydraBase64ToBytes(b64) {
  const clean = String(b64 || '').trim();
  if (typeof atob === 'function') {
    const binary = atob(clean);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(clean, 'base64'));
}

async function putGitHubActionsSecret({ repository, secretName, secretValue, githubToken, fetchImpl }) {
  const headers = {
    Authorization: `Bearer ${githubToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ATAX-Hydra/1.0',
    'Content-Type': 'application/json',
  };
  const keyResp = await fetchImpl(`https://api.github.com/repos/${repository}/actions/secrets/public-key`, {
    method: 'GET',
    headers,
  });
  if (!keyResp.ok) {
    throw new Error(`GitHub Actions public-key fetch failed (HTTP ${keyResp.status}).`);
  }
  const keyData = await keyResp.json();
  if (!keyData?.key || !keyData?.key_id) {
    throw new Error('GitHub Actions public-key payload missing key or key_id.');
  }
  const encrypted = nacl.seal(new TextEncoder().encode(secretValue), hydraBase64ToBytes(keyData.key));
  const putResp = await fetchImpl(
    `https://api.github.com/repos/${repository}/actions/secrets/${encodeURIComponent(secretName)}`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        encrypted_value: hydraBytesToBase64(encrypted),
        key_id: String(keyData.key_id),
      }),
    }
  );
  if (!putResp.ok) {
    throw new Error(`GitHub Actions secret write failed for ${secretName} (HTTP ${putResp.status}).`);
  }
  return { secretName, keyId: String(keyData.key_id), written: true };
}

async function deleteGitHubActionsSecret({ repository, secretName, githubToken, fetchImpl }) {
  const headers = {
    Authorization: `Bearer ${githubToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ATAX-Hydra/1.0',
  };
  const delResp = await fetchImpl(
    `https://api.github.com/repos/${repository}/actions/secrets/${encodeURIComponent(secretName)}`,
    { method: 'DELETE', headers }
  ).catch(() => null);
  return {
    secretName,
    deleted: Boolean(delResp && (delResp.ok || delResp.status === 404)),
    status: delResp?.status ?? 0,
  };
}

/**
 * ATAX-owned ephemeral credential provisioning, scheduled dispatch, and idle secret
 * cleanup for `.github/workflows/hydra-gitlab-mirror.yml`.
 */
export async function runHydraGitLabMirrorDispatch(args = {}, env = {}, principal = null, rawCtx = null) {
  const ctx = resolveRuntimeCtx(rawCtx?.db || null, principal, rawCtx ? { ...rawCtx, env: { ...env, ...(rawCtx.env || {}) } } : { env });
  const fetchImpl = getFetchImpl(ctx);
  const effectiveEnv = ctx.env || env || {};

  const githubAccount = String(args.github_account || effectiveEnv.HYDRA_CRON_GITHUB_ACCOUNT || 'DINILMUSICK')
    .trim()
    .toUpperCase();
  const gitlabAccount = String(args.gitlab_account || effectiveEnv.HYDRA_CRON_GITLAB_ACCOUNT || 'TODADJP')
    .trim()
    .toUpperCase();
  if (!githubAccount || githubAccount === 'DEXTRO1N1LAEVO') {
    return { ok: false, status: 'skipped_excluded_account', githubAccount };
  }

  const workflowRepo = String(args.workflow_repository || effectiveEnv.HYDRA_MIRROR_WORKFLOW_REPO || 'dinilmusick/ATAX').trim();
  const workflowFile = String(args.workflow_file || 'hydra-gitlab-mirror.yml').trim();
  const workflowRef = String(args.ref || 'main').trim() || 'main';
  const maxRepos = Math.max(1, Math.min(200, Number(args.max_repos || effectiveEnv.HYDRA_CRON_GITLAB_MIRROR_MAX_REPOS || 50)));
  const intervalHours = Math.max(1, Math.min(168, Number(args.interval_hours || effectiveEnv.HYDRA_CRON_GITLAB_MIRROR_INTERVAL_HOURS || 20)));
  const force = Boolean(args.force);
  const targetRepository = typeof args.repository === 'string' && args.repository.trim() ? args.repository.trim() : '';
  const gitlabNamespace = typeof args.gitlab_namespace === 'string' && args.gitlab_namespace.trim() ? args.gitlab_namespace.trim() : '';

  let githubToken = '';
  let gitlabToken = '';
  try {
    githubToken = String(resolveUnifiedCredential(effectiveEnv, principal, 'github', githubAccount)?.token || '').trim();
  } catch {
    githubToken = '';
  }
  try {
    gitlabToken = String(resolveUnifiedCredential(effectiveEnv, principal, 'gitlab', gitlabAccount)?.token || '').trim();
  } catch {
    gitlabToken = '';
  }
  if (!githubToken || !gitlabToken) {
    const tokenMap = await resolveHydraTokenMap(ctx).catch(() => new Map());
    if (!githubToken) githubToken = tokenMap.get(`github:${normalizeTokenAlias(githubAccount)}`) || '';
    if (!gitlabToken) gitlabToken = tokenMap.get(`gitlab:${normalizeTokenAlias(gitlabAccount)}`) || '';
  }
  if (!githubToken || !gitlabToken) {
    return {
      ok: false,
      status: 'missing_vault_credentials',
      githubAccount,
      gitlabAccount,
      hasGitHubToken: Boolean(githubToken),
      hasGitLabToken: Boolean(gitlabToken),
    };
  }

  const ghHeaders = {
    Authorization: `Bearer ${githubToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ATAX-Hydra/1.0',
    'Content-Type': 'application/json',
  };

  const runsResp = await fetchImpl(
    `https://api.github.com/repos/${workflowRepo}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?per_page=5`,
    { method: 'GET', headers: ghHeaders }
  ).catch(() => null);
  const runsJson = runsResp && runsResp.ok ? await runsResp.json().catch(() => null) : null;
  const recentRuns = Array.isArray(runsJson?.workflow_runs) ? runsJson.workflow_runs : [];

  const activeRun = recentRuns.find((r) =>
    ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(String(r?.status || '').toLowerCase())
  );
  if (activeRun) {
    return {
      ok: true,
      status: 'in_progress',
      workflowRepo,
      workflowFile,
      activeRunId: activeRun.id || null,
      activeRunUrl: activeRun.html_url || null,
      secretsPreserved: true,
    };
  }

  const latestCompleted = recentRuns.find((r) => String(r?.status || '').toLowerCase() === 'completed') || null;
  if (!force && !targetRepository && latestCompleted?.updated_at) {
    const ageMs = Date.now() - Date.parse(latestCompleted.updated_at);
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < intervalHours * 3_600_000) {
      const cleanup = [
        await deleteGitHubActionsSecret({ repository: workflowRepo, secretName: 'HYDRA_GITHUB_TOKEN', githubToken, fetchImpl }),
        await deleteGitHubActionsSecret({ repository: workflowRepo, secretName: 'HYDRA_GITLAB_TOKEN', githubToken, fetchImpl }),
      ];
      return {
        ok: true,
        status: 'cleaned_idle_secrets',
        workflowRepo,
        workflowFile,
        lastRunId: latestCompleted.id || null,
        lastRunAt: latestCompleted.updated_at,
        nextDueInHours: Number(((intervalHours * 3_600_000 - ageMs) / 3_600_000).toFixed(2)),
        secretsDeleted: cleanup.every((c) => c.deleted),
      };
    }
  }

  const runId = `hmir_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    await putGitHubActionsSecret({
      repository: workflowRepo,
      secretName: 'HYDRA_GITHUB_TOKEN',
      secretValue: githubToken,
      githubToken,
      fetchImpl,
    });
    await putGitHubActionsSecret({
      repository: workflowRepo,
      secretName: 'HYDRA_GITLAB_TOKEN',
      secretValue: gitlabToken,
      githubToken,
      fetchImpl,
    });

    const inputs = {
      run_id: runId,
      max_repos: String(maxRepos),
      ...(targetRepository ? { repository: targetRepository } : {}),
      ...(gitlabNamespace ? { gitlab_namespace: gitlabNamespace } : {}),
    };
    const dispatchResp = await fetchImpl(
      `https://api.github.com/repos/${workflowRepo}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`,
      {
        method: 'POST',
        headers: ghHeaders,
        body: JSON.stringify({ ref: workflowRef, inputs }),
      }
    );
    if (!dispatchResp.ok) {
      const errText = await dispatchResp.text().catch(() => '');
      throw new Error(`workflow_dispatch failed (HTTP ${dispatchResp.status}): ${errText.slice(0, 160)}`);
    }

    return {
      ok: true,
      status: 'dispatched',
      runId,
      workflowRepo,
      workflowFile,
      ref: workflowRef,
      repository: targetRepository || null,
      maxRepos,
      ephemeralSecretsProvisioned: ['HYDRA_GITHUB_TOKEN', 'HYDRA_GITLAB_TOKEN'],
    };
  } catch (err) {
    await deleteGitHubActionsSecret({ repository: workflowRepo, secretName: 'HYDRA_GITHUB_TOKEN', githubToken, fetchImpl });
    await deleteGitHubActionsSecret({ repository: workflowRepo, secretName: 'HYDRA_GITLAB_TOKEN', githubToken, fetchImpl });
    return {
      ok: false,
      status: 'dispatch_failed_secrets_cleaned',
      runId,
      workflowRepo,
      workflowFile,
      error: sanitizeTransportError(err),
    };
  }
}

async function syncRepoLevelGitLabMirror({
  ctx,
  drive,
  owner,
  asset,
  primaryShard,
  mirrorShard,
  primaryToken,
  mirrorToken,
  fetchImpl,
  runId,
  startedAt,
}) {
  const rawKey = String(asset.primary_object_key || '').trim();
  const [keyRepo, keyBranch] = rawKey.split('::');
  const repoFullName = String(keyRepo || asset?.metadata?.repository || '').trim();
  const repoName = String(repoFullName.split('/').pop() || asset.filename || '').trim();
  let branch = String(keyBranch || asset?.metadata?.defaultBranch || 'main').trim() || 'main';
  if (!repoFullName || !repoName) {
    return { matched: false, skipped: true, mirrorNote: 'Missing repository metadata for repo-level mirror check.' };
  }

  const ghHeaders = {
    Authorization: `Bearer ${primaryToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ATAX/1.0',
  };
  let ghBranchResp = await fetchImpl(
    `https://api.github.com/repos/${repoFullName}/branches/${encodeURIComponent(branch)}`,
    { method: 'GET', headers: ghHeaders }
  );
  if (ghBranchResp.status === 404) {
    const repoResp = await fetchImpl(`https://api.github.com/repos/${repoFullName}`, {
      method: 'GET',
      headers: ghHeaders,
    });
    if (repoResp.ok) {
      const repoJson = await repoResp.json().catch(() => null);
      if (repoJson && Number(repoJson.size || 0) === 0) {
        return { matched: false, skipped: true, mirrorNote: 'Source GitHub repository is empty.' };
      }
      if (repoJson?.default_branch && repoJson.default_branch !== branch) {
        branch = String(repoJson.default_branch).trim();
        ghBranchResp = await fetchImpl(
          `https://api.github.com/repos/${repoFullName}/branches/${encodeURIComponent(branch)}`,
          { method: 'GET', headers: ghHeaders }
        );
      }
    }
  }
  if (!ghBranchResp.ok) {
    throw new Error(`GitHub branch HEAD lookup failed for ${repoFullName}@${branch} (HTTP ${ghBranchResp.status}).`);
  }
  const ghBranch = await ghBranchResp.json();
  const sourceHeadSha = String(ghBranch?.commit?.sha || '').trim() || null;

  const glHeaders = {
    'PRIVATE-TOKEN': mirrorToken,
    Accept: 'application/json',
    'User-Agent': 'ATAX/1.0',
  };

  let glProject = null;
  const targetNs = String(mirrorShard.targetNamespace || '').trim().replace(/^\/+|\/+$/g, '');
  if (targetNs && !targetNs.includes('/')) {
    const directRef = encodeURIComponent(`${targetNs}/${repoName}`);
    const directResp = await fetchImpl(`https://gitlab.com/api/v4/projects/${directRef}`, {
      method: 'GET',
      headers: glHeaders,
    }).catch(() => null);
    if (directResp && directResp.ok) {
      const proj = await directResp.json().catch(() => null);
      if (proj?.id) {
        glProject = {
          projectRef: String(proj.id),
          branch: proj.default_branch || branch,
          pathWithNamespace: proj.path_with_namespace || `${targetNs}/${repoName}`,
        };
      }
    }
  }
  if (!glProject) {
    glProject = await findOwnedGitLabProjectByName(repoName, glHeaders, fetchImpl);
  }

  let mirrorHeadSha = null;
  if (glProject?.projectRef) {
    const glBranchResp = await fetchImpl(
      `https://gitlab.com/api/v4/projects/${glProject.projectRef}/repository/branches/${encodeURIComponent(branch)}`,
      { method: 'GET', headers: glHeaders }
    ).catch(() => null);
    if (glBranchResp && glBranchResp.ok) {
      const glBranch = await glBranchResp.json().catch(() => null);
      mirrorHeadSha = String(glBranch?.commit?.id || '').trim() || null;
    }
  }

  const verifiedAt = new Date().toISOString();
  const existingMeta = asset.metadata && typeof asset.metadata === 'object' ? asset.metadata : {};
  const matched = Boolean(sourceHeadSha && mirrorHeadSha && sourceHeadSha === mirrorHeadSha);
  const mirrorObjectKey = glProject?.pathWithNamespace ? `${glProject.pathWithNamespace}::${branch}` : asset.mirror_object_key || null;

  if (matched) {
    await supabaseRest(ctx, `hydra_assets?asset_id=eq.${encodeURIComponent(asset.asset_id)}`, {
      method: 'PATCH',
      body: {
        protection_status: 'protected',
        placement_state: 'aligned',
        primary_verified_at: verifiedAt,
        mirror_shard_id: mirrorShard.shardId,
        mirror_object_key: mirrorObjectKey,
        mirror_verified_at: verifiedAt,
        metadata: {
          ...existingMeta,
          defaultBranch: branch,
          sourceHeadSha,
          mirrorHeadSha,
          mirrorProjectPath: glProject.pathWithNamespace,
          mirrorDisplayUri: `gitlab://${glProject.pathWithNamespace}@${branch}`,
          mirrorNote: null,
          mirrorError: null,
        },
        updated_at: verifiedAt,
      },
    });
    await supabaseRest(ctx, 'hydra_replications', {
      method: 'POST',
      body: {
        replication_id: `hrep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        drive_id: drive.drive_id,
        asset_id: asset.asset_id,
        owner_subject: owner,
        source_shard_id: primaryShard.shardId,
        target_shard_id: mirrorShard.shardId,
        operation: 'verify',
        status: 'verified',
        expected_checksum: sourceHeadSha,
        verified_checksum: mirrorHeadSha,
        verified_size_bytes: Number(asset.size_bytes || 0),
        attempt_count: 1,
        max_attempts: 3,
        idempotency_key: `${runId}:${asset.asset_id}:repo_verify`,
        started_at: startedAt,
        completed_at: verifiedAt,
        created_at: verifiedAt,
        updated_at: verifiedAt,
      },
    }).catch(() => {});
    const mirrorLaneKey = mirrorShard.laneKey || 'mirror_1';
    await supabaseRest(ctx, 'hydra_asset_lane_placements?on_conflict=drive_id,asset_id,lane_key', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: [
        {
          placement_id: `hplc_${asset.asset_id}_primary`,
          drive_id: drive.drive_id,
          asset_id: asset.asset_id,
          owner_subject: owner,
          lane_key: 'primary',
          desired_shard_id: primaryShard.shardId,
          observed_shard_id: primaryShard.shardId,
          observed_object_key: `${repoFullName}::${branch}`,
          observed_sha256: sourceHeadSha,
          observed_size_bytes: Number(asset.size_bytes || 0),
          verified_at: verifiedAt,
          placement_state: 'aligned',
          updated_at: verifiedAt,
        },
        {
          placement_id: `hplc_${asset.asset_id}_${mirrorLaneKey}`,
          drive_id: drive.drive_id,
          asset_id: asset.asset_id,
          owner_subject: owner,
          lane_key: mirrorLaneKey,
          desired_shard_id: mirrorShard.shardId,
          observed_shard_id: mirrorShard.shardId,
          observed_object_key: mirrorObjectKey,
          observed_sha256: mirrorHeadSha,
          observed_size_bytes: Number(asset.size_bytes || 0),
          verified_at: verifiedAt,
          placement_state: 'aligned',
          updated_at: verifiedAt,
        },
      ],
    }).catch(() => {});
    return { matched: true, sourceHeadSha, mirrorHeadSha, mirrorObjectKey };
  }

  const mirrorNote = !glProject
    ? 'GitLab mirror project not yet created; awaiting ATAX-dispatched hydra-gitlab-mirror.yml run.'
    : !mirrorHeadSha
      ? `GitLab mirror project "${glProject.pathWithNamespace}" exists but branch "${branch}" is not yet mirrored; awaiting ATAX-dispatched hydra-gitlab-mirror.yml run.`
      : `GitLab mirror HEAD (${mirrorHeadSha.slice(0, 12)}) differs from GitHub HEAD (${String(sourceHeadSha || '').slice(0, 12)}); awaiting ATAX-dispatched hydra-gitlab-mirror.yml run.`;

  await supabaseRest(ctx, `hydra_assets?asset_id=eq.${encodeURIComponent(asset.asset_id)}`, {
    method: 'PATCH',
    body: {
      protection_status: 'degraded_mirror_pending',
      placement_state: mirrorHeadSha ? 'drift_detected' : 'pending_mirror',
      primary_verified_at: verifiedAt,
      mirror_shard_id: mirrorShard.shardId,
      ...(mirrorObjectKey ? { mirror_object_key: mirrorObjectKey } : {}),
      metadata: {
        ...existingMeta,
        defaultBranch: branch,
        sourceHeadSha,
        mirrorHeadSha,
        mirrorProjectPath: glProject?.pathWithNamespace || null,
        mirrorNote,
      },
      updated_at: verifiedAt,
    },
  }).catch(() => {});

  return { matched: false, pendingMirror: true, sourceHeadSha, mirrorHeadSha, mirrorNote };
}

async function hydraSync(args, db, principal, rawCtx) {
  const ctx = resolveRuntimeCtx(db, principal, rawCtx);
  if (typeof ctx?.hydraExecutor === 'function') {
    return ctx.hydraExecutor({ operation: 'sync', ...args });
  }
  const owner = resolveOwnerSubject(ctx, args);
  const { drive, shards } = await loadDriveAndShards(ctx, owner);
  if (!drive) throw new Error('No Hydrive is configured for this owner.');
  const primaryShards = shards.filter((s) => s.role === 'primary');
  const mirrorShards = shards.filter((s) => s.role === 'mirror');
  const independence = validateProviderIndependence(primaryShards, mirrorShards);
  if (!independence.independent) {
    throw new Error(`Sync blocked by H1 Provider Independence: ${independence.violations.map((v) => v.message).join(' ')}`);
  }

  const startedAt = new Date().toISOString();
  const runId = `hsync_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  // Thin-orchestrator external CI mode: select module-hydra CI YAML artifact from Supabase,
  // inject Hydrive variables, and dispatch to non-repo CI (CircleCI/Semaphore/Buildkite/AppVeyor)
  // so the Cloudflare Worker never loops over repositories or hits the 50-subrequest limit.
  const executionMode = String(args?.execution_mode || '').trim().toLowerCase();
  if (executionMode === 'external_ci' || executionMode === 'gravity' || args?.dispatch_external_ci === true) {
    const resolvedCiAccounts = Array.isArray(ctx?.ciAccounts) && ctx.ciAccounts.length > 0
      ? ctx.ciAccounts
      : (ctx?.env && ctx?.principal ? buildUnifiedAccounts(ctx.env, ctx.principal, []) : []);
    const resolvedCredentialLookup = typeof ctx?.credentialLookup === 'function'
      ? ctx.credentialLookup
      : (ctx?.env && ctx?.principal
          ? (prov, alias) => resolveUnifiedCredential(ctx.env, ctx.principal, prov, alias)
          : null);
    const gravitySyncDecision = await routeHydraSyncViaGravity(
      {
        accounts: resolvedCiAccounts,
        remoteWorkers: Array.isArray(ctx?.remoteWorkers) ? ctx.remoteWorkers : [],
      },
      {
        capability: 'ci_cd',
        preferredProviders: Array.isArray(args?.preferred_ci_providers)
          ? args.preferred_ci_providers
          : NON_REPO_CI_PROVIDERS,
      },
    );
    const preferredFromGravity = gravitySyncDecision?.selected?.provider && NON_REPO_CI_PROVIDERS.includes(gravitySyncDecision.selected.provider)
      ? [gravitySyncDecision.selected.provider, ...NON_REPO_CI_PROVIDERS.filter((p) => p !== gravitySyncDecision.selected.provider)]
      : (Array.isArray(args?.preferred_ci_providers) ? args.preferred_ci_providers : NON_REPO_CI_PROVIDERS);
    const githubAccount = String(args?.github_account || 'DINILMUSICK').toUpperCase();
    const gitlabAccount = String(args?.gitlab_account || 'TODADJP').toUpperCase();
    const b2Account = String(args?.b2_account || 'TODADJP').toUpperCase();
    const b2Bucket = String(args?.b2_bucket || 'atax-github-backups').trim();
    const requestedRepository = String(args?.mirror_repository || args?.repository || '').trim();
    const targetRepository = requestedRepository || 'dinilmusick/ATAX';
    const maxRepos = Math.max(1, Math.min(200, Math.floor(Number(args?.max_repos_per_shard || 50))));
    const ataxJob =
      String(args?.ci_artifact_slug || '').toLowerCase().includes('b2') ||
      String(args?.workload_type || '').toLowerCase() === 'hydra_b2_backup'
        ? 'hydra_b2_backup'
        : 'hydra_gitlab_mirror';
    const vaultGrants = [
      { envVar: 'HYDRA_GITHUB_TOKEN', provider: 'github', alias: githubAccount, field: 'token' },
      ...(ataxJob === 'hydra_b2_backup'
        ? [
            { envVar: 'HYDRA_B2_KEY_ID', provider: 'backblaze_b2', alias: b2Account, field: 'accountId' },
            { envVar: 'HYDRA_B2_APP_KEY', provider: 'backblaze_b2', alias: b2Account, field: 'token' },
          ]
        : [
            { envVar: 'HYDRA_GITLAB_TOKEN', provider: 'gitlab', alias: gitlabAccount, field: 'token' },
          ]),
    ];
    const hasSigningSecret = Boolean(
      ctx?.env?.ATAX_VAULT_LEASE_SIGNING_SECRET ||
      ctx?.env?.MCP_SHARED_TOKEN_SHA256 ||
      ctx?.env?.ATAX_SUPABASE_SECRET_KEY ||
      ctx?.env?.SUPABASE_SERVICE_ROLE_KEY ||
      ctx?.env?.ATAX_PROXY_SHARED_TOKEN
    );
    let vaultLease = null;
    if (hasSigningSecret) {
      vaultLease = await mintVaultCredentialLease({
        env: ctx.env,
        principal: ctx?.principal || null,
        scope: ataxJob,
        jobId: runId,
        grants: vaultGrants,
      });
    }
    const ciDispatch = await dispatchCapabilityArtifactToCi({
      db: ctx?.db || null,
      accounts: resolvedCiAccounts,
      credentialLookup: resolvedCredentialLookup,
      capability: 'module-hydra',
      artifactSlug: args?.ci_artifact_slug || null,
      repository: targetRepository,
      ref: args?.ref || 'main',
      preferredCiProviders: preferredFromGravity,
      forbidGitHubCi: Boolean(args?.forbid_github_ci),
      workloadType: ataxJob,
      variables: {
        DRIVE_ID: drive.drive_id,
        GITHUB_ACCOUNT: githubAccount,
        GITLAB_ACCOUNT: gitlabAccount,
        B2_BUCKET: b2Bucket,
        TARGET_REPOSITORY: targetRepository,
        MAX_REPOS: maxRepos,
        ATAX_JOB: ataxJob,
        ...(vaultLease ? {
          ATAX_VAULT_BROKER_URL: vaultLease.brokerUrl,
          ATAX_VAULT_LEASE_TOKEN: vaultLease.leaseToken,
        } : {}),
      },
      parameters: {
        atax_job: ataxJob,
        atax_vault_broker_url: vaultLease?.brokerUrl || '',
        atax_vault_lease_token: vaultLease?.leaseToken || '',
        target_repository: targetRepository,
        github_account: githubAccount,
        b2_bucket: b2Bucket,
        drive_id: String(drive.drive_id || ''),
        max_repos: maxRepos,
      },
      fetcher: getFetchImpl(ctx),
    });
    let fallbackGitlabMirrorDispatch = null;
    if (!ciDispatch.ok && ataxJob === 'hydra_gitlab_mirror' && !Boolean(args?.forbid_github_ci)) {
      fallbackGitlabMirrorDispatch = await runHydraGitLabMirrorDispatch(
        {
          repository: requestedRepository,
          max_repos: maxRepos,
          force: args?.force_gitlab_mirror !== false,
          github_account: githubAccount,
          gitlab_account: gitlabAccount,
        },
        ctx.env,
        principal,
        ctx
      ).catch((err) => ({ ok: false, status: 'dispatch_error', error: sanitizeTransportError(err) }));
    }
    return {
      ok: Boolean(ciDispatch.ok || fallbackGitlabMirrorDispatch?.ok),
      runId,
      driveId: drive.drive_id,
      triggerType: args?.trigger_type || 'manual',
      executionMode: 'external_ci',
      vaultLease: vaultLease ? {
        ruleId: VAULT_SOLE_PROVIDER_INVARIANT.ruleId,
        leaseId: vaultLease.leaseId,
        brokerUrl: vaultLease.brokerUrl,
        expiresAt: vaultLease.expiresAt,
        grants: vaultLease.grants.map((g) => g.envVar),
      } : null,
      orchestratorMode: 'thin_worker_external_ci',
      startedAt,
      completedAt: new Date().toISOString(),
      providerIndependence: independence,
      gravityRouting: gravitySyncDecision,
      ciDispatch,
      ...(fallbackGitlabMirrorDispatch ? { fallbackGitlabMirrorDispatch } : {}),
    };
  }
  const tokenMap = await resolveHydraTokenMap(ctx);
  const fetchImpl = getFetchImpl(ctx);
  const shardById = new Map(shards.map((s) => [s.shardId, s]));
  const requestedRepo = String(args?.mirror_repository || args?.repository || '').trim();
  const requestedRepoLower = requestedRepo.toLowerCase();

  // Bound Cloudflare Worker subrequests in inline mode: when a specific repository is
  // requested, skip full-shard GitHub discovery and filter assets directly to that repo;
  // otherwise cap inline asset scans so the Worker never hits the 50-subrequest transport limit.
  const discovery = requestedRepo
    ? { discovered: 0, indexed: 0, skippedForTargetedSync: true }
    : await discoverGitHubShardRepositories({
        ctx,
        drive,
        owner,
        primaryShards,
        mirrorShards,
        tokenMap,
        fetchImpl,
        maxReposPerShard: Math.max(1, Math.min(20, Number(args?.max_repos_per_shard || 10))),
      }).catch(() => ({ discovered: 0, indexed: 0 }));

  const assetRows = await supabaseRest(
    ctx,
    `hydra_assets?drive_id=eq.${encodeURIComponent(drive.drive_id)}&protection_status=neq.tombstoned&order=updated_at.desc&limit=500`
  );
  const allAssets = Array.isArray(assetRows) ? assetRows : [];
  const filteredAssets = requestedRepoLower
    ? allAssets.filter((a) => {
        const pk = String(a?.primary_object_key || '').toLowerCase();
        const metaRepo = String(a?.metadata?.repository || '').toLowerCase();
        const lp = String(a?.logical_path || '').toLowerCase();
        return pk.startsWith(`${requestedRepoLower}::`) || pk === requestedRepoLower || metaRepo === requestedRepoLower || lp.includes(requestedRepoLower);
      })
    : allAssets;
  const maxInlineAssets = requestedRepoLower
    ? filteredAssets.length
    : Math.max(1, Math.min(8, Number(args?.max_repos_per_shard || 8)));
  const assets = filteredAssets.slice(0, maxInlineAssets);

  let assetsScanned = 0;
  let assetsReplicated = 0;
  let assetsVerified = 0;
  let assetsFailed = 0;
  let repoMirrorsPending = 0;
  let bytesTransferred = 0;
  const failures = [];

  for (const asset of assets) {
    assetsScanned += 1;
    const primaryShard = shardById.get(asset.primary_shard_id) || null;
    if (!primaryShard || primaryShard.category !== 'git') {
      continue;
    }
    const primaryToken = getTokenForShard(tokenMap, primaryShard, ctx?.env);
    if (!primaryToken || !asset.primary_object_key) {
      continue;
    }

    let mirrorShard = asset.mirror_shard_id ? shardById.get(asset.mirror_shard_id) || null : null;
    if (!mirrorShard) {
      const syncRoute = routeStorageOperation({
        operation: 'sync',
        asset: {
          assetId: asset.asset_id,
          logicalPath: asset.logical_path,
          sizeBytes: Number(asset.size_bytes || 0),
          classificationCategory: asset.classification_category || 'git',
          sensitivity: asset.sensitivity,
        },
        category: asset.classification_category || 'git',
        primaryShard,
        primaryShards,
        mirrorShards,
      });
      mirrorShard = syncRoute.mirrorShard;
    }
    const mirrorToken = getTokenForShard(tokenMap, mirrorShard, ctx?.env);
    if (!mirrorShard || mirrorShard.category !== 'git' || !mirrorToken) {
      continue;
    }

    const mirrorObjectKey =
      asset.mirror_object_key ||
      mapLogicalPathToBackendKey({ logicalPath: asset.logical_path, shard: mirrorShard }).objectKey;

    try {
      if (
        asset.mime_type === 'application/x-git-repository' &&
        String(primaryShard.provider || '').toLowerCase() === 'github' &&
        String(mirrorShard.provider || '').toLowerCase() === 'gitlab'
      ) {
        const repoMirror = await syncRepoLevelGitLabMirror({
          ctx,
          drive,
          owner,
          asset,
          primaryShard,
          mirrorShard,
          primaryToken,
          mirrorToken,
          fetchImpl,
          runId,
          startedAt,
        });
        if (repoMirror.matched) {
          assetsVerified += 1;
        } else if (repoMirror.pendingMirror) {
          repoMirrorsPending += 1;
        }
        continue;
      }

      const primaryData = await readGitShardObject(primaryShard, asset.primary_object_key, primaryToken, fetchImpl);
      let mirrorMatches = false;
      try {
        const mirrorData = await readGitShardObject(mirrorShard, mirrorObjectKey, mirrorToken, fetchImpl);
        mirrorMatches = mirrorData.sha256 === primaryData.sha256;
      } catch {
        mirrorMatches = false;
      }

      const verifiedAt = new Date().toISOString();
      if (!mirrorMatches) {
        const assetResourceName = asset?.metadata?.resourceName || null;
        const mirrorTarget = parseStoredGitObjectKey(mirrorShard, mirrorObjectKey, assetResourceName);
        const rep = await writeGitShardObject(
          mirrorShard,
          `${mirrorTarget.repository}::${mirrorTarget.filePath}`,
          primaryData.bytes,
          mirrorToken,
          `sync ${mirrorTarget.filePath}`,
          fetchImpl,
          assetResourceName
        );
        if (rep.sha256 !== primaryData.sha256) {
          throw new Error('Mirror checksum mismatch after sync replication.');
        }
        assetsReplicated += 1;
        bytesTransferred += primaryData.sizeBytes;
        await supabaseRest(ctx, `hydra_assets?asset_id=eq.${encodeURIComponent(asset.asset_id)}`, {
          method: 'PATCH',
          body: {
            sha256_checksum: primaryData.sha256,
            size_bytes: primaryData.sizeBytes,
            protection_status: 'protected',
            primary_verified_at: verifiedAt,
            mirror_shard_id: mirrorShard.shardId,
            mirror_object_key: rep.objectKey,
            mirror_verified_at: verifiedAt,
            placement_state: 'aligned',
            metadata: {
              ...(asset.metadata && typeof asset.metadata === 'object' ? asset.metadata : {}),
              mirrorDisplayUri: `${mirrorShard.provider}://${rep.repository}/${rep.filePath}`,
              mirrorCommitSha: rep.commitSha || null,
              mirrorError: null,
            },
            updated_at: verifiedAt,
          },
        });
        await supabaseRest(ctx, 'hydra_replications', {
          method: 'POST',
          body: {
            replication_id: `hrep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
            drive_id: drive.drive_id,
            asset_id: asset.asset_id,
            owner_subject: owner,
            source_shard_id: primaryShard.shardId,
            target_shard_id: mirrorShard.shardId,
            operation: 'sync',
            status: 'verified',
            expected_checksum: primaryData.sha256,
            verified_checksum: rep.sha256,
            verified_size_bytes: primaryData.sizeBytes,
            attempt_count: 1,
            max_attempts: 3,
            idempotency_key: `${runId}:${asset.asset_id}:sync`,
            started_at: startedAt,
            completed_at: verifiedAt,
            created_at: verifiedAt,
            updated_at: verifiedAt,
          },
        }).catch(() => {});
        const mirrorLaneKey = mirrorShard.laneKey || 'mirror_1';
        await supabaseRest(ctx, 'hydra_asset_lane_placements?on_conflict=drive_id,asset_id,lane_key', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates',
          body: [
            {
              placement_id: `hplc_${asset.asset_id}_primary`,
              drive_id: drive.drive_id,
              asset_id: asset.asset_id,
              owner_subject: owner,
              lane_key: 'primary',
              desired_shard_id: primaryShard.shardId,
              observed_shard_id: primaryShard.shardId,
              observed_object_key: asset.primary_object_key,
              observed_sha256: primaryData.sha256,
              observed_size_bytes: primaryData.sizeBytes,
              verified_at: verifiedAt,
              placement_state: 'aligned',
              updated_at: verifiedAt,
            },
            {
              placement_id: `hplc_${asset.asset_id}_${mirrorLaneKey}`,
              drive_id: drive.drive_id,
              asset_id: asset.asset_id,
              owner_subject: owner,
              lane_key: mirrorLaneKey,
              desired_shard_id: mirrorShard.shardId,
              observed_shard_id: mirrorShard.shardId,
              observed_object_key: rep.objectKey,
              observed_sha256: rep.sha256,
              observed_size_bytes: primaryData.sizeBytes,
              verified_at: verifiedAt,
              placement_state: 'aligned',
              updated_at: verifiedAt,
            },
          ],
        }).catch(() => {});
      } else {
        assetsVerified += 1;
        if (asset.protection_status !== 'protected' || !asset.mirror_verified_at) {
          await supabaseRest(ctx, `hydra_assets?asset_id=eq.${encodeURIComponent(asset.asset_id)}`, {
            method: 'PATCH',
            body: {
              protection_status: 'protected',
              primary_verified_at: verifiedAt,
              mirror_verified_at: verifiedAt,
              placement_state: 'aligned',
              updated_at: verifiedAt,
            },
          });
        }
        await supabaseRest(ctx, 'hydra_replications', {
          method: 'POST',
          body: {
            replication_id: `hrep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
            drive_id: drive.drive_id,
            asset_id: asset.asset_id,
            owner_subject: owner,
            source_shard_id: primaryShard.shardId,
            target_shard_id: mirrorShard.shardId,
            operation: 'verify',
            status: 'verified',
            expected_checksum: primaryData.sha256,
            verified_checksum: primaryData.sha256,
            verified_size_bytes: primaryData.sizeBytes,
            attempt_count: 1,
            max_attempts: 3,
            idempotency_key: `${runId}:${asset.asset_id}:verify`,
            started_at: startedAt,
            completed_at: verifiedAt,
            created_at: verifiedAt,
            updated_at: verifiedAt,
          },
        }).catch(() => {});
        const mirrorLaneKey = mirrorShard.laneKey || 'mirror_1';
        await supabaseRest(ctx, 'hydra_asset_lane_placements?on_conflict=drive_id,asset_id,lane_key', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates',
          body: [
            {
              placement_id: `hplc_${asset.asset_id}_primary`,
              drive_id: drive.drive_id,
              asset_id: asset.asset_id,
              owner_subject: owner,
              lane_key: 'primary',
              desired_shard_id: primaryShard.shardId,
              observed_shard_id: primaryShard.shardId,
              observed_object_key: asset.primary_object_key,
              observed_sha256: primaryData.sha256,
              observed_size_bytes: primaryData.sizeBytes,
              verified_at: verifiedAt,
              placement_state: 'aligned',
              updated_at: verifiedAt,
            },
            {
              placement_id: `hplc_${asset.asset_id}_${mirrorLaneKey}`,
              drive_id: drive.drive_id,
              asset_id: asset.asset_id,
              owner_subject: owner,
              lane_key: mirrorLaneKey,
              desired_shard_id: mirrorShard.shardId,
              observed_shard_id: mirrorShard.shardId,
              observed_object_key: mirrorObjectKey,
              observed_sha256: primaryData.sha256,
              observed_size_bytes: primaryData.sizeBytes,
              verified_at: verifiedAt,
              placement_state: 'aligned',
              updated_at: verifiedAt,
            },
          ],
        }).catch(() => {});
      }
    } catch (err) {
      assetsFailed += 1;
      const errMsg = sanitizeTransportError(err);
      failures.push({
        assetId: asset.asset_id,
        logicalPath: asset.logical_path,
        error: errMsg,
      });
      await supabaseRest(ctx, 'hydra_replications', {
        method: 'POST',
        body: {
          replication_id: `hrep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
          drive_id: drive.drive_id,
          asset_id: asset.asset_id,
          owner_subject: owner,
          source_shard_id: primaryShard.shardId,
          target_shard_id: mirrorShard.shardId,
          operation: 'sync',
          status: 'failed',
          attempt_count: 1,
          max_attempts: 3,
          idempotency_key: `${runId}:${asset.asset_id}:failed`,
          error_code: 'SYNC_FAILED',
          error_message: errMsg.slice(0, 500),
          started_at: startedAt,
          completed_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      }).catch(() => {});
    }
  }

  const completedAt = new Date().toISOString();
  const status =
    assetsFailed === 0
      ? 'completed'
      : assetsReplicated > 0 || assetsVerified > 0
        ? 'completed_with_warnings'
        : 'failed';
  const intervalMinutes = Math.max(15, Number(drive.sync_interval_minutes || 1440));
  const nextSyncAt =
    drive.sync_schedule_mode && drive.sync_schedule_mode !== 'manual'
      ? new Date(Date.now() + intervalMinutes * 60_000).toISOString()
      : drive.next_sync_at || null;
  await supabaseRest(ctx, 'hydra_sync_runs', {
    method: 'POST',
    body: {
      run_id: runId,
      drive_id: drive.drive_id,
      owner_subject: owner,
      trigger_type: args.trigger_type || 'manual',
      status,
      lease_id: `lease_${runId}`,
      assets_scanned: assetsScanned,
      assets_synced: assetsReplicated,
      assets_replicated: assetsReplicated,
      assets_verified: assetsVerified,
      assets_failed: assetsFailed,
      bytes_transferred: bytesTransferred,
      provider_independence_verified: primaryShards.length > 0 && mirrorShards.length > 0,
      started_at: startedAt,
      completed_at: completedAt,
      updated_at: completedAt,
    },
  });
  await supabaseRest(ctx, `hydra_drives?drive_id=eq.${encodeURIComponent(drive.drive_id)}`, {
    method: 'PATCH',
    body: {
      last_sync_at: completedAt,
      last_verified_at: assetsFailed === 0 ? completedAt : drive.last_verified_at || null,
      next_sync_at: nextSyncAt,
      status: assetsFailed === 0 ? 'healthy' : 'degraded',
      updated_at: completedAt,
    },
  }).catch(() => {});

  let gitlabMirrorDispatch = null;
  const shouldDispatchGitlabMirror =
    args?.dispatch_gitlab_mirror === true ||
    (args?.dispatch_gitlab_mirror !== false && Boolean(requestedRepo) && (repoMirrorsPending > 0 || assetsScanned === 0));
  if (shouldDispatchGitlabMirror) {
    gitlabMirrorDispatch = await runHydraGitLabMirrorDispatch(
      {
        repository: requestedRepo,
        max_repos: args.max_repos_per_shard || 50,
        force: args.force_gitlab_mirror !== false,
      },
      ctx.env,
      principal,
      ctx
    ).catch((err) => ({ ok: false, status: 'dispatch_error', error: sanitizeTransportError(err) }));
  }

  return {
    ok: true,
    operation: 'hydra_sync',
    routingEngine: 'gravity',
    routingProfile: GRAVITY_STORAGE_PROFILE_ID,
    runId,
    driveId: drive.drive_id,
    triggerType: args.trigger_type || 'manual',
    status,
    repositoriesDiscovered: discovery.discovered,
    repositoriesIndexed: discovery.indexed,
    assetsScanned,
    assetsReplicated,
    assetsVerified,
    repoMirrorsPending,
    assetsFailed,
    bytesTransferred,
    ...(gitlabMirrorDispatch ? { gitlabMirrorDispatch } : {}),
    ...(failures.length > 0 ? { failures } : {}),
    completedAt,
  };
}

const shardCategoryProp = {
  type: 'string',
  enum: ['git', 'bucket', 'database', 'physical'],
  description:
    'Optional explicit Hydrive shard category (git for code/docs, bucket for media/binaries, database for structured DB/tabular data, physical for private/local-only). Omit for automatic classification.',
};


async function hydraAssetSearch(args, db, principal, rawCtx) {
  const ctx = resolveRuntimeCtx(db, principal, rawCtx);
  if (typeof ctx?.hydraExecutor === 'function') {
    return ctx.hydraExecutor({ operation: 'search', ...args });
  }
  const owner = resolveOwnerSubject(ctx, args);
  const { drive, shards } = await loadDriveAndShards(ctx, owner);
  if (!drive) {
    return { ok: true, operation: 'hydra_asset_search', driveId: null, query: String(args?.query || ''), total: 0, hits: [] };
  }
  const rows = await supabaseRest(
    ctx,
    `hydra_assets?drive_id=eq.${encodeURIComponent(drive.drive_id)}&order=updated_at.desc&limit=500`
  );
  const assets = (Array.isArray(rows) ? rows : []).map((r) => ({
    assetId: r.asset_id,
    driveId: r.drive_id,
    logicalPath: r.logical_path,
    filename: r.filename,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes ?? 0),
    classificationCategory: r.classification_category,
    protectionStatus: r.protection_status,
    primaryShardId: r.primary_shard_id,
    primaryObjectKey: r.primary_object_key,
    mirrorShardId: r.mirror_shard_id,
    mirrorObjectKey: r.mirror_object_key,
    sha256Checksum: r.sha256_checksum,
    metadata: r.metadata || {},
    updatedAt: r.updated_at,
  }));
  const hits = searchHydraAssets(assets, shards, {
    query: args?.query || '',
    category: args?.shard_category || null,
    shardId: args?.shard_id || null,
    tags: Array.isArray(args?.tags) ? args.tags : [],
    limit: args?.limit || 25,
  });
  return {
    ok: true,
    operation: 'hydra_asset_search',
    driveId: drive.drive_id,
    query: String(args?.query || ''),
    total: hits.length,
    hits,
  };
}

export const hydraTools = [
  tool(
    'atax_hydra_overview',
    'Inspect the user Hydrive topology, configured Primary and Mirror shards across all 4 categories (git, bucket, database, physical), dynamic capacity parity, provider independence status, and consolidated storage accounts.',
    'atax:read',
    schema({
      drive_id: { type: 'string', maxLength: 128 },
      owner_subject: { type: 'string', maxLength: 128 },
    }),
    hydraOverview
  ),
  tool(
    'atax_hydra_asset_write',
    'Push/store an asset into Hydrive inside a capability workflow. Supports automatic classification or explicit shard_category (git, bucket, database, physical) or shard_id selection while enforcing H1 provider independence and private-local-only isolation.',
    'atax:write',
    schema(
      {
        drive_id: { type: 'string', maxLength: 128 },
        logical_path: { type: 'string', minLength: 1, maxLength: 1024 },
        resource_name: { type: 'string', minLength: 1, maxLength: 128, description: 'Clean domain name of the resource/app/document (e.g. pocket-calc).' },
        content: { type: 'string' },
        content_base64: { type: 'string' },
        mime_type: { type: 'string', maxLength: 128 },
        shard_category: shardCategoryProp,
        shard_id: { type: 'string', maxLength: 128, description: 'Optional specific primary shard ID inside the Hydrive.' },
        sensitivity: { type: 'string', enum: ['standard', 'private_local_only'] },
        structured_record: { type: 'boolean', description: 'Mark payload as a structured database record (routes to database shard).' },
        table_name: { type: 'string', maxLength: 128, description: 'Optional target database table/collection name (routes to database shard).' },
        owner_subject: { type: 'string', maxLength: 128 },
      },
      ['logical_path']
    ),
    hydraAssetWrite
  ),
  tool(
    'atax_hydra_asset_read',
    'Access/read an asset from Hydrive by logical_path or asset_id inside a capability workflow.',
    'atax:read',
    schema({
      drive_id: { type: 'string', maxLength: 128 },
      logical_path: { type: 'string', maxLength: 1024 },
      asset_id: { type: 'string', maxLength: 128 },
      owner_subject: { type: 'string', maxLength: 128 },
    }),
    hydraAssetRead
  ),
  tool(
    'atax_hydra_asset_list',
    'List assets stored in Hydrive, optionally filtered by shard_category (git, bucket, database, physical) or path_prefix.',
    'atax:read',
    schema({
      drive_id: { type: 'string', maxLength: 128 },
      shard_category: shardCategoryProp,
      path_prefix: { type: 'string', maxLength: 512 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
      owner_subject: { type: 'string', maxLength: 128 },
    }),
    hydraAssetList
  ),
  tool(
    'atax_hydra_asset_search',
    'Fuzzy and similarity search across Hydrive assets (documents, folders/repos, scripts, media) returning ranked hits with Primary and Mirror storage links and tags.',
    'atax:read',
    schema({
      drive_id: { type: 'string', maxLength: 128 },
      query: { type: 'string', maxLength: 256, description: 'Fuzzy or semantic search query (e.g. "resume", "my-app repo", "deploy script").' },
      shard_category: shardCategoryProp,
      shard_id: { type: 'string', maxLength: 128 },
      tags: { type: 'array', items: { type: 'string', maxLength: 48 } },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      owner_subject: { type: 'string', maxLength: 128 },
    }),
    hydraAssetSearch
  ),
  tool(
    'atax_hydra_asset_delete',
    'Safely soft-delete an asset in Hydrive by creating a recoverable tombstone with retention window.',
    'atax:write',
    schema(
      {
        drive_id: { type: 'string', maxLength: 128 },
        asset_id: { type: 'string', minLength: 1, maxLength: 128 },
        reason: { type: 'string', maxLength: 256 },
        owner_subject: { type: 'string', maxLength: 128 },
      },
      ['asset_id']
    ),
    hydraAssetDelete
  ),
  tool(
    'atax_hydra_asset_restore',
    'Restore a tombstoned Hydrive asset back to protected status.',
    'atax:write',
    schema(
      {
        drive_id: { type: 'string', maxLength: 128 },
        asset_id: { type: 'string', minLength: 1, maxLength: 128 },
        owner_subject: { type: 'string', maxLength: 128 },
      },
      ['asset_id']
    ),
    hydraAssetRestore
  ),
  tool(
    'atax_hydra_sync',
    'Trigger a Hydrive synchronization run (manual, scheduled, or recovery) with H1 provider-independence verification.',
    'atax:write',
    schema({
      drive_id: { type: 'string', maxLength: 128 },
      trigger_type: { type: 'string', enum: ['manual', 'scheduled', 'recovery'] },
      owner_subject: { type: 'string', maxLength: 128 },
      max_repos_per_shard: { type: 'integer', minimum: 1, maximum: 200 },
      execution_mode: { type: 'string', enum: ['external_ci', 'inline'], description: 'Use external_ci (thin Cloudflare Worker orchestrator -> CircleCI/Semaphore/Buildkite via module-hydra capability artifact) to avoid Worker subrequest caps.' },
      dispatch_external_ci: { type: 'boolean', description: 'Shortcut to run thin-orchestrator external non-repo CI dispatch via module-hydra capability YAML artifact.' },
      ci_artifact_slug: { type: 'string', maxLength: 120, description: 'Optional module-hydra CI YAML artifact slug (e.g. hydra-sync-mirror-circleci, hydra-sync-mirror-semaphore).' },
      preferred_ci_providers: { type: 'array', items: { type: 'string', maxLength: 64 } },
      forbid_github_ci: { type: 'boolean' },
      dispatch_gitlab_mirror: { type: 'boolean' },
      mirror_repository: { type: 'string', maxLength: 200 },
      repository: { type: 'string', maxLength: 200 },
      force_gitlab_mirror: { type: 'boolean' },
    }),
    hydraSync
  ),
];
