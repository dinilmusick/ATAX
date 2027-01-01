import {
  LedgerError,
  openControlPlaneLedger,
  parseDataApiConfig,
  sanitizeErrorMessage,
  type LedgerDb,
} from '../tools/atax-mcp/data-api-ledger.mjs';
import {
  getProviderManifest,
  resolveAccountCapabilities,
  INFERENCE_PROVIDER_IDS,
} from '../tools/atax-mcp/provider-manifests.mjs';
import {
  computeCapabilityWeight,
  evaluateCapabilityEligibility,
  normalizeUsageSnapshot,
  type ComputeRequestContract,
} from '../tools/atax-mcp/gravity-router.mjs';
import { routeFernaComputeViaGravity } from '../tools/atax-mcp/gravity-resource-sources.mjs';
import {
  allocateCiExecution,
  executeCiWithFailover,
} from '../tools/atax-mcp/ci-allocator.mjs';
import {
  executeBackupSync,
  validateBackupPolicy,
  type BackupPolicyInput,
  type CredentialEntry,
} from '../tools/atax-mcp/backup-service.mjs';
import {
  dispatchRemoteCi,
  fetchProviderUsageSnapshot,
  probeProviderAccount,
} from '../tools/atax-mcp/provider-adapters.mjs';

export type ProviderType = string;

export interface ProviderAccountSummary {
  id: string;
  provider: ProviderType;
  alias: string;
  accountId: string | null;
  enabled: boolean;
  metadata?: Record<string, unknown>;
  policyConstraints?: Record<string, unknown>;
  verifiedIdentity?: string | null;
  lastProbeOk?: boolean | null;
  lastProbeStatus?: number | null;
  lastProbeSummary?: string | null;
  lastProbeAt?: string | null;
  capabilities?: Record<string, Record<string, unknown>>;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectionInspection {
  configured: boolean;
  reachable?: boolean;
  hostLabel: string | null;
  error: string | null;
  baseUrl: string | null;
  apiKey: string | null;
}

export interface UpsertSecretInput {
  ownerSubject?: string;
  provider: string;
  alias: string;
  credential: string;
  actorSubject?: string;
  accountId?: string | null;
  enabled?: boolean;
  metadata?: Record<string, unknown>;
  policyConstraints?: Record<string, unknown>;
}

export interface UpdateAccountInput {
  ownerSubject?: string;
  originalProvider: string;
  originalAlias: string;
  provider?: string;
  alias?: string;
  credential?: string | null;
  actorSubject?: string;
  accountId?: string | null;
  enabled?: boolean;
  metadata?: Record<string, unknown>;
  policyConstraints?: Record<string, unknown>;
}

export interface ValidatedUpsertInput {
  provider: ProviderType;
  alias: string;
  credential: string;
  accountId: string | null;
  enabled: boolean;
  metadata: Record<string, unknown>;
  policyConstraints: Record<string, unknown>;
}

export interface ProviderTestResult {
  ok: boolean;
  provider: ProviderType;
  alias: string;
  statusCode: number;
  summary: string;
  checkedAt: string;
  apiReachable?: boolean;
  authVerified?: boolean;
  verifiedIdentity?: string | null;
  computeSupported?: boolean;
  inferenceSupported?: boolean;
}

export interface ExportedCredentialItem {
  provider: ProviderType;
  alias: string;
  credential: string;
  accountId: string | null;
  enabled: boolean;
  metadata: Record<string, unknown>;
  policyConstraints: Record<string, unknown>;
}

export interface CredentialsExportPayload {
  schemaVersion: 'atax-credentials.v1';
  exportedAt: string;
  ownerSubject: string;
  credentials: ExportedCredentialItem[];
  skippedWithoutSecret?: Array<{ provider: string; alias: string; reason: string }>;
}

export interface CredentialsImportItemResult {
  provider: string;
  alias: string;
  status: 'added' | 'skipped_existing' | 'invalid';
  reason?: string;
}

export interface CredentialsImportResult {
  ok: true;
  schemaVersion: 'atax-credentials.v1';
  totalInPayload: number;
  added: number;
  skippedExisting: number;
  invalid: number;
  results: CredentialsImportItemResult[];
}

export class VaultError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'VaultError';
    this.statusCode = statusCode;
  }
}

const VALID_PROVIDERS = /^[a-z][a-z0-9_-]{1,63}$/;
const RESERVED_PROVIDERS = new Set(['__proto__', 'constructor', 'prototype']);
const ALIAS_REGEX = /^[A-Z][A-Z0-9_]{0,47}$/;
const ACCOUNT_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;
const SUBJECT_REGEX = /^[\w.@:-]{3,200}$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

const SECRET_METADATA_KEY_RE = /(token|secret|password)/i;

export function redactSecretMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(metadata || {})) {
    if (k.startsWith('clear_')) continue;
    if (SECRET_METADATA_KEY_RE.test(k) && !k.endsWith('_configured')) {
      if (typeof v === 'string' && v.trim().length > 0) {
        out[`${k}_configured`] = true;
      }
      continue;
    }
    out[k] = v;
  }
  return out;
}

function assertValidProviderId(raw: unknown): ProviderType {
  const provider = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!VALID_PROVIDERS.test(provider) || RESERVED_PROVIDERS.has(provider)) {
    throw new VaultError('Invalid provider identifier.', 400);
  }
  return provider;
}

export function sanitizeVaultMessage(
  rawMessage: string,
  secretKeyOrHost?: string | null,
  extraUrlOrSecret?: string | null
): string {
  if (typeof rawMessage !== 'string' || !rawMessage.trim()) return '';
  let sanitized = rawMessage;
  if (secretKeyOrHost) sanitized = sanitized.split(secretKeyOrHost).join('[REDACTED]');
  if (extraUrlOrSecret) sanitized = sanitized.split(extraUrlOrSecret).join('[REDACTED]');
  return sanitizeErrorMessage(sanitized);
}

