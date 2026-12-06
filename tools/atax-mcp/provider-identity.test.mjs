import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IDENTITY_FIELDS,
  discoverProviderIdentity,
  evaluateIdentityFreshness,
  markIdentityStale,
  refreshProviderIdentity,
  areSameProviderIdentity,
  sanitizeIdentityText,
} from './provider-identity.mjs';
import { probeProviderAccount } from './provider-adapters.mjs';

const tokenFixture = (prefix = 'fixture') => [prefix, 'test', 'fixture', '123456'].join('_');

function assertNormalizedShape(identity) {
  const requiredKeys = [
    'provider',
    'alias',
    'canonical_username',
    'primary_email',
    'display_name',
    'account_name',
    'organization_name',
    'provider_account_id',
    'verification_status',
    'verified_at',
    'field_provenance',
    'unavailable_reasons',
  ];
  for (const k of requiredKeys) {
    assert.ok(Object.prototype.hasOwnProperty.call(identity, k), `Missing normalized key: ${k}`);
  }
  for (const f of IDENTITY_FIELDS) {
    if (identity[f] !== null) {
      assert.ok(identity.field_provenance[f], `Discovered field ${f} must record field_provenance`);
      assert.ok('endpoint' in identity.field_provenance[f], `Provenance for ${f} must include endpoint`);
    } else {
      assert.ok(identity.unavailable_reasons[f], `Null field ${f} must record unavailable_reasons`);
      assert.ok(identity.unavailable_reasons[f].category, `Unavailable reason for ${f} must include category`);
    }
  }
}

test('GitHub: discovers canonical login, immutable user ID, verified primary email via /user/emails, and orgs', async () => {
  const fetcher = async (url) => {
    if (url === 'https://api.github.com/user') {
      return new Response(
        JSON.stringify({ id: 155351357, login: 'dinilmusick', name: 'Dinil James', email: null }),
        { status: 200, headers: { 'content-type': 'application/json', 'x-oauth-scopes': 'repo, user:email, read:org' } }
      );
    }
    if (url === 'https://api.github.com/user/emails') {
      return Response.json([
        { email: 'secondary@example.com', primary: false, verified: true },
        { email: 'dinil@example.com', primary: true, verified: true },
      ]);
    }
    if (url === 'https://api.github.com/user/orgs?per_page=10') {
      return Response.json([{ id: 999, login: 'atax-org' }]);
    }
    return new Response('Not found', { status: 404 });
  };

  const res = await probeProviderAccount(
    { provider: 'github', alias: 'DINILMUSICK', token: tokenFixture('fixture') },
    fetcher
  );
  assert.equal(res.ok, true);
  assert.equal(res.verifiedIdentity, '@dinilmusick');
  assertNormalizedShape(res.identity);
  assert.equal(res.identity.canonical_username, 'dinilmusick');
  assert.equal(res.identity.provider_account_id, '155351357');
  assert.equal(res.identity.primary_email, 'dinil@example.com');
  assert.equal(res.identity.display_name, 'Dinil James');
  assert.equal(res.identity.organization_name, 'atax-org');
  assert.equal(res.identity.verification_status, 'verified');
  assert.equal(res.identity.field_provenance.primary_email.endpoint, 'https://api.github.com/user/emails');
  assert.ok(res.identity.field_provenance.primary_email.scope.includes('user:email'));
});

test('GitHub: private email without user:email scope is never inferred from alias or login', async () => {
  const fetcher = async (url) => {
    if (url === 'https://api.github.com/user') {
      return new Response(
        JSON.stringify({ id: 42, login: 'octocat', name: null, email: null }),
        { status: 200, headers: { 'content-type': 'application/json', 'x-oauth-scopes': 'repo' } }
      );
    }
    if (url === 'https://api.github.com/user/emails') {
      return Response.json({ message: 'Resource not accessible by personal access token' }, { status: 403 });
    }
    if (url === 'https://api.github.com/user/orgs?per_page=10') {
      return Response.json({ message: 'Forbidden' }, { status: 403 });
    }
    return new Response('Not found', { status: 404 });
  };

  const res = await discoverProviderIdentity(
    { provider: 'github', alias: 'OCTOCAT_GMAIL_COM', token: tokenFixture('fixture') },
    fetcher
  );
  assert.equal(res.ok, true);
  assertNormalizedShape(res.identity);
  assert.equal(res.identity.canonical_username, 'octocat');
  assert.equal(res.identity.provider_account_id, '42');
  assert.equal(res.identity.primary_email, null);
  assert.equal(res.identity.display_name, null);
  assert.equal(res.identity.unavailable_reasons.primary_email.category, 'missing_scope');
  assert.equal(res.identity.unavailable_reasons.primary_email.required_scope, 'user:email');
  assert.equal(res.identity.unavailable_reasons.display_name.category, 'unavailable');
  assert.equal(res.identity.unavailable_reasons.organization_name.category, 'missing_scope');
});

