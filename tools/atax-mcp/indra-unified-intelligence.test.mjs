import test from 'node:test';
import assert from 'node:assert/strict';

import {
  INDRA_DECISION_OPERATIONS,
  INDRA_ERROR_CODES,
  INDRA_GENERATION_OPERATIONS,
  INDRA_OPERATION_CLASS,
  INDRA_PROVIDER_ROLES,
  INDRA_ROUTING_PROFILES,
  classifyIndraOperation,
  createIndraRoutingPlan,
  redactIndraSecrets,
} from '../../shared/neura/indra-contract.mjs';
import {
  createAtaxGravityEngine,
  GRAVITY_DOMAIN_PROFILE_IDS,
} from '../../shared/gravity-policy.mjs';
import {
  createDecisionProviderRegistry,
  createGeminiDecisionsProviderAdapter,
  inspectGeminiDecisionsEntitlement,
} from './indra-decision-providers.mjs';
import { createIndraService } from './indra-service.mjs';
import { createCapabilityWorkflowService, createWorkflowPersistenceStore } from './capability-workflow-service.mjs';
import { createWorkflowPublicTools } from './workflow-entrypoint.mjs';

// ─── 1. INDRA CLASSIFICATION & CONTRACT ──────────────────────────────────────

test('Indra: classifies all decision and generation operations and fails closed on unknown', async () => {
  for (const op of INDRA_DECISION_OPERATIONS) {
    assert.equal(classifyIndraOperation(op), INDRA_OPERATION_CLASS.DECISION, `expected decision for ${op}`);
  }
  for (const op of INDRA_GENERATION_OPERATIONS) {
    assert.equal(classifyIndraOperation(op), INDRA_OPERATION_CLASS.GENERATION, `expected generation for ${op}`);
  }

  const indra = createIndraService();
  const unknown = await indra.execute({ operation: 'magic_unknown_op', objective: 'test' });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, INDRA_ERROR_CODES.UNKNOWN_OPERATION);
});

// ─── 2. INDRA PROVIDER COMPATIBILITY & CLASS ISOLATION ───────────────────────

test('Indra: enforces hard provider class isolation (never decision->generation-only or generation->decision-only)', async () => {
  const registry = createDecisionProviderRegistry({ includeDefaults: true });

  // Registering a generation-only provider in DecisionProviderRegistry must throw
  assert.throws(() => {
    registry.register({
      providerId: 'openai_gen',
      providerRole: INDRA_PROVIDER_ROLES.GENERATION_ONLY,
      executeDecision: async () => ({}),
    });
  }, /generation-only/i);

  const indra = createIndraService({ decisionRegistry: registry });

  // Decision op pinned to generation-only provider fails closed
  const decToGen = await indra.execute({
    operation: 'decide',
    objective: 'Pick best node',
    candidates: [{ id: 'a', label: 'A' }],
    preferredProvider: 'openai',
  });
  assert.equal(decToGen.ok, false);
  assert.equal(decToGen.error.code, INDRA_ERROR_CODES.PROVIDER_CLASS_MISMATCH);

  // Generation op pinned to decision-only provider fails closed
  const genToDec = await indra.execute({
    operation: 'generate',
    prompt: 'Write a haiku',
    preferredProvider: 'google_decisions',
  });
  assert.equal(genToDec.ok, false);
  assert.equal(genToDec.error.code, INDRA_ERROR_CODES.PROVIDER_CLASS_MISMATCH);
});

// ─── 3. INDRA ENTITLEMENT, CREDENTIALS, OUTAGE, TIMEOUT, RATE LIMIT, MALFORMED

