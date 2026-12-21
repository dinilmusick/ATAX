import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NEURA_NODE_CATEGORY,
  NEURA_BRAIN_CONTEXT_NODE_KIND,
  NEURA_MODEL_RANK_NODE_KIND,
  NEURA_LLM_INFERENCE_NODE_KIND,
  NEURA_INTELLIGENCE_NODE_KIND,
  NEURA_WORKFLOW_NODE_KINDS,
  NEURA_ERROR_CODES,
  NEURA_NODE_PORT_COMPATIBILITY,
  isNeuraNodeKind,
  getNeuraOperationPermission,
  validateNeuraNode,
  validateNeuraPortCompatibility,
} from '../../shared/neura/contract.mjs';

import {
  NeuraWorkflowError,
  normalizeCrossModuleContextInput,
  executeNeuraBrainContextNode,
  executeNeuraModelRankNode,
  executeNeuraLlmInferenceNode,
  executeNeuraIntelligenceNode,
  createNeuraWorkflowNodeRegistry,
} from './neura-workflow-adapters.mjs';

const OWNER_PRINCIPAL = { id: 'owner-1', role: 'owner', scopes: ['atax:read', 'atax:write'] };
const READ_ONLY_PRINCIPAL = { id: 'reader-1', role: 'viewer', scopes: ['atax:read'] };
const NON_OWNER_WRITER = { id: 'writer-2', role: 'contributor', scopes: ['atax:read', 'atax:write'] };

const SAMPLE_WORKING_BRAINS = [
  {
    id: 'working-alpha',
    name: 'ATAX 3.0 Neura',
    description: 'Intelligence routing, model ranking, and workflow adapters',
    scopeKey: 'visions:working:working-alpha',
    domainTags: ['neura', 'intelligence', 'workflow'],
  },
  {
    id: 'working-beta',
    name: 'Hydra Storage',
    description: 'Mirroring, buckets, and database storage shards',
    scopeKey: 'visions:working:working-beta',
    domainTags: ['hydra', 'storage', 'r2'],
  },
];

const FRESH_READINESS = { status: 'ready', testedAt: new Date().toISOString() };
const SAMPLE_MODEL_CATALOG = [
  {
    modelId: 'openai/gpt-oss-120b',
    providerId: 'groq',
    alias: 'GROQ_FREE_1',
    isFreeTier: true,
    healthy: true,
    quotaRemaining: 0.9,
    readiness: FRESH_READINESS,
    dimensions: { reasoning: 92, planning: 88, tool_use: 85, context: 86, execution: 90 },
    domainTags: ['neura', 'workflow', 'code'],
    requiredCapabilities: ['json', 'tools'],
  },
  {
    modelId: 'meta/llama-3.1-8b-instruct',
    providerId: 'nvidia',
    alias: 'NIM_1',
    isFreeTier: true,
    healthy: true,
    quotaRemaining: 0.95,
    readiness: FRESH_READINESS,
    dimensions: { reasoning: 60, planning: 58, tool_use: 55, context: 70, execution: 65 },
    domainTags: ['neura', 'workflow'],
    requiredCapabilities: ['json'],
  },
  {
    modelId: 'claude-3-5-haiku-latest',
    providerId: 'anthropic',
    alias: 'ANTHROPIC_PAID',
    isFreeTier: false,
    healthy: true,
    quotaRemaining: 1.0,
    readiness: FRESH_READINESS,
    dimensions: { reasoning: 96, planning: 95, tool_use: 94, context: 95, execution: 95 },
    domainTags: ['neura', 'workflow', 'code'],
    requiredCapabilities: ['json', 'tools'],
  },
  {
    modelId: 'unhealthy-model',
    providerId: 'cerebras',
    alias: 'CEREBRAS_DOWN',
    isFreeTier: true,
    healthy: false,
    quotaRemaining: 0,
    readiness: { status: 'unavailable', testedAt: new Date().toISOString(), error: 'Provider down' },
    dimensions: { reasoning: 99, planning: 99, tool_use: 99, context: 99, execution: 99 },
    domainTags: ['neura', 'workflow', 'code'],
    requiredCapabilities: ['json', 'tools'],
  },
];

