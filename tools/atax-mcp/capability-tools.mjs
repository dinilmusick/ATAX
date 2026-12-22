/**
 * ATAX Capability Registry & MCP Surface Tools.
 * Exposes capability discovery, resolution, endpoint invocation, external MCP server
 * listing/sync, MCP export retrieval, and ledger task hydration.
 */
import { assertSafePublicHttpsUrl, invokeCapabilityEndpoint, resolveAuthHeader } from './capability-adapter.mjs';
import {
  listCapabilityArtifacts,
  dispatchCapabilityArtifactToCi,
  NON_REPO_CI_PROVIDERS,
} from './capability-artifact-dispatcher.mjs';
import { buildUnifiedAccounts, resolveProviderAccount, resolveUnifiedCredential } from './provider-accounts.mjs';
import { mintVaultCredentialLease } from './vault-credential-broker.mjs';
import {
  clearCapabilityOverlayForKey,
  createCapabilityInStore,
  deleteCapabilityFromStore,
  mergeCapabilitiesWithStore,
  registerCapabilityRepoInStore,
  registerCapabilityScriptInStore,
  removeCapabilityRepoInStore,
  removeCapabilityScriptInStore,
  updateCapabilityInStore,
  upsertCapabilityEndpointInStore,
  getAtaxGitHubAccount,
} from './brain-store.mjs';
import {
  compressToCavemanSkillMd,
  DEFINITION_ENDPOINT_SLUG,
  ENDPOINT_ROLES,
  EXECUTION_KINDS,
  validateCapabilityEndpoint,
} from '../../shared/capability-endpoints.mjs';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENSITIVE_KEY_RE = /^(?:.*_)?(?:token|secret|password|passwd|api_?key|private_?key|access_?token|refresh_?token|client_?secret|authorization|cookie|credential|credentials|db_pass)$/i;
const RAW_SECRET_VALUE_RE = /(?:ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|AIza[0-9A-Za-z_-]{30,})/;

function encodeBase64Utf8(content) {
  const str = String(content ?? '');
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(str, 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function decodeBase64Utf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  if (!clean) return '';
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(clean, 'base64').toString('utf8');
  }
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function sanitizeCapabilityBackupValue(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (RAW_SECRET_VALUE_RE.test(value)) {
      throw new Error('Capability backup refused: detected raw secret material in capability definition.');
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeCapabilityBackupValue(item));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'auth_reference') {
        out[k] = typeof v === 'string' ? sanitizeCapabilityBackupValue(v) : null;
        continue;
      }
      if (SENSITIVE_KEY_RE.test(k)) {
        continue;
      }
      out[k] = sanitizeCapabilityBackupValue(v);
    }
    return out;
  }
  return value;
}

function stableManifestComparable(manifestObj) {
  if (!manifestObj || typeof manifestObj !== 'object') return '';
  const { backed_up_at: _ignored, ...rest } = manifestObj;
  return JSON.stringify(rest);
}

function githubBackupHeaders(token, hasBody = false) {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'atax-control-plane',
    'x-github-api-version': '2022-11-28',
    ...(hasBody ? { 'content-type': 'application/json' } : {}),
  };
}