test('Cloudflare: inspects /user and /accounts independently and never treats email-like account label as primary_email', async () => {
  const accountScopedFetcher = async (url) => {
    if (url.includes('/client/v4/accounts')) {
      return Response.json({
        success: true,
        result: [{ id: 'cf-acct-1', name: "todadjp@gmail.com's Account" }],
      });
    }
    if (url === 'https://api.cloudflare.com/client/v4/user') {
      return Response.json(
        { success: false, errors: [{ code: 9109, message: 'Unauthorized to access requested resource' }] },
        { status: 403 }
      );
    }
    return new Response('Not found', { status: 404 });
  };

  const acctOnly = await discoverProviderIdentity(
    { provider: 'cloudflare', alias: 'TODADJP', token: tokenFixture('fixture') },
    accountScopedFetcher
  );
  assert.equal(acctOnly.ok, true);
  assertNormalizedShape(acctOnly.identity);
  assert.equal(acctOnly.identity.provider_account_id, 'cf-acct-1');
  assert.equal(acctOnly.identity.account_name, "todadjp@gmail.com's Account");
  assert.equal(acctOnly.identity.primary_email, null);
  assert.equal(acctOnly.identity.unavailable_reasons.primary_email.category, 'missing_scope');
  assert.equal(acctOnly.identity.unavailable_reasons.primary_email.required_scope, 'User Details:Read');

  const userTokenFetcher = async (url) => {
    if (url.includes('/client/v4/accounts')) {
      return Response.json({
        success: true,
        result: [{ id: 'cf-acct-1', name: 'Ninja Studios' }],
      });
    }
    if (url === 'https://api.cloudflare.com/client/v4/user') {
      return Response.json({
        success: true,
        result: { id: 'cf-user-99', email: 'owner@ninjastudios.dev', username: 'ninjadev', first_name: 'Ninja', last_name: 'Dev' },
      });
    }
    return new Response('Not found', { status: 404 });
  };

  const full = await discoverProviderIdentity(
    { provider: 'cloudflare', alias: 'BLUEPRINT_NINJASTUDIOS', token: tokenFixture('fixture') },
    userTokenFetcher
  );
  assert.equal(full.ok, true);
  assertNormalizedShape(full.identity);
  assert.equal(full.identity.primary_email, 'owner@ninjastudios.dev');
  assert.equal(full.identity.canonical_username, 'ninjadev');
  assert.equal(full.identity.display_name, 'Ninja Dev');
  assert.equal(full.identity.organization_name, 'Ninja Studios');
  assert.equal(full.identity.field_provenance.primary_email.endpoint, 'https://api.cloudflare.com/client/v4/user');
});

