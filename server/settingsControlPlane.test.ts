import test from 'node:test';
// Credential-like values in this file are inert deterministic test fixtures.
import assert from 'node:assert/strict';
import {
  createSettingsControlPlane,
  parseCookies,
} from './settingsControlPlane.ts';

type FakeState = {
  passkeyConfigured: boolean;
  validPasskey: string;
  sessionValid: boolean;
  revoked: boolean;
  createdSessionHash: string | null;
  providerCalls: Array<{name:string;params:Record<string,unknown>}>;
};

function makeFixture() {
  const state: FakeState = {
    passkeyConfigured: true,
    validPasskey: 'right-passphrase',
    sessionValid: false,
    revoked: false,
    createdSessionHash: null,
    providerCalls: [],
  };

  const ledgerFactory = async () => ({
    ping: async () => true,
    rpc: async (name: string, params: Record<string,unknown> = {}) => {
      state.providerCalls.push({name,params});
      if (name === 'atax_mcp_instance_auth_status_v1') {
        return {passkeyConfigured: state.passkeyConfigured};
      }
      if (name === 'atax_mcp_verify_instance_passkey_v1') {
        return params.passkey_in === state.validPasskey
          ? {ok:true,reason:null}
          : {ok:false,reason:'invalid'};
      }
      if (name === 'atax_mcp_create_instance_session_v1') {
        state.createdSessionHash = String(params.session_hash_in);
        state.sessionValid = true;
        return null;
      }
      if (name === 'atax_mcp_validate_instance_session_v1') {
        return state.sessionValid && !state.revoked;
      }
      if (name === 'atax_mcp_revoke_instance_session_v1') {
        state.revoked = true;
        state.sessionValid = false;
        return null;
      }
      if (name === 'atax_mcp_instance_owner_subject_v1') return 'canonical-owner';
      if (name === 'atax_mcp_provider_summary_v1') {
        return [{
          id:'a1',
          provider:'github',
          alias:'PRIMARY',
          accountId:'dinilmusick',
          enabled:true,
          createdAt:'2026-11-25T00:00:00Z',
          updatedAt:'2026-11-25T00:00:00Z',
        }];
      }
      if (name === 'atax_mcp_upsert_provider_v1') return '11111111-1111-4111-8111-111111111111';
      return null;
    },
  });

  const vaultFactory = () => ({
    listAccounts: async () => [{
      id:'a1',provider:'github' as const,alias:'PRIMARY',accountId:'dinilmusick',
      enabled:true,createdAt:'2026-11-25T00:00:00Z',updatedAt:'2026-11-25T00:00:00Z'
    }],
    upsertSecret: async (input: {provider:string;alias:string;credential:string;accountId?:string|null;enabled?:boolean}) => {
      state.providerCalls.push({name:'vault.upsertSecret',params:input as unknown as Record<string,unknown>});
      return {id:'a1',provider:String(input.provider) as 'github'|'cloudflare'|'neon'|'vercel'|'supabase',alias:String(input.alias),
        accountId:input.accountId ? String(input.accountId) : null,enabled:true};
    },
    setAccountEnabled: async (...args: unknown[]) => {
      state.providerCalls.push({name:'vault.setAccountEnabled',params:{args:args as unknown as Record<string,unknown>}});
    },
    deleteAccount: async (...args: unknown[]) => {
      state.providerCalls.push({name:'vault.deleteAccount',params:{args:args as unknown as Record<string,unknown>}});
    },
    testAccountConnection: async (...args: unknown[]) => {
      state.providerCalls.push({name:'vault.testAccountConnection',params:{args:args as unknown as Record<string,unknown>}});
      return {ok:true,provider:'github' as const,alias:'PRIMARY',statusCode:200,
        summary:'Verified GitHub account @dinilmusick',checkedAt:'2026-11-25T00:00:00Z'};
    },
  });

  const env = {
    ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test_key_0123456789abcdef',
  };
  const controller = createSettingsControlPlane(env, fetch, ledgerFactory, vaultFactory);
  return {controller,state};
}

function req(url:string, init:RequestInit={}) {
  return new Request(url, init);
}

test('status is structured, backend-owned, and never exposes legacy env requirements', async () => {
  const {controller} = makeFixture();
  const result = await controller.status(req('https://atax.example/api/settings/status'));
  assert.equal(result.httpStatus,200);
  assert.deepEqual(result.status.backend,{configured:true,reachable:true,hostLabel:'vcaerawuwffziufvpbvw.supabase.co'});
  assert.deepEqual(result.status.authentication,{required:true,authenticated:false});
  assert.deepEqual(result.status.providers,{github:true,cloudflare:true,neon:true,vercel:true,supabase:true});
  assert.equal(JSON.stringify(result).includes('ATAX_SUPABASE_SECRET_KEY'),false);
  assert.equal(JSON.stringify(result).includes('operatorClaimed'),false);
});

