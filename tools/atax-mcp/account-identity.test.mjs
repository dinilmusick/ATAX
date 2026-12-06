import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalIdentityKey,
  groupAccountsByCanonicalIdentity,
  isIdentityStale,
  normalizeAccountIdentity,
  persistAccountIdentity,
  resolveAccountIdentity,
} from './account-identity.mjs';
import {
  buildUnifiedAccounts,
  providerTools,
  resolveProviderAccount,
  resolveProviderAccountAsync,
  resolveUnifiedCredential,
  resolveUnifiedCredentialAsync,
} from './provider-accounts.mjs';
import { unifiedTools } from './unified-tools.mjs';
import { loadMcpRuntimeConfig } from './ledger-config.mjs';

const owner = { id: 'owner', authMethod: 'shared', scopes: new Set(['atax:read', 'atax:write']) };

const findUnified = (name) => unifiedTools.find((t) => t.name === name);
const findProviderTool = (name) => providerTools.find((t) => t.name === name);

function makeRichEntries() {
  const nowIso = new Date().toISOString();
  return [
    {
      provider: 'github',
      alias: 'AUDIOSAMPLES_DINILMUSICK',
      token: 'ghp_secret_audiosamples_token_123456',
      accountId: '1010101',
      enabled: true,
      metadata: { org: 'meditate-org', team: 'audio-team' },
      verifiedIdentity: '@dinilmeditates',
      lastProbeOk: true,
      lastProbeAt: nowIso,
      identity: {
        provider: 'github',
        alias: 'AUDIOSAMPLES_DINILMUSICK',
        verified: true,
        verified_at: nowIso,
        account_name: 'dinilmeditates',
        display_name: 'Dinil Meditates',
        primary_email: 'meditates@example.com',
        organization_name: 'meditate-org',
        canonical_username: 'dinilmeditates',
        provider_account_id: '1010101',
        organizations: ['meditate-org', 'shared-org'],
        teams: ['audio-team'],
        verification_status: 'verified',
      },
    },
    {
      provider: 'github',
      alias: 'DINILMUSICK',
      token: 'ghp_secret_dinilmusick_token_987654',
      accountId: '2020202',
      enabled: true,
      metadata: { org: 'musick-org' },
      verifiedIdentity: '@dinilmusick',
      lastProbeOk: true,
      lastProbeAt: nowIso,
      identity: {
        provider: 'github',
        alias: 'DINILMUSICK',
        verified: true,
        verified_at: nowIso,
        account_name: 'dinilmusick',
        display_name: 'Dinil Musick',
        primary_email: 'dinil@example.com',
        organization_name: 'musick-org',
        canonical_username: 'dinilmusick',
        provider_account_id: '2020202',
        organizations: ['musick-org', 'shared-org'],
        teams: ['core-team'],
        verification_status: 'verified',
      },
    },
  ];
}

test('resolves by alias, canonical username, primary email, display name, account name, immutable ID, and org/team', async () => {
  const entries = makeRichEntries();

  const byAlias = await resolveAccountIdentity({ entries, provider: 'github', identifier: 'audiosamples_dinilmusick', refresh: false });
  assert.equal(byAlias.ok, true);
  assert.equal(byAlias.status, 'resolved');
  assert.equal(byAlias.selected_alias, 'AUDIOSAMPLES_DINILMUSICK');
  assert.equal(byAlias.matched_by, 'alias');

  const byUsername = await resolveAccountIdentity({ entries, provider: 'github', identifier: '@dinilmeditates', refresh: false });
  assert.equal(byUsername.ok, true);
  assert.equal(byUsername.selected_alias, 'AUDIOSAMPLES_DINILMUSICK');
  assert.equal(byUsername.matched_by, 'canonical_username');

  const byUsernameExplicit = await resolveAccountIdentity({ entries, provider: 'github', identifier: 'dinilmusick', identifierType: 'canonical_username', refresh: false });
  assert.equal(byUsernameExplicit.ok, true);
  assert.equal(byUsernameExplicit.selected_alias, 'DINILMUSICK');
  assert.equal(byUsernameExplicit.matched_by, 'canonical_username');

  const byEmail = await resolveAccountIdentity({ entries, provider: 'github', identifier: 'DINIL@EXAMPLE.COM', refresh: false });
  assert.equal(byEmail.ok, true);
  assert.equal(byEmail.selected_alias, 'DINILMUSICK');
  assert.equal(byEmail.matched_by, 'primary_email');

  const byDisplay = await resolveAccountIdentity({ entries, provider: 'github', identifier: 'Dinil Meditates', refresh: false });
  assert.equal(byDisplay.ok, true);
  assert.equal(byDisplay.selected_alias, 'AUDIOSAMPLES_DINILMUSICK');
  assert.equal(byDisplay.matched_by, 'display_name');

  const byImmutableId = await resolveAccountIdentity({ entries, provider: 'github', identifier: '2020202', refresh: false });
  assert.equal(byImmutableId.ok, true);
  assert.equal(byImmutableId.selected_alias, 'DINILMUSICK');
  assert.equal(byImmutableId.matched_by, 'provider_account_id');

  const byOrg = await resolveAccountIdentity({ entries, provider: 'github', identifier: 'meditate-org', refresh: false });
  assert.equal(byOrg.ok, true);
  assert.equal(byOrg.selected_alias, 'AUDIOSAMPLES_DINILMUSICK');
  assert.equal(byOrg.matched_by, 'organization');

  const byTeam = await resolveAccountIdentity({ entries, provider: 'github', identifier: 'core-team', identifierType: 'organization', refresh: false });
  assert.equal(byTeam.ok, true);
  assert.equal(byTeam.selected_alias, 'DINILMUSICK');
  assert.equal(byTeam.matched_by, 'organization');
});

