import nacl from './vendor/sealed-box.mjs';
import tweetnacl from './vendor/tweetnacl-sealed-box.cjs';
import blake from './vendor/blake2b.cjs';
import { isOwnerPrincipal, resolveUnifiedCredential, resolveProviderAccount } from './provider-accounts.mjs';

/**
 * General, secure server-side secret writing & syncing system for ATAX.
 *
 * Security invariants:
 * - Strictly owner-only (`isOwnerPrincipal(env, principal)`).
 * - Never returns, logs, or echoes raw secret values in responses or error messages.
 * - Supports referencing existing ATAX Vault provider credentials directly by
 *   `(provider, alias)` so tokens stay strictly server-side, generating
 *   cryptographically random secrets server-side, or writing caller-supplied values.
 * - Encrypts GitHub secrets server-side using libsodium sealed box (`crypto_box_seal`)
 *   against the target repository/environment public key before transmission.
 */

const GITHUB_API = 'https://api.github.com';
const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';
const VERCEL_API = 'https://api.vercel.com';
const SUPABASE_API = 'https://api.supabase.com/v1';

const REPO_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const SECRET_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const SUPABASE_REF_RE = /^[a-z0-9]{20}$/;
const ENV_NAME_RE = /^[A-Za-z0-9_.\- /]{1,255}$/;
const TARGETS = Object.freeze([
  'github_actions_repo',
  'github_actions_env',
  'github_dependabot_repo',
  'cloudflare_worker',
  'vercel_env',
  'supabase_edge',
]);

const tool = (name, description, scope, inputSchema, invoke) => ({ name, description, scope, inputSchema, invoke });
const schema = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(String(b64 || ''));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256Prefix(value) {
  const data = new TextEncoder().encode(String(value));
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle && typeof globalThis.crypto.subtle.digest === 'function') {
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data));
    return bytesToHex(digest).slice(0, 12);
  }
  return bytesToHex(blake.blake2b(data, null, 16)).slice(0, 12);
}

function scrubSecret(message, secretValue) {
  let text = String(message || 'Secret operation failed');
  if (typeof secretValue === 'string' && secretValue.length >= 4) {
    text = text.split(secretValue).join('[REDACTED]');
  }
  return text;
}

function assertOwner(env, principal) {
  if (!isOwnerPrincipal(env, principal)) {
    throw new Error('Secret management is restricted to the authenticated ATAX owner.');
  }
}

function parseRepository(raw) {
  const repo = String(raw || '').trim();
  if (!REPO_RE.test(repo) || repo.includes('..')) {
    throw new Error('Valid GitHub repository (owner/name) is required.');
  }
  return repo;
}

function assertSecretName(raw) {
  const name = String(raw || '').trim();
  if (!SECRET_NAME_RE.test(name)) {
    throw new Error('Valid secret_name matching ^[A-Za-z_][A-Za-z0-9_]{0,127}$ is required.');
  }
  return name;
}