export function inspectSupabaseConnection(
  env: Record<string, any> = process.env
): ConnectionInspection {
  if (env?.ATAX_DB && typeof env.ATAX_DB.prepare === 'function') {
    return {
      configured: true,
      reachable: undefined,
      hostLabel: null,
      error: null,
      baseUrl: null,
      apiKey: null,
    };
  }

  const urlRaw = typeof (env.ATAX_SUPABASE_URL || env.SUPABASE_URL) === 'string'
    ? String(env.ATAX_SUPABASE_URL || env.SUPABASE_URL).trim()
    : '';
  const keyRaw = typeof (env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY) === 'string'
    ? String(env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY).trim()
    : '';

  if (!urlRaw && !keyRaw) {
    return {
      configured: false,
      reachable: false,
      hostLabel: null,
      error: null,
      baseUrl: null,
      apiKey: null,
    };
  }

  try {
    const cfg = parseDataApiConfig(env);
    return {
      configured: true,
      reachable: undefined,
      hostLabel: new URL(cfg.baseUrl).hostname,
      error: null,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
    };
  } catch (err) {
    return {
      configured: false,
      reachable: false,
      hostLabel: null,
      error: err instanceof Error ? err.message : 'Supabase Data API configuration is invalid.',
      baseUrl: null,
      apiKey: null,
    };
  }
}

export function validateProviderInput(input: UpsertSecretInput): ValidatedUpsertInput {
  const providerRaw = assertValidProviderId(input.provider);

  const alias = typeof input.alias === 'string' ? input.alias.trim().toUpperCase() : '';
  if (!ALIAS_REGEX.test(alias)) {
    throw new VaultError('Alias must start with A-Z and contain 1-48 uppercase letters, digits, or underscores.', 400);
  }

  const credential = typeof input.credential === 'string' ? input.credential.trim() : '';
  if (credential.length < 16 || credential.length > 8192) {
    throw new VaultError('Secret token must be between 16 and 8192 characters.', 400);
  }

  let accountId: string | null = null;
  if (input.accountId !== undefined && input.accountId !== null && String(input.accountId).trim() !== '') {
    const trimmed = String(input.accountId).trim();
    if (!ACCOUNT_ID_REGEX.test(trimmed)) {
      throw new VaultError('Account ID may only contain letters, digits, _ or - (max 128 chars).', 400);
    }
    accountId = trimmed;
  }

  if (input.metadata !== undefined && !isPlainObject(input.metadata)) {
    throw new VaultError('Provider metadata must be a JSON object.', 400);
  }
  if (input.policyConstraints !== undefined && !isPlainObject(input.policyConstraints)) {
    throw new VaultError('Provider policy constraints must be a JSON object.', 400);
  }

  return {
    provider: providerRaw,
    alias,
    credential,
    accountId,
    enabled: input.enabled !== false,
    metadata: isPlainObject(input.metadata) ? input.metadata : {},
    policyConstraints: isPlainObject(input.policyConstraints) ? input.policyConstraints : {},
  };
}

export function validateProviderKey(providerRaw: string, aliasRaw: string): {
  provider: ProviderType;
  alias: string;
} {
  const provider = assertValidProviderId(providerRaw);
  const alias = typeof aliasRaw === 'string' ? aliasRaw.trim().toUpperCase() : '';
  if (!ALIAS_REGEX.test(alias)) {
    throw new VaultError('Invalid account alias.', 400);
  }
  return { provider, alias };
}

export type VaultLedgerOpener = (
  bootstrapEnv?: Record<string, string | undefined>,
  fetcher?: typeof fetch
) => Promise<Pick<LedgerDb, 'rpc'>>;

type RuntimeAccount = {
  id?: string;
  provider: string;
  alias: string;
  token: string;
  accountId?: string | null;
  metadata?: Record<string, unknown>;
  policyConstraints?: Record<string, unknown>;
  verifiedIdentity?: string | null;
  lastProbeOk?: boolean | null;
  lastProbeAt?: string | null;
};