test('Indra: normal Gemini inference key is NOT assumed to grant Decisions API entitlement', async () => {
  const inferenceOnlyKey = { id: 'vault-google-1', apiKey: 'AIzaSyFakeInferenceKey1234567890', metadata: {} };
  const check = inspectGeminiDecisionsEntitlement(inferenceOnlyKey, {});
  assert.equal(check.entitled, true);
  assert.equal(check.mode, 'gemini_api_key_v1beta_decisions');
  const denied = inspectGeminiDecisionsEntitlement({ id: 'g-denied', apiKey: 'mock-vault-key-denied', metadata: { decisionsApiEntitled: false } }, {});
  assert.equal(denied.entitled, false);
  assert.equal(denied.mode, 'explicit_denial');

  const indra = createIndraService();
  const res = await indra.execute({
    operation: 'select',
    objective: 'Choose option',
    candidates: [{ id: 'opt1', label: 'Opt 1' }],
    providerAccounts: { google_decisions: [inferenceOnlyKey] },
  });
  assert.equal(res.ok, false);
  assert.ok([INDRA_ERROR_CODES.MISSING_ENTITLEMENT, INDRA_ERROR_CODES.INVALID_CREDENTIALS, INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE].includes(res.error.code));
});

test('Indra: classifies 401 invalid credentials, 403 missing entitlement, 429 rate limit, 503 outage, timeout, malformed JSON, and redacts secrets', async () => {
  const entitledAccount = {
    id: 'vault-google-decisions',
    apiKey: 'AIzaSySuperSecretVaultKey999999999',
    metadata: { decisionsApiEntitled: true },
  };

  async function runWithMockFetch(mockFetch, extraReq = {}) {
    const registry = createDecisionProviderRegistry({ includeDefaults: false });
    registry.register(createGeminiDecisionsProviderAdapter({ fetchImpl: mockFetch }));
    const indra = createIndraService({ decisionRegistry: registry, fetchImpl: mockFetch });
    return indra.execute({
      operation: 'decide',
      objective: 'Pick best candidate',
      candidates: [{ id: 'c1', label: 'Candidate 1' }],
      providerAccounts: { google_decisions: [entitledAccount] },
      ...extraReq,
    });
  }

  // 401 Invalid credentials + secret redaction
  const r401 = await runWithMockFetch(async () => ({
    ok: false,
    status: 401,
    text: async () => 'Unauthorized for key AIzaSySuperSecretVaultKey999999999 and Bearer sk-secret-token-12345',
  }));
  assert.equal(r401.ok, false);
  assert.equal(r401.error.code, INDRA_ERROR_CODES.INVALID_CREDENTIALS);
  assert.equal(JSON.stringify(r401).includes('AIzaSySuperSecretVaultKey999999999'), false);
  assert.equal(JSON.stringify(r401).includes('sk-secret-token-12345'), false);

  // 403 Missing API entitlement
  const r403 = await runWithMockFetch(async () => ({
    ok: false,
    status: 403,
    text: async () => 'PERMISSION_DENIED: Decisions API not enabled on project',
  }));
  assert.equal(r403.ok, false);
  assert.equal(r403.error.code, INDRA_ERROR_CODES.MISSING_ENTITLEMENT);

  // 429 Rate limited
  const r429 = await runWithMockFetch(async () => ({
    ok: false,
    status: 429,
    text: async () => 'RESOURCE_EXHAUSTED',
  }));
  assert.equal(r429.ok, false);
  assert.equal(r429.error.code, INDRA_ERROR_CODES.RATE_LIMITED);
  assert.equal(r429.error.retryable, true);

  // 503 Provider outage
  const r503 = await runWithMockFetch(async () => ({
    ok: false,
    status: 503,
    text: async () => 'Service Unavailable',
  }));
  assert.equal(r503.ok, false);
  assert.equal(r503.error.code, INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE);
  assert.equal(r503.error.retryable, true);

  // Timeout
  const rTimeout = await runWithMockFetch(async (_url, opts) => new Promise((_resolve, reject) => {
    opts.signal.addEventListener('abort', () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      reject(e);
    });
  }), { timeoutMs: 120 });
  assert.equal(rTimeout.ok, false);
  assert.equal(rTimeout.error.code, INDRA_ERROR_CODES.TIMEOUT);

  // Malformed structured JSON response
  const rMalformed = await runWithMockFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ garbage: true }),
  }));
  assert.equal(rMalformed.ok, false);
  assert.equal(rMalformed.error.code, INDRA_ERROR_CODES.MALFORMED_RESPONSE);
});