function resolveSecretSource(env, principal, source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error('source object is required (kind: provider_account, generated, or literal).');
  }
  const kind = String(source.kind || '').trim();
  if (kind === 'provider_account') {
    const provider = String(source.provider || '').trim().toLowerCase();
    const alias = source.alias === undefined || source.alias === null ? undefined : String(source.alias).trim();
    const field = String(source.field || 'token').trim().toLowerCase();
    if (!provider) throw new Error('source.provider is required for provider_account source.');
    if (field !== 'token' && field !== 'user_token') {
      throw new Error('source.field must be "token" or "user_token".');
    }
    const resolved = resolveUnifiedCredential(env, principal, provider, alias);
    let value = resolved.token;
    if (field === 'user_token') {
      const cfUserToken = env['CF_USER_TOKEN_' + resolved.alias] || resolved.metadata?.user_token;
      if (typeof cfUserToken !== 'string' || !cfUserToken.trim()) {
        throw new Error(`No user_token configured for ${resolved.provider}:${resolved.alias}.`);
      }
      value = cfUserToken.trim();
    }
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`Resolved vault credential for ${resolved.provider}:${resolved.alias} is empty.`);
    }
    return {
      value,
      sourceKind: 'provider_account',
      sourceSummary: `${resolved.provider}:${resolved.alias}` + (field === 'user_token' ? ' (user_token)' : ''),
    };
  }
  if (kind === 'generated') {
    const byteCount = source.bytes === undefined ? 32 : Number(source.bytes);
    if (!Number.isInteger(byteCount) || byteCount < 16 || byteCount > 64) {
      throw new Error('source.bytes must be an integer between 16 and 64.');
    }
    const encoding = String(source.encoding || 'base64url').trim().toLowerCase();
    if (encoding !== 'hex' && encoding !== 'base64url') {
      throw new Error('source.encoding must be "hex" or "base64url".');
    }
    const buf = typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function'
      ? globalThis.crypto.getRandomValues(new Uint8Array(byteCount))
      : tweetnacl.randomBytes(byteCount);
    const value = encoding === 'hex' ? bytesToHex(buf) : bytesToBase64Url(buf);
    return {
      value,
      sourceKind: 'generated',
      sourceSummary: `generated:${encoding}:${byteCount}B`,
    };
  }
  if (kind === 'literal') {
    if (typeof source.value !== 'string' || !source.value.length || source.value.length > 8192) {
      throw new Error('source.value must be a non-empty string up to 8192 characters.');
    }
    return {
      value: source.value,
      sourceKind: 'literal',
      sourceSummary: `literal:${source.value.length}chars`,
    };
  }
  throw new Error('Unsupported source.kind. Use "provider_account", "generated", or "literal".');
}