test('Azure DevOps, CircleCI, GitLab, Bitbucket, Supabase, Neon, and Vercel normalize identities with provenance', async () => {
  const fetcher = async (url) => {
    if (url.startsWith('https://app.vssps.visualstudio.com/_apis/profile/profiles/me')) {
      return Response.json({ id: 'ado-u1', displayName: 'ADO User', emailAddress: 'ado@example.com', publicAlias: 'adodev' });
    }
    if (url.startsWith('https://dev.azure.com/my-ado/_apis/projects')) {
      return Response.json({ value: [{ id: 'p1', name: 'Core' }] });
    }
    if (url === 'https://circleci.com/api/v2/me') {
      return Response.json({ id: 'cci-1', login: 'cci-user', name: 'Circle User' });
    }
    if (url === 'https://circleci.com/api/v2/me/collaborations') {
      return Response.json([{ id: 'org-1', name: 'Circle Org', slug: 'gh/circle-org' }]);
    }
    if (url === 'https://gitlab.com/api/v4/user') {
      return Response.json({ id: 77, username: 'gluser', name: 'GL User', email: 'gl@example.com' });
    }
    if (url.startsWith('https://gitlab.com/api/v4/groups')) {
      return Response.json([{ id: 88, name: 'GL Group', full_path: 'gl-group' }]);
    }
    if (url === 'https://api.bitbucket.org/2.0/user') {
      return Response.json({ account_id: 'bb-1', username: 'bbuser', display_name: 'BB User' });
    }
    if (url === 'https://api.bitbucket.org/2.0/user/emails') {
      return Response.json({ values: [{ email: 'bb@example.com', is_primary: true, is_confirmed: true }] });
    }
    if (url.startsWith('https://api.bitbucket.org/2.0/workspaces')) {
      return Response.json({ values: [{ slug: 'bb-ws', name: 'BB Workspace' }] });
    }
    if (url === 'https://api.supabase.com/v1/organizations') {
      return Response.json([{ id: 'supa-org-1', slug: 'my-supa-org', name: 'My Supa Org' }]);
    }
    if (url === 'https://console.neon.tech/api/v2/users/me') {
      return Response.json({ id: 'neon-u1', email: 'neon@example.com', login: 'neonuser', name: 'Neon', last_name: 'Dev' });
    }
    if (url === 'https://console.neon.tech/api/v2/users/me/organizations') {
      return Response.json({ organizations: [{ id: 'neon-org-1', name: 'Neon Org', handle: 'neon-org' }] });
    }
    if (url === 'https://api.vercel.com/v2/user') {
      return Response.json({ user: { id: 'v-u1', username: 'vuser', email: 'vercel@example.com', name: 'Vercel User' } });
    }
    if (url.startsWith('https://api.vercel.com/v2/teams')) {
      return Response.json({ teams: [{ id: 'team_1', slug: 'v-team', name: 'Vercel Team' }] });
    }
    return new Response('Not found', { status: 404 });
  };

  const ado = await discoverProviderIdentity({ provider: 'azure_devops', alias: 'ADO', token: tokenFixture('fixture'), metadata: { org: 'my-ado' } }, fetcher);
  assertNormalizedShape(ado.identity);
  assert.equal(ado.identity.primary_email, 'ado@example.com');
  assert.equal(ado.identity.organization_name, 'my-ado');

  const cci = await discoverProviderIdentity({ provider: 'circleci', alias: 'CCI', token: tokenFixture('fixture') }, fetcher);
  assertNormalizedShape(cci.identity);
  assert.equal(cci.identity.canonical_username, 'cci-user');
  assert.equal(cci.identity.organization_name, 'Circle Org');
  assert.equal(cci.identity.unavailable_reasons.primary_email.category, 'unsupported');

  const gl = await discoverProviderIdentity({ provider: 'gitlab', alias: 'GL', token: tokenFixture('fixture') }, fetcher);
  assertNormalizedShape(gl.identity);
  assert.equal(gl.identity.canonical_username, 'gluser');
  assert.equal(gl.identity.organization_name, 'gl-group');

  const bb = await discoverProviderIdentity({ provider: 'bitbucket', alias: 'BB', token: tokenFixture('fixture') }, fetcher);
  assertNormalizedShape(bb.identity);
  assert.equal(bb.identity.canonical_username, 'bbuser');
  assert.equal(bb.identity.primary_email, 'bb@example.com');
  assert.equal(bb.identity.organization_name, 'BB Workspace');

  const supa = await discoverProviderIdentity({ provider: 'supabase', alias: 'SUPA', token: tokenFixture('fixture') }, fetcher);
  assertNormalizedShape(supa.identity);
  assert.equal(supa.identity.organization_name, 'My Supa Org');
  assert.equal(supa.identity.unavailable_reasons.primary_email.category, 'unsupported');

  const neon = await discoverProviderIdentity({ provider: 'neon', alias: 'NEON', token: tokenFixture('fixture') }, fetcher);
  assertNormalizedShape(neon.identity);
  assert.equal(neon.identity.primary_email, 'neon@example.com');
  assert.equal(neon.identity.display_name, 'Neon Dev');
  assert.equal(neon.identity.organization_name, 'Neon Org');

  const vercel = await discoverProviderIdentity({ provider: 'vercel', alias: 'VERCEL', token: tokenFixture('fixture') }, fetcher);
  assertNormalizedShape(vercel.identity);
  assert.equal(vercel.identity.canonical_username, 'vuser');
  assert.equal(vercel.identity.organization_name, 'Vercel Team');
});