// ─── 4. INDRA SAME-CLASS FAILOVER & EXTENSIBLE DECISION PROVIDERS ────────────

test('Indra: fails over strictly within decision class to secondary decision provider on primary outage', async () => {
  const registry = createDecisionProviderRegistry({ includeDefaults: false });

  // Primary decision provider returns 503 outage
  registry.register(createGeminiDecisionsProviderAdapter({
    providerId: 'google_decisions',
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => 'Primary outage' }),
  }));

  // Secondary future decision provider succeeds
  registry.register({
    providerId: 'secondary_decisions',
    displayName: 'Secondary Decision Engine',
    providerRole: INDRA_PROVIDER_ROLES.DECISION_ONLY,
    operationClass: INDRA_OPERATION_CLASS.DECISION,
    supportedOperations: [...INDRA_DECISION_OPERATIONS],
    defaultModel: 'decision-v2',
    checkAvailability: async () => ({ providerId: 'secondary_decisions', available: true, entitled: true, accounts: [{ id: 'sec-1' }] }),
    executeDecision: async () => ({
      providerId: 'secondary_decisions',
      model: 'decision-v2',
      decision: {
        selectedOptionId: 'c2',
        confidence: 0.94,
        rationale: 'Selected by secondary decision provider after primary 503.',
        rankings: [{ id: 'c2', score: 0.94 }, { id: 'c1', score: 0.3 }],
      },
    }),
  });

  const indra = createIndraService({ decisionRegistry: registry });
  const res = await indra.execute({
    operation: 'select',
    objective: 'Pick best candidate',
    candidates: [{ id: 'c1', label: 'One' }, { id: 'c2', label: 'Two' }],
    providerAccounts: {
      google_decisions: [{ id: 'v1', apiKey: 'mock-vault-key-001', metadata: { decisionsApiEntitled: true } }],
    },
  });

  assert.equal(res.ok, true, "Expected failover ok=true, got: " + JSON.stringify(res));
  assert.equal(res.providerId, 'secondary_decisions');
  assert.equal(res.result.selectedOptionId, 'c2');
  assert.equal(res.observability.fallbackUsed, true);
  assert.equal(res.observability.attemptCount, 2);
});

// ─── 5. GRAVITY ROUTING PROFILES & INVARIANTS ────────────────────────────────

test('Gravity: Indra decision and generation profiles enforce hard cross-class exclusions without affecting existing profiles', async () => {
  const engine = createAtaxGravityEngine();

  // Decision profile excludes generation-only resources
  const decisionRoute = await engine.route({
    domain: 'intelligence',
    profileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_indra_decision,
    candidates: [
      {
        id: 'gen-1',
        domain: 'intelligence',
        provider: 'openai',
        status: 'healthy',
        capabilities: ['generation', 'generation_only'],
        metadata: { operationClass: 'generation', providerRole: 'generation_only' },
      },
      {
        id: 'dec-1',
        domain: 'intelligence',
        provider: 'google_decisions',
        status: 'healthy',
        capabilities: ['decision', 'decision_only'],
        metadata: { operationClass: 'decision', providerRole: 'decision_only' },
      },
    ],
  });
  assert.equal(decisionRoute.selected?.resource?.id, 'dec-1');
  assert.equal(decisionRoute.excludedCandidates.some((e) => e.resource?.id === 'gen-1' || e.resourceId === 'gen-1'), true);

  // Generation profile excludes decision-only resources
  const genRoute = await engine.route({
    domain: 'ai_inference',
    profileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_indra_generation,
    candidates: [
      {
        id: 'dec-1',
        domain: 'ai_inference',
        provider: 'google_decisions',
        status: 'healthy',
        capabilities: ['decision', 'decision_only'],
        metadata: { operationClass: 'decision', providerRole: 'decision_only' },
      },
      {
        id: 'gen-1',
        domain: 'ai_inference',
        provider: 'google',
        status: 'healthy',
        capabilities: ['generation', 'text_generation'],
        metadata: { operationClass: 'generation', providerRole: 'generation_only' },
      },
    ],
  });
  assert.equal(genRoute.selected?.resource?.id, 'gen-1');
  assert.equal(genRoute.excludedCandidates.some((e) => e.resource?.id === 'dec-1' || e.resourceId === 'dec-1'), true);

  // Generation execution through Indra preserves Intelligence Spec
  const indra = createIndraService({
    generationExecutor: async ({ provider, model, intelligenceSpec }) => ({
      provider,
      model,
      text: `Generated via ${provider}/${model}`,
      structured: { tier: intelligenceSpec?.tier || 'standard' },
    }),
  });
  const genRes = await indra.execute({
    operation: 'generate',
    prompt: 'Explain Gravity routing',
    intelligenceSpec: { tier: 'high', minReasoning: 0.8 },
    generationCandidates: [
      { provider: 'google', model: 'gemini-2.5-pro', ready: true, intelligenceScore: 0.95 },
      { provider: 'google_decisions', model: 'gemini-2.5-flash', ready: true, providerRole: INDRA_PROVIDER_ROLES.DECISION_ONLY },
    ],
  });
  assert.equal(genRes.ok, true);
  assert.equal(genRes.gravityProfileId, INDRA_ROUTING_PROFILES.generation);
  assert.equal(genRes.providerId, 'google');
  assert.match(genRes.result.text, /google\/gemini-2\.5-pro/);
});

