import test from 'node:test';
import assert from 'node:assert/strict';

import { listInferenceModels } from './provider-adapters.mjs';
import {
  READINESS_STATUSES,
  classifyProviderFailure,
  sanitizeDiagnosticText,
  extractModelReadiness,
  filterVerifiedReadyModels,
  discoverLiveProviderModels,
  runModelReadinessTest,
} from './model-readiness.mjs';
import {
  evaluateCandidateReadiness,
  rankIntelligenceCandidates,
} from './intelligence-routing.mjs';
import {
  NEURA_ERROR_CODES,
  NEURA_MODEL_RANK_OPERATIONS,
  getNeuraOperationPermission,
} from '../../shared/neura/contract.mjs';
import {
  NeuraWorkflowError,
  executeNeuraModelRankNode,
  executeNeuraLlmInferenceNode,
} from './neura-workflow-adapters.mjs';
import { createDefaultModuleAdapterRegistry } from './default-module-adapters.mjs';
import { createCapabilityWorkflowService } from './capability-workflow-service.mjs';

const OWNER_PRINCIPAL = { id: 'owner-1', role: 'owner', authMethod: 'jwt', scopes: ['atax:read', 'atax:write'] };
const NON_OWNER_PRINCIPAL = { id: 'user-2', role: 'viewer', authMethod: 'jwt', scopes: ['atax:read', 'atax:write'] };

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function createMockDb(rpcImpl = async () => []) {
  const calls = [];
  return {
    calls,
    async rpc(name, params) {
      calls.push({ name, params });
      return rpcImpl(name, params);
    },
  };
}

// ============================================================================
// PHASE 2 & 7: Live Provider Discovery & Failure Matrix
// ============================================================================

test('Phase 2/7: listInferenceModels handles missing, invalid (401), revoked (403), unavailable (503), malformed, empty, and unsupported (Cloudflare binding) catalogues', async () => {
  // 1. Missing credentials
  const missing = await listInferenceModels({ provider: 'groq', alias: 'EMPTY_KEY', token: '' });
  assert.equal(missing.ok, false);
  assert.equal(missing.catalogueStatus, 'auth_failed');
  assert.equal(missing.failure.code, 'CREDENTIALS_MISSING');
  assert.equal(missing.failure.stage, 'catalogue_discovery');
  assert.equal(missing.models.length, 0);

  // 2. Invalid credentials (401) + secret redaction
  const secretKey = 'gsk_super_secret_invalid_token_999999';
  const invalid = await listInferenceModels(
    { provider: 'groq', alias: 'BAD_KEY', token: secretKey, traceId: 'trace_401' },
    async () => jsonResponse({ error: { message: `Invalid API key: Bearer ${secretKey}` } }, 401),
  );
  assert.equal(invalid.ok, false);
  assert.equal(invalid.catalogueStatus, 'auth_failed');
  assert.equal(invalid.statusCode, 401);
  assert.equal(invalid.failure.code, 'AUTH_FAILED');
  assert.equal(invalid.failure.retryable, false);
  assert.equal(invalid.failure.traceId, 'trace_401');
  assert.equal(JSON.stringify(invalid).includes(secretKey), false);

  // 3. Revoked credentials (403)
  const revoked = await listInferenceModels(
    { provider: 'cerebras', alias: 'REVOKED', token: 'csk-revoked-token-12345' },
    async () => jsonResponse({ error: { message: 'Key revoked' } }, 403),
  );
  assert.equal(revoked.ok, false);
  assert.equal(revoked.catalogueStatus, 'auth_failed');
  assert.equal(revoked.statusCode, 403);

  // 4. Provider catalogue unavailable (503 + network error)
  const outage = await listInferenceModels(
    { provider: 'groq', alias: 'OUTAGE', token: 'gsk_valid_token_123456' },
    async () => jsonResponse({ error: 'Service Unavailable' }, 503),
  );
  assert.equal(outage.ok, false);
  assert.equal(outage.catalogueStatus, 'provider_error');
  assert.equal(outage.failure.retryable, true);

  const netErr = await listInferenceModels(
    { provider: 'groq', alias: 'NETERR', token: 'gsk_valid_token_123456' },
    async () => { throw new Error('ECONNREFUSED'); },
  );
  assert.equal(netErr.ok, false);
  assert.equal(netErr.catalogueStatus, 'provider_error');
  assert.equal(netErr.failure.retryable, true);

  // 5. Unsupported catalogue API (Cloudflare native Workers AI binding) — never fabricates default model
  const cfBinding = await listInferenceModels({
    provider: 'cloudflare',
    alias: 'BINDING',
    token: '',
    metadata: { binding: true },
  });
  assert.equal(cfBinding.ok, false);
  assert.equal(cfBinding.catalogueStatus, 'unsupported');
  assert.equal(cfBinding.models.length, 0);
  assert.equal(cfBinding.failure.code, 'CATALOGUE_UNSUPPORTED');

  // 6. Empty catalogue
  const empty = await listInferenceModels(
    { provider: 'groq', alias: 'EMPTY_CAT', token: 'gsk_valid_token_123456' },
    async () => jsonResponse({ data: [] }, 200),
  );
  assert.equal(empty.ok, true);
  assert.equal(empty.catalogueStatus, 'available');
  assert.equal(empty.models.length, 0);
  assert.equal(empty.chatCapableModels.length, 0);

  // 7. Malformed provider response
  const malformed = await listInferenceModels(
    { provider: 'groq', alias: 'MALFORMED', token: 'gsk_valid_token_123456' },
    async () => jsonResponse({ unexpected: 'payload' }, 200),
  );
  assert.equal(malformed.ok, false);
  assert.equal(malformed.catalogueStatus, 'provider_error');
  assert.equal(malformed.failure.code, 'CATALOGUE_MALFORMED_RESPONSE');
});