test('deduplicates multiple aliases pointing to the same canonical provider identity', async () => {
  const nowIso = new Date().toISOString();
  const entries = [
    {
      provider: 'github',
      alias: 'PRIMARY',
      token: 'ghp_secret_1111111111111111',
      accountId: '55555',
      enabled: true,
      identity: {
        provider: 'github',
        alias: 'PRIMARY',
        verified: true,
        verified_at: nowIso,
        canonical_username: 'sameuser',
        primary_email: 'same@example.com',
        provider_account_id: '55555',
        verification_status: 'verified',
      },
    },
    {
      provider: 'github',
      alias: 'BACKUP',
      token: 'ghp_secret_2222222222222222',
      accountId: '55555',
      enabled: true,
      identity: {
        provider: 'github',
        alias: 'BACKUP',
        verified: true,
        verified_at: nowIso,
        canonical_username: 'sameuser',
        primary_email: 'same@example.com',
        provider_account_id: '55555',
        verification_status: 'verified',
      },
    },
  ];

  const groups = groupAccountsByCanonicalIdentity(entries);
  assert.equal(groups.length, 1);
  assert.equal(canonicalIdentityKey('github', entries[0].identity), canonicalIdentityKey('github', entries[1].identity));

  const resByUser = await resolveAccountIdentity({ entries, provider: 'github', identifier: '@sameuser', refresh: false });
  assert.equal(resByUser.ok, true);
  assert.equal(resByUser.multiple_matches, false);
  assert.equal(resByUser.deduplicated_identity, true);
  assert.deepEqual(resByUser.matched_aliases, ['BACKUP', 'PRIMARY']);
  assert.equal(resByUser.selected_alias, 'BACKUP');

  // Omitted identifier also resolves deterministically when only 1 canonical identity exists
  const resOmitted = await resolveAccountIdentity({ entries, provider: 'github', identifier: null, refresh: false });
  assert.equal(resOmitted.ok, true);
  assert.equal(resOmitted.deduplicated_identity, true);

  // Explicit alias selection still picks the requested alias
  const resExplicit = await resolveAccountIdentity({ entries, provider: 'github', identifier: 'PRIMARY', refresh: false });
  assert.equal(resExplicit.ok, true);
  assert.equal(resExplicit.selected_alias, 'PRIMARY');
});

test('returns explicit ambiguity when multiple distinct identities match and never silently picks one', async () => {
  const entries = makeRichEntries();
  const res = await resolveAccountIdentity({ entries, provider: 'github', identifier: 'shared-org', refresh: false });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'ambiguous');
  assert.equal(res.failure_reason, 'ambiguous');
  assert.equal(res.multiple_matches, true);
  assert.equal(res.selected_alias, null);
  assert.equal(res.matches.length, 2);
  assert.deepEqual(res.matched_aliases.sort(), ['AUDIOSAMPLES_DINILMUSICK', 'DINILMUSICK']);
});