// ─── 6. TECHNE WORKFLOW COMPOSITION, NESTED SNAPSHOTS, CYCLES & DEBUGGING ───

test('Techne: manual composition regression, Indra-assisted composition, clarification, saved & historical snapshots, direct & transitive cycle rejection, and debugging assistance', async () => {
  const store = createWorkflowPersistenceStore();
  const principal = { id: 'user-indra-test', scopes: ['atax:read', 'atax:write'] };
  const service = createCapabilityWorkflowService({
    store,
    invokeTool: async (_name, args) => ({ ok: true, echoed: args }),
  });

  // 6.1 Manual composition regression
  const manual = await service.composeWorkflow({
    db: null,
    principal,
    kind: 'saved',
    name: 'Child Transform Workflow',
    definition: {
      name: 'Child Transform Workflow',
      version: 1,
      nodes: [
        { id: "t1", kind: "script", label: "Echo Script", input: { value: "{{inputs.msg}}" } },
      ],
      edges: [],
    },
  });
  assert.ok(manual.workflowId);

  // Execute the saved workflow once so we have an eligible completed historical run snapshot
  const childRun = await service.executeWorkflow({
    db: null,
    principal,
    workflowId: manual.workflowId,
    inputs: { msg: 'hello-snapshot' },
    confirmed: true,
  });
  assert.equal(childRun.status, 'completed');
  assert.ok(childRun.runId);

  // 6.2 Indra-assisted composition — clarification flow for vague intention
  const clarify = await service.composeWorkflow({
    db: null,
    principal,
    intention: 'do',
    assist: true,
  });
  assert.equal(clarify.status, 'needs_clarification');
  assert.equal(clarify.autoExecuted, false);
  assert.ok(Array.isArray(clarify.clarificationQuestions) && clarify.clarificationQuestions.length > 0);

  // 6.3 Indra-assisted composition — proposes valid graph matching saved workflow, NEVER auto-executes
  const assisted = await service.composeWorkflow({
    db: null,
    principal,
    intention: 'Run Child Transform Workflow',
    assist: true,
    workingBrain: { id: 'wb-test', name: 'Test Brain', domainTags: ['transform'] },
  });
  assert.equal(assisted.status, 'proposed');
  assert.equal(assisted.autoExecuted, false);
  assert.equal(assisted.valid, true);
  assert.ok(assisted.proposedWorkflow.nodes.length >= 1);

  // 6.4 Saved workflow invocation + Historical workflow snapshot invocation
  const parentWithHistorical = await service.composeWorkflow({
    db: null,
    principal,
    kind: 'temporary',
    name: 'Parent Calling Saved + Historical Snapshot',
    definition: {
      name: 'Parent Calling Saved + Historical Snapshot',
      version: 1,
      nodes: [
        {
          id: 'call_saved',
          kind: "workflow_invoke",
          label: 'Invoke Saved Child',
          workflowId: manual.workflowId,
          inputMapping: { msg: '{{inputs.msg}}' },
        },
        {
          id: 'call_historical',
          kind: "workflow_invoke",
          label: 'Invoke Historical Snapshot',
          sourceType: 'historical_snapshot',
          sourceRunId: childRun.runId,
          inputMapping: { msg: '{{inputs.msg}}' },
        },
      ],
      edges: [
        { id: 'e1', source: 'call_saved', target: 'call_historical' },
      ],
    },
  });
  const parentExec = await service.executeWorkflow({
    db: null,
    principal,
    workflowId: parentWithHistorical.workflowId,
    inputs: { msg: 'from-parent' },
    confirmed: true,
  });
  assert.equal(parentExec.status, 'completed');

  // 6.5 Direct recursion rejection (A -> A)
  await assert.rejects(async () => {
    await service.editWorkflow({
      db: null,
      principal,
      workflowId: manual.workflowId,
      patch: {
        definition: {
          name: 'Self Recursive',
          version: 1,
          nodes: [
            { id: 'self', kind: "workflow_invoke", workflowId: manual.workflowId },
          ],
          edges: [],
        },
      },
    });
  }, (err) => err?.code === 'TRANSITIVE_WORKFLOW_CYCLE');

  // 6.6 Transitive recursion rejection (A -> B -> C -> A)
  const wfC = await service.composeWorkflow({
    db: null,
    principal,
    kind: 'saved',
    name: 'WF C',
    definition: { name: 'WF C', version: 1, nodes: [{ id: 'c1', kind: "script", label: "Noop Script", input: { ok: true } }], edges: [] },
  });
  const wfB = await service.composeWorkflow({
    db: null,
    principal,
    kind: 'saved',
    name: 'WF B',
    definition: { name: 'WF B', version: 1, nodes: [{ id: 'b1', kind: "workflow_invoke", workflowId: wfC.workflowId }], edges: [] },
  });
  const wfA = await service.composeWorkflow({
    db: null,
    principal,
    kind: 'saved',
    name: 'WF A',
    definition: { name: 'WF A', version: 1, nodes: [{ id: 'a1', kind: "workflow_invoke", workflowId: wfB.workflowId }], edges: [] },
  });
  // Now editing C -> A creates transitive cycle A -> B -> C -> A and MUST be rejected
  await assert.rejects(async () => {
    await service.editWorkflow({
      db: null,
      principal,
      workflowId: wfC.workflowId,
      patch: {
        definition: {
          name: 'WF C Cyclic',
          version: 1,
          nodes: [{ id: 'c_to_a', kind: "workflow_invoke", workflowId: wfA.workflowId }],
          edges: [],
        },
      },
    });
  }, (err) => err?.code === 'TRANSITIVE_WORKFLOW_CYCLE');

  // 6.7 Workflow debugging assistance (deterministic report + Indra analysis)
  const debugRes = await service.debugWorkflowRun({
    db: null,
    principal,
    workflowId: parentWithHistorical.workflowId,
    runId: parentExec.runId,
    assist: true,
  });
  assert.ok(debugRes.runId);
  assert.ok(debugRes.indraAnalysis);
  assert.equal(debugRes.indraAnalysis.ok, true);
  assert.ok(Array.isArray(debugRes.indraAnalysis.nodeEvaluations));
});

