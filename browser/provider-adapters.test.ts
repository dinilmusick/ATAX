import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DirectProviderExecutionBroker,
  InMemoryDirectGrantStore,
  redactDelegatedSecrets,
} from './delegated-execution.ts';
import {
  createSupabaseDirectGrantAdapter,
  createGitHubDirectGrantAdapter,
  createBackblazeB2DirectGrantAdapter,
  createGoogleOAuthDirectGrantAdapter,
  createCloudflareDirectGrantAdapter,
  createMetaDirectGrantAdapter,
} from './provider-adapters.ts';
import { ExecutionRouter } from './execution-router.ts';

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.fakesig`;
}

describe('Delegated Execution Broker, Provider Adapters & 3-Mode ExecutionRouter', () => {
  it('enforces Supabase RLS user JWT and refuses service_role delegation', async () => {
    const userJwt = makeFakeJwt({
      sub: 'user-123',
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    const serviceJwt = makeFakeJwt({
      sub: 'service',
      role: 'service_role',
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    const store = new InMemoryDirectGrantStore();
    const broker = new DirectProviderExecutionBroker({ store });
    broker.registerAdapter(
      createSupabaseDirectGrantAdapter({
        projectUrl: 'https://vcaerawuwffziufvpbvw.supabase.co',
        publishableKey: 'sb_publishable_test_key',
        resolveUserJwt: async (owner) => (owner === 'owner-service' ? serviceJwt : userJwt),
      }),
    );

    const grant = await broker.issue({
      provider: 'supabase',
      operation: 'table.read',
      resource: 'table:work_nodes',
      method: 'GET',
      ownerSubject: 'user-123',
      actorId: 'agent-1',
      ttlSeconds: 120,
      grantMode: 'reusable_window',
      renewable: true,
      idempotencyKey: 'sb-idem-1',
      purpose: 'Read work_nodes directly via PostgREST RLS',
    });

    assert.equal(grant.executionMode, 'direct_delegated');
    assert.equal(grant.endpoint, 'https://vcaerawuwffziufvpbvw.supabase.co/rest/v1/work_nodes');
    assert.equal(grant.authorization.kind, 'supabase_rls');
    if (grant.authorization.kind === 'supabase_rls') {
      assert.equal(grant.authorization.publishableKey, 'sb_publishable_test_key');
    }

    // Verify durable store has ZERO raw JWTs
    const durable = await store.getGrant(grant.grantId, 'user-123');
    assert.ok(durable);
    assert.ok(!JSON.stringify(durable).includes(userJwt));

    // Verify service_role JWT is rejected
    await assert.rejects(
      () =>
        broker.issue({
          provider: 'supabase',
          operation: 'table.read',
          resource: 'table:work_nodes',
          method: 'GET',
          ownerSubject: 'owner-service',
          actorId: 'agent-1',
          ttlSeconds: 120,
          purpose: 'Should fail on service_role',
        }),
      /service-role|service_role|authenticated/i,
    );

    // Renew & revoke lifecycle
    const renewed = await broker.renew(grant.grantId, 'user-123', 'agent-1', { ttlSeconds: 180 });
    assert.ok(renewed.grantId);

    const revoked = await broker.revoke(grant.grantId, 'user-123', 'done');
    assert.equal(revoked.revoked, true);
  });

  it('issues scoped GitHub App installation tokens and routes unconfigured repos to mediated mode', async () => {
    const store = new InMemoryDirectGrantStore();
    const broker = new DirectProviderExecutionBroker({ store });
    broker.registerAdapter(
      createGitHubDirectGrantAdapter({
        resolveInstallation: async (_owner, repo) =>
          repo === 'dinilmusick/ATAX'
            ? { installationId: '998877', appJwt: 'fake_app_jwt' }
            : null,
        fetcher: (async () =>
          new Response(
            JSON.stringify({
              token: 'ghs_scoped_installation_token_example',
              expires_at: new Date(Date.now() + 600_000).toISOString(),
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          )) as unknown as typeof fetch,
      }),
    );

    const grant = await broker.issue({
      provider: 'github',
      operation: 'repo.read',
      resource: 'repo:dinilmusick/ATAX',
      method: 'GET',
      ownerSubject: 'user-1',
      actorId: 'agent-1',
      ttlSeconds: 300,
      purpose: 'Read repository contents directly',
    });
    assert.equal(grant.executionMode, 'direct_delegated');
    assert.match(grant.endpoint, /api\.github\.com\/repos\/dinilmusick\/ATAX/);

    // Router routes unconfigured repo cleanly to mediated mode instead of leaking PAT
    const router = new ExecutionRouter(broker);
    const mediatedDecision = await router.route({
      provider: 'github',
      operation: 'repo.read',
      resource: 'repo:other/private-pat-only',
      method: 'GET',
      ownerSubject: 'user-1',
      actorId: 'agent-1',
      purpose: 'Read private repo without GitHub App installation',
    });
    assert.equal(mediatedDecision.mode, 'mediated');
  });

  it('issues Backblaze B2 Mode B signed download URLs and redacts secrets', async () => {
    const store = new InMemoryDirectGrantStore();
    const broker = new DirectProviderExecutionBroker({ store });
    broker.registerAdapter(
      createBackblazeB2DirectGrantAdapter({
        allowedOrigins: ['https://f005.backblazeb2.com', 'https://api005.backblazeb2.com'],
        resolveB2Session: async () => ({
          apiUrl: 'https://api005.backblazeb2.com',
          downloadUrl: 'https://f005.backblazeb2.com',
          authorizationToken: 'b2_session_token',
          bucketId: 'bucket-123',
        }),
        fetcher: (async () =>
          new Response(
            JSON.stringify({ authorizationToken: 'b2_download_auth_secret_999' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )) as unknown as typeof fetch,
      }),
    );

    const dl = await broker.issue({
      provider: 'backblaze_b2',
      operation: 'object.download',
      resource: 'bucket:atax-artifacts:key:exports/report.pdf',
      method: 'GET',
      ownerSubject: 'user-1',
      actorId: 'agent-1',
      ttlSeconds: 180,
      purpose: 'Download report directly from Backblaze B2',
    });
    assert.equal(dl.executionMode, 'direct_signed_operation');
    assert.equal(dl.authorization.kind, 'signed_url');
    if (dl.authorization.kind === 'signed_url') {
      assert.ok(dl.authorization.value.includes('Authorization=b2_download_auth_secret_999'));
      const redacted = redactDelegatedSecrets({
        signedUrl: dl.authorization.value,
        token: 'b2_download_auth_secret_999',
      });
      assert.ok(!JSON.stringify(redacted).includes('b2_download_auth_secret_999'));
    }
  });

  it('supports Google OAuth, Cloudflare read-only scoped tokens, and Meta mandatory mediation', async () => {
    const store = new InMemoryDirectGrantStore();
    const broker = new DirectProviderExecutionBroker({ store });
    broker.registerAdapter(
      createGoogleOAuthDirectGrantAdapter({
        resolveAccessToken: async (_owner, scope) => ({
          accessToken: 'ya29.scoped_google_access_token_xyz',
          grantedScopes: [scope],
          expiresInSeconds: 300,
        }),
      }),
    );
    broker.registerAdapter(
      createCloudflareDirectGrantAdapter({
        resolveScopedToken: async () => ({
          token: 'cf_scoped_read_only_token_123456',
          readOnlyScoped: true,
        }),
      }),
    );
    broker.registerAdapter(
      createMetaDirectGrantAdapter({
        resolveUserToken: async () => ({
          accessToken: 'meta_token_xyz',
          requiresAppSecretProof: true,
        }),
      }),
    );

    const router = new ExecutionRouter(broker);

    const googleDecision = await router.route({
      provider: 'google',
      operation: 'drive.read',
      resource: 'drive:file:file_123',
      method: 'GET',
      ownerSubject: 'user-1',
      actorId: 'agent-1',
      purpose: 'Read Drive file directly',
    });
    assert.equal(googleDecision.mode, 'direct_delegated');

    const cfDecision = await router.route({
      provider: 'cloudflare',
      operation: 'workers.inspect',
      resource: 'account:38bdf043bc4cb132cfc22b13d597ca2e:worker:atax',
      method: 'GET',
      ownerSubject: 'user-1',
      actorId: 'agent-1',
      purpose: 'Inspect Cloudflare Worker metadata directly',
    });
    assert.equal(cfDecision.mode, 'direct_delegated');

    const metaDecision = await router.route({
      provider: 'meta',
      operation: 'graph.read',
      resource: 'meta:me:accounts',
      method: 'GET',
      ownerSubject: 'user-1',
      actorId: 'agent-1',
      purpose: 'Read Meta Graph API',
    });
    assert.equal(metaDecision.mode, 'mediated');
  });
});
