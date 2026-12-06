/**
 * Canonical Account Identity Persistence, Normalization, Deduplication, and Resolution.
 * Consumes normalized identities from provider-adapters.mjs (Agent 1) without
 * duplicating upstream provider API calls or introducing a separate identity schema.
 *
 * Pure ES module (zero external npm dependencies). Never returns credentials or secrets.
 * Raw credentials are resolved only through the explicit private resolver path.
 */
import { probeProviderAccount } from './provider-adapters.mjs';

export const VERIFICATION_STATUSES = Object.freeze([
  'verified',
  'partial',
  'unverified',
  'stale',
  'unavailable',
  'permission_denied',
  'insufficient_scope',
  'invalid_credentials',
  'api_failure',
  'unsupported',
  'ambiguous',
]);

export const IDENTIFIER_TYPES = Object.freeze([
  'auto',
  'alias',
  'canonical_username',
  'primary_email',
  'display_name',
  'account_name',
  'provider_account_id',
  'organization',
]);

export const DEFAULT_IDENTITY_TTL_SECONDS = 3600;

const SECRET_KEYS = new Set([
  'token',
  'credential',
  'secret',
  'password',
  'api_key',
  'apiKey',
  'authorization',
  'authHeader',
  'headers',
]);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const cleanStr = (v) => {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length > 0 ? s : null;
};

const normHandle = (v) => {
  const s = cleanStr(v);
  return s ? s.replace(/^@+/, '').toLowerCase() : null;
};