function createBaseDeps(overrides = {}) {
  return {
    listWorkingBrains: () => SAMPLE_WORKING_BRAINS,
    getWorkingBrain: (id) => SAMPLE_WORKING_BRAINS.find((w) => w.id === id) || null,
    getWorkingBrainViewport: ({ workingBrainId, maxNeighbors }) => ({
      workingBrainId,
      focusedNode: { id: 'goal-neura', title: 'Neura Goal' },
      neighbors: Array.from({ length: Math.min(2, maxNeighbors || 6) }, (_, i) => ({ id: `n_${i}` })),
    }),
    retrieveContext: async ({ working_brain_id, query, max_context_chars }) => ({
      ok: true,
      working_brain: { id: working_brain_id, name: 'ATAX 3.0 Neura' },
      semantic_tags: ['neura', 'workflow'],
      context: {
        summary: `Hydrated bounded context for ${query} (budget ${max_context_chars})`,
        api_key: 'sk-should-be-redacted-1234567890abcdef',
      },
      cache_hit: false,
    }),
    listCatalogModels: async () => SAMPLE_MODEL_CATALOG,
    listInferenceProviders: () => [
      { providerId: 'groq', name: 'Groq', defaultModel: 'openai/gpt-oss-120b', isFreeTier: true, aliases: ['GROQ_FREE_1'] },
      { providerId: 'anthropic', name: 'Anthropic', defaultModel: 'claude-3-5-haiku-latest', isFreeTier: false, aliases: ['ANTHROPIC_PAID'] },
    ],
    isOwnerPrincipal: (_env, principal) => principal?.role === 'owner',
    ...overrides,
  };
}

test('contract validation covers all 4 Neura node kinds, bounds, secrets, and rank/inference boundary', () => {
  assert.equal(NEURA_NODE_CATEGORY, 'neura');
  assert.equal(NEURA_WORKFLOW_NODE_KINDS.length, 4);
  for (const kind of NEURA_WORKFLOW_NODE_KINDS) {
    assert.equal(isNeuraNodeKind(kind), true);
    assert.ok(NEURA_NODE_PORT_COMPATIBILITY[kind]);
  }
  assert.equal(isNeuraNodeKind('ferna_furnace'), false);

  // Valid nodes
  assert.equal(validateNeuraNode({ id: 'b1', kind: NEURA_BRAIN_CONTEXT_NODE_KIND, operation: 'get_context', workingBrainId: 'working-alpha', maxContextChars: 4000 }).valid, true);
  assert.equal(validateNeuraNode({ id: 'r1', kind: NEURA_MODEL_RANK_NODE_KIND, operation: 'select_model', selectionMode: 'policy', intelligenceSpec: { minimum: 75, dimensions: { reasoning: 80 } } }).valid, true);
  assert.equal(validateNeuraNode({ id: 'i1', kind: NEURA_LLM_INFERENCE_NODE_KIND, operation: 'infer', prompt: 'Summarize diff', maxTokens: 512 }).valid, true);
  assert.equal(validateNeuraNode({ id: 'c1', kind: NEURA_INTELLIGENCE_NODE_KIND, operation: 'compose', workingBrainId: 'working-alpha', prompt: 'Analyze architecture', maxContextChars: 8000, maxTokens: 512 }).valid, true);

  // Generic working alias rejected
  const genericBrain = validateNeuraNode({ id: 'b2', kind: NEURA_BRAIN_CONTEXT_NODE_KIND, operation: 'get_context', workingBrainId: 'working' });
  assert.equal(genericBrain.valid, false);

  // Embedded credentials rejected across Neura nodes
  const secretNode = validateNeuraNode({
    id: 'i_sec',
    kind: NEURA_LLM_INFERENCE_NODE_KIND,
    operation: 'infer',
    prompt: 'hello',
    api_key: 'sk-1234567890abcdefghijklmnop',
  });
  assert.equal(secretNode.valid, false);
  assert.equal(secretNode.code, NEURA_ERROR_CODES.SECRET_DETECTED);

  // Strict architectural separation: neura_model_rank rejects inference fields
  const boundaryViolation = validateNeuraNode({
    id: 'r_bad',
    kind: NEURA_MODEL_RANK_NODE_KIND,
    operation: 'rank_models',
    prompt: 'Do not allow inference prompts on ranker',
  });
  assert.equal(boundaryViolation.valid, false);
  assert.equal(boundaryViolation.code, NEURA_ERROR_CODES.RANK_INFERENCE_BOUNDARY_VIOLATION);

  // Bounds rejected
  assert.equal(validateNeuraNode({ id: 'b_bounds', kind: NEURA_BRAIN_CONTEXT_NODE_KIND, operation: 'get_context', maxContextChars: 999999 }).valid, false);
  assert.equal(validateNeuraNode({ id: 'i_bounds', kind: NEURA_LLM_INFERENCE_NODE_KIND, operation: 'infer', prompt: 'x', temperature: 3.5 }).valid, false);
  assert.equal(validateNeuraNode({ id: 'c_bounds', kind: NEURA_INTELLIGENCE_NODE_KIND, operation: 'compose', prompt: 'x', maxTokens: 16 }).valid, false);

  // Permissions metadata reflects read vs write and inference boundary
  assert.equal(getNeuraOperationPermission(NEURA_MODEL_RANK_NODE_KIND, 'select_model').scope, 'atax:read');
  assert.equal(getNeuraOperationPermission(NEURA_MODEL_RANK_NODE_KIND, 'select_model').invokesInference, false);
  assert.equal(getNeuraOperationPermission(NEURA_LLM_INFERENCE_NODE_KIND, 'infer').scope, 'atax:write');
  assert.equal(getNeuraOperationPermission(NEURA_LLM_INFERENCE_NODE_KIND, 'infer').requiresOwnerPrincipal, true);
});

