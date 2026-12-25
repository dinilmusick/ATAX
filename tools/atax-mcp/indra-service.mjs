import {
  INDRA_ERROR_CODES,
  INDRA_OPERATION_CLASS,
  INDRA_PROVIDER_ROLES,
  INDRA_ROUTING_PROFILES,
  INDRA_VERSION,
  assertIndraProviderCompatibility,
  createIndraRoutingPlan,
  normalizeIndraRequest,
  redactIndraSecrets,
} from '../../shared/neura/indra-contract.mjs';
import {
  createAtaxGravityEngine,
  GRAVITY_DOMAIN_PROFILE_IDS,
} from '../../shared/gravity-policy.mjs';
import {
  normalizeIntelligenceRequirement,
  rankIntelligenceCandidates,
} from './intelligence-routing.mjs';
import {
  AI_PROVIDER_ENDPOINTS,
  configuredInferenceAccounts,
  executeWeightedInference,
} from './inference-tools.mjs';
import {
  createDecisionProviderRegistry,
  IndraProviderError,
} from './indra-decision-providers.mjs';

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function nowIso() {
  return new Date().toISOString();
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_\-./\s]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2);
}

function overlapScore(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return 0;
  const setB = new Set(tokensB);
  let hits = 0;
  for (const t of tokensA) {
    if (setB.has(t)) hits += 1;
  }
  return hits / Math.max(1, Math.min(tokensA.length, setB.size));
}

function buildObservabilityRecord({
  requestId,
  operation,
  operationClass,
  gravityProfileId,
  startedAtMs,
  selectedProvider = null,
  selectedModel = null,
  attempts = [],
  workingBrainId = null,
  fallbackUsed = false,
}) {
  return redactIndraSecrets({
    indraVersion: INDRA_VERSION,
    requestId,
    operation,
    operationClass,
    gravityProfileId,
    workingBrainId: workingBrainId || null,
    selectedProvider,
    selectedModel,
    fallbackUsed: Boolean(fallbackUsed),
    attemptCount: attempts.length,
    attempts,
    durationMs: Math.max(0, Date.now() - startedAtMs),
    completedAt: nowIso(),
  });
}

function buildIndraErrorResponse({
  requestId,
  operation,
  operationClass,
  gravityProfileId,
  startedAtMs,
  code,
  message,
  retryable = false,
  details = null,
  attempts = [],
  workingBrainId = null,
}) {
  return {
    ok: false,
    version: INDRA_VERSION,
    requestId,
    operation,
    operationClass,
    gravityProfileId,
    result: null,
    error: redactIndraSecrets({
      code: code || INDRA_ERROR_CODES.INTERNAL_ERROR,
      message: message || 'Indra operation failed.',
      retryable: Boolean(retryable),
      details: details || null,
    }),
    observability: buildObservabilityRecord({
      requestId,
      operation,
      operationClass,
      gravityProfileId,
      startedAtMs,
      attempts,
      workingBrainId,
    }),
  };
}

function toDecisionGravityResource(adapter, availability, index) {
  return {
    id: `indra-decision:${adapter.providerId}`,
    domain: 'intelligence',
    provider: adapter.providerId,
    name: adapter.displayName || adapter.providerId,
    status: availability.available ? 'healthy' : 'unhealthy',
    capabilities: [
      'decision',
      'structured_decision',
      ...(adapter.providerRole === INDRA_PROVIDER_ROLES.DECISION_ONLY ? ['decision_only'] : []),
      ...(Array.isArray(adapter.supportedOperations) ? adapter.supportedOperations : []),
    ],
    metrics: {
      latencyMs: 120 + index * 20,
      costPerUnit: 0.0005,
      intelligenceScore: 0.92,
      reliability: availability.available ? 0.99 : 0.0,
    },
    metadata: {
      operationClass: INDRA_OPERATION_CLASS.DECISION,
      providerRole: adapter.providerRole || INDRA_PROVIDER_ROLES.DECISION_ONLY,
      entitled: Boolean(availability.entitled),
      model: availability.model || adapter.defaultModel || null,
      credentialSource: 'atax_vault',
    },
  };
}

function toGenerationGravityResource(candidate, index) {
  const provider = trimString(candidate?.provider || candidate?.providerId || 'google').toLowerCase();
  const model = trimString(candidate?.model || candidate?.modelId || candidate?.id || 'default');
  return {
    id: `indra-generation:${provider}:${model}`,
    domain: 'ai_inference',
    provider,
    name: `${provider}/${model}`,
    status: candidate?.ready === false ? 'unhealthy' : 'healthy',
    capabilities: [
      'generation',
      'generation_only',
      'text_generation',
      ...(Array.isArray(candidate?.capabilities) ? candidate.capabilities : []),
    ],
    metrics: {
      latencyMs: Number(candidate?.latencyMs) || (250 + index * 30),
      costPerUnit: Number(candidate?.costPerUnit) || 0.002,
      contextWindow: Number(candidate?.contextWindow) || 128000,
      intelligenceScore: Number(candidate?.score ?? candidate?.intelligenceScore) || 0.85,
      reliability: 0.97,
    },
    metadata: {
      operationClass: INDRA_OPERATION_CLASS.GENERATION,
      providerRole: INDRA_PROVIDER_ROLES.GENERATION_ONLY,
      model,
      credentialSource: 'atax_vault',
    },
  };
}

/**
 * Deterministic structured evaluator used ONLY when a caller explicitly enables
 * local deterministic fallback for offline/unentitled Techne/Christos assistance,
 * never silently disguising a missing decision provider entitlement on direct
 * `execute({ operation: 'decide', ... })` calls.
 */
function deterministicScoreCandidates(intention, candidates = [], criteria = []) {
  const queryTokens = tokenize([intention, ...criteria].join(' '));
  const scored = candidates.map((candidate, idx) => {
    const id = trimString(candidate?.id || candidate?.nodeId || candidate?.workflowId || `candidate_${idx}`);
    const label = trimString(candidate?.label || candidate?.name || candidate?.title || id);
    const corpus = [
      id,
      label,
      candidate?.description || '',
      candidate?.category || '',
      ...(Array.isArray(candidate?.tags) ? candidate.tags : []),
      ...(Array.isArray(candidate?.domainTags) ? candidate.domainTags : []),
      ...(Array.isArray(candidate?.capabilities) ? candidate.capabilities : []),
    ].join(' ');
    const candTokens = tokenize(corpus);
    const lexical = overlapScore(queryTokens, candTokens);
    const prior = Number.isFinite(Number(candidate?.priorScore)) ? Number(candidate.priorScore) : 0;
    const score = Number(Math.min(1, lexical * 0.85 + prior * 0.15).toFixed(4));
    return {
      id,
      label,
      score,
      matchedTokens: queryTokens.filter((t) => candTokens.includes(t)),
      candidate,
    };
  });
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return scored;
}

