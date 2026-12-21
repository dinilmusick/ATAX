/**
 * ATAX Plan Orchestration Service (`atax_plan`).
 *
 * Top-level orchestrator endpoint enabling MCP clients to:
 *  1. `assess` — Determine whether a user request warrants a structured plan,
 *     whether to reuse or create a Working Brain, check internally available LLMs,
 *     and receive ready-to-execute `atax_plan` commands for creating and connecting Visions.
 *  2. `create_visions` — Bind or create a Working Brain, create Visions in topological
 *     order, wire Vision-to-Vision dependencies (enforcing DAG acyclicity), and
 *     automatically spawn ATAX internal LLM agents (`executeWeightedInference` via
 *     `ctx.executionCtx.waitUntil` or awaited) to flesh each Vision into Goals and
 *     each Goal into validated Techne Workflows.
 *  3. `status` — Inspect plan progress across Visions, Goals, Workflows, ordering,
 *     and internal LLM fleshing status so the orchestrator client can verify direction.
 *  4. `edit` — Update Visions, add/remove Visions or connections (with cycle checks),
 *     update Goals, and re-trigger internal LLM fleshing on edited Visions.
 */
import {
  addCustomDomainNode,
  addCustomEdge,
  deleteCustomDomainNode,
  deleteCustomEdge,
  getBrainStateRef,
  getWorkingBrain,
  getWorkingBrainSummary,
  listCustomEdges,
  listWorkingBrains,
  updateCustomDomainNode,
} from './brain-store.mjs';
import {
  executeWeightedInference,
  listInferenceProviders,
} from './inference-tools.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// In-memory runtime registry for per-Working-Brain plan fleshing telemetry
// (maps scopeKey -> Map<visionId, VisionFleshState>).
const _planFleshRegistry = new Map();

function getScopeFleshMap(scopeKey) {
  if (!_planFleshRegistry.has(scopeKey)) {
    _planFleshRegistry.set(scopeKey, new Map());
  }
  return _planFleshRegistry.get(scopeKey);
}

function normalizeTags(raw) {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .map((t) => String(t || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, ''))
        .filter(Boolean)
    )
  ).slice(0, 24);
}

function tokenizeText(text = '') {
  return Array.from(
    new Set(
      String(text || '')
        .toLowerCase()
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3)
    )
  );
}

function slugifyName(text = '', fallback = 'planned-work') {
  const clean = String(text || '')
    .trim()
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return fallback;
  return clean.slice(0, 80);
}

function parseJsonFromLlmText(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const startObj = candidate.indexOf('{');
    const endObj = candidate.lastIndexOf('}');
    if (startObj >= 0 && endObj > startObj) {
      try {
        return JSON.parse(candidate.slice(startObj, endObj + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Compute topological order and detect cycles across a set of nodes and directed edges.
 */
export function computePlanTopologicalOrder(nodes = [], edges = []) {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const inDegree = new Map();
  const adj = new Map();
  for (const id of nodeIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  const validEdges = [];
  for (const e of edges) {
    if (!e?.source || !e?.target || e.source === e.target) continue;
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) continue;
    validEdges.push(e);
    adj.get(e.source).push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
  }

  const queue = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) || 0) === 0) queue.push(n.id);
  }
  const order = [];
  const depthById = new Map();
  for (const id of queue) depthById.set(id, 0);

  while (queue.length > 0) {
    const cur = queue.shift();
    order.push(cur);
    const curDepth = depthById.get(cur) || 0;
    for (const next of adj.get(cur) || []) {
      depthById.set(next, Math.max(depthById.get(next) || 0, curDepth + 1));
      const deg = (inDegree.get(next) || 1) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }

  const hasCycle = order.length < nodeIds.size;
  const cyclicNodeIds = hasCycle
    ? Array.from(nodeIds).filter((id) => !order.includes(id))
    : [];

  return {
    order,
    depthById,
    hasCycle,
    cyclicNodeIds,
    validEdges,
  };
}

function getScopeVisions(scopeKey) {
  const state = getBrainStateRef();
  const nodes = Array.isArray(state?.customDomainNodes) ? state.customDomainNodes : [];
  return nodes.filter((n) => n && n.scopeKey === scopeKey && n.domainKind === 'vision');
}

function getVisionGoals(visionId) {
  const state = getBrainStateRef();
  const nodes = Array.isArray(state?.customDomainNodes) ? state.customDomainNodes : [];
  const visionScope = `visions:vision:${visionId}`;
  return nodes.filter(
    (n) => n && n.domainKind === 'goal' && (n.parentId === visionId || n.scopeKey === visionScope)
  );
}

function getAvailableInternalLlms(env, principal) {
  try {
    const providers = listInferenceProviders(env || {}, principal || null);
    const list = Array.isArray(providers?.providers) ? providers.providers : [];
    const ready = list
      .filter((p) => p && (p.configuredAccounts > 0 || p.availableAccounts > 0 || p.enabled === true))
      .map((p) => ({
        providerId: p.providerId || p.id,
        name: p.name || p.providerId || p.id,
        isFreeTier: Boolean(p.isFreeTier),
        configuredAccounts: Number(p.configuredAccounts ?? p.availableAccounts ?? 0),
        defaultModel: p.defaultModel || null,
      }));
    return {
      available: ready.length > 0 || typeof env?.__planLlmExecutor === 'function',
      providerCount: ready.length,
      providers: ready,
    };
  } catch {
    return {
      available: typeof env?.__planLlmExecutor === 'function',
      providerCount: 0,
      providers: [],
    };
  }
}

async function runInternalPlanLlm({ prompt, systemPrompt, env, principal, fetcher, db, preferredProvider = null, preferredModel = null }) {
  if (typeof env?.__planLlmExecutor === 'function') {
    const out = await env.__planLlmExecutor({ prompt, systemPrompt, preferredProvider, preferredModel });
    return {
      mode: 'internal_llm',
      providerId: out?.providerId || 'mock-internal-llm',
      modelId: out?.modelId || 'mock-planner-v1',
      text: typeof out === 'string' ? out : (out?.text || out?.content || JSON.stringify(out?.json ?? out)),
      json: out?.json || parseJsonFromLlmText(typeof out === 'string' ? out : (out?.text || out?.content || '')),
    };
  }

  const res = await executeWeightedInference(
    {
      ...(preferredProvider ? { providerId: preferredProvider } : {}),
      ...(preferredModel ? { model: preferredModel } : {}),
      includePaid: true,
      maxTokens: 1600,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt },
      ],
    },
    principal,
    env || {},
    fetcher,
    db
  );

  const text =
    res?.content
    || res?.text
    || res?.choices?.[0]?.message?.content
    || (typeof res?.output === 'string' ? res.output : '');
  return {
    mode: 'internal_llm',
    providerId: res?.providerId || res?.provider || 'atax-internal',
    modelId: res?.model || res?.modelId || 'weighted-default',
    text,
    json: parseJsonFromLlmText(text),
  };
}