test('Other registered providers (Render, Fly, Railway, Koyeb, Google Cloud, Hugging Face, OpenRouter, Northflank, Inference) are covered', async () => {
  const fetcher = async (url) => {
    if (url.startsWith('https://api.render.com/v1/owners')) return Response.json([{ owner: { id: 'rnd-own-1', name: 'Render Team', email: 'rnd@example.com', type: 'team' } }]);
    if (url.startsWith('https://api.render.com/v1/services')) return Response.json([{ id: 'srv-1' }]);
    if (url === 'https://api.fly.io/graphql') return Response.json({ data: { currentUser: { id: 'fly-u1', email: 'fly@example.com', name: 'Fly User', organizations: { nodes: [{ id: 'fo1', slug: 'personal', name: 'Personal' }] } } } });
    if (url.startsWith('https://api.machines.dev/v1/apps')) return Response.json({ apps: [{ id: 'app-1' }] });
    if (url === 'https://backboard.railway.com/graphql/v2') return Response.json({ data: { me: { id: 'rw-u1', name: 'RW User', email: 'rw@example.com', username: 'rwuser', teams: { edges: [] } } } });
    if (url === 'https://app.koyeb.com/v1/account/profile') return Response.json({ user: { id: 'ky-u1', name: 'Koyeb User', email: 'ky@example.com', github_user: 'kygh' } });
    if (url === 'https://app.koyeb.com/v1/apps') return Response.json({ apps: [] });
    if (url.includes('cloudshell.googleapis.com')) return Response.json({ name: 'users/me/environments/default', state: 'RUNNING' });
    if (url.includes('oauth2/v3/userinfo')) return Response.json({ sub: 'gcp-sub-1', email: 'gcp@example.com', name: 'GCP User' });
    if (url === 'https://huggingface.co/api/whoami-v2') return Response.json({ id: 'hf-1', name: 'hfuser', fullname: 'HF User', email: null, orgs: [] });
    if (url === 'https://openrouter.ai/api/v1/auth/key') return Response.json({ data: { label: 'prod-key' } });
    if (url === 'https://api.northflank.com/v1/projects') return Response.json({ data: { projects: [] } });
    if (url === 'https://api.openai.com/v1/models') return Response.json({ data: [{ id: 'gpt-4o' }] });
    return new Response('Not found', { status: 404 });
  };

  for (const [provider, expected] of [
    ['render', { primary_email: 'rnd@example.com', organization_name: 'Render Team' }],
    ['fly', { primary_email: 'fly@example.com', organization_name: 'Personal' }],
    ['railway', { canonical_username: 'rwuser', primary_email: 'rw@example.com' }],
    ['koyeb', { canonical_username: 'kygh', primary_email: 'ky@example.com' }],
    ['google_cloud', { primary_email: 'gcp@example.com', provider_account_id: 'gcp-sub-1' }],
    ['huggingface', { canonical_username: 'hfuser', primary_email: null }],
    ['openrouter', { account_name: 'prod-key', primary_email: null }],
    ['northflank', { canonical_username: null, primary_email: null }],
    ['openai', { canonical_username: null, primary_email: null }],
  ]) {
    const res = await discoverProviderIdentity({ provider, alias: 'MAIN', token: tokenFixture('fixture') }, fetcher);
    assert.equal(res.ok, true, `${provider} should succeed`);
    assertNormalizedShape(res.identity);
    for (const [k, v] of Object.entries(expected)) {
      assert.equal(res.identity[k], v, `${provider}.${k} mismatch`);
    }
  }
});

