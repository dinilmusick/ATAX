/**
 * ATAX Vault Sole-Provider Credential Broker.
 *
 * INVARIANT RULE (VAULT_SOLE_PROVIDER_INVARIANT):
 *   ATAX Vault is the SOLE provider of all external credentials and tokens.
 *   Repositories, GitHub Actions settings, CircleCI/Semaphore/Buildkite/AppVeyor
 *   project variables, and third-party compute environments MUST NEVER store
 *   permanent provider tokens or secrets.
 *
 *   Instead, whenever ATAX dispatches a workflow or compute job to any surface
 *   in the unified compute pool, ATAX mints a short-lived, single-use,
 *   HMAC-SHA256 signed Vault Credential Lease bound to an explicit allowlist of
 *   Vault grants ({ envVar, provider, alias, field }). The compute job redeems
 *   that lease once over HTTPS (`POST /api/vault/lease/redeem`) to hydrate the
 *   scoped credentials strictly in process memory for the duration of that run.
 */

import { resolveUnifiedCredential } from './provider-accounts.mjs';

export const VAULT_SOLE_PROVIDER_INVARIANT = Object.freeze({
  ruleId: 'atax-vault-sole-provider-v1',
  statement:
    'ATAX Vault is the sole provider of external tokens and credentials. Never store provider tokens or secrets in repositories or third-party CI/compute project settings; always broker short-lived, single-use Vault leases at dispatch time.',
  defaultTtlSeconds: 900,
  maxTtlSeconds: 1800,
  minTtlSeconds: 30,
});

const DEFAULT_BROKER_PATH = '/api/vault/lease/redeem';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const consumedLeaseIds = new Map(); // leaseId -> expiresAtMs (isolate-level replay guard)

const COMPACT_ENV_TO_CODE = {
  HYDRA_GITHUB_TOKEN: '@GH',
  HYDRA_GITLAB_TOKEN: '@GL',
  HYDRA_B2_KEY_ID: '@B2K',
  HYDRA_B2_APP_KEY: '@B2A',
};
const CODE_TO_COMPACT_ENV = Object.fromEntries(Object.entries(COMPACT_ENV_TO_CODE).map(([k, v]) => [v, k]));

const COMPACT_PROV_TO_CODE = {
  github: 'gh',
  gitlab: 'gl',
  backblaze_b2: 'b2',
  cloudflare: 'cf',
};
const CODE_TO_COMPACT_PROV = Object.fromEntries(Object.entries(COMPACT_PROV_TO_CODE).map(([k, v]) => [v, k]));

const COMPACT_FIELD_TO_CODE = {
  token: 't',
  accountId: 'a',
  key_id: 'a',
  secret: 't',
};
const CODE_TO_COMPACT_FIELD = {
  t: 'token',
  a: 'accountId',
};

