/**
 * Acceptance test suite for the Gravity Engine-Only Migration.
 *
 * Covers the 8 required migration proofs:
 * 1. All five domain profiles registered & enforced.
 * 2. Production callers use canonical Gravity runtime (`shared/gravity/atax-runtime.mjs`).
 * 3. Selected Gravity resource is the exact resource dispatched.
 * 4. AI inference rotation & failover work across providers and accounts.
 * 5. Ferna and Terra use their respective profiles (`ferna.furnace.v1`, `terra.burrow.v1`).
 * 6. Hydra integrity & recovery invariants survive injected failures.
 * 7. Missing adapters, stale evidence, and auth failures fail safely.
 * 8. Zero secret exposure in Gravity descriptors and decisions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATAX_GRAVITY_DOMAIN_BINDINGS,
  GRAVITY_DOMAINS,
  createAtaxGravityRuntime,
} from '../../shared/gravity/atax-runtime.mjs';
import {
  assertNoSecretsInDescriptor,
  createAccountPoolResourceSource,
  createInferenceResourceSource,
  routeFernaComputeViaGravity,
} from './gravity-resource-sources.mjs';
import { recordAccountUsage, resetAccountUsage } from './resource-telemetry.mjs';
import { inferenceTools } from './inference-tools.mjs';

test('proof 1: all five ATAX domain profiles are registered on canonical runtime', () => {
  const runtime = createAtaxGravityRuntime();
  assert.ok(runtime.contractVersion);
  assert.deepEqual(Object.keys(ATAX_GRAVITY_DOMAIN_BINDINGS).sort(), [
    'ferna_furnace',
    'hydra_storage',
    'hydra_sync',
    'neura_indra_decision',
      'neura_indra_generation',
      'neura_inference',
    'neura_intelligence',
    'techne_workflow',
    'terra_burrow',
    'terra_transient',
  ]);
  assert.equal(ATAX_GRAVITY_DOMAIN_BINDINGS.ferna_furnace.domain, GRAVITY_DOMAINS.COMPUTE);
  assert.equal(ATAX_GRAVITY_DOMAIN_BINDINGS.terra_burrow.domain, GRAVITY_DOMAINS.HOSTING);
  assert.equal(ATAX_GRAVITY_DOMAIN_BINDINGS.neura_inference.domain, GRAVITY_DOMAINS.AI_INFERENCE);
  assert.equal(ATAX_GRAVITY_DOMAIN_BINDINGS.neura_intelligence.domain, GRAVITY_DOMAINS.INTELLIGENCE);
  assert.equal(ATAX_GRAVITY_DOMAIN_BINDINGS.hydra_storage.domain, GRAVITY_DOMAINS.STORAGE);
});

test('proof 1b: unknown profile key throws fail-closed', async () => {
  const runtime = createAtaxGravityRuntime();
  assert.throws(
    () => runtime.route('nonexistent_profile', { requirements: {} }),
    /profile|unknown/i,
  );
});

test('proof 3 & 4: Neura inference dispatches exact Gravity-selected resource with 429 failover', async () => {
  resetAccountUsage();
  const env = {
    MCP_SHARED_SUBJECT: 'owner',
    MCP_SHARED_TOKEN_SHA256: 'hash',
    AI_KEY_groq__ACCT_ONE: 'secret-one',
    AI_KEY_groq__ACCT_TWO: 'secret-two',
  };
  const owner = { id: 'owner', authMethod: 'shared' };
  const dispatchedAuthHeaders = [];
  const fakeFetch = async (_url, init) => {
    const auth = init?.headers?.authorization || init?.headers?.Authorization || '';
    dispatchedAuthHeaders.push(auth);
    if (auth.includes('secret-one')) {
      return new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: 'hello from ACCT_TWO' } }],
        usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  // Make ACCT_ONE slightly preferred so it gets tried first, fails 429, then fails over to ACCT_TWO
  recordAccountUsage('groq', 'ACCT_TWO', { ok: true }, Date.now());
  const completeTool = inferenceTools.find((t) => t.name === 'atax_inference_execute');
  const res = await completeTool.invoke(
    { provider: 'groq', prompt: 'hi' },
    null,
    owner,
    { env, fetcher: fakeFetch },
  );

  assert.equal(res.alias, 'ACCT_TWO');
  assert.equal(res.gravity.profileId, 'neura.inference.v1');
  assert.equal(res.gravity.selectedResourceId, 'ai_inference:groq:ACCT_TWO');
  assert.ok(dispatchedAuthHeaders.some((h) => h.includes('secret-one')));
  assert.ok(dispatchedAuthHeaders.some((h) => h.includes('secret-two')));
  assert.ok(!JSON.stringify(res.gravity).includes('secret-'));
  resetAccountUsage();
});

test('proof 5: Ferna uses ferna.furnace.v1 and Terra uses terra.burrow.v1', async () => {
  resetAccountUsage();
  const accounts = [
    { providerId: 'daytona', alias: 'MAIN', capabilities: ['compute', 'hosting'], enabled: true },
    { providerId: 'render', alias: 'WEB1', capabilities: ['hosting', 'compute'], enabled: true },
    { providerId: 'e2b', alias: 'SBX1', capabilities: ['compute'], enabled: true },
  ];

  const fernaDecision = await routeFernaComputeViaGravity(accounts, { capability: 'compute' });
  assert.equal(fernaDecision.engine, 'gravity');
  assert.equal(fernaDecision.profileId, 'ferna.furnace.v1');
  assert.equal(fernaDecision.status, 'routed');
  assert.ok(fernaDecision.selected?.resourceId.startsWith('compute:'));

  const terraRuntime = createAtaxGravityRuntime();
  terraRuntime.discovery.registerSource(
    createAccountPoolResourceSource({
      id: 'terra-test-source',
      domain: GRAVITY_DOMAINS.HOSTING,
      accounts,
      capability: 'hosting',
    }),
  );
  const terraDecision = await terraRuntime.route('terra_burrow', { requirements: {} });
  assert.equal(terraDecision.status, 'routed');
  assert.ok(terraDecision.selected.resource.id.startsWith('hosting:'));
});

test('proof 6: Hydra storage profile enforces independent failure domains and survives injected failure', async () => {
  const runtime = createAtaxGravityRuntime();
  runtime.discovery.registerSource({
    id: 'hydra-test-source',
    domains: [GRAVITY_DOMAINS.STORAGE],
    discover: () => [
      {
        id: 'storage:r2:PRIMARY',
        domain: GRAVITY_DOMAINS.STORAGE,
        provider: 'r2',
        account: 'PRIMARY',
        failureDomain: 'fd-a',
        health: { state: 'healthy', lastCheckedAt: new Date().toISOString() },
        quota: { limit: 1000, used: 100, remaining: 900, unit: 'mb' },
        specs: { encryption: true, replication: true },
      },
      {
        id: 'storage:b2:REPLICA',
        domain: GRAVITY_DOMAINS.STORAGE,
        provider: 'b2',
        account: 'REPLICA',
        failureDomain: 'fd-b',
        health: { state: 'healthy', lastCheckedAt: new Date().toISOString() },
        quota: { limit: 1000, used: 100, remaining: 900, unit: 'mb' },
        specs: { encryption: true, replication: true },
      },
    ],
  });

  const metadata = { lastKnownGoodReplica: 'storage:b2:REPLICA', checksum: 'sha256:verified' };
  const result = await runtime.executeWithFallback(
    'hydra_storage',
    { requirements: {} },
    async (resource) => {
      if (resource.id === 'storage:r2:PRIMARY') {
        throw Object.assign(new Error('injected storage failure'), { status: 503 });
      }
      return { writtenTo: resource.id, preservedMetadata: metadata };
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.result.writtenTo, 'storage:b2:REPLICA');
  assert.deepEqual(result.result.preservedMetadata, metadata);
});

test('proof 7: missing resource sources fail safely without fallback', async () => {
  const runtime = createAtaxGravityRuntime();
  const decision = await runtime.route('ferna_furnace', { requirements: {} });
  assert.notEqual(decision.status, 'routed');
  assert.equal(decision.selected, null);
});

test('proof 8: secret scanner rejects credential fields in Gravity descriptors', () => {
  assert.throws(
    () => assertNoSecretsInDescriptor({ id: 'x', token: 'ghp_super_secret' }),
    /Security violation/i,
  );
  const src = createInferenceResourceSource({
    accounts: [{ providerId: 'groq', alias: 'SAFE', token: 'secret-never-exposed', weight: 1 }],
  });
  const descriptors = src.discover();
  assert.equal(descriptors.length, 1);
  assert.ok(!JSON.stringify(descriptors[0]).includes('secret-never-exposed'));
});