async function githubRequest(fetcher, path, token, { method = 'GET', body } = {}) {
  const res = await fetcher(GITHUB_API + path, {
    method,
    redirect: 'manual',
    headers: {
      authorization: 'Bearer ' + token,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'atax-mcp-secret-writer',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data = null;
  if (res.status !== 204) {
    try { data = await res.json(); } catch {}
  }
  return { status: res.status, ok: res.ok, data };
}

async function jsonRequest(fetcher, url, token, { method = 'GET', body } = {}) {
  const res = await fetcher(url, {
    method,
    redirect: 'manual',
    headers: {
      authorization: 'Bearer ' + token,
      accept: 'application/json',
      'user-agent': 'atax-mcp-secret-writer',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data = null;
  if (res.status !== 204) {
    try { data = await res.json(); } catch {}
  }
  return { status: res.status, ok: res.ok, data };
}

function githubSecretsBasePath(target, repository, environmentName) {
  if (target === 'github_actions_repo') {
    return `/repos/${repository}/actions/secrets`;
  }
  if (target === 'github_dependabot_repo') {
    return `/repos/${repository}/dependabot/secrets`;
  }
  if (target === 'github_actions_env') {
    const envName = String(environmentName || '').trim();
    if (!ENV_NAME_RE.test(envName)) {
      throw new Error('Valid environment_name is required for github_actions_env.');
    }
    return `/repos/${repository}/environments/${encodeURIComponent(envName)}/secrets`;
  }
  throw new Error(`Unsupported GitHub secret target: ${target}`);
}

function resolveCloudflareAccountId(env, selected, explicitId) {
  const raw = explicitId ?? env['CLOUDFLARE_ACCOUNT_ID_' + selected.alias];
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!id || !ID_RE.test(id)) {
    throw new Error(`Cloudflare account_id is required (or configure CLOUDFLARE_ACCOUNT_ID_${selected.alias}).`);
  }
  return id;
}

function resolveVercelTeamId(env, selected, explicitTeamId) {
  const raw = explicitTeamId ?? env['VERCEL_TEAM_ID_' + selected.alias];
  const id = typeof raw === 'string' ? raw.trim() : '';
  return id && ID_RE.test(id) ? id : null;
}

async function listTargetSecrets(args, _db, principal, ctx) {
  assertOwner(ctx.env, principal);
  const target = String(args.target || '').trim();
  if (!TARGETS.includes(target)) {
    throw new Error(`Unsupported target. Expected one of: ${TARGETS.join(', ')}`);
  }

  if (target === 'github_actions_repo' || target === 'github_actions_env' || target === 'github_dependabot_repo') {
    const repository = parseRepository(args.repository);
    const selected = resolveProviderAccount(ctx.env, principal, 'github', args.account);
    const basePath = githubSecretsBasePath(target, repository, args.environment_name);
    const res = await githubRequest(ctx.fetcher, `${basePath}?per_page=100`, selected.token);
    if (!res.ok) {
      const msg = res.data?.message || 'GitHub secrets list failed';
      throw new Error(`GitHub secrets list failed (HTTP ${res.status}: ${msg})`);
    }
    const secrets = Array.isArray(res.data?.secrets)
      ? res.data.secrets.map((item) => ({
          name: item.name,
          created_at: item.created_at ?? null,
          updated_at: item.updated_at ?? null,
        }))
      : [];
    return {
      operation: 'secret_list',
      target,
      account: selected.alias,
      destination: target === 'github_actions_env' ? `${repository} (env: ${args.environment_name})` : repository,
      total_count: typeof res.data?.total_count === 'number' ? res.data.total_count : secrets.length,
      secrets,
    };
  }

  if (target === 'cloudflare_worker') {
    const selected = resolveProviderAccount(ctx.env, principal, 'cloudflare', args.account);
    const accountId = resolveCloudflareAccountId(ctx.env, selected, args.account_id);
    const scriptId = String(args.script_id || '').trim();
    if (!ID_RE.test(scriptId)) throw new Error('Valid script_id is required for cloudflare_worker.');
    const url = `${CLOUDFLARE_API}/accounts/${encodeURIComponent(accountId)}/workers/scripts/${encodeURIComponent(scriptId)}/secrets`;
    const res = await jsonRequest(ctx.fetcher, url, selected.token);
    if (!res.ok || res.data?.success === false) {
      const msg = res.data?.errors?.[0]?.message || 'Cloudflare Worker secrets list failed';
      throw new Error(`Cloudflare Worker secrets list failed (HTTP ${res.status}: ${msg})`);
    }
    const secrets = Array.isArray(res.data?.result)
      ? res.data.result.map((item) => ({ name: item.name, type: item.type ?? null }))
      : [];
    return {
      operation: 'secret_list',
      target,
      account: selected.alias,
      destination: `${accountId}/${scriptId}`,
      total_count: secrets.length,
      secrets,
    };
  }

  if (target === 'vercel_env') {
    const selected = resolveProviderAccount(ctx.env, principal, 'vercel', args.account);
    const projectId = String(args.project_id_or_name || '').trim();
    if (!ID_RE.test(projectId)) throw new Error('Valid project_id_or_name is required for vercel_env.');
    const teamId = resolveVercelTeamId(ctx.env, selected, args.team_id);
    const qs = teamId ? `?teamId=${encodeURIComponent(teamId)}` : '';
    const url = `${VERCEL_API}/v9/projects/${encodeURIComponent(projectId)}/env${qs}`;
    const res = await jsonRequest(ctx.fetcher, url, selected.token);
    if (!res.ok) {
      const msg = res.data?.error?.message || 'Vercel env list failed';
      throw new Error(`Vercel env list failed (HTTP ${res.status}: ${msg})`);
    }
    const envs = Array.isArray(res.data?.envs)
      ? res.data.envs.map((item) => ({
          id: item.id ?? null,
          name: item.key,
          type: item.type ?? null,
          target: Array.isArray(item.target) ? item.target : [],
          updated_at: item.updatedAt ?? null,
        }))
      : [];
    return {
      operation: 'secret_list',
      target,
      account: selected.alias,
      destination: projectId,
      total_count: envs.length,
      secrets: envs,
    };
  }

  if (target === 'supabase_edge') {
    const selected = resolveProviderAccount(ctx.env, principal, 'supabase', args.account);
    const projectRef = String(args.project_ref || '').trim();
    if (!SUPABASE_REF_RE.test(projectRef)) throw new Error('Valid 20-character project_ref is required for supabase_edge.');
    const url = `${SUPABASE_API}/projects/${encodeURIComponent(projectRef)}/secrets`;
    const res = await jsonRequest(ctx.fetcher, url, selected.token);
    if (!res.ok) {
      const msg = res.data?.message || 'Supabase secrets list failed';
      throw new Error(`Supabase secrets list failed (HTTP ${res.status}: ${msg})`);
    }
    const secrets = Array.isArray(res.data)
      ? res.data.map((item) => ({ name: item.name, updated_at: item.updated_at ?? null }))
      : [];
    return {
      operation: 'secret_list',
      target,
      account: selected.alias,
      destination: projectRef,
      total_count: secrets.length,
      secrets,
    };
  }

  throw new Error(`Unsupported target: ${target}`);
}

async function writeTargetSecret(args, _db, principal, ctx) {
  assertOwner(ctx.env, principal);
  const target = String(args.target || '').trim();
  if (!TARGETS.includes(target)) {
    throw new Error(`Unsupported target. Expected one of: ${TARGETS.join(', ')}`);
  }
  const secretName = assertSecretName(args.secret_name);
  const resolvedSource = resolveSecretSource(ctx.env, principal, args.source);
  const secretValue = resolvedSource.value;
  const fingerprint = await sha256Prefix(secretValue);
  const shouldVerify = args.verify !== false;

  try {
    if (target === 'github_actions_repo' || target === 'github_actions_env' || target === 'github_dependabot_repo') {
      const repository = parseRepository(args.repository);
      const selected = resolveProviderAccount(ctx.env, principal, 'github', args.account);
      const basePath = githubSecretsBasePath(target, repository, args.environment_name);

      const pubKeyRes = await githubRequest(ctx.fetcher, `${basePath}/public-key`, selected.token);
      if (!pubKeyRes.ok || !pubKeyRes.data?.key || !pubKeyRes.data?.key_id) {
        const msg = pubKeyRes.data?.message || 'Unable to fetch GitHub Actions public key';
        throw new Error(`GitHub public-key fetch failed (HTTP ${pubKeyRes.status}: ${msg})`);
      }

      const publicKey = base64ToBytes(pubKeyRes.data.key);
      const encrypted = nacl.seal(new TextEncoder().encode(secretValue), publicKey);
      const putRes = await githubRequest(
        ctx.fetcher,
        `${basePath}/${encodeURIComponent(secretName)}`,
        selected.token,
        {
          method: 'PUT',
          body: {
            encrypted_value: bytesToBase64(encrypted),
            key_id: String(pubKeyRes.data.key_id),
          },
        }
      );
      if (!putRes.ok) {
        const msg = putRes.data?.message || 'GitHub secret write failed';
        throw new Error(`GitHub secret write failed (HTTP ${putRes.status}: ${msg})`);
      }

      let verified = false;
      let updatedAt = null;
      if (shouldVerify) {
        const checkRes = await githubRequest(ctx.fetcher, `${basePath}/${encodeURIComponent(secretName)}`, selected.token);
        if (checkRes.ok && checkRes.data?.name === secretName) {
          verified = true;
          updatedAt = checkRes.data.updated_at ?? null;
        }
      }

      return {
        operation: 'secret_write',
        target,
        account: selected.alias,
        destination: target === 'github_actions_env' ? `${repository} (env: ${args.environment_name})` : repository,
        secret_name: secretName,
        source_kind: resolvedSource.sourceKind,
        source_summary: resolvedSource.sourceSummary,
        sha256_prefix: fingerprint,
        key_id: String(pubKeyRes.data.key_id),
        http_status: putRes.status,
        written: true,
        verified,
        updated_at: updatedAt || new Date().toISOString(),
      };
    }

    if (target === 'cloudflare_worker') {
      const selected = resolveProviderAccount(ctx.env, principal, 'cloudflare', args.account);
      const accountId = resolveCloudflareAccountId(ctx.env, selected, args.account_id);
      const scriptId = String(args.script_id || '').trim();
      if (!ID_RE.test(scriptId)) throw new Error('Valid script_id is required for cloudflare_worker.');
      const url = `${CLOUDFLARE_API}/accounts/${encodeURIComponent(accountId)}/workers/scripts/${encodeURIComponent(scriptId)}/secrets`;
      const putRes = await jsonRequest(ctx.fetcher, url, selected.token, {
        method: 'PUT',
        body: { name: secretName, text: secretValue, type: 'secret_text' },
      });
      if (!putRes.ok || putRes.data?.success === false) {
        const msg = putRes.data?.errors?.[0]?.message || 'Cloudflare Worker secret write failed';
        throw new Error(`Cloudflare Worker secret write failed (HTTP ${putRes.status}: ${msg})`);
      }

      let verified = false;
      if (shouldVerify) {
        const listRes = await jsonRequest(ctx.fetcher, url, selected.token);
        if (listRes.ok && Array.isArray(listRes.data?.result)) {
          verified = listRes.data.result.some((item) => item?.name === secretName);
        }
      }

      return {
        operation: 'secret_write',
        target,
        account: selected.alias,
        destination: `${accountId}/${scriptId}`,
        secret_name: secretName,
        source_kind: resolvedSource.sourceKind,
        source_summary: resolvedSource.sourceSummary,
        sha256_prefix: fingerprint,
        http_status: putRes.status,
        written: true,
        verified,
        updated_at: new Date().toISOString(),
      };
    }

    if (target === 'vercel_env') {
      const selected = resolveProviderAccount(ctx.env, principal, 'vercel', args.account);
      const projectId = String(args.project_id_or_name || '').trim();
      if (!ID_RE.test(projectId)) throw new Error('Valid project_id_or_name is required for vercel_env.');
      const teamId = resolveVercelTeamId(ctx.env, selected, args.team_id);
      const qs = teamId ? `?upsert=true&teamId=${encodeURIComponent(teamId)}` : '?upsert=true';
      const url = `${VERCEL_API}/v10/projects/${encodeURIComponent(projectId)}/env${qs}`;
      const envTargets = Array.isArray(args.env_targets) && args.env_targets.length
        ? args.env_targets.map(String)
        : ['production', 'preview', 'development'];
      const envType = args.env_type ? String(args.env_type) : 'encrypted';
      const postRes = await jsonRequest(ctx.fetcher, url, selected.token, {
        method: 'POST',
        body: {
          key: secretName,
          value: secretValue,
          type: envType,
          target: envTargets,
        },
      });
      if (!postRes.ok) {
        const msg = postRes.data?.error?.message || 'Vercel env secret write failed';
        throw new Error(`Vercel env secret write failed (HTTP ${postRes.status}: ${msg})`);
      }

      let verified = false;
      if (shouldVerify) {
        const listQs = teamId ? `?teamId=${encodeURIComponent(teamId)}` : '';
        const listRes = await jsonRequest(ctx.fetcher, `${VERCEL_API}/v9/projects/${encodeURIComponent(projectId)}/env${listQs}`, selected.token);
        if (listRes.ok && Array.isArray(listRes.data?.envs)) {
          verified = listRes.data.envs.some((item) => item?.key === secretName);
        }
      }

      return {
        operation: 'secret_write',
        target,
        account: selected.alias,
        destination: projectId,
        secret_name: secretName,
        env_targets: envTargets,
        source_kind: resolvedSource.sourceKind,
        source_summary: resolvedSource.sourceSummary,
        sha256_prefix: fingerprint,
        http_status: postRes.status,
        written: true,
        verified,
        updated_at: new Date().toISOString(),
      };
    }

    if (target === 'supabase_edge') {
      const selected = resolveProviderAccount(ctx.env, principal, 'supabase', args.account);
      const projectRef = String(args.project_ref || '').trim();
      if (!SUPABASE_REF_RE.test(projectRef)) throw new Error('Valid 20-character project_ref is required for supabase_edge.');
      const url = `${SUPABASE_API}/projects/${encodeURIComponent(projectRef)}/secrets`;
      const postRes = await jsonRequest(ctx.fetcher, url, selected.token, {
        method: 'POST',
        body: [{ name: secretName, value: secretValue }],
      });
      if (!postRes.ok) {
        const msg = postRes.data?.message || 'Supabase Edge secret write failed';
        throw new Error(`Supabase Edge secret write failed (HTTP ${postRes.status}: ${msg})`);
      }

      let verified = false;
      if (shouldVerify) {
        const listRes = await jsonRequest(ctx.fetcher, url, selected.token);
        if (listRes.ok && Array.isArray(listRes.data)) {
          verified = listRes.data.some((item) => item?.name === secretName);
        }
      }

      return {
        operation: 'secret_write',
        target,
        account: selected.alias,
        destination: projectRef,
        secret_name: secretName,
        source_kind: resolvedSource.sourceKind,
        source_summary: resolvedSource.sourceSummary,
        sha256_prefix: fingerprint,
        http_status: postRes.status,
        written: true,
        verified,
        updated_at: new Date().toISOString(),
      };
    }

    throw new Error(`Unsupported target: ${target}`);
  } catch (err) {
    throw new Error(scrubSecret(err instanceof Error ? err.message : String(err), secretValue));
  }
}

async function deleteTargetSecret(args, _db, principal, ctx) {
  assertOwner(ctx.env, principal);
  const target = String(args.target || '').trim();
  const secretName = assertSecretName(args.secret_name);

  if (target === 'github_actions_repo' || target === 'github_actions_env' || target === 'github_dependabot_repo') {
    const repository = parseRepository(args.repository);
    const selected = resolveProviderAccount(ctx.env, principal, 'github', args.account);
    const basePath = githubSecretsBasePath(target, repository, args.environment_name);
    const res = await githubRequest(ctx.fetcher, `${basePath}/${encodeURIComponent(secretName)}`, selected.token, {
      method: 'DELETE',
    });
    if (!res.ok && res.status !== 404) {
      const msg = res.data?.message || 'GitHub secret delete failed';
      throw new Error(`GitHub secret delete failed (HTTP ${res.status}: ${msg})`);
    }
    return {
      operation: 'secret_delete',
      target,
      account: selected.alias,
      destination: target === 'github_actions_env' ? `${repository} (env: ${args.environment_name})` : repository,
      secret_name: secretName,
      deleted: true,
      http_status: res.status,
    };
  }

  if (target === 'cloudflare_worker') {
    const selected = resolveProviderAccount(ctx.env, principal, 'cloudflare', args.account);
    const accountId = resolveCloudflareAccountId(ctx.env, selected, args.account_id);
    const scriptId = String(args.script_id || '').trim();
    if (!ID_RE.test(scriptId)) throw new Error('Valid script_id is required for cloudflare_worker.');
    const url = `${CLOUDFLARE_API}/accounts/${encodeURIComponent(accountId)}/workers/scripts/${encodeURIComponent(scriptId)}/secrets/${encodeURIComponent(secretName)}`;
    const res = await jsonRequest(ctx.fetcher, url, selected.token, { method: 'DELETE' });
    if (!res.ok || res.data?.success === false) {
      const msg = res.data?.errors?.[0]?.message || 'Cloudflare Worker secret delete failed';
      throw new Error(`Cloudflare Worker secret delete failed (HTTP ${res.status}: ${msg})`);
    }
    return {
      operation: 'secret_delete',
      target,
      account: selected.alias,
      destination: `${accountId}/${scriptId}`,
      secret_name: secretName,
      deleted: true,
      http_status: res.status,
    };
  }

  if (target === 'supabase_edge') {
    const selected = resolveProviderAccount(ctx.env, principal, 'supabase', args.account);
    const projectRef = String(args.project_ref || '').trim();
    if (!SUPABASE_REF_RE.test(projectRef)) throw new Error('Valid 20-character project_ref is required for supabase_edge.');
    const url = `${SUPABASE_API}/projects/${encodeURIComponent(projectRef)}/secrets`;
    const res = await jsonRequest(ctx.fetcher, url, selected.token, {
      method: 'DELETE',
      body: [secretName],
    });
    if (!res.ok) {
      const msg = res.data?.message || 'Supabase Edge secret delete failed';
      throw new Error(`Supabase Edge secret delete failed (HTTP ${res.status}: ${msg})`);
    }
    return {
      operation: 'secret_delete',
      target,
      account: selected.alias,
      destination: projectRef,
      secret_name: secretName,
      deleted: true,
      http_status: res.status,
    };
  }

  throw new Error('atax_secret_delete supports github_actions_repo, github_actions_env, github_dependabot_repo, cloudflare_worker, and supabase_edge (for Vercel use atax_vercel_env_delete).');
}

const targetEnum = {
  type: 'string',
  enum: [...TARGETS],
  description: 'Destination secret store: github_actions_repo, github_actions_env, github_dependabot_repo, cloudflare_worker, vercel_env, or supabase_edge.',
};

const commonTargetProps = {
  target: targetEnum,
  account: { type: 'string', maxLength: 48, description: 'Target provider account alias in the ATAX Vault (e.g. RICHARDNALLASOPARA, TODADJP).' },
  repository: { type: 'string', maxLength: 205, description: 'GitHub owner/repo (required for github_* targets).' },
  environment_name: { type: 'string', maxLength: 255, description: 'GitHub Actions environment name (required for github_actions_env).' },
  account_id: { type: 'string', maxLength: 128, description: 'Optional Cloudflare account ID (defaults to CLOUDFLARE_ACCOUNT_ID_<ALIAS>).' },
  script_id: { type: 'string', maxLength: 128, description: 'Cloudflare Worker script name (required for cloudflare_worker).' },
  project_id_or_name: { type: 'string', maxLength: 128, description: 'Vercel project ID or name (required for vercel_env).' },
  team_id: { type: 'string', maxLength: 128, description: 'Optional Vercel team ID.' },
  project_ref: { type: 'string', minLength: 20, maxLength: 20, description: '20-char Supabase project ref (required for supabase_edge).' },
};

export const secretWriterTools = [
  tool(
    'atax_secret_list',
    'List secret names and metadata (never raw values) on a GitHub Actions repo/environment, Dependabot repo, Cloudflare Worker, Vercel project, or Supabase Edge project.',
    'atax:read',
    schema(commonTargetProps, ['target']),
    listTargetSecrets
  ),
  tool(
    'atax_secret_write',
    'Securely write or sync a secret server-side into GitHub Actions (repo or environment), Dependabot, Cloudflare Workers, Vercel, or Supabase Edge without ever exposing raw vault secrets to MCP clients. Supports vault provider_account references, server-side generated random secrets, or literal values; encrypts GitHub secrets with libsodium sealed box.',
    'atax:write',
    schema({
      ...commonTargetProps,
      secret_name: { type: 'string', minLength: 1, maxLength: 128, description: 'Destination secret name (e.g. PUBLIC_RELEASES_TOKEN).' },
      source: {
        type: 'object',
        description: 'Secret value source resolved strictly server-side: { kind: "provider_account", provider, alias, field? } | { kind: "generated", bytes?, encoding? } | { kind: "literal", value }.',
        properties: {
          kind: { type: 'string', enum: ['provider_account', 'generated', 'literal'] },
          provider: { type: 'string', maxLength: 64 },
          alias: { type: 'string', maxLength: 48 },
          field: { type: 'string', enum: ['token', 'user_token'] },
          bytes: { type: 'integer', minimum: 16, maximum: 64 },
          encoding: { type: 'string', enum: ['hex', 'base64url'] },
          value: { type: 'string', minLength: 1, maxLength: 8192 },
        },
        required: ['kind'],
        additionalProperties: false,
      },
      env_targets: {
        type: 'array',
        maxItems: 5,
        items: { type: 'string', maxLength: 32 },
        description: 'Vercel target environments (default ["production", "preview", "development"]).',
      },
      env_type: {
        type: 'string',
        enum: ['encrypted', 'secret', 'sensitive', 'plain'],
        description: 'Vercel env var type (default encrypted).',
      },
      verify: {
        type: 'boolean',
        description: 'Verify the secret name appears in target metadata after writing (default true).',
      },
    }, ['target', 'secret_name', 'source']),
    writeTargetSecret
  ),
  tool(
    'atax_secret_delete',
    'Delete a named secret from GitHub Actions (repo or environment), Dependabot, Cloudflare Workers, or Supabase Edge.',
    'atax:write',
    schema({
      ...commonTargetProps,
      secret_name: { type: 'string', minLength: 1, maxLength: 128, description: 'Secret name to delete.' },
    }, ['target', 'secret_name']),
    deleteTargetSecret
  ),
];