async function githubBackupPutFile({ fetcher, token, repository, path, content, message, branch = 'main', isManifestJson = false }) {
  const cleanPath = String(path || '').replace(/^\/+/, '');
  const url = `https://api.github.com/repos/${repository}/contents/${cleanPath}`;
  let sha = null;
  let existingDecoded = null;
  try {
    const existing = await fetcher(`${url}?ref=${encodeURIComponent(branch)}`, {
      headers: githubBackupHeaders(token, false),
      signal: AbortSignal.timeout(15000),
    });
    if (existing.ok) {
      const data = await existing.json();
      sha = data?.sha || null;
      if (data?.encoding === 'base64' && typeof data?.content === 'string') {
        existingDecoded = decodeBase64Utf8(data.content);
      }
    } else if (existing.status !== 404) {
      throw new Error(`Capability backup lookup failed (HTTP ${existing.status})`);
    }
  } catch (err) {
    if (String(err?.message || '').includes('Capability backup lookup failed')) throw err;
    throw new Error(`Capability backup lookup failed: ${err?.message || err}`);
  }

  if (existingDecoded !== null) {
    if (isManifestJson) {
      try {
        const oldParsed = JSON.parse(existingDecoded);
        const newParsed = JSON.parse(content);
        if (stableManifestComparable(oldParsed) === stableManifestComparable(newParsed)) {
          return { status: 'unchanged', path: cleanPath, sha };
        }
      } catch {
        // Existing file is not valid JSON; proceed with replacement.
      }
    } else if (existingDecoded === content) {
      return { status: 'unchanged', path: cleanPath, sha };
    }
  }

  const body = {
    message,
    content: encodeBase64Utf8(content),
    branch,
    ...(sha ? { sha } : {}),
  };
  const res = await fetcher(url, {
    method: 'PUT',
    headers: githubBackupHeaders(token, true),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    const detail = errBody?.message ? `: ${String(errBody.message).slice(0, 160)}` : '';
    throw new Error(`Capability backup write failed (HTTP ${res.status})${detail}`);
  }
  const written = await res.json().catch(() => ({}));
  return { status: sha ? 'updated' : 'created', path: cleanPath, sha: written?.content?.sha || sha };
}

export async function syncCapabilityBackup({ capabilitySlug, db, principal, ctx }) {
  const account = getAtaxGitHubAccount();
  if (!account?.configured || !account.capabilitiesRepoFullName || !account.alias) {
    throw new Error('ATAX capability backup is not configured');
  }
  const resolved = await db.rpc('atax_mcp_capability_resolve_v1', {
    slug_or_id_in: String(capabilitySlug),
  });
  const capability = resolved?.capability || resolved;
  if (!capability || resolved?.status === 'not_found') {
    throw new Error(`Capability backup source not found: ${capabilitySlug}`);
  }
  const selected = resolveProviderAccount(ctx?.env || {}, principal, 'github', account.alias);
  const repository = account.capabilitiesRepoFullName;
  const slug = String(capability.slug || capabilitySlug);
  assertSlug(slug);
  const base = `capabilities/${slug}`;

  const sanitizedCapability = sanitizeCapabilityBackupValue(capability);
  const sanitizedSkills = Array.isArray(resolved?.skills) ? sanitizeCapabilityBackupValue(resolved.skills) : [];
  const sanitizedEndpoints = Array.isArray(resolved?.endpoints) ? sanitizeCapabilityBackupValue(resolved.endpoints) : [];
  const sanitizedMcpServers = Array.isArray(resolved?.mcp_servers) ? sanitizeCapabilityBackupValue(resolved.mcp_servers) : [];
  const sanitizedMcpExports = Array.isArray(resolved?.mcp_exports) ? sanitizeCapabilityBackupValue(resolved.mcp_exports) : [];

  const manifest = {
    schema: 'atax-capability-backup-v1',
    backed_up_at: new Date().toISOString(),
    capability: sanitizedCapability,
    skills: sanitizedSkills,
    endpoints: sanitizedEndpoints,
    mcp_servers: sanitizedMcpServers,
    mcp_exports: sanitizedMcpExports,
  };
  const manifestContent = `${JSON.stringify(manifest, null, 2)}\n`;
  if (RAW_SECRET_VALUE_RE.test(manifestContent)) {
    throw new Error('Capability backup refused: serialized manifest contains raw secret pattern.');
  }

  const readmeLines = [
    `# ${sanitizedCapability.name || slug}`,
    '',
    sanitizedCapability.description || 'Canonical capability backup generated from the ATAX Supabase capability ledger.',
    '',
    `- Slug: \`${slug}\``,
    `- Status: \`${sanitizedCapability.status || 'active'}\``,
    `- Skills: ${sanitizedSkills.length}`,
    `- Endpoints: ${sanitizedEndpoints.length}`,
    `- MCP Servers: ${sanitizedMcpServers.length}`,
    `- MCP Exports: ${sanitizedMcpExports.length}`,
    '- Source of truth: ATAX Supabase capability ledger',
    '- Backup is programmatically synchronized by the ATAX capability registry (no secrets stored).',
    '',
  ];
  const readmeContent = readmeLines.join('\n');
  if (RAW_SECRET_VALUE_RE.test(readmeContent)) {
    throw new Error('Capability backup refused: README contains raw secret pattern.');
  }

  const fetcher = ctx?.fetcher || fetch;
  const manifestRes = await githubBackupPutFile({
    fetcher,
    token: selected.token,
    repository,
    path: `${base}/capability.json`,
    content: manifestContent,
    message: `backup: sync capability ${slug}`,
    isManifestJson: true,
  });
  const readmeRes = await githubBackupPutFile({
    fetcher,
    token: selected.token,
    repository,
    path: `${base}/README.md`,
    content: readmeContent,
    message: `backup: document capability ${slug}`,
    isManifestJson: false,
  });
  return {
    status: manifestRes.status === 'unchanged' && readmeRes.status === 'unchanged' ? 'unchanged' : 'synced',
    repository,
    account: account.alias,
    slug,
    manifestPath: `${base}/capability.json`,
    readmePath: `${base}/README.md`,
    manifestStatus: manifestRes.status,
    readmeStatus: readmeRes.status,
  };
}

export async function deleteCapabilityBackup({ capabilitySlug, principal, ctx }) {
  const account = getAtaxGitHubAccount();
  if (!account?.configured || !account.capabilitiesRepoFullName || !account.alias) {
    throw new Error('ATAX capability backup is not configured');
  }
  const selected = resolveProviderAccount(ctx?.env || {}, principal, 'github', account.alias);
  const repository = account.capabilitiesRepoFullName;
  const slug = String(capabilitySlug || '');
  assertSlug(slug);
  const fetcher = ctx?.fetcher || fetch;
  const deletedPaths = [];
  for (const path of [`capabilities/${slug}/capability.json`, `capabilities/${slug}/README.md`]) {
    const url = `https://api.github.com/repos/${repository}/contents/${path}`;
    const get = await fetcher(`${url}?ref=main`, {
      headers: githubBackupHeaders(selected.token, false),
      signal: AbortSignal.timeout(15000),
    });
    if (get.status === 404) continue;
    if (!get.ok) throw new Error(`Capability backup lookup failed (HTTP ${get.status})`);
    const data = await get.json();
    if (!data?.sha) continue;
    const del = await fetcher(url, {
      method: 'DELETE',
      headers: githubBackupHeaders(selected.token, true),
      body: JSON.stringify({ message: `backup: remove capability ${slug}`, sha: data.sha, branch: 'main' }),
      signal: AbortSignal.timeout(15000),
    });
    if (!del.ok) {
      const errBody = await del.json().catch(() => null);
      const detail = errBody?.message ? `: ${String(errBody.message).slice(0, 160)}` : '';
      throw new Error(`Capability backup delete failed (HTTP ${del.status})${detail}`);
    }
    deletedPaths.push(path);
  }
  return { status: deletedPaths.length > 0 ? 'deleted' : 'already_absent', repository, account: account.alias, slug, deletedPaths };
}

const CAPABILITY_MUTATION_PREFIX = 'atax_capability_';
const CAPABILITY_READ_MUTATIONS = new Set([
  'atax_capability_endpoint_invoke',
  'atax_capability_mcp_export_get',
  'atax_capability_mcp_servers_list',
  'atax_capability_get',
  'atax_capability_resolve',
  'atax_capabilities_search',
  'atax_capability_task_hydrate',
]);

const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke: async (a, db, p, ctx) => {
    let preResolvedDeleteSlug = null;
    if (
      name === 'atax_capability_delete' &&
      !db?.__isLocalVisualOverlay &&
      a?.capability !== undefined
    ) {
      const rawCap = String(a.capability).trim();
      if (SLUG.test(rawCap) && !UUID_RE.test(rawCap)) {
        preResolvedDeleteSlug = rawCap;
      } else if (db && typeof db.rpc === 'function') {
        const existing = await db.rpc('atax_mcp_capability_get_v1', { slug_or_id_in: rawCap }).catch(() => null);
        preResolvedDeleteSlug = existing?.slug || existing?.capability?.slug || null;
      }
    }

    const result = await invoke(a, db, p, ctx);
    let backupSync = null;

    if (
      name === 'atax_capability_delete' &&
      !db?.__isLocalVisualOverlay &&
      a?.capability !== undefined &&
      result?.status !== 'not_found'
    ) {
      const targetSlug = String(
        result?.slug || result?.capability?.slug || preResolvedDeleteSlug || a.capability
      );
      backupSync = await deleteCapabilityBackup({ capabilitySlug: targetSlug, principal: p, ctx });
    } else if (
      name.startsWith(CAPABILITY_MUTATION_PREFIX) &&
      !CAPABILITY_READ_MUTATIONS.has(name) &&
      !db?.__isLocalVisualOverlay &&
      result?.status !== 'not_found' &&
      a?.capability !== undefined
    ) {
      backupSync = await syncCapabilityBackup({ capabilitySlug: String(a.capability), db, principal: p, ctx });
    } else if (
      name === 'atax_capability_upsert' &&
      !db?.__isLocalVisualOverlay &&
      result?.status !== 'not_found' &&
      a?.slug
    ) {
      backupSync = await syncCapabilityBackup({ capabilitySlug: String(a.slug), db, principal: p, ctx });
    }

    if (backupSync && result && typeof result === 'object' && !Array.isArray(result)) {
      return { ...result, backup_sync: backupSync };
    }
    return result;
  },
});
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const text = (description, maxLength = 256) => ({ type: 'string', maxLength, description });