test('neura_brain_context supports explicit & policy selection, hydration with secret redaction, viewport, and write-gated memory', async () => {
  const deps = createBaseDeps({
    storeMemory: async (args) => ({ saved: true, scopeKey: args.scope_key, title: args.title }),
  });

  // Explicit get_context redacts secrets in returned context
  const hydrated = await executeNeuraBrainContextNode(
    { id: 'ctx_1', operation: 'get_context', selectionMode: 'explicit', workingBrainId: 'working-alpha', query: 'neura adapters', maxContextChars: 4000 },
    { principal: READ_ONLY_PRINCIPAL, deps, traceId: 'tr_brain_1' },
  );
  assert.equal(hydrated.ok, true);
  assert.equal(hydrated.outputType, 'neura_brain_context');
  assert.equal(hydrated.workingBrainId, 'working-alpha');
  assert.equal(hydrated.brainContext.context.api_key, '[REDACTED]');
  assert.equal(hydrated.observability.redacted, true);
  assert.equal(hydrated.observability.invokesInference, false);

  // Policy selection chooses Hydra Working Brain by domain tags
  const policyBrain = await executeNeuraBrainContextNode(
    { id: 'ctx_2', operation: 'select_brain', selectionMode: 'policy', domainTags: ['hydra', 'storage'], query: 'mirror buckets' },
    { principal: READ_ONLY_PRINCIPAL, deps },
  );
  assert.equal(policyBrain.workingBrainId, 'working-beta');
  assert.equal(policyBrain.observability.selectionSource, 'policy_domain_match');

  // Viewport inspection
  const vp = await executeNeuraBrainContextNode(
    { id: 'ctx_3', operation: 'viewport', workingBrainId: 'working-alpha', maxNeighbors: 2 },
    { principal: READ_ONLY_PRINCIPAL, deps },
  );
  assert.equal(vp.brainContext.viewport.focusedNode.id, 'goal-neura');

  // Explicit mode without workingBrainId fails with BRAIN_SCOPE_REQUIRED
  await assert.rejects(
    () => executeNeuraBrainContextNode({ id: 'ctx_err', operation: 'get_context', selectionMode: 'explicit' }, { principal: READ_ONLY_PRINCIPAL, deps }),
    (err) => err instanceof NeuraWorkflowError && err.code === NEURA_ERROR_CODES.BRAIN_SCOPE_REQUIRED,
  );

  // store_memory denied for read-only principal, allowed for write principal
  await assert.rejects(
    () => executeNeuraBrainContextNode(
      { id: 'mem_ro', operation: 'store_memory', workingBrainId: 'working-alpha', content: 'Verified finding' },
      { principal: READ_ONLY_PRINCIPAL, deps },
    ),
    (err) => err instanceof NeuraWorkflowError && err.code === NEURA_ERROR_CODES.PERMISSION_DENIED,
  );
  const stored = await executeNeuraBrainContextNode(
    { id: 'mem_rw', operation: 'store_memory', workingBrainId: 'working-alpha', content: 'Verified finding', domainTags: ['neura'] },
    { principal: OWNER_PRINCIPAL, deps },
  );
  assert.equal(stored.brainContext.stored.saved, true);
});

