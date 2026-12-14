/**
 * Canonical agent-facing request envelope and request lineage commit operations.
 *
 * Modes:
 * - hydrate: context initialization only (Cortex wake + bounded context pack; no WorkSocket discovery)
 * - work: genuine shared Agent Work Resolution (hydration + canonical WorkSocket discovery +
 *   inherited domain tags + intelligence matching + work-type classification + blockers + claimability;
 *   read-only — never claims automatically)
 * - inspect: diagnostic and investigative context (no claiming or mutation)
 * - continue: restore durable principal-bound request and execution lineage across sessions,
 *   optionally refreshing work resolution or expanding context
 */
import { createDurableContextStore, registerActionContext, retrieveContext } from './context-service.mjs';
import { extractPrincipalIdentity } from './context-contract.mjs';
import { domainSpaceTools } from './domain-space-tools.mjs';
import { resolveAgentWork } from './agent-work-resolution.mjs';
import { buildDelegationGuidance } from '../../shared/work-socket-delegation-contract.mjs';
import { buildDelegationGuidance as buildContinuityDelegationGuidance } from '../../shared/agent-work-continuity-contract.mjs';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const modes = new Set(['hydrate', 'work', 'inspect', 'continue']);

function unwrapToolResult(result) {
  if (result?.isError) throw new Error(result.content?.[0]?.text || 'Context hydration failed.');
  return result?.structuredContent?.result ?? result;
}

function findDomainOperation(name) {
  const entry = domainSpaceTools.find((tool) => tool.name === name);
  if (entry && typeof entry.invoke === 'function') return entry;
  // Focal viewport + atax_domain_space_roam superseded legacy wake/context_pack public operations.
  if (name === 'atax_domain_space_wake' || name === 'atax_domain_space_context_pack') {
    const roam = domainSpaceTools.find((tool) => tool.name === 'atax_domain_space_roam');
    if (roam && typeof roam.invoke === 'function') {
      return {
        name,
        invoke: async (args, db, principal, ctx) => {
          const res = await roam.invoke({
            query: args?.query,
            domain_tags: args?.domain_tags,
            entity_id: args?.entity_id,
            parent_id: args?.parent_id,
            limit: args?.limit_per_type ?? args?.limit ?? 10,
            reinforce: args?.record_hebbian_edges !== false,
          }, db, principal, ctx);
          return res;
        },
      };
    }
  }
  throw new Error(`Required ATAX primitive is unavailable: ${name}`);
}

function buildCanonicalLineage({
  requestId,
  workingBrainId = null,
  recommendedCandidate = null,
  agent = null,
  priorLineage = null,
  execution = null,
  verification = null,
  evidence = null,
} = {}) {
  const candLineage = recommendedCandidate?.lineage || {};
  const prior = priorLineage && typeof priorLineage === 'object' ? priorLineage : {};
  return {
    request_id: requestId,
    action_id: requestId,
    working_brain_id: workingBrainId ?? candLineage.working_brain_id ?? prior.working_brain_id ?? null,
    system_key: candLineage.system_key ?? prior.system_key ?? null,
    vision_id: candLineage.vision_id ?? prior.vision_id ?? null,
    goal_id: candLineage.goal_id ?? prior.goal_id ?? null,
    task_id: candLineage.task_id ?? prior.task_id ?? null,
    socket_id: candLineage.socket_id ?? prior.socket_id ?? null,
    socket_type: candLineage.socket_type ?? prior.socket_type ?? null,
    capabilities: Array.isArray(candLineage.required_capabilities)
      ? candLineage.required_capabilities
      : Array.isArray(prior.capabilities)
        ? prior.capabilities
        : [],
    intelligence: {
      model_id: agent?.identity?.model_id ?? candLineage.intelligence_model_id ?? prior.intelligence?.model_id ?? null,
      provider_id: agent?.identity?.provider_id ?? prior.intelligence?.provider_id ?? null,
      score: agent?.identity?.intelligence_score ?? prior.intelligence?.score ?? null,
    },
    worker_or_agent: {
      agent_id: agent?.identity?.agent_id ?? candLineage.agent_id ?? prior.worker_or_agent?.agent_id ?? null,
      adapter: agent?.identity?.adapter ?? prior.worker_or_agent?.adapter ?? 'external',
      principal_id: agent?.identity?.principal_id ?? prior.worker_or_agent?.principal_id ?? null,
    },
    execution: execution ?? prior.execution ?? null,
    verification: verification ?? prior.verification ?? {
      status: 'pending_independent_verification',
      independent_verification_required: true,
    },
    evidence: evidence ?? prior.evidence ?? [],
  };
}