function assertSlug(slug, label = 'slug') {
  if (typeof slug !== 'string' || !SLUG.test(slug) || slug.length > 120) {
    throw new Error(`Invalid capability ${label}`);
  }
}

async function capabilitiesSearch(a, db) {
  if (db?.__isLocalVisualOverlay) {
    const q = String(a.query || '').trim().toLowerCase();
    const caps = mergeCapabilitiesWithStore([]);
    return q
      ? caps.filter(
          (c) =>
            c.name?.toLowerCase().includes(q) ||
            c.slug?.toLowerCase().includes(q) ||
            c.description?.toLowerCase().includes(q)
        )
      : caps;
  }
  return db.rpc('atax_mcp_capabilities_search_v1', { query_in: a.query ?? null });
}

async function capabilityGet(a, db) {
  if (db?.__isLocalVisualOverlay) {
    const key = String(a.capability ?? '');
    const found = mergeCapabilitiesWithStore([]).find((c) => c.id === key || c.slug === key);
    return found || { status: 'not_found', code: 'CAPABILITY_NOT_FOUND' };
  }
  return db.rpc('atax_mcp_capability_get_v1', { slug_or_id_in: String(a.capability ?? '') });
}

async function capabilityResolve(a, db) {
  if (db?.__isLocalVisualOverlay) {
    const key = String(a.capability ?? '');
    const found = mergeCapabilitiesWithStore([]).find((c) => c.id === key || c.slug === key);
    return found || { status: 'not_found', code: 'CAPABILITY_NOT_FOUND' };
  }
  return db.rpc('atax_mcp_capability_resolve_v1', { slug_or_id_in: String(a.capability ?? '') });
}

async function capabilityUpsert(a, db) {
  assertSlug(a.slug);
  const definitionSkillMd =
    typeof a.definition_skill_md === 'string' && a.definition_skill_md.trim()
      ? a.definition_skill_md.trim()
      : compressToCavemanSkillMd(a.name || a.slug, a.description ?? '');
  const definitionRulesMd =
    typeof a.definition_rules_md === 'string' && a.definition_rules_md.trim()
      ? a.definition_rules_md.trim()
      : null;

  // Validate default definition endpoint contract (<= 150 words, execution_kind = 'none')
  const validatedDefinition = validateCapabilityEndpoint({
    slug: DEFINITION_ENDPOINT_SLUG,
    name: `${a.name || a.slug} Definition`,
    endpoint_role: 'definition',
    skill_md: definitionSkillMd,
    rules_md: definitionRulesMd,
    execution_kind: 'none',
    execution_target: {},
  });

  if (db?.__isLocalVisualOverlay) {
    if (a.update === true) {
      return {
        status: 'ok',
        capability: updateCapabilityInStore(a.slug, {
          ...(a.name !== undefined ? { name: a.name } : {}),
          ...(a.description !== undefined ? { description: a.description } : {}),
          ...(a.status !== undefined ? { status: a.status } : {}),
          ...(a.definition_skill_md !== undefined || a.definition_rules_md !== undefined
            ? { definitionEndpoint: validatedDefinition }
            : {}),
        }),
      };
    }
    return {
      status: 'ok',
      capability: createCapabilityInStore({
        slug: a.slug,
        name: a.name,
        description: a.description ?? '',
        status: a.status ?? 'active',
        definitionEndpoint: validatedDefinition,
        endpoints: [validatedDefinition],
      }),
    };
  }
  if (a.update === true) {
    const updated = await db.rpc('atax_mcp_capability_update_v1', {
      slug_or_id_in: a.slug,
      payload: {
        ...(a.name !== undefined ? { name: a.name } : {}),
        ...(a.description !== undefined ? { description: a.description } : {}),
        ...(a.status !== undefined ? { status: a.status } : {}),
        ...(a.metadata !== undefined ? { metadata: a.metadata } : {}),
      },
    });
    if (a.definition_skill_md !== undefined || a.definition_rules_md !== undefined) {
      await db.rpc('atax_mcp_capability_endpoint_upsert_v1', {
        capability_in: a.slug,
        payload: {
          endpoint_role: 'definition',
          slug: DEFINITION_ENDPOINT_SLUG,
          name: validatedDefinition.name,
          description: validatedDefinition.description,
          skill_md: validatedDefinition.skillMd,
          rules_md: validatedDefinition.rulesMd,
          execution_kind: 'none',
          execution_target: {},
        },
      });
    }
    clearCapabilityOverlayForKey(a.slug, updated?.id, updated?.capability?.id);
    return updated;
  }
  const created = await db.rpc('atax_mcp_capability_create_v1', {
    payload: {
      slug: a.slug,
      name: a.name,
      description: a.description ?? '',
      status: a.status ?? 'active',
      metadata: a.metadata ?? {},
      definition_skill_md: validatedDefinition.skillMd,
      ...(validatedDefinition.rulesMd ? { definition_rules_md: validatedDefinition.rulesMd } : {}),
    },
  });
  clearCapabilityOverlayForKey(a.slug, created?.id, created?.capability?.id);
  return created;
}