function buildDeterministicGoalsForVision(vision) {
  const baseTitle = String(vision.title || 'Vision').trim();
  const baseDesc = String(vision.description || '').trim();
  const tags = Array.isArray(vision.domainTags) ? vision.domainTags : [];
  return [
    {
      title: `Design & Scope: ${baseTitle}`,
      description: baseDesc
        ? `Define architecture, acceptance criteria, and dependencies for "${baseTitle}". Context: ${baseDesc}`
        : `Define architecture, acceptance criteria, and dependencies for "${baseTitle}".`,
      domainTags: Array.from(new Set([...tags, 'design', 'planning'])).slice(0, 8),
    },
    {
      title: `Implement & Verify: ${baseTitle}`,
      description: `Build, integrate, and verify deliverables for "${baseTitle}" against its acceptance criteria.`,
      domainTags: Array.from(new Set([...tags, 'implementation', 'verification'])).slice(0, 8),
    },
  ];
}

function buildDeterministicWorkflowForGoal(goal, vision) {
  const safeName = `${goal.title || 'Goal'} Workflow`.slice(0, 120);
  return {
    name: safeName,
    description: goal.description || `Executable workflow materialized for goal "${goal.title}" under vision "${vision.title}".`,
    schemaVersion: 1,
    nodes: [
      {
        id: 'prepare_context',
        kind: 'script',
        name: 'Prepare Goal Context',
        config: {
          expression: '({ goal: input.goal || "initialized", status: "prepared" })',
        },
      },
      {
        id: 'verify_outcome',
        kind: 'eval',
        name: 'Verify Goal Outcome',
        config: {
          expression: 'Boolean(input)',
        },
      },
    ],
    edges: [
      {
        source: 'prepare_context',
        sourceHandle: 'out',
        target: 'verify_outcome',
        targetHandle: 'in',
      },
    ],
    outputNodeId: 'verify_outcome',
  };
}

function sanitizeWorkflowDefinition(rawDef, goal, vision) {
  if (!isObj(rawDef) || !Array.isArray(rawDef.nodes) || rawDef.nodes.length === 0) {
    return buildDeterministicWorkflowForGoal(goal, vision);
  }
  const allowedSimpleKinds = new Set(['script', 'branch', 'eval', 'brain_context', 'hydra_drive', 'ferna_furnace', 'terra_burrow', 'capability_endpoint']);
  const nodes = [];
  const seenIds = new Set();
  for (let i = 0; i < Math.min(rawDef.nodes.length, 12); i += 1) {
    const n = rawDef.nodes[i];
    if (!isObj(n)) continue;
    const rawId = typeof n.id === 'string' && n.id.trim() ? n.id.trim().replace(/[^a-zA-Z0-9_-]/g, '_') : `step_${i + 1}`;
    const id = seenIds.has(rawId) ? `${rawId}_${i + 1}` : rawId;
    seenIds.add(id);
    const kind = allowedSimpleKinds.has(n.kind) ? n.kind : 'script';
    const node = {
      id,
      kind,
      ...(typeof n.name === 'string' && n.name.trim() ? { name: n.name.trim().slice(0, 120) } : {}),
      ...(kind === 'script'
        ? { config: isObj(n.config) && typeof n.config.expression === 'string' ? n.config : { expression: 'input' } }
        : kind === 'eval'
          ? { config: isObj(n.config) && typeof n.config.expression === 'string' ? n.config : { expression: 'Boolean(input)' } }
          : { config: isObj(n.config) ? n.config : {} }),
    };
    if (kind === 'capability_endpoint' && n.capabilityId && n.endpointId) {
      node.capabilityCategory = n.capabilityCategory || 'stock';
      node.capabilityId = String(n.capabilityId);
      node.endpointId = String(n.endpointId);
      node.input = isObj(n.input) ? n.input : {};
    }
    nodes.push(node);
  }
  if (nodes.length === 0) return buildDeterministicWorkflowForGoal(goal, vision);

  const edges = [];
  const rawEdges = Array.isArray(rawDef.edges) ? rawDef.edges : [];
  for (const e of rawEdges) {
    if (!isObj(e) || !seenIds.has(e.source) || !seenIds.has(e.target) || e.source === e.target) continue;
    edges.push({
      source: e.source,
      ...(typeof e.sourceHandle === 'string' ? { sourceHandle: e.sourceHandle } : {}),
      target: e.target,
      ...(typeof e.targetHandle === 'string' ? { targetHandle: e.targetHandle } : {}),
    });
  }
  // Ensure sequential chain if LLM omitted edges between multiple nodes
  if (edges.length === 0 && nodes.length > 1) {
    for (let i = 0; i < nodes.length - 1; i += 1) {
      edges.push({ source: nodes[i].id, target: nodes[i + 1].id });
    }
  }
  // Reject cycles by falling back to linear chain
  const topo = computePlanTopologicalOrder(nodes, edges);
  const safeEdges = topo.hasCycle
    ? nodes.slice(0, -1).map((n, idx) => ({ source: n.id, target: nodes[idx + 1].id }))
    : edges;

  return {
    name: typeof rawDef.name === 'string' && rawDef.name.trim() ? rawDef.name.trim().slice(0, 120) : `${goal.title || 'Goal'} Workflow`.slice(0, 120),
    description: typeof rawDef.description === 'string' && rawDef.description.trim()
      ? rawDef.description.trim().slice(0, 500)
      : (goal.description || `Workflow for goal "${goal.title}"`),
    schemaVersion: 1,
    nodes,
    edges: safeEdges,
    outputNodeId: seenIds.has(rawDef.outputNodeId) ? rawDef.outputNodeId : nodes[nodes.length - 1].id,
  };
}

/**
 * Flesh a single Vision into Goals and each Goal into a validated executable Techne Workflow.
 */