export async function ataxRequest({
  intent,
  mode = 'hydrate',
  request_id = null,
  context_ref = null,
  working_brain_id = null,
  entity_id = null,
  parent_id = null,
  domain_tags = [],
  hydration_stage = 'task_hydration',
  max_budget_chars = 12000,
  limit_per_type = 6,
  agent_profile = null,
  socket_type = null,
  system_key = null,
  priority = null,
  include_blocked = true,
  refresh_work = false,
  expand_context = false,
  limit = 20,
  offset = 0,
  raw_sockets = null,
  graph_nodes = null,
  graph_metrics = null,
  principal,
  db,
  env = {},
  nowMs = Date.now(),
} = {}) {
  const query = typeof intent === 'string' ? intent.trim() : '';
  if (!query || query.length > 500) throw new TypeError('intent is required (maximum 500 characters).');
  if (!modes.has(mode)) throw new TypeError('mode must be hydrate, work, inspect, or continue.');
  if (typeof working_brain_id !== 'string' || !working_brain_id.trim()) throw new TypeError('working_brain_id is required. Select a Working Brain before submitting an ATAX request.');
  const requestedId = request_id || context_ref?.action_id || null;
  if (requestedId && !uuidPattern.test(requestedId)) throw new TypeError('request_id must be a UUID.');
  if (mode === 'continue' && !requestedId) throw new TypeError('continue mode requires request_id or context_ref.');

  let requestId = requestedId;
  let envelope;
  let priorActionMeta = null;
  let priorResultSummary = null;

  if (requestId) {
    const { principalId, clientId } = extractPrincipalIdentity(principal);
    const store = createDurableContextStore(db, env);
    const rawLookup = await store.getAction(requestId, principalId, clientId);
    const prior = await retrieveContext({
      action_id: requestId,
      working_brain_id,
      max_context_chars: max_budget_chars,
      principal,
      db,
      env,
    });
    if (!prior?.ok) throw new Error(prior?.error || 'Request context is unavailable to this principal/client.');
    envelope = { ...prior, storage: rawLookup?.storage || prior.storage || 'existing_context_ledger' };
    priorActionMeta = rawLookup?.record?.action_metadata ?? prior.action_record?.action_metadata ?? null;
    priorResultSummary = rawLookup?.record?.action_result_summary ?? prior.action_record?.action_result_summary ?? null;
  }

  const effectiveWorkingBrainId = working_brain_id
    ?? envelope?.working_brain_id
    ?? envelope?.action_record?.working_brain_id
    ?? null;
  const effectiveDomainTags = Array.isArray(domain_tags) && domain_tags.length > 0
    ? domain_tags
    : Array.isArray(priorActionMeta?.domain_tags)
      ? priorActionMeta.domain_tags
      : [];
  const effectiveAgentProfile = agent_profile ?? priorActionMeta?.agent_profile ?? null;

  let wake = null;
  let context = null;
  let workResolution = null;
  let diagnostics = null;

  const shouldResolveWork = mode === 'work'
    || (mode === 'continue' && (refresh_work || priorResultSummary?.mode === 'work'));

  if (shouldResolveWork) {
    workResolution = await resolveAgentWork({
      intent: query,
      request_id: requestId,
      working_brain_id: effectiveWorkingBrainId,
      entity_id,
      parent_id,
      domain_tags: effectiveDomainTags,
      hydration_stage,
      max_budget_chars,
      limit_per_type,
      agent: effectiveAgentProfile,
      adapter: 'external',
      filters: {
        ...(socket_type ? { socketType: socket_type } : {}),
        ...(system_key ? { systemKey: system_key } : {}),
        ...(priority ? { priority } : {}),
        limit,
        offset,
      },
      include_blocked,
      include_hydration: mode !== 'continue' || Boolean(expand_context),
      raw_sockets,
      graph_nodes,
      graph_metrics,
      principal,
      db,
      env,
      nowMs,
    });
    wake = workResolution.cortex ?? null;
    context = workResolution.context ?? null;
  } else if (mode === 'hydrate' || mode === 'inspect') {
    const wakeTool = findDomainOperation('atax_domain_space_wake');
    const packTool = findDomainOperation('atax_domain_space_context_pack');
    wake = unwrapToolResult(await wakeTool.invoke({
      query,
      domain_tags: effectiveDomainTags,
      entity_id,
      parent_id,
      record_hebbian_edges: false,
      limit_per_type: Math.min(15, limit_per_type),
    }, db, principal, { env }));
    context = unwrapToolResult(await packTool.invoke({
      query,
      domain_tags: effectiveDomainTags,
      entity_id,
      parent_id,
      hydration_stage,
      max_budget_chars,
      limit_per_type,
    }, db, principal, { env }));
    if (mode === 'inspect') {
      diagnostics = {
        mode: 'inspect',
        read_only: true,
        work_discovery_executed: false,
        hydration_stage,
        budget_chars: max_budget_chars,
        working_brain_id: effectiveWorkingBrainId,
        domain_tags: effectiveDomainTags,
      };
    }
  }

  // Register a new durable request envelope if this is a fresh request
  if (!requestId) {
    const initialLineage = buildCanonicalLineage({
      requestId: null,
      workingBrainId: effectiveWorkingBrainId ?? workResolution?.brains?.working_brain_id ?? null,
      recommendedCandidate: workResolution?.recommended_candidate ?? null,
      agent: workResolution?.agent ?? null,
    });
    envelope = await registerActionContext({
      actionName: 'atax_request',
      actionArgs: {
        intent: query,
        mode,
        hydration_stage,
        entity_id,
        parent_id,
        domain_tags: effectiveDomainTags,
        ...(effectiveAgentProfile ? { agent_profile: effectiveAgentProfile } : {}),
      },
      actionResult: {
        request_type: 'canonical_agent_request',
        mode,
        lifecycle: mode === 'work' ? 'work_resolved' : mode === 'inspect' ? 'inspected' : 'hydrated',
        lineage: initialLineage,
        ...(workResolution ? {
          work_summary: workResolution.summary,
          recommended_socket_id: workResolution.recommended_candidate?.socket_id ?? null,
          recommended_socket_type: workResolution.recommended_candidate?.socket_type ?? null,
        } : {}),
      },
      semanticTags: effectiveDomainTags,
      workingBrainId: effectiveWorkingBrainId ?? workResolution?.brains?.working_brain_id ?? null,
      principal,
      db,
      env,
    });
    requestId = envelope.action_id;
    if (workResolution) {
      workResolution.request_id = requestId;
      for (const candidate of workResolution.candidates) {
        candidate.lineage.request_id = requestId;
      }
    }
  }

  const lineage = buildCanonicalLineage({
    requestId,
    workingBrainId: effectiveWorkingBrainId ?? envelope?.working_brain_id ?? workResolution?.brains?.working_brain_id ?? null,
    recommendedCandidate: workResolution?.recommended_candidate ?? null,
    agent: workResolution?.agent ?? null,
    priorLineage: priorResultSummary?.lineage ?? null,
  });

  const durableStore = envelope?.storage || 'existing_context_ledger';
  const delegationModality = mode === 'work' || (mode === 'continue' && shouldResolveWork)
    ? 'work'
    : mode === 'inspect'
      ? 'planning'
      : 'conversation';
  const delegationLevel = workResolution?.recommended_candidate?.socket_type
    || socket_type
    || lineage.socket_type
    || 'task';
  const delegationGuidance = buildDelegationGuidance({
    level: ['vision', 'goal', 'task'].includes(String(delegationLevel || '').toLowerCase())
      ? String(delegationLevel).toLowerCase()
      : 'task',
    socketId: workResolution?.recommended_candidate?.socket_id || lineage.socket_id || null,
    title: workResolution?.recommended_candidate?.title || '',
    budget: workResolution?.budget ?? null,
    claimActive: false,
    modality: delegationModality,
  });

  if (workResolution && Array.isArray(workResolution.candidates)) {
    for (const candidate of workResolution.candidates) {
      candidate.delegation_guidance = buildContinuityDelegationGuidance({
        socketType: candidate.socket_type,
        socketId: candidate.socket_id,
      });
    }
  }

  return {
    contract_version: 'atax-request-v1',
    request_id: requestId,
    mode,
    status: mode === 'continue'
      ? 'resumed'
      : mode === 'work'
        ? 'work_resolved'
        : mode === 'inspect'
          ? 'inspected'
          : 'hydrated',
    context_ref: envelope.context_ref || context_ref || {
      version: 'atax-context-v1',
      action_id: requestId,
      endpoint: 'atax_context_get',
      retrieval: 'lazy',
      expires_at: envelope.expires_at || null,
    },
    lineage,
    provenance: {
      source: 'ATAX canonical MCP primitives',
      hydration: mode === 'continue'
        ? (shouldResolveWork ? 'request_context_resume+agent_work_resolution' : 'request_context_resume')
        : mode === 'work'
          ? 'agent_work_resolution(atax_domain_space_wake+atax_domain_space_context_pack+atax_work_socket_discover)'
          : 'atax_domain_space_wake+atax_domain_space_context_pack',
      durable_store: durableStore,
      work_discovery_executed: shouldResolveWork,
    },
    ...(wake ? { cortex: wake } : {}),
    ...(context ? { context } : {}),
    ...(diagnostics ? { diagnostics } : {}),
    ...(workResolution ? {
      work_resolution: {
        contract_version: workResolution.contract_version,
        adapter: workResolution.adapter,
        agent: workResolution.agent,
        brains: workResolution.brains,
        rules_and_constraints: workResolution.rules_and_constraints,
        memories: workResolution.memories,
        candidates: workResolution.candidates,
        claimable_candidates: workResolution.claimable_candidates,
        eligible_candidates: workResolution.eligible_candidates,
        blocked_candidates: workResolution.blocked_candidates,
        recommended_candidate: workResolution.recommended_candidate,
        summary: workResolution.summary,
        authorization_policy: workResolution.authorization_policy,
        budget: workResolution.budget,
        provenance: workResolution.provenance,
      },
      claim_required: true,
    } : {}),
    ...(mode === 'continue' ? { prior_request: envelope } : {}),
    next: mode === 'work'
      ? [
        'atax_claim_socket (mandatory live atomic claim before execution)',
        'execute externally or decompose via atax_decomposition_validate + atax_decomposition_commit',
        'atax_commit_socket (persist execution outcome and evidence)',
        'atax_verify_task_evidence (independent verification)',
        'atax_request_commit (record request lineage closeout)',
      ]
      : mode === 'continue'
        ? ['atax_context_get', 'atax_request', 'atax_request_commit']
        : mode === 'inspect'
          ? ['atax_context_get for lazy expansion', 'atax_request(mode: "work") for work discovery']
          : ['atax_context_get for lazy expansion', 'atax_request(mode: "work") for work discovery', 'execute externally'],
    delegation_guidance: delegationGuidance,
    execution_policy: 'ATAX does not spawn or schedule agents; intelligence matching and attachment never authorize execution; a live atomic claim is required before mutating or executing work.',
  };
}