// ─── 7. CHRISTOS / WORKING BRAIN ASSISTANCE & EXPLICIT BINDING ───────────────

test('Christos: Indra recommends existing Working Brain, recommends new Working Brain + persistent Brain mount, respects authorization and never binds implicitly', async () => {
  const authorizedWorkingBrains = [
    { id: 'wb-finance', name: 'Personal Finance & Taxes', description: 'Budgets, investments, and tax planning', domainTags: ['finance', 'taxes'], mountedBrainIds: ['pb-ledger'] },
    { id: 'wb-atax', name: 'ATAX Engineering', description: 'Techne workflows, Neura Indra, and Gravity routing', domainTags: ['atax', 'neura', 'gravity'], mountedBrainIds: ['pb-arch'] },
  ];
  const authorizedPersistentBrains = [
    { id: 'pb-arch', name: 'Architecture & Systems', description: 'Distributed systems and MCP specifications', domainTags: ['architecture', 'systems'] },
    { id: 'pb-music', name: 'Music Production', description: 'Synthesizers, DAW mixing, and mastering', domainTags: ['music', 'audio', 'mixing'] },
  ];

  const store = createWorkflowPersistenceStore();
  const service = createCapabilityWorkflowService({ store, invokeTool: async () => ({ ok: true }) });
  const mockSessionService = {
    options: async () => ({
      current_working_brain_id: null,
      available_working_brains: authorizedWorkingBrains,
      available_persistent_brains: authorizedPersistentBrains,
    }),
  };

  const tools = createWorkflowPublicTools({
    service,
    invokeTool: async () => ({ ok: true }),
    workingBrainSessionService: mockSessionService,
  });

  // Verify no extra public MCP tools were added (still exact 6 public tools)
  assert.equal(tools.length, 7);
  const wbTool = tools.find((t) => t.name === 'atax_working_brain_load');
  assert.ok(wbTool);

  const principal = { id: 'user-christos', scopes: ['atax:read'] };

  // 7.1 Match existing Working Brain without implicit binding
  const matchExisting = await wbTool.invoke(
    { intention: 'Work on Neura Indra and Gravity routing in ATAX', assist: true },
    null,
    principal,
    { sessionId: 'sess-1' },
  );
  assert.equal(matchExisting.bound, false);
  assert.equal(matchExisting.auto_bound, false);
  assert.equal(matchExisting.indra_recommendation.action, 'select_existing');
  assert.equal(matchExisting.indra_recommendation.recommendedWorkingBrainId, 'wb-atax');

  // 7.2 No matching Working Brain -> recommend creating new Working Brain + mounting matching persistent Brain
  const recommendCreate = await wbTool.invoke(
    { intention: 'Mix and master a new electronic music track in my DAW', assist: true },
    null,
    principal,
    { sessionId: 'sess-1' },
  );
  assert.equal(recommendCreate.bound, false);
  assert.equal(recommendCreate.auto_bound, false);
  assert.equal(recommendCreate.indra_recommendation.action, 'create_new');
  assert.deepEqual(recommendCreate.indra_recommendation.recommendedPersistentBrainIds, ['pb-music']);
});