export function createIndraService({
  env = {},
  principal = null,
  decisionRegistry = null,
  gravityEngine = null,
  fetchImpl = null,
  generationExecutor = null,
  accountsResolver = null,
} = {}) {
  const activeDecisionRegistry = decisionRegistry || createDecisionProviderRegistry({ fetchImpl });
  const activeGravity = gravityEngine || createAtaxGravityEngine();

  async function resolveAccountsForProvider(providerId, request) {
    if (request?.providerAccounts && Array.isArray(request.providerAccounts[providerId])) {
      return request.providerAccounts[providerId];
    }
    if (typeof accountsResolver === 'function') {
      return await accountsResolver(providerId, { env, principal, request });
    }
    return await configuredInferenceAccounts(env, providerId, principal);
  }

  async function executeDecisionBranch(plan, request, startedAtMs) {
    const attempts = [];
    const compatibleAdapters = activeDecisionRegistry.findCompatible(request.operation);

    // Explicitly check pinned provider for cross-class violation
    if (request.preferredProvider) {
      const pinned = trimString(request.preferredProvider).toLowerCase();
      const adapter = activeDecisionRegistry.get(pinned);
      if (!adapter) {
        if (Object.prototype.hasOwnProperty.call(AI_PROVIDER_ENDPOINTS, pinned)) {
          return buildIndraErrorResponse({
            requestId: request.requestId,
            operation: request.operation,
            operationClass: plan.operationClass,
            gravityProfileId: plan.gravityProfileId,
            startedAtMs,
            code: INDRA_ERROR_CODES.PROVIDER_CLASS_MISMATCH,
            message: `Cannot route decision operation "${request.operation}" to generation-only provider "${pinned}".`,
            retryable: false,
            workingBrainId: request.workingBrain?.id || null,
          });
        }
      }
    }

    if (compatibleAdapters.length === 0) {
      return buildIndraErrorResponse({
        requestId: request.requestId,
        operation: request.operation,
        operationClass: plan.operationClass,
        gravityProfileId: plan.gravityProfileId,
        startedAtMs,
        code: INDRA_ERROR_CODES.NO_COMPATIBLE_PROVIDER,
        message: `No compatible decision providers registered for operation "${request.operation}".`,
        retryable: false,
        workingBrainId: request.workingBrain?.id || null,
      });
    }

    // Check availability & entitlement for each compatible decision provider
    const evaluated = [];
    for (const adapter of compatibleAdapters) {
      const compat = assertIndraProviderCompatibility({
        operationClass: INDRA_OPERATION_CLASS.DECISION,
        providerRole: adapter.providerRole,
        providerId: adapter.providerId,
      });
      if (!compat.compatible) {
        attempts.push({
          providerId: adapter.providerId,
          stage: 'compatibility',
          ok: false,
          errorCode: compat.errorCode,
          reason: compat.reason,
        });
        continue;
      }

      const accountsOverride = request?.providerAccounts?.[adapter.providerId]
        || request?.providerAccounts?.[adapter.accountProviderId]
        || null;

      const availability = typeof adapter.checkAvailability === 'function'
        ? await adapter.checkAvailability({
          env,
          principal,
          accountsOverride,
          requireVerifiedEntitlement: request.requireVerifiedEntitlement !== false,
          verifyLive: Boolean(request.verifyLiveEntitlement),
          fetchFn: fetchImpl,
          timeoutMs: request.timeoutMs,
          model: request.model || adapter.defaultModel,
        })
        : {
          providerId: adapter.providerId,
          available: true,
          entitled: true,
          accounts: accountsOverride || [],
        };

      evaluated.push({ adapter, availability, accountsOverride });
    }

    const availableEntries = evaluated.filter((item) => item.availability.available);
    if (availableEntries.length === 0) {
      const firstErr = evaluated.find((item) => item.availability?.errorCode);
      const code = firstErr?.availability?.errorCode || INDRA_ERROR_CODES.NO_COMPATIBLE_PROVIDER;
      const reason = firstErr?.availability?.reason || 'No available entitled decision providers.';
      return buildIndraErrorResponse({
        requestId: request.requestId,
        operation: request.operation,
        operationClass: plan.operationClass,
        gravityProfileId: plan.gravityProfileId,
        startedAtMs,
        code,
        message: reason,
        retryable: code === INDRA_ERROR_CODES.TIMEOUT || code === INDRA_ERROR_CODES.RATE_LIMITED || code === INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE,
        details: {
          providersChecked: evaluated.map((item) => ({
            providerId: item.adapter.providerId,
            available: Boolean(item.availability.available),
            entitled: Boolean(item.availability.entitled),
            errorCode: item.availability.errorCode || null,
            reason: item.availability.reason || null,
          })),
        },
        attempts,
        workingBrainId: request.workingBrain?.id || null,
      });
    }

    // Route through unified Gravity Engine with neura.indra.decision.v1 profile
    const resources = availableEntries.map((entry, idx) =>
      toDecisionGravityResource(entry.adapter, entry.availability, idx));

    const routeResult = await activeGravity.route({
      domain: 'intelligence',
      profileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_indra_decision,
      candidates: resources,
      constraints: {
        requiredCapabilities: ['decision'],
        ...(request.preferredProvider ? { pinnedProvider: request.preferredProvider } : {}),
      },
      metadata: {
        indraOperation: request.operation,
        indraOperationClass: INDRA_OPERATION_CLASS.DECISION,
      },
    });

    const rankedList = Array.isArray(routeResult?.rankedCandidates) ? routeResult.rankedCandidates : (Array.isArray(routeResult?.rankedCandidates || routeResult?.ranked) ? routeResult.ranked : []);
    const rankedIds = rankedList.length > 0
      ? rankedList.map((r) => r.resource?.provider || r.provider).filter(Boolean)
      : (routeResult?.selected?.resource?.provider ? [routeResult.selected.resource.provider] : []);

    const orderedProviders = rankedIds.length > 0
      ? rankedIds
      : availableEntries.map((e) => e.adapter.providerId);

    let lastError = null;
    for (let i = 0; i < orderedProviders.length; i += 1) {
      const providerId = orderedProviders[i];
      const entry = availableEntries.find((e) => e.adapter.providerId === providerId);
      if (!entry) continue;

      const accounts = typeof entry.adapter.resolveAccounts === 'function'
        ? await entry.adapter.resolveAccounts({ env, principal, accountsOverride: entry.accountsOverride })
        : (entry.accountsOverride || []);
      const account = accounts[0] || { apiKey: null };

      try {
        const output = await entry.adapter.executeDecision({
          request,
          account,
          env,
          fetchFn: fetchImpl,
          timeoutMs: request.timeoutMs,
          signal: request.signal || null,
        });

        attempts.push({
          providerId,
          model: output.model,
          ok: true,
        });

        return {
          ok: true,
          version: INDRA_VERSION,
          requestId: request.requestId,
          operation: request.operation,
          operationClass: plan.operationClass,
          gravityProfileId: plan.gravityProfileId,
          providerId: output.providerId,
          model: output.model,
          result: output.decision,
          usage: output.usage || null,
          error: null,
          observability: buildObservabilityRecord({
            requestId: request.requestId,
            operation: request.operation,
            operationClass: plan.operationClass,
            gravityProfileId: plan.gravityProfileId,
            startedAtMs,
            selectedProvider: output.providerId,
            selectedModel: output.model,
            attempts,
            workingBrainId: request.workingBrain?.id || null,
            fallbackUsed: i > 0,
          }),
        };
      } catch (err) {
        const indraErr = err instanceof IndraProviderError
          ? err
          : new IndraProviderError(err?.message || 'Decision provider failed', {
            code: INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE,
            providerId,
            retryable: true,
          });
        lastError = indraErr;
        attempts.push({
          providerId,
          ok: false,
          errorCode: indraErr.code,
          statusCode: indraErr.statusCode,
          retryable: indraErr.retryable,
          reason: indraErr.message,
        });

        // Same-class failover ONLY on retryable failures or provider outage; never fail over to generation-only
        const canFailover = indraErr.retryable && i + 1 < orderedProviders.length;
        if (!canFailover) {
          break;
        }
      }
    }

    return buildIndraErrorResponse({
      requestId: request.requestId,
      operation: request.operation,
      operationClass: plan.operationClass,
      gravityProfileId: plan.gravityProfileId,
      startedAtMs,
      code: lastError?.code || INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE,
      message: lastError?.message || 'All compatible decision providers failed.',
      retryable: Boolean(lastError?.retryable),
      details: lastError?.details || null,
      attempts,
      workingBrainId: request.workingBrain?.id || null,
    });
  }

  async function executeGenerationBranch(plan, request, startedAtMs) {
    const attempts = [];

    // Hard invariant: never route a generation operation to a decision-only provider
    if (request.preferredProvider) {
      const pinned = trimString(request.preferredProvider).toLowerCase();
      const decisionAdapter = activeDecisionRegistry.get(pinned);
      if (decisionAdapter && decisionAdapter.providerRole === INDRA_PROVIDER_ROLES.DECISION_ONLY) {
        return buildIndraErrorResponse({
          requestId: request.requestId,
          operation: request.operation,
          operationClass: plan.operationClass,
          gravityProfileId: plan.gravityProfileId,
          startedAtMs,
          code: INDRA_ERROR_CODES.PROVIDER_CLASS_MISMATCH,
          message: `Cannot route generation operation "${request.operation}" to decision-only provider "${pinned}".`,
          retryable: false,
          workingBrainId: request.workingBrain?.id || null,
        });
      }
    }

    // Preserve existing Intelligence Spec & readiness pipeline
    const requirement = normalizeIntelligenceRequirement(request.intelligenceSpec || {});
    let candidates = Array.isArray(request.generationCandidates) && request.generationCandidates.length > 0
      ? request.generationCandidates
      : null;

    if (!candidates) {
      const configured = [];
      const providerIds = request.preferredProvider
        ? [trimString(request.preferredProvider).toLowerCase()]
        : Object.keys(AI_PROVIDER_ENDPOINTS);

      for (const pid of providerIds) {
        if (!AI_PROVIDER_ENDPOINTS[pid]) continue;
        const accts = await resolveAccountsForProvider(pid, request);
        if (Array.isArray(accts) && accts.length > 0) {
          configured.push({
            provider: pid,
            model: request.model || AI_PROVIDER_ENDPOINTS[pid].defaultModel,
            ready: true,
            capabilities: ['generation', 'text_generation'],
          });
        }
      }
      candidates = configured;
    }

    // Filter out any decision-only candidates before Gravity
    const filteredCandidates = candidates.filter((cand) => {
      const role = trimString(cand?.providerRole || cand?.metadata?.providerRole).toLowerCase();
      const pid = trimString(cand?.provider || cand?.providerId).toLowerCase();
      if (role === INDRA_PROVIDER_ROLES.DECISION_ONLY || pid === 'google_decisions' || pid === 'gemini_decisions') {
        attempts.push({
          providerId: pid || 'unknown',
          stage: 'compatibility',
          ok: false,
          errorCode: INDRA_ERROR_CODES.PROVIDER_CLASS_MISMATCH,
          reason: 'Decision-only provider excluded from generation branch.',
        });
        return false;
      }
      return true;
    });

    if (filteredCandidates.length === 0) {
      return buildIndraErrorResponse({
        requestId: request.requestId,
        operation: request.operation,
        operationClass: plan.operationClass,
        gravityProfileId: plan.gravityProfileId,
        startedAtMs,
        code: INDRA_ERROR_CODES.NO_COMPATIBLE_PROVIDER,
        message: 'No compatible generative LLM providers with ATAX Vault credentials are available.',
        retryable: false,
        attempts,
        workingBrainId: request.workingBrain?.id || null,
      });
    }

    // Rank candidates using existing Intelligence Spec ranker when metadata permits
    let rankedCandidates = filteredCandidates;
    try {
      const intelRanked = rankIntelligenceCandidates(filteredCandidates, requirement);
      if (Array.isArray(intelRanked) && intelRanked.length > 0) {
        rankedCandidates = intelRanked;
      }
    } catch {
      // Fallback to original list if minimal test candidates lack full benchmark dimensions
    }

    // Delegate provider selection to unified Gravity Engine under neura.indra.generation.v1
    const resources = rankedCandidates.map((cand, idx) => toGenerationGravityResource(cand, idx));
    const routeResult = await activeGravity.route({
      domain: 'ai_inference',
      profileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_indra_generation,
      candidates: resources,
      constraints: {
        requiredCapabilities: ['generation'],
        ...(request.preferredProvider ? { pinnedProvider: request.preferredProvider } : {}),
      },
      metadata: {
        indraOperation: request.operation,
        indraOperationClass: INDRA_OPERATION_CLASS.GENERATION,
        intelligenceSpec: requirement,
      },
    });

    const genRanked = Array.isArray(routeResult?.rankedCandidates) ? routeResult.rankedCandidates : (Array.isArray(routeResult?.rankedCandidates || routeResult?.ranked) ? routeResult.ranked : []);
    const ordered = genRanked.length > 0
      ? genRanked.map((r) => ({
        provider: r.resource?.provider || r.provider,
        model: r.resource?.metadata?.model || request.model || AI_PROVIDER_ENDPOINTS[r.resource?.provider]?.defaultModel,
      }))
      : rankedCandidates.map((c) => ({
        provider: trimString(c.provider || c.providerId).toLowerCase(),
        model: c.model || c.modelId || request.model || AI_PROVIDER_ENDPOINTS[c.provider]?.defaultModel,
      }));

    let lastError = null;
    for (let i = 0; i < ordered.length; i += 1) {
      const target = ordered[i];
      try {
        let output;
        if (typeof generationExecutor === 'function') {
          output = await generationExecutor({
            provider: target.provider,
            model: target.model,
            request,
            intelligenceSpec: requirement,
          });
        } else {
          const promptText = trimString(request.prompt || request.objective || request.intention);
          const messages = Array.isArray(request.messages) && request.messages.length > 0
            ? request.messages
            : [{ role: 'user', content: promptText }];
          output = await executeWeightedInference({
            env,
            principal,
            provider: target.provider,
            model: target.model,
            messages,
            systemPrompt: request.systemPrompt || undefined,
            temperature: request.temperature,
            maxTokens: request.maxTokens,
          });
        }

        attempts.push({
          providerId: target.provider,
          model: output?.model || target.model,
          ok: true,
        });

        return {
          ok: true,
          version: INDRA_VERSION,
          requestId: request.requestId,
          operation: request.operation,
          operationClass: plan.operationClass,
          gravityProfileId: plan.gravityProfileId,
          providerId: output?.provider || target.provider,
          model: output?.model || target.model,
          result: {
            text: output?.text ?? output?.content ?? '',
            structured: output?.structured ?? null,
            intelligenceSpec: requirement,
          },
          usage: output?.usage || null,
          error: null,
          observability: buildObservabilityRecord({
            requestId: request.requestId,
            operation: request.operation,
            operationClass: plan.operationClass,
            gravityProfileId: plan.gravityProfileId,
            startedAtMs,
            selectedProvider: output?.provider || target.provider,
            selectedModel: output?.model || target.model,
            attempts,
            workingBrainId: request.workingBrain?.id || null,
            fallbackUsed: i > 0,
          }),
        };
      } catch (err) {
        const retryable = err?.retryable !== false && !/401|invalid.*key|unauthorized/i.test(String(err?.message || ''));
        lastError = err;
        attempts.push({
          providerId: target.provider,
          model: target.model,
          ok: false,
          errorCode: err?.code || INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE,
          retryable,
          reason: redactIndraSecrets(err?.message || 'Generation provider failed'),
        });
        if (!retryable || i + 1 >= ordered.length) {
          break;
        }
      }
    }

    return buildIndraErrorResponse({
      requestId: request.requestId,
      operation: request.operation,
      operationClass: plan.operationClass,
      gravityProfileId: plan.gravityProfileId,
      startedAtMs,
      code: lastError?.code || INDRA_ERROR_CODES.PROVIDER_UNAVAILABLE,
      message: redactIndraSecrets(lastError?.message || 'All compatible generative providers failed.'),
      retryable: Boolean(lastError?.retryable),
      attempts,
      workingBrainId: request.workingBrain?.id || null,
    });
  }

  async function execute(rawRequest) {
    const startedAtMs = Date.now();
    let normalized;
    let plan;
    try {
      const contractNorm = normalizeIndraRequest(rawRequest);
      plan = createIndraRoutingPlan(contractNorm);
      normalized = {
        ...rawRequest,
        ...contractNorm,
        requestId: rawRequest?.requestId || `indra_${startedAtMs.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      };
    } catch (err) {
      const code = /unsupported.*operation|unknown.*operation/i.test(String(err?.message || ''))
        ? INDRA_ERROR_CODES.UNKNOWN_OPERATION
        : (/class.*conflict|mismatch/i.test(String(err?.message || ''))
          ? INDRA_ERROR_CODES.OPERATION_CLASS_MISMATCH
          : INDRA_ERROR_CODES.INVALID_REQUEST);
      return buildIndraErrorResponse({
        requestId: rawRequest?.requestId || `indra_err_${startedAtMs}`,
        operation: trimString(rawRequest?.operation) || 'unknown',
        operationClass: null,
        gravityProfileId: null,
        startedAtMs,
        code,
        message: err?.message || 'Invalid Indra request.',
        retryable: false,
      });
    }

    if (plan.operationClass === INDRA_OPERATION_CLASS.DECISION) {
      return await executeDecisionBranch(plan, normalized, startedAtMs);
    }
    if (plan.operationClass === INDRA_OPERATION_CLASS.GENERATION) {
      return await executeGenerationBranch(plan, normalized, startedAtMs);
    }

    return buildIndraErrorResponse({
      requestId: normalized.requestId,
      operation: normalized.operation,
      operationClass: plan.operationClass,
      gravityProfileId: plan.gravityProfileId,
      startedAtMs,
      code: INDRA_ERROR_CODES.UNKNOWN_OPERATION,
      message: `Unsupported Indra operation class "${plan.operationClass}".`,
      retryable: false,
    });
  }

  /**
   * Phase 4: Techne Workflow Composition assistance through Indra.
   * Never auto-executes an unapproved proposed graph.
   */
  async function assistWorkflowComposition({
    intention,
    availableNodes = [],
    savedWorkflows = [],
    historicalWorkflows = [],
    workingBrain = null,
    constraints = {},
    allowDeterministicFallback = true,
    providerAccounts = null,
  } = {}) {
    const cleanIntention = trimString(intention);
    if (!cleanIntention || cleanIntention.length < 4) {
      return {
        ok: true,
        status: 'needs_clarification',
        autoExecuted: false,
        clarificationQuestions: ['What outcome or sequence of steps should this workflow accomplish?'],
        proposedWorkflow: null,
        selectedCandidates: [],
        indraRouting: null,
      };
    }

    const COMPLETE_SENTINEL = '__COMPLETE_WORKFLOW__';
    const rawCandidates = [
      ...availableNodes.map((node) => {
        const key = node.id || (node.capabilityId && node.endpointId ? `${node.capabilityId}/${node.endpointId}` : null) || node.endpointId || node.nodeKind || node.kind || node.type;
        const req = Array.isArray(node.requiredInputs) && node.requiredInputs.length ? ` [required: ${node.requiredInputs.join(', ')}]` : '';
        return {
          id: `node:${key}`,
          kind: 'catalog_node',
          label: node.name || node.label || node.endpointId || node.nodeKind || node.kind || node.type || 'Capability Node',
          description: `${node.description || ''}${req}`.trim(),
          node,
        };
      }),
      ...savedWorkflows.map((wf) => ({
        id: `saved:${wf.id || wf.workflowId}`,
        kind: 'saved_workflow',
        label: wf.name || wf.id || wf.workflowId,
        description: wf.description || 'Reusable saved workflow',
        workflow: wf,
      })),
      ...historicalWorkflows.map((run) => ({
        id: `historical:${run.runId || run.id}`,
        kind: 'historical_workflow',
        label: run.workflowName || run.workflowId || run.runId || run.id,
        description: `Historical run snapshot (${run.status || 'completed'})`,
        run,
      })),
    ];

    const seen = new Set();
    const candidates = rawCandidates.filter((c) => c.id && !seen.has(c.id) && seen.add(c.id));
    if (candidates.length === 0) {
      return {
        ok: true,
        status: 'needs_clarification',
        autoExecuted: false,
        clarificationQuestions: [`No available nodes, saved workflows, or historical snapshots matched "${cleanIntention}". Which capability or workflow should be used?`],
        proposedWorkflow: null,
        selectedCandidates: [],
        indraRouting: null,
      };
    }

    let shortlist = candidates;
    if (candidates.length > 60) {
      const pre = deterministicScoreCandidates(cleanIntention, candidates, workingBrain?.domainTags || []);
      const picked = new Map();
      for (const entry of pre.slice(0, 45)) picked.set(entry.candidate.id, entry.candidate);
      for (const c of candidates) { if (picked.size >= 55) break; if (c.kind === 'saved_workflow' && !picked.has(c.id)) picked.set(c.id, c); }
      for (const c of candidates) { if (picked.size >= 60) break; if (c.kind === 'historical_workflow' && !picked.has(c.id)) picked.set(c.id, c); }
      for (const entry of pre) { if (picked.size >= 60) break; if (!picked.has(entry.candidate.id)) picked.set(entry.candidate.id, entry.candidate); }
      shortlist = Array.from(picked.values());
    }
    const candidateById = new Map(shortlist.map((c) => [c.id, c]));

    const buildNode = (cand, stepId) => {
      if (cand.kind === 'saved_workflow') {
        return { id: stepId, kind: 'workflow_invoke', label: cand.label, workflowId: cand.workflow.id || cand.workflow.workflowId, revision: cand.workflow.revision || 1, sourceType: 'saved_workflow', inputMapping: {}, outputMapping: {} };
      }
      if (cand.kind === 'historical_workflow') {
        return { id: stepId, kind: 'workflow_invoke', label: cand.label, sourceType: 'historical_snapshot', sourceRunId: cand.run.runId || cand.run.id, workflowId: cand.run.workflowId || undefined, inputMapping: {}, outputMapping: {} };
      }
      const n = cand.node || {};
      return {
        id: stepId,
        kind: n.nodeKind || n.kind || n.type || 'capability_endpoint',
        label: cand.label,
        ...(n.capabilityId ? { capabilityId: n.capabilityId } : {}),
        ...(n.capabilityCategory ? { capabilityCategory: n.capabilityCategory } : {}),
        ...(n.endpointId ? { endpointId: n.endpointId } : {}),
        input: n.defaultInput && typeof n.defaultInput === 'object' ? { ...n.defaultInput } : {},
      };
    };

    const buildGraph = (chosenList) => {
      const nodes = [];
      const edges = [];
      chosenList.forEach((entry, idx) => {
        const stepId = `step_${idx + 1}`;
        nodes.push(buildNode(entry.candidate, stepId));
        if (idx > 0) edges.push({ id: `edge_${idx}_${idx + 1}`, source: `step_${idx}`, sourceHandle: 'out', target: stepId, targetHandle: 'in' });
      });
      return { nodes, edges };
    };

    const indraResp = await execute({
      operation: 'workflow_compose',
      intention: `Select the best initial workflow node or reusable workflow to start fulfilling this intention: "${cleanIntention}".`,
      candidates: shortlist,
      constraints,
      workingBrain,
      context: { stage: 'initial_node_selection', workingBrainId: workingBrain?.id || null, availableNodeCount: availableNodes.length, savedWorkflowCount: savedWorkflows.length, historicalWorkflowCount: historicalWorkflows.length, shortlistCount: shortlist.length },
      providerAccounts,
    });

    if (indraResp.ok && indraResp.result) {
      if (indraResp.result.needsClarification) {
        return {
          ok: true, status: 'needs_clarification', autoExecuted: false,
          clarificationQuestions: indraResp.result.clarificationQuestions?.length ? indraResp.result.clarificationQuestions : [indraResp.result.clarificationQuestion || 'Please clarify the target steps and inputs for this workflow.'],
          proposedWorkflow: null, selectedCandidates: indraResp.result.rankings || [], indraRouting: indraResp.observability,
        };
      }
      if (indraResp.result.proposedWorkflow && Array.isArray(indraResp.result.proposedWorkflow.nodes)) {
        return {
          ok: true, status: 'proposed', autoExecuted: false, clarificationQuestions: [],
          proposedWorkflow: indraResp.result.proposedWorkflow, rationale: indraResp.result.rationale || 'Proposed by Indra decision provider.',
          selectedCandidates: indraResp.result.rankings || [], indraRouting: indraResp.observability,
        };
      }

      const firstId = indraResp.result.selectedOptionId || indraResp.result.rankings?.[0]?.optionId || indraResp.result.rankings?.[0]?.id || null;
      const firstConf = Number(indraResp.result.confidence ?? indraResp.result.rankings?.[0]?.score ?? 0);
      const firstCand = firstId ? candidateById.get(firstId) || null : null;
      const minConf = Number.isFinite(Number(constraints?.minConfidence)) ? Number(constraints.minConfidence) : 0.15;

      if (!firstCand || (shortlist.length > 2 && Number.isFinite(firstConf) && firstConf > 0 && firstConf < minConf)) {
        const top = (indraResp.result.rankings || []).slice(0, 3).map((r) => candidateById.get(r.optionId || r.id)?.label || r.optionId || r.id).filter(Boolean);
        return {
          ok: true, status: 'needs_clarification', autoExecuted: false,
          clarificationQuestions: [top.length ? `Indra had low confidence selecting a starting step for "${cleanIntention}". Did you want to start with: ${top.join(', ')}?` : `Please clarify which capability or workflow should be used for "${cleanIntention}".`],
          proposedWorkflow: null, selectedCandidates: indraResp.result.rankings || [], indraRouting: indraResp.observability,
        };
      }

      const maxNodes = Math.max(1, Math.min(Number(constraints?.maxNodes) || 4, 6));
      const chosen = [{ id: firstCand.id, label: firstCand.label, score: Number.isFinite(firstConf) ? firstConf : 1, candidate: firstCand }];
      const used = new Set([firstCand.id]);
      const stepDecisions = [{ step: 1, operation: 'workflow_compose', selectedOptionId: firstCand.id, label: firstCand.label, confidence: Number.isFinite(firstConf) ? firstConf : null, providerId: indraResp.observability?.selectedProvider || null, modelId: indraResp.observability?.selectedModel || null, latencyMs: indraResp.observability?.durationMs ?? indraResp.observability?.latencyMs ?? null }];

      for (let step = 2; step <= maxNodes; step += 1) {
        const remaining = shortlist.filter((c) => !used.has(c.id));
        if (remaining.length === 0) break;
        const stepCandidates = [
          { id: COMPLETE_SENTINEL, kind: 'control', label: 'Complete workflow (no more steps needed)', description: 'Choose when the current workflow already covers the user intention.' },
          ...remaining.slice(0, 59),
        ];
        const graphSummary = chosen.map((c, i) => `${i + 1}. ${c.label} (${c.id})`).join(' -> ');
        const nextResp = await execute({
          operation: 'select',
          intention: `User intention: "${cleanIntention}". Current workflow graph: ${graphSummary}. Select the best NEXT node after "${chosen[chosen.length - 1].label}", or select ${COMPLETE_SENTINEL} if the workflow already satisfies the intention.`,
          candidates: stepCandidates,
          constraints,
          workingBrain,
          context: { stage: 'next_node_selection', step, currentNodes: chosen.map((c) => ({ id: c.id, label: c.label })), workingBrainId: workingBrain?.id || null },
          providerAccounts,
        });
        if (!nextResp.ok || !nextResp.result) break;
        const nextId = nextResp.result.selectedOptionId || nextResp.result.rankings?.[0]?.optionId || nextResp.result.rankings?.[0]?.id || null;
        const nextConf = Number(nextResp.result.confidence ?? nextResp.result.rankings?.[0]?.score ?? 0);
        stepDecisions.push({
          step, operation: 'select', selectedOptionId: nextId,
          label: nextId === COMPLETE_SENTINEL ? 'Complete workflow' : (candidateById.get(nextId)?.label || nextId),
          confidence: Number.isFinite(nextConf) ? nextConf : null,
          providerId: nextResp.observability?.selectedProvider || null,
          modelId: nextResp.observability?.selectedModel || null,
          latencyMs: nextResp.observability?.durationMs ?? nextResp.observability?.latencyMs ?? null,
        });
        if (!nextId || nextId === COMPLETE_SENTINEL || used.has(nextId) || !candidateById.has(nextId)) break;
        if (Number.isFinite(nextConf) && nextConf > 0 && nextConf < minConf) break;
        const nextCand = candidateById.get(nextId);
        chosen.push({ id: nextCand.id, label: nextCand.label, score: Number.isFinite(nextConf) ? nextConf : 1, candidate: nextCand });
        used.add(nextCand.id);
      }

      const { nodes, edges } = buildGraph(chosen);
      const totalLatencyMs = stepDecisions.reduce((sum, d) => sum + (Number(d.latencyMs) || 0), 0);
      return {
        ok: true, status: 'proposed', autoExecuted: false, clarificationQuestions: [],
        proposedWorkflow: { name: constraints?.name || `indra_composed_${Date.now().toString(36)}`, description: `Indra-composed workflow for: ${cleanIntention}`, version: 1, nodes, edges },
        rationale: `Indra (${indraResp.observability?.selectedProvider || 'decision_provider'}/${indraResp.observability?.selectedModel || 'default'}) composed ${nodes.length} node(s) across ${stepDecisions.length} iterative decision step(s) for "${cleanIntention}".`,
        selectedCandidates: chosen.map((c) => ({ id: c.id, label: c.label, score: c.score })),
        stepDecisions,
        indraRouting: { ...(indraResp.observability || {}), decisionSteps: stepDecisions.length, totalLatencyMs },
      };
    }

    if (!allowDeterministicFallback) {
      return { ok: false, status: 'failed', autoExecuted: false, error: indraResp.error, proposedWorkflow: null, indraRouting: indraResp.observability };
    }

    const ranked = deterministicScoreCandidates(cleanIntention, candidates, workingBrain?.domainTags || []);
    const matched = ranked.filter((item) => item.score > 0);
    if (matched.length === 0) {
      return {
        ok: true, status: 'needs_clarification', autoExecuted: false,
        clarificationQuestions: [`No available nodes, saved workflows, or historical snapshots matched "${cleanIntention}". Which capability or saved workflow should be used?`],
        proposedWorkflow: null, selectedCandidates: [],
        indraRouting: { ...(indraResp.observability || {}), providerFallbackMode: 'deterministic_catalog_matcher', providerErrorCode: indraResp.error?.code || null },
      };
    }

    const maxNodes = Math.max(1, Math.min(Number(constraints?.maxNodes) || 4, matched.length));
    const chosen = matched.slice(0, maxNodes);
    const { nodes, edges } = buildGraph(chosen);
    return {
      ok: true, status: 'proposed', autoExecuted: false, clarificationQuestions: [],
      proposedWorkflow: { name: constraints?.name || `indra_composed_${Date.now().toString(36)}`, description: `Indra-composed workflow for: ${cleanIntention}`, version: 1, nodes, edges },
      rationale: `Selected ${nodes.length} compatible node(s) from the verified Techne catalogue matching "${cleanIntention}".`,
      selectedCandidates: chosen.map((c) => ({ id: c.id, label: c.label, score: c.score })),
      indraRouting: { ...(indraResp.observability || {}), providerFallbackMode: 'deterministic_catalog_matcher', providerErrorCode: indraResp.error?.code || null },
    };
  }

  /**
   * Phase 6: Workflow Debugging assistance grounded in deterministic execution/debug evidence.
   */
  async function assistWorkflowDebugging({
    debugReport,
    workflowDefinition = null,
    focusNodeId = null,
    workingBrain = null,
    allowDeterministicFallback = true,
    providerAccounts = null,
  } = {}) {
    const nodes = Array.isArray(debugReport?.nodes) ? debugReport.nodes : [];
    const edges = Array.isArray(debugReport?.edges) ? debugReport.edges : [];
    const checkpoints = Array.isArray(debugReport?.checkpoints) ? debugReport.checkpoints : [];

    const candidates = nodes.map((n) => ({
      id: n.nodeId || n.id,
      label: n.label || n.nodeId || n.id,
      status: n.status,
      error: n.error || null,
      durationMs: n.durationMs || 0,
    }));

    const indraResp = await execute({
      operation: 'workflow_debug',
      intention: `Analyze workflow run ${debugReport?.runId || 'unknown'} failures and suspicious graph paths.`,
      candidates,
      workingBrain,
      context: {
        runId: debugReport?.runId || null,
        workflowId: debugReport?.workflowId || null,
        runStatus: debugReport?.status || null,
        focusNodeId: focusNodeId || null,
        edgeCount: edges.length,
        checkpointCount: checkpoints.length,
      },
      providerAccounts,
    });

    if (indraResp.ok && indraResp.result && Array.isArray(indraResp.result.nodeEvaluations)) {
      return {
        ok: true,
        source: 'indra_decision_provider',
        runId: debugReport?.runId || null,
        ...indraResp.result,
        indraRouting: indraResp.observability,
      };
    }

    if (!allowDeterministicFallback) {
      return {
        ok: false,
        source: 'indra_decision_provider',
        error: indraResp.error,
        indraRouting: indraResp.observability,
      };
    }

    // Deterministic evidence-backed scoring over actual debug report nodes, edges, and checkpoints
    const nodeEvaluations = nodes.map((node) => {
      const nodeId = node.nodeId || node.id;
      const status = String(node.status || '').toLowerCase();
      const hasError = Boolean(node.error || status === 'failed' || status === 'error' || status === 'timed_out');
      const isSkippedOrBlocked = status === 'skipped' || status === 'cancelled' || status === 'blocked';
      const durationMs = Number(node.durationMs) || 0;
      const nodeCheckpoints = checkpoints.filter((cp) => (cp.nodeId || cp.node_id) === nodeId);

      let severityScore = 0.05;
      const findings = [];
      if (hasError) {
        severityScore = 0.95;
        findings.push(`Node failed with error: ${redactIndraSecrets(typeof node.error === 'string' ? node.error : (node.error?.message || status))}`);
      } else if (isSkippedOrBlocked) {
        severityScore = 0.6;
        findings.push(`Node ended in "${status}" state, likely due to an upstream failure or cancellation.`);
      } else if (durationMs > 10_000) {
        severityScore = 0.45;
        findings.push(`High execution latency (${durationMs}ms).`);
      }

      return {
        nodeId,
        status: node.status || 'unknown',
        problemScore: Number(severityScore.toFixed(3)),
        likelyCause: findings[0] || 'Completed normally with no detected anomalies.',
        evidence: {
          checkpointIds: nodeCheckpoints.map((cp) => cp.checkpointId || cp.id).filter(Boolean),
          durationMs,
          error: node.error ? redactIndraSecrets(node.error) : null,
        },
      };
    }).sort((a, b) => b.problemScore - a.problemScore);

    const problematicIds = new Set(nodeEvaluations.filter((n) => n.problemScore >= 0.5).map((n) => n.nodeId));
    const suspiciousPaths = [];
    for (const edge of edges) {
      const src = edge.source || edge.from;
      const tgt = edge.target || edge.to;
      if (problematicIds.has(src) || problematicIds.has(tgt)) {
        suspiciousPaths.push({
          edgeId: edge.edgeId || edge.id || `${src}->${tgt}`,
          source: src,
          target: tgt,
          reason: problematicIds.has(src) && problematicIds.has(tgt)
            ? `Failure propagated from "${src}" into downstream node "${tgt}".`
            : problematicIds.has(src)
              ? `Upstream node "${src}" produced an error or anomaly feeding "${tgt}".`
              : `Downstream node "${tgt}" failed after receiving transfer from "${src}".`,
        });
      }
    }

    const recommendations = [];
    for (const evalItem of nodeEvaluations.filter((n) => n.problemScore >= 0.5)) {
      recommendations.push({
        nodeId: evalItem.nodeId,
        action: evalItem.status === 'failed' || evalItem.evidence.error
          ? `Inspect input mapping and error payload on "${evalItem.nodeId}", then fix credentials/inputs or add a fallback branch.`
          : `Resolve upstream failure before rerunning "${evalItem.nodeId}".`,
        evidenceCheckpointIds: evalItem.evidence.checkpointIds,
      });
    }

    return {
      ok: true,
      source: 'deterministic_evidence_analyzer',
      runId: debugReport?.runId || null,
      workflowId: debugReport?.workflowId || null,
      nodeEvaluations,
      suspiciousPaths,
      recommendations,
      summary: problematicIds.size > 0
        ? `Identified ${problematicIds.size} problematic node(s) and ${suspiciousPaths.length} suspicious dependency edge(s) from deterministic execution checkpoints.`
        : 'No failing or anomalous nodes detected in execution evidence.',
      indraRouting: {
        ...(indraResp.observability || {}),
        providerFallbackMode: 'deterministic_evidence_analyzer',
        providerErrorCode: indraResp.error?.code || null,
      },
    };
  }

  /**
   * Phase 7: Christos / Working Brain selection & creation assistance through Indra.
   * Preserves explicit Working Brain binding, authorization, and no implicit global/default Brain.
   */
  async function assistBrainSelection({
    intention,
    workingBrains = [],
    persistentBrains = [],
    currentSessionBrainId = null,
    allowDeterministicFallback = true,
    providerAccounts = null,
  } = {}) {
    const cleanIntention = trimString(intention);
    if (!cleanIntention) {
      return {
        ok: true,
        action: 'clarify',
        autoBound: false,
        recommendedWorkingBrainId: null,
        recommendedPersistentBrainIds: [],
        rationale: 'Provide an intention or topic to evaluate available Working Brains and persistent Brains.',
        rankedWorkingBrains: [],
        rankedPersistentBrains: [],
      };
    }

    const wbCandidates = workingBrains.map((wb) => ({
      id: wb.id,
      label: wb.name || wb.id,
      description: wb.description || '',
      domainTags: Array.isArray(wb.domainTags || wb.domain_tags) ? (wb.domainTags || wb.domain_tags) : [],
      mountedBrainIds: Array.isArray(wb.mountedBrainIds || wb.mounted_brain_ids) ? (wb.mountedBrainIds || wb.mounted_brain_ids) : [],
    }));

    const pbCandidates = persistentBrains.map((pb) => ({
      id: pb.id,
      label: pb.name || pb.id,
      description: pb.description || '',
      domainTags: Array.isArray(pb.domainTags || pb.domain_tags) ? (pb.domainTags || pb.domain_tags) : [],
    }));

    const operation = wbCandidates.length > 0 ? 'brain_select' : 'brain_create_select';
    const indraResp = await execute({
      operation,
      intention: cleanIntention,
      candidates: [
        ...wbCandidates.map((c) => ({ ...c, candidateType: 'working_brain' })),
        ...pbCandidates.map((c) => ({ ...c, candidateType: 'persistent_brain' })),
      ],
      context: {
        currentSessionBrainId: currentSessionBrainId || null,
        workingBrainCount: wbCandidates.length,
        persistentBrainCount: pbCandidates.length,
      },
      providerAccounts,
    });

    if (indraResp.ok && indraResp.result) {
      const selectedId = trimString(indraResp.result.selectedOptionId || indraResp.result.selectedId);
      const matchedWb = wbCandidates.find((wb) => wb.id === selectedId);
      if (matchedWb) {
        return {
          ok: true,
          action: 'select_existing',
          autoBound: false,
          recommendedWorkingBrainId: matchedWb.id,
          recommendedWorkingBrainName: matchedWb.label,
          recommendedPersistentBrainIds: matchedWb.mountedBrainIds,
          rationale: indraResp.result.rationale || `Indra selected existing Working Brain "${matchedWb.label}".`,
          rankedWorkingBrains: indraResp.result.rankings || [{ id: matchedWb.id, score: indraResp.result.confidence ?? 0.9 }],
          rankedPersistentBrains: [],
          indraRouting: indraResp.observability,
        };
      }
      const matchedPb = pbCandidates.find((pb) => pb.id === selectedId);
      if (matchedPb || indraResp.result.recommendCreateNew) {
        return {
          ok: true,
          action: 'create_new',
          autoBound: false,
          recommendedWorkingBrainId: null,
          recommendedNewWorkingBrain: {
            name: cleanIntention.slice(0, 80),
            description: cleanIntention,
            mountPersistentBrainIds: matchedPb ? [matchedPb.id] : [],
          },
          recommendedPersistentBrainIds: matchedPb ? [matchedPb.id] : [],
          rationale: indraResp.result.rationale || 'Indra recommends creating a new Working Brain for this intention.',
          rankedWorkingBrains: [],
          rankedPersistentBrains: matchedPb ? [{ id: matchedPb.id, label: matchedPb.label, score: indraResp.result.confidence ?? 0.85 }] : [],
          indraRouting: indraResp.observability,
        };
      }
    }

    if (!allowDeterministicFallback) {
      return {
        ok: false,
        action: 'error',
        autoBound: false,
        error: indraResp.error,
        indraRouting: indraResp.observability,
      };
    }

    const rankedWb = deterministicScoreCandidates(cleanIntention, wbCandidates);
    const rankedPb = deterministicScoreCandidates(cleanIntention, pbCandidates);
    const bestWb = rankedWb[0] || null;
    const bestPb = rankedPb[0] || null;

    if (bestWb && bestWb.score >= 0.25) {
      return {
        ok: true,
        action: 'select_existing',
        autoBound: false,
        recommendedWorkingBrainId: bestWb.id,
        recommendedWorkingBrainName: bestWb.label,
        recommendedPersistentBrainIds: bestWb.candidate.mountedBrainIds || [],
        rationale: `Matched existing Working Brain "${bestWb.label}" (score ${bestWb.score}) based on authorized catalogue metadata.`,
        rankedWorkingBrains: rankedWb.map((r) => ({ id: r.id, label: r.label, score: r.score })),
        rankedPersistentBrains: rankedPb.slice(0, 3).map((r) => ({ id: r.id, label: r.label, score: r.score })),
        indraRouting: {
          ...(indraResp.observability || {}),
          providerFallbackMode: 'deterministic_brain_matcher',
          providerErrorCode: indraResp.error?.code || null,
        },
      };
    }

    const mountIds = bestPb && bestPb.score > 0 ? [bestPb.id] : [];
    return {
      ok: true,
      action: 'create_new',
      autoBound: false,
      recommendedWorkingBrainId: null,
      recommendedNewWorkingBrain: {
        name: cleanIntention.slice(0, 80),
        description: cleanIntention,
        mountPersistentBrainIds: mountIds,
      },
      recommendedPersistentBrainIds: mountIds,
      rationale: mountIds.length > 0
        ? `No existing Working Brain strongly matched "${cleanIntention}". Recommend creating a new Working Brain mounting persistent Brain "${bestPb.label}".`
        : `No existing Working Brain strongly matched "${cleanIntention}". Recommend creating a new topic-specific Working Brain.`,
      rankedWorkingBrains: rankedWb.slice(0, 3).map((r) => ({ id: r.id, label: r.label, score: r.score })),
      rankedPersistentBrains: rankedPb.slice(0, 3).map((r) => ({ id: r.id, label: r.label, score: r.score })),
      indraRouting: {
        ...(indraResp.observability || {}),
        providerFallbackMode: 'deterministic_brain_matcher',
        providerErrorCode: indraResp.error?.code || null,
      },
    };
  }

  /**
   * Agent discovery & selection through existing ATAX agent infrastructure.
   */
  async function selectAgent({
    intention,
    agents = [],
    workingBrain = null,
    allowDeterministicFallback = true,
    providerAccounts = null,
  } = {}) {
    const indraResp = await execute({
      operation: 'agent_select',
      intention: trimString(intention),
      candidates: agents.map((a) => ({
        id: a.id || a.agentId,
        label: a.name || a.id || a.agentId,
        description: a.description || '',
        capabilities: Array.isArray(a.capabilities) ? a.capabilities : [],
      })),
      workingBrain,
      providerAccounts,
    });

    if (indraResp.ok && indraResp.result) {
      return {
        ok: true,
        selectedAgentId: indraResp.result.selectedOptionId || indraResp.result.selectedId || null,
        rankings: indraResp.result.rankings || [],
        rationale: indraResp.result.rationale || '',
        indraRouting: indraResp.observability,
      };
    }

    if (!allowDeterministicFallback) {
      return { ok: false, error: indraResp.error, indraRouting: indraResp.observability };
    }

    const ranked = deterministicScoreCandidates(intention, agents);
    return {
      ok: true,
      selectedAgentId: ranked[0]?.id || null,
      rankings: ranked.map((r) => ({ id: r.id, label: r.label, score: r.score })),
      rationale: ranked[0] ? `Selected agent "${ranked[0].label}" based on capability match.` : 'No agents available.',
      indraRouting: {
        ...(indraResp.observability || {}),
        providerFallbackMode: 'deterministic_agent_matcher',
        providerErrorCode: indraResp.error?.code || null,
      },
    };
  }

  return Object.freeze({
    version: INDRA_VERSION,
    decisionRegistry: activeDecisionRegistry,
    gravityEngine: activeGravity,
    execute,
    assistWorkflowComposition,
    assistWorkflowDebugging,
    assistBrainSelection,
    selectAgent,
  });
}

export async function executeIndraOperation(request, options = {}) {
  const service = createIndraService(options);
  return await service.execute(request);
}