async function capabilityDelete(a, db) {
  if (db?.__isLocalVisualOverlay) {
    return deleteCapabilityFromStore(String(a.capability ?? ''));
  }
  const key = String(a.capability ?? '');
  const res = await db.rpc('atax_mcp_capability_delete_v1', { slug_or_id_in: key });
  deleteCapabilityFromStore(key);
  return res;
}

async function capabilitySkillAttach(a, db) {
  return db.rpc('atax_mcp_capability_skill_attach_v1', {
    capability_in: String(a.capability ?? ''),
    skill_slug_in: String(a.skill_slug ?? ''),
    role_in: a.role ?? 'supporting',
    priority_in: a.priority ?? 0,
    metadata_in: a.metadata ?? {},
  });
}

async function capabilityEndpointRegister(a, db) {
  const endpointRole = String(a.endpoint_role || 'action').trim().toLowerCase();
  const slug = endpointRole === 'definition' ? DEFINITION_ENDPOINT_SLUG : a.slug;
  assertSlug(slug, 'endpoint slug');
  const validated = validateCapabilityEndpoint({
    slug,
    name: a.name,
    description: a.description ?? '',
    endpoint_role: endpointRole,
    skill_md: a.skill_md,
    rules_md: a.rules_md ?? null,
    execution_kind: a.execution_kind,
    execution_target: a.execution_target,
    script: a.script,
    repo: a.repo,
    api: a.api,
    mcp: a.mcp,
    method: a.method,
    url_template: a.url_template,
    input_schema: a.input_schema ?? {},
    output_schema: a.output_schema ?? {},
    auth_reference: a.auth_reference ?? null,
    side_effect: a.side_effect ?? 'read',
    idempotent: a.idempotent ?? false,
    mcp_exposed: a.mcp_exposed ?? false,
    confirmation_required: a.confirmation_required ?? false,
  });

  if (db?.__isLocalVisualOverlay) {
    const saved = upsertCapabilityEndpointInStore(String(a.capability ?? ''), validated);
    return { status: 'ok', endpoint: saved.endpoint };
  }

  return db.rpc('atax_mcp_capability_endpoint_upsert_v1', {
    capability_in: String(a.capability ?? ''),
    payload: {
      slug: validated.slug,
      name: validated.name,
      description: validated.description,
      endpoint_role: validated.endpointRole,
      skill_md: validated.skillMd,
      rules_md: validated.rulesMd,
      execution_kind: validated.executionKind,
      execution_target: validated.executionTarget,
      ...(validated.executionKind === 'api'
        ? { method: validated.method, url_template: validated.urlTemplate }
        : {}),
      input_schema: validated.inputSchema,
      output_schema: validated.outputSchema,
      auth_reference: validated.authReference,
      side_effect: validated.sideEffect,
      idempotent: validated.idempotent,
      mcp_exposed: validated.mcpExposed,
      confirmation_required: validated.confirmationRequired,
      metadata: a.metadata ?? {},
    },
  });
}

async function capabilityEndpointInvoke(a, db, _p, ctx) {
  const lookup = await db.rpc('atax_mcp_capability_endpoint_get_v1', {
    capability_in: String(a.capability ?? ''),
    endpoint_slug_or_id_in: String(a.endpoint ?? ''),
  });
  if (!lookup || lookup.status !== 'ok' || !lookup.endpoint) {
    return lookup || { status: 'not_found', code: 'ENDPOINT_NOT_FOUND' };
  }
  return invokeCapabilityEndpoint({
    endpoint: lookup.endpoint,
    args: a.arguments ?? {},
    env: ctx?.env ?? {},
    fetcher: ctx?.fetcher ?? fetch,
    confirmed: a.confirmed === true,
  });
}

async function capabilityMcpServersList(a, db) {
  if (db?.__isLocalVisualOverlay) {
    const key = a.capability ? String(a.capability) : null;
    const caps = mergeCapabilitiesWithStore([]);
    const filtered = key ? caps.filter((c) => c.id === key || c.slug === key) : caps;
    return filtered.flatMap((c) =>
      (c.mcpServers || []).map((srv) => ({
        ...srv,
        capability_id: c.id,
        capability_slug: c.slug,
      }))
    );
  }
  return db.rpc('atax_mcp_capability_server_list_v1', {
    capability_in: a.capability ?? null,
  });
}

async function capabilityMcpServerRegister(a, db) {
  assertSlug(a.slug, 'MCP server slug');
  return db.rpc('atax_mcp_capability_server_upsert_v1', {
    capability_in: String(a.capability ?? ''),
    payload: {
      slug: a.slug,
      name: a.name,
      description: a.description ?? '',
      server_uri: a.server_uri,
      transport: a.transport ?? 'streamable-http',
      auth_reference: a.auth_reference ?? null,
      status: a.status ?? 'active',
      metadata: a.metadata ?? {},
    },
  });
}