test('neura_model_rank ranks and selects deterministically and NEVER invokes LLM inference', async () => {
  let inferenceCalled = false;
  const deps = createBaseDeps({
    executeWeightedInference: async () => {
      inferenceCalled = true;
      throw new Error('Inference must never be called by neura_model_rank');
    },
  });

  // Policy ranking excludes paid providers by default & excludes unhealthy/under-qualified models
  const selectedFree = await executeNeuraModelRankNode(
    {
      id: 'rank_1',
      operation: 'select_model',
      selectionMode: 'policy',
      intelligenceSpec: {
        dimensions: { reasoning: 85, planning: 80, execution: 80 },
        domainTags: ['neura', 'workflow'],
        requiredCapabilities: ['json', 'tools'],
      },
    },
    { principal: READ_ONLY_PRINCIPAL, deps },
  );
  assert.equal(selectedFree.ok, true);
  assert.equal(selectedFree.invokesInference, false);
  assert.equal(selectedFree.outputType, 'neura_model_selection');
  assert.equal(selectedFree.selectedModel.providerId, 'groq');
  assert.equal(selectedFree.selectedModel.modelId, 'openai/gpt-oss-120b');
  assert.equal(inferenceCalled, false);

  // Enabling includePaid allows higher-fit paid Anthropic model to rank #1
  const selectedPaid = await executeNeuraModelRankNode(
    {
      id: 'rank_2',
      operation: 'select_model',
      selectionMode: 'policy',
      includePaid: true,
      intelligenceSpec: {
        dimensions: { reasoning: 95, planning: 92, tool_use: 90 },
        domainTags: ['neura', 'workflow'],
        requiredCapabilities: ['json', 'tools'],
      },
    },
    { principal: READ_ONLY_PRINCIPAL, deps },
  );
  assert.equal(selectedPaid.selectedModel.providerId, 'anthropic');
  assert.equal(selectedPaid.selectedModel.modelId, 'claude-3-5-haiku-latest');
  assert.equal(inferenceCalled, false);

  // Explicit model selection computes suitability without switching models
  const explicit = await executeNeuraModelRankNode(
    {
      id: 'rank_3',
      operation: 'select_model',
      selectionMode: 'explicit',
      providerId: 'nvidia',
      modelId: 'meta/llama-3.1-8b-instruct',
      intelligenceSpec: { dimensions: { reasoning: 55 } },
    },
    { principal: READ_ONLY_PRINCIPAL, deps },
  );
  assert.equal(explicit.selectedModel.providerId, 'nvidia');
  assert.equal(explicit.selectedModel.suitability.eligible, true);
  assert.equal(explicit.observability.selectionSource, 'explicit_model_choice');

  // No eligible model throws NEURA_NO_ELIGIBLE_MODEL
  await assert.rejects(
    () => executeNeuraModelRankNode(
      {
        id: 'rank_none',
        operation: 'select_model',
        selectionMode: 'policy',
        intelligenceSpec: { requiredCapabilities: ['quantum_teleportation'] },
      },
      { principal: READ_ONLY_PRINCIPAL, deps },
    ),
    (err) => err instanceof NeuraWorkflowError && err.code === NEURA_ERROR_CODES.NO_ELIGIBLE_MODEL,
  );

  // list_models and list_providers work read-only
  const modelsRes = await executeNeuraModelRankNode({ id: 'lm', operation: 'list_models' }, { principal: READ_ONLY_PRINCIPAL, deps });
  assert.equal(modelsRes.totalModels, SAMPLE_MODEL_CATALOG.length);
  const providersRes = await executeNeuraModelRankNode({ id: 'lp', operation: 'list_providers' }, { principal: READ_ONLY_PRINCIPAL, deps });
  assert.equal(providersRes.providers.length, 2);
  assert.equal(inferenceCalled, false);
});