test('valid passkey creates durable opaque cookie session; plaintext passkey never enters response', async () => {
  const {controller,state} = makeFixture();
  const result=await controller.unlock(
    req('https://atax.example/api/settings/auth/unlock',{method:'POST',headers:{origin:'https://atax.example'}}),
    'right-passphrase'
  );
  assert.equal(result.status,200);
  assert.deepEqual(result.body.ok,true);
  assert.equal(JSON.stringify(result.body).includes('right-passphrase'),false);
  const cookie=result.headers.get('set-cookie');
  assert.ok(cookie);
  const parsed=parseCookies(new Headers({cookie:cookie!.split(';')[0]}));
  assert.match(parsed.atax_settings_session,/^[0-9a-f]{64}$/);
  assert.equal(state.createdSessionHash?.length,64);
  assert.notEqual(state.createdSessionHash,parsed.atax_settings_session);
  assert.match(cookie!,/HttpOnly/);
  assert.match(cookie!,/Secure/);
  assert.match(cookie!,/SameSite=None/);
  assert.match(cookie!,/Partitioned/);
});

test('proxy x-forwarded-host and x-forwarded-proto allow same-origin unlock and emit partitioned iframe cookie', async () => {
  const {controller} = makeFixture();
  const result = await controller.unlock(
    req('http://127.0.0.1:3000/api/settings/auth/unlock', {
      method: 'POST',
      headers: {
        origin: 'https://preview-123.aistudio.usercontent.goog',
        'x-forwarded-host': 'preview-123.aistudio.usercontent.goog',
        'x-forwarded-proto': 'https',
      },
    }),
    'right-passphrase'
  );
  assert.equal(result.status, 200);
  const cookie = result.headers.get('set-cookie');
  assert.ok(cookie);
  assert.match(cookie!, /Secure/);
  assert.match(cookie!, /SameSite=None/);
  assert.match(cookie!, /Partitioned/);
});

test('wrong passkey is rejected and never issues a session', async () => {
  const {controller,state}=makeFixture();
  const result=await controller.unlock(
    req('https://atax.example/api/settings/auth/unlock',{method:'POST',headers:{origin:'https://atax.example'}}),
    'wrong-passkey-123'
  );
  assert.equal(result.status,401);
  assert.equal(result.headers.get('set-cookie'),null);
  assert.equal(state.createdSessionHash,null);
});

test('expired or revoked session is denied; logout revokes it server-side', async () => {
  const {controller,state}=makeFixture();
  const unlock=await controller.unlock(req('https://atax.example/api/settings/auth/unlock',{method:'POST'}),'right-passphrase');
  const cookie=unlock.headers.get('set-cookie')!.split(';')[0];
  const list=await controller.listProviders(req('https://atax.example/api/settings/providers',{headers:{cookie}}));
  assert.equal(list.status,200);
  state.sessionValid=false;
  const denied=await controller.listProviders(req('https://atax.example/api/settings/providers',{headers:{cookie}}));
  assert.equal(denied.status,401);
  state.sessionValid=true;
  state.revoked=false;
  const logout=await controller.logout(req('https://atax.example/api/settings/auth/logout',{method:'POST',headers:{cookie,origin:'https://atax.example'}}));
  assert.equal(logout.status,200);
  assert.equal(state.revoked,true);
  const revoked=await controller.listProviders(req('https://atax.example/api/settings/providers',{headers:{cookie}}));
  assert.equal(revoked.status,401);
});

test('cross-origin mutation is rejected before credential persistence', async () => {
  const {controller,state}=makeFixture();
  const result=await controller.upsertProvider(
    req('https://atax.example/api/settings/providers',{method:'POST',headers:{origin:'https://evil.example'}}),
    {provider:'github',alias:'WORK',credential:'synthetic-github-credential-value',accountId:'org'}
  );
  assert.equal(result.status,403);
  assert.equal(state.providerCalls.some(x=>x.name==='vault.upsertSecret'),false);
});