function toBase64Url(bytes) {
  let binary = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) binary += String.fromCharCode(arr[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const padded = String(str || '').replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(str || '').length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function resolveInternalOwnerPrincipal(runtimeEnv) {
  if (!isObj(runtimeEnv)) return null;
  if (runtimeEnv.MCP_SHARED_TOKEN_SHA256) {
    return { authMethod: 'shared', id: String(runtimeEnv.MCP_SHARED_SUBJECT || 'atax-mcp-operator') };
  }
  if (typeof runtimeEnv.ATAX_PROXY_SHARED_TOKEN === 'string' && runtimeEnv.ATAX_PROXY_SHARED_TOKEN.trim().length >= 12) {
    return { authMethod: 'deployment_proxy', id: String(runtimeEnv.MCP_SHARED_SUBJECT || 'atax-mcp-operator') };
  }
  const ownerJwt = String(runtimeEnv.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();
  if (ownerJwt.length >= 3) {
    return { authMethod: 'jwt', id: ownerJwt };
  }
  return null;
}

function resolveSigningSecret(env) {
  const candidates = [
    env?.ATAX_VAULT_LEASE_SIGNING_SECRET,
    env?.MCP_SHARED_TOKEN_SHA256,
    env?.ATAX_SUPABASE_SECRET_KEY,
    env?.SUPABASE_SERVICE_ROLE_KEY,
    env?.ATAX_PROXY_SHARED_TOKEN,
  ];
  for (const c of candidates) {
    const s = String(c || '').trim();
    if (s.length >= 16) return s;
  }
  return '';
}

async function signHmacSha256(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toBase64Url(new Uint8Array(sig));
}

function extractGrantValue(entry, fieldRaw) {
  const field = String(fieldRaw || 'token').trim();
  const meta = isObj(entry?.metadata) ? entry.metadata : {};
  if (field === 'accountId' || field === 'key_id') {
    return String(entry?.accountId || meta.key_id || '').trim();
  }
  if (field === 'token' || field === 'secret') {
    return String(entry?.token || '').trim();
  }
  if (Object.prototype.hasOwnProperty.call(meta, field)) {
    return String(meta[field] || '').trim();
  }
  return '';
}

function pruneConsumedLeases(nowMs) {
  for (const [id, exp] of consumedLeaseIds.entries()) {
    if (exp <= nowMs) consumedLeaseIds.delete(id);
  }
}

function encodeCompactV2Payload({ id, expSec, scope, grants }) {
  const compactGrants = grants
    .map((g) => {
      const e = COMPACT_ENV_TO_CODE[g.envVar] || g.envVar;
      const p = COMPACT_PROV_TO_CODE[g.provider] || g.provider;
      const f = COMPACT_FIELD_TO_CODE[g.field] || g.field;
      return `${e}:${p}:${g.alias}:${f}`;
    })
    .join(';');
  const raw = `${id}|${expSec.toString(36)}|${scope}|${compactGrants}`;
  return toBase64Url(new TextEncoder().encode(raw));
}

function decodeCompactV2Payload(b64) {
  const raw = new TextDecoder().decode(fromBase64Url(b64));
  const parts = raw.split('|');
  if (parts.length !== 4) return null;
  const [id, exp36, scope, grantsStr] = parts;
  const expSec = parseInt(exp36, 36);
  if (!id || !Number.isFinite(expSec) || !grantsStr) return null;
  const grants = [];
  for (const item of grantsStr.split(';')) {
    const segs = item.split(':');
    if (segs.length !== 4) return null;
    const [eCode, pCode, alias, fCode] = segs;
    grants.push({
      envVar: CODE_TO_COMPACT_ENV[eCode] || eCode,
      provider: CODE_TO_COMPACT_PROV[pCode] || pCode,
      alias,
      field: CODE_TO_COMPACT_FIELD[fCode] || fCode,
    });
  }
  return {
    v: 2,
    id,
    scope: scope || 'compute_job',
    jobId: null,
    exp: expSec * 1000,
    grants,
  };
}

export function resolveVaultBrokerUrl(env) {
  const explicit = String(env?.ATAX_VAULT_BROKER_URL || '').trim();
  if (explicit) return explicit;
  const appUrl = String(env?.APP_URL || env?.ATAX_PUBLIC_URL || 'https://atax.todadjp.workers.dev')
    .trim()
    .replace(/\/+$/, '');
  return `${appUrl}${DEFAULT_BROKER_PATH}`;
}

/**
 * Mint a short-lived, single-use, HMAC-SHA256 signed Vault Credential Lease.
 * Uses compact v2 wire encoding (< 255 chars for CircleCI/CI pipeline parameters).
 * The returned `leaseToken` contains ONLY grant references (provider/alias/field)
 * and NEVER any raw secret values.
 */
export async function mintVaultCredentialLease({
  env,
  principal = null,
  scope = 'hydra_sync',
  jobId = null,
  grants = [],
  ttlSeconds = VAULT_SOLE_PROVIDER_INVARIANT.defaultTtlSeconds,
  nowMs = Date.now(),
} = {}) {
  const signingSecret = resolveSigningSecret(env);
  if (!signingSecret) {
    throw new Error('VAULT_BROKER_UNCONFIGURED: missing server signing secret for Vault credential lease.');
  }
  const ownerPrincipal = principal || resolveInternalOwnerPrincipal(env);
  if (!ownerPrincipal) {
    throw new Error('VAULT_BROKER_UNAUTHORIZED: owner principal required to mint Vault credential lease.');
  }
  if (!Array.isArray(grants) || grants.length === 0) {
    throw new Error('VAULT_LEASE_GRANTS_REQUIRED: at least one Vault credential grant is required.');
  }

  const normalizedGrants = [];
  for (const g of grants) {
    const envVar = String(g?.envVar || '').trim();
    const provider = String(g?.provider || '').trim().toLowerCase();
    const alias = String(g?.alias || '').trim().toUpperCase();
    const field = String(g?.field || 'token').trim();
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(envVar)) {
      throw new Error(`INVALID_VAULT_GRANT_ENV_VAR: ${envVar}`);
    }
    if (!provider || !alias) {
      throw new Error(`INVALID_VAULT_GRANT_SPEC: provider and alias are required for ${envVar}`);
    }
    // Verify the credential exists in ATAX Vault BEFORE minting the lease
    const entry = resolveUnifiedCredential(env, ownerPrincipal, provider, alias);
    const val = extractGrantValue(entry, field);
    if (!val) {
      throw new Error(`VAULT_CREDENTIAL_MISSING: ${provider}:${alias} (${field}) is empty in ATAX Vault.`);
    }
    normalizedGrants.push({ envVar, provider, alias, field });
  }

  const clampedTtl = Math.max(
    VAULT_SOLE_PROVIDER_INVARIANT.minTtlSeconds,
    Math.min(VAULT_SOLE_PROVIDER_INVARIANT.maxTtlSeconds, Math.floor(Number(ttlSeconds) || VAULT_SOLE_PROVIDER_INVARIANT.defaultTtlSeconds))
  );
  const rand = new Uint8Array(8);
  crypto.getRandomValues(rand);
  const leaseId = `vl_${toBase64Url(rand)}`;
  const expSec = Math.floor(nowMs / 1000) + clampedTtl;
  const exp = expSec * 1000;
  const cleanScope = String(scope || 'compute_job').replace(/[|:;]/g, '_').slice(0, 32);

  const payloadB64 = encodeCompactV2Payload({
    id: leaseId,
    expSec,
    scope: cleanScope,
    grants: normalizedGrants,
  });
  const sigB64 = await signHmacSha256(signingSecret, `v2.${payloadB64}`);
  const leaseToken = `v2.${payloadB64}.${sigB64}`;

  return {
    ok: true,
    leaseId,
    leaseToken,
    brokerUrl: resolveVaultBrokerUrl(env),
    scope: cleanScope,
    jobId: jobId ? String(jobId).slice(0, 128) : null,
    expiresAt: new Date(exp).toISOString(),
    ttlSeconds: clampedTtl,
    grants: normalizedGrants.map(({ envVar, provider, alias, field }) => ({ envVar, provider, alias, field })),
  };
}

/**
 * Redeem a single-use Vault Credential Lease (v1 or compact v2) and hydrate
 * the requested credentials directly from ATAX Vault into the response payload.
 */
export async function redeemVaultCredentialLease({
  env,
  leaseToken,
  consumedStore = consumedLeaseIds,
  nowMs = Date.now(),
} = {}) {
  const signingSecret = resolveSigningSecret(env);
  if (!signingSecret) {
    return { ok: false, status: 503, errorCode: 'VAULT_BROKER_UNCONFIGURED', error: 'Vault broker signing secret unavailable.' };
  }
  const token = String(leaseToken || '').trim();
  const parts = token.split('.');
  if (parts.length !== 3 || (parts[0] !== 'v1' && parts[0] !== 'v2') || !parts[1] || !parts[2]) {
    return { ok: false, status: 401, errorCode: 'INVALID_LEASE_FORMAT', error: 'Malformed Vault lease token.' };
  }

  const version = parts[0];
  const expectedSig = await signHmacSha256(signingSecret, `${version}.${parts[1]}`);
  if (!constantTimeEqual(expectedSig, parts[2])) {
    return { ok: false, status: 401, errorCode: 'INVALID_LEASE_SIGNATURE', error: 'Invalid Vault lease signature.' };
  }

  let payload;
  try {
    payload = version === 'v2'
      ? decodeCompactV2Payload(parts[1])
      : JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1])));
  } catch {
    return { ok: false, status: 401, errorCode: 'INVALID_LEASE_PAYLOAD', error: 'Corrupt Vault lease payload.' };
  }

  if (!isObj(payload) || !payload.id || typeof payload.exp !== 'number' || !Array.isArray(payload.grants)) {
    return { ok: false, status: 401, errorCode: 'INVALID_LEASE_PAYLOAD', error: 'Incomplete Vault lease payload.' };
  }
  if (nowMs > payload.exp) {
    return { ok: false, status: 401, errorCode: 'LEASE_EXPIRED', error: 'Vault credential lease has expired.' };
  }

  if (consumedStore === consumedLeaseIds) pruneConsumedLeases(nowMs);
  if (consumedStore && typeof consumedStore.has === 'function' && consumedStore.has(payload.id)) {
    return { ok: false, status: 409, errorCode: 'LEASE_ALREADY_REDEEMED', error: 'Vault credential lease is single-use and was already redeemed.' };
  }

  const ownerPrincipal = resolveInternalOwnerPrincipal(env);
  if (!ownerPrincipal) {
    return { ok: false, status: 503, errorCode: 'VAULT_OWNER_UNAVAILABLE', error: 'ATAX Vault owner context unavailable.' };
  }

  const credentials = {};
  for (const g of payload.grants) {
    try {
      const entry = resolveUnifiedCredential(env, ownerPrincipal, g.provider, g.alias);
      const val = extractGrantValue(entry, g.field);
      if (!val) {
        return { ok: false, status: 500, errorCode: 'VAULT_CREDENTIAL_MISSING', error: `Vault credential ${g.provider}:${g.alias} (${g.field}) unavailable.` };
      }
      credentials[g.envVar] = val;
    } catch {
      return { ok: false, status: 500, errorCode: 'VAULT_CREDENTIAL_MISSING', error: `Vault credential ${g.provider}:${g.alias} unavailable.` };
    }
  }

  if (consumedStore && typeof consumedStore.set === 'function') {
    consumedStore.set(payload.id, payload.exp);
  }

  return {
    ok: true,
    status: 200,
    leaseId: payload.id,
    scope: payload.scope,
    jobId: payload.jobId || null,
    expiresAt: new Date(payload.exp).toISOString(),
    credentials,
  };
}