async function capabilityMcpServerSync(a, db, _p, ctx) {
  let tools = Array.isArray(a.tools) ? a.tools : null;
  if (!tools) {
    const servers = await db.rpc('atax_mcp_capability_server_list_v1', {
      capability_in: String(a.capability ?? ''),
    });
    const target = Array.isArray(servers)
      ? servers.find((s) => s.slug === a.server || s.id === a.server)
      : null;
    if (!target) {
      return { status: 'not_found', code: 'MCP_SERVER_NOT_FOUND' };
    }
    const parsedUri = assertSafePublicHttpsUrl(target.server_uri);
    const { headers: authHeaders } = resolveAuthHeader(target.auth_reference, ctx?.env ?? {});
    const res = await (ctx?.fetcher ?? fetch)(parsedUri.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`External MCP server discovery failed (HTTP ${res.status})`);
    }
    const payload = await res.json();
    tools = Array.isArray(payload?.result?.tools) ? payload.result.tools : [];
  }

  return db.rpc('atax_mcp_capability_server_sync_tools_v1', {
    capability_in: String(a.capability ?? ''),
    server_slug_or_id_in: String(a.server ?? ''),
    tools_in: tools,
  });
}

async function capabilityMcpExportGet(a, db) {
  return db.rpc('atax_mcp_capability_mcp_export_get_v1', {
    export_slug_or_capability_in: String(a.export ?? ''),
  });
}

async function capabilityMcpExportUpsert(a, db) {
  assertSlug(a.slug, 'MCP export slug');
  return db.rpc('atax_mcp_capability_mcp_export_upsert_v1', {
    capability_in: String(a.capability ?? ''),
    payload: {
      slug: a.slug,
      name: a.name,
      description: a.description ?? '',
      transport: a.transport ?? 'streamable-http',
      ...(Array.isArray(a.endpoint_slugs) ? { endpoint_slugs: a.endpoint_slugs } : {}),
      ...(Array.isArray(a.endpoint_ids) ? { endpoint_ids: a.endpoint_ids } : {}),
      enabled: a.enabled ?? true,
      metadata: a.metadata ?? {},
    },
  });
}

async function capabilityTaskHydrate(a, db) {
  return db.rpc('atax_mcp_task_hydrate_v1', {
    task_id_in: String(a.task_id ?? ''),
  });
}

async function capabilityScriptRegister(a, db) {
  const res = registerCapabilityScriptInStore(String(a.capability ?? ''), {
    id: a.id,
    name: a.name,
    path: a.path,
    assetType: a.asset_type,
    executable: a.executable,
    runtime: a.runtime,
    language: a.language,
    inputs: a.inputs,
    outputs: a.outputs,
    description: a.description,
  });
  if (db?.rpc && !db.__isLocalVisualOverlay) {
    try {
      await db.rpc('atax_mcp_capability_script_upsert_v1', {
        capability_in: String(a.capability ?? ''),
        payload: res.script,
      });
    } catch {
      // Brain store overlay keeps script registered cleanly
    }
  }
  return { status: 'ok', ...res };
}

async function capabilityScriptRemove(a) {
  return removeCapabilityScriptInStore(String(a.capability ?? ''), String(a.script ?? ''));
}

async function capabilityRepoRegister(a, db) {
  const res = registerCapabilityRepoInStore(String(a.capability ?? ''), {
    id: a.id,
    slug: a.slug,
    name: a.name,
    repository: a.repository,
    originUrl: a.origin_url,
    branch: a.branch,
    path: a.path,
    role: a.role,
  });
  if (db?.rpc && !db.__isLocalVisualOverlay) {
    try {
      await db.rpc('atax_mcp_capability_repository_upsert_v1', {
        capability_in: String(a.capability ?? ''),
        payload: res.repo,
      });
    } catch {
      // Brain store overlay keeps repository registered cleanly
    }
  }
  return { status: 'ok', ...res };
}

async function capabilityRepoRemove(a) {
  return removeCapabilityRepoInStore(String(a.capability ?? ''), String(a.repo ?? ''));
}