test('provider mutations never accept a browser owner subject', async () => {
  const {controller,state}=makeFixture();
  const unlock=await controller.unlock(req('https://atax.example/api/settings/auth/unlock',{method:'POST'}),'right-passphrase');
  const cookie=unlock.headers.get('set-cookie')!.split(';')[0];
  const result=await controller.upsertProvider(
    req('https://atax.example/api/settings/providers',{method:'POST',headers:{origin:'https://atax.example',cookie}}),
    {provider:'github',alias:'WORK',credential:'synthetic-github-credential-value',accountId:'org',ownerSubject:'attacker',actorSubject:'attacker'}
  );
  assert.equal(result.status,201);
  const call=state.providerCalls.find(x=>x.name==='vault.upsertSecret');
  assert.ok(call);
  assert.equal(call.params.ownerSubject,undefined);
  assert.equal(call.params.actorSubject,undefined);
});

test('same control plane exposes GitHub, Cloudflare, Neon, Vercel, and Supabase as operational providers', async () => {
  const {controller}=makeFixture();
  assert.deepEqual((await controller.status(req('https://atax.example/api/settings/status'))).status.providers,
    {github:true,cloudflare:true,neon:true,vercel:true,supabase:true});
});

test('backend availability is reported as 503 rather than authentication required', async () => {
  const controller = createSettingsControlPlane(
    {
      ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
      ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test_key_0123456789abcdef',
    },
    fetch,
    async () => { throw new Error('connection refused'); },
  );
  const status = await controller.status(req('https://atax.example/api/settings/status'));
  assert.equal(status.httpStatus,503);
  assert.deepEqual(status.status.backend,{configured:true,reachable:false,hostLabel:'vcaerawuwffziufvpbvw.supabase.co'});
  const providers = await controller.listProviders(req('https://atax.example/api/settings/providers'));
  assert.equal(providers.status,503);
  assert.equal((providers.body as {error?:string}).error,'Supabase backend unavailable.');
});

test('Phase1 regression: testProvider resolves DB owner subject from session and passes it to testAccountConnection', async () => {
  const {controller, state} = makeFixture();
  // Unauthenticated test request -> 401
  const unauth = await controller.testProvider(
    req('https://atax.example/api/settings/providers/github/PRIMARY/test', {method:'POST'}),
    'github',
    'PRIMARY'
  );
  assert.equal(unauth.status, 401);

  // Valid unlocked session -> resolves 'canonical-owner' and passes it (not undefined)
  const unlock = await controller.unlock(
    req('https://atax.example/api/settings/auth/unlock', {method:'POST'}),
    'right-passphrase'
  );
  const cookie = unlock.headers.get('set-cookie')!.split(';')[0];
  const okRes = await controller.testProvider(
    req('https://atax.example/api/settings/providers/github/PRIMARY/test', {method:'POST', headers:{cookie}}),
    'github',
    'PRIMARY'
  );
  assert.equal(okRes.status, 200);
  const testCall = state.providerCalls.find(c => c.name === 'vault.testAccountConnection');
  assert.ok(testCall, 'vault.testAccountConnection must be called');
  assert.deepEqual(testCall.params.args, ['canonical-owner', 'github', 'PRIMARY']);
});

