/**
 * Provider Identity Discovery and Normalization.
 *
 * Discovers real upstream account/user/organization identities using official
 * provider APIs, records field-level provenance and honest unavailable reasons,
 * and never fabricates or leaks credentials.
 */
import { getProviderManifest, INFERENCE_PROVIDER_IDS } from './provider-manifests.mjs';

const REQUEST_TIMEOUT_MS = 9000;
export const DEFAULT_IDENTITY_MAX_AGE_SECONDS = 3600;

export const IDENTITY_FIELDS = Object.freeze([
  'canonical_username',
  'primary_email',
  'display_name',
  'account_name',
  'organization_name',
  'provider_account_id',
]);

export const UNAVAILABLE_CATEGORIES = Object.freeze([
  'unsupported',
  'private_or_hidden',
  'missing_scope',
  'api_failure',
  'unavailable',
  'stale',
  'invalid_credentials',
]);

const SECRET_PATTERNS = [
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi,
  /\b(ghp|gho|ghu|ghs|ghr|github_pat|glpat|sbp|sk-ant|sk-or|sk|napi|rnd|nf|hf|gsk|csk|nvapi|AIza|CCIPAT|fo1|e2b|dtn|bl)[_-]?[A-Za-z0-9._-]{6,}/g,
  /\bFlyV1\s+[A-Za-z0-9._~+/=-]{6,}/g,
];

export function sanitizeIdentityText(raw, extraSecrets = []) {
  if (typeof raw !== 'string') return '';
  let out = raw;
  for (const s of extraSecrets) {
    if (typeof s === 'string' && s.trim().length >= 4) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, '[REDACTED]');
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, 240);
}

function buildAuthHeaders(provider, token, metadata = {}) {
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'atax-control-plane',
  };
  if (provider === 'google') {
    headers['x-goog-api-key'] = token;
    return headers;
  }
  if (provider === 'anthropic') {
    headers['x-api-key'] = token;
    headers['anthropic-version'] = '2023-06-01';
    return headers;
  }
  if (provider === 'circleci') {
    headers['Circle-Token'] = token;
    return headers;
  }
  if (provider === 'gitea') {
    headers.Authorization = `token ${token}`;
    return headers;
  }
  if (provider === 'semaphore') {
    headers.Authorization = `Token ${token}`;
    return headers;
  }
  if (provider === 'azure_devops') {
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
      headers.Authorization = `Bearer ${token}`;
    } else {
      headers.Authorization = `Basic ${btoa(`:${token}`)}`;
    }
    return headers;
  }
  if (provider === 'bitbucket' && typeof metadata.username === 'string' && metadata.username.trim()) {
    headers.Authorization = `Basic ${btoa(`${metadata.username.trim()}:${token}`)}`;
    return headers;
  }
  if (provider === 'e2b') {
    headers['X-API-Key'] = token;
    return headers;
  }
  if (provider === 'modal' && typeof metadata.token_secret === 'string' && metadata.token_secret.trim()) {
    headers['Modal-Key'] = token;
    headers['Modal-Secret'] = metadata.token_secret.trim();
    return headers;
  }
  if (provider === 'github') {
    headers['X-GitHub-Api-Version'] = '2022-11-28';
  }
  headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchJson(fetcher, url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(url, { redirect: 'manual', signal: controller.signal, ...init });
    let data = null;
    let invalidJson = false;
    try {
      data = await res.json();
    } catch {
      invalidJson = true;
    }
    return { res, data, invalidJson, timedOut: false, networkError: false };
  } catch (err) {
    return {
      res: null,
      data: null,
      invalidJson: false,
      timedOut: err?.name === 'AbortError',
      networkError: true,
    };
  } finally {
    clearTimeout(timer);
  }
}

