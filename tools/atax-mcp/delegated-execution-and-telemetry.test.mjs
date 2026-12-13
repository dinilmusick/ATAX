import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXECUTION_MODES,
  listProviderCapabilities,
  findProviderCapability,
  summarizeProviderCapabilities,
  validateCapabilityResource,
} from '../../shared/provider-capability-registry.mjs';
import { createDirectExecutionClient } from '../../shared/direct-execution-client.mjs';
import {
  delegatedExecutionTools,
  InMemoryMcpGrantStore,
} from './delegated-execution-tools.mjs';
import {
  WorkerTelemetryCollector,
  classifyWorkerError,
  redactTelemetryValue,
} from './worker-telemetry.mjs';

function makeFakeJwt(payload) {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${h}.${b}.sig`;
}

function getTool(name) {
  const t = delegatedExecutionTools.find((item) => item.name === name);
  assert.ok(t, `Expected MCP tool ${name} to exist`);
  return t;
}

describe('Provider Capability Registry, DirectExecutionClient, MCP Tools & Worker Telemetry', () => {
  it('registers all 6 priority providers with accurate execution modes and resource validation', () => {
    const summary = summarizeProviderCapabilities();
    for (const provider of ['supabase', 'github', 'backblaze_b2', 'google', 'cloudflare', 'meta']) {
      assert.ok(summary[provider], `Missing provider ${provider} in registry`);
      assert.ok(summary[provider].total >= 1);
    }

    const sbRead = findProviderCapability('supabase', 'table.read');
    assert.equal(sbRead?.defaultMode, EXECUTION_MODES.DIRECT_DELEGATED);
    assert.equal(validateCapabilityResource(sbRead, 'table:work_nodes'), true);
    assert.equal(validateCapabilityResource(sbRead, '../etc/passwd'), false);

    const b2Dl = findProviderCapability('backblaze_b2', 'object.download');
    assert.equal(b2Dl?.defaultMode, EXECUTION_MODES.DIRECT_SIGNED_OPERATION);

    const metaRead = findProviderCapability('meta', 'graph.read');
    assert.equal(metaRead?.defaultMode, EXECUTION_MODES.MEDIATED);

    const directCaps = listProviderCapabilities({ directOnly: true });
    assert.ok(directCaps.length >= 6);
  });

  it('DirectExecutionClient caches reusable timed grants, executes rapid sequences with 0 extra Worker calls, renews, revokes, and falls back', async () => {
    let nowMs = 1_700_000_000_000;
    let grantIssueCalls = 0;
    let renewCalls = 0;
    let directHttpCalls = 0;
    let mediatedCalls = 0;

    const client = createDirectExecutionClient({
      now: () => nowMs,
      renewalBufferMs: 15_000,
      requestGrant: async (req) => {
        grantIssueCalls += 1;
        return {
          grantId: `g_${grantIssueCalls}`,
          mode: EXECUTION_MODES.DIRECT_DELEGATED,
          endpoint: 'https://vcaerawuwffziufvpbvw.supabase.co/rest/v1/work_nodes',
          allowedMethods: ['GET', 'PATCH'],
          expiresAt: new Date(nowMs + 120_000).toISOString(),
          renewable: true,
          authorization: {
            headers: {
              apikey: 'sb_publishable_demo',
              Authorization: 'Bearer demo_user_jwt',
            },
          },
        };
      },
      renewGrant: async (grantId) => {
        renewCalls += 1;
        return {
          grantId,
          mode: EXECUTION_MODES.DIRECT_DELEGATED,
          endpoint: 'https://vcaerawuwffziufvpbvw.supabase.co/rest/v1/work_nodes',
          allowedMethods: ['GET', 'PATCH'],
          expiresAt: new Date(nowMs + 120_000).toISOString(),
          renewable: true,
          authorization: {
            headers: {
              apikey: 'sb_publishable_demo',
              Authorization: 'Bearer demo_user_jwt_renewed',
            },
          },
        };
      },
      executeMediated: async (req) => {
        mediatedCalls += 1;
        return { status: 200, ok: true, mediated: true, provider: req.provider };
      },
      fetchImpl: async (url, init) => {
        directHttpCalls += 1;
        assert.match(String(url), /supabase\.co\/rest\/v1\/work_nodes/);
        assert.ok(init.headers.Authorization.startsWith('Bearer '));
        return { status: 200, ok: true, json: async () => [{ id: 1 }] };
      },
    });

    // Execute 10 rapid direct operations -> only 1 grant issuance, 9 cache hits!
    for (let i = 0; i < 10; i++) {
      const res = await client.execute({
        provider: 'supabase',
        operation: 'table.read',
        resource: 'table:work_nodes',
        method: 'GET',
        path: '?select=id&limit=5',
      });
      assert.equal(res.mode, EXECUTION_MODES.DIRECT_DELEGATED);
      assert.equal(res.workerInvocations, i === 0 ? 1 : 0);
    }

    assert.equal(grantIssueCalls, 1);
    assert.equal(directHttpCalls, 10);
    assert.equal(client.getStats().grantCacheHits, 9);

    // Advance clock into renewal buffer (110s elapsed of 120s TTL) -> triggers auto-renewal
    nowMs += 110_000;
    await client.execute({
      provider: 'supabase',
      operation: 'table.read',
      resource: 'table:work_nodes',
      method: 'GET',
    });
    assert.equal(renewCalls, 1);
    assert.equal(grantIssueCalls, 1);

    // Meta operation automatically routes to mediated execution
    const metaRes = await client.execute({
      provider: 'meta',
      operation: 'graph.read',
      resource: 'meta:me/accounts',
      method: 'GET',
    });
    assert.equal(metaRes.mode, EXECUTION_MODES.MEDIATED);
    assert.equal(mediatedCalls, 1);

    // Revoke clears local cache
    await client.revoke('g_1', 'done');
    assert.equal(client.getStats().cachedGrantCount, 0);
  });

  it('MCP delegated execution tools issue, renew, revoke, audit without storing secrets, and refuse service_role JWT', async () => {
    const store = new InMemoryMcpGrantStore();
    const env = {
      __delegatedGrantStore: store,
      SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    };
    const principal = { userId: 'owner-42', agentId: 'mcp-client-1' };

    const listTool = getTool('atax_direct_capabilities_list');
    const listRes = await listTool.execute({ summary: true });
    assert.ok(listRes.structuredContent.count >= 6);

    const issueTool = getTool('atax_direct_grant_issue');
    const userJwt = makeFakeJwt({ sub: 'owner-42', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600 });
    const issued = await issueTool.execute(
      {
        provider: 'supabase',
        operation: 'table.read',
        resource: 'table:work_nodes',
        methods: ['GET'],
        ttlSeconds: 120,
        idempotencyKey: 'idem-mcp-1',
        actorJwt: userJwt,
      },
      { principal, env },
    );
    assert.ok(!issued.isError);
    assert.equal(issued.structuredContent.mode, EXECUTION_MODES.DIRECT_DELEGATED);
    const grantId = issued.structuredContent.grantId;

    // Verify stored metadata & audit have ZERO secret JWTs
    const auditTool = getTool('atax_direct_grant_audit');
    const auditRes = await auditTool.execute({ grantId }, { principal, env });
    const auditJson = JSON.stringify(auditRes.structuredContent);
    assert.ok(!auditJson.includes(userJwt));

    // Refuse service_role JWT
    const serviceJwt = makeFakeJwt({ sub: 'srv', role: 'service_role', exp: Math.floor(Date.now() / 1000) + 600 });
    const refused = await issueTool.execute(
      {
        provider: 'supabase',
        operation: 'table.read',
        resource: 'table:work_nodes',
        actorJwt: serviceJwt,
      },
      { principal, env },
    );
    assert.equal(refused.isError, true);

    // Renew & revoke
    const renewTool = getTool('atax_direct_grant_renew');
    const renewed = await renewTool.execute({ grantId, ttlSeconds: 180 }, { principal, env });
    assert.equal(renewed.structuredContent.renewalCount, 1);

    const revokeTool = getTool('atax_direct_grant_revoke');
    const revoked = await revokeTool.execute({ grantId, reason: 'complete' }, { principal, env });
    assert.equal(revoked.structuredContent.status, 'revoked');
  });

  it('WorkerTelemetryCollector classifies 503 root causes, computes percentiles, and redacts secrets', () => {
    const collector = new WorkerTelemetryCollector();
    const h1 = collector.startRequest({ operation: 'atax_supabase_query', executionMode: 'mediated', provider: 'supabase' });
    h1.recordSubrequest(12);
    h1.finish({ status: 200 });

    const h2 = collector.startRequest({ operation: 'atax_github_search', executionMode: 'mediated', provider: 'github' });
    for (let i = 0; i < 48; i++) h2.recordSubrequest(1);
    h2.finish({ status: 503, errorMessage: 'Too many subrequests for Bearer ghp_secret123456789012345' });

    const summary = collector.summarize();
    assert.equal(summary.totalRequests, 2);
    assert.equal(summary.error503Count, 1);
    assert.equal(summary.byErrorClass['503_subrequest_budget_exhausted'], 1);

    const events = collector.listEvents({ onlyErrors: true });
    assert.equal(events.length, 1);
    assert.ok(!events[0].errorMessage.includes('ghp_secret123456789012345'));

    assert.equal(
      classifyWorkerError({ status: 503, errorMessage: 'PostgREST upstream timeout' }),
      '503_upstream_supabase_unavailable',
    );
    const redactedUrl = redactTelemetryValue('https://f005.backblazeb2.com/file/b/k?Authorization=super_secret_token');
    assert.ok(!redactedUrl.includes('super_secret_token'));
  });
});