async function fleshVisionIntoGoalsAndWorkflows({
  vision,
  scopeKey,
  workingBrain,
  connectedContext = { upstream: [], downstream: [] },
  workflowService,
  db,
  principal,
  env,
  fetcher,
  preferredProvider = null,
  preferredModel = null,
  replaceExisting = false,
}) {
  const fleshMap = getScopeFleshMap(scopeKey);
  const startedAt = new Date().toISOString();
  const stateEntry = {
    visionId: vision.id,
    visionTitle: vision.title,
    status: 'fleshing_goals',
    fleshingMode: 'pending',
    providerId: null,
    modelId: null,
    startedAt,
    updatedAt: startedAt,
    completedAt: null,
    goalIds: [],
    workflowIds: [],
    goalWorkflowMap: {},
    error: null,
  };
  fleshMap.set(vision.id, stateEntry);

  try {
    if (replaceExisting) {
      const priorGoals = getVisionGoals(vision.id);
      for (const g of priorGoals) {
        try {
          deleteCustomDomainNode(g.id);
        } catch {
          // Ignore already deleted goals
        }
      }
    }

    // Stage 1: Vision -> Goals (via internal LLM with deterministic fallback)
    let goalSpecs = null;
    let usedMode = 'deterministic_fallback';
    let usedProvider = null;
    let usedModel = null;

    const goalsSystemPrompt =
      'You are an ATAX internal planning agent. Decompose the given Vision into 2 to 4 concrete, ordered Goals. Respond ONLY with valid JSON: {"goals":[{"title":"...","description":"...","domainTags":["..."]}]}';
    const goalsUserPrompt = JSON.stringify({
      workingBrain: { name: workingBrain?.name || '', description: workingBrain?.description || '' },
      vision: {
        id: vision.id,
        title: vision.title,
        description: vision.description,
        domainTags: vision.domainTags || [],
      },
      upstreamVisions: connectedContext.upstream,
      downstreamVisions: connectedContext.downstream,
    });

    try {
      const llmRes = await runInternalPlanLlm({
        prompt: goalsUserPrompt,
        systemPrompt: goalsSystemPrompt,
        env,
        principal,
        fetcher,
        db,
        preferredProvider,
        preferredModel,
      });
      if (Array.isArray(llmRes?.json?.goals) && llmRes.json.goals.length > 0) {
        goalSpecs = llmRes.json.goals
          .filter((g) => isObj(g) && typeof g.title === 'string' && g.title.trim())
          .slice(0, 6)
          .map((g) => ({
            title: g.title.trim().slice(0, 140),
            description: typeof g.description === 'string' && g.description.trim()
              ? g.description.trim().slice(0, 600)
              : `Goal for vision "${vision.title}".`,
            domainTags: normalizeTags(g.domainTags || g.domain_tags || vision.domainTags || []),
          }));
        usedMode = 'internal_llm';
        usedProvider = llmRes.providerId;
        usedModel = llmRes.modelId;
      }
    } catch {
      // Fall back cleanly when no internal LLM provider is configured or reachable
    }

    if (!Array.isArray(goalSpecs) || goalSpecs.length === 0) {
      goalSpecs = buildDeterministicGoalsForVision(vision);
    }

    const visionScopeKey = `visions:vision:${vision.id}`;
    const createdGoals = [];
    for (let i = 0; i < goalSpecs.length; i += 1) {
      const spec = goalSpecs[i];
      const goalNode = addCustomDomainNode({
        scopeKey: visionScopeKey,
        domainKind: 'goal',
        parentId: vision.id,
        title: spec.title,
        description: spec.description,
        domainTags: spec.domainTags,
        status: 'active',
        x: 160 + i * 320,
        y: 180,
      });
      createdGoals.push(goalNode);
      if (i > 0) {
        addCustomEdge({
          scopeKey: visionScopeKey,
          source: createdGoals[i - 1].id,
          target: goalNode.id,
          label: 'leads_to',
          weight: 1,
        });
      }
    }

    stateEntry.goalIds = createdGoals.map((g) => g.id);
    stateEntry.fleshingMode = usedMode;
    stateEntry.providerId = usedProvider;
    stateEntry.modelId = usedModel;
    stateEntry.status = 'fleshing_workflows';
    stateEntry.updatedAt = new Date().toISOString();

    // Stage 2: Goals -> Executable Techne Workflows
    const createdWorkflowIds = [];
    for (const goal of createdGoals) {
      let wfDef = null;
      if (usedMode === 'internal_llm') {
        const wfSystemPrompt =
          'You are an ATAX internal Techne Workflow architect. Produce a valid acyclic Techne Workflow JSON for this Goal using script/eval/branch nodes. Respond ONLY with valid JSON: {"workflow":{"name":"...","description":"...","nodes":[{"id":"step_1","kind":"script","name":"...","config":{"expression":"input"}}],"edges":[{"source":"step_1","target":"step_2"}],"outputNodeId":"step_2"}}';
        const wfUserPrompt = JSON.stringify({
          vision: { id: vision.id, title: vision.title },
          goal: { id: goal.id, title: goal.title, description: goal.description, domainTags: goal.domainTags || [] },
        });
        try {
          const wfLlmRes = await runInternalPlanLlm({
            prompt: wfUserPrompt,
            systemPrompt: wfSystemPrompt,
            env,
            principal,
            fetcher,
            db,
            preferredProvider: usedProvider || preferredProvider,
            preferredModel: usedModel || preferredModel,
          });
          if (isObj(wfLlmRes?.json?.workflow)) {
            wfDef = sanitizeWorkflowDefinition(wfLlmRes.json.workflow, goal, vision);
          }
        } catch {
          // Use deterministic workflow scaffold if LLM call fails
        }
      }
      if (!wfDef) {
        wfDef = buildDeterministicWorkflowForGoal(goal, vision);
      }

      if (workflowService && typeof workflowService.composeWorkflow === 'function' && principal?.id) {
        try {
          const composed = await workflowService.composeWorkflow({
            db,
            principal,
            definition: wfDef,
            kind: 'saved',
            name: wfDef.name,
            description: wfDef.description,
            tags: Array.from(new Set([...(goal.domainTags || []), 'plan-auto-fleshed', `vision:${vision.id}`, `goal:${goal.id}`])),
          });
          const wfId = composed?.workflow?.id || composed?.workflowId || composed?.id || null;
          if (wfId) {
            createdWorkflowIds.push(wfId);
            stateEntry.goalWorkflowMap[goal.id] = {
              workflowId: wfId,
              name: wfDef.name,
              nodeCount: wfDef.nodes.length,
              edgeCount: wfDef.edges.length,
              status: 'ready',
            };
          }
        } catch {
          // Fallback to deterministic scaffold if custom LLM definition failed validation
          const fallbackDef = buildDeterministicWorkflowForGoal(goal, vision);
          const composed = await workflowService.composeWorkflow({
            db,
            principal,
            definition: fallbackDef,
            kind: 'saved',
            name: fallbackDef.name,
            description: fallbackDef.description,
            tags: Array.from(new Set([...(goal.domainTags || []), 'plan-auto-fleshed', `vision:${vision.id}`, `goal:${goal.id}`])),
          });
          const wfId = composed?.workflow?.id || composed?.workflowId || composed?.id || null;
          if (wfId) {
            createdWorkflowIds.push(wfId);
            stateEntry.goalWorkflowMap[goal.id] = {
              workflowId: wfId,
              name: fallbackDef.name,
              nodeCount: fallbackDef.nodes.length,
              edgeCount: fallbackDef.edges.length,
              status: 'ready',
            };
          }
        }
      }
    }

    stateEntry.workflowIds = createdWorkflowIds;
    stateEntry.status = 'completed';
    stateEntry.completedAt = new Date().toISOString();
    stateEntry.updatedAt = stateEntry.completedAt;
    return stateEntry;
  } catch (err) {
    stateEntry.status = 'failed';
    stateEntry.error = err instanceof Error ? err.message : String(err);
    stateEntry.updatedAt = new Date().toISOString();
    return stateEntry;
  }
}