export const capabilityTools = [
  tool(
    'atax_capabilities_search',
    'Search registered ATAX capabilities by name, slug, or description.',
    'atax:read',
    schema({ query: text('Optional search term', 120) }),
    capabilitiesSearch
  ),
  tool(
    'atax_capability_get',
    'Fetch a registered capability and its surface counts by slug or UUID.',
    'atax:read',
    schema({ capability: text('Capability slug or UUID', 120) }, ['capability']),
    capabilityGet
  ),
  tool(
    'atax_capability_resolve',
    'Resolve a capability with all applicable skills, assets, API endpoints, external MCP servers, and MCP exports.',
    'atax:read',
    schema({ capability: text('Capability slug or UUID', 120) }, ['capability']),
    capabilityResolve
  ),
  tool(
    'atax_capability_endpoint_invoke',
    'Invoke an explicitly registered capability API endpoint using server-side auth_reference resolution and confirmation guards.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        endpoint: text('Endpoint slug or UUID', 120),
        arguments: { type: 'object', description: 'Endpoint arguments' },
        confirmed: { type: 'boolean', description: 'Explicit confirmation for write/destructive endpoints' },
      },
      ['capability', 'endpoint']
    ),
    capabilityEndpointInvoke
  ),
  tool(
    'atax_capability_mcp_servers_list',
    'List registered external MCP servers and their synchronized tools, optionally filtered by capability.',
    'atax:read',
    schema({ capability: text('Optional capability slug or UUID', 120) }),
    capabilityMcpServersList
  ),
  tool(
    'atax_capability_mcp_export_get',
    'Retrieve a capability MCP export manifest and its generated MCP tool definitions.',
    'atax:read',
    schema({ export: text('MCP export slug or capability slug/UUID', 120) }, ['export']),
    capabilityMcpExportGet
  ),
  tool(
    'atax_capability_upsert',
    'Create or update a standardized capability in the Supabase ledger with its default definition endpoint (compressed SKILL.md <= 150 words).',
    'atax:write',
    schema(
      {
        slug: text('Capability slug (lowercase kebab)', 120),
        name: text('Capability display name', 200),
        description: text('Description', 4000),
        definition_skill_md: text('Compressed pseudo-code / caveman SKILL.md for default definition endpoint (<= 150 words)', 2000),
        definition_rules_md: text('Optional RULES.md for default definition endpoint (<= 150 words)', 2000),
        status: { type: 'string', enum: ['active', 'disabled', 'deprecated'] },
        metadata: { type: 'object', description: 'Non-secret metadata object' },
        update: { type: 'boolean', description: 'Set true to update an existing capability' },
      },
      ['slug', 'name']
    ),
    capabilityUpsert
  ),
  tool(
    'atax_capability_delete',
    'Delete a capability from the ATAX capability registry.',
    'atax:write',
    schema({ capability: text('Capability slug or UUID', 120) }, ['capability']),
    capabilityDelete
  ),
  tool(
    'atax_capability_skill_attach',
    'Attach an existing canonical skill (and its published assets) to a capability.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        skill_slug: text('Existing canonical skill slug', 120),
        role: text('Relationship role (e.g. primary, supporting)', 60),
        priority: { type: 'integer', minimum: -100, maximum: 1000 },
        metadata: { type: 'object' },
      },
      ['capability', 'skill_slug']
    ),
    capabilitySkillAttach
  ),
  tool(
    'atax_capability_endpoint_register',
    'Register or update a standardized capability endpoint: mandatory SKILL.md (<= 150 words), optional RULES.md (<= 150 words), and at most one mutually exclusive execution binding (none | script | repo | api | mcp).',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        endpoint_role: { type: 'string', enum: [...ENDPOINT_ROLES], description: 'definition (default capability summary, execution_kind=none) or action' },
        slug: text('Endpoint slug (forced to "definition" when endpoint_role=definition)', 120),
        name: text('Endpoint name', 200),
        description: text('Short summary', 2000),
        skill_md: text('Mandatory SKILL.md instructions (<= 150 words, compressed pseudo-code / caveman style)', 2000),
        rules_md: text('Optional RULES.md constraints (<= 150 words)', 2000),
        execution_kind: { type: 'string', enum: [...EXECUTION_KINDS], description: 'Mutually exclusive execution binding kind: none, script, repo, api, or mcp' },
        execution_target: { type: 'object', description: 'Single execution binding payload matching execution_kind (empty for none)' },
        script: { type: 'object', description: 'Shorthand for single Script call binding (mutually exclusive with repo/api/mcp)' },
        repo: { type: 'object', description: 'Shorthand for single Full Repo call binding (mutually exclusive with script/api/mcp)' },
        api: { type: 'object', description: 'Shorthand for single API endpoint call binding (mutually exclusive with script/repo/mcp)' },
        mcp: { type: 'object', description: 'Shorthand for single MCP endpoint call binding (mutually exclusive with script/repo/api)' },
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] },
        url_template: text('HTTPS URL template when execution_kind=api (no embedded credentials)', 2048),
        input_schema: { type: 'object' },
        output_schema: { type: 'object' },
        auth_reference: text('Vault/provider credential reference (never a raw secret)', 160),
        side_effect: { type: 'string', enum: ['read', 'write', 'destructive'] },
        idempotent: { type: 'boolean' },
        mcp_exposed: { type: 'boolean' },
        confirmation_required: { type: 'boolean' },
        metadata: { type: 'object' },
      },
      ['capability', 'slug', 'name', 'skill_md']
    ),
    capabilityEndpointRegister
  ),
  tool(
    'atax_capability_mcp_server_register',
    'Register or update an external MCP server connection on a capability (stores reference only, never secrets).',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        slug: text('MCP server slug', 120),
        name: text('MCP server name', 200),
        description: text('Description', 2000),
        server_uri: text('HTTPS MCP server URI', 2048),
        transport: { type: 'string', enum: ['streamable-http', 'sse'] },
        auth_reference: text('Vault/provider credential reference', 160),
        status: { type: 'string', enum: ['active', 'disabled', 'deprecated'] },
        metadata: { type: 'object' },
      },
      ['capability', 'slug', 'name', 'server_uri']
    ),
    capabilityMcpServerRegister
  ),
  tool(
    'atax_capability_mcp_server_sync',
    'Discover and synchronize tool definitions from an external MCP server or explicit tool list.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        server: text('MCP server slug or UUID', 120),
        tools: { type: 'array', maxItems: 200, items: { type: 'object' }, description: 'Optional pre-fetched tools list; omit to query server tools/list' },
      },
      ['capability', 'server']
    ),
    capabilityMcpServerSync
  ),
  tool(
    'atax_capability_mcp_export_upsert',
    'Create or update a declarative MCP export manifest exposing selected capability endpoints.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or UUID', 120),
        slug: text('Export slug', 120),
        name: text('Export name', 200),
        description: text('Description', 2000),
        transport: { type: 'string', enum: ['streamable-http', 'sse'] },
        endpoint_slugs: { type: 'array', maxItems: 100, items: text('Endpoint slug', 120) },
        endpoint_ids: { type: 'array', maxItems: 100, items: text('Endpoint UUID', 36) },
        enabled: { type: 'boolean' },
        metadata: { type: 'object' },
      },
      ['capability', 'slug', 'name']
    ),
    capabilityMcpExportUpsert
  ),
  tool(
    'atax_capability_task_hydrate',
    'Resolve a task and its parent goal required_capabilities into applicable skills, assets, endpoints, MCP servers, and exports.',
    'atax:read',
    schema({ task_id: text('Task UUID', 36) }, ['task_id']),
    capabilityTaskHydrate
  ),
  tool(
    'atax_capability_script_register',
    'Register or update a script asset on a capability.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or ID', 120),
        id: text('Optional script ID', 120),
        name: text('Script display name', 120),
        path: text('Script path or command entrypoint', 512),
        asset_type: text('Asset type (defaults to script)', 40),
        executable: { type: 'boolean' },
        runtime: text('Target runtime (e.g. node, python, bash)', 60),
        language: text('Language', 60),
        inputs: { type: 'array', maxItems: 32, items: text('Input name', 80) },
        outputs: { type: 'array', maxItems: 32, items: text('Output name', 80) },
        description: text('Description', 1000),
      },
      ['capability', 'name', 'path']
    ),
    capabilityScriptRegister
  ),
  tool(
    'atax_capability_script_remove',
    'Remove a script asset from a capability by script ID or path.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or ID', 120),
        script: text('Script ID or path', 512),
      },
      ['capability', 'script']
    ),
    capabilityScriptRemove
  ),
  tool(
    'atax_capability_repo_register',
    'Register or update a source repository linked to a capability.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or ID', 120),
        id: text('Optional repository entry ID', 120),
        slug: text('Optional repository slug', 120),
        name: text('Display name', 160),
        repository: text('Repository identifier (e.g. owner/repo)', 240),
        origin_url: text('HTTPS repository URL', 512),
        branch: text('Branch name (defaults to main)', 80),
        path: text('Subdirectory path', 256),
        role: text('Repository role', 80),
      },
      ['capability', 'repository']
    ),
    capabilityRepoRegister
  ),
  tool(
    'atax_capability_repo_remove',
    'Remove a linked repository from a capability by repository ID, slug, or owner/repo.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or ID', 120),
        repo: text('Repository ID, slug, or owner/repo', 240),
      },
      ['capability', 'repo']
    ),
    capabilityRepoRemove
  ),
  tool(
    'atax_capability_artifact_upsert',
    'Create or update a typed artifact (skill, script, CI workflow YAML for CircleCI/Semaphore/Buildkite, config, or template) on a module or custom Capability in Supabase.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug or ID (e.g. module-hydra, module-terra, module-ferna)', 120),
        slug: text('Artifact slug (unique within capability)', 120),
        name: text('Human-readable artifact name', 160),
        description: text('Artifact description', 512),
        artifact_kind: { type: 'string', enum: ['skill', 'script', 'ci_workflow_yaml', 'config', 'template'] },
        ci_provider: text('Target CI/compute provider (e.g. circleci, semaphore, buildkite, appveyor, daytona)', 64),
        file_path: text('Repository/pipeline file path (e.g. .circleci/hydra-sync-mirror.yml)', 256),
        media_type: text('MIME type (defaults to text/yaml)', 80),
        content: { type: 'string', minLength: 1, maxLength: 65536, description: 'Artifact YAML/script/skill content (supports {{VAR}} placeholders)' },
        variables_schema: { type: 'object', description: 'Optional JSON schema of template variables' },
        metadata: { type: 'object', description: 'Optional metadata (e.g. forbid_github_ci, non_repo_ci)' },
      },
      ['capability', 'slug', 'content']
    ),
    async (args, db) => {
      if (!db || typeof db.rpc !== 'function') {
        throw new Error('Supabase capability artifact RPC is not configured.');
      }
      return db.rpc('atax_mcp_capability_artifact_upsert_v1', {
        capability_in: args.capability,
        payload: {
          slug: args.slug,
          name: args.name || args.slug,
          description: args.description || '',
          artifact_kind: args.artifact_kind || 'ci_workflow_yaml',
          ci_provider: args.ci_provider || null,
          file_path: args.file_path || null,
          media_type: args.media_type || 'text/yaml',
          content: args.content,
          variables_schema: args.variables_schema || {},
          metadata: args.metadata || {},
        },
      });
    }
  ),
  tool(
    'atax_capability_artifacts_list',
    'List stored capability artifacts (skills, scripts, CI workflow YAML files) for a module or custom Capability.',
    'atax:read',
    schema({
      capability: text('Optional capability slug or ID (e.g. module-hydra, module-terra)', 120),
      artifact_kind: { type: 'string', enum: ['skill', 'script', 'ci_workflow_yaml', 'config', 'template'] },
      ci_provider: text('Optional CI provider filter (e.g. circleci, semaphore, buildkite)', 64),
    }),
    async (args, db) => listCapabilityArtifacts(db, {
      capability: args?.capability || null,
      artifactKind: args?.artifact_kind || null,
      ciProvider: args?.ci_provider || null,
    })
  ),
  tool(
    'atax_capability_artifact_dispatch',
    'Thin-orchestrator dispatch: select a Capability CI workflow YAML artifact from Supabase, render variables, and dispatch it to external non-repo CI (CircleCI, Semaphore, Buildkite, AppVeyor) without running bulk work inside Cloudflare Workers.',
    'atax:write',
    schema(
      {
        capability: text('Capability slug (e.g. module-hydra, module-terra)', 120),
        artifact_slug: text('Optional specific artifact slug', 120),
        repository: text('Target repository owner/name', 200),
        ref: text('Git branch or commit ref (defaults to main)', 120),
        variables: { type: 'object', description: 'Template variables to render into the workflow artifact' },
        preferred_ci_providers: { type: 'array', items: { type: 'string', maxLength: 64 }, description: 'Preferred external CI providers (defaults to CircleCI, Semaphore, Buildkite, AppVeyor)' },
        forbid_github_ci: { type: 'boolean', description: 'Forbid GitHub Actions CI (automatically true for module-terra / burrow_deploy)' },
        workload_type: text('Optional workload type (e.g. hydra_sync, burrow_deploy)', 64),
      },
      ['capability']
    ),
    async (args, db, principal, ctx) => {
      const effectivePrincipal = principal || ctx?.principal || null;
      const resolvedAccounts = Array.isArray(ctx?.ciAccounts) && ctx.ciAccounts.length > 0
        ? ctx.ciAccounts
        : (ctx?.env && effectivePrincipal ? buildUnifiedAccounts(ctx.env, effectivePrincipal, []) : []);
      const resolvedCredentialLookup = typeof ctx?.credentialLookup === 'function'
        ? ctx.credentialLookup
        : (ctx?.env && effectivePrincipal
            ? (prov, alias) => resolveUnifiedCredential(ctx.env, effectivePrincipal, prov, alias)
            : null);

      const vars = { ...(args.variables && typeof args.variables === 'object' ? args.variables : {}) };
      const capLower = String(args.capability || '').trim().toLowerCase();
      const targetRepo = String(vars.TARGET_REPOSITORY || vars.target_repository || args.repository || (capLower === 'module-hydra' ? 'dinilmusick/ATAX' : '')).trim();
      if (targetRepo && !vars.TARGET_REPOSITORY) vars.TARGET_REPOSITORY = targetRepo;

      let parameters = null;
      if (capLower === 'module-hydra') {
        const maxRepos = Math.max(1, Math.min(200, Math.floor(Number(vars.MAX_REPOS || vars.max_repos || 50))));
        vars.MAX_REPOS = maxRepos;
        let driveId = String(vars.DRIVE_ID || vars.drive_id || '').trim();
        if (!driveId && db && typeof db.request === 'function') {
          try {
            const driveRows = await db.request('hydra_drives?select=drive_id&order=updated_at.desc&limit=1', { method: 'GET' });
            if (Array.isArray(driveRows) && driveRows[0]?.drive_id) {
              driveId = String(driveRows[0].drive_id).trim();
            }
          } catch {
            // Optional fallback lookup; proceed without failing dispatch.
          }
        }
        if (driveId) vars.DRIVE_ID = driveId;

        const githubAccount = String(vars.GITHUB_ACCOUNT || vars.github_account || 'DINILMUSICK').toUpperCase();
        const gitlabAccount = String(vars.GITLAB_ACCOUNT || vars.gitlab_account || 'TODADJP').toUpperCase();
        const b2Account = String(vars.B2_ACCOUNT || vars.b2_account || 'TODADJP').toUpperCase();
        const b2Bucket = String(vars.B2_BUCKET || vars.b2_bucket || 'atax-github-backups').trim();
        const isB2 = String(args.artifact_slug || '').toLowerCase().includes('b2') || String(args.workload_type || '').toLowerCase() === 'hydra_b2_backup';
        const ataxJob = isB2 ? 'hydra_b2_backup' : 'hydra_gitlab_mirror';
        vars.GITHUB_ACCOUNT = githubAccount;
        vars.GITLAB_ACCOUNT = gitlabAccount;
        vars.B2_BUCKET = b2Bucket;
        vars.ATAX_JOB = ataxJob;

        if (!vars.ATAX_VAULT_LEASE_TOKEN && !vars.atax_vault_lease_token) {
          const hasSigningSecret = Boolean(
            ctx?.env?.ATAX_VAULT_LEASE_SIGNING_SECRET ||
            ctx?.env?.MCP_SHARED_TOKEN_SHA256 ||
            ctx?.env?.ATAX_SUPABASE_SECRET_KEY ||
            ctx?.env?.SUPABASE_SERVICE_ROLE_KEY ||
            ctx?.env?.ATAX_PROXY_SHARED_TOKEN
          );
          if (hasSigningSecret) {
            const vaultGrants = [
              { envVar: 'HYDRA_GITHUB_TOKEN', provider: 'github', alias: githubAccount, field: 'token' },
              ...(isB2
                ? [
                    { envVar: 'HYDRA_B2_KEY_ID', provider: 'backblaze_b2', alias: b2Account, field: 'accountId' },
                    { envVar: 'HYDRA_B2_APP_KEY', provider: 'backblaze_b2', alias: b2Account, field: 'token' },
                  ]
                : [
                    { envVar: 'HYDRA_GITLAB_TOKEN', provider: 'gitlab', alias: gitlabAccount, field: 'token' },
                  ]),
            ];
            const vaultLease = await mintVaultCredentialLease({
              env: ctx.env,
              principal: effectivePrincipal,
              scope: ataxJob,
              jobId: `cad_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
              grants: vaultGrants,
            });
            if (vaultLease) {
              vars.ATAX_VAULT_BROKER_URL = vaultLease.brokerUrl;
              vars.ATAX_VAULT_LEASE_TOKEN = vaultLease.leaseToken;
            }
          }
        }
        parameters = {
          atax_job: ataxJob,
          atax_vault_broker_url: String(vars.ATAX_VAULT_BROKER_URL || vars.atax_vault_broker_url || ''),
          atax_vault_lease_token: String(vars.ATAX_VAULT_LEASE_TOKEN || vars.atax_vault_lease_token || ''),
          target_repository: targetRepo,
          github_account: githubAccount,
          b2_bucket: b2Bucket,
          drive_id: driveId,
          max_repos: maxRepos,
        };
      }

      return dispatchCapabilityArtifactToCi({
        db,
        accounts: resolvedAccounts,
        credentialLookup: resolvedCredentialLookup,
        capability: args.capability,
        artifactSlug: args.artifact_slug || null,
        variables: vars,
        parameters,
        repository: targetRepo || args.repository || '',
        ref: args.ref || 'main',
        preferredCiProviders: Array.isArray(args.preferred_ci_providers) ? args.preferred_ci_providers : NON_REPO_CI_PROVIDERS,
        forbidGitHubCi: Boolean(args.forbid_github_ci),
        workloadType: args.workload_type || null,
        fetcher: typeof ctx?.fetcher === 'function' ? ctx.fetcher : fetch,
      });
    }
  ),
];
