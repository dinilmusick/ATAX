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
  routeCicdExecution,
  routeComputeExecution,
  type ComputeRequestContract,
} from '../tools/atax-mcp/gravity-router.mjs';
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
import {
  groupAccountsByCanonicalIdentity,
  normalizeAccountIdentity,
  resolveAccountIdentity,
  scrubSecretFields,
  type AccountResolutionResult,
  type NormalizedAccountIdentity,
} from '../tools/atax-mcp/account-identity.mjs';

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
  identity?: NormalizedAccountIdentity;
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
  identity?: NormalizedAccountIdentity;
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
  env: Record<string, string | undefined> = process.env
): ConnectionInspection {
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
  canonicalUsername?: string | null;
  displayName?: string | null;
  accountName?: string | null;
  primaryEmail?: string | null;
  organizationName?: string | null;
  verificationStatus?: string | null;
  verifiedAt?: string | null;
  identityProfile?: Record<string, unknown>;
  lastProbeOk?: boolean | null;
  lastProbeStatus?: number | null;
  lastProbeSummary?: string | null;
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
    let raw: unknown = null;
    try {
      raw = await db.rpc('atax_mcp_provider_summary_v2', { owner_subject_in: owner });
    } catch (err) {
      if (err instanceof VaultError && err.statusCode === 404) {
        raw = await db.rpc('atax_mcp_provider_summary_v1', { owner_subject_in: owner });
      } else {
        throw err;
      }
    }
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
      .map((item) => {
        const provider = String(item.provider || 'github') as ProviderType;
        const alias = String(item.alias || '');
        const accountId = item.accountId ? String(item.accountId) : null;
        const metadata = isPlainObject(item.metadata) ? item.metadata : {};
        const policyConstraints = isPlainObject(item.policyConstraints) ? item.policyConstraints : {};
        const capabilities = resolveAccountCapabilities(provider, { accountId, metadata, policyConstraints });
        const lastProbeOk = typeof item.lastProbeOk === 'boolean' ? item.lastProbeOk : null;
        const lastProbeStatus = typeof item.lastProbeStatus === 'number' ? item.lastProbeStatus : null;
        const lastProbeAt = typeof item.lastProbeAt === 'string' ? item.lastProbeAt : null;
        const verifiedIdentity = typeof item.verifiedIdentity === 'string' ? item.verifiedIdentity : null;
        const identity = scrubSecretFields(
          normalizeAccountIdentity(item, {
            provider,
            alias,
            accountId,
            metadata,
            verifiedIdentity,
            lastProbeOk,
            lastProbeStatus,
            lastProbeAt,
          })
        );
        return {
          id: String(item.id || ''),
          provider,
          alias,
          accountId: accountId ?? identity.provider_account_id ?? null,
          enabled: item.enabled !== false,
          metadata,
          policyConstraints,
          verifiedIdentity: verifiedIdentity ?? identity.verified_identity ?? null,
          identity,
          lastProbeOk,
          lastProbeStatus,
          lastProbeSummary: typeof item.lastProbeSummary === 'string' ? item.lastProbeSummary : null,
          lastProbeAt,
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
      Object.keys(valid.metadata).length > 0 || Object.keys(valid.policyConstraints).length > 0;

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
        ? { metadata: valid.metadata, policyConstraints: valid.policyConstraints }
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

  async function resolveAccount(
    suppliedOwner: string | undefined,
    input: {
      provider: string;
      identifier?: string | null;
      identifierType?: string;
      refresh?: boolean;
      requireFresh?: boolean;
    }
  ): Promise<AccountResolutionResult> {
    const provider = assertValidProviderId(input.provider);
    const db = await open();
    const owner = await ownerSubject(db, suppliedOwner);
    const [summaries, runtimeCfg] = await Promise.all([
      listAccounts(owner),
      loadRuntimeConfigValidated(db, owner),
    ]);

    if (runtimeCfg.ownerMismatch) {
      throw new VaultError('Configured Vault owner does not match the instance owner.', 403);
    }

    const tokenByKey = new Map<string, RuntimeAccount>();
    for (const acct of runtimeCfg.accounts) {
      tokenByKey.set(`${String(acct.provider || '').toLowerCase()}:${String(acct.alias || '').toUpperCase()}`, acct);
    }

    const entries = summaries
      .filter((s) => s.provider === provider)
      .map((s) => {
        const rt = tokenByKey.get(`${s.provider}:${s.alias.toUpperCase()}`);
        return {
          ...s,
          token: rt?.token ?? null,
        };
      });

    const result = await resolveAccountIdentity({
      entries,
      provider,
      identifier: input.identifier ?? null,
      identifierType: input.identifierType || 'auto',
      refresh: input.refresh !== false,
      requireFresh: input.requireFresh === true,
      fetcher,
      db,
      actorSubject: owner,
    });

    return scrubSecretFields(result);
  }

  async function getAccountByIdentifier(
    suppliedOwner: string | undefined,
    providerRaw: string,
    identifier: string
  ): Promise<{ ok: boolean; account: ProviderAccountSummary | null; resolution: AccountResolutionResult }> {
    const resolution = await resolveAccount(suppliedOwner, {
      provider: providerRaw,
      identifier,
      refresh: true,
    });
    if (!resolution.ok || !resolution.selected_alias) {
      return { ok: false, account: null, resolution };
    }
    const accounts = await listAccounts(suppliedOwner);
    const account =
      accounts.find(
        (a) =>
          a.provider === resolution.provider &&
          a.alias.toUpperCase() === resolution.selected_alias?.toUpperCase()
      ) || null;
    return { ok: true, account, resolution };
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
        metadata: summary.metadata ?? runtime.metadata ?? {},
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

    const normalizedIdentity = scrubSecretFields(
      normalizeAccountIdentity(
        {
          ...(isPlainObject((probe as Record<string, unknown>).identity)
            ? ((probe as Record<string, unknown>).identity as Record<string, unknown>)
            : {}),
          provider,
          alias,
          verified: Boolean(probe.ok),
          verified_at: probe.ok ? probe.checkedAt : null,
          verified_identity: probe.verifiedIdentity ?? null,
          statusCode: probe.statusCode,
          ok: probe.ok,
          summary: probe.summary,
        },
        {
          provider,
          alias,
          accountId: match.accountId ?? null,
          metadata: match.metadata ?? {},
        }
      )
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
      verifiedIdentity: probe.verifiedIdentity ?? normalizedIdentity.verified_identity,
      identity: normalizedIdentity,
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
        verified_identity_in: result.verifiedIdentity ?? null,
        summary_in: result.summary,
        identity_in: normalizedIdentity,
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

    const accountsNeedingRefresh = accounts.filter((acct) => {
      if (!acct.enabled) return false;
      const existing = usageMap.get(`${acct.provider}:${acct.alias.toUpperCase()}`) || {};
      const entries = Object.values(existing);
      if (entries.length === 0) return true;
      return entries.every((row) => row?.confidence === 'unavailable' || row?.confidence === 'stale');
    });

    if (accountsNeedingRefresh.length > 0) {
      const { accounts: runtimeAccounts } = await loadRuntimeConfigValidated(db, owner).catch(() => ({
        accounts: [] as RuntimeAccount[],
      }));
      const runtimeByKey = new Map<string, RuntimeAccount>();
      for (const ra of runtimeAccounts) {
        runtimeByKey.set(`${String(ra.provider || '').toLowerCase()}:${String(ra.alias || '').toUpperCase()}`, ra);
      }
      await Promise.allSettled(
        accountsNeedingRefresh.map(async (acct) => {
          const key = `${acct.provider}:${acct.alias.toUpperCase()}`;
          const runtime = runtimeByKey.get(key);
          if (!runtime?.token) return;
          const manifest = getProviderManifest(acct.provider);
          const primaryCap = manifest?.capabilities?.[0] || Object.keys(acct.capabilities || {})[0] || 'usage';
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
        })
      );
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
      canonicalIdentities: groupAccountsByCanonicalIdentity(enriched).map((g) => ({
        canonical_key: g.canonicalKey,
        provider: g.provider,
        aliases: g.entries.map((x) => x.entry.alias as string).sort(),
        identity: scrubSecretFields(g.identity),
      })),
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
        ...routeCicdExecution(overview.accounts, req),
      };
    }
    return {
      router: 'compute',
      ...routeComputeExecution(overview.accounts, req),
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
    const evaluation = await evaluateRouting(owner, input);

    if (evaluation.router === 'ci_cd') {
      const cicdEval = evaluation as ReturnType<typeof routeCicdExecution> & { router: string };
      if (cicdEval.tier === 'A_LOCAL_RUNTIME') {
        return { ...cicdEval, dispatched: false };
      }
      if (!cicdEval.selected?.provider || !cicdEval.selected?.alias) {
        return { ...cicdEval, dispatched: false };
      }
      const { accounts } = await loadRuntimeConfigValidated(db, owner);
      const cred = accounts.find(
        (a) => a.provider === cicdEval.selected?.provider && a.alias === cicdEval.selected?.alias
      );
      if (!cred) {
        throw new VaultError('Selected routing account credential not available.', 404);
      }
      let execution: Record<string, unknown> | null = null;
      if (input.dispatch?.repository) {
        execution = await dispatchRemoteCi(
          cicdEval,
          { token: cred.token, accountId: cred.accountId ?? null, metadata: cred.metadata ?? {} },
          { ...input.dispatch, owner },
          fetcher
        );
      }
      const executionRecordId = await safeRpc(
        db,
        'atax_mcp_routing_execution_record_v1',
        {
          owner_subject_in: owner,
          execution_in: {
            router_kind: 'ci_cd',
            capability: 'ci_cd',
            tier: cicdEval.tier,
            execution_mode: cicdEval.execution_mode,
            provider: cicdEval.selected.provider,
            alias: cicdEval.selected.alias,
            execution_id: execution?.execution_id || execution?.request_id || execution?.external_run_id || null,
            external_run_id: execution?.external_run_id ? String(execution.external_run_id) : null,
            status: execution?.status || execution?.state || 'planned',
            weight: cicdEval.selected.weight ?? null,
            reason: cicdEval.reason,
            estimated_usage: {
              unit: cicdEval.selected.unit || 'units',
              remaining_before: cicdEval.selected.remaining_native_quota ?? null,
            },
            evidence: execution || { dry_run: true },
          },
        },
        null
      );
      return { ...cicdEval, executionRecordId, execution };
    }

    const compEval = evaluation as ReturnType<typeof routeComputeExecution> & { router: string };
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
              reason: compEval.selected?.reason ?? 'No eligible compute account satisfies the request constraints.',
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
    resolveAccount,
    getAccountByIdentifier,
    getCapabilityOverview,
    getCapabilityUsage,
    getComputeAccountUsage,
    upsertSecret,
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