function buildPlanStatusSnapshot(workingBrain) {
  const scopeKey = workingBrain.scopeKey;
  const visions = getScopeVisions(scopeKey);
  const allEdges = listCustomEdges(scopeKey);
  const visionIdSet = new Set(visions.map((v) => v.id));
  const visionEdges = allEdges.filter((e) => e && visionIdSet.has(e.source) && visionIdSet.has(e.target));
  const topo = computePlanTopologicalOrder(visions, visionEdges);
  const fleshMap = getScopeFleshMap(scopeKey);

  const visionById = new Map(visions.map((v) => [v.id, v]));
  const orderedVisions = [
    ...topo.order.map((id) => visionById.get(id)).filter(Boolean),
    ...visions.filter((v) => !topo.order.includes(v.id)),
  ];

  let totalGoals = 0;
  let totalWorkflows = 0;
  let fleshedVisions = 0;
  let inProgressVisions = 0;
  let failedVisions = 0;

  const visionDetails = orderedVisions.map((v, index) => {
    const goals = getVisionGoals(v.id);
    const flesh = fleshMap.get(v.id) || null;
    const goalDetails = goals.map((g) => {
      const wfMeta = flesh?.goalWorkflowMap?.[g.id] || null;
      if (wfMeta) totalWorkflows += 1;
      return {
        goal_id: g.id,
        title: g.title,
        description: g.description,
        status: g.status || 'active',
        domain_tags: g.domainTags || [],
        workflow: wfMeta,
      };
    });
    totalGoals += goals.length;

    const fleshingStatus = flesh?.status || (goals.length > 0 ? 'completed' : 'pending');
    if (fleshingStatus === 'completed') fleshedVisions += 1;
    else if (fleshingStatus === 'failed') failedVisions += 1;
    else if (fleshingStatus === 'fleshing_goals' || fleshingStatus === 'fleshing_workflows') inProgressVisions += 1;

    return {
      order_index: index,
      depth: topo.depthById.get(v.id) ?? 0,
      vision_id: v.id,
      readable_key: v.readableKey || null,
      title: v.title,
      description: v.description,
      status: v.status || 'active',
      domain_tags: v.domainTags || [],
      fleshing_status: fleshingStatus,
      fleshing_mode: flesh?.fleshingMode || null,
      model_used: flesh?.providerId ? { provider_id: flesh.providerId, model_id: flesh.modelId } : null,
      fleshing_error: flesh?.error || null,
      goal_count: goalDetails.length,
      goals: goalDetails,
      upstream_vision_ids: visionEdges.filter((e) => e.target === v.id).map((e) => e.source),
      downstream_vision_ids: visionEdges.filter((e) => e.source === v.id).map((e) => e.target),
    };
  });

  const overallStatus =
    visions.length === 0
      ? 'empty'
      : failedVisions > 0
        ? 'partial_failure'
        : inProgressVisions > 0
          ? 'fleshing_in_progress'
          : fleshedVisions === visions.length
            ? 'ready'
            : 'pending';

  return {
    working_brain_id: workingBrain.id,
    working_brain_name: workingBrain.name,
    scope_key: scopeKey,
    overall_status: overallStatus,
    order_valid: !topo.hasCycle,
    ...(topo.hasCycle ? { cyclic_vision_ids: topo.cyclicNodeIds } : {}),
    summary: {
      total_visions: visions.length,
      fleshed_visions: fleshedVisions,
      in_progress_visions: inProgressVisions,
      failed_visions: failedVisions,
      total_goals: totalGoals,
      total_workflows: totalWorkflows,
      vision_connections: visionEdges.length,
    },
    visions: visionDetails,
    connections: visionEdges.map((e) => ({
      edge_id: e.id,
      from: e.source,
      to: e.target,
      label: e.label || 'depends_on',
    })),
  };
}

/**
 * Main entrypoint for `atax_plan`.
 */