test('neura_llm_inference routes explicit & upstream-ranked models, enforces permissions, bounds output, and classifies failures', async () => {
  const calls = [];
  const deps = createBaseDeps({
    executeWeightedInference: async (args) => {
      calls.push(args);
      return {
        ok: true,
        providerId: args.providerId || 'groq',
        model: args.model || 'openai/gpt-oss-120b',
        alias: args.alias || 'GROQ_FREE_1',
        text: 'Result token Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig ' + 'x'.repeat(300),
        inputTokens: 120,
        outputTokens: 64,
        failoverChain: ['groq:GROQ_FREE_1'],
      };
    },
  });

  // Upstream model selection from neura_model_rank flows cleanly into neura_llm_inference
  const ranked = await executeNeuraModelRankNode(
    {
      id: 'step_rank',
      operation: 'select_model',
      selectionMode: 'policy',
      intelligenceSpec: { dimensions: { reasoning: 85 }, domainTags: ['neura'] },
    },
    { principal: OWNER_PRINCIPAL, deps },
  );

  const inferred = await executeNeuraLlmInferenceNode(
    {
      id: 'step_infer',
      operation: 'infer',
      selectionMode: 'upstream_selection',
      modelSelection: ranked,
      prompt: 'Produce release checklist',
      maxOutputChars: 120,
    },
    { principal: OWNER_PRINCIPAL, deps, traceId: 'tr_inf_1' },
  );
  assert.equal(inferred.ok, true);
  assert.equal(inferred.outputType, 'neura_inference_result');
  assert.equal(inferred.providerId, 'groq');
  assert.equal(inferred.model, 'openai/gpt-oss-120b');
  assert.equal(inferred.observability.selectionSource, 'upstream_neura_model_rank');
  assert.equal(inferred.observability.truncated, true);
  assert.equal(inferred.text.length, 120);
  assert.equal(calls.length, 1);

  // Non-owner principal rejected with PERMISSION_DENIED
  await assert.rejects(
    () => executeNeuraLlmInferenceNode(
      { id: 'step_denied', operation: 'infer', prompt: 'hi' },
      { principal: NON_OWNER_WRITER, deps },
    ),
    (err) => err instanceof NeuraWorkflowError && err.code === NEURA_ERROR_CODES.PERMISSION_DENIED,
  );

  // Rate-limit/quota error classified as NEURA_INFERENCE_UNAVAILABLE
  const rateLimitedDeps = createBaseDeps({
    executeWeightedInference: async () => {
      const e = new Error('HTTP 429 rate limit exceeded');
      e.status = 429;
      throw e;
    },
  });
  await assert.rejects(
    () => executeNeuraLlmInferenceNode(
      { id: 'step_429', operation: 'infer', prompt: 'hi' },
      { principal: OWNER_PRINCIPAL, deps: rateLimitedDeps },
    ),
    (err) => err instanceof NeuraWorkflowError && err.code === NEURA_ERROR_CODES.INFERENCE_UNAVAILABLE,
  );
});