test('unified catalog is readable without secret leakage; overview, routing, and backups enforce auth + CSRF', async () => {
  const env = {
    ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test_key_0123456789abcdef',
  };
  const state = { sessionValid: true };
  const ledgerFactory = async () => ({
    ping: async () => true,
    rpc: async (name: string, params: Record<string, unknown> = {}) => {
      if (name === 'atax_mcp_instance_auth_status_v1') return { passkeyConfigured: true };
      if (name === 'atax_mcp_verify_instance_passkey_v1') return { ok: params.passkey_in === 'right-passphrase' };
      if (name === 'atax_mcp_create_instance_session_v1') return null;
      if (name === 'atax_mcp_validate_instance_session_v1') return state.sessionValid;
      if (name === 'atax_mcp_instance_owner_subject_v1') return 'canonical-owner';
      return null;
    },
  });
  const vaultFactory = () => ({
    listAccounts: async () => [],
    upsertSecret: async () => ({ id: '1', provider: 'gitlab' as const, alias: 'MAIN', accountId: null, enabled: true }),
    setAccountEnabled: async () => {},
    deleteAccount: async () => {},
    testAccountConnection: async () => ({ ok: true, provider: 'gitlab' as const, alias: 'MAIN', statusCode: 200, summary: 'ok', checkedAt: '2026-11-29T00:00:00Z' }),
    getCapabilityOverview: async () => ({ ownerSubject: 'canonical-owner', accounts: [], canonicalIdentities: [], checkedAt: '2026-11-29T00:00:00Z' }),
    evaluateRouting: async (_o: string | undefined, body: { kind?: string }) => ({
      router: body.kind || 'ci_cd',
      tier: 'B_EXTERNAL_CI',
      execution_mode: 'external_ci',
      selected: null,
      candidates: [],
      fmrl_used: false,
      reason: 'stub',
      evaluatedAt: '2026-11-29T00:00:00Z',
    }),
    listBackupPolicies: async () => [{ id: '11111111-1111-4111-8111-111111111111', name: 'Mirror' }],
    upsertBackupPolicy: async () => '11111111-1111-4111-8111-111111111111',
  });

  const ctrl = createSettingsControlPlane(env, fetch, ledgerFactory, vaultFactory);

  // Catalog is public and exposes 24 providers without credentials
  const catalog = ctrl.catalog();
  assert.equal(catalog.status, 200);
  const manifests = catalog.body.manifests as Record<string, unknown>;
  assert.ok(Array.isArray(catalog.body.providerIds) && catalog.body.providerIds.length >= 24);
  assert.ok(manifests && typeof manifests === 'object' && Object.keys(manifests).length >= 24);
  assert.ok(Array.isArray(catalog.body.capabilities) && catalog.body.capabilities.includes('ci_cd'));

  // Locked session gets 401 on overview/routing/backups
  state.sessionValid = false;
  assert.equal((await ctrl.capabilityOverview(req('https://atax.example/api/settings/capabilities/overview'))).status, 401);
  assert.equal((await ctrl.listBackups(req('https://atax.example/api/settings/backups'))).status, 401);

  // Cross-origin CSRF blocked even with cookie
  assert.equal(
    (await ctrl.evaluateRouting(req('https://atax.example/api/settings/routing/evaluate', { method: 'POST', headers: { origin: 'https://evil.example' } }), {})).status,
    403
  );

  // Unlocked same-origin succeeds
  state.sessionValid = true;
  const unlock = await ctrl.unlock(req('https://atax.example/api/settings/auth/unlock', { method: 'POST', headers: { origin: 'https://atax.example' } }), 'right-passphrase');
  const cookie = unlock.headers.get('set-cookie')!.split(';')[0];

  const ov = await ctrl.capabilityOverview(req('https://atax.example/api/settings/capabilities/overview', { headers: { cookie } }));
  assert.equal(ov.status, 200);
  assert.equal(ov.body.ownerSubject, 'canonical-owner');

  const route = await ctrl.evaluateRouting(req('https://atax.example/api/settings/routing/evaluate', { method: 'POST', headers: { origin: 'https://atax.example', cookie } }), { kind: 'ci_cd' });
  assert.equal(route.status, 200);
  assert.equal((route.body as { tier?: string }).tier, 'B_EXTERNAL_CI');

  const backups = await ctrl.listBackups(req('https://atax.example/api/settings/backups', { headers: { cookie } }));
  assert.equal(backups.status, 200);
  assert.equal((backups.body.policies as Array<unknown>).length, 1);
});