test('Phase 2: listInferenceModels normalizes IDs and distinguishes chat-capable vs non-chat models (Google & OpenAI-compatible)', async () => {
  const googleRes = await listInferenceModels(
    { provider: 'google', alias: 'G1', token: 'AIzaSyTestKey1234567890' },
    async () =>
      jsonResponse({
        models: [
          { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
          { name: 'models/text-embedding-004', displayName: 'Embedding 004', supportedGenerationMethods: ['embedContent'] },
          { name: 'models/imagen-3.0-generate-002', displayName: 'Imagen 3', supportedGenerationMethods: ['predict'] },
        ],
      }),
  );
  assert.equal(googleRes.ok, true);
  assert.equal(googleRes.catalogueStatus, 'available');
  assert.equal(googleRes.models.length, 3);
  assert.equal(googleRes.chatCapableModels.length, 1);
  assert.equal(googleRes.chatCapableModels[0].runtimeModelId, 'gemini-2.5-flash');
  assert.equal(googleRes.chatCapableModels[0].canonicalModelId, 'google/gemini-2.5-flash');
  assert.equal(googleRes.chatCapableModels[0].source, 'live_provider_catalogue');
  assert.equal(googleRes.nonChatModels.length, 2);
});

// ============================================================================
// PHASE 3 & 7: Inference Probes, Error Classification, Concurrency, Persistence, Paid Opt-In
// ============================================================================

test('Phase 3/7: runModelReadinessTest enforces paid-provider opt-in, dryRun discovery-only, and catalogue-is-not-readiness', async () => {
  const env = {
    AI_KEY_openai__PAID: 'sk-paid-secret-1234567890',
    AI_KEY_groq__FREE: 'gsk_free_secret_1234567890',
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1',
  };

  let inferenceCalls = 0;
  const mockFetcher = async (url) => {
    if (String(url).includes('api.groq.com/openai/v1/models')) {
      return jsonResponse({ data: [{ id: 'llama-3.3-70b-versatile' }, { id: 'whisper-large-v3' }] });
    }
    if (String(url).includes('chat/completions')) {
      inferenceCalls += 1;
      // Model listed in catalogue, but inference returns 404 (not available)
      return jsonResponse({ error: { message: 'Model not found for inference' } }, 404);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  // 1. Paid provider explicitly skipped unless includePaid: true
  const paidSkipped = await runModelReadinessTest({
    env,
    principal: OWNER_PRINCIPAL,
    fetcher: mockFetcher,
    providerId: 'openai',
  });
  assert.equal(paidSkipped.totalTested, 0);
  assert.equal(paidSkipped.skippedPaidProviders.length, 1);
  assert.equal(paidSkipped.skippedPaidProviders[0].providerId, 'openai');

  // 2. Dry-run performs discovery only, ZERO inference calls
  const dryRun = await runModelReadinessTest({
    env,
    principal: OWNER_PRINCIPAL,
    fetcher: mockFetcher,
    providerId: 'groq',
    dryRun: true,
  });
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.discovery.discoveredModelCount, 2);
  assert.equal(dryRun.discovery.discoveredChatModelCount, 1);
  assert.equal(dryRun.discovery.skippedNonChatCount, 1);
  assert.equal(inferenceCalls, 0);

  // 3. Model listed in catalogue but inference unavailable -> MUST NOT be marked ready
  const liveRun = await runModelReadinessTest({
    env,
    principal: OWNER_PRINCIPAL,
    fetcher: mockFetcher,
    providerId: 'groq',
  });
  assert.equal(inferenceCalls, 1);
  assert.equal(liveRun.readyCount, 0);
  assert.equal(liveRun.unavailableCount, 1);
  assert.equal(liveRun.unavailableModels[0].status, 'unavailable');
  assert.equal(liveRun.unavailableModels[0].failure.code, 'MODEL_NOT_FOUND');
  assert.equal(liveRun.notWorkingAccounts.length, 1);
});

test('Phase 3/7: runModelReadinessTest classifies HTTP 402, 401/403, 429, timeouts, empty completions, malformed completions, partial outages, mixed accounts, and concurrency bounds', async () => {
  const groqGoodSecret = 'gsk_good_secret_token_abc123';
  const groqBadSecret = 'gsk_bad_secret_token_xyz789';
  const env = {
    AI_KEY_groq__GOOD: groqGoodSecret,
    AI_KEY_groq__BAD: groqBadSecret,
    AI_KEY_cerebras__OUTAGE: 'csk-outage-secret-123456',
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1',
    __ledgerDb: createMockDb(),
  };

  let inFlight = 0;
  let maxInFlight = 0;

  const mockFetcher = async (url, init = {}) => {
    const auth = init?.headers?.Authorization || init?.headers?.authorization || '';
    // Cerebras total outage
    if (String(url).includes('api.cerebras.ai')) {
      return jsonResponse({ error: { message: 'Cerebras upstream outage' } }, 503);
    }
    // Groq BAD account returns 401 on catalogue with raw secret echoed back
    if (String(url).includes('api.groq.com/openai/v1/models') && auth.includes(groqBadSecret)) {
      return jsonResponse({ error: { message: `Unauthorized key ${groqBadSecret}` } }, 401);
    }
    // Groq GOOD account returns 6 chat models
    if (String(url).includes('api.groq.com/openai/v1/models') && auth.includes(groqGoodSecret)) {
      return jsonResponse({
        data: [
          { id: 'm-ok' },
          { id: 'm-402' },
          { id: 'm-429' },
          { id: 'm-timeout' },
          { id: 'm-empty' },
          { id: 'm-malformed' },
        ],
      });
    }
    // Chat completion probes with bounded concurrency tracking
    if (String(url).includes('chat/completions')) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      try {
        const body = JSON.parse(init.body || '{}');
        const m = body.model;
        if (m === 'm-ok') {
          return jsonResponse({ choices: [{ message: { content: 'm-ok is ready!' } }] });
        }
        if (m === 'm-402') {
          return jsonResponse({ error: { message: 'Payment required: credit balance exhausted' } }, 402);
        }
        if (m === 'm-429') {
          return jsonResponse({ error: { message: 'Rate limit exceeded' } }, 429, { 'retry-after': '30' });
        }
        if (m === 'm-timeout') {
          const err = new Error('The operation was aborted due to timeout');
          err.name = 'AbortError';
          throw err;
        }
        if (m === 'm-empty') {
          return jsonResponse({ choices: [{ message: { content: '   ' } }] });
        }
        if (m === 'm-malformed') {
          return jsonResponse({ choices: [{ message: { content: 'Hello, how can I help you today?' } }] });
        }
        return jsonResponse({ error: 'Unknown model' }, 404);
      } finally {
        inFlight -= 1;
      }
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const report = await runModelReadinessTest({
    env,
    principal: OWNER_PRINCIPAL,
    fetcher: mockFetcher,
    concurrency: 2,
    maxModelsPerProvider: 10,
  });

  // Concurrency bound respected
  assert.ok(maxInFlight <= 2, `Expected maxInFlight <= 2, got ${maxInFlight}`);

  // Partial outage + mixed account readiness
  assert.equal(report.workingAccounts.length, 1);
  assert.equal(report.workingAccounts[0].accountAlias, 'GOOD');
  assert.equal(report.notWorkingAccounts.length, 2); // GROQ:BAD + CEREBRAS:OUTAGE

  // Exact readiness classifications
  assert.equal(report.readyCount, 1);
  assert.equal(report.readyModels[0].runtimeModelId, 'm-ok');
  assert.deepEqual(report.readyModels[0].workingAliases, ['GOOD']);

  const byModel = new Map(report.unavailableModels.map((m) => [m.runtimeModelId, m]));
  assert.equal(byModel.get('m-402').status, 'quota_exhausted');
  assert.equal(byModel.get('m-402').failure.quotaExhausted, true);
  assert.equal(byModel.get('m-402').failure.httpStatus, 402);

  assert.equal(byModel.get('m-429').status, 'rate_limited');
  assert.equal(byModel.get('m-429').failure.rateLimited, true);
  assert.equal(byModel.get('m-429').failure.retryable, true);

  assert.equal(byModel.get('m-timeout').status, 'timeout');
  assert.equal(byModel.get('m-timeout').failure.timeout, true);
  assert.equal(byModel.get('m-timeout').failure.retryable, true);

  assert.equal(byModel.get('m-empty').status, 'unavailable');
  assert.equal(byModel.get('m-empty').failure.code, 'EMPTY_COMPLETION');

  assert.equal(byModel.get('m-malformed').status, 'unavailable');
  assert.equal(byModel.get('m-malformed').failure.code, 'INVALID_COMPLETION');

  // Zero secret leakage anywhere in report
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(groqGoodSecret), false);
  assert.equal(serialized.includes(groqBadSecret), false);
  assert.equal(serialized.includes('csk-outage-secret-123456'), false);
});

test('Phase 3/7: Persistence failures do not crash readiness run and are reported cleanly', async () => {
  const failingDb = createMockDb(async (name) => {
    if (name === 'atax_mcp_upsert_capability_usage_v1') {
      throw new Error('Supabase RPC connection reset');
    }
    return [];
  });
  const env = {
    AI_KEY_groq__MAIN: 'gsk_valid_token_999999',
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'sbp_secret_service_role_key_12345',
    __ledgerDb: failingDb,
  };

  const mockFetcher = async (url, init = {}) => {
    if (String(url).includes('/rest/v1/atax_intelligence_models') && init.method === 'GET') {
      return jsonResponse([
        { model_id: 'groq/llama-3.3-70b', provider_id: 'groq', runtime_model_id: 'llama-3.3-70b', enabled: true, provider_model_metadata: {} },
      ]);
    }
    if (String(url).includes('/rest/v1/atax_intelligence_models') && init.method === 'PATCH') {
      return jsonResponse({ message: 'DB write failed' }, 500);
    }
    if (String(url).includes('api.groq.com/openai/v1/models')) {
      return jsonResponse({ data: [{ id: 'llama-3.3-70b' }] });
    }
    if (String(url).includes('chat/completions')) {
      return jsonResponse({ choices: [{ message: { content: 'llama-3.3-70b is ready!' } }] });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const report = await runModelReadinessTest({
    env,
    principal: OWNER_PRINCIPAL,
    fetcher: mockFetcher,
    providerId: 'groq',
  });
  assert.equal(report.ok, true);
  assert.equal(report.readyCount, 1);
  assert.equal(report.persistence.ok, false);
  assert.equal(report.persistence.failedRows, 1);
  assert.equal(report.persistence.accountSnapshotsFailed, 1);
  assert.ok(report.persistence.errors.length >= 2);
  assert.equal(JSON.stringify(report).includes('sbp_secret_service_role_key_12345'), false);
});

// ============================================================================
// PHASE 4 & 7: Freshness TTL, Stale Readiness, Hard Gating Before Intelligence Spec Scoring
// ============================================================================

test('Phase 4/7: Stale, untested, failed, and quota-exhausted models with 99/100 intelligence scores remain ineligible', async () => {
  const nowMs = Date.parse('2026-12-21T12:00:00.000Z');
  const freshAt = new Date(nowMs - 10 * 60 * 1000).toISOString(); // 10 min ago
  const staleAt = new Date(nowMs - 12 * 60 * 60 * 1000).toISOString(); // 12 hours ago (> 6h TTL)

  const candidates = [
    {
      modelId: 'genius-untested',
      providerId: 'groq',
      healthy: true,
      quotaRemaining: 1,
      dimensions: { reasoning: 99, planning: 99, tool_use: 99, context: 99, execution: 99 },
    },
    {
      modelId: 'genius-stale',
      providerId: 'groq',
      healthy: true,
      quotaRemaining: 1,
      readiness: { status: 'ready', testedAt: staleAt },
      dimensions: { reasoning: 99, planning: 99, tool_use: 99, context: 99, execution: 99 },
    },
    {
      modelId: 'genius-failed-402',
      providerId: 'groq',
      healthy: true,
      quotaRemaining: 1,
      readiness: { status: 'quota_exhausted', testedAt: freshAt, error: 'HTTP 402' },
      dimensions: { reasoning: 99, planning: 99, tool_use: 99, context: 99, execution: 99 },
    },
    {
      modelId: 'verified-solid',
      providerId: 'groq',
      alias: 'GROQ_1',
      healthy: true,
      quotaRemaining: 0.8,
      readiness: { status: 'ready', testedAt: freshAt },
      dimensions: { reasoning: 82, planning: 80, tool_use: 78, context: 80, execution: 82 },
    },
  ];

  // Check extractModelReadiness + filterVerifiedReadyModels
  const staleMeta = extractModelReadiness(candidates[1], { nowMs });
  assert.equal(staleMeta.status, 'stale');
  assert.equal(staleMeta.isFresh, false);
  assert.equal(staleMeta.isVerifiedReady, false);

  const verifiedOnly = filterVerifiedReadyModels(candidates, { requireVerified: true, nowMs });
  assert.equal(verifiedOnly.length, 1);
  assert.equal(verifiedOnly[0].modelId, 'verified-solid');

  // Check rankIntelligenceCandidates with requireVerifiedReadiness: true
  const ranked = rankIntelligenceCandidates(
    { dimensions: { reasoning: 75, planning: 75, execution: 75 } },
    candidates,
    nowMs,
    { requireVerifiedReadiness: true },
  );
  assert.equal(ranked[0].modelId, 'verified-solid');
  assert.equal(ranked[0].available, true);
  assert.equal(ranked[0].readinessEligible, true);
  assert.ok(ranked[0].routingScore > 0);

  // Availability and Intelligence suitability stay independent:
  // genius-untested/stale/failed still show suitability.eligible === true, but available === false and routingScore === 0!
  for (const excludedId of ['genius-untested', 'genius-stale', 'genius-failed-402']) {
    const entry = ranked.find((r) => r.modelId === excludedId);
    assert.equal(entry.suitability.eligible, true, `${excludedId} intelligence suitability should stay independent`);
    assert.equal(entry.available, false, `${excludedId} must not be available`);
    assert.equal(entry.readinessEligible, false);
    assert.equal(entry.routingScore, 0);
  }
});

test('Phase 4/7: Explicit selection enforces readiness and supports owner-only diagnostic override', async () => {
  const nowMs = Date.parse('2026-12-21T12:00:00.000Z');
  const candidates = [
    {
      modelId: 'unverified-model',
      providerId: 'groq',
      alias: 'G1',
      healthy: true,
      readiness: { status: 'untested' },
      dimensions: { reasoning: 95, planning: 95, tool_use: 95, context: 95, execution: 95 },
    },
  ];

  // Blocked without override -> NEURA_NO_VERIFIED_MODEL
  await assert.rejects(
    () =>
      executeNeuraModelRankNode(
        { id: 'exp_1', operation: 'select_model', selectionMode: 'explicit', providerId: 'groq', modelId: 'unverified-model', candidates },
        { principal: OWNER_PRINCIPAL, env: { MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1' }, now: nowMs },
      ),
    (err) => err instanceof NeuraWorkflowError && err.code === NEURA_ERROR_CODES.NO_VERIFIED_MODEL,
  );

  // Non-owner trying diagnostic override -> NEURA_PERMISSION_DENIED
  await assert.rejects(
    () =>
      executeNeuraModelRankNode(
        {
          id: 'exp_2',
          operation: 'select_model',
          selectionMode: 'explicit',
          providerId: 'groq',
          modelId: 'unverified-model',
          candidates,
          diagnosticOverride: { enabled: true, reason: 'Unauthorized attempt' },
        },
        { principal: NON_OWNER_PRINCIPAL, env: { MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1' }, now: nowMs },
      ),
    (err) => err instanceof NeuraWorkflowError && err.code === NEURA_ERROR_CODES.PERMISSION_DENIED,
  );

  // Owner with explicit diagnostic override + reason -> allowed and audited
  const overridden = await executeNeuraModelRankNode(
    {
      id: 'exp_3',
      operation: 'select_model',
      selectionMode: 'explicit',
      providerId: 'groq',
      modelId: 'unverified-model',
      candidates,
      diagnosticOverride: { enabled: true, reason: 'Live incident diagnostic probe' },
    },
    { principal: OWNER_PRINCIPAL, env: { MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1' }, now: nowMs },
  );
  assert.equal(overridden.ok, true);
  assert.equal(overridden.selectedModel.diagnosticOverrideUsed, true);
  assert.equal(overridden.selectionReceipt.diagnosticOverrideUsed, true);
  assert.equal(overridden.selectionReceipt.diagnosticOverrideReason, 'Live incident diagnostic probe');
});

test('Phase 6/7: Failover exhaustion and post-readiness outage emit redacted structured ProviderFailure diagnostics', async () => {
  const secret = 'gsk_failover_secret_token_77777';
  const deps = {
    executeWeightedInference: async () => {
      const err = new Error(`All AI inference accounts failed (HTTP 429 rate limit with key ${secret})`);
      err.status = 429;
      err.failoverChain = [
        { providerId: 'groq', alias: 'A1', status: 429, error: `Rate limit for ${secret}` },
        { providerId: 'groq', alias: 'A2', status: 503, error: 'Upstream unavailable' },
      ];
      throw err;
    },
  };

  await assert.rejects(
    () =>
      executeNeuraLlmInferenceNode(
        { id: 'inf_fail', operation: 'infer', selectionMode: 'explicit', providerId: 'groq', model: 'llama-3.3-70b', prompt: 'Ping' },
        { principal: OWNER_PRINCIPAL, env: { MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1' }, deps, traceId: 'trace_fail_1' },
      ),
    (err) => {
      assert.ok(err instanceof NeuraWorkflowError);
      assert.equal(err.code, NEURA_ERROR_CODES.INFERENCE_UNAVAILABLE);
      assert.equal(err.details.failure.rateLimited, true);
      assert.equal(err.details.failure.httpStatus, 429);
      assert.equal(err.details.failure.stage, 'inference_execution');
      assert.equal(err.details.failure.traceId, 'trace_fail_1');
      assert.equal(err.details.failoverChain.length, 2);
      assert.equal(JSON.stringify(err.details).includes(secret), false);
      assert.equal(err.message.includes(secret), false);
      return true;
    },
  );
});

// ============================================================================
// PHASE 5 & 8: End-to-End Acceptance Workflow via Techne Workflow Service
//   discover_models -> verify_readiness -> select_model -> infer + debug trail
// ============================================================================

test('Phase 5/8 E2E Acceptance Workflow: Discovery -> Readiness -> Intelligence Spec Scoring -> Selection -> Failover -> Actual Inference -> Debug Trail', async () => {
  // Verify new operations are registered on canonical contract
  assert.ok(NEURA_MODEL_RANK_OPERATIONS.includes('discover_models'));
  assert.ok(NEURA_MODEL_RANK_OPERATIONS.includes('verify_readiness'));
  assert.equal(getNeuraOperationPermission('neura_model_rank', 'discover_models')?.scope, 'atax:read');
  assert.equal(getNeuraOperationPermission('neura_model_rank', 'verify_readiness')?.scope, 'atax:write');

  const secretPrimary = 'gsk_primary_secret_111111';
  const secretBackup = 'gsk_backup_secret_222222';
  const env = {
    AI_KEY_groq__PRIMARY: secretPrimary,
    AI_KEY_groq__BACKUP: secretBackup,
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1',
    __ledgerDb: createMockDb(),
  };

  let primaryInferenceAttempts = 0;

  // Mocked provider network:
  // - Catalogue exposes:
  //   1. `genius-broken-model` (listed in catalogue, 99/100 intelligence score, FAILS inference with 503)
  //   2. `reliable-chat-model` (listed in catalogue, 85/100 intelligence score, PASSES readiness!)
  //   3. `whisper-audio-only` (non-chat, filtered out)
  // - During final inference node: PRIMARY returns 429, automatic failover to BACKUP succeeds!
  const mockFetcher = async (url, init = {}) => {
    const auth = init?.headers?.Authorization || init?.headers?.authorization || '';
    if (String(url).includes('api.groq.com/openai/v1/models')) {
      return jsonResponse({
        data: [
          { id: 'genius-broken-model' },
          { id: 'reliable-chat-model' },
          { id: 'whisper-audio-only' },
        ],
      });
    }
    if (String(url).includes('api.groq.com/openai/v1/chat/completions')) {
      const body = JSON.parse(init.body || '{}');
      const promptText = body.messages?.map((m) => m.content).join('\n') || '';
      const isReadinessProbe = promptText.includes('this is a test message.');

      if (body.model === 'genius-broken-model') {
        return jsonResponse({ error: { message: 'Model currently overloaded' } }, 503);
      }
      if (isReadinessProbe && body.model === 'reliable-chat-model') {
        return jsonResponse({ choices: [{ message: { content: 'reliable-chat-model is ready!' } }] });
      }
      // Actual final LLM inference with failover: PRIMARY hits 429, BACKUP succeeds
      if (!isReadinessProbe && body.model === 'reliable-chat-model') {
        if (auth.includes(secretPrimary)) {
          primaryInferenceAttempts += 1;
          return jsonResponse({ error: { message: 'Rate limit exceeded on PRIMARY' } }, 429, { 'retry-after': '10' });
        }
        if (auth.includes(secretBackup)) {
          return jsonResponse({
            choices: [{ message: { content: 'E2E_ACCEPTED: Verified model answered after failover.' } }],
            usage: { prompt_tokens: 18, completion_tokens: 12 },
          });
        }
      }
      return jsonResponse({ error: 'Not found' }, 404);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  // Catalog with intelligence profiles (genius-broken-model has 99/100 score; reliable-chat-model has 85/100)
  const catalogWithScores = [
    {
      modelId: 'groq/genius-broken-model',
      runtimeModelId: 'genius-broken-model',
      providerId: 'groq',
      isFreeTier: true,
      healthy: true,
      dimensions: { reasoning: 99, planning: 99, tool_use: 99, context: 99, execution: 99 },
      domainTags: ['neura'],
      requiredCapabilities: ['chat'],
    },
    {
      modelId: 'groq/reliable-chat-model',
      runtimeModelId: 'reliable-chat-model',
      providerId: 'groq',
      isFreeTier: true,
      healthy: true,
      dimensions: { reasoning: 85, planning: 84, tool_use: 82, context: 86, execution: 85 },
      domainTags: ['neura'],
      requiredCapabilities: ['chat'],
    },
  ];

  const moduleAdapters = createDefaultModuleAdapterRegistry({
    neuraDeps: {
      listCatalogModels: async () => catalogWithScores,
    },
  });

  // Verify default-module-adapters bug fix: neura_model_rank operations list real operations (not catalog object keys)
  const catalog = moduleAdapters.describeCatalog();
  assert.ok(catalog.categories.neura.operations.neura_model_rank.includes('discover_models'));
  assert.ok(catalog.categories.neura.operations.neura_model_rank.includes('verify_readiness'));
  assert.ok(catalog.categories.neura.operations.neura_model_rank.includes('select_model'));
  assert.equal(catalog.categories.neura.operations.neura_model_rank.includes('kind'), false);

  const workflowService = createCapabilityWorkflowService({
    moduleAdapterRegistry: moduleAdapters,
  });

  const composed = await workflowService.composeWorkflow({
    db: env.__ledgerDb,
    principal: OWNER_PRINCIPAL,
    name: 'Neura E2E Live Readiness Acceptance Workflow',
    definition: {
      nodes: [
        {
          id: 'n_discover',
          kind: 'neura_model_rank',
          operation: 'discover_models',
          input: { providerId: 'groq' },
          checkpoints: { input: true, output: true },
        },
        {
          id: 'n_readiness',
          kind: 'neura_model_rank',
          operation: 'verify_readiness',
          input: { providerId: 'groq', concurrency: 2 },
          checkpoints: { input: true, output: true },
        },
        {
          id: 'n_select',
          kind: 'neura_model_rank',
          operation: 'select_model',
          selectionMode: 'policy',
          intelligenceSpec: {
            dimensions: { reasoning: 80, planning: 75, execution: 75 },
            domainTags: ['neura'],
            requiredCapabilities: ['chat'],
          },
          input: {
            readinessReport: { fromNode: 'n_readiness', path: 'readinessReport' },
          },
          checkpoints: { input: true, output: true },
        },
        {
          id: 'n_infer',
          kind: 'neura_llm_inference',
          operation: 'infer',
          selectionMode: 'upstream_selection',
          input: {
            selectedModel: { fromNode: 'n_select', path: 'selectedModel' },
            selectionReceipt: { fromNode: 'n_select', path: 'selectionReceipt' },
            prompt: 'Confirm end-to-end acceptance test.',
          },
          checkpoints: { input: true, output: true },
        },
      ],
      edges: [
        { source: 'n_discover', target: 'n_readiness' },
        { source: 'n_readiness', target: 'n_select' },
        { source: 'n_select', target: 'n_infer' },
      ],
    },
  });

  const wfId = composed.workflowId || composed.workflow?.id;
  assert.ok(wfId, 'composeWorkflow must return workflowId');
  const executed = await workflowService.executeWorkflow({
    db: env.__ledgerDb,
    principal: OWNER_PRINCIPAL,
    workflowId: wfId,
    env,
    fetcher: mockFetcher,
  });

  assert.equal(executed.status, 'completed', JSON.stringify(executed.failure));

  // Inspect complete workflow debug trail
  const debug = await workflowService.debugWorkflowRun({
    db: env.__ledgerDb,
    principal: OWNER_PRINCIPAL,
    workflowId: wfId,
    runId: executed.runId || executed.run?.id,
    includeEdgeData: true,
    includeCheckpoints: true,
  });
  assert.ok(debug && Array.isArray(debug.nodes) && debug.nodes.length === 4);

  const getNodeOut = (id) => {
    const n = debug.nodes.find((x) => x.nodeId === id);
    return n?.output?.payload || n?.output || null;
  };
  const discoverOut = getNodeOut('n_discover');
  const readinessOut = getNodeOut('n_readiness');
  const selectOut = getNodeOut('n_select');
  const inferOut = getNodeOut('n_infer');

  // 1. Discovery found both chat models and skipped whisper-audio-only
  assert.equal(discoverOut.chatCapableModels.length, 4); // 2 chat models x 2 accounts
  assert.equal(discoverOut.discovery.skippedNonChatCount, 2); // 1 non-chat x 2 accounts

  // 2. Readiness verified reliable-chat-model and marked genius-broken-model unavailable
  assert.equal(readinessOut.readyModels.length, 1);
  assert.equal(readinessOut.readyModels[0].runtimeModelId, 'reliable-chat-model');
  assert.equal(readinessOut.unavailableModels.length, 1);
  assert.equal(readinessOut.unavailableModels[0].runtimeModelId, 'genius-broken-model');

  // 3. Genius 99/100 model was excluded by readiness gate; reliable-chat-model was selected
  assert.equal(selectOut.selectedModel.runtimeModelId, 'reliable-chat-model');
  assert.equal(selectOut.selectionReceipt.readinessStatus, 'ready');
  const brokenRanked = selectOut.rankedCandidates.find((c) => c.runtimeModelId === 'genius-broken-model');
  assert.equal(brokenRanked.available, false);
  assert.equal(brokenRanked.readinessEligible, false);
  assert.equal(brokenRanked.routingScore, 0);

  // 4. Final inference actually responded AND failover worked (PRIMARY 429 -> BACKUP 200)
  assert.equal(inferOut.text, 'E2E_ACCEPTED: Verified model answered after failover.');
  assert.equal(inferOut.selectionReceipt.runtimeModelId, 'reliable-chat-model');
  assert.ok(primaryInferenceAttempts >= 1 || inferOut.alias === 'BACKUP');

  // 5. Zero secrets anywhere in workflow debug trace
  const debugStr = JSON.stringify(debug);
  assert.equal(debugStr.includes(secretPrimary), false);
  assert.equal(debugStr.includes(secretBackup), false);
});