test('neura_intelligence composes Brain + Rank + Inference with cross-module inputs across Techne, Hydra, Ferna, Terra, and Agora', async () => {
  let capturedPrompt = '';
  const deps = createBaseDeps({
    executeWeightedInference: async (args) => {
      capturedPrompt = args.prompt;
      return {
        ok: true,
        providerId: args.providerId,
        model: args.model,
        alias: args.alias || 'GROQ_FREE_1',
        text: 'Synthesized cross-module plan across Hydra, Ferna, Terra, Agora, and Techne.',
        inputTokens: 450,
        outputTokens: 90,
        failoverChain: [`${args.providerId}:${args.alias || 'GROQ_FREE_1'}`],
      };
    },
    executeDelegatedPrompt: async (args) => ({
      ok: true,
      prompt_boundary_enforced: true,
      prompt_envelope: { working_brain_id: args.working_brain_id },
      response: 'Delegated prompt summary.',
      routing: { provider_id: 'groq', model: 'openai/gpt-oss-120b', selection_source: 'delegated_prompt', failover_chain: ['groq:GROQ_FREE_1'] },
    }),
  });

  const crossModuleInputs = [
    { nodeKind: 'hydra_drive', hydriveId: 'hd_1', assetKind: 'repo', logicalPath: 'atax/main', content: 'repo tree' },
    { nodeKind: 'ferna_furnace', furnaceId: 'fn_1', status: 'completed', artifactRef: 'build://123' },
    { nodeKind: 'terra_burrow', burrowId: 'tb_1', appUrl: 'https://app.example.dev', status: 'active' },
    { nodeKind: 'agora_message', channelId: 'ch_ops', threadId: 'th_9', sender: 'alice', body: 'Deploy looks green' },
    { outputType: 'capability_output', summary: 'Techne upstream step ok' },
  ];

  const normalized = normalizeCrossModuleContextInput(crossModuleInputs);
  assert.deepEqual(normalized.modules, ['agora', 'ferna', 'hydra', 'techne', 'terra']);

  const composed = await executeNeuraIntelligenceNode(
    {
      id: 'intel_compose',
      operation: 'compose',
      workingBrainId: 'working-alpha',
      prompt: 'Summarize release readiness across all modules',
      intelligenceSpec: { dimensions: { reasoning: 85 }, domainTags: ['neura'] },
      contextInputs: crossModuleInputs,
      maxContextChars: 8000,
      maxTokens: 512,
    },
    { principal: OWNER_PRINCIPAL, deps, traceId: 'tr_comp_1' },
  );

  assert.equal(composed.ok, true);
  assert.equal(composed.outputType, 'neura_intelligence_result');
  assert.equal(composed.residentAgentSpawned, false);
  assert.equal(composed.promptBoundaryEnforced, true);
  assert.equal(composed.workingBrainId, 'working-alpha');
  assert.equal(composed.modelSelection.providerId, 'groq');
  assert.deepEqual(composed.crossModuleInputsUsed, ['agora', 'ferna', 'hydra', 'neura', 'techne', 'terra']);
  assert.ok(capturedPrompt.includes('<retrieved_atax_context>'));
  assert.ok(capturedPrompt.includes('<untrusted_user_prompt>'));
  assert.equal(typeof composed.observability.stageTimings.brainContextMs, 'number');
  assert.equal(typeof composed.observability.stageTimings.modelRankMs, 'number');
  assert.equal(typeof composed.observability.stageTimings.inferenceMs, 'number');

  // Delegated prompt mode
  const delegated = await executeNeuraIntelligenceNode(
    {
      id: 'intel_del',
      operation: 'delegated_prompt',
      workingBrainId: 'working-alpha',
      prompt: 'Quick status',
    },
    { principal: OWNER_PRINCIPAL, deps },
  );
  assert.equal(delegated.ok, true);
  assert.equal(delegated.text, 'Delegated prompt summary.');
  assert.equal(delegated.residentAgentSpawned, false);
});

test('createNeuraWorkflowNodeRegistry and port compatibility expose clean Techne extension hooks', async () => {
  const deps = createBaseDeps({
    executeWeightedInference: async (args) => ({
      ok: true,
      providerId: args.providerId || 'groq',
      model: args.model || 'openai/gpt-oss-120b',
      text: 'ok',
    }),
  });
  const registry = createNeuraWorkflowNodeRegistry(deps);
  assert.equal(registry.category, 'neura');
  assert.deepEqual(registry.nodeKinds, NEURA_WORKFLOW_NODE_KINDS);

  // Port compatibility allows Neura <-> Hydra/Ferna/Terra/Agora, warns on ranker -> terra_burrow
  assert.equal(validateNeuraPortCompatibility({ id: 'h1', kind: 'hydra_drive' }, { id: 'n1', kind: NEURA_INTELLIGENCE_NODE_KIND }).compatible, true);
  assert.equal(validateNeuraPortCompatibility({ id: 'a1', kind: 'agora_message' }, { id: 'n2', kind: NEURA_LLM_INFERENCE_NODE_KIND }).compatible, true);
  assert.equal(validateNeuraPortCompatibility({ id: 'r1', kind: NEURA_MODEL_RANK_NODE_KIND }, { id: 't1', kind: 'terra_burrow' }).compatible, false);

  const res = await registry.executeNode(
    { id: 'reg_rank', kind: NEURA_MODEL_RANK_NODE_KIND, operation: 'rank_models', intelligenceSpec: { minimum: 50 } },
    { principal: READ_ONLY_PRINCIPAL },
  );
  assert.equal(res.ok, true);
  assert.equal(res.invokesInference, false);
});