test('provider identity resolution and account-fetch endpoints enforce auth/CSRF and map status codes cleanly', async () => {
  const { dispatchSettingsRequest } = await import('./settingsControlPlane.ts');
  const env = {
    ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test_key_0123456789abcdef',
  };
  const ledgerFactory = async () => ({
    ping: async () => true,
    rpc: async (name: string, params: Record<string, unknown> = {}) => {
      if (name === 'atax_mcp_instance_auth_status_v1') return { passkeyConfigured: true };
      if (name === 'atax_mcp_verify_instance_passkey_v1') return { ok: params.passkey_in === 'right-passphrase' };
      if (name === 'atax_mcp_create_instance_session_v1') return null;
      if (name === 'atax_mcp_validate_instance_session_v1') return true;
      if (name === 'atax_mcp_instance_owner_subject_v1') return 'canonical-owner';
      return null;
    },
  });
  const vaultFactory = () => ({
    listAccounts: async () => [],
    upsertSecret: async () => ({ id: '1', provider: 'github', alias: 'PRIMARY', accountId: null, enabled: true }),
    setAccountEnabled: async () => {},
    deleteAccount: async () => {},
    testAccountConnection: async () => ({ ok: true, provider: 'github', alias: 'PRIMARY', statusCode: 200, summary: 'ok', checkedAt: '2026-12-06T00:00:00Z' }),
    resolveAccount: async (_owner: string | undefined, input: { provider: string; identifier?: string | null }) => {
      if (input.identifier === '@dinilmeditates') {
        return {
          ok: true,
          status: 'resolved' as const,
          provider: 'github',
          selected_alias: 'AUDIOSAMPLES_DINILMUSICK',
          matched_by: 'canonical_username',
          refreshed: false,
          multiple_matches: false,
          deduplicated_identity: false,
          matched_aliases: ['AUDIOSAMPLES_DINILMUSICK'],
          matches: [],
          identity: {
            alias: 'AUDIOSAMPLES_DINILMUSICK',
            provider: 'github',
            verified: true,
            verified_at: '2026-12-06T00:00:00Z',
            account_name: 'dinilmeditates',
            display_name: 'Dinil Meditates',
            primary_email: 'meditates@example.com',
            organization_name: null,
            canonical_username: 'dinilmeditates',
            provider_account_id: '101',
            verified_identity: '@dinilmeditates',
            organizations: [],
            teams: [],
            field_provenance: {},
            unavailable_reasons: {},
            verification_status: 'verified' as const,
          },
          failure_reason: null,
          error: null,
        };
      }
      if (input.identifier === 'shared-org') {
        return {
          ok: false,
          status: 'ambiguous' as const,
          provider: 'github',
          selected_alias: null,
          matched_by: null,
          refreshed: false,
          multiple_matches: true,
          deduplicated_identity: false,
          matched_aliases: ['AUDIOSAMPLES_DINILMUSICK', 'DINILMUSICK'],
          matches: [],
          identity: null,
          failure_reason: 'ambiguous',
          error: 'Ambiguous match',
        };
      }
      return {
        ok: false,
        status: 'not_found' as const,
        provider: 'github',
        selected_alias: null,
        matched_by: null,
        refreshed: false,
        multiple_matches: false,
        deduplicated_identity: false,
        matched_aliases: [],
        matches: [],
        identity: null,
        failure_reason: 'not_found',
        error: 'Not found',
      };
    },
    getAccountByIdentifier: async (_owner: string | undefined, provider: string, identifier: string) => ({
      ok: true,
      account: {
        id: 'a1',
        provider,
        alias: 'AUDIOSAMPLES_DINILMUSICK',
        accountId: '101',
        enabled: true,
        verifiedIdentity: '@dinilmeditates',
        createdAt: '2026-12-06T00:00:00Z',
        updatedAt: '2026-12-06T00:00:00Z',
      },
      resolution: {
        ok: true,
        status: 'resolved' as const,
        provider,
        selected_alias: 'AUDIOSAMPLES_DINILMUSICK',
        matched_by: 'canonical_username',
        refreshed: false,
        multiple_matches: false,
        deduplicated_identity: false,
        matched_aliases: ['AUDIOSAMPLES_DINILMUSICK'],
        matches: [],
        identity: null,
        failure_reason: null,
        error: null,
      },
    }),
  });

  const ctrl = createSettingsControlPlane(env, fetch, ledgerFactory, vaultFactory);
  const unlock = await ctrl.unlock(req('https://atax.example/api/settings/auth/unlock', { method: 'POST', headers: { origin: 'https://atax.example' } }), 'right-passphrase');
  const cookie = unlock.headers.get('set-cookie')!.split(';')[0];

  const resolved = await dispatchSettingsRequest(
    req('https://atax.example/api/settings/providers/resolve', {
      method: 'POST',
      headers: { origin: 'https://atax.example', cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'github', identifier: '@dinilmeditates' }),
    }),
    ctrl
  );
  assert.equal(resolved?.status, 200);
  assert.equal((resolved?.body as { selected_alias?: string }).selected_alias, 'AUDIOSAMPLES_DINILMUSICK');

  const ambig = await dispatchSettingsRequest(
    req('https://atax.example/api/settings/providers/resolve', {
      method: 'POST',
      headers: { origin: 'https://atax.example', cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'github', identifier: 'shared-org' }),
    }),
    ctrl
  );
  assert.equal(ambig?.status, 409);

  const missing = await dispatchSettingsRequest(
    req('https://atax.example/api/settings/providers/resolve', {
      method: 'POST',
      headers: { origin: 'https://atax.example', cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'github', identifier: 'nobody' }),
    }),
    ctrl
  );
  assert.equal(missing?.status, 404);

  const fetched = await dispatchSettingsRequest(
    req('https://atax.example/api/settings/providers/github/%40dinilmeditates', {
      method: 'GET',
      headers: { cookie },
    }),
    ctrl
  );
  assert.equal(fetched?.status, 200);
  assert.equal((fetched?.body as { account?: { alias?: string } }).account?.alias, 'AUDIOSAMPLES_DINILMUSICK');
});