export async function executePlanEndpoint({
  args = {},
  db = null,
  principal = null,
  ctx = {},
  workflowService = null,
  workingBrainSessionService = null,
  canUseScope = () => true,
}) {
  const sessionId = ctx?.sessionId || ctx?.clientSessionId || null;
  const rawAction = typeof args?.action === 'string' && args.action.trim()
    ? args.action.trim().toLowerCase()
    : (Array.isArray(args?.visions) && args.visions.length > 0
      ? 'create_visions'
      : (args?.update_visions || args?.add_visions || args?.remove_vision_ids || args?.add_connections || args?.remove_connection_ids || args?.update_goals || args?.reflesh_vision_ids
        ? 'edit'
        : (args?.objective || args?.prompt
          ? 'assess'
          : 'status')));

  const resolveExistingWorkingBrain = async (explicitSelector = null) => {
    const allBrains = listWorkingBrains();
    if (explicitSelector) {
      const needle = String(explicitSelector).trim();
      const matched = allBrains.find(
        (w) => w.id === needle
          || w.scopeKey === needle
          || String(w.name || '').trim().toLowerCase() === needle.toLowerCase()
      );
      return matched ? getWorkingBrain(matched.id) : null;
    }
    if (ctx?.workingBrainId) {
      try {
        return getWorkingBrain(ctx.workingBrainId);
      } catch {
        // ignore
      }
    }
    if (workingBrainSessionService && sessionId && principal?.id) {
      const opts = await workingBrainSessionService.options({ principal, sessionId, db });
      if (opts?.selected_working_brain_id) {
        try {
          return getWorkingBrain(opts.selected_working_brain_id);
        } catch {
          // ignore
        }
      }
    }
    return null;
  };

  // =========================================================================
  // ACTION 1: ASSESS — Should a plan & new Working Brain be created?
  // =========================================================================
  if (rawAction === 'assess') {
    const objective = String(args?.objective || args?.prompt || '').trim();
    const domainTags = normalizeTags(args?.domain_tags || args?.domainTags || []);
    const objectiveTokens = new Set([...tokenizeText(objective), ...domainTags]);
    const allBrains = listWorkingBrains();
    const currentSessionBrain = await resolveExistingWorkingBrain(
      args?.working_brain_id || args?.workingBrainId || args?.working_brain_name || null
    );

    // Score existing Working Brains for topical match
    let bestMatch = null;
    for (const wb of allBrains) {
      const wbTokens = new Set([
        ...tokenizeText(wb.name),
        ...tokenizeText(wb.description),
        ...(Array.isArray(wb.tags) ? wb.tags.map((t) => String(t).toLowerCase()) : []),
      ]);
      let overlap = 0;
      for (const tok of objectiveTokens) {
        if (wbTokens.has(tok)) overlap += 1;
      }
      const score = objectiveTokens.size > 0 ? overlap / Math.max(1, Math.min(objectiveTokens.size, 8)) : 0;
      if (overlap > 0 && (!bestMatch || score > bestMatch.score)) {
        bestMatch = { wb, overlap, score: Math.round(score * 100) / 100 };
      }
    }

    // Heuristic complexity check: multi-phase / build / migrate / system / launch / architecture -> structured_plan
    const multiStepSignals = /\b(plan|build|architect|system|pipeline|migrate|launch|campaign|multi[- ]?step|end[- ]?to[- ]?end|platform|product|app|roadmap|feature|refactor|integrate|orchestrate)\b/i;
    const wordCount = objective ? objective.split(/\s+/).filter(Boolean).length : 0;
    const shouldPlan = !objective || wordCount >= 8 || multiStepSignals.test(objective) || domainTags.length >= 2;

    const suggestedBrainName = slugifyName(
      args?.working_brain_name || objective.split(/[.!?\n]/)[0] || 'New Planned Initiative',
      'New Planned Initiative'
    );
    const suggestedTags = domainTags.length > 0
      ? domainTags
      : Array.from(objectiveTokens).slice(0, 6);

    const brainDecision = bestMatch && bestMatch.score >= 0.4
      ? {
          strategy: 'reuse_existing',
          reason: `Existing Working Brain "${bestMatch.wb.name}" matches ${bestMatch.overlap} topic token(s) for this objective.`,
          working_brain_id: bestMatch.wb.id,
          working_brain_name: bestMatch.wb.name,
          match_score: bestMatch.score,
        }
      : {
          strategy: 'create_new',
          reason: currentSessionBrain
            ? `No existing Working Brain strongly matches this objective; creating a dedicated Working Brain keeps this plan's 64D semantic space and Visions isolated from "${currentSessionBrain.name}".`
            : 'Creating a dedicated Working Brain gives this plan an isolated 64D semantic space for its Visions, Goals, and Workflows.',
          suggested_create_working_brain: {
            name: suggestedBrainName,
            description: objective || 'Dedicated Working Brain for structured Vision -> Goal -> Workflow planning.',
            domain_tags: suggestedTags,
          },
        };

    const llmStatus = getAvailableInternalLlms(ctx?.env, principal);

    const createVisionsTemplate = {
      tool: 'atax_plan',
      arguments: {
        action: 'create_visions',
        ...(brainDecision.strategy === 'reuse_existing'
          ? { working_brain_id: brainDecision.working_brain_id }
          : { create_working_brain: brainDecision.suggested_create_working_brain }),
        visions: [
          {
            key: 'v1_foundation',
            title: 'Foundation & Architecture',
            description: 'Establish core contracts, data model, and prerequisites.',
            domain_tags: suggestedTags.slice(0, 4),
          },
          {
            key: 'v2_implementation',
            title: 'Core Implementation',
            description: 'Build the primary capabilities and integrations.',
            domain_tags: suggestedTags.slice(0, 4),
            depends_on: ['v1_foundation'],
          },
          {
            key: 'v3_verification',
            title: 'Verification & Rollout',
            description: 'Validate end-to-end behavior and ship.',
            domain_tags: suggestedTags.slice(0, 4),
            depends_on: ['v2_implementation'],
          },
        ],
        connections: [
          { from: 'v1_foundation', to: 'v2_implementation', label: 'enables' },
          { from: 'v2_implementation', to: 'v3_verification', label: 'feeds_verification' },
        ],
        auto_flesh: true,
      },
    };

    return {
      action: 'assess',
      should_plan: shouldPlan,
      complexity_tier: shouldPlan ? 'structured_plan' : 'direct_workflow',
      rationale: shouldPlan
        ? 'This objective spans multiple coordinated stages and benefits from a Working Brain with connected Visions that ATAX internal LLMs automatically flesh into Goals and executable Techne Workflows.'
        : 'This looks like a narrow, single-step request that can be executed directly via atax_workflow, though you can still create a structured plan if you expect it to grow.',
      working_brain_recommendation: brainDecision,
      current_session_working_brain: currentSessionBrain
        ? { id: currentSessionBrain.id, name: currentSessionBrain.name }
        : null,
      available_working_brains: allBrains.map((w) => ({
        id: w.id,
        name: w.name,
        description: w.description || '',
      })),
      available_internal_llms: llmStatus,
      ready_commands: {
        create_visions_and_flesh: createVisionsTemplate,
        check_plan_status: {
          tool: 'atax_plan',
          arguments: {
            action: 'status',
            working_brain_id: brainDecision.working_brain_id || '<returned_working_brain_id>',
          },
        },
        edit_plan: {
          tool: 'atax_plan',
          arguments: {
            action: 'edit',
            working_brain_id: brainDecision.working_brain_id || '<returned_working_brain_id>',
            update_visions: [{ vision_id: '<vision_id>', title: '<updated_title>', description: '<updated_description>' }],
            reflesh_edited: true,
          },
        },
      },
    };
  }

  // =========================================================================
  // ACTION 2: CREATE_VISIONS — Bind/Create Working Brain, Wire Visions, Spawn Internal LLMs
  // =========================================================================
  if (rawAction === 'create_visions') {
    if (!canUseScope(principal, 'atax:write')) {
      const err = new Error('UNAUTHORIZED_PLAN_WRITE: Creating a plan or Visions requires scope "atax:write".');
      err.code = 'UNAUTHORIZED_PLAN_WRITE';
      throw err;
    }

    const visionsInput = Array.isArray(args?.visions) ? args.visions : [];
    if (visionsInput.length === 0) {
      const err = new Error('INVALID_PLAN_VISIONS: Provide at least one Vision in "visions".');
      err.code = 'INVALID_PLAN_VISIONS';
      throw err;
    }

    const createBrainSpec = isObj(args?.create_working_brain)
      ? args.create_working_brain
      : isObj(args?.createWorkingBrain)
        ? args.createWorkingBrain
        : null;
    const explicitBrainSelector =
      args?.working_brain_id || args?.workingBrainId || args?.working_brain_name || args?.workingBrainName || null;

    if (createBrainSpec && explicitBrainSelector) {
      const err = new Error('INVALID_PLAN_BRAIN: Provide either working_brain_id/working_brain_name or create_working_brain, not both.');
      err.code = 'INVALID_PLAN_BRAIN';
      throw err;
    }

    let workingBrain = null;
    let workingBrainCreated = false;
    let sessionBinding = null;

    if (createBrainSpec) {
      if (!workingBrainSessionService || !sessionId) {
        const err = new Error('MCP_SESSION_ID_REQUIRED: A stable MCP session is required to create and bind a Working Brain.');
        err.code = 'MCP_SESSION_ID_REQUIRED';
        throw err;
      }
      const selected = await workingBrainSessionService.select({
        principal,
        sessionId,
        create: createBrainSpec,
        db,
      });
      const createdId = selected?.working_brain?.id || selected?.session_binding?.working_brain_id;
      workingBrain = getWorkingBrain(createdId);
      workingBrainCreated = true;
      sessionBinding = selected?.session_binding || null;
    } else if (explicitBrainSelector) {
      workingBrain = await resolveExistingWorkingBrain(explicitBrainSelector);
      if (!workingBrain) {
        const err = new Error(`WORKING_BRAIN_NOT_FOUND: Working Brain "${explicitBrainSelector}" not found.`);
        err.code = 'WORKING_BRAIN_NOT_FOUND';
        throw err;
      }
      if (workingBrainSessionService && sessionId) {
        const selected = await workingBrainSessionService.select({
          principal,
          sessionId,
          workingBrainId: workingBrain.id,
          db,
        });
        sessionBinding = selected?.session_binding || null;
      }
    } else {
      workingBrain = await resolveExistingWorkingBrain(null);
      if (!workingBrain) {
        const err = new Error(
          'WORKING_BRAIN_REQUIRED: No Working Brain is bound to this session. Pass working_brain_id or create_working_brain: { name, description }.'
        );
        err.code = 'WORKING_BRAIN_REQUIRED';
        throw err;
      }
    }

    const scopeKey = workingBrain.scopeKey;

    // Validate symbolic connections & check for cycles BEFORE mutating store
    const symbolicKeys = visionsInput.map((v, i) => String(v?.key || v?.id || `vision_${i + 1}`).trim());
    const keySet = new Set(symbolicKeys);
    const rawConnections = [];
    for (let i = 0; i < visionsInput.length; i += 1) {
      const v = visionsInput[i];
      const targetKey = symbolicKeys[i];
      const deps = Array.isArray(v?.depends_on) ? v.depends_on : Array.isArray(v?.dependsOn) ? v.dependsOn : [];
      for (const dep of deps) {
        const depKey = String(dep || '').trim();
        if (depKey && depKey !== targetKey && keySet.has(depKey)) {
          rawConnections.push({ from: depKey, to: targetKey, label: 'depends_on' });
        }
      }
    }
    const explicitConns = Array.isArray(args?.connections) ? args.connections : [];
    for (const c of explicitConns) {
      if (!isObj(c)) continue;
      const fromKey = String(c.from || c.source || '').trim();
      const toKey = String(c.to || c.target || '').trim();
      if (!fromKey || !toKey || fromKey === toKey) continue;
      rawConnections.push({
        from: fromKey,
        to: toKey,
        label: typeof c.label === 'string' && c.label.trim() ? c.label.trim().slice(0, 64) : 'leads_to',
      });
    }

    // Deduplicate edges
    const dedupEdges = [];
    const seenEdgeKey = new Set();
    for (const c of rawConnections) {
      const ek = `${c.from}->${c.to}`;
      if (seenEdgeKey.has(ek)) continue;
      seenEdgeKey.add(ek);
      dedupEdges.push(c);
    }

    const preTopo = computePlanTopologicalOrder(
      symbolicKeys.map((k) => ({ id: k })),
      dedupEdges.map((e) => ({ source: e.from, target: e.to }))
    );
    if (preTopo.hasCycle) {
      const err = new Error(
        `PLAN_VISION_CYCLE_DETECTED: Vision connections contain a cycle involving: ${preTopo.cyclicNodeIds.join(', ')}. Vision plans must form an acyclic DAG.`
      );
      err.code = 'PLAN_VISION_CYCLE_DETECTED';
      throw err;
    }

    // Create Vision nodes laid out by topological depth
    const keyToVision = new Map();
    const depthRowCounts = new Map();
    const createdVisions = [];
    for (let i = 0; i < visionsInput.length; i += 1) {
      const v = visionsInput[i];
      const key = symbolicKeys[i];
      const title = typeof v?.title === 'string' && v.title.trim() ? v.title.trim().slice(0, 140) : `Vision ${i + 1}`;
      const description = typeof v?.description === 'string' && v.description.trim()
        ? v.description.trim().slice(0, 1000)
        : `Planned vision "${title}".`;
      const domainTags = normalizeTags(v?.domain_tags || v?.domainTags || []);
      const depth = preTopo.depthById.get(key) ?? 0;
      const rowIdx = depthRowCounts.get(depth) || 0;
      depthRowCounts.set(depth, rowIdx + 1);

      const visionNode = addCustomDomainNode({
        scopeKey,
        domainKind: 'vision',
        title,
        description,
        domainTags,
        status: 'active',
        x: 160 + depth * 360,
        y: 160 + rowIdx * 220,
      });
      keyToVision.set(key, visionNode);
      createdVisions.push({ key, vision: visionNode });
    }

    // Also allow referencing existing visions in this scope by ID
    const existingScopeVisions = getScopeVisions(scopeKey);
    const existingById = new Map(existingScopeVisions.map((v) => [v.id, v]));

    // Wire Vision connections
    const createdConnections = [];
    for (const edge of dedupEdges) {
      const srcNode = keyToVision.get(edge.from) || existingById.get(edge.from);
      const tgtNode = keyToVision.get(edge.to) || existingById.get(edge.to);
      if (!srcNode || !tgtNode || srcNode.id === tgtNode.id) continue;
      const savedEdge = addCustomEdge({
        scopeKey,
        source: srcNode.id,
        target: tgtNode.id,
        label: edge.label,
        weight: 1,
      });
      createdConnections.push({
        edge_id: savedEdge.id,
        from: srcNode.id,
        from_key: edge.from,
        to: tgtNode.id,
        to_key: edge.to,
        label: edge.label,
      });
    }

    // Automatically spawn internal LLM fleshing agents (Vision -> Goals -> Workflows)
    const autoFlesh = args?.auto_flesh !== false && args?.autoFlesh !== false;
    const awaitFleshing = Boolean(args?.await_fleshing || args?.awaitFleshing);
    const preferredProvider = args?.provider_id || args?.providerId || null;
    const preferredModel = args?.model_id || args?.modelId || null;
    let fleshingDispatch = 'disabled';

    if (autoFlesh) {
      const runAllFleshing = async () => {
        for (const { vision } of createdVisions) {
          const upstream = createdConnections
            .filter((e) => e.to === vision.id)
            .map((e) => existingById.get(e.from)?.title || e.from);
          const downstream = createdConnections
            .filter((e) => e.from === vision.id)
            .map((e) => existingById.get(e.to)?.title || e.to);
          await fleshVisionIntoGoalsAndWorkflows({
            vision,
            scopeKey,
            workingBrain,
            connectedContext: { upstream, downstream },
            workflowService,
            db,
            principal,
            env: ctx?.env || {},
            fetcher: ctx?.fetcher,
            preferredProvider,
            preferredModel,
            replaceExisting: false,
          });
        }
      };

      if (!awaitFleshing && typeof ctx?.executionCtx?.waitUntil === 'function') {
        // Mark visions pending before background execution starts
        const fleshMap = getScopeFleshMap(scopeKey);
        const nowIso = new Date().toISOString();
        for (const { vision } of createdVisions) {
          fleshMap.set(vision.id, {
            visionId: vision.id,
            visionTitle: vision.title,
            status: 'fleshing_goals',
            fleshingMode: 'scheduled_background',
            providerId: null,
            modelId: null,
            startedAt: nowIso,
            updatedAt: nowIso,
            completedAt: null,
            goalIds: [],
            workflowIds: [],
            goalWorkflowMap: {},
            error: null,
          });
        }
        ctx.executionCtx.waitUntil(runAllFleshing());
        fleshingDispatch = 'scheduled_background';
      } else {
        await runAllFleshing();
        fleshingDispatch = 'completed_inline';
      }
    }

    const statusSnapshot = buildPlanStatusSnapshot(workingBrain);
    return {
      action: 'create_visions',
      working_brain_created: workingBrainCreated,
      working_brain: getWorkingBrainSummary(workingBrain.id),
      session_binding: sessionBinding,
      auto_flesh: autoFlesh,
      fleshing_dispatch: fleshingDispatch,
      created_visions: createdVisions.map(({ key, vision }) => ({
        key,
        vision_id: vision.id,
        title: vision.title,
        description: vision.description,
        domain_tags: vision.domainTags || [],
      })),
      created_connections: createdConnections,
      plan_status: statusSnapshot,
      next_commands: {
        check_status: {
          tool: 'atax_plan',
          arguments: { action: 'status', working_brain_id: workingBrain.id },
        },
        edit_plan: {
          tool: 'atax_plan',
          arguments: {
            action: 'edit',
            working_brain_id: workingBrain.id,
            update_visions: [{ vision_id: createdVisions[0]?.vision?.id || '<vision_id>', title: '<new_title>' }],
          },
        },
      },
    };
  }

  // =========================================================================
  // ACTION 3: STATUS / INSPECT — Check plan progress, order, Goals & Workflows
  // =========================================================================
  if (rawAction === 'status' || rawAction === 'inspect') {
    const explicitSelector =
      args?.working_brain_id || args?.workingBrainId || args?.working_brain_name || args?.workingBrainName || null;
    const workingBrain = await resolveExistingWorkingBrain(explicitSelector);
    if (!workingBrain) {
      return {
        action: 'status',
        working_brain_found: false,
        selection_required: true,
        available_working_brains: listWorkingBrains().map((w) => ({
          id: w.id,
          name: w.name,
          description: w.description || '',
        })),
        guidance: 'Pass working_brain_id (or run action: "assess" / "create_visions") to inspect or start a plan.',
      };
    }

    return {
      action: 'status',
      working_brain_found: true,
      ...buildPlanStatusSnapshot(workingBrain),
    };
  }

  // =========================================================================
  // ACTION 4: EDIT — Edit Visions, connections, Goals, and re-flesh if requested
  // =========================================================================
  if (rawAction === 'edit') {
    if (!canUseScope(principal, 'atax:write')) {
      const err = new Error('UNAUTHORIZED_PLAN_EDIT: Editing a plan requires scope "atax:write".');
      err.code = 'UNAUTHORIZED_PLAN_EDIT';
      throw err;
    }

    const explicitSelector =
      args?.working_brain_id || args?.workingBrainId || args?.working_brain_name || args?.workingBrainName || null;
    const workingBrain = await resolveExistingWorkingBrain(explicitSelector);
    if (!workingBrain) {
      const err = new Error('WORKING_BRAIN_REQUIRED: Specify working_brain_id or bind a Working Brain before editing a plan.');
      err.code = 'WORKING_BRAIN_REQUIRED';
      throw err;
    }

    const scopeKey = workingBrain.scopeKey;
    const updatedVisionIds = [];
    const addedVisions = [];
    const removedVisionIds = [];
    const updatedGoalIds = [];
    const addedConnections = [];
    const removedConnectionIds = [];

    // 1. Update existing Visions
    for (const patch of Array.isArray(args?.update_visions) ? args.update_visions : []) {
      const vid = String(patch?.vision_id || patch?.visionId || patch?.id || '').trim();
      if (!vid) continue;
      updateCustomDomainNode(vid, {
        ...(typeof patch.title === 'string' && patch.title.trim() ? { title: patch.title.trim().slice(0, 140) } : {}),
        ...(typeof patch.description === 'string' ? { description: patch.description.trim().slice(0, 1000) } : {}),
        ...(Array.isArray(patch.domain_tags || patch.domainTags) ? { domainTags: normalizeTags(patch.domain_tags || patch.domainTags) } : {}),
        ...(typeof patch.status === 'string' && patch.status.trim() ? { status: patch.status.trim() } : {}),
      });
      updatedVisionIds.push(vid);
    }

    // 2. Add new Visions
    const keyToAddedVision = new Map();
    for (let i = 0; i < (Array.isArray(args?.add_visions) ? args.add_visions.length : 0); i += 1) {
      const v = args.add_visions[i];
      const key = String(v?.key || v?.id || `added_vision_${i + 1}`).trim();
      const created = addCustomDomainNode({
        scopeKey,
        domainKind: 'vision',
        title: typeof v?.title === 'string' && v.title.trim() ? v.title.trim().slice(0, 140) : `Vision ${i + 1}`,
        description: typeof v?.description === 'string' && v.description.trim() ? v.description.trim().slice(0, 1000) : 'Added planned vision.',
        domainTags: normalizeTags(v?.domain_tags || v?.domainTags || []),
        status: 'active',
        x: 200 + i * 320,
        y: 380,
      });
      keyToAddedVision.set(key, created);
      addedVisions.push(created);
    }

    // 3. Remove Visions
    for (const rawId of Array.isArray(args?.remove_vision_ids) ? args.remove_vision_ids : []) {
      const vid = String(rawId || '').trim();
      if (!vid) continue;
      deleteCustomDomainNode(vid);
      getScopeFleshMap(scopeKey).delete(vid);
      removedVisionIds.push(vid);
    }

    // 4. Remove connections
    for (const rawEdgeId of Array.isArray(args?.remove_connection_ids) ? args.remove_connection_ids : []) {
      const eid = String(rawEdgeId || '').trim();
      if (!eid) continue;
      deleteCustomEdge(eid);
      removedConnectionIds.push(eid);
    }

    // 5. Add connections (validating DAG acyclicity)
    const currentVisions = getScopeVisions(scopeKey);
    const currentVisionIds = new Set(currentVisions.map((v) => v.id));
    const currentEdges = listCustomEdges(scopeKey).filter((e) => currentVisionIds.has(e.source) && currentVisionIds.has(e.target));
    const candidateEdges = [...currentEdges];

    for (const c of Array.isArray(args?.add_connections) ? args.add_connections : []) {
      if (!isObj(c)) continue;
      const fromRef = String(c.from || c.source || '').trim();
      const toRef = String(c.to || c.target || '').trim();
      const srcId = keyToAddedVision.get(fromRef)?.id || fromRef;
      const tgtId = keyToAddedVision.get(toRef)?.id || toRef;
      if (!currentVisionIds.has(srcId) || !currentVisionIds.has(tgtId) || srcId === tgtId) continue;
      const testTopo = computePlanTopologicalOrder(currentVisions, [...candidateEdges, { source: srcId, target: tgtId }]);
      if (testTopo.hasCycle) {
        const err = new Error(`PLAN_VISION_CYCLE_DETECTED: Adding connection "${srcId}" -> "${tgtId}" would create a cycle.`);
        err.code = 'PLAN_VISION_CYCLE_DETECTED';
        throw err;
      }
      const savedEdge = addCustomEdge({
        scopeKey,
        source: srcId,
        target: tgtId,
        label: typeof c.label === 'string' && c.label.trim() ? c.label.trim().slice(0, 64) : 'leads_to',
        weight: 1,
      });
      candidateEdges.push(savedEdge);
      addedConnections.push({ edge_id: savedEdge.id, from: srcId, to: tgtId, label: savedEdge.label });
    }

    // 6. Update Goals
    for (const patch of Array.isArray(args?.update_goals) ? args.update_goals : []) {
      const gid = String(patch?.goal_id || patch?.goalId || patch?.id || '').trim();
      if (!gid) continue;
      updateCustomDomainNode(gid, {
        ...(typeof patch.title === 'string' && patch.title.trim() ? { title: patch.title.trim().slice(0, 140) } : {}),
        ...(typeof patch.description === 'string' ? { description: patch.description.trim().slice(0, 600) } : {}),
        ...(Array.isArray(patch.domain_tags || patch.domainTags) ? { domainTags: normalizeTags(patch.domain_tags || patch.domainTags) } : {}),
        ...(typeof patch.status === 'string' && patch.status.trim() ? { status: patch.status.trim() } : {}),
      });
      updatedGoalIds.push(gid);
    }

    // 7. Re-flesh edited or added Visions if requested
    const explicitRefleshIds = Array.isArray(args?.reflesh_vision_ids) ? args.reflesh_vision_ids.map((id) => String(id).trim()).filter(Boolean) : [];
    const refleshSet = new Set([
      ...explicitRefleshIds,
      ...(args?.reflesh_edited ? updatedVisionIds : []),
      ...(args?.auto_flesh !== false ? addedVisions.map((v) => v.id) : []),
    ]);

    const refleshedVisionIds = [];
    if (refleshSet.size > 0) {
      const refreshedVisions = getScopeVisions(scopeKey);
      const vMap = new Map(refreshedVisions.map((v) => [v.id, v]));
      for (const vid of refleshSet) {
        const vision = vMap.get(vid);
        if (!vision) continue;
        await fleshVisionIntoGoalsAndWorkflows({
          vision,
          scopeKey,
          workingBrain,
          workflowService,
          db,
          principal,
          env: ctx?.env || {},
          fetcher: ctx?.fetcher,
          preferredProvider: args?.provider_id || args?.providerId || null,
          preferredModel: args?.model_id || args?.modelId || null,
          replaceExisting: explicitRefleshIds.includes(vid) || Boolean(args?.reflesh_edited && updatedVisionIds.includes(vid)),
        });
        refleshedVisionIds.push(vid);
      }
    }

    return {
      action: 'edit',
      updated_vision_ids: updatedVisionIds,
      added_visions: addedVisions.map((v) => ({ vision_id: v.id, title: v.title })),
      removed_vision_ids: removedVisionIds,
      added_connections: addedConnections,
      removed_connection_ids: removedConnectionIds,
      updated_goal_ids: updatedGoalIds,
      refleshed_vision_ids: refleshedVisionIds,
      plan_status: buildPlanStatusSnapshot(workingBrain),
    };
  }

  const err = new Error(`UNSUPPORTED_PLAN_ACTION: Unknown atax_plan action "${rawAction}". Allowed: assess, create_visions, status, edit.`);
  err.code = 'UNSUPPORTED_PLAN_ACTION';
  throw err;
}