test('refreshes stale or missing identity via provider adapter and persists to Supabase RPC', async () => {
  const staleTime = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const rpcCalls = [];
  const db = {
    rpc: async (name, params) => {
      rpcCalls.push({ name, params });
      return null;
    },
  };
  const entries = [
    {
      provider: 'github',
      alias: 'AUDIOSAMPLES_DINILMUSICK',
      token: 'ghp_secret_stale_refresh_123456',
      enabled: true,
      verifiedIdentity: '@old_cached_handle',
      verifiedAt: staleTime,
      lastProbeAt: staleTime,
    },
  ];
  assert.equal(isIdentityStale(normalizeAccountIdentity(null, entries[0])), true);

  const fetcher = async (url) => {
    assert.equal(url, 'https://api.github.com/user');
    return Response.json({
      id: 998877,
      login: 'dinilmeditates',
      name: 'Dinil Meditates',
      email: 'meditates@example.com',
    });
  };

  const probeFn = async (entry, f) => {
    const r = await f('https://api.github.com/user');
    const data = await r.json();
    return {
      ok: true,
      provider: entry.provider,
      alias: entry.alias,
      statusCode: 200,
      summary: `Verified @${data.login}`,
      checkedAt: new Date().toISOString(),
      apiReachable: true,
      authVerified: true,
      verifiedIdentity: `@${data.login}`,
      identity: {
        provider: 'github',
        alias: entry.alias,
        verified: true,
        verified_at: new Date().toISOString(),
        canonical_username: data.login,
        display_name: data.name,
        primary_email: data.email,
        provider_account_id: String(data.id),
        verification_status: 'verified',
      },
    };
  };

  const res = await resolveAccountIdentity({
    entries,
    provider: 'github',
    identifier: 'dinilmeditates',
    refresh: true,
    fetcher,
    db,
    actorSubject: 'owner',
    probeFn,
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 'resolved');
  assert.equal(res.refreshed, true);
  assert.equal(res.selected_alias, 'AUDIOSAMPLES_DINILMUSICK');
  assert.equal(res.identity.canonical_username, 'dinilmeditates');
  assert.equal(res.identity.provider_account_id, '998877');
  assert.equal(rpcCalls[0].name, 'atax_mcp_audit_provider_test_v2');
  assert.equal(rpcCalls[0].params.identity_in.canonical_username, 'dinilmeditates');
});

test('distinguishes missing scopes (provider_auth_failed), provider failure (unavailable), stale, and not_found', async () => {
  const entries = [
    {
      provider: 'github',
      alias: 'BROKEN_AUTH',
      token: 'ghp_secret_bad_scope_123456',
      enabled: true,
    },
  ];

  const authFailRes = await resolveAccountIdentity({
    entries,
    provider: 'github',
    identifier: 'BROKEN_AUTH',
    refresh: true,
    probeFn: async (entry) => ({
      ok: false,
      provider: entry.provider,
      alias: entry.alias,
      statusCode: 403,
      summary: 'Resource not accessible by personal access token',
      checkedAt: new Date().toISOString(),
      apiReachable: true,
      authVerified: false,
      verifiedIdentity: null,
    }),
  });
  assert.equal(authFailRes.ok, false);
  assert.equal(authFailRes.status, 'provider_auth_failed');
  assert.equal(authFailRes.identity.verification_status, 'permission_denied');

  const unavailableRes = await resolveAccountIdentity({
    entries,
    provider: 'github',
    identifier: 'BROKEN_AUTH',
    refresh: true,
    probeFn: async (entry) => ({
      ok: false,
      provider: entry.provider,
      alias: entry.alias,
      statusCode: 502,
      summary: 'Upstream provider probe timed out or could not be reached.',
      checkedAt: new Date().toISOString(),
      apiReachable: false,
      authVerified: false,
      verifiedIdentity: null,
    }),
  });
  assert.equal(unavailableRes.ok, false);
  assert.equal(unavailableRes.status, 'unavailable');

  const staleTime = new Date(Date.now() - 10 * 3600 * 1000).toISOString();
  const staleRes = await resolveAccountIdentity({
    entries: [
      {
        provider: 'github',
        alias: 'STALE_ONLY',
        token: 'ghp_secret_stale_123456',
        enabled: true,
        identity: {
          provider: 'github',
          alias: 'STALE_ONLY',
          verified: true,
          verified_at: staleTime,
          canonical_username: 'staleuser',
          verification_status: 'verified',
        },
      },
    ],
    provider: 'github',
    identifier: 'staleuser',
    refresh: false,
    requireFresh: true,
  });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.status, 'stale');
  assert.equal(staleRes.failure_reason, 'stale');

  const notFoundRes = await resolveAccountIdentity({
    entries: makeRichEntries(),
    provider: 'github',
    identifier: 'nonexistent-user',
    refresh: false,
  });
  assert.equal(notFoundRes.ok, false);
  assert.equal(notFoundRes.status, 'not_found');
  assert.equal(notFoundRes.failure_reason, 'not_found');
});