/**
 * Persists durable execution, verification, and evidence lineage linked to an existing request_id.
 * Enforces principal isolation and independent verification (executor cannot self-verify).
 */
export async function ataxRequestCommit({
  request_id,
  socket_id = null,
  socket_type = null,
  system_key = null,
  vision_id = null,
  goal_id = null,
  task_id = null,
  working_brain_id = null,
  capabilities = [],
  intelligence = null,
  worker_or_agent = null,
  execution = {},
  verification = null,
  evidence = [],
  principal,
  db,
  env = {},
} = {}) {
  if (!request_id || !uuidPattern.test(String(request_id))) {
    throw new TypeError('request_id must be a valid UUID.');
  }
  if (typeof working_brain_id !== 'string' || !working_brain_id.trim()) {
    throw new TypeError('working_brain_id is required for every request commit.');
  }
  const { principalId, clientId } = extractPrincipalIdentity(principal);
  const store = createDurableContextStore(db, env);
  const rawLookup = await store.getAction(request_id, principalId, clientId);
  const prior = await retrieveContext({ action_id: request_id, working_brain_id, principal, db, env });
  if (!prior?.ok) {
    throw new Error(prior?.error || 'Request context is unavailable to this principal/client.');
  }

  const executorId = String(
    execution?.executed_by
    ?? worker_or_agent?.agent_id
    ?? principal?.id
    ?? ''
  ).trim();
  const verifierId = verification?.verifier_id ? String(verification.verifier_id).trim() : null;
  const requestedVerificationStatus = String(verification?.status || 'pending_independent_verification').trim().toLowerCase();

  if (requestedVerificationStatus === 'verified') {
    if (!verifierId) {
      throw new Error('Independent verification requires a verifier_id.');
    }
    if (executorId && verifierId === executorId) {
      throw new Error('Independent verification violation: executor cannot self-verify its own work.');
    }
  }

  const priorLineage = rawLookup?.record?.action_result_summary?.lineage
    ?? prior.action_record?.action_result_summary?.lineage
    ?? {};

  const normalizedEvidence = (Array.isArray(evidence) ? evidence : []).map((item) => ({
    ...(item && typeof item === 'object' ? item : { summary: String(item) }),
    recorded_at: item?.recorded_at || new Date().toISOString(),
  }));

  const committedLineage = {
    request_id,
    working_brain_id: working_brain_id ?? priorLineage.working_brain_id ?? prior.working_brain_id ?? null,
    system_key: system_key ?? priorLineage.system_key ?? null,
    vision_id: vision_id ?? priorLineage.vision_id ?? null,
    goal_id: goal_id ?? priorLineage.goal_id ?? null,
    task_id: task_id ?? priorLineage.task_id ?? null,
    socket_id: socket_id ?? priorLineage.socket_id ?? null,
    socket_type: socket_type ?? priorLineage.socket_type ?? null,
    capabilities: Array.isArray(capabilities) && capabilities.length ? capabilities : (priorLineage.capabilities ?? []),
    intelligence: intelligence ?? priorLineage.intelligence ?? null,
    worker_or_agent: worker_or_agent ?? priorLineage.worker_or_agent ?? null,
    execution: {
      ...(execution && typeof execution === 'object' ? execution : {}),
      executed_by: executorId || null,
      committed_at: new Date().toISOString(),
    },
    verification: {
      status: requestedVerificationStatus,
      verifier_id: verifierId,
      independent_verification_required: true,
      independent: Boolean(verifierId && verifierId !== executorId),
    },
    evidence: normalizedEvidence,
  };

  const commitRecord = await registerActionContext({
    actionName: 'atax_request_commit',
    actionArgs: {
      request_id,
      socket_id: committedLineage.socket_id,
      socket_type: committedLineage.socket_type,
      verification_status: committedLineage.verification.status,
    },
    actionResult: {
      request_type: 'canonical_request_commit',
      parent_request_id: request_id,
      lineage: committedLineage,
      evidence_count: normalizedEvidence.length,
    },
    semanticTags: Array.isArray(prior.action_record?.semantic_tags) ? prior.action_record.semantic_tags : [],
    workingBrainId: committedLineage.working_brain_id,
    principal,
    db,
    env,
  });

  return {
    ok: true,
    contract_version: 'atax-request-commit-v1',
    request_id,
    commit_action_id: commitRecord.action_id,
    context_ref: commitRecord.context_ref,
    lineage: committedLineage,
    provenance: {
      durable_store: commitRecord.storage || 'existing_context_ledger',
      committed_at: commitRecord.created_at || new Date().toISOString(),
    },
  };
}