export function createVaultService(
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch,
  ledgerOpener: VaultLedgerOpener = openControlPlaneLedger
) {
  async function open() {
    const inspection = inspectSupabaseConnection(env);
    if (!inspection.configured) {
      throw new VaultError(inspection.error || 'Supabase backend is not configured.', 503);
    }
    let db: Awaited<ReturnType<typeof ledgerOpener>>;
    try {
      db = await ledgerOpener(env, fetcher);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Supabase Data API backend is unavailable.';
      throw new VaultError(
        sanitizeVaultMessage(message, inspection.hostLabel) || 'Supabase Data API backend is unavailable.',
        503
      );
    }
    return {
      async rpc(name: string, params: Record<string, unknown> = {}) {
        try {
          return await db.rpc(name, params);
        } catch (err) {
          if (err instanceof LedgerError) {
            const status = err.status >= 500 ? 502 : err.status;
            throw new VaultError(
              sanitizeVaultMessage(err.message, inspection.hostLabel) || 'Canonical vault operation failed.',
              status
            );
          }
          throw err;
        }
      },
    };
  }

  async function ownerSubject(db: Awaited<ReturnType<typeof open>>, supplied?: string): Promise<string> {
    const owner = String(await db.rpc('atax_mcp_instance_owner_subject_v1', {}));
    if (!SUBJECT_REGEX.test(owner)) {
      throw new VaultError('ATAX instance owner is not configured.', 503);
    }
    if (supplied && supplied !== owner) {
      throw new VaultError('ATAX provider owner authorization failed.', 403);
    }
    return owner;
  }

  async function safeRpc<T = unknown>(
    db: Awaited<ReturnType<typeof open>>,
    name: string,
    params: Record<string, unknown>,
    fallback: T
  ): Promise<T> {
    try {
      const res = await db.rpc(name, params);
      return (res ?? fallback) as T;
    } catch (err) {
      if (err instanceof VaultError && (err.statusCode === 404 || err.message.includes('Could not find the function'))) {
        return fallback;
      }
      throw err;
    }
  }

  async function listAccounts(suppliedOwner?: string): Promise<ProviderAccountSummary[]> {
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const raw = await db.rpc('atax_mcp_provider_summary_v1', { owner_subject_in: owner });
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
      .map((item) => {
        const provider = String(item.provider || 'github') as ProviderType;
        const accountId = item.accountId ? String(item.accountId) : null;
        const metadata = isPlainObject(item.metadata) ? item.metadata : {};
        const policyConstraints = isPlainObject(item.policyConstraints) ? item.policyConstraints : {};
        const capabilities = resolveAccountCapabilities(provider, { accountId, metadata, policyConstraints });
        return {
          id: String(item.id || ''),
          provider,
          alias: String(item.alias || ''),
          accountId,
          enabled: item.enabled !== false,
          metadata: redactSecretMetadata(metadata),
          policyConstraints,
          verifiedIdentity: typeof item.verifiedIdentity === 'string' ? item.verifiedIdentity : null,
          lastProbeOk: typeof item.lastProbeOk === 'boolean' ? item.lastProbeOk : null,
          lastProbeStatus: typeof item.lastProbeStatus === 'number' ? item.lastProbeStatus : null,
          lastProbeSummary: typeof item.lastProbeSummary === 'string' ? item.lastProbeSummary : null,
          lastProbeAt: typeof item.lastProbeAt === 'string' ? item.lastProbeAt : null,
          capabilities,
          createdAt: String(item.createdAt || ''),
          updatedAt: String(item.updatedAt || ''),
        };
      });
  }

  async function upsertSecret(input: UpsertSecretInput): Promise<{
    id: string;
    provider: ProviderType;
    alias: string;
    accountId: string | null;
    enabled: boolean;
    metadata?: Record<string, unknown>;
    policyConstraints?: Record<string, unknown>;
  }> {
    const valid = validateProviderInput(input);
    const db = await open();
    const owner = await ownerSubject(db, input.ownerSubject);
    const actor = input.actorSubject || owner;
    if (actor !== owner) {
      throw new VaultError('ATAX provider actor authorization failed.', 403);
    }

    const hasExtendedFields =
      input.metadata !== undefined ||
      input.policyConstraints !== undefined ||
      Object.keys(valid.metadata).length > 0 ||
      Object.keys(valid.policyConstraints).length > 0;

    let idRaw: unknown = null;
    if (hasExtendedFields) {
      try {
        idRaw = await db.rpc('atax_mcp_upsert_provider_v2', {
          owner_subject_in: owner,
          provider_in: valid.provider,
          alias_in: valid.alias,
          credential_in: valid.credential,
          actor_subject_in: owner,
          account_id_in: valid.accountId,
          enabled_in: valid.enabled,
          metadata_in: valid.metadata,
          policy_constraints_in: valid.policyConstraints,
        });
      } catch (err) {
        if (err instanceof VaultError && err.statusCode === 404) {
          idRaw = null;
        } else {
          throw err;
        }
      }
    }

    if (!idRaw) {
      idRaw = await db.rpc('atax_mcp_upsert_provider_v1', {
        owner_subject_in: owner,
        provider_in: valid.provider,
        alias_in: valid.alias,
        credential_in: valid.credential,
        actor_subject_in: owner,
        account_id_in: valid.accountId,
        enabled_in: valid.enabled,
      });
    }

    const id = typeof idRaw === 'string' ? idRaw : idRaw ? String(idRaw) : '';
    if (!id) {
      throw new VaultError('Supabase Vault did not return a credential reference.', 502);
    }
    return {
      id,
      provider: valid.provider,
      alias: valid.alias,
      accountId: valid.accountId,
      enabled: valid.enabled,
      ...(hasExtendedFields
        ? { metadata: redactSecretMetadata(valid.metadata), policyConstraints: valid.policyConstraints }
        : {}),
    };
  }

  async function setAccountEnabled(
    suppliedOwner: string | undefined,
    providerRaw: string,
    aliasRaw: string,
    enabled: boolean,
    suppliedActor?: string
  ): Promise<void> {
    const { provider, alias } = validateProviderKey(providerRaw, aliasRaw);
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    if (suppliedActor && suppliedActor !== owner) {
      throw new VaultError('ATAX provider actor authorization failed.', 403);
    }
    await db.rpc('atax_mcp_set_provider_enabled_v1', {
      owner_subject_in: owner,
      provider_in: provider,
      alias_in: alias,
      enabled_in: Boolean(enabled),
      actor_subject_in: owner,
    });
  }

  async function deleteAccount(
    suppliedOwner: string | undefined,
    providerRaw: string,
    aliasRaw: string,
    suppliedActor?: string
  ): Promise<void> {
    const { provider, alias } = validateProviderKey(providerRaw, aliasRaw);
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    if (suppliedActor && suppliedActor !== owner) {
      throw new VaultError('ATAX provider actor authorization failed.', 403);
    }
    await db.rpc('atax_mcp_delete_provider_v1', {
      owner_subject_in: owner,
      provider_in: provider,
      alias_in: alias,
      actor_subject_in: owner,
    });
  }

  async function updateAccount(input: UpdateAccountInput): Promise<{
    id: string;
    provider: ProviderType;
    alias: string;
    accountId: string | null;
    enabled: boolean;
    metadata?: Record<string, unknown>;
    policyConstraints?: Record<string, unknown>;
    renamed: boolean;
  }> {
    const original = validateProviderKey(input.originalProvider, input.originalAlias);
    const target = validateProviderKey(
      input.provider ?? original.provider,
      input.alias ?? original.alias
    );
    const db = await open();
    const owner = await ownerSubject(db, input.ownerSubject);
    const actor = input.actorSubject || owner;
    if (actor !== owner) {
      throw new VaultError('ATAX provider actor authorization failed.', 403);
    }

    const summaries = await listAccounts(owner);
    const existing = summaries.find(
      (a) => a.provider === original.provider && a.alias === original.alias
    );
    if (!existing) {
      throw new VaultError('Provider account not found.', 404);
    }

    const { accounts: runtimeAccounts, ownerMismatch } = await loadRuntimeConfigValidated(db, owner);
    if (ownerMismatch) {
      throw new VaultError('Configured Vault owner does not match the instance owner.', 403);
    }
    const runtimeMatch = runtimeAccounts.find(
      (a) =>
        String(a.provider || '').toLowerCase() === original.provider &&
        String(a.alias || '').toUpperCase() === original.alias
    );

    const suppliedCred = typeof input.credential === 'string' ? input.credential.trim() : '';
    let credentialToStore = suppliedCred;
    if (!credentialToStore) {
      if (runtimeMatch?.token) {
        credentialToStore = runtimeMatch.token;
      } else {
        throw new VaultError(
          'Enter a credential to update this account (disabled accounts cannot reuse stored credentials).',
          400
        );
      }
    }

    const rawRuntimeMeta = isPlainObject(runtimeMatch?.metadata) ? runtimeMatch!.metadata! : {};
    const incomingMeta = isPlainObject(input.metadata) ? input.metadata : undefined;
    const mergedMeta: Record<string, unknown> = {};

    if (incomingMeta !== undefined) {
      for (const [k, v] of Object.entries(incomingMeta)) {
        if (k.startsWith('clear_') || k.endsWith('_configured')) continue;
        if (SECRET_METADATA_KEY_RE.test(k)) {
          if (incomingMeta[`clear_${k}`] === true) continue;
          if (typeof v === 'string' && v.trim().length > 0) {
            mergedMeta[k] = v.trim();
          } else if (
            target.provider === original.provider &&
            typeof rawRuntimeMeta[k] === 'string' &&
            String(rawRuntimeMeta[k]).trim().length > 0
          ) {
            mergedMeta[k] = String(rawRuntimeMeta[k]).trim();
          }
          continue;
        }
        if (v !== '' && v !== undefined && v !== null) {
          mergedMeta[k] = v;
        }
      }
      if (target.provider === original.provider) {
        for (const [k, v] of Object.entries(rawRuntimeMeta)) {
          if (
            SECRET_METADATA_KEY_RE.test(k) &&
            !k.endsWith('_configured') &&
            !(k in mergedMeta) &&
            incomingMeta[`clear_${k}`] !== true &&
            typeof v === 'string' &&
            v.trim().length > 0
          ) {
            mergedMeta[k] = v.trim();
          }
        }
      }
    } else if (target.provider === original.provider) {
      Object.assign(mergedMeta, rawRuntimeMeta);
    }

    const saved = await upsertSecret({
      ownerSubject: owner,
      actorSubject: actor,
      provider: target.provider,
      alias: target.alias,
      credential: credentialToStore,
      accountId: input.accountId !== undefined ? input.accountId : existing.accountId,
      enabled: input.enabled !== undefined ? input.enabled : existing.enabled,
      metadata: mergedMeta,
      policyConstraints:
        input.policyConstraints !== undefined
          ? input.policyConstraints
          : existing.policyConstraints ?? {},
    });

    const renamed = target.provider !== original.provider || target.alias !== original.alias;
    if (renamed) {
      await deleteAccount(owner, original.provider, original.alias, actor);
    }

    return {
      ...saved,
      renamed,
    };
  }

  async function loadRuntimeConfigValidated(
    db: Awaited<ReturnType<typeof open>>,
    owner: string
  ): Promise<{ accounts: RuntimeAccount[]; ownerMismatch: boolean }> {
    const cfg = (await db.rpc('atax_mcp_runtime_config_v1', {})) as
      | { settings?: Record<string, unknown>; accounts?: RuntimeAccount[] }
      | undefined;
    const configuredOwner =
      typeof cfg?.settings?.MCP_OWNER_SUBJECT === 'string'
        ? cfg.settings.MCP_OWNER_SUBJECT
        : null;
    if (configuredOwner && configuredOwner !== owner) {
      return { accounts: [], ownerMismatch: true };
    }
    return {
      accounts: Array.isArray(cfg?.accounts) ? cfg.accounts : [],
      ownerMismatch: false,
    };
  }

  async function exportCredentials(suppliedOwner?: string): Promise<CredentialsExportPayload> {
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const [{ accounts: runtimeAccounts, ownerMismatch }, summaries] = await Promise.all([
      loadRuntimeConfigValidated(db, owner),
      listAccounts(owner),
    ]);
    if (ownerMismatch) {
      throw new VaultError('Configured Vault owner does not match the instance owner.', 403);
    }

    const runtimeByKey = new Map<string, RuntimeAccount>();
    for (const acct of runtimeAccounts) {
      const key = `${String(acct.provider || '').toLowerCase()}:${String(acct.alias || '').toUpperCase()}`;
      runtimeByKey.set(key, acct);
    }

    const credentials: ExportedCredentialItem[] = [];
    const skippedWithoutSecret: Array<{ provider: string; alias: string; reason: string }> = [];
    const seenKeys = new Set<string>();

    for (const summary of summaries) {
      const provider = summary.provider.toLowerCase();
      const alias = summary.alias.toUpperCase();
      const key = `${provider}:${alias}`;
      seenKeys.add(key);
      const runtime = runtimeByKey.get(key);
      if (!runtime?.token) {
        skippedWithoutSecret.push({
          provider,
          alias,
          reason: summary.enabled
            ? 'Secret token not returned by runtime vault config.'
            : 'Account is disabled; disabled secrets are not decrypted by runtime config.',
        });
        continue;
      }
      credentials.push({
        provider,
        alias,
        credential: runtime.token,
        accountId: summary.accountId ?? runtime.accountId ?? null,
        enabled: summary.enabled,
        metadata:
          isPlainObject(runtime.metadata) && Object.keys(runtime.metadata).length > 0
            ? runtime.metadata
            : summary.metadata ?? {},
        policyConstraints: summary.policyConstraints ?? runtime.policyConstraints ?? {},
      });
    }

    for (const runtime of runtimeAccounts) {
      const provider = String(runtime.provider || '').toLowerCase();
      const alias = String(runtime.alias || '').toUpperCase();
      const key = `${provider}:${alias}`;
      if (seenKeys.has(key) || !runtime.token) continue;
      seenKeys.add(key);
      credentials.push({
        provider,
        alias,
        credential: runtime.token,
        accountId: runtime.accountId ?? null,
        enabled: true,
        metadata: isPlainObject(runtime.metadata) ? runtime.metadata : {},
        policyConstraints: isPlainObject(runtime.policyConstraints) ? runtime.policyConstraints : {},
      });
    }

    return {
      schemaVersion: 'atax-credentials.v1',
      exportedAt: new Date().toISOString(),
      ownerSubject: owner,
      credentials,
      ...(skippedWithoutSecret.length > 0 ? { skippedWithoutSecret } : {}),
    };
  }

  async function importCredentials(
    suppliedOwner: string | undefined,
    rawItems: unknown[]
  ): Promise<CredentialsImportResult> {
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const existingAccounts = await listAccounts(owner);
    const existingKeys = new Set(
      existingAccounts.map((a) => `${a.provider.toLowerCase()}:${a.alias.toUpperCase()}`)
    );

    const results: CredentialsImportItemResult[] = [];
    let added = 0;
    let skippedExisting = 0;
    let invalid = 0;

    for (const raw of rawItems) {
      if (!isPlainObject(raw)) {
        invalid += 1;
        results.push({
          provider: 'unknown',
          alias: 'UNKNOWN',
          status: 'invalid',
          reason: 'Entry must be a JSON object.',
        });
        continue;
      }

      const credentialRaw =
        typeof raw.credential === 'string'
          ? raw.credential
          : typeof raw.token === 'string'
            ? raw.token
            : '';

      let validated: ValidatedUpsertInput;
      try {
        validated = validateProviderInput({
          provider: String(raw.provider || ''),
          alias: String(raw.alias || ''),
          credential: credentialRaw,
          accountId: typeof raw.accountId === 'string' ? raw.accountId : null,
          enabled: raw.enabled !== false,
          metadata: isPlainObject(raw.metadata) ? raw.metadata : {},
          policyConstraints: isPlainObject(raw.policyConstraints) ? raw.policyConstraints : {},
        });
      } catch (err) {
        invalid += 1;
        results.push({
          provider: String(raw.provider || 'unknown'),
          alias: String(raw.alias || 'UNKNOWN'),
          status: 'invalid',
          reason: err instanceof Error ? err.message : 'Invalid credential entry.',
        });
        continue;
      }

      const key = `${validated.provider}:${validated.alias}`;
      if (existingKeys.has(key)) {
        skippedExisting += 1;
        results.push({
          provider: validated.provider,
          alias: validated.alias,
          status: 'skipped_existing',
          reason: 'Credential with this provider and alias already exists.',
        });
        continue;
      }

      await upsertSecret({
        ownerSubject: owner,
        provider: validated.provider,
        alias: validated.alias,
        credential: validated.credential,
        accountId: validated.accountId,
        enabled: validated.enabled,
        metadata: validated.metadata,
        policyConstraints: validated.policyConstraints,
      });

      existingKeys.add(key);
      added += 1;
      results.push({
        provider: validated.provider,
        alias: validated.alias,
        status: 'added',
      });
    }

    return {
      ok: true,
      schemaVersion: 'atax-credentials.v1',
      totalInPayload: rawItems.length,
      added,
      skippedExisting,
      invalid,
      results,
    };
  }

  async function testAccountConnection(
    suppliedOwner: string | null | undefined,
    providerRaw: string,
    aliasRaw: string
  ): Promise<ProviderTestResult> {
    if (suppliedOwner === undefined || suppliedOwner === null || suppliedOwner === '') {
      throw new VaultError(
        'Instance owner subject is required to retrieve provider credentials. Ensure the instance passkey is initialized and the session is valid.',
        503
      );
    }
    const { provider, alias } = validateProviderKey(providerRaw, aliasRaw);
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const { accounts, ownerMismatch } = await loadRuntimeConfigValidated(db, owner);

    const manifest = getProviderManifest(provider);
    const computeSupported = Boolean(
      provider !== 'koyeb' && manifest && (manifest.capabilities.includes('compute') || manifest.capabilities.includes('ci_cd'))
    );
    const inferenceSupported = INFERENCE_PROVIDER_IDS.has(provider);

    if (ownerMismatch) {
      return {
        ok: false,
        provider,
        alias,
        statusCode: 403,
        summary: 'Configured Vault owner does not match the instance owner.',
        checkedAt: new Date().toISOString(),
        apiReachable: false,
        authVerified: false,
        computeSupported,
        inferenceSupported,
      };
    }

    const match = accounts.find((a) => a.provider === provider && a.alias === alias);
    if (!match || !match.token) {
      return {
        ok: false,
        provider,
        alias,
        statusCode: 404,
        summary: 'Active Vault secret not found for this alias (ensure account is enabled).',
        checkedAt: new Date().toISOString(),
        apiReachable: false,
        authVerified: false,
        computeSupported,
        inferenceSupported,
      };
    }

    if (!manifest) {
      const result: ProviderTestResult = {
        ok: false,
        provider,
        alias,
        statusCode: 501,
        summary: 'No live provider probe is implemented for this provider yet.',
        checkedAt: new Date().toISOString(),
        apiReachable: false,
        authVerified: false,
        computeSupported,
        inferenceSupported,
      };
      try {
        await db.rpc('atax_mcp_audit_provider_test_v1', {
          provider_in: provider,
          alias_in: alias,
          ok_in: false,
          status_code_in: 501,
          actor_subject_in: owner,
        });
      } catch {}
      return result;
    }

    const probe = await probeProviderAccount(
      {
        provider,
        alias,
        token: match.token,
        accountId: match.accountId ?? null,
        metadata: match.metadata ?? {},
      },
      fetcher
    );

    const result: ProviderTestResult = {
      ok: probe.ok,
      provider,
      alias,
      statusCode: probe.statusCode,
      summary: probe.summary,
      checkedAt: probe.checkedAt,
      apiReachable: probe.apiReachable,
      authVerified: probe.authVerified,
      verifiedIdentity: probe.verifiedIdentity,
      computeSupported: probe.computeSupported,
      inferenceSupported: probe.inferenceSupported,
    };

    try {
      await db.rpc('atax_mcp_audit_provider_test_v2', {
        provider_in: provider,
        alias_in: alias,
        ok_in: result.ok,
        status_code_in: result.statusCode,
        actor_subject_in: owner,
        verified_identity_in: probe.verifiedIdentity ?? null,
        summary_in: result.summary,
      });
    } catch {
      try {
        await db.rpc('atax_mcp_audit_provider_test_v1', {
          provider_in: provider,
          alias_in: alias,
          ok_in: result.ok,
          status_code_in: result.statusCode,
          actor_subject_in: owner,
        });
      } catch {
        // Audit failure must not turn a verified provider response into a secret-bearing error.
      }
    }
    return result;
  }

  async function getCapabilityUsage(
    suppliedOwner: string | null | undefined,
    providerRaw: string,
    aliasRaw: string,
    capability?: string
  ): Promise<Record<string, unknown>> {
    if (!suppliedOwner) throw new VaultError('Instance owner subject is required.', 503);
    const { provider, alias } = validateProviderKey(providerRaw, aliasRaw);
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const { accounts, ownerMismatch } = await loadRuntimeConfigValidated(db, owner);
    if (ownerMismatch) throw new VaultError('Configured Vault owner mismatch.', 403);
    const match = accounts.find((a) => a.provider === provider && a.alias === alias);
    if (!match?.token) throw new VaultError('Active Vault secret not found for this alias.', 404);

    const snapshot = await fetchProviderUsageSnapshot(
      {
        provider,
        alias,
        token: match.token,
        accountId: match.accountId ?? null,
        metadata: match.metadata ?? {},
        capability: capability || null,
      },
      fetcher
    );

    const capKey = String(snapshot.capability || capability || 'usage');
    await safeRpc(
      db,
      'atax_mcp_upsert_capability_usage_v1',
      {
        owner_subject_in: owner,
        provider_in: provider,
        alias_in: alias,
        capability_in: capKey,
        snapshot_in: snapshot,
      },
      null
    );

    return {
      provider,
      alias,
      checkedAt: snapshot.observed_at || new Date().toISOString(),
      providerReachable: snapshot.confidence !== 'error',
      authVerified: snapshot.confidence !== 'error',
      accountId: match.accountId ?? null,
      snapshot,
      usage: {
        unit: snapshot.unit,
        quota_total: snapshot.quota_total,
        quota_used: snapshot.quota_used,
        quota_remaining: snapshot.quota_remaining,
        reset_at: snapshot.reset_at,
        confidence: snapshot.confidence,
        note: snapshot.note,
      },
      routingUsage: {
        totalCalls: 0,
        successfulCalls: 0,
        failedCalls: 0,
        remainingFraction:
          typeof snapshot.quota_total === 'number' && snapshot.quota_total > 0 && typeof snapshot.quota_remaining === 'number'
            ? Number((snapshot.quota_remaining / snapshot.quota_total).toFixed(4))
            : null,
      },
    };
  }

  async function getComputeAccountUsage(
    suppliedOwner: string | null | undefined,
    providerRaw: string,
    aliasRaw: string
  ): Promise<Record<string, unknown>> {
    return getCapabilityUsage(suppliedOwner, providerRaw, aliasRaw);
  }

  async function getCapabilityOverview(suppliedOwner?: string) {
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const accounts = await listAccounts(owner);
    const usageRows = await safeRpc<Array<Record<string, unknown>>>(
      db,
      'atax_mcp_capability_usage_list_v1',
      { owner_subject_in: owner },
      []
    );

    const usageMap = new Map<string, Record<string, Record<string, unknown>>>();
    for (const row of usageRows) {
      if (!row || typeof row !== 'object') continue;
      const p = String(row.provider || '');
      const a = String(row.alias || '').toUpperCase();
      const c = String(row.capability || '');
      if (!p || !a || !c) continue;
      const k = `${p}:${a}`;
      if (!usageMap.has(k)) usageMap.set(k, {});
      usageMap.get(k)![c] = row;
    }

    // Live usage probes are bounded per overview call: at most a few stale or
    // missing accounts are probed per request so the Worker stays well below
    // its subrequest limit; all other accounts are served from cached snapshots.
    const MAX_OVERVIEW_LIVE_REFRESHES = 3;
    const OVERVIEW_REFRESH_CONCURRENCY = 2;
    const accountsNeedingRefresh = accounts
      .filter((acct) => {
        if (!acct.enabled) return false;
        const existing = usageMap.get(`${acct.provider}:${acct.alias.toUpperCase()}`) || {};
        const entries = Object.values(existing);
        if (entries.length === 0) return true;
        return entries.every((row) => row?.confidence === 'unavailable' || row?.confidence === 'stale');
      })
      .sort((a, b) => {
        const aMissing = Object.keys(usageMap.get(`${a.provider}:${a.alias.toUpperCase()}`) || {}).length === 0 ? 0 : 1;
        const bMissing = Object.keys(usageMap.get(`${b.provider}:${b.alias.toUpperCase()}`) || {}).length === 0 ? 0 : 1;
        return aMissing - bMissing;
      })
      .slice(0, MAX_OVERVIEW_LIVE_REFRESHES);

    if (accountsNeedingRefresh.length > 0) {
      const { accounts: runtimeAccounts } = await loadRuntimeConfigValidated(db, owner).catch(() => ({
        accounts: [] as RuntimeAccount[],
      }));
      const runtimeByKey = new Map<string, RuntimeAccount>();
      for (const ra of runtimeAccounts) {
        runtimeByKey.set(`${String(ra.provider || '').toLowerCase()}:${String(ra.alias || '').toUpperCase()}`, ra);
      }
      let cursor = 0;
      const runners = Array.from(
        { length: Math.max(1, Math.min(OVERVIEW_REFRESH_CONCURRENCY, accountsNeedingRefresh.length)) },
        async () => {
          while (cursor < accountsNeedingRefresh.length) {
            const acct = accountsNeedingRefresh[cursor++];
            const key = `${acct.provider}:${acct.alias.toUpperCase()}`;
            const runtime = runtimeByKey.get(key);
            if (!runtime?.token) continue;
            const manifest = getProviderManifest(acct.provider);
            const primaryCap = manifest?.capabilities?.[0] || Object.keys(acct.capabilities || {})[0] || 'usage';
            try {
              const live = await fetchProviderUsageSnapshot(
                {
                  provider: acct.provider,
                  alias: acct.alias,
                  token: runtime.token,
                  accountId: runtime.accountId ?? acct.accountId ?? null,
                  metadata: runtime.metadata ?? acct.metadata ?? {},
                  capability: primaryCap,
                },
                fetcher
              );
              if (!usageMap.has(key)) usageMap.set(key, {});
              usageMap.get(key)![primaryCap] = live as unknown as Record<string, unknown>;
              await safeRpc(
                db,
                'atax_mcp_upsert_capability_usage_v1',
                {
                  owner_subject_in: owner,
                  provider_in: acct.provider,
                  alias_in: acct.alias,
                  capability_in: String(live.capability || primaryCap),
                  snapshot_in: live,
                },
                null
              ).catch(() => null);
            } catch {
              // Keep the cached/unavailable snapshot when the live probe fails
            }
          }
        }
      );
      await Promise.all(runners);
    }

    const enriched = accounts.map((acct) => {
      const manifest = getProviderManifest(acct.provider);
      const usages = usageMap.get(`${acct.provider}:${acct.alias.toUpperCase()}`) || {};
      const capabilityWeights: Record<string, Record<string, unknown>> = {};
      const normalizedSnapshots: Record<string, unknown> = {};
      for (const [cap, contract] of Object.entries(acct.capabilities || {})) {
        const accountWithUsage = { ...acct, usageSnapshots: usages };
        const elig = evaluateCapabilityEligibility(accountWithUsage, cap, {});
        const weight = computeCapabilityWeight(accountWithUsage, cap, elig, {});
        normalizedSnapshots[cap] = elig.usage || normalizeUsageSnapshot({ capability: cap }, manifest ? { ...manifest } : null);
        capabilityWeights[cap] = {
          eligible: elig.eligible,
          weight,
          reasons: elig.reasons,
          quota_unit: contract.quota_unit || manifest?.quota_unit || 'units',
        };
      }
      return {
        ...acct,
        usageSnapshots: normalizedSnapshots,
        capabilityWeights,
      };
    });

    return {
      ownerSubject: owner,
      accounts: enriched,
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Cached-only compute environment snapshot for dashboard surfaces.
   * Never probes provider APIs live (no subrequest fanout); quota data is
   * served from persisted usage snapshots with last-observed timestamps so
   * callers can refresh individual accounts on demand.
   */
  async function getComputeEnvironmentSnapshot() {
    const accounts = await listAccounts();
    let usageRows: Array<Record<string, unknown>> = [];
    try {
      const db = await open();
      const owner = await ownerSubject(db);
      usageRows = await safeRpc<Array<Record<string, unknown>>>(
        db,
        'atax_mcp_capability_usage_list_v1',
        { owner_subject_in: owner },
        []
      );
    } catch {
      usageRows = [];
    }

    const usageMap = new Map<string, Record<string, Record<string, unknown>>>();
    for (const row of usageRows) {
      if (!row || typeof row !== 'object') continue;
      const p = String(row.provider || '');
      const a = String(row.alias || '').toUpperCase();
      const c = String(row.capability || '');
      if (!p || !a || !c) continue;
      const k = `${p}:${a}`;
      if (!usageMap.has(k)) usageMap.set(k, {});
      usageMap.get(k)![c] = row;
    }

    const enriched = accounts.map((acct) => {
      const manifest = getProviderManifest(acct.provider);
      const usages = usageMap.get(`${acct.provider}:${acct.alias.toUpperCase()}`) || {};
      const observedTimes = Object.values(usages)
        .map((snap) => (snap && typeof snap.observed_at === 'string' ? Date.parse(snap.observed_at) : Number.NaN))
        .filter((t) => Number.isFinite(t));
      return {
        provider: acct.provider,
        providerLabel: manifest?.label || acct.provider,
        quotaUnit: manifest?.quota_unit || 'units',
        alias: acct.alias,
        accountId: acct.accountId,
        enabled: acct.enabled,
        verifiedIdentity: acct.verifiedIdentity ?? null,
        lastProbeOk: acct.lastProbeOk ?? null,
        lastProbeAt: acct.lastProbeAt ?? null,
        capabilities: Object.keys(acct.capabilities || {}),
        usageSnapshots: usages,
        lastObservedAt: observedTimes.length > 0 ? new Date(Math.max(...observedTimes)).toISOString() : null,
      };
    });

    return {
      accounts: enriched,
      checkedAt: new Date().toISOString(),
    };
  }

  async function evaluateRouting(
    suppliedOwner: string | undefined,
    input: { kind?: 'ci_cd' | 'compute'; request?: ComputeRequestContract }
  ) {
    const overview = await getCapabilityOverview(suppliedOwner);
    const req = input.request || {};
    const isCicd = input.kind === 'ci_cd' || (!input.kind && (!req.capability || req.capability === 'ci_cd'));
    if (isCicd) {
      return {
        router: 'ci_cd',
        ...allocateCiExecution(overview.accounts, req as Record<string, unknown>),
      };
    }
    return {
      router: 'compute',
      ...(await routeFernaComputeViaGravity(overview.accounts, req)),
    };
  }

  async function executeRouting(
    suppliedOwner: string | undefined,
    input: {
      kind?: 'ci_cd' | 'compute';
      request?: ComputeRequestContract;
      dispatch?: {
        repository?: string;
        ref?: string;
        branch?: string;
        workflow?: string;
        project?: string;
        definitionId?: number;
      };
    }
  ) {
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const overview = await getCapabilityOverview(owner);
    const req = input.request || {};
    const isCicd = input.kind === 'ci_cd' || (!input.kind && (!req.capability || req.capability === 'ci_cd'));

    if (isCicd) {
      const cicdEval = {
        router: 'ci_cd',
        ...allocateCiExecution(overview.accounts, req as Record<string, unknown>),
      } as any & {
        router: string;
        ci_execution_provider?: string;
        fmrl_workspace_account?: Record<string, unknown> | null;
      };
      if (cicdEval.tier === 'A_LOCAL_RUNTIME') {
        return { ...cicdEval, dispatched: false };
      }
      if (!cicdEval.selected?.provider || !cicdEval.selected?.alias) {
        return { ...cicdEval, dispatched: false };
      }
      const { accounts: runtimeAccounts } = await loadRuntimeConfigValidated(db, owner);
      let execution: Record<string, unknown> | null = null;
      let finalTier = cicdEval.tier;
      let finalMode = cicdEval.execution_mode;
      let finalProvider = cicdEval.selected.provider;
      let finalAlias = cicdEval.selected.alias;
      let finalWeight = cicdEval.selected.weight ?? null;
      let finalUnit = cicdEval.selected.unit || 'units';
      let finalRemaining = cicdEval.selected.remaining_native_quota ?? null;
      let finalReason = cicdEval.reason;
      let finalCiExecutionProvider = cicdEval.ci_execution_provider;
      let finalFmrlAccount: Record<string, unknown> | null =
        (cicdEval.fmrl_workspace_account as Record<string, unknown> | null) ?? null;
      let attempts: unknown[] = [];
      let failoverUsed = false;

      if (input.dispatch?.repository) {
        const result = await executeCiWithFailover({
          accounts: overview.accounts,
          request: { ...(req as Record<string, unknown>), ...input.dispatch, owner, db },
          resolveCredential: (prov: string, alias: string) => {
            const cred = runtimeAccounts.find(
              (a) => a.provider.toLowerCase() === prov.toLowerCase() && a.alias.toUpperCase() === alias.toUpperCase()
            );
            if (!cred?.token) {
              throw new VaultError(`Selected routing account credential not available for ${prov}:${alias}.`, 404);
            }
            return { token: cred.token, accountId: cred.accountId ?? null, metadata: cred.metadata ?? {} };
          },
          fetcher,
        });
        const sel = (result.selected as Record<string, unknown> | null) || null;
        if (!result.ok || !sel?.provider || !sel?.alias) {
          throw new VaultError(String(result.reason || 'CI dispatch failed across eligible accounts.'), 502);
        }
        execution = (result.execution as Record<string, unknown>) || null;
        finalTier = String(result.tier || finalTier);
        finalMode = String(result.execution_mode || finalMode);
        finalProvider = String(sel.provider);
        finalAlias = String(sel.alias);
        finalWeight = typeof sel.weight === 'number' ? sel.weight : finalWeight;
        finalUnit = typeof sel.unit === 'string' ? sel.unit : finalUnit;
        finalRemaining = typeof sel.remaining_native_quota === 'number' ? sel.remaining_native_quota : finalRemaining;
        finalReason = String(result.reason || finalReason);
        finalCiExecutionProvider = typeof result.ci_execution_provider === 'string' ? result.ci_execution_provider : finalCiExecutionProvider;
        finalFmrlAccount = (result.fmrl_workspace_account as Record<string, unknown> | null) ?? null;
        attempts = Array.isArray(result.attempts) ? result.attempts : [];
        failoverUsed = Boolean(result.failover_used);
      }

      const executionRecordId = await safeRpc(
        db,
        'atax_mcp_routing_execution_record_v1',
        {
          owner_subject_in: owner,
          execution_in: {
            router_kind: 'ci_cd',
            capability: 'ci_cd',
            tier: finalTier,
            execution_mode: finalMode,
            provider: finalProvider,
            alias: finalAlias,
            execution_id: execution?.execution_id || execution?.request_id || execution?.external_run_id || null,
            external_run_id: execution?.external_run_id ? String(execution.external_run_id) : null,
            status: execution?.status || execution?.state || 'planned',
            weight: finalWeight,
            reason: finalReason,
            estimated_usage: {
              unit: finalUnit,
              remaining_before: finalRemaining,
            },
            evidence: execution || { dry_run: true },
          },
        },
        null
      );
      return {
        ...cicdEval,
        tier: finalTier,
        execution_mode: finalMode,
        ci_execution_provider: finalCiExecutionProvider,
        fmrl_workspace_account: finalFmrlAccount,
        attempts,
        failover_used: failoverUsed,
        executionRecordId,
        execution,
      };
    }

    const compEval = {
      router: 'compute',
      ...(await routeFernaComputeViaGravity(overview.accounts, req)),
    } as any & { router: string };
    const executionRecordId = compEval.selected
      ? await safeRpc(
          db,
          'atax_mcp_routing_execution_record_v1',
          {
            owner_subject_in: owner,
            execution_in: {
              router_kind: 'compute',
              capability: compEval.capability,
              tier: 'COMPUTE_GRAVITY',
              execution_mode:
                compEval.selected.provider === 'google_cloud' ? 'cloud_shell_or_gcp' : 'provider_compute',
              provider: compEval.selected.provider,
              alias: compEval.selected.alias,
              status: 'selected',
              weight: compEval.selected.weight,
              reason: compEval.selected.reason,
              estimated_usage: {
                unit: compEval.selected.unit,
                remaining_before: compEval.selected.remaining_native_quota,
              },
              evidence: { contract: compEval.contractValidated },
            },
          },
          null
        )
      : null;
    return { ...compEval, executionRecordId };
  }

  async function listRoutingExecutions(suppliedOwner?: string, limit = 30) {
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const list = await safeRpc<Array<Record<string, unknown>>>(
      db,
      'atax_mcp_routing_executions_list_v1',
      { owner_subject_in: owner, limit_in: limit },
      []
    );
    return Array.isArray(list) ? list : [];
  }

  async function listBackupPolicies(suppliedOwner?: string) {
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const list = await safeRpc<Array<Record<string, unknown>>>(
      db,
      'atax_mcp_backup_policies_list_v1',
      { owner_subject_in: owner },
      []
    );
    return Array.isArray(list) ? list : [];
  }

  async function upsertBackupPolicy(suppliedOwner: string | undefined, policyInput: BackupPolicyInput) {
    const validation = validateBackupPolicy(policyInput);
    if (!validation.valid) {
      throw new VaultError(`Invalid backup policy: ${validation.errors.join(' ')}`, 400);
    }
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    return db.rpc('atax_mcp_backup_policy_upsert_v1', {
      owner_subject_in: owner,
      policy_in: validation.policy,
    });
  }

  async function deleteBackupPolicy(suppliedOwner: string | undefined, policyId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(String(policyId || ''))) {
      throw new VaultError('Invalid backup policy UUID.', 400);
    }
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    await db.rpc('atax_mcp_backup_policy_delete_v1', {
      owner_subject_in: owner,
      policy_id_in: policyId,
    });
  }

  async function syncBackupPolicy(suppliedOwner: string | undefined, policyId: string) {
    const policies = await listBackupPolicies(suppliedOwner);
    const policy = policies.find((p) => String(p.id) === policyId) as unknown as BackupPolicyInput | undefined;
    if (!policy) throw new VaultError('Backup policy not found.', 404);

    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const { accounts } = await loadRuntimeConfigValidated(db, owner);
    const credMap = new Map<string, CredentialEntry>();
    for (const acct of accounts) {
      credMap.set(`${acct.provider}:${acct.alias}`, {
        token: acct.token,
        accountId: acct.accountId ?? null,
        metadata: acct.metadata ?? {},
      });
    }
    const result = await executeBackupSync(policy, credMap, fetcher);
    await safeRpc(
      db,
      'atax_mcp_backup_run_record_v1',
      {
        owner_subject_in: owner,
        policy_id_in: policyId,
        run_in: result,
      },
      null
    );
    return result;
  }

  return {
    listAccounts,
    getCapabilityOverview,
    getCapabilityUsage,
    getComputeEnvironmentSnapshot,
    getComputeAccountUsage,
    upsertSecret,
    updateAccount,
    exportCredentials,
    importCredentials,
    setAccountEnabled,
    deleteAccount,
    testAccountConnection,
    evaluateRouting,
    executeRouting,
    listRoutingExecutions,
    listBackupPolicies,
    upsertBackupPolicy,
    deleteBackupPolicy,
    syncBackupPolicy,
  };
}