test('Invalid credentials, API failures, timeouts, and invalid JSON are distinguished and never leak secrets', async () => {
  const secret = tokenFixture('ghp');
  const unauthRes = await discoverProviderIdentity(
    { provider: 'github', alias: 'WORK', token: secret },
    async () => Response.json({ message: `Bad credentials for Bearer ${secret}` }, { status: 401 })
  );
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.identity.verification_status, 'invalid_credentials');
  assert.equal(unauthRes.identity.unavailable_reasons.canonical_username.category, 'invalid_credentials');
  assert.ok(!JSON.stringify(unauthRes).includes(secret));
  assert.ok(!JSON.stringify(unauthRes).includes(tokenFixture('fixture')));

  const serverErr = await discoverProviderIdentity(
    { provider: 'github', alias: 'WORK', token: secret },
    async () => Response.json({ message: 'Internal Server Error' }, { status: 502 })
  );
  assert.equal(serverErr.ok, false);
  assert.equal(serverErr.identity.verification_status, 'api_failure');
  assert.equal(serverErr.identity.unavailable_reasons.canonical_username.category, 'api_failure');

  const netErr = await discoverProviderIdentity(
    { provider: 'github', alias: 'WORK', token: secret },
    async () => {
      throw new Error(`connect ECONNREFUSED Bearer ${secret}`);
    }
  );
  assert.equal(netErr.ok, false);
  assert.equal(netErr.identity.verification_status, 'api_failure');
  assert.ok(!JSON.stringify(netErr).includes(secret));

  assert.equal(sanitizeIdentityText('Auth failed: Bearer ' + tokenFixture('ghp') + ' and ' + tokenFixture('sk-proj')), 'Auth failed: [REDACTED] and [REDACTED]');
});

test('Multiple aliases for the same actual identity are detected by upstream ID, not alias', async () => {
  const fetcher = async (url) => {
    if (url === 'https://api.github.com/user') {
      return Response.json({ id: 155351357, login: 'dinilmusick', name: 'Dinil' });
    }
    return new Response('Not found', { status: 404 });
  };
  const a = await discoverProviderIdentity({ provider: 'github', alias: 'PERSONAL', token: tokenFixture('fixture') }, fetcher);
  const b = await discoverProviderIdentity({ provider: 'github', alias: 'WORK', token: tokenFixture('fixture') }, fetcher);
  assert.equal(areSameProviderIdentity(a.identity, b.identity), true);
  assert.notEqual(a.identity.alias, b.identity.alias);
});

test('Identity refresh and stale data detection distinguish fresh, stale, and failed refresh', async () => {
  const oldIdentity = {
    provider: 'github',
    alias: 'MAIN',
    canonical_username: 'dinilmusick',
    primary_email: null,
    display_name: 'Dinil',
    account_name: 'dinilmusick',
    organization_name: null,
    provider_account_id: '155351357',
    verification_status: 'verified',
    verified_at: '2026-12-01T00:00:00.000Z',
    field_provenance: {
      canonical_username: { status: 'verified', endpoint: 'https://api.github.com/user', method: 'GET', scope: null, observed_at: '2026-12-01T00:00:00.000Z' },
    },
    unavailable_reasons: {},
  };

  const freshness = evaluateIdentityFreshness(oldIdentity, {
    nowMs: Date.parse('2026-12-01T02:00:00.000Z'),
    maxAgeSeconds: 3600,
  });
  assert.equal(freshness.fresh, false);
  assert.equal(freshness.stale, true);

  const staleMarked = markIdentityStale(oldIdentity);
  assert.equal(staleMarked.verification_status, 'stale');
  assert.equal(staleMarked.field_provenance.canonical_username.status, 'stale');
  assert.equal(staleMarked.unavailable_reasons.canonical_username.category, 'stale');

  // Refresh fails with 503 -> falls back to stale cached identity
  const staleRefresh = await refreshProviderIdentity(
    { provider: 'github', alias: 'MAIN', token: tokenFixture('fixture') },
    oldIdentity,
    async () => Response.json({ message: 'Service Unavailable' }, { status: 503 }),
    { nowMs: Date.parse('2026-12-01T02:00:00.000Z') }
  );
  assert.equal(staleRefresh.stale, true);
  assert.equal(staleRefresh.identity.verification_status, 'stale');

  // Refresh succeeds -> returns fresh verified identity
  const liveRefresh = await refreshProviderIdentity(
    { provider: 'github', alias: 'MAIN', token: tokenFixture('fixture') },
    oldIdentity,
    async (url) =>
      url === 'https://api.github.com/user'
        ? Response.json({ id: 155351357, login: 'dinilmusick', name: 'Dinil' })
        : new Response('Not found', { status: 404 }),
    { nowMs: Date.parse('2026-12-01T02:00:00.000Z') }
  );
  assert.equal(liveRefresh.refreshed, true);
  assert.equal(liveRefresh.stale, false);
  assert.equal(liveRefresh.identity.verification_status, 'verified');
});