export const requestOrchestrationTool = {
  name: 'atax_request',
  description: 'Canonical agent-facing request entrypoint. Supports hydrate (context only), work (shared Agent Work Resolution with canonical WorkSocket discovery, inherited domain tags, intelligence matching, work-type classification, blockers, and claimability), inspect (diagnostic read-only context), and continue (durable principal-bound request lineage resume). Read-only; never claims or executes work.',
  scope: 'atax:read',
  inputSchema: {
    type: 'object',
    properties: {
      intent: { type: 'string', minLength: 1, maxLength: 500 },
      mode: { type: 'string', enum: ['hydrate', 'work', 'inspect', 'continue'] },
      request_id: { type: 'string', maxLength: 36 },
      context_ref: { type: 'object' },
      working_brain_id: { type: 'string', maxLength: 160 },
      entity_id: { type: 'string', maxLength: 120 },
      parent_id: { type: 'string', maxLength: 120 },
      domain_tags: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 80 } },
      hydration_stage: { type: 'string', enum: ['orientation', 'task_hydration', 'execution_hydration', 'refresh'] },
      max_budget_chars: { type: 'integer', minimum: 1000, maximum: 60000 },
      limit_per_type: { type: 'integer', minimum: 1, maximum: 15 },
      agent_profile: {
        type: 'object',
        description: 'Optional agent identity and intelligence profile (dimensions, domainTags, capabilities, modelId, providerId, agentId).',
      },
      socket_type: { type: 'string', enum: ['system', 'subsystem', 'vision', 'goal', 'task'] },
      system_key: { type: 'string', maxLength: 80 },
      priority: { type: 'string', enum: ['critical', 'high', 'medium', 'normal', 'low', 'p0', 'p1', 'p2', 'p3'] },
      include_blocked: { type: 'boolean' },
      refresh_work: { type: 'boolean' },
      expand_context: { type: 'boolean' },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      offset: { type: 'integer', minimum: 0, maximum: 10000 },
    },
    required: ['intent', 'working_brain_id'],
    additionalProperties: false,
  },
  invoke: async (args, db, principal, ctx = {}) => {
    try { return await ataxRequest({ ...args, principal, db, env: ctx.env || {} }); }
    catch (error) {
      return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'ATAX request orchestration failed.' }] };
    }
  },
};