test('preserves secret isolation across all identity, listing, and resolution surfaces', async () => {
  const secretToken = 'ghp_super_secret_do_not_leak_999999';
  const env = {
    MCP_SHARED_SUBJECT: 'owner',
    MCP_SHARED_TOKEN_SHA256: 'digest',
    GH_KEY_DINILMUSICK: secretToken,
    __accountIdentities: {
      'github:DINILMUSICK': {
        provider: 'github',
        alias: 'DINILMUSICK',
        verifiedIdentity: '@dinilmusick',
        canonicalUsername: 'dinilmusick',
        displayName: 'Dinil Musick',
        primaryEmail: 'dinil@example.com',
        verificationStatus: 'verified',
        verifiedAt: new Date().toISOString(),
        lastProbeOk: true,
        lastProbeAt: new Date().toISOString(),
        token: secretToken,
      },
    },
  };

  const listedProviders = await findProviderTool('atax_provider_accounts_list').invoke({}, null, owner, { env });
  const listedAccounts = await findUnified('atax_accounts_list').invoke({ refresh: false }, null, owner, { env });
  const resolved = await findUnified('atax_account_resolve').invoke(
    { provider: 'github', identifier: '@dinilmusick', refresh: false },
    null,
    owner,
    { env }
  );

  const serialized = JSON.stringify({ listedProviders, listedAccounts, resolved });
  assert.ok(!serialized.includes(secretToken));
  assert.equal(listedAccounts.accounts[0].identity.canonical_username, 'dinilmusick');
  assert.equal(listedProviders.identities[0].identity.primary_email, 'dinil@example.com');
  assert.equal(resolved.ok, true);
  assert.equal(resolved.selected_alias, 'DINILMUSICK');
});

test('preserves backward compatibility for sync alias resolution and loadMcpRuntimeConfig', async () => {
  const config = {
    settings: {
      MCP_SHARED_SUBJECT: 'owner',
      MCP_SHARED_SCOPES: 'atax:read atax:write',
      MCP_SHARED_TOKEN_SHA256: 'a'.repeat(64),
    },
    accounts: [
      {
        provider: 'github',
        alias: 'DINILMUSICK',
        token: 'ghp_compat_token_1234567890',
        accountId: '2020202',
        verifiedIdentity: '@dinilmusick',
        canonicalUsername: 'dinilmusick',
        primaryEmail: 'dinil@example.com',
        verificationStatus: 'verified',
        verifiedAt: new Date().toISOString(),
        lastProbeOk: true,
      },
    ],
  };

  const runtimeEnv = await loadMcpRuntimeConfig({}, async () => ({ rpc: async () => config }));
  assert.equal(runtimeEnv.GH_KEY_DINILMUSICK, config.accounts[0].token);
  assert.equal(runtimeEnv.__accountIdentities['github:DINILMUSICK'].canonicalUsername, 'dinilmusick');

  // Sync legacy callers still work
  assert.equal(resolveProviderAccount(runtimeEnv, owner, 'github', 'DINILMUSICK').token, config.accounts[0].token);
  assert.equal(resolveUnifiedCredential(runtimeEnv, owner, 'github', 'DINILMUSICK').canonicalUsername, 'dinilmusick');

  // Async callers can resolve by username, email, or omitted single identity
  const byEmail = await resolveProviderAccountAsync(runtimeEnv, owner, 'github', 'dinil@example.com', { refresh: false });
  assert.equal(byEmail.alias, 'DINILMUSICK');
  assert.equal(byEmail.token, config.accounts[0].token);

  const byUnified = await resolveUnifiedCredentialAsync(runtimeEnv, owner, 'github', '@dinilmusick', { refresh: false });
  assert.equal(byUnified.alias, 'DINILMUSICK');

  // buildUnifiedAccounts includes normalized identity
  const unified = buildUnifiedAccounts(runtimeEnv, owner);
  assert.equal(unified[0].identity.canonical_username, 'dinilmusick');
  assert.equal(unified[0].identity.primary_email, 'dinil@example.com');

  // persistAccountIdentity falls back cleanly to v1 when v2 is unavailable
  const calls = [];
  const fallbackDb = {
    rpc: async (name) => {
      calls.push(name);
      if (name === 'atax_mcp_audit_provider_test_v2' || name === 'atax_mcp_provider_identity_upsert_v1') {
        throw new Error('Could not find the function');
      }
      return null;
    },
  };
  const persisted = await persistAccountIdentity(
    fallbackDb,
    'owner',
    'github',
    'DINILMUSICK',
    { canonical_username: 'dinilmusick', verification_status: 'verified' },
    { ok: true, statusCode: 200 }
  );
  assert.equal(persisted.persisted, true);
  assert.equal(persisted.rpc, 'atax_mcp_audit_provider_test_v1');
  assert.deepEqual(calls, [
    'atax_mcp_audit_provider_test_v2',
    'atax_mcp_provider_identity_upsert_v1',
    'atax_mcp_audit_provider_test_v1',
  ]);
});