function nonEmptyStr(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function idStr(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return nonEmptyStr(val);
}

function createIdentityBuilder({ provider, alias, token, verifiedAt }) {
  const state = {
    provider,
    alias,
    canonical_username: null,
    primary_email: null,
    display_name: null,
    account_name: null,
    organization_name: null,
    provider_account_id: null,
    verification_status: 'unverified',
    verified_at: verifiedAt,
    field_provenance: {},
    unavailable_reasons: {},
    organizations: [],
  };

  const secrets = token ? [token] : [];

  function setField(field, value, { endpoint, method = 'GET', scope = null, note = null } = {}) {
    const clean = typeof value === 'number' ? String(value) : nonEmptyStr(value);
    if (!clean) return false;
    state[field] = clean;
    state.field_provenance[field] = {
      status: 'verified',
      endpoint: endpoint || null,
      method,
      scope: scope || null,
      observed_at: verifiedAt,
      ...(note ? { note: sanitizeIdentityText(note, secrets) } : {}),
    };
    delete state.unavailable_reasons[field];
    return true;
  }

  function setUnavailable(field, category, reason, { endpoint = null, required_scope = null, http_status = null } = {}) {
    if (state[field] !== null) return;
    const cat = UNAVAILABLE_CATEGORIES.includes(category) ? category : 'unavailable';
    state.unavailable_reasons[field] = {
      category: cat,
      reason: sanitizeIdentityText(reason, secrets),
      endpoint,
      ...(required_scope ? { required_scope } : {}),
      ...(typeof http_status === 'number' ? { http_status } : {}),
    };
  }

  function fillMissingFields(defaultCategory, defaultReason, opts = {}) {
    for (const field of IDENTITY_FIELDS) {
      if (state[field] === null && !state.unavailable_reasons[field]) {
        setUnavailable(field, defaultCategory, defaultReason, opts);
      }
    }
  }

  function build(status) {
    state.verification_status = status;
    return {
      provider: state.provider,
      alias: state.alias,
      canonical_username: state.canonical_username,
      primary_email: state.primary_email,
      display_name: state.display_name,
      account_name: state.account_name,
      organization_name: state.organization_name,
      provider_account_id: state.provider_account_id,
      verification_status: state.verification_status,
      verified_at: state.verified_at,
      field_provenance: state.field_provenance,
      unavailable_reasons: state.unavailable_reasons,
      ...(state.organizations.length > 0 ? { organizations: state.organizations } : {}),
    };
  }

  return { state, setField, setUnavailable, fillMissingFields, build, secrets };
}

function classifyHttpFailure(status) {
  if (status === 401) return 'invalid_credentials';
  if (status === 403) return 'missing_scope';
  return 'api_failure';
}

function providerErrorMessage(data, secrets = []) {
  const raw =
    (typeof data?.message === 'string' && data.message) ||
    (typeof data?.error?.message === 'string' && data.error.message) ||
    (typeof data?.error === 'string' && data.error) ||
    (Array.isArray(data?.errors) && typeof data.errors[0]?.message === 'string' && data.errors[0].message) ||
    '';
  return sanitizeIdentityText(raw, secrets);
}

/**
 * Evaluate freshness of a normalized identity object.
 */
export function evaluateIdentityFreshness(identity, { nowMs = Date.now(), maxAgeSeconds = DEFAULT_IDENTITY_MAX_AGE_SECONDS } = {}) {
  if (!identity || typeof identity !== 'object') {
    return { fresh: false, stale: true, age_seconds: null, reason: 'Identity record is missing.' };
  }
  const verifiedMs = identity.verified_at ? Date.parse(identity.verified_at) : NaN;
  if (!Number.isFinite(verifiedMs)) {
    return { fresh: false, stale: true, age_seconds: null, reason: 'Identity has no valid verified_at timestamp.' };
  }
  const ageSeconds = Math.max(0, Math.round((nowMs - verifiedMs) / 1000));
  const stale = ageSeconds > maxAgeSeconds || identity.verification_status === 'stale';
  return {
    fresh: !stale,
    stale,
    age_seconds: ageSeconds,
    max_age_seconds: maxAgeSeconds,
    reason: stale ? `Identity age (${ageSeconds}s) exceeded max age (${maxAgeSeconds}s).` : null,
  };
}

/**
 * Mark an existing normalized identity as stale without fabricating or deleting cached fields.
 */
export function markIdentityStale(identity, reason = 'Cached identity exceeded freshness TTL.') {
  if (!identity || typeof identity !== 'object') return null;
  const nextProvenance = {};
  for (const [field, prov] of Object.entries(identity.field_provenance || {})) {
    nextProvenance[field] = {
      ...prov,
      status: 'stale',
    };
  }
  const nextUnavailable = { ...(identity.unavailable_reasons || {}) };
  for (const field of IDENTITY_FIELDS) {
    if (identity[field] !== null) {
      nextUnavailable[field] = {
        category: 'stale',
        reason,
        endpoint: identity.field_provenance?.[field]?.endpoint ?? null,
      };
    }
  }
  return {
    ...identity,
    verification_status: 'stale',
    field_provenance: nextProvenance,
    unavailable_reasons: nextUnavailable,
  };
}

/**
 * Compare two normalized identities by actual upstream identity rather than alias.
 */
export function areSameProviderIdentity(a, b) {
  if (!a || !b) return false;
  if (String(a.provider || '').toLowerCase() !== String(b.provider || '').toLowerCase()) return false;
  if (a.provider_account_id && b.provider_account_id) {
    return String(a.provider_account_id) === String(b.provider_account_id);
  }
  if (a.canonical_username && b.canonical_username) {
    return String(a.canonical_username).toLowerCase() === String(b.canonical_username).toLowerCase();
  }
  return false;
}

/**
 * Refresh identity from upstream, falling back to stale cached identity on transient API failure.
 */
export async function refreshProviderIdentity(args, cachedIdentity = null, fetcher = fetch, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const maxAgeSeconds = options.maxAgeSeconds ?? DEFAULT_IDENTITY_MAX_AGE_SECONDS;
  if (cachedIdentity && !options.forceRefresh) {
    const freshness = evaluateIdentityFreshness(cachedIdentity, { nowMs, maxAgeSeconds });
    if (freshness.fresh && cachedIdentity.verification_status === 'verified') {
      return { refreshed: false, stale: false, identity: cachedIdentity };
    }
  }
  const probe = await discoverProviderIdentity(args, fetcher);
  if (probe.ok) {
    return { refreshed: true, stale: false, probe, identity: probe.identity };
  }
  if (
    cachedIdentity &&
    probe.identity?.verification_status === 'api_failure' &&
    ['verified', 'partial', 'stale'].includes(cachedIdentity.verification_status)
  ) {
    return {
      refreshed: false,
      stale: true,
      probe,
      identity: markIdentityStale(
        cachedIdentity,
        `Identity refresh failed (${probe.summary}); serving stale cached identity.`
      ),
    };
  }
  return { refreshed: true, stale: false, probe, identity: probe.identity };
}

/**
 * Discover and normalize provider identity using official provider APIs.
 * Returns both probe-compatible fields and the normalized `identity` object.
 */
export async function discoverProviderIdentity(
  { provider: rawProvider, alias: rawAlias, token, accountId = null, metadata = {} },
  fetcher = fetch
) {
  const provider = String(rawProvider || '').trim().toLowerCase();
  const alias = String(rawAlias || '').trim().toUpperCase();
  const checkedAt = new Date().toISOString();
  const manifest = getProviderManifest(provider);
  const computeSupported = Boolean(
    provider !== 'koyeb' &&
      manifest &&
      (manifest.capabilities.includes('compute') || manifest.capabilities.includes('ci_cd'))
  );
  const inferenceSupported = INFERENCE_PROVIDER_IDS.has(provider);
  const meta = metadata && typeof metadata === 'object' ? metadata : {};

  const builder = createIdentityBuilder({ provider, alias, token, verifiedAt: checkedAt });

  if (!manifest) {
    builder.fillMissingFields('unsupported', 'No canonical manifest or identity adapter is registered for this provider.');
    return {
      ok: false,
      provider,
      alias,
      statusCode: 501,
      summary: 'No canonical manifest or live probe is registered for this provider.',
      checkedAt,
      apiReachable: false,
      authVerified: false,
      verifiedIdentity: null,
      computeSupported,
      inferenceSupported,
      identity: builder.build('unsupported'),
    };
  }

  if (typeof token !== 'string' || !token.trim()) {
    builder.fillMissingFields('invalid_credentials', 'No credential token provided.');
    return {
      ok: false,
      provider,
      alias,
      statusCode: 401,
      summary: 'Provider credential is missing or empty.',
      checkedAt,
      apiReachable: false,
      authVerified: false,
      verifiedIdentity: null,
      computeSupported,
      inferenceSupported,
      identity: builder.build('invalid_credentials'),
    };
  }

  const headers = buildAuthHeaders(provider, token, meta);

  function failResult(statusCode, summary, { apiReachable, statusCategory }) {
    builder.fillMissingFields(statusCategory, summary, {
      endpoint: manifest.account_health_probe?.url || null,
      http_status: statusCode,
    });
    return {
      ok: false,
      provider,
      alias,
      statusCode,
      summary: sanitizeIdentityText(summary, builder.secrets),
      checkedAt,
      apiReachable,
      authVerified: false,
      verifiedIdentity: null,
      computeSupported,
      inferenceSupported,
      identity: builder.build(
        statusCategory === 'invalid_credentials'
          ? 'invalid_credentials'
          : statusCategory === 'missing_scope'
            ? 'insufficient_scope'
            : 'api_failure'
      ),
    };
  }

  // -------------------------------------------------------------------------
  // 1. GitHub
  // -------------------------------------------------------------------------
  if (provider === 'github') {
    const userUrl = 'https://api.github.com/user';
    const userCall = await fetchJson(fetcher, userUrl, { method: 'GET', headers });
    if (userCall.networkError || !userCall.res) {
      return failResult(502, 'Upstream GitHub probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!userCall.res.ok) {
      const msg = providerErrorMessage(userCall.data, builder.secrets);
      const cat = classifyHttpFailure(userCall.res.status);
      return failResult(
        userCall.res.status,
        `Provider rejected credential (HTTP ${userCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: cat }
      );
    }
    const u = userCall.data;
    if (!u || typeof u.login !== 'string') {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }

    const oauthScopes = userCall.res.headers?.get?.('x-oauth-scopes') || null;
    builder.setField('canonical_username', u.login, { endpoint: userUrl, scope: oauthScopes });
    builder.setField('provider_account_id', idStr(u.id), { endpoint: userUrl, scope: oauthScopes });
    builder.setField('account_name', u.login, { endpoint: userUrl, scope: oauthScopes });
    if (!builder.setField('display_name', u.name, { endpoint: userUrl, scope: oauthScopes })) {
      builder.setUnavailable('display_name', 'unavailable', 'GitHub user profile name is not set.', {
        endpoint: userUrl,
      });
    }

    const emailsUrl = 'https://api.github.com/user/emails';
    const emailsCall = await fetchJson(fetcher, emailsUrl, { method: 'GET', headers });
    if (emailsCall.res?.ok && Array.isArray(emailsCall.data)) {
      const primaryVerified = emailsCall.data.find((e) => e && e.primary === true && e.verified === true);
      const primaryAny = primaryVerified || emailsCall.data.find((e) => e && e.primary === true);
      if (primaryAny && nonEmptyStr(primaryAny.email)) {
        builder.setField('primary_email', primaryAny.email, {
          endpoint: emailsUrl,
          scope: oauthScopes || 'user:email',
          note: primaryAny.verified === true ? 'Verified primary GitHub email' : 'Primary GitHub email (unverified)',
        });
      } else {
        builder.setUnavailable('primary_email', 'unavailable', 'No primary email returned by GitHub /user/emails.', {
          endpoint: emailsUrl,
          http_status: emailsCall.res.status,
        });
      }
    } else if (emailsCall.res && (emailsCall.res.status === 401 || emailsCall.res.status === 403 || emailsCall.res.status === 404)) {
      if (nonEmptyStr(u.email)) {
        builder.setField('primary_email', u.email, {
          endpoint: userUrl,
          scope: oauthScopes,
          note: 'Public profile email from /user (/user/emails lacked scope).',
        });
      } else {
        builder.setUnavailable(
          'primary_email',
          'missing_scope',
          'GitHub primary email is private or inaccessible without user:email / Email addresses: read scope.',
          {
            endpoint: emailsUrl,
            required_scope: 'user:email',
            http_status: emailsCall.res.status,
          }
        );
      }
    } else if (nonEmptyStr(u.email)) {
      builder.setField('primary_email', u.email, { endpoint: userUrl, scope: oauthScopes });
    } else {
      builder.setUnavailable(
        'primary_email',
        emailsCall.networkError ? 'api_failure' : 'private_or_hidden',
        emailsCall.networkError
          ? 'GitHub /user/emails request failed.'
          : 'GitHub primary email is private and /user/emails did not return an email.',
        { endpoint: emailsUrl, http_status: emailsCall.res?.status ?? null }
      );
    }

    const orgsUrl = 'https://api.github.com/user/orgs?per_page=10';
    const orgsCall = await fetchJson(fetcher, orgsUrl, { method: 'GET', headers });
    if (orgsCall.res?.ok && Array.isArray(orgsCall.data) && orgsCall.data.length > 0) {
      const requestedOrg = nonEmptyStr(meta.org || accountId);
      const matched =
        (requestedOrg && orgsCall.data.find((o) => String(o?.login || '').toLowerCase() === requestedOrg.toLowerCase())) ||
        orgsCall.data[0];
      builder.state.organizations = orgsCall.data
        .filter((o) => o && o.login)
        .map((o) => ({ id: idStr(o.id), name: o.login, slug: o.login }));
      builder.setField('organization_name', matched.login, { endpoint: orgsUrl, scope: oauthScopes || 'read:org' });
    } else if (orgsCall.res && (orgsCall.res.status === 403 || orgsCall.res.status === 401)) {
      builder.setUnavailable('organization_name', 'missing_scope', 'GitHub /user/orgs requires read:org scope.', {
        endpoint: orgsUrl,
        required_scope: 'read:org',
        http_status: orgsCall.res.status,
      });
    } else {
      builder.setUnavailable('organization_name', 'unavailable', 'No GitHub organizations accessible to this token.', {
        endpoint: orgsUrl,
        http_status: orgsCall.res?.status ?? null,
      });
    }

    const verifiedIdentity = `@${u.login}`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: userCall.res.status,
      summary: `Verified GitHub account ${verifiedIdentity}`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 2. Cloudflare
  // -------------------------------------------------------------------------
  if (provider === 'cloudflare') {
    const accountsUrl = 'https://api.cloudflare.com/client/v4/accounts?per_page=5';
    const userUrl = 'https://api.cloudflare.com/client/v4/user';

    const [acctCall, userCall] = await Promise.all([
      fetchJson(fetcher, accountsUrl, { method: 'GET', headers }),
      fetchJson(fetcher, userUrl, { method: 'GET', headers }),
    ]);

    if ((acctCall.networkError || !acctCall.res) && (userCall.networkError || !userCall.res)) {
      return failResult(502, 'Upstream Cloudflare probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }

    const acctOk = Boolean(acctCall.res?.ok && acctCall.data?.success === true);
    const userOk = Boolean(userCall.res?.ok && userCall.data?.success === true && userCall.data?.result);

    if (!acctOk && !userOk) {
      const primaryRes = acctCall.res || userCall.res;
      const primaryData = acctCall.data || userCall.data;
      const msg = providerErrorMessage(primaryData, builder.secrets);
      const cat = primaryRes ? classifyHttpFailure(primaryRes.status) : 'api_failure';
      return failResult(
        primaryRes?.status || 502,
        `Provider rejected credential (HTTP ${primaryRes?.status || 502})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: Boolean(primaryRes), statusCategory: cat }
      );
    }

    const cfAccounts = acctOk && Array.isArray(acctCall.data.result) ? acctCall.data.result : [];
    const requestedAcctId = nonEmptyStr(accountId || meta.account_id);
    const matchedAcct =
      (requestedAcctId && cfAccounts.find((a) => a && a.id === requestedAcctId)) || cfAccounts[0] || null;

    if (matchedAcct) {
      builder.state.organizations = cfAccounts
        .filter((a) => a && a.id)
        .map((a) => ({ id: idStr(a.id), name: nonEmptyStr(a.name), slug: idStr(a.id) }));
      builder.setField('provider_account_id', idStr(matchedAcct.id), {
        endpoint: accountsUrl,
        scope: 'Account Settings:Read',
      });
      if (!builder.setField('account_name', matchedAcct.name, { endpoint: accountsUrl, scope: 'Account Settings:Read' })) {
        builder.setUnavailable('account_name', 'unavailable', 'Cloudflare account name is empty.', {
          endpoint: accountsUrl,
        });
      }
      builder.setField('organization_name', matchedAcct.name || matchedAcct.id, {
        endpoint: accountsUrl,
        scope: 'Account Settings:Read',
      });
    } else if (!acctOk) {
      const cat = acctCall.res ? classifyHttpFailure(acctCall.res.status) : 'api_failure';
      builder.setUnavailable(
        'account_name',
        cat === 'invalid_credentials' ? 'missing_scope' : cat,
        'Cloudflare /client/v4/accounts inaccessible for this token.',
        { endpoint: accountsUrl, required_scope: 'Account Settings:Read', http_status: acctCall.res?.status ?? null }
      );
      builder.setUnavailable(
        'organization_name',
        cat === 'invalid_credentials' ? 'missing_scope' : cat,
        'Cloudflare /client/v4/accounts inaccessible for this token.',
        { endpoint: accountsUrl, required_scope: 'Account Settings:Read', http_status: acctCall.res?.status ?? null }
      );
    } else {
      builder.setUnavailable('account_name', 'unavailable', 'No Cloudflare accounts accessible to this token.', {
        endpoint: accountsUrl,
      });
      builder.setUnavailable('organization_name', 'unavailable', 'No Cloudflare accounts accessible to this token.', {
        endpoint: accountsUrl,
      });
    }

    if (userOk) {
      const u = userCall.data.result;
      if (!builder.setField('primary_email', u.email, { endpoint: userUrl, scope: 'User Details:Read' })) {
        builder.setUnavailable('primary_email', 'unavailable', 'Cloudflare user profile did not include an email.', {
          endpoint: userUrl,
        });
      }
      if (!builder.setField('canonical_username', u.username, { endpoint: userUrl, scope: 'User Details:Read' })) {
        builder.setUnavailable('canonical_username', 'unavailable', 'Cloudflare user profile did not include a username.', {
          endpoint: userUrl,
        });
      }
      const fullName = [nonEmptyStr(u.first_name), nonEmptyStr(u.last_name)].filter(Boolean).join(' ');
      if (!builder.setField('display_name', fullName || u.username, { endpoint: userUrl, scope: 'User Details:Read' })) {
        builder.setUnavailable('display_name', 'unavailable', 'Cloudflare user display name is not set.', {
          endpoint: userUrl,
        });
      }
      if (!matchedAcct) {
        builder.setField('provider_account_id', idStr(u.id), { endpoint: userUrl, scope: 'User Details:Read' });
      }
    } else {
      const uStatus = userCall.res?.status ?? null;
      const reason =
        uStatus === 401 || uStatus === 403
          ? 'Cloudflare /client/v4/user requires User Details:Read permission; account-scoped tokens cannot read user email.'
          : 'Cloudflare /client/v4/user did not return user identity.';
      const cat = uStatus === 401 || uStatus === 403 ? 'missing_scope' : userCall.networkError ? 'api_failure' : 'unavailable';
      for (const f of ['primary_email', 'canonical_username', 'display_name']) {
        builder.setUnavailable(f, cat, reason, {
          endpoint: userUrl,
          required_scope: cat === 'missing_scope' ? 'User Details:Read' : null,
          http_status: uStatus,
        });
      }
    }

    const ok = cfAccounts.length > 0 || userOk;
    const verifiedIdentity = matchedAcct?.name || matchedAcct?.id || builder.state.primary_email || null;
    const summary = ok
      ? `Verified Cloudflare credential (${cfAccounts.length} account(s) accessible).`
      : 'Cloudflare credential accepted, but no accounts are accessible to it.';

    return {
      ok,
      provider,
      alias,
      statusCode: ok ? (acctCall.res?.status || userCall.res?.status || 200) : 502,
      summary,
      checkedAt,
      apiReachable: true,
      authVerified: ok,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(ok ? (userOk || cfAccounts.length > 0 ? 'verified' : 'partial') : 'unavailable'),
    };
  }

  // -------------------------------------------------------------------------
  // 3. GitLab
  // -------------------------------------------------------------------------
  if (provider === 'gitlab') {
    const base = String(meta.base_url || 'https://gitlab.com').replace(/\/+$/, '');
    const userUrl = `${base}/api/v4/user`;
    const userCall = await fetchJson(fetcher, userUrl, { method: 'GET', headers });
    if (userCall.networkError || !userCall.res) {
      return failResult(502, 'Upstream GitLab probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!userCall.res.ok) {
      const msg = providerErrorMessage(userCall.data, builder.secrets);
      return failResult(
        userCall.res.status,
        `Provider rejected credential (HTTP ${userCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(userCall.res.status) }
      );
    }
    const u = userCall.data;
    if (!u || (typeof u.username !== 'string' && typeof u.id !== 'number')) {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }

    builder.setField('canonical_username', u.username, { endpoint: userUrl, scope: 'read_user' });
    builder.setField('provider_account_id', idStr(u.id), { endpoint: userUrl, scope: 'read_user' });
    builder.setField('account_name', u.username || idStr(u.id), { endpoint: userUrl, scope: 'read_user' });
    if (!builder.setField('display_name', u.name, { endpoint: userUrl, scope: 'read_user' })) {
      builder.setUnavailable('display_name', 'unavailable', 'GitLab user name is not set.', { endpoint: userUrl });
    }
    if (!builder.setField('primary_email', u.email || u.public_email, { endpoint: userUrl, scope: 'read_user' })) {
      builder.setUnavailable('primary_email', 'private_or_hidden', 'GitLab user email is not exposed on /api/v4/user.', {
        endpoint: userUrl,
        required_scope: 'read_user',
      });
    }

    const groupsUrl = `${base}/api/v4/groups?min_access_level=10&per_page=10`;
    const groupsCall = await fetchJson(fetcher, groupsUrl, { method: 'GET', headers });
    if (groupsCall.res?.ok && Array.isArray(groupsCall.data) && groupsCall.data.length > 0) {
      builder.state.organizations = groupsCall.data.map((g) => ({
        id: idStr(g.id),
        name: g.full_path || g.name,
        slug: g.full_path || g.path,
      }));
      builder.setField('organization_name', groupsCall.data[0].full_path || groupsCall.data[0].name, {
        endpoint: groupsUrl,
        scope: 'read_api',
      });
    } else {
      builder.setUnavailable('organization_name', 'unavailable', 'No GitLab groups accessible or groups endpoint unavailable.', {
        endpoint: groupsUrl,
        http_status: groupsCall.res?.status ?? null,
      });
    }

    const verifiedIdentity = `@${u.username || u.id}`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: userCall.res.status,
      summary: `Verified GitLab account ${verifiedIdentity} (${String(meta.plan_tier || 'free')} tier)`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 4. Azure DevOps
  // -------------------------------------------------------------------------
  if (provider === 'azure_devops') {
    const org = nonEmptyStr(meta.org || accountId);
    const profileUrl = 'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1';
    const projectsUrl = org
      ? `https://dev.azure.com/${encodeURIComponent(org)}/_apis/projects?api-version=7.1&$top=5`
      : null;

    const [profileCall, projectsCall] = await Promise.all([
      fetchJson(fetcher, profileUrl, { method: 'GET', headers }),
      projectsUrl ? fetchJson(fetcher, projectsUrl, { method: 'GET', headers }) : Promise.resolve(null),
    ]);

    if ((profileCall.networkError || !profileCall.res) && (!projectsCall || projectsCall.networkError || !projectsCall.res)) {
      return failResult(502, 'Upstream Azure DevOps probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }

    const profOk = Boolean(
      profileCall.res?.ok &&
        profileCall.data &&
        (typeof profileCall.data.emailAddress === 'string' ||
          typeof profileCall.data.displayName === 'string' ||
          typeof profileCall.data.id === 'string')
    );
    const projOk = Boolean(projectsCall?.res?.ok && Array.isArray(projectsCall.data?.value));

    if (!profOk && !projOk) {
      const primaryCall = projectsCall?.res ? projectsCall : profileCall;
      const msg = providerErrorMessage(primaryCall.data, builder.secrets);
      return failResult(
        primaryCall.res?.status || 502,
        `Provider rejected credential (HTTP ${primaryCall.res?.status || 502})${msg ? `: ${msg}` : '.'}`,
        {
          apiReachable: Boolean(primaryCall.res),
          statusCategory: primaryCall.res ? classifyHttpFailure(primaryCall.res.status) : 'api_failure',
        }
      );
    }

    if (profOk) {
      const d = profileCall.data;
      builder.setField('provider_account_id', idStr(d.id), { endpoint: profileUrl, scope: 'vso.profile' });
      if (!builder.setField('display_name', d.displayName, { endpoint: profileUrl, scope: 'vso.profile' })) {
        builder.setUnavailable('display_name', 'unavailable', 'Azure DevOps profile displayName is empty.', { endpoint: profileUrl });
      }
      if (!builder.setField('primary_email', d.emailAddress, { endpoint: profileUrl, scope: 'vso.profile' })) {
        builder.setUnavailable('primary_email', 'unavailable', 'Azure DevOps profile emailAddress is empty.', { endpoint: profileUrl });
      }
      if (!builder.setField('canonical_username', d.publicAlias || d.emailAddress, { endpoint: profileUrl, scope: 'vso.profile' })) {
        builder.setUnavailable('canonical_username', 'unavailable', 'Azure DevOps profile publicAlias is empty.', { endpoint: profileUrl });
      }
      if (!org) {
        builder.setField('account_name', d.displayName || d.emailAddress || d.id, { endpoint: profileUrl, scope: 'vso.profile' });
      }
    } else {
      const pStatus = profileCall.res?.status ?? null;
      const cat = pStatus === 401 || pStatus === 403 ? 'missing_scope' : 'unavailable';
      for (const f of ['display_name', 'primary_email', 'canonical_username']) {
        builder.setUnavailable(f, cat, 'Azure DevOps profile endpoint requires vso.profile scope.', {
          endpoint: profileUrl,
          required_scope: 'vso.profile',
          http_status: pStatus,
        });
      }
    }

    if (projOk && org) {
      builder.setField('organization_name', org, { endpoint: projectsUrl, scope: 'vso.project' });
      builder.setField('account_name', org, { endpoint: projectsUrl, scope: 'vso.project' });
      if (!profOk) {
        builder.setField('provider_account_id', org, { endpoint: projectsUrl, scope: 'vso.project' });
      }
    } else if (org) {
      builder.setField('organization_name', org, { endpoint: 'configured_metadata', note: 'Configured Azure DevOps organization' });
      builder.setField('account_name', org, { endpoint: 'configured_metadata' });
    } else {
      builder.setUnavailable('organization_name', 'unavailable', 'No Azure DevOps organization configured or discovered.', {
        endpoint: profileUrl,
      });
    }

    const verifiedIdentity = projOk && org
      ? `org:${org} (${projectsCall.data.value.length} project(s))`
      : String(profileCall.data?.emailAddress || profileCall.data?.displayName || profileCall.data?.id);

    return {
      ok: true,
      provider,
      alias,
      statusCode: projOk ? projectsCall.res.status : profileCall.res.status,
      summary: projOk && org ? `Verified Azure DevOps ${verifiedIdentity}` : `Verified Azure DevOps profile ${verifiedIdentity}`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(profOk ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 5. CircleCI
  // -------------------------------------------------------------------------
  if (provider === 'circleci') {
    const meUrl = 'https://circleci.com/api/v2/me';
    const collabUrl = 'https://circleci.com/api/v2/me/collaborations';
    const meCall = await fetchJson(fetcher, meUrl, { method: 'GET', headers });
    if (meCall.networkError || !meCall.res) {
      return failResult(502, 'Upstream CircleCI probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!meCall.res.ok) {
      const msg = providerErrorMessage(meCall.data, builder.secrets);
      return failResult(
        meCall.res.status,
        `Provider rejected credential (HTTP ${meCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(meCall.res.status) }
      );
    }
    const me = meCall.data;
    if (!me || (typeof me.login !== 'string' && typeof me.id !== 'string')) {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }

    builder.setField('canonical_username', me.login, { endpoint: meUrl });
    builder.setField('display_name', me.name, { endpoint: meUrl });
    builder.setField('provider_account_id', idStr(me.id), { endpoint: meUrl });
    builder.setField('account_name', me.login || me.name || idStr(me.id), { endpoint: meUrl });
    builder.setUnavailable('primary_email', 'unsupported', 'CircleCI /api/v2/me does not expose user email.', {
      endpoint: meUrl,
    });

    const collabCall = await fetchJson(fetcher, collabUrl, { method: 'GET', headers });
    if (collabCall.res?.ok && Array.isArray(collabCall.data) && collabCall.data.length > 0) {
      builder.state.organizations = collabCall.data.map((c) => ({
        id: idStr(c.id),
        name: nonEmptyStr(c.name) || nonEmptyStr(c.slug),
        slug: nonEmptyStr(c.slug),
      }));
      builder.setField('organization_name', collabCall.data[0].name || collabCall.data[0].slug, {
        endpoint: collabUrl,
      });
    } else {
      builder.setUnavailable('organization_name', 'unavailable', 'No CircleCI collaborations returned.', {
        endpoint: collabUrl,
        http_status: collabCall.res?.status ?? null,
      });
    }

    const verifiedIdentity = String(me.login || me.name || me.id);
    return {
      ok: true,
      provider,
      alias,
      statusCode: meCall.res.status,
      summary: `Verified CircleCI user ${verifiedIdentity}`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 5b. Gitea
  // -------------------------------------------------------------------------
  if (provider === 'gitea') {
    const baseUrl = String(meta.base_url || 'https://gitea.com').replace(/\/+$/, '');
    const userUrl = `${baseUrl}/api/v1/user`;
    const orgsUrl = `${baseUrl}/api/v1/user/orgs`;
    const userCall = await fetchJson(fetcher, userUrl, { method: 'GET', headers });
    if (userCall.networkError || !userCall.res) {
      return failResult(502, 'Upstream Gitea probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!userCall.res.ok) {
      const msg = providerErrorMessage(userCall.data, builder.secrets);
      return failResult(
        userCall.res.status,
        `Provider rejected credential (HTTP ${userCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(userCall.res.status) }
      );
    }
    const u = userCall.data;
    if (!u || (typeof u.login !== 'string' && typeof u.username !== 'string' && typeof u.id !== 'number')) {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }
    const login = nonEmptyStr(u.login) || nonEmptyStr(u.username);
    builder.setField('canonical_username', login, { endpoint: userUrl });
    builder.setField('display_name', u.full_name || login, { endpoint: userUrl });
    builder.setField('provider_account_id', idStr(u.id), { endpoint: userUrl });
    builder.setField('account_name', login || idStr(u.id), { endpoint: userUrl });
    if (!builder.setField('primary_email', u.email, { endpoint: userUrl })) {
      builder.setUnavailable('primary_email', 'private_or_hidden', 'Gitea user email is hidden or not returned.', { endpoint: userUrl });
    }
    const orgsCall = await fetchJson(fetcher, orgsUrl, { method: 'GET', headers });
    if (orgsCall.res?.ok && Array.isArray(orgsCall.data) && orgsCall.data.length > 0) {
      builder.state.organizations = orgsCall.data.map((o) => ({
        id: idStr(o.id),
        name: nonEmptyStr(o.full_name) || nonEmptyStr(o.username) || nonEmptyStr(o.name),
        slug: nonEmptyStr(o.username) || nonEmptyStr(o.name),
      }));
      builder.setField('organization_name', orgsCall.data[0].username || orgsCall.data[0].full_name, { endpoint: orgsUrl });
    } else {
      builder.setUnavailable('organization_name', 'unavailable', 'No Gitea organizations returned.', { endpoint: orgsUrl });
    }
    const verifiedIdentity = String(login || u.id);
    return {
      ok: true,
      provider,
      alias,
      statusCode: userCall.res.status,
      summary: `Verified Gitea user ${verifiedIdentity}`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 5c. Buildkite
  // -------------------------------------------------------------------------
  if (provider === 'buildkite') {
    const userUrl = 'https://api.buildkite.com/v2/user';
    const orgsUrl = 'https://api.buildkite.com/v2/organizations';
    const userCall = await fetchJson(fetcher, userUrl, { method: 'GET', headers });
    if (userCall.networkError || !userCall.res) {
      return failResult(502, 'Upstream Buildkite probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!userCall.res.ok) {
      const msg = providerErrorMessage(userCall.data, builder.secrets);
      return failResult(
        userCall.res.status,
        `Provider rejected credential (HTTP ${userCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(userCall.res.status) }
      );
    }
    const u = userCall.data;
    if (!u || (typeof u.id !== 'string' && typeof u.name !== 'string' && typeof u.email !== 'string')) {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }
    builder.setField('provider_account_id', idStr(u.id), { endpoint: userUrl });
    builder.setField('display_name', u.name, { endpoint: userUrl });
    builder.setField('primary_email', u.email, { endpoint: userUrl });
    builder.setField('canonical_username', u.email || u.name || idStr(u.id), { endpoint: userUrl });
    builder.setField('account_name', u.name || u.email || idStr(u.id), { endpoint: userUrl });

    const orgsCall = await fetchJson(fetcher, orgsUrl, { method: 'GET', headers });
    if (orgsCall.res?.ok && Array.isArray(orgsCall.data) && orgsCall.data.length > 0) {
      builder.state.organizations = orgsCall.data.map((o) => ({
        id: idStr(o.id),
        name: nonEmptyStr(o.name) || nonEmptyStr(o.slug),
        slug: nonEmptyStr(o.slug),
      }));
      builder.setField('organization_name', orgsCall.data[0].slug || orgsCall.data[0].name, { endpoint: orgsUrl });
    } else {
      builder.setUnavailable('organization_name', 'missing_scope', 'No Buildkite organizations returned (requires read_organizations scope).', {
        endpoint: orgsUrl,
        required_scope: 'read_organizations',
        http_status: orgsCall.res?.status ?? null,
      });
    }
    const verifiedIdentity = String(builder.state.organization_name || u.name || u.email || u.id);
    return {
      ok: true,
      provider,
      alias,
      statusCode: userCall.res.status,
      summary: `Verified Buildkite account ${verifiedIdentity}`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 5d. Semaphore CI
  // -------------------------------------------------------------------------
  if (provider === 'semaphore') {
    const orgSlug = String(meta.org_slug || meta.org || accountId || '').trim();
    const baseUrl = String(
      meta.base_url || (orgSlug ? `https://${orgSlug}.semaphoreci.com` : '')
    ).replace(/\/+$/, '');
    if (!baseUrl) {
      return failResult(400, 'Semaphore identity probe requires metadata.org_slug or metadata.base_url (e.g. https://<org>.semaphoreci.com).', {
        apiReachable: false,
        statusCategory: 'unavailable',
      });
    }
    const projectsUrl = `${baseUrl}/api/v1alpha/projects`;
    const projCall = await fetchJson(fetcher, projectsUrl, { method: 'GET', headers });
    if (projCall.networkError || !projCall.res) {
      return failResult(502, 'Upstream Semaphore probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!projCall.res.ok) {
      const msg = providerErrorMessage(projCall.data, builder.secrets);
      return failResult(
        projCall.res.status,
        `Provider rejected credential (HTTP ${projCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(projCall.res.status) }
      );
    }
    const derivedOrg = orgSlug || baseUrl.replace(/^https?:\/\//, '').split('.')[0];
    const projects = Array.isArray(projCall.data) ? projCall.data : [];
    const ownerId = idStr(projects[0]?.metadata?.owner_id);
    builder.setField('organization_name', derivedOrg, { endpoint: projectsUrl });
    builder.setField('account_name', derivedOrg, { endpoint: projectsUrl });
    builder.setField('canonical_username', derivedOrg, { endpoint: projectsUrl });
    if (ownerId) {
      builder.setField('provider_account_id', ownerId, { endpoint: projectsUrl });
    } else {
      builder.setUnavailable('provider_account_id', 'unsupported', 'Semaphore /api/v1alpha/projects did not include owner_id.', { endpoint: projectsUrl });
    }
    builder.setUnavailable('primary_email', 'unsupported', 'Semaphore projects API does not expose user email.', { endpoint: projectsUrl });
    builder.setUnavailable('display_name', 'unsupported', 'Semaphore projects API does not expose user display name.', { endpoint: projectsUrl });
    const verifiedIdentity = String(derivedOrg);
    return {
      ok: true,
      provider,
      alias,
      statusCode: projCall.res.status,
      summary: `Verified Semaphore organization ${verifiedIdentity} (${projects.length} project${projects.length === 1 ? '' : 's'})`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 5e. AppVeyor
  // -------------------------------------------------------------------------
  if (provider === 'appveyor') {
    const projectsUrl = 'https://ci.appveyor.com/api/projects';
    const projCall = await fetchJson(fetcher, projectsUrl, { method: 'GET', headers });
    if (projCall.networkError || !projCall.res) {
      return failResult(502, 'Upstream AppVeyor probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!projCall.res.ok) {
      const msg = providerErrorMessage(projCall.data, builder.secrets);
      return failResult(
        projCall.res.status,
        `Provider rejected credential (HTTP ${projCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(projCall.res.status) }
      );
    }
    const projects = Array.isArray(projCall.data) ? projCall.data : [];
    const first = projects[0] || {};
    const acctName = nonEmptyStr(first.accountName) || nonEmptyStr(meta.account_name) || nonEmptyStr(accountId);
    const acctId = idStr(first.accountId);
    if (acctName) {
      builder.setField('account_name', acctName, { endpoint: projectsUrl });
      builder.setField('canonical_username', acctName, { endpoint: projectsUrl });
      builder.setField('organization_name', acctName, { endpoint: projectsUrl });
    } else {
      builder.setUnavailable('account_name', 'unavailable', 'No AppVeyor projects returned to infer accountName.', { endpoint: projectsUrl });
    }
    if (acctId) {
      builder.setField('provider_account_id', acctId, { endpoint: projectsUrl });
    } else {
      builder.setUnavailable('provider_account_id', 'unavailable', 'No AppVeyor accountId returned.', { endpoint: projectsUrl });
    }
    builder.setUnavailable('primary_email', 'unsupported', 'AppVeyor /api/projects does not expose user email.', { endpoint: projectsUrl });
    builder.setUnavailable('display_name', 'unsupported', 'AppVeyor /api/projects does not expose display name.', { endpoint: projectsUrl });
    const verifiedIdentity = String(acctName || acctId || alias);
    return {
      ok: true,
      provider,
      alias,
      statusCode: projCall.res.status,
      summary: `Verified AppVeyor account ${verifiedIdentity} (${projects.length} project${projects.length === 1 ? '' : 's'})`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 6. Bitbucket Cloud
  // -------------------------------------------------------------------------
  if (provider === 'bitbucket') {
    const ws = nonEmptyStr(meta.workspace || accountId);
    const userUrl = 'https://api.bitbucket.org/2.0/user';
    const emailsUrl = 'https://api.bitbucket.org/2.0/user/emails';
    const wsUrl = ws
      ? `https://api.bitbucket.org/2.0/workspaces/${encodeURIComponent(ws)}`
      : 'https://api.bitbucket.org/2.0/workspaces?pagelen=10';

    const primaryUrl = !meta.username && ws ? wsUrl : userUrl;
    const primaryCall = await fetchJson(fetcher, primaryUrl, { method: 'GET', headers });
    if (primaryCall.networkError || !primaryCall.res) {
      return failResult(502, 'Upstream Bitbucket probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!primaryCall.res.ok) {
      const msg = providerErrorMessage(primaryCall.data, builder.secrets);
      return failResult(
        primaryCall.res.status,
        `Provider rejected credential (HTTP ${primaryCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(primaryCall.res.status) }
      );
    }

    const d = primaryCall.data;
    if (primaryUrl === userUrl) {
      if (!d || (typeof d.username !== 'string' && typeof d.account_id !== 'string')) {
        return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
          apiReachable: true,
          statusCategory: 'api_failure',
        });
      }
      builder.setField('canonical_username', d.username || d.nickname, { endpoint: userUrl, scope: 'account' });
      builder.setField('provider_account_id', idStr(d.account_id || d.uuid), { endpoint: userUrl, scope: 'account' });
      builder.setField('display_name', d.display_name, { endpoint: userUrl, scope: 'account' });
      builder.setField('account_name', d.username || d.display_name, { endpoint: userUrl, scope: 'account' });

      const [emailsCall, wsCall] = await Promise.all([
        fetchJson(fetcher, emailsUrl, { method: 'GET', headers }),
        fetchJson(fetcher, wsUrl, { method: 'GET', headers }),
      ]);
      if (emailsCall.res?.ok && Array.isArray(emailsCall.data?.values)) {
        const primary =
          emailsCall.data.values.find((e) => e?.is_primary && e?.is_confirmed) ||
          emailsCall.data.values.find((e) => e?.is_primary);
        if (primary?.email) {
          builder.setField('primary_email', primary.email, { endpoint: emailsUrl, scope: 'email' });
        } else {
          builder.setUnavailable('primary_email', 'unavailable', 'No primary email returned by Bitbucket /2.0/user/emails.', {
            endpoint: emailsUrl,
          });
        }
      } else {
        const cat = emailsCall.res && (emailsCall.res.status === 401 || emailsCall.res.status === 403) ? 'missing_scope' : 'unavailable';
        builder.setUnavailable('primary_email', cat, 'Bitbucket /2.0/user/emails inaccessible.', {
          endpoint: emailsUrl,
          required_scope: cat === 'missing_scope' ? 'email' : null,
          http_status: emailsCall.res?.status ?? null,
        });
      }

      if (wsCall.res?.ok && wsCall.data) {
        const firstWs = Array.isArray(wsCall.data.values) ? wsCall.data.values[0] : wsCall.data;
        if (firstWs?.slug || firstWs?.name) {
          builder.setField('organization_name', firstWs.name || firstWs.slug, { endpoint: wsUrl });
        }
      }
      builder.setUnavailable('organization_name', 'unavailable', 'No Bitbucket workspace discovered.', { endpoint: wsUrl });

      const verifiedIdentity = String(d.username || d.slug || d.account_id);
      return {
        ok: true,
        provider,
        alias,
        statusCode: primaryCall.res.status,
        summary: `Verified Bitbucket identity ${verifiedIdentity}`,
        checkedAt,
        apiReachable: true,
        authVerified: true,
        verifiedIdentity,
        computeSupported,
        inferenceSupported,
        identity: builder.build('verified'),
      };
    }

    if (!d || (typeof d.slug !== 'string' && typeof d.uuid !== 'string')) {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }
    builder.setField('provider_account_id', idStr(d.uuid || d.slug), { endpoint: wsUrl });
    builder.setField('organization_name', d.name || d.slug, { endpoint: wsUrl });
    builder.setField('account_name', d.slug || d.name, { endpoint: wsUrl });
    for (const f of ['canonical_username', 'primary_email', 'display_name']) {
      builder.setUnavailable(f, 'unsupported', 'Workspace-scoped Bitbucket tokens do not expose personal user profile.', {
        endpoint: wsUrl,
      });
    }
    const verifiedIdentity = String(d.slug || d.name || d.uuid);
    return {
      ok: true,
      provider,
      alias,
      statusCode: primaryCall.res.status,
      summary: `Verified Bitbucket identity ${verifiedIdentity}`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 6b. Backblaze B2
  // -------------------------------------------------------------------------
  if (provider === 'backblaze_b2') {
    const authUrl = 'https://api.backblazeb2.com/b2api/v3/b2_authorize_account';
    const keyId = nonEmptyStr(accountId || meta.key_id);
    if (!keyId) {
      return failResult(400, 'Backblaze B2 account is missing Application Key ID (provider_account_id).', {
        apiReachable: false,
        statusCategory: 'invalid_credential',
      });
    }
    const basic = typeof btoa === 'function'
      ? btoa(`${keyId}:${token}`)
      : Buffer.from(`${keyId}:${token}`).toString('base64');
    const authCall = await fetchJson(fetcher, authUrl, {
      method: 'GET',
      headers: { authorization: `Basic ${basic}`, accept: 'application/json' },
    });
    if (authCall.networkError || !authCall.res) {
      return failResult(502, 'Upstream Backblaze B2 probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!authCall.res.ok) {
      const msg = providerErrorMessage(authCall.data, builder.secrets);
      return failResult(
        authCall.res.status,
        `Provider rejected credential (HTTP ${authCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(authCall.res.status) }
      );
    }
    const b2 = authCall.data || {};
    const storageApi = b2.apiInfo?.storageApi || {};
    const bucketName = nonEmptyStr(storageApi.allowed?.bucketName || storageApi.bucketName || meta.bucket_name);
    if (b2.accountId) builder.setField('provider_account_id', idStr(b2.accountId), { endpoint: authUrl });
    builder.setField('account_name', bucketName || idStr(b2.accountId) || alias, { endpoint: authUrl });
    for (const f of ['canonical_username', 'primary_email', 'display_name', 'organization_name']) {
      builder.setUnavailable(f, 'unsupported', 'Backblaze B2 b2_authorize_account does not expose user profile fields.', {
        endpoint: authUrl,
      });
    }
    const verifiedIdentity = bucketName ? `${b2.accountId} (${bucketName})` : idStr(b2.accountId) || alias;
    return {
      ok: true,
      provider,
      alias,
      statusCode: authCall.res.status,
      summary: `Verified Backblaze B2 account ${b2.accountId}${bucketName ? ` (bucket: ${bucketName})` : ''}.`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // 7. Supabase
  // -------------------------------------------------------------------------
  if (provider === 'supabase') {
    const orgsUrl = 'https://api.supabase.com/v1/organizations';
    const orgsCall = await fetchJson(fetcher, orgsUrl, { method: 'GET', headers });
    if (orgsCall.networkError || !orgsCall.res) {
      return failResult(502, 'Upstream Supabase probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!orgsCall.res.ok) {
      const msg = providerErrorMessage(orgsCall.data, builder.secrets);
      return failResult(
        orgsCall.res.status,
        `Provider rejected credential (HTTP ${orgsCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(orgsCall.res.status) }
      );
    }
    if (!Array.isArray(orgsCall.data)) {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }

    const reqOrg = nonEmptyStr(accountId || meta.organization_slug || meta.org_slug);
    const matched =
      (reqOrg && orgsCall.data.find((o) => o && (o.slug === reqOrg || o.id === reqOrg))) || orgsCall.data[0] || null;

    builder.state.organizations = orgsCall.data
      .filter((o) => o && (o.id || o.slug))
      .map((o) => ({ id: idStr(o.id || o.slug), name: nonEmptyStr(o.name) || nonEmptyStr(o.slug), slug: nonEmptyStr(o.slug) }));

    if (matched) {
      builder.setField('provider_account_id', idStr(matched.id || matched.slug), { endpoint: orgsUrl });
      builder.setField('organization_name', matched.name || matched.slug, { endpoint: orgsUrl });
      builder.setField('account_name', matched.slug || matched.name, { endpoint: orgsUrl });
    } else {
      builder.setUnavailable('provider_account_id', 'unavailable', 'No Supabase organizations accessible to this token.', { endpoint: orgsUrl });
      builder.setUnavailable('organization_name', 'unavailable', 'No Supabase organizations accessible to this token.', { endpoint: orgsUrl });
      builder.setUnavailable('account_name', 'unavailable', 'No Supabase organizations accessible to this token.', { endpoint: orgsUrl });
    }

    for (const f of ['canonical_username', 'primary_email', 'display_name']) {
      builder.setUnavailable(f, 'unsupported', 'Supabase Management API v1 does not expose personal user profile or email endpoints.', {
        endpoint: orgsUrl,
      });
    }

    const verifiedIdentity = matched?.slug || matched?.name || `${orgsCall.data.length} orgs`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: orgsCall.res.status,
      summary: `Verified Supabase account (${orgsCall.data.length} organization(s) accessible).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(matched ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 8. Neon
  // -------------------------------------------------------------------------
  if (provider === 'neon') {
    const meUrl = 'https://console.neon.tech/api/v2/users/me';
    const orgsUrl = 'https://console.neon.tech/api/v2/users/me/organizations';
    const meCall = await fetchJson(fetcher, meUrl, { method: 'GET', headers });
    if (meCall.networkError || !meCall.res) {
      return failResult(502, 'Upstream Neon probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!meCall.res.ok) {
      const msg = providerErrorMessage(meCall.data, builder.secrets);
      return failResult(
        meCall.res.status,
        `Provider rejected credential (HTTP ${meCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(meCall.res.status) }
      );
    }
    const u = meCall.data;
    if (!u || (typeof u.id !== 'string' && typeof u.email !== 'string')) {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }

    builder.setField('provider_account_id', idStr(u.id), { endpoint: meUrl });
    if (!builder.setField('primary_email', u.email, { endpoint: meUrl })) {
      builder.setUnavailable('primary_email', 'unavailable', 'Neon user profile did not include email.', { endpoint: meUrl });
    }
    if (!builder.setField('canonical_username', u.login, { endpoint: meUrl })) {
      builder.setUnavailable('canonical_username', 'unavailable', 'Neon user profile did not include login.', { endpoint: meUrl });
    }
    const fullName = [nonEmptyStr(u.name), nonEmptyStr(u.last_name)].filter(Boolean).join(' ');
    if (!builder.setField('display_name', fullName, { endpoint: meUrl })) {
      builder.setUnavailable('display_name', 'unavailable', 'Neon user profile name is not set.', { endpoint: meUrl });
    }
    builder.setField('account_name', u.login || u.email || idStr(u.id), { endpoint: meUrl });

    const orgsCall = await fetchJson(fetcher, orgsUrl, { method: 'GET', headers });
    const orgs = orgsCall.res?.ok && Array.isArray(orgsCall.data?.organizations) ? orgsCall.data.organizations : [];
    if (orgs.length > 0) {
      const reqOrg = nonEmptyStr(accountId || meta.org_id);
      const matched = (reqOrg && orgs.find((o) => o && (o.id === reqOrg || o.handle === reqOrg))) || orgs[0];
      builder.state.organizations = orgs.map((o) => ({ id: idStr(o.id), name: o.name, slug: o.handle || o.id }));
      builder.setField('organization_name', matched.name || matched.handle || matched.id, { endpoint: orgsUrl });
    } else {
      builder.setUnavailable('organization_name', 'unavailable', 'No Neon organizations accessible to this user.', {
        endpoint: orgsUrl,
        http_status: orgsCall.res?.status ?? null,
      });
    }

    const verifiedIdentity = String(u.email || u.login || u.id);
    return {
      ok: true,
      provider,
      alias,
      statusCode: meCall.res.status,
      summary: `Verified Neon account (${verifiedIdentity}).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 9. Vercel
  // -------------------------------------------------------------------------
  if (provider === 'vercel') {
    const userUrl = 'https://api.vercel.com/v2/user';
    const teamsUrl = 'https://api.vercel.com/v2/teams?limit=10';
    const userCall = await fetchJson(fetcher, userUrl, { method: 'GET', headers });
    if (userCall.networkError || !userCall.res) {
      return failResult(502, 'Upstream Vercel probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!userCall.res.ok) {
      const msg = providerErrorMessage(userCall.data, builder.secrets);
      return failResult(
        userCall.res.status,
        `Provider rejected credential (HTTP ${userCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(userCall.res.status) }
      );
    }
    const u = userCall.data?.user ?? userCall.data;
    if (!u || (!u.username && !u.email && !u.id)) {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }

    builder.setField('provider_account_id', idStr(u.id || u.uid), { endpoint: userUrl });
    if (!builder.setField('canonical_username', u.username, { endpoint: userUrl })) {
      builder.setUnavailable('canonical_username', 'unavailable', 'Vercel user profile did not include username.', { endpoint: userUrl });
    }
    if (!builder.setField('primary_email', u.email, { endpoint: userUrl })) {
      builder.setUnavailable('primary_email', 'unavailable', 'Vercel user profile did not include email.', { endpoint: userUrl });
    }
    if (!builder.setField('display_name', u.name, { endpoint: userUrl })) {
      builder.setUnavailable('display_name', 'unavailable', 'Vercel user profile name is not set.', { endpoint: userUrl });
    }
    builder.setField('account_name', u.username || u.name || u.email || idStr(u.id), { endpoint: userUrl });

    const teamsCall = await fetchJson(fetcher, teamsUrl, { method: 'GET', headers });
    const teams = teamsCall.res?.ok && Array.isArray(teamsCall.data?.teams) ? teamsCall.data.teams : [];
    if (teams.length > 0) {
      const reqTeam = nonEmptyStr(accountId || meta.team_id);
      const matched = (reqTeam && teams.find((t) => t && (t.id === reqTeam || t.slug === reqTeam))) || teams[0];
      builder.state.organizations = teams.map((t) => ({ id: idStr(t.id), name: t.name || t.slug, slug: t.slug }));
      builder.setField('organization_name', matched.name || matched.slug, { endpoint: teamsUrl });
    } else {
      builder.setUnavailable('organization_name', 'unavailable', 'No Vercel teams accessible to this token.', {
        endpoint: teamsUrl,
        http_status: teamsCall.res?.status ?? null,
      });
    }

    const verifiedIdentity = `@${String(u.username || u.email || u.id)}`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: userCall.res.status,
      summary: `Verified Vercel account ${verifiedIdentity}.`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 10. Render
  // -------------------------------------------------------------------------
  if (provider === 'render') {
    const ownersUrl = 'https://api.render.com/v1/owners?limit=20';
    const servicesUrl = 'https://api.render.com/v1/services?limit=1';
    const [ownersCall, servicesCall] = await Promise.all([
      fetchJson(fetcher, ownersUrl, { method: 'GET', headers }),
      fetchJson(fetcher, servicesUrl, { method: 'GET', headers }),
    ]);

    if ((ownersCall.networkError || !ownersCall.res) && (servicesCall.networkError || !servicesCall.res)) {
      return failResult(502, 'Upstream Render probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }

    const ownersOk = Boolean(ownersCall.res?.ok && Array.isArray(ownersCall.data));
    const servicesOk = Boolean(servicesCall.res?.ok && Array.isArray(servicesCall.data));
    if (!ownersOk && !servicesOk) {
      const primary = servicesCall.res ? servicesCall : ownersCall;
      const msg = providerErrorMessage(primary.data, builder.secrets);
      return failResult(
        primary.res?.status || 502,
        `Provider rejected credential (HTTP ${primary.res?.status || 502})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: Boolean(primary.res), statusCategory: primary.res ? classifyHttpFailure(primary.res.status) : 'api_failure' }
      );
    }

    if (ownersOk && ownersCall.data.length > 0) {
      const first = ownersCall.data[0]?.owner ?? ownersCall.data[0];
      if (first) {
        builder.setField('provider_account_id', idStr(first.id), { endpoint: ownersUrl });
        builder.setField('account_name', first.name, { endpoint: ownersUrl });
        builder.setField('display_name', first.name, { endpoint: ownersUrl });
        if (!builder.setField('primary_email', first.email, { endpoint: ownersUrl })) {
          builder.setUnavailable('primary_email', 'unavailable', 'Render owner object did not include email.', { endpoint: ownersUrl });
        }
        if (first.type === 'team') {
          builder.setField('organization_name', first.name, { endpoint: ownersUrl });
        } else {
          builder.setUnavailable('organization_name', 'unavailable', 'Render owner is an individual user workspace.', { endpoint: ownersUrl });
        }
      }
    } else {
      builder.setUnavailable('provider_account_id', 'unavailable', 'Render /v1/owners did not return owner details.', {
        endpoint: ownersUrl,
        http_status: ownersCall.res?.status ?? null,
      });
    }
    builder.setUnavailable('canonical_username', 'unsupported', 'Render API does not expose a canonical username.', {
      endpoint: ownersUrl,
    });
    builder.fillMissingFields('unavailable', 'Render identity field not exposed by API response.', { endpoint: ownersUrl });

    const count = servicesOk ? servicesCall.data.length : 0;
    const verifiedIdentity = `render:${count}_services`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: servicesCall.res?.status || ownersCall.res?.status || 200,
      summary: `Verified Render credential (${count} services sampled).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(ownersOk && ownersCall.data.length > 0 ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 11. Fly.io
  // -------------------------------------------------------------------------
  if (provider === 'fly') {
    const gqlUrl = 'https://api.fly.io/graphql';
    const appsUrl = 'https://api.machines.dev/v1/apps?org_slug=personal';
    const [gqlCall, appsCall] = await Promise.all([
      fetchJson(fetcher, gqlUrl, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: 'query { currentUser { id email name organizations { nodes { id slug name type } } } }',
        }),
      }),
      fetchJson(fetcher, appsUrl, { method: 'GET', headers }),
    ]);

    if ((gqlCall.networkError || !gqlCall.res) && (appsCall.networkError || !appsCall.res)) {
      return failResult(502, 'Upstream Fly.io probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }

    const user = gqlCall.res?.ok && !Array.isArray(gqlCall.data?.errors) ? gqlCall.data?.data?.currentUser : null;
    const appsOk = Boolean(appsCall.res?.ok && Array.isArray(appsCall.data?.apps));

    if (!user && !appsOk) {
      const primary = appsCall.res ? appsCall : gqlCall;
      const msg = providerErrorMessage(primary.data, builder.secrets);
      return failResult(
        primary.res?.status || 502,
        `Provider rejected credential (HTTP ${primary.res?.status || 502})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: Boolean(primary.res), statusCategory: primary.res ? classifyHttpFailure(primary.res.status) : 'api_failure' }
      );
    }

    if (user) {
      builder.setField('provider_account_id', idStr(user.id), { endpoint: gqlUrl, method: 'POST' });
      builder.setField('primary_email', user.email, { endpoint: gqlUrl, method: 'POST' });
      builder.setField('display_name', user.name, { endpoint: gqlUrl, method: 'POST' });
      const orgs = Array.isArray(user.organizations?.nodes) ? user.organizations.nodes : [];
      if (orgs.length > 0) {
        builder.state.organizations = orgs.map((o) => ({ id: idStr(o.id), name: o.name || o.slug, slug: o.slug }));
        builder.setField('organization_name', orgs[0].name || orgs[0].slug, { endpoint: gqlUrl, method: 'POST' });
        builder.setField('account_name', orgs[0].slug || orgs[0].name, { endpoint: gqlUrl, method: 'POST' });
      } else {
        builder.setField('account_name', user.name || user.email, { endpoint: gqlUrl, method: 'POST' });
      }
    }
    builder.setUnavailable('canonical_username', 'unsupported', 'Fly.io GraphQL currentUser does not expose a separate username handle.', {
      endpoint: gqlUrl,
    });
    builder.fillMissingFields('unavailable', 'Fly.io identity field unavailable for this token.', { endpoint: gqlUrl });

    const appsCount = appsOk ? appsCall.data.apps.length : 0;
    const verifiedIdentity = appsOk
      ? `fly:${appsCount}_apps`
      : String(user?.email || user?.name || user?.id);
    return {
      ok: true,
      provider,
      alias,
      statusCode: appsCall.res?.status || gqlCall.res?.status || 200,
      summary: appsOk
        ? `Verified Fly.io credential (${appsCount} apps accessible).`
        : `Verified Fly.io account (${verifiedIdentity}).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(user ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 12. Northflank
  // -------------------------------------------------------------------------
  if (provider === 'northflank') {
    const projectsUrl = 'https://api.northflank.com/v1/projects';
    const projCall = await fetchJson(fetcher, projectsUrl, { method: 'GET', headers });
    if (projCall.networkError || !projCall.res) {
      return failResult(502, 'Upstream Northflank probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!projCall.res.ok) {
      const msg = providerErrorMessage(projCall.data, builder.secrets);
      return failResult(
        projCall.res.status,
        `Provider rejected credential (HTTP ${projCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(projCall.res.status) }
      );
    }
    const projects = projCall.data?.data?.projects ?? projCall.data?.data;
    if (!Array.isArray(projects)) {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }
    for (const f of IDENTITY_FIELDS) {
      builder.setUnavailable(f, 'unsupported', 'Northflank /v1/projects API token does not expose user or organization identity.', {
        endpoint: projectsUrl,
      });
    }
    const verifiedIdentity = `northflank:${projects.length}_projects`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: projCall.res.status,
      summary: `Verified Northflank credential (${projects.length} projects accessible).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 13. Railway
  // -------------------------------------------------------------------------
  if (provider === 'railway') {
    const gqlUrl = 'https://backboard.railway.com/graphql/v2';
    const gqlCall = await fetchJson(fetcher, gqlUrl, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'query{me{id name email username teams{edges{node{id name}}}}}',
      }),
    });
    if (gqlCall.networkError || !gqlCall.res) {
      return failResult(502, 'Upstream Railway probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!gqlCall.res.ok) {
      const msg = providerErrorMessage(gqlCall.data, builder.secrets);
      return failResult(
        gqlCall.res.status,
        `Provider rejected credential (HTTP ${gqlCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(gqlCall.res.status) }
      );
    }
    const me = !Array.isArray(gqlCall.data?.errors) ? gqlCall.data?.data?.me : null;
    if (!me || typeof me.id !== 'string') {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }
    builder.setField('provider_account_id', idStr(me.id), { endpoint: gqlUrl, method: 'POST' });
    builder.setField('display_name', me.name, { endpoint: gqlUrl, method: 'POST' });
    builder.setField('canonical_username', me.username, { endpoint: gqlUrl, method: 'POST' });
    builder.setField('primary_email', me.email, { endpoint: gqlUrl, method: 'POST' });
    builder.setField('account_name', me.name || me.username || idStr(me.id), { endpoint: gqlUrl, method: 'POST' });
    const teamNode = me.teams?.edges?.[0]?.node;
    if (teamNode?.name) {
      builder.setField('organization_name', teamNode.name, { endpoint: gqlUrl, method: 'POST' });
    }
    builder.fillMissingFields('unavailable', 'Railway GraphQL me query did not return this optional field.', { endpoint: gqlUrl });

    const verifiedIdentity = String(me.name || me.id);
    return {
      ok: true,
      provider,
      alias,
      statusCode: gqlCall.res.status,
      summary: `Verified Railway credential (${verifiedIdentity}).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 14. Koyeb
  // -------------------------------------------------------------------------
  if (provider === 'koyeb') {
    const profileUrl = 'https://app.koyeb.com/v1/account/profile';
    const appsUrl = 'https://app.koyeb.com/v1/apps';
    const [profCall, appsCall] = await Promise.all([
      fetchJson(fetcher, profileUrl, { method: 'GET', headers }),
      fetchJson(fetcher, appsUrl, { method: 'GET', headers }),
    ]);

    if ((profCall.networkError || !profCall.res) && (appsCall.networkError || !appsCall.res)) {
      return failResult(502, 'Upstream Koyeb probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }

    const user = profCall.res?.ok ? profCall.data?.user : null;
    const appsOk = Boolean(appsCall.res?.ok && Array.isArray(appsCall.data?.apps));
    if (!user && !appsOk) {
      const primary = appsCall.res ? appsCall : profCall;
      const msg = providerErrorMessage(primary.data, builder.secrets);
      return failResult(
        primary.res?.status || 502,
        `Provider rejected credential (HTTP ${primary.res?.status || 502})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: Boolean(primary.res), statusCategory: primary.res ? classifyHttpFailure(primary.res.status) : 'api_failure' }
      );
    }

    if (user) {
      builder.setField('provider_account_id', idStr(user.id), { endpoint: profileUrl });
      builder.setField('display_name', user.name, { endpoint: profileUrl });
      builder.setField('primary_email', user.email, { endpoint: profileUrl });
      builder.setField('canonical_username', user.github_user || user.name, { endpoint: profileUrl });
      builder.setField('account_name', user.name || user.email || idStr(user.id), { endpoint: profileUrl });
    }
    builder.fillMissingFields('unavailable', 'Koyeb identity field not returned by API.', { endpoint: profileUrl });

    const appsCount = appsOk ? appsCall.data.apps.length : 0;
    const verifiedIdentity = appsOk ? `koyeb:${appsCount}_apps` : String(user?.name || user?.email || user?.id);
    return {
      ok: true,
      provider,
      alias,
      statusCode: appsCall.res?.status || profCall.res?.status || 200,
      summary: `Verified Koyeb credential (${appsCount} apps accessible; compute jobs unsupported).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported: false,
      inferenceSupported,
      identity: builder.build(user ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 14b. Modal
  // -------------------------------------------------------------------------
  if (provider === 'modal') {
    const url = 'https://api.modal.com/v1/workspaces';
    const call = await fetchJson(fetcher, url, { method: 'GET', headers });
    if (call.networkError || !call.res) {
      return failResult(502, 'Upstream Modal probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!call.res.ok) {
      const msg = providerErrorMessage(call.data, builder.secrets);
      return failResult(
        call.res.status,
        `Provider rejected credential (HTTP ${call.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(call.res.status) }
      );
    }
    const workspaces = Array.isArray(call.data) ? call.data : Array.isArray(call.data?.workspaces) ? call.data.workspaces : Array.isArray(call.data?.data) ? call.data.data : [];
    const primaryWs = workspaces[0] || call.data?.workspace || null;
    const wsName = nonEmptyStr(primaryWs?.name || primaryWs?.slug || meta.workspace || accountId);
    const wsId = idStr(primaryWs?.id || primaryWs?.workspace_id);
    if (wsId) builder.setField('provider_account_id', wsId, { endpoint: url });
    if (wsName) {
      builder.setField('organization_name', wsName, { endpoint: url });
      builder.setField('account_name', wsName, { endpoint: url });
    }
    builder.fillMissingFields('unavailable', 'Modal workspace probe did not return this identity field.', { endpoint: url });
    const verifiedIdentity = wsName || wsId || `modal:${workspaces.length}_workspaces`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: call.res.status,
      summary: `Verified Modal credential (${verifiedIdentity}).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(wsName || wsId ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 14c. Blaxel
  // -------------------------------------------------------------------------
  if (provider === 'blaxel') {
    const url = 'https://api.blaxel.ai/v0/workspaces';
    const call = await fetchJson(fetcher, url, { method: 'GET', headers });
    if (call.networkError || !call.res) {
      return failResult(502, 'Upstream Blaxel probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!call.res.ok) {
      const msg = providerErrorMessage(call.data, builder.secrets);
      return failResult(
        call.res.status,
        `Provider rejected credential (HTTP ${call.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(call.res.status) }
      );
    }
    const list = Array.isArray(call.data) ? call.data : Array.isArray(call.data?.workspaces) ? call.data.workspaces : [];
    const ws = list[0] || call.data?.workspace || null;
    const wsName = nonEmptyStr(ws?.name || ws?.displayName || meta.workspace || accountId);
    const wsId = idStr(ws?.id || ws?.name);
    if (wsId) builder.setField('provider_account_id', wsId, { endpoint: url });
    if (wsName) {
      builder.setField('organization_name', wsName, { endpoint: url });
      builder.setField('account_name', wsName, { endpoint: url });
    }
    builder.fillMissingFields('unavailable', 'Blaxel workspaces API did not return this identity field.', { endpoint: url });
    const verifiedIdentity = wsName || wsId || `blaxel:${list.length}_workspaces`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: call.res.status,
      summary: `Verified Blaxel credential (${verifiedIdentity}).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(wsName || wsId ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 14d. Daytona
  // -------------------------------------------------------------------------
  if (provider === 'daytona') {
    const baseUrl = nonEmptyStr(meta.api_url) || 'https://app.daytona.io/api';
    const url = `${baseUrl.replace(/\/+$/, '')}/sandbox`;
    const call = await fetchJson(fetcher, url, { method: 'GET', headers });
    if (call.networkError || !call.res) {
      return failResult(502, 'Upstream Daytona probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!call.res.ok) {
      const msg = providerErrorMessage(call.data, builder.secrets);
      return failResult(
        call.res.status,
        `Provider rejected credential (HTTP ${call.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(call.res.status) }
      );
    }
    const sandboxes = Array.isArray(call.data) ? call.data : Array.isArray(call.data?.items) ? call.data.items : [];
    const orgId = nonEmptyStr(meta.organization_id || accountId || sandboxes[0]?.organizationId);
    if (orgId) {
      builder.setField('provider_account_id', orgId, { endpoint: url });
      builder.setField('organization_name', orgId, { endpoint: url });
    }
    builder.fillMissingFields('unavailable', 'Daytona /sandbox endpoint does not return user profile identity.', { endpoint: url });
    const verifiedIdentity = orgId ? `daytona:${orgId}` : `daytona:${sandboxes.length}_sandboxes`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: call.res.status,
      summary: `Verified Daytona credential (${sandboxes.length} sandboxes accessible).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(orgId ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 14e. E2B
  // -------------------------------------------------------------------------
  if (provider === 'e2b') {
    const url = 'https://api.e2b.dev/sandboxes';
    const call = await fetchJson(fetcher, url, { method: 'GET', headers });
    if (call.networkError || !call.res) {
      return failResult(502, 'Upstream E2B probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!call.res.ok) {
      const msg = providerErrorMessage(call.data, builder.secrets);
      return failResult(
        call.res.status,
        `Provider rejected credential (HTTP ${call.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(call.res.status) }
      );
    }
    const sandboxes = Array.isArray(call.data) ? call.data : [];
    const teamId = nonEmptyStr(meta.team_id || accountId);
    if (teamId) {
      builder.setField('provider_account_id', teamId, { endpoint: url });
      builder.setField('organization_name', teamId, { endpoint: url });
    }
    builder.fillMissingFields('unavailable', 'E2B /sandboxes API key probe does not expose user email or display name.', { endpoint: url });
    const verifiedIdentity = teamId ? `e2b:${teamId}` : `e2b:${sandboxes.length}_active_sandboxes`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: call.res.status,
      summary: `Verified E2B credential (${sandboxes.length} active sandboxes).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(teamId ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 14f. SnapDeploy
  // -------------------------------------------------------------------------
  if (provider === 'snapdeploy') {
    const url = 'https://api.snapdeploy.io/v1/containers';
    const call = await fetchJson(fetcher, url, { method: 'GET', headers });
    if (call.networkError || !call.res) {
      return failResult(502, 'Upstream SnapDeploy probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!call.res.ok) {
      const msg = providerErrorMessage(call.data, builder.secrets);
      return failResult(
        call.res.status,
        `Provider rejected credential (HTTP ${call.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(call.res.status) }
      );
    }
    const containers = Array.isArray(call.data) ? call.data : Array.isArray(call.data?.containers) ? call.data.containers : Array.isArray(call.data?.data) ? call.data.data : [];
    const acct = nonEmptyStr(accountId || call.data?.account?.id);
    if (acct) builder.setField('provider_account_id', acct, { endpoint: url });
    builder.fillMissingFields('unavailable', 'SnapDeploy /v1/containers probe does not expose full user identity.', { endpoint: url });
    const verifiedIdentity = acct ? `snapdeploy:${acct}` : `snapdeploy:${containers.length}_containers`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: call.res.status,
      summary: `Verified SnapDeploy credential (${containers.length} containers accessible).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(acct ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 14g. Turso
  // -------------------------------------------------------------------------
  if (provider === 'turso') {
    const url = 'https://api.turso.tech/v1/organizations';
    const call = await fetchJson(fetcher, url, { method: 'GET', headers });
    if (call.networkError || !call.res) {
      return failResult(502, 'Upstream Turso probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!call.res.ok) {
      const msg = providerErrorMessage(call.data, builder.secrets);
      return failResult(
        call.res.status,
        `Provider rejected credential (HTTP ${call.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(call.res.status) }
      );
    }
    const orgs = Array.isArray(call.data) ? call.data : Array.isArray(call.data?.organizations) ? call.data.organizations : [];
    const org = orgs[0] || null;
    const orgSlug = nonEmptyStr(org?.slug || meta.org_slug || accountId);
    const orgName = nonEmptyStr(org?.name || orgSlug);
    if (orgSlug) builder.setField('provider_account_id', orgSlug, { endpoint: url });
    if (orgName) {
      builder.setField('organization_name', orgName, { endpoint: url });
      builder.setField('account_name', orgName, { endpoint: url });
    }
    builder.fillMissingFields('unavailable', 'Turso /v1/organizations does not return personal email.', { endpoint: url });
    const verifiedIdentity = orgSlug || `turso:${orgs.length}_orgs`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: call.res.status,
      summary: `Verified Turso credential (${verifiedIdentity}).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(orgSlug ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 14h. Oracle Cloud Always Free (OCI)
  // -------------------------------------------------------------------------
  if (provider === 'oracle_cloud') {
    const region = nonEmptyStr(meta.region) || 'us-ashburn-1';
    const tenancyId = nonEmptyStr(meta.tenancy_id || accountId);
    const url = tenancyId
      ? `https://identity.${region}.oraclecloud.com/20160918/tenancies/${encodeURIComponent(tenancyId)}`
      : `https://identity.${region}.oraclecloud.com/20160918/tenancies`;
    const call = await fetchJson(fetcher, url, { method: 'GET', headers });
    if (call.networkError || !call.res) {
      return failResult(502, 'Upstream Oracle Cloud probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!call.res.ok) {
      const msg = providerErrorMessage(call.data, builder.secrets);
      return failResult(
        call.res.status,
        `Provider rejected credential (HTTP ${call.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(call.res.status) }
      );
    }
    const tid = idStr(call.data?.id || tenancyId);
    const tName = nonEmptyStr(call.data?.name || call.data?.description);
    if (tid) builder.setField('provider_account_id', tid, { endpoint: url });
    if (tName) {
      builder.setField('organization_name', tName, { endpoint: url });
      builder.setField('account_name', tName, { endpoint: url });
    }
    builder.fillMissingFields('unavailable', 'OCI tenancy probe did not return this identity field.', { endpoint: url });
    const verifiedIdentity = tName || tid || `oci:${region}`;
    return {
      ok: true,
      provider,
      alias,
      statusCode: call.res.status,
      summary: `Verified Oracle Cloud credential (${verifiedIdentity}).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(tid || tName ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 15. Google Cloud
  // -------------------------------------------------------------------------
  if (provider === 'google_cloud') {
    const shellUrl = 'https://cloudshell.googleapis.com/v1/users/me/environments/default';
    const userInfoUrl = 'https://www.googleapis.com/oauth2/v3/userinfo';
    const [shellCall, infoCall] = await Promise.all([
      fetchJson(fetcher, shellUrl, { method: 'GET', headers }),
      fetchJson(fetcher, userInfoUrl, { method: 'GET', headers }),
    ]);

    if ((shellCall.networkError || !shellCall.res) && (infoCall.networkError || !infoCall.res)) {
      return failResult(502, 'Upstream Google Cloud probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }

    const shellOk = Boolean(shellCall.res?.ok && typeof shellCall.data?.name === 'string');
    const infoOk = Boolean(infoCall.res?.ok && infoCall.data && (infoCall.data.sub || infoCall.data.email));

    if (!shellOk && !infoOk) {
      const primary = shellCall.res ? shellCall : infoCall;
      const msg = providerErrorMessage(primary.data, builder.secrets);
      return failResult(
        primary.res?.status || 502,
        `Provider rejected credential (HTTP ${primary.res?.status || 502})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: Boolean(primary.res), statusCategory: primary.res ? classifyHttpFailure(primary.res.status) : 'api_failure' }
      );
    }

    if (infoOk) {
      const info = infoCall.data;
      builder.setField('provider_account_id', idStr(info.sub), { endpoint: userInfoUrl, scope: 'openid' });
      builder.setField('primary_email', info.email, { endpoint: userInfoUrl, scope: 'email' });
      builder.setField('display_name', info.name, { endpoint: userInfoUrl, scope: 'profile' });
      builder.setField('account_name', info.email || info.name || idStr(info.sub), { endpoint: userInfoUrl, scope: 'openid' });
    } else {
      const iStatus = infoCall.res?.status ?? null;
      const cat = iStatus === 401 || iStatus === 403 ? 'missing_scope' : 'unavailable';
      for (const f of ['primary_email', 'display_name', 'provider_account_id']) {
        builder.setUnavailable(f, cat, 'Google OAuth userinfo requires openid/email/profile scope.', {
          endpoint: userInfoUrl,
          required_scope: 'openid email profile',
          http_status: iStatus,
        });
      }
    }
    const projectId = nonEmptyStr(meta.project_id || accountId);
    if (projectId) {
      builder.setField('organization_name', projectId, { endpoint: 'configured_metadata', note: 'Configured GCP Project ID' });
    }
    builder.setUnavailable('canonical_username', 'unsupported', 'Google Cloud OAuth identity uses email/sub rather than a username.', {
      endpoint: userInfoUrl,
    });
    builder.fillMissingFields('unavailable', 'Google Cloud identity field unavailable.', { endpoint: shellUrl });

    const verifiedIdentity = String(meta.project_id || accountId || shellCall.data?.name || infoCall.data?.email || infoCall.data?.sub);
    return {
      ok: true,
      provider,
      alias,
      statusCode: shellCall.res?.status || infoCall.res?.status || 200,
      summary: `Verified Google Cloud Shell environment (${shellCall.data?.state || 'READY'}) for ${verifiedIdentity}`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build(infoOk ? 'verified' : 'partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 15b. Google Gmail
  // -------------------------------------------------------------------------
  if (provider === 'gmail') {
    let bearerToken = token.trim();
    let parsedTokenJson = null;
    if (bearerToken.startsWith('{')) {
      try {
        parsedTokenJson = JSON.parse(bearerToken);
      } catch {
        parsedTokenJson = null;
      }
    }
    const refreshToken =
      nonEmptyStr(parsedTokenJson?.refresh_token) ||
      (bearerToken.startsWith('1//') || meta.token_type === 'refresh_token' ? bearerToken : null);
    const clientId = nonEmptyStr(parsedTokenJson?.client_id || meta.client_id);
    const clientSecret = nonEmptyStr(parsedTokenJson?.client_secret || meta.client_secret);

    if (refreshToken && clientId && clientSecret) {
      const tokenUrl = 'https://oauth2.googleapis.com/token';
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      });
      const refreshCall = await fetchJson(fetcher, tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': 'atax-control-plane',
        },
        body: body.toString(),
      });
      if (refreshCall.networkError || !refreshCall.res) {
        return failResult(502, 'Google OAuth2 token refresh timed out or could not be reached.', {
          apiReachable: false,
          statusCategory: 'api_failure',
        });
      }
      if (!refreshCall.res.ok || !nonEmptyStr(refreshCall.data?.access_token)) {
        const msg =
          nonEmptyStr(refreshCall.data?.error_description) ||
          providerErrorMessage(refreshCall.data, builder.secrets);
        return failResult(
          refreshCall.res.status || 401,
          `Google OAuth2 refresh failed (HTTP ${refreshCall.res.status})${msg ? `: ${msg}` : '.'}`,
          { apiReachable: true, statusCategory: 'invalid_credentials' }
        );
      }
      bearerToken = refreshCall.data.access_token.trim();
      builder.secrets.push(bearerToken);
    } else if (nonEmptyStr(parsedTokenJson?.access_token)) {
      bearerToken = parsedTokenJson.access_token.trim();
      builder.secrets.push(bearerToken);
    }

    const gmailHeaders = {
      Accept: 'application/json',
      'User-Agent': 'atax-control-plane',
      Authorization: `Bearer ${bearerToken}`,
    };
    const profileUrl = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';
    const profCall = await fetchJson(fetcher, profileUrl, { method: 'GET', headers: gmailHeaders });
    if (profCall.networkError || !profCall.res) {
      return failResult(502, 'Upstream Gmail API probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!profCall.res.ok) {
      const msg = providerErrorMessage(profCall.data, builder.secrets);
      return failResult(
        profCall.res.status,
        `Provider rejected credential (HTTP ${profCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(profCall.res.status) }
      );
    }
    const p = profCall.data;
    if (!p || typeof p.emailAddress !== 'string') {
      return failResult(502, 'Gmail API returned an unexpected profile response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }

    builder.setField('primary_email', p.emailAddress, { endpoint: profileUrl, scope: 'gmail.readonly' });
    builder.setField('account_name', p.emailAddress, { endpoint: profileUrl, scope: 'gmail.readonly' });
    builder.setField('provider_account_id', p.emailAddress, { endpoint: profileUrl, scope: 'gmail.readonly' });
    builder.setUnavailable('canonical_username', 'unsupported', 'Gmail API profile identifies mailboxes by email address.', {
      endpoint: profileUrl,
    });
    builder.setUnavailable('display_name', 'unsupported', 'Gmail users.getProfile returns email address and mailbox counts only.', {
      endpoint: profileUrl,
    });
    builder.setUnavailable('organization_name', 'unsupported', 'Gmail users.getProfile does not expose Google Workspace organization metadata.', {
      endpoint: profileUrl,
    });

    const verifiedIdentity = p.emailAddress;
    const msgCount = Number.isFinite(p.messagesTotal) ? p.messagesTotal : 0;
    const threadCount = Number.isFinite(p.threadsTotal) ? p.threadsTotal : 0;
    return {
      ok: true,
      provider,
      alias,
      statusCode: profCall.res.status,
      summary: `Verified Gmail mailbox ${verifiedIdentity} (${msgCount} messages, ${threadCount} threads).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported: false,
      inferenceSupported: false,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // META (WhatsApp Cloud API & Instagram Graph API)
  // -------------------------------------------------------------------------
  if (provider === 'meta') {
    const metaHeaders = {
      Accept: 'application/json',
      'User-Agent': 'atax-control-plane',
      Authorization: `Bearer ${token}`,
    };
    const meUrl = 'https://graph.facebook.com/v21.0/me?fields=id,name';
    const meCall = await fetchJson(fetcher, meUrl, { method: 'GET', headers: metaHeaders });
    if (meCall.networkError || !meCall.res) {
      return failResult(502, 'Upstream Meta Graph API probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!meCall.res.ok) {
      const msg = providerErrorMessage(meCall.data, builder.secrets);
      return failResult(
        meCall.res.status,
        `Provider rejected credential (HTTP ${meCall.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(meCall.res.status) }
      );
    }
    const me = meCall.data;
    if (!me || typeof me.id !== 'string') {
      return failResult(502, 'Meta Graph API returned an unexpected identity payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }
    const labelName = typeof me.name === 'string' && me.name.trim() ? me.name.trim() : me.id;
    builder.setField('provider_account_id', me.id, { endpoint: meUrl });
    builder.setField('account_name', labelName, { endpoint: meUrl });
    builder.setField('display_name', labelName, { endpoint: meUrl });
    builder.setUnavailable('primary_email', 'unsupported', 'Meta System User Graph probe returns id and name only.', {
      endpoint: meUrl,
    });
    builder.setUnavailable('canonical_username', 'unsupported', 'Meta System User Graph probe does not expose a handle.', {
      endpoint: meUrl,
    });
    builder.setUnavailable('organization_name', 'unsupported', 'Meta /me probe does not enumerate business portfolio name.', {
      endpoint: meUrl,
    });

    return {
      ok: true,
      provider,
      alias,
      statusCode: meCall.res.status,
      summary: `Verified Meta Graph identity ${labelName} (ID ${me.id}).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity: `${labelName} (${me.id})`,
      computeSupported: false,
      inferenceSupported: false,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 16. Hugging Face
  // -------------------------------------------------------------------------
  if (provider === 'huggingface') {
    const whoamiUrl = 'https://huggingface.co/api/whoami-v2';
    const call = await fetchJson(fetcher, whoamiUrl, { method: 'GET', headers });
    if (call.networkError || !call.res) {
      return failResult(502, 'Upstream Hugging Face probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!call.res.ok) {
      const msg = providerErrorMessage(call.data, builder.secrets);
      return failResult(
        call.res.status,
        `Provider rejected credential (HTTP ${call.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(call.res.status) }
      );
    }
    const d = call.data;
    if (!d || (typeof d.name !== 'string' && typeof d.id !== 'string')) {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }
    builder.setField('canonical_username', d.name, { endpoint: whoamiUrl });
    builder.setField('provider_account_id', idStr(d.id), { endpoint: whoamiUrl });
    builder.setField('display_name', d.fullname || d.name, { endpoint: whoamiUrl });
    builder.setField('account_name', d.name, { endpoint: whoamiUrl });
    if (!builder.setField('primary_email', d.email, { endpoint: whoamiUrl, scope: 'read-email' })) {
      builder.setUnavailable('primary_email', 'missing_scope', 'Hugging Face /api/whoami-v2 did not return email (requires read-email permission).', {
        endpoint: whoamiUrl,
        required_scope: 'read-email',
      });
    }
    if (Array.isArray(d.orgs) && d.orgs.length > 0) {
      builder.state.organizations = d.orgs.map((o) => ({ id: idStr(o.id), name: o.fullname || o.name, slug: o.name }));
      builder.setField('organization_name', d.orgs[0].fullname || d.orgs[0].name, { endpoint: whoamiUrl });
    } else {
      builder.setUnavailable('organization_name', 'unavailable', 'No Hugging Face organizations associated with token.', { endpoint: whoamiUrl });
    }

    const verifiedIdentity = String(d.name || d.id);
    return {
      ok: true,
      provider,
      alias,
      statusCode: call.res.status,
      summary: `Verified Hugging Face token (${verifiedIdentity}).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('verified'),
    };
  }

  // -------------------------------------------------------------------------
  // 17. OpenRouter
  // -------------------------------------------------------------------------
  if (provider === 'openrouter') {
    const keyUrl = 'https://openrouter.ai/api/v1/auth/key';
    const call = await fetchJson(fetcher, keyUrl, { method: 'GET', headers });
    if (call.networkError || !call.res) {
      return failResult(502, 'Upstream OpenRouter probe timed out or could not be reached.', {
        apiReachable: false,
        statusCategory: 'api_failure',
      });
    }
    if (!call.res.ok) {
      const msg = providerErrorMessage(call.data, builder.secrets);
      return failResult(
        call.res.status,
        `Provider rejected credential (HTTP ${call.res.status})${msg ? `: ${msg}` : '.'}`,
        { apiReachable: true, statusCategory: classifyHttpFailure(call.res.status) }
      );
    }
    if (!call.data?.data || typeof call.data.data !== 'object') {
      return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
        apiReachable: true,
        statusCategory: 'api_failure',
      });
    }
    const label = nonEmptyStr(call.data.data.label);
    if (label) {
      builder.setField('account_name', label, { endpoint: keyUrl });
    }
    for (const f of IDENTITY_FIELDS) {
      if (builder.state[f] === null) {
        builder.setUnavailable(f, 'unsupported', 'OpenRouter /api/v1/auth/key exposes key label only, not user identity.', {
          endpoint: keyUrl,
        });
      }
    }
    const verifiedIdentity = String(label || 'openrouter_key');
    return {
      ok: true,
      provider,
      alias,
      statusCode: call.res.status,
      summary: `Verified OpenRouter API key (${verifiedIdentity}).`,
      checkedAt,
      apiReachable: true,
      authVerified: true,
      verifiedIdentity,
      computeSupported,
      inferenceSupported,
      identity: builder.build('partial'),
    };
  }

  // -------------------------------------------------------------------------
  // 18-24. API-Key-Only Inference Providers (google, groq, cerebras, together, nvidia, anthropic, openai)
  // -------------------------------------------------------------------------
  const probeUrl = manifest.account_health_probe?.url || '';
  const probeCall = await fetchJson(fetcher, probeUrl, { method: 'GET', headers });
  if (probeCall.networkError || !probeCall.res) {
    return failResult(502, `Upstream ${manifest.label} probe timed out or could not be reached.`, {
      apiReachable: false,
      statusCategory: 'api_failure',
    });
  }
  if (!probeCall.res.ok) {
    const msg = providerErrorMessage(probeCall.data, builder.secrets);
    return failResult(
      probeCall.res.status,
      `Provider rejected credential (HTTP ${probeCall.res.status})${msg ? `: ${msg}` : '.'}`,
      { apiReachable: true, statusCategory: classifyHttpFailure(probeCall.res.status) }
    );
  }

  let verifiedIdentity = null;
  let summary = '';
  const data = probeCall.data;
  if (provider === 'google' && Array.isArray(data?.models)) {
    verifiedIdentity = `gemini:${data.models.length}_models`;
    summary = `Verified Google AI Studio key (${data.models.length} models listed).`;
  } else if (['groq', 'cerebras', 'nvidia', 'zai', 'anthropic', 'openai'].includes(provider) && Array.isArray(data?.data)) {
    verifiedIdentity = `${provider}:${data.data.length}_models`;
    summary = `Verified ${manifest.label} API key (${data.data.length} models accessible).`;
  } else if (provider === 'vercel_ai' && data && typeof data === 'object' && !data.error) {
    const balance = data.balance !== undefined ? `$${data.balance} balance` : 'credits verified';
    verifiedIdentity = `vercel_ai:${balance}`;
    summary = `Verified Vercel AI Gateway API key (${balance}).`;
  } else if (provider === 'together' && (Array.isArray(data) || Array.isArray(data?.data))) {
    const count = Array.isArray(data) ? data.length : data.data.length;
    verifiedIdentity = `together:${count}_models`;
    summary = `Verified Together AI key (${count} models accessible).`;
  } else {
    return failResult(502, 'Provider API returned an unexpected or unauthenticated response payload.', {
      apiReachable: true,
      statusCategory: 'api_failure',
    });
  }

  for (const f of IDENTITY_FIELDS) {
    builder.setUnavailable(
      f,
      'unsupported',
      `${manifest.label} API key model-listing endpoint does not expose user or organization identity.`,
      { endpoint: probeUrl }
    );
  }

  return {
    ok: true,
    provider,
    alias,
    statusCode: probeCall.res.status,
    summary,
    checkedAt,
    apiReachable: true,
    authVerified: true,
    verifiedIdentity,
    computeSupported,
    inferenceSupported,
    identity: builder.build('partial'),
  };
}