export const requestCommitTool = {
  name: 'atax_request_commit',
  description: 'Persist durable execution, evidence, and independent verification lineage linked to an existing principal-bound request_id.',
  scope: 'atax:write',
  inputSchema: {
    type: 'object',
    properties: {
      request_id: { type: 'string', minLength: 36, maxLength: 36 },
      socket_id: { type: 'string', maxLength: 160 },
      socket_type: { type: 'string', enum: ['system', 'subsystem', 'vision', 'goal', 'task'] },
      system_key: { type: 'string', maxLength: 80 },
      vision_id: { type: 'string', maxLength: 160 },
      goal_id: { type: 'string', maxLength: 160 },
      task_id: { type: 'string', maxLength: 160 },
      working_brain_id: { type: 'string', maxLength: 160 },
      capabilities: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 80 } },
      intelligence: { type: 'object' },
      worker_or_agent: { type: 'object' },
      execution: { type: 'object' },
      verification: { type: 'object' },
      evidence: { type: 'array', maxItems: 50, items: { type: 'object' } },
    },
    required: ['request_id', 'working_brain_id'],
    additionalProperties: false,
  },
  invoke: async (args, db, principal, ctx = {}) => {
    try { return await ataxRequestCommit({ ...args, principal, db, env: ctx.env || {} }); }
    catch (error) {
      return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'ATAX request commit failed.' }] };
    }
  },
};