export function scrubSecretFields(value) {
  if (!isObj(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEYS.has(k)) continue;
    if (Array.isArray(v)) {
      out[k] = v.map((item) => (isObj(item) ? scrubSecretFields(item) : item));
    } else if (isObj(v)) {
      out[k] = scrubSecretFields(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function deriveStatusFromProbe(probe) {
  if (!probe || typeof probe !== 'object') return 'unverified';
  if (probe.identity?.verification_status && VERIFICATION_STATUSES.includes(probe.identity.verification_status)) {
    return probe.identity.verification_status;
  }
  if (probe.ok || probe.authVerified) return 'verified';
  const code = Number(probe.statusCode);
  if (code === 401 || code === 403) return 'permission_denied';
  if (code === 501) return 'unsupported';
  if (code >= 400) return 'unavailable';
  return 'unverified';
}

function collectOrgsAndTeams(raw, meta) {
  const orgs = new Set();
  const teams = new Set();
  const addOrg = (v) => {
    if (typeof v === 'string') {
      const s = cleanStr(v);
      if (s) orgs.add(s);
    } else if (isObj(v)) {
      for (const k of ['slug', 'name', 'login', 'id']) {
        const s = cleanStr(typeof v[k] === 'number' ? String(v[k]) : v[k]);
        if (s) orgs.add(s);
      }
    }
  };
  const addTeam = (v) => {
    if (typeof v === 'string') {
      const s = cleanStr(v);
      if (s) teams.add(s);
    } else if (isObj(v)) {
      for (const k of ['slug', 'name', 'id']) {
        const s = cleanStr(typeof v[k] === 'number' ? String(v[k]) : v[k]);
        if (s) teams.add(s);
      }
    }
  };
  if (cleanStr(raw?.organization_name)) orgs.add(raw.organization_name.trim());
  if (cleanStr(raw?.organizationName)) orgs.add(raw.organizationName.trim());
  if (Array.isArray(raw?.organizations)) raw.organizations.forEach(addOrg);
  if (Array.isArray(raw?.teams)) raw.teams.forEach(addTeam);
  if (meta) {
    for (const k of ['org', 'org_slug', 'organization_slug', 'organization_name', 'workspace']) {
      if (cleanStr(meta[k])) orgs.add(meta[k].trim());
    }
    for (const k of ['team', 'team_id', 'team_slug', 'team_name']) {
      if (cleanStr(meta[k])) teams.add(meta[k].trim());
    }
  }
  return {
    organizations: [...orgs],
    teams: [...teams],
  };
}

/**
 * Normalize an identity payload from Agent 1's probeProviderAccount(), persisted DB columns,
 * or legacy verifiedIdentity strings into the canonical normalized_identity_contract.
 */
export function normalizeAccountIdentity(raw = null, defaults = {}) {
  const src = isObj(raw) ? scrubSecretFields(raw) : {};
  const profile = isObj(src.identity)
    ? scrubSecretFields(src.identity)
    : isObj(src.identityProfile)
      ? scrubSecretFields(src.identityProfile)
      : isObj(src.identity_profile)
        ? scrubSecretFields(src.identity_profile)
        : {};
  const meta = isObj(defaults.metadata) ? scrubSecretFields(defaults.metadata) : {};

  const provider = cleanStr(src.provider || profile.provider || defaults.provider)?.toLowerCase() || '';
  const alias = cleanStr(src.alias || profile.alias || defaults.alias)?.toUpperCase() || '';

  const legacyVerified = cleanStr(
    src.verifiedIdentity ?? src.verified_identity ?? profile.verified_identity ?? defaults.verifiedIdentity
  );

  let canonicalUsername = cleanStr(
    src.canonical_username ?? src.canonicalUsername ?? profile.canonical_username
  );
  if (!canonicalUsername && legacyVerified && legacyVerified.startsWith('@')) {
    canonicalUsername = legacyVerified.slice(1);
  }

  const primaryEmail = cleanStr(src.primary_email ?? src.primaryEmail ?? profile.primary_email);
  const displayName = cleanStr(src.display_name ?? src.displayName ?? profile.display_name);
  const accountName = cleanStr(
    src.account_name ?? src.accountName ?? profile.account_name ?? displayName ?? canonicalUsername
  );

  const orgName = cleanStr(
    src.organization_name ??
      src.organizationName ??
      profile.organization_name ??
      meta.org ??
      meta.org_slug ??
      meta.organization_slug ??
      meta.workspace
  );

  const providerAccountId = cleanStr(
    src.provider_account_id ??
      src.providerAccountId ??
      profile.provider_account_id ??
      defaults.providerAccountId ??
      defaults.accountId
  );

  const verifiedAt = cleanStr(
    src.verified_at ??
      src.verifiedAt ??
      profile.verified_at ??
      src.checkedAt ??
      src.lastProbeAt ??
      defaults.verifiedAt ??
      defaults.lastProbeAt
  );

  let verificationStatus = cleanStr(
    src.verification_status ?? src.verificationStatus ?? profile.verification_status ?? defaults.verificationStatus
  );
  if (!verificationStatus || !VERIFICATION_STATUSES.includes(verificationStatus)) {
    if (typeof src.ok === 'boolean' || typeof src.authVerified === 'boolean' || typeof src.statusCode === 'number') {
      verificationStatus = deriveStatusFromProbe(src);
    } else if (defaults.lastProbeOk === true) {
      verificationStatus = 'verified';
    } else if (defaults.lastProbeOk === false) {
      verificationStatus = defaults.lastProbeStatus === 401 || defaults.lastProbeStatus === 403 ? 'permission_denied' : 'unavailable';
    } else if (legacyVerified || canonicalUsername || primaryEmail || providerAccountId) {
      verificationStatus = verifiedAt ? 'verified' : 'unverified';
    } else {
      verificationStatus = 'unverified';
    }
  }

  const verified =
    typeof src.verified === 'boolean'
      ? src.verified
      : typeof profile.verified === 'boolean'
        ? profile.verified
        : verificationStatus === 'verified' || verificationStatus === 'partial';

  const verifiedIdentity =
    legacyVerified ||
    (canonicalUsername ? `@${canonicalUsername.replace(/^@+/, '')}` : null) ||
    primaryEmail ||
    displayName ||
    accountName ||
    orgName ||
    providerAccountId ||
    null;

  const fieldProvenance = isObj(src.field_provenance)
    ? src.field_provenance
    : isObj(profile.field_provenance)
      ? profile.field_provenance
      : {};
  const unavailableReasons = isObj(src.unavailable_reasons)
    ? src.unavailable_reasons
    : isObj(profile.unavailable_reasons)
      ? profile.unavailable_reasons
      : {};

  const { organizations, teams } = collectOrgsAndTeams({ ...profile, ...src, organization_name: orgName }, meta);

  return {
    alias,
    provider,
    verified,
    verified_at: verifiedAt,
    account_name: accountName,
    display_name: displayName,
    primary_email: primaryEmail,
    organization_name: orgName,
    canonical_username: canonicalUsername,
    provider_account_id: providerAccountId,
    verified_identity: verifiedIdentity,
    organizations,
    teams,
    field_provenance: fieldProvenance,
    unavailable_reasons: unavailableReasons,
    verification_status: verificationStatus,
  };
}

export function isIdentityStale(identity, { maxAgeSeconds = DEFAULT_IDENTITY_TTL_SECONDS, nowMs = Date.now() } = {}) {
  if (!identity || typeof identity !== 'object') return true;
  if (identity.verification_status === 'unverified' || identity.verification_status === 'stale') {
    return true;
  }
  if (!identity.verified_at) return true;
  const ts = Date.parse(identity.verified_at);
  if (!Number.isFinite(ts)) return true;
  return nowMs - ts > maxAgeSeconds * 1000;
}

/**
 * Deterministic canonical identity key for deduplicating multiple aliases pointing
 * to the same real upstream provider account.
 */
export function canonicalIdentityKey(providerRaw, identity, entry = {}) {
  const provider = String(providerRaw || identity?.provider || entry?.provider || '').trim().toLowerCase();
  const id = normalizeAccountIdentity(identity, {
    provider,
    alias: entry?.alias,
    accountId: entry?.accountId,
    verifiedIdentity: entry?.verifiedIdentity,
    metadata: entry?.metadata,
  });

  if (id.provider_account_id) {
    return `${provider}:id:${id.provider_account_id.toLowerCase()}`;
  }
  if (id.canonical_username) {
    return `${provider}:user:${normHandle(id.canonical_username)}`;
  }
  if (id.primary_email) {
    return `${provider}:email:${id.primary_email.toLowerCase()}`;
  }
  if (id.verified_identity) {
    return `${provider}:vid:${normHandle(id.verified_identity)}`;
  }
  return `${provider}:alias:${String(id.alias || entry?.alias || 'UNKNOWN').toUpperCase()}`;
}

/**
 * Persist refreshed non-secret identity into canonical ATAX/Supabase state.
 * Non-fatal when db is absent or read-only test fixture lacks the RPC.
 */
export async function persistAccountIdentity(db, actorSubject, provider, alias, identity, probeResult = null) {
  if (!db || typeof db.rpc !== 'function') return { persisted: false, reason: 'no_db' };
  const normalized = normalizeAccountIdentity(identity, { provider, alias });
  const safeIdentity = scrubSecretFields(normalized);

  if (probeResult && typeof probeResult === 'object') {
    try {
      await db.rpc('atax_mcp_audit_provider_test_v2', {
        provider_in: normalized.provider,
        alias_in: normalized.alias,
        ok_in: Boolean(probeResult.ok),
        status_code_in: Number(probeResult.statusCode || (probeResult.ok ? 200 : 502)),
        actor_subject_in: actorSubject || 'atax-mcp-operator',
        verified_identity_in: normalized.verified_identity,
        summary_in: String(probeResult.summary || '').slice(0, 500),
        identity_in: safeIdentity,
      });
      return { persisted: true, rpc: 'atax_mcp_audit_provider_test_v2' };
    } catch {
      // Fall through to dedicated identity upsert or v1 audit
    }
  }

  try {
    await db.rpc('atax_mcp_provider_identity_upsert_v1', {
      owner_subject_in: actorSubject || 'atax-mcp-operator',
      provider_in: normalized.provider,
      alias_in: normalized.alias,
      identity_in: safeIdentity,
      actor_subject_in: actorSubject || 'atax-mcp-operator',
    });
    return { persisted: true, rpc: 'atax_mcp_provider_identity_upsert_v1' };
  } catch {
    if (probeResult && typeof probeResult === 'object') {
      try {
        await db.rpc('atax_mcp_audit_provider_test_v1', {
          provider_in: normalized.provider,
          alias_in: normalized.alias,
          ok_in: Boolean(probeResult.ok),
          status_code_in: Number(probeResult.statusCode || (probeResult.ok ? 200 : 502)),
          actor_subject_in: actorSubject || 'atax-mcp-operator',
        });
        return { persisted: true, rpc: 'atax_mcp_audit_provider_test_v1' };
      } catch {
        return { persisted: false, reason: 'rpc_unavailable' };
      }
    }
    return { persisted: false, reason: 'rpc_unavailable' };
  }
}

/**
 * Refresh identity through Agent 1's provider adapter (`probeProviderAccount`)
 * and persist the normalized identity in Supabase.
 */
export async function refreshAccountIdentity(
  entry,
  { fetcher = fetch, db = null, actorSubject = null, probeFn = probeProviderAccount } = {}
) {
  if (!entry || !entry.provider || !entry.alias) {
    return { ok: false, errorCode: 'not_found', identity: null, probe: null };
  }
  if (entry.enabled === false) {
    return {
      ok: false,
      errorCode: 'unavailable',
      identity: normalizeAccountIdentity(entry.identity || entry.identityProfile, entry),
      probe: { ok: false, statusCode: 403, summary: 'Account is disabled.' },
    };
  }

  let probe;
  try {
    probe = await probeFn(
      {
        provider: entry.provider,
        alias: entry.alias,
        token: entry.token,
        accountId: entry.accountId ?? null,
        metadata: entry.metadata ?? {},
      },
      fetcher
    );
  } catch (err) {
    return {
      ok: false,
      errorCode: 'unavailable',
      identity: normalizeAccountIdentity(
        { ...(entry.identity || {}), verification_status: 'unavailable' },
        entry
      ),
      probe: {
        ok: false,
        statusCode: 502,
        summary: err instanceof Error ? err.message : 'Provider probe failed.',
      },
    };
  }

  const normalized = normalizeAccountIdentity(
    {
      ...(isObj(probe.identity) ? probe.identity : {}),
      provider: entry.provider,
      alias: entry.alias,
      verified: Boolean(probe.ok),
      verified_at: probe.ok ? probe.checkedAt || new Date().toISOString() : entry.verifiedAt || null,
      verified_identity: probe.verifiedIdentity ?? probe.identity?.verified_identity ?? entry.verifiedIdentity ?? null,
      verification_status: deriveStatusFromProbe(probe),
      unavailable_reasons: {
        ...(isObj(probe.identity?.unavailable_reasons) ? probe.identity.unavailable_reasons : {}),
        ...(!probe.ok && probe.summary ? { probe: probe.summary } : {}),
      },
    },
    entry
  );

  await persistAccountIdentity(db, actorSubject, entry.provider, entry.alias, normalized, probe);

  let errorCode = null;
  if (!probe.ok) {
    if (
      probe.statusCode === 401 ||
      probe.statusCode === 403 ||
      normalized.verification_status === 'permission_denied' ||
      normalized.verification_status === 'insufficient_scope' ||
      normalized.verification_status === 'invalid_credentials'
    ) {
      errorCode = 'provider_auth_failed';
    } else {
      errorCode = 'unavailable';
    }
  }

  return {
    ok: Boolean(probe.ok),
    errorCode,
    identity: normalized,
    probe,
  };
}

function matchEntryAgainstIdentifier(entry, identity, rawIdentifier, identifierType = 'auto') {
  const idStr = cleanStr(rawIdentifier);
  if (!idStr) return null;
  const lower = idStr.toLowerCase();
  const handle = normHandle(idStr);
  const type = IDENTIFIER_TYPES.includes(identifierType) ? identifierType : 'auto';

  const checkAlias = () => String(entry.alias || '').toUpperCase() === idStr.toUpperCase();
  const checkImmutableId = () =>
    (identity.provider_account_id && identity.provider_account_id.toLowerCase() === lower) ||
    (entry.accountId && String(entry.accountId).toLowerCase() === lower);
  const checkUsername = () =>
    (identity.canonical_username && normHandle(identity.canonical_username) === handle) ||
    (identity.verified_identity && identity.verified_identity.startsWith('@') && normHandle(identity.verified_identity) === handle);
  const checkEmail = () => identity.primary_email && identity.primary_email.toLowerCase() === lower;
  const checkDisplayName = () => identity.display_name && identity.display_name.toLowerCase() === lower;
  const checkAccountName = () => identity.account_name && identity.account_name.toLowerCase() === lower;
  const checkOrg = () => {
    if (identity.organization_name && identity.organization_name.toLowerCase() === lower) return true;
    if (Array.isArray(identity.organizations) && identity.organizations.some((o) => String(o).toLowerCase() === lower)) return true;
    if (Array.isArray(identity.teams) && identity.teams.some((t) => String(t).toLowerCase() === lower)) return true;
    return false;
  };

  if (type === 'alias') return checkAlias() ? 'alias' : null;
  if (type === 'provider_account_id') return checkImmutableId() ? 'provider_account_id' : null;
  if (type === 'canonical_username') return checkUsername() ? 'canonical_username' : null;
  if (type === 'primary_email') return checkEmail() ? 'primary_email' : null;
  if (type === 'display_name') return checkDisplayName() ? 'display_name' : null;
  if (type === 'account_name') return checkAccountName() ? 'account_name' : null;
  if (type === 'organization') return checkOrg() ? 'organization' : null;

  // Auto-detection order
  if (checkAlias()) return 'alias';
  if (checkImmutableId()) return 'provider_account_id';
  if (checkEmail()) return 'primary_email';
  if (checkUsername()) return 'canonical_username';
  if (checkDisplayName()) return 'display_name';
  if (checkAccountName()) return 'account_name';
  if (checkOrg()) return 'organization';
  return null;
}

/**
 * Group entries by canonical provider identity so multiple aliases for the same
 * upstream account are deduplicated rather than treated as ambiguous.
 */
export function groupAccountsByCanonicalIdentity(entries = []) {
  const groups = new Map();
  for (const entry of entries) {
    const identity = normalizeAccountIdentity(entry.identity || entry.identityProfile, entry);
    const key = canonicalIdentityKey(entry.provider, identity, entry);
    if (!groups.has(key)) {
      groups.set(key, {
        canonicalKey: key,
        provider: entry.provider,
        identity,
        entries: [],
      });
    }
    const g = groups.get(key);
    g.entries.push({ entry, identity });
    // Prefer verified / fresher identity for the group summary
    if (
      (identity.verified && !g.identity.verified) ||
      (identity.verified_at && (!g.identity.verified_at || Date.parse(identity.verified_at) > Date.parse(g.identity.verified_at)))
    ) {
      g.identity = identity;
    }
  }
  return [...groups.values()];
}

function selectPreferredEntryFromGroup(groupEntries, preferredAlias = null) {
  const sorted = [...groupEntries].sort((a, b) => {
    if (preferredAlias) {
      const aMatch = a.entry.alias === preferredAlias ? 1 : 0;
      const bMatch = b.entry.alias === preferredAlias ? 1 : 0;
      if (bMatch !== aMatch) return bMatch - aMatch;
    }
    const aEnabled = a.entry.enabled !== false ? 1 : 0;
    const bEnabled = b.entry.enabled !== false ? 1 : 0;
    if (bEnabled !== aEnabled) return bEnabled - aEnabled;
    const aVerified = a.identity.verified ? 1 : 0;
    const bVerified = b.identity.verified ? 1 : 0;
    if (bVerified !== aVerified) return bVerified - aVerified;
    return String(a.entry.alias).localeCompare(String(b.entry.alias));
  });
  return sorted[0];
}

function toSafeMatchSummary(group, matchedBy) {
  const preferred = selectPreferredEntryFromGroup(group.entries);
  return {
    canonical_key: group.canonicalKey,
    selected_alias: preferred.entry.alias,
    aliases: group.entries.map((x) => x.entry.alias).sort(),
    matched_by: matchedBy,
    identity: scrubSecretFields(group.identity),
  };
}

/**
 * Shared Account Identity Resolver.
 * Accepts provider + any identifier (alias, canonical_username, primary_email,
 * display_name, account_name, provider_account_id, organization/team) or omitted
 * identifier when backward-compatible single-identity selection applies.
 * Never returns secrets or credentials.
 */
export async function resolveAccountIdentity({
  entries = [],
  provider,
  identifier = null,
  identifierType = 'auto',
  refresh = true,
  requireFresh = false,
  maxAgeSeconds = DEFAULT_IDENTITY_TTL_SECONDS,
  nowMs = Date.now(),
  fetcher = fetch,
  db = null,
  actorSubject = null,
  probeFn = probeProviderAccount,
} = {}) {
  const prov = cleanStr(provider)?.toLowerCase();
  if (!prov) {
    return {
      ok: false,
      status: 'not_found',
      provider: null,
      identity: null,
      selected_alias: null,
      matched_by: null,
      refreshed: false,
      multiple_matches: false,
      deduplicated_identity: false,
      matched_aliases: [],
      matches: [],
      failure_reason: 'Provider is required.',
      error: 'Provider is required.',
    };
  }

  const providerEntries = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && String(e.provider || '').toLowerCase() === prov)
    .map((e) => ({
      ...e,
      provider: prov,
      alias: String(e.alias || '').toUpperCase(),
      identity: normalizeAccountIdentity(e.identity || e.identityProfile, { ...e, provider: prov }),
    }));

  if (providerEntries.length === 0) {
    return {
      ok: false,
      status: 'not_found',
      provider: prov,
      identity: null,
      selected_alias: null,
      matched_by: null,
      refreshed: false,
      multiple_matches: false,
      deduplicated_identity: false,
      matched_aliases: [],
      matches: [],
      failure_reason: 'not_found',
      error: `No configured accounts found for provider ${prov}.`,
    };
  }

  let refreshedAny = false;
  const refreshFailures = [];

  const runMatch = (currentEntries) => {
    const rawId = cleanStr(identifier);
    if (!rawId) {
      // Backward-compatible single-account / single-canonical-identity selection
      const groups = groupAccountsByCanonicalIdentity(currentEntries);
      return { groups, matchedByMap: new Map(groups.map((g) => [g.canonicalKey, 'single_account'])) };
    }
    const matchedEntries = [];
    const matchedByMap = new Map();
    for (const item of currentEntries) {
      const matchedBy = matchEntryAgainstIdentifier(item, item.identity, rawId, identifierType);
      if (matchedBy) {
        matchedEntries.push(item);
        const key = canonicalIdentityKey(prov, item.identity, item);
        if (!matchedByMap.has(key)) matchedByMap.set(key, matchedBy);
      }
    }
    const groups = groupAccountsByCanonicalIdentity(matchedEntries);
    return { groups, matchedByMap };
  };

  let { groups, matchedByMap } = runMatch(providerEntries);

  // Refresh stale or missing identities before declaring unresolvable (or when matched identity is stale/missing)
  const shouldRefreshEntries = () => {
    if (!refresh) return [];
    if (groups.length === 0) {
      // Refresh all enabled provider entries with missing or stale identity
      return providerEntries.filter((e) => e.enabled !== false && isIdentityStale(e.identity, { maxAgeSeconds, nowMs }));
    }
    // Refresh matched entries if their identity is missing or stale
    const toRefresh = [];
    for (const g of groups) {
      for (const item of g.entries) {
        if (item.entry.enabled !== false && isIdentityStale(item.identity, { maxAgeSeconds, nowMs })) {
          toRefresh.push(item.entry);
        }
      }
    }
    return toRefresh;
  };

  const candidatesToRefresh = shouldRefreshEntries();
  if (candidatesToRefresh.length > 0) {
    const results = await Promise.all(
      candidatesToRefresh.map(async (entry) => {
        const res = await refreshAccountIdentity(entry, { fetcher, db, actorSubject, probeFn });
        return { entry, res };
      })
    );
    for (const { entry, res } of results) {
      refreshedAny = true;
      entry.identity = res.identity || entry.identity;
      entry.verifiedIdentity = res.identity?.verified_identity ?? entry.verifiedIdentity;
      entry.accountId = res.identity?.provider_account_id ?? entry.accountId;
      if (!res.ok) {
        refreshFailures.push({
          alias: entry.alias,
          errorCode: res.errorCode || 'unavailable',
          summary: res.probe?.summary || 'Provider refresh failed.',
          statusCode: res.probe?.statusCode ?? null,
        });
      }
    }
    ({ groups, matchedByMap } = runMatch(providerEntries));
  }

  // Handle zero matches
  if (groups.length === 0) {
    // Distinguish auth failure / unavailable if refresh was attempted and failed for all candidates
    if (refreshFailures.length > 0 && refreshFailures.length === providerEntries.filter((e) => e.enabled !== false).length) {
      const authFailed = refreshFailures.find((f) => f.errorCode === 'provider_auth_failed');
      if (authFailed) {
        return {
          ok: false,
          status: 'provider_auth_failed',
          provider: prov,
          identity: null,
          selected_alias: null,
          matched_by: null,
          refreshed: refreshedAny,
          multiple_matches: false,
          deduplicated_identity: false,
          matched_aliases: [],
          matches: [],
          failure_reason: 'provider_auth_failed',
          error: authFailed.summary,
        };
      }
      return {
        ok: false,
        status: 'unavailable',
        provider: prov,
        identity: null,
        selected_alias: null,
        matched_by: null,
        refreshed: refreshedAny,
        multiple_matches: false,
        deduplicated_identity: false,
        matched_aliases: [],
        matches: [],
        failure_reason: 'unavailable',
        error: refreshFailures[0].summary,
      };
    }

    return {
      ok: false,
      status: 'not_found',
      provider: prov,
      identity: null,
      selected_alias: null,
      matched_by: null,
      refreshed: refreshedAny,
      multiple_matches: false,
      deduplicated_identity: false,
      matched_aliases: [],
      matches: [],
      failure_reason: 'not_found',
      error: identifier
        ? `No ${prov} account matched identifier "${identifier}".`
        : `No ${prov} account found.`,
    };
  }

  // Handle multiple distinct canonical identities -> explicit ambiguity, never silently pick one
  if (groups.length > 1) {
    const matches = groups.map((g) => toSafeMatchSummary(g, matchedByMap.get(g.canonicalKey) || 'unknown'));
    return {
      ok: false,
      status: 'ambiguous',
      provider: prov,
      identity: null,
      selected_alias: null,
      matched_by: null,
      refreshed: refreshedAny,
      multiple_matches: true,
      deduplicated_identity: false,
      matched_aliases: matches.flatMap((m) => m.aliases),
      matches,
      failure_reason: 'ambiguous',
      error: identifier
        ? `Ambiguous ${prov} identifier "${identifier}" matched ${groups.length} distinct identities.`
        : `Specify an account identifier when multiple ${prov} identities are configured.`,
    };
  }

  // Single canonical identity matched (possibly backed by 1 or more aliases)
  const group = groups[0];
  const matchedBy = matchedByMap.get(group.canonicalKey) || 'alias';
  const preferredAlias =
    matchedBy === 'alias' && cleanStr(identifier) ? String(identifier).trim().toUpperCase() : null;
  const chosen = selectPreferredEntryFromGroup(group.entries, preferredAlias);
  const allAliases = group.entries.map((x) => x.entry.alias).sort();
  const chosenIdentity = scrubSecretFields(chosen.identity);

  if (chosen.entry.enabled === false) {
    return {
      ok: false,
      status: 'unavailable',
      provider: prov,
      identity: chosenIdentity,
      selected_alias: chosen.entry.alias,
      matched_by: matchedBy,
      refreshed: refreshedAny,
      multiple_matches: false,
      deduplicated_identity: allAliases.length > 1,
      matched_aliases: allAliases,
      matches: [toSafeMatchSummary(group, matchedBy)],
      failure_reason: 'unavailable',
      error: `Account ${prov}:${chosen.entry.alias} is disabled.`,
    };
  }

  const chosenFailure = refreshFailures.find((f) => f.alias === chosen.entry.alias);
  if (chosenFailure) {
    return {
      ok: false,
      status: chosenFailure.errorCode,
      provider: prov,
      identity: chosenIdentity,
      selected_alias: chosen.entry.alias,
      matched_by: matchedBy,
      refreshed: refreshedAny,
      multiple_matches: false,
      deduplicated_identity: allAliases.length > 1,
      matched_aliases: allAliases,
      matches: [toSafeMatchSummary(group, matchedBy)],
      failure_reason: chosenFailure.errorCode,
      error: chosenFailure.summary,
    };
  }

  const staleNow = isIdentityStale(chosenIdentity, { maxAgeSeconds, nowMs });
  if (requireFresh && staleNow) {
    return {
      ok: false,
      status: 'stale',
      provider: prov,
      identity: chosenIdentity,
      selected_alias: chosen.entry.alias,
      matched_by: matchedBy,
      refreshed: refreshedAny,
      multiple_matches: false,
      deduplicated_identity: allAliases.length > 1,
      matched_aliases: allAliases,
      matches: [toSafeMatchSummary(group, matchedBy)],
      failure_reason: 'stale',
      error: `Identity for ${prov}:${chosen.entry.alias} is stale.`,
    };
  }

  return {
    ok: true,
    status: staleNow ? 'stale' : 'resolved',
    provider: prov,
    identity: chosenIdentity,
    selected_alias: chosen.entry.alias,
    matched_by: matchedBy,
    refreshed: refreshedAny,
    multiple_matches: false,
    deduplicated_identity: allAliases.length > 1,
    matched_aliases: allAliases,
    matches: [toSafeMatchSummary(group, matchedBy)],
    failure_reason: null,
    error: null,
  };
}