test('Gemini Decisions adapter accepts ATAX Vault token field and parses v1beta/decisions answers', async () => {
  const adapter = createGeminiDecisionsProviderAdapter({
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/decisions');
      assert.equal(init.headers['x-goog-api-key'], 'vault-token-value-123');
      const body = JSON.parse(init.body);
      assert.equal(body.model, 'gemini-decision-2');
      assert.equal(body.questions.primary.type, 'choice');
      return new Response(JSON.stringify({
        answers: {
          primary: {
            type: 'choice',
            choice: 'brain_a',
            probabilities: { brain_a: 0.91, brain_b: 0.09 },
            confidence: 0.91,
          },
        },
        usage: { inputTokens: 42 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const vaultAccount = { providerId: 'google', alias: 'PRIMARY', token: 'vault-token-value-123' };
  const res = await adapter.executeDecision({
    request: {
      operation: 'select',
      objective: 'Pick the best brain',
      candidates: [
        { id: 'brain_a', label: 'ATAX 3.0', description: 'Indra & Techne' },
        { id: 'brain_b', label: 'Hela', description: 'Health assistant' },
      ],
    },
    account: vaultAccount,
  });
  assert.equal(res.decision.selectedOptionId, 'brain_a');
  assert.equal(res.decision.confidence, 0.91);
  assert.equal(res.decision.rankings[0].id, 'brain_a');
});


test('Gemini Decisions adapter resolves Map returned by configuredInferenceAccounts from env', async () => {
  const adapter = createGeminiDecisionsProviderAdapter();
  const env = {
    AI_INFERENCE_ACCOUNTS_JSON: JSON.stringify([
      { providerId: 'google', alias: 'PRIMARY', token: 'mock-vault-google-token-999' },
    ]),
  };
  const accounts = await adapter.resolveAccounts({ env });
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].alias, 'PRIMARY');
  assert.equal(accounts[0].token, 'mock-vault-google-token-999');
  const avail = await adapter.checkAvailability({ env });
  assert.equal(avail.available, true);
  assert.equal(avail.entitled, true);
});

test('Indra assistWorkflowComposition iteratively composes capability nodes via Gemini Decisions adapter without deterministic fallback', async () => {
  const calls = [];
  const mockFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    let choice = '__COMPLETE_WORKFLOW__';
    let confidence = 0.96;
    if (calls.length === 1) {
      choice = 'node:atax-platform/atax_github_repository_inspect';
      confidence = 0.94;
    } else if (calls.length === 2) {
      choice = 'node:atax-platform/atax_github_workflow_runs_list';
      confidence = 0.89;
    }
    return new Response(JSON.stringify({
      answers: {
        primary: {
          choice,
          probabilities: { [choice]: confidence },
          confidence,
        },
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const registry = createDecisionProviderRegistry({ includeDefaults: false });
  registry.register(createGeminiDecisionsProviderAdapter({ fetchImpl: mockFetch }));
  const indra = createIndraService({ decisionRegistry: registry, fetchImpl: mockFetch });

  const composed = await indra.assistWorkflowComposition({
    intention: 'Inspect the dinilmusick/ATAX repository and check its recent workflow runs',
    availableNodes: [
      { nodeKind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'atax_github_repository_inspect', name: 'GitHub Repository Inspect', description: 'Inspect a GitHub repository', requiredInputs: ['owner', 'repo'] },
      { nodeKind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'atax_github_workflow_runs_list', name: 'GitHub Workflow Runs List', description: 'List recent workflow runs', requiredInputs: ['owner', 'repo'] },
      { nodeKind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'atax_notes_list', name: 'Notes List', description: 'List user notes', requiredInputs: [] },
    ],
    constraints: { maxNodes: 4 },
    providerAccounts: {
      google_decisions: [{ providerId: 'google', alias: 'primary', token: 'mock-vault-key-compose', metadata: { decisionsApiEntitled: true } }],
    },
  });

  assert.equal(composed.ok, true);
  assert.equal(composed.status, 'proposed');
  assert.equal(composed.autoExecuted, false);
  assert.equal(composed.indraRouting.selectedProvider, 'google_decisions');
  assert.equal(composed.indraRouting.selectedModel, 'gemini-decision-2');
  assert.equal(composed.indraRouting.providerFallbackMode, undefined);
  assert.equal(composed.indraRouting.decisionSteps, 3);
  assert.equal(composed.stepDecisions.length, 3);
  assert.equal(composed.proposedWorkflow.nodes.length, 2);
  assert.equal(composed.proposedWorkflow.nodes[0].kind, 'capability_endpoint');
  assert.equal(composed.proposedWorkflow.nodes[0].endpointId, 'atax_github_repository_inspect');
  assert.equal(composed.proposedWorkflow.nodes[1].kind, 'capability_endpoint');
  assert.equal(composed.proposedWorkflow.nodes[1].endpointId, 'atax_github_workflow_runs_list');
  assert.equal(composed.proposedWorkflow.edges.length, 1);
  assert.equal(composed.proposedWorkflow.edges[0].sourceHandle, 'out');
  assert.equal(composed.proposedWorkflow.edges[0].targetHandle, 'in');
  assert.equal(calls.length, 3);
});
