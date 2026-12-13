/**
 * Shared Agent Work Resolution Service.
 *
 * Canonical work-resolution pipeline shared by both:
 * - External MCP clients (via `atax_request` in `request-orchestration.mjs`)
 * - Internal transient inference agents (via `server/ataxInferenceTrickle.ts` and `UnboundAgent`)
 *
 * Reuses existing ATAX primitives:
 * - `intelligence-routing.mjs`: normalizeIntelligenceProfile, normalizeIntelligenceRequirement,
 *   resolveEffectiveSocketRequirement, intelligenceFit, rankIntelligenceCandidates, validateDecompositionFlow
 * - `node-orchestrator.mjs`: discoverWorkSocketsProjection, NodeOrchestrator (atomic claim/commit)
 * - `domain-space-tools.mjs`: atax_domain_space_wake, atax_domain_space_context_pack
 * - `visual-store.mjs`: resolveApplicableConstraints
 *
 * Architectural invariants:
 * - Read-only resolution NEVER claims or authorizes execution.
 * - Intelligence matching and agent attachment NEVER grant execution permission.
 * - A live atomic claim with fencing lease (`claimToken`) is mandatory before execution.
 * - Vision -> Goal decomposition, Goal -> Task decomposition, Task -> execution only.
 */
import {
  normalizeIntelligenceProfile,
  normalizeIntelligenceRequirement,
  resolveEffectiveSocketRequirement,
  intelligenceFit,
  rankIntelligenceCandidates,
  validateDecompositionFlow,
} from './intelligence-routing.mjs';
import {
  NodeOrchestrator,
  discoverWorkSocketsProjection,
} from './node-orchestrator.mjs';
import { domainSpaceTools } from './domain-space-tools.mjs';
import { resolveApplicableConstraints } from './visual-store.mjs';
import {
  MAX_CONTEXT_CHARS_DEFAULT,
  MAX_CONTEXT_CHARS_LIMIT,
  sanitizeBoundedMetadata,
} from './context-contract.mjs';

export const WORK_RESOLUTION_CONTRACT_VERSION = 'atax-work-resolution-v1';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function normalizeTags(value) {
  return [
    ...new Set(
      (Array.isArray(value) ? value : [])
        .map((v) => String(v ?? '').trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function unwrapToolResult(result) {
  if (result?.isError) {
    throw new Error(result.content?.[0]?.text || 'ATAX domain-space hydration failed.');
  }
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

/**
 * Step 1: Normalize agent identity (audit attribution only) and intelligence profile.
 */
export function normalizeAgentIdentityAndProfile({
  agent = null,
  principal = null,
  adapter = 'external',
  domainTags = [],
} = {}) {
  const raw = agent && typeof agent === 'object' ? agent : {};
  const profileInput = raw.intelligenceProfile && typeof raw.intelligenceProfile === 'object'
    ? raw.intelligenceProfile
    : raw;

  const explicitDimensions = profileInput.dimensions && typeof profileInput.dimensions === 'object'
    ? profileInput.dimensions
    : {};
  const hasExplicitDimensions = Object.keys(explicitDimensions).some((k) => Number(explicitDimensions[k] ?? 0) > 0);
  const mergedDomainTags = normalizeTags([
    ...(Array.isArray(profileInput.domainTags) ? profileInput.domainTags : []),
    ...(Array.isArray(profileInput.domains) ? profileInput.domains : []),
    ...(Array.isArray(raw.domainTags) ? raw.domainTags : []),
    ...(Array.isArray(raw.domains) ? raw.domains : []),
    ...(Array.isArray(domainTags) ? domainTags : []),
  ]);
  const mergedCapabilities = normalizeTags([
    ...(Array.isArray(profileInput.requiredCapabilities) ? profileInput.requiredCapabilities : []),
    ...(Array.isArray(profileInput.capabilities) ? profileInput.capabilities : []),
    ...(Array.isArray(raw.requiredCapabilities) ? raw.requiredCapabilities : []),
    ...(Array.isArray(raw.capabilities) ? raw.capabilities : []),
  ]);

  const profile = normalizeIntelligenceProfile({
    id: raw.agentId ?? raw.id ?? principal?.id ?? null,
    modelId: raw.modelId ?? profileInput.modelId ?? null,
    providerId: raw.providerId ?? profileInput.providerId ?? null,
    alias: raw.accountAlias ?? raw.alias ?? profileInput.alias ?? null,
    minimum: Number.isFinite(profileInput.minimum) ? profileInput.minimum : 0,
    dimensions: explicitDimensions,
    weights: profileInput.weights,
    domainTags: mergedDomainTags,
    requiredCapabilities: mergedCapabilities,
  });

  const normalizedAdapter = adapter === 'internal' ? 'internal' : 'external';
  const dimVals = Object.values(profile.dimensions).map(Number);
  const avgScore = dimVals.length ? dimVals.reduce((a, b) => a + b, 0) / dimVals.length : 0;
  const intelligenceScore = Number.isFinite(Number(raw.intelligenceScore))
    ? Number(raw.intelligenceScore)
    : avgScore;

  return Object.freeze({
    identity: Object.freeze({
      agent_id: raw.agentId ?? raw.id ?? null,
      principal_id: principal?.id ? String(principal.id) : null,
      client_id: principal?.clientId ? String(principal.clientId) : (principal?.client_id ? String(principal.client_id) : null),
      adapter: normalizedAdapter,
      provider_id: profile.providerId,
      model_id: profile.modelId,
      runtime_model_id: raw.runtimeModelId ?? profile.modelId ?? null,
      account_alias: profile.alias,
      intelligence_score: intelligenceScore,
      identity_is_authorization: false,
    }),
    profile,
    profile_supplied: Boolean(
      hasExplicitDimensions
      || mergedCapabilities.length > 0
      || Boolean(raw.modelId || raw.intelligenceProfile)
    ),
  });
}

/**
 * Step 9 / Stage 3: Canonical WorkSocket work-type classification.
 * Vision -> Goal decomposition; Goal -> Task decomposition; Task -> Execution only.
 */
export function classifyWorkSocket(socket = {}) {
  const socketType = String(socket.socketType ?? socket.socket_type ?? socket.level ?? 'task').trim().toLowerCase();
  if (socketType === 'vision') {
    return Object.freeze({
      socket_type: 'vision',
      work_type: 'vision_decomposition',
      socket_kind: 'decompose',
      execution_mode: 'decompose',
      can_decompose: true,
      allowed_child_type: 'goal',
      steps: Object.freeze([
        'initialize_vision',
        'determine_domain_boundaries',
        'decompose_into_goals',
        'validate_goal_flow',
        'commit_decomposition',
      ]),
      required_operations: Object.freeze({
        claim: 'atax_claim_socket',
        validate_decomposition: 'atax_decomposition_validate',
        commit_decomposition: 'atax_decomposition_commit',
        commit_socket: 'atax_commit_socket',
      }),
    });
  }
  if (socketType === 'goal') {
    return Object.freeze({
      socket_type: 'goal',
      work_type: 'goal_decomposition',
      socket_kind: 'decompose',
      execution_mode: 'decompose',
      can_decompose: true,
      allowed_child_type: 'task',
      steps: Object.freeze([
        'understand_parent_vision',
        'decompose_into_tasks',
        'validate_dependencies_and_acceptance_criteria',
        'commit_decomposition',
      ]),
      required_operations: Object.freeze({
        claim: 'atax_claim_socket',
        validate_decomposition: 'atax_decomposition_validate',
        commit_decomposition: 'atax_decomposition_commit',
        commit_socket: 'atax_commit_socket',
      }),
    });
  }
  if (socketType === 'task') {
    return Object.freeze({
      socket_type: 'task',
      work_type: 'task_execution',
      socket_kind: 'execute',
      execution_mode: 'execute',
      can_decompose: false,
      allowed_child_type: null,
      steps: Object.freeze([
        'retrieve_execution_context',
        'resolve_capabilities_and_requirements',
        'execute_task',
        'record_evidence',
        'request_independent_verification',
      ]),
      required_operations: Object.freeze({
        claim: 'atax_claim_socket',
        commit_socket: 'atax_commit_socket',
        verify: 'atax_verify_task_evidence',
      }),
    });
  }
  return Object.freeze({
    socket_type: socketType || 'system',
    work_type: 'system_governance',
    socket_kind: 'decompose',
    execution_mode: 'decompose',
    can_decompose: true,
    allowed_child_type: 'vision',
    steps: Object.freeze([
      'inspect_system_boundaries',
      'decompose_into_visions',
      'validate_hierarchy',
    ]),
    required_operations: Object.freeze({
      claim: 'atax_claim_socket',
      validate_decomposition: 'atax_decomposition_validate',
      commit_socket: 'atax_commit_socket',
    }),
  });
}

function inferParentSocketType(socketType, parentSocketType = null) {
  if (parentSocketType) return String(parentSocketType).trim().toLowerCase();
  if (socketType === 'task') return 'goal';
  if (socketType === 'goal') return 'vision';
  if (socketType === 'vision') return 'system';
  return null;
}

/**
 * Builds a unified lookup map keyed by `${socketType}:${socketId}` (and nodeKey alias)
 * so `resolveEffectiveSocketRequirement` can traverse Vision -> Goal -> Task ancestry
 * across both `work_nodes` and `atax_work_sockets` records.
 */
export function buildSocketHierarchyIndex(rawSockets = [], graphNodes = []) {
  const socketsByKey = new Map();
  const byIdOnly = new Map();

  for (const node of (Array.isArray(graphNodes) ? graphNodes : [])) {
    if (!node || typeof node !== 'object') continue;
    const id = String(node.id ?? node.socketId ?? node.socket_id ?? '').trim();
    const level = String(node.level ?? node.socketType ?? node.socket_type ?? 'task').trim().toLowerCase();
    if (!id) continue;
    const meta = node.metadata && typeof node.metadata === 'object' ? node.metadata : {};
    const parentId = node.parentId ?? node.parent_id ?? null;
    const ownTags = normalizeTags([
      ...(Array.isArray(node.domainTags) ? node.domainTags : []),
      ...(Array.isArray(meta.domainTags) ? meta.domainTags : []),
      ...(Array.isArray(meta.tags) ? meta.tags : []),
      ...(Array.isArray(meta.intelligenceRequirement?.domainTags) ? meta.intelligenceRequirement.domainTags : []),
      ...(Array.isArray(meta.intelligenceRequirement?.domains) ? meta.intelligenceRequirement.domains : []),
    ]);
    const baseReq = meta.intelligenceRequirement && typeof meta.intelligenceRequirement === 'object'
      ? meta.intelligenceRequirement
      : { minimum: Number(meta.minimumIntelligence ?? 0) };
    const entry = {
      ...node,
      socketType: level,
      socketId: id,
      parentSocketId: parentId ? String(parentId) : null,
      parentSocketType: null,
      intelligenceRequirement: {
        ...baseReq,
        domainTags: ownTags,
      },
      metadata: meta,
    };
    byIdOnly.set(id, entry);
    socketsByKey.set(`${level}:${id}`, entry);
    if (node.nodeKey || node.node_key) {
      const nk = String(node.nodeKey ?? node.node_key);
      socketsByKey.set(`${level}:${nk}`, entry);
    }
  }

  for (const raw of (Array.isArray(rawSockets) ? rawSockets : [])) {
    if (!raw || typeof raw !== 'object') continue;
    const sType = String(raw.socket_type ?? raw.socketType ?? 'task').trim().toLowerCase();
    const sId = String(raw.socket_id ?? raw.socketId ?? raw.id ?? '').trim();
    if (!sType || !sId) continue;
    const key = `${sType}:${sId}`;
    const existing = socketsByKey.get(key);
    const meta = raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {};
    const rawReq = raw.intelligence_requirement ?? raw.intelligenceRequirement ?? {};
    const ownTags = normalizeTags([
      ...(Array.isArray(rawReq.domainTags) ? rawReq.domainTags : []),
      ...(Array.isArray(rawReq.domains) ? rawReq.domains : []),
      ...(Array.isArray(meta.domainTags) ? meta.domainTags : []),
      ...(Array.isArray(meta.tags) ? meta.tags : []),
      ...(Array.isArray(existing?.intelligenceRequirement?.domainTags) ? existing.intelligenceRequirement.domainTags : []),
    ]);
    const mergedReq = {
      ...(existing?.intelligenceRequirement ?? {}),
      ...rawReq,
      domainTags: ownTags,
    };
    const pType = raw.parent_socket_type ?? raw.parentSocketType ?? existing?.parentSocketType ?? null;
    const pId = raw.parent_socket_id ?? raw.parentSocketId ?? existing?.parentSocketId ?? null;
    const entry = {
      ...(existing ?? {}),
      ...raw,
      socketType: sType,
      socketId: sId,
      parentSocketType: pType ? String(pType).trim().toLowerCase() : null,
      parentSocketId: pId ? String(pId).trim() : null,
      intelligenceRequirement: mergedReq,
      metadata: { ...(existing?.metadata ?? {}), ...meta },
    };
    socketsByKey.set(key, entry);
    if (!byIdOnly.has(sId)) byIdOnly.set(sId, entry);
  }

  for (const entry of new Set(socketsByKey.values())) {
    if (entry.parentSocketId && !entry.parentSocketType) {
      const parentById = byIdOnly.get(entry.parentSocketId);
      entry.parentSocketType = parentById?.socketType ?? inferParentSocketType(entry.socketType);
    }
  }

  return { socketsByKey, byIdOnly };
}

function resolveHierarchyLineage(socket, socketsByKey) {
  const lineage = {
    system_key: socket.systemKey || 'atax',
    vision_id: null,
    goal_id: null,
    task_id: null,
  };
  const visited = new Set();
  let cur = socketsByKey.get(`${socket.socketType}:${socket.socketId}`) ?? socket;
  let depth = 0;
  while (cur && depth < 8) {
    const sType = String(cur.socketType ?? cur.socket_type ?? cur.level ?? '').trim().toLowerCase();
    const sId = String(cur.socketId ?? cur.socket_id ?? cur.id ?? '').trim();
    const key = `${sType}:${sId}`;
    if (!sType || !sId || visited.has(key)) break;
    visited.add(key);
    if (sType === 'vision' && !lineage.vision_id) lineage.vision_id = sId;
    if (sType === 'goal' && !lineage.goal_id) lineage.goal_id = sId;
    if (sType === 'task' && !lineage.task_id) lineage.task_id = sId;
    const pType = String(cur.parentSocketType ?? cur.parent_socket_type ?? '').trim().toLowerCase();
    const pId = String(cur.parentSocketId ?? cur.parent_socket_id ?? cur.parentId ?? cur.parent_id ?? '').trim();
    if (!pId) break;
    cur = (pType ? socketsByKey.get(`${pType}:${pId}`) : null)
      ?? socketsByKey.get(`${inferParentSocketType(sType)}:${pId}`)
      ?? null;
    depth += 1;
  }
  return lineage;
}

function extractAcceptanceCriteria(socket, hierarchyRecord) {
  const meta = {
    ...(hierarchyRecord?.metadata && typeof hierarchyRecord.metadata === 'object' ? hierarchyRecord.metadata : {}),
    ...(socket?.metadata && typeof socket.metadata === 'object' ? socket.metadata : {}),
  };
  const raw = meta.acceptanceCriteria ?? meta.acceptance_criteria ?? meta.criteria ?? [];
  if (Array.isArray(raw)) {
    return raw.map((item) => (typeof item === 'string' ? item : String(item?.description ?? item?.title ?? JSON.stringify(item)))).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) return [raw.trim()];
  return [];
}

/**
 * Projects a single discovered WorkSocket into the canonical normalized work contract
 * shared identically by internal and external agents.
 */
export function projectWorkSocketCandidate({
  socket,
  socketsByKey,
  agentIdentity,
  agentProfile,
  requestId = null,
  workingBrainId = null,
  nowMs = Date.now(),
} = {}) {
  const lookupKey = `${socket.socketType}:${socket.socketId}`;
  const hierarchyRecord = socketsByKey.get(lookupKey) ?? {
    ...socket,
    parentSocketId: socket.parentId ?? null,
    parentSocketType: socket.parentId ? inferParentSocketType(socket.socketType) : null,
    intelligenceRequirement: {
      ...(socket.intelligenceRequirement ?? {}),
      domainTags: normalizeTags([
        ...(Array.isArray(socket.domainTags) ? socket.domainTags : []),
        ...(Array.isArray(socket.intelligenceRequirement?.domainTags) ? socket.intelligenceRequirement.domainTags : []),
        ...(Array.isArray(socket.intelligenceRequirement?.domains) ? socket.intelligenceRequirement.domains : []),
      ]),
    },
  };

  const ownDomainTags = normalizeTags([
    ...(Array.isArray(socket.domainTags) ? socket.domainTags : []),
    ...(Array.isArray(hierarchyRecord.intelligenceRequirement?.domainTags) ? hierarchyRecord.intelligenceRequirement.domainTags : []),
    ...(Array.isArray(hierarchyRecord.intelligenceRequirement?.domains) ? hierarchyRecord.intelligenceRequirement.domains : []),
  ]);
  const effectiveRequirement = resolveEffectiveSocketRequirement(hierarchyRecord, socketsByKey);
  const inheritedDomainTags = effectiveRequirement.domainTags.filter((tag) => !ownDomainTags.includes(tag));

  const fit = intelligenceFit(effectiveRequirement, agentProfile);
  const classification = classifyWorkSocket(socket);

  const deadlineMs = socket.deadlineAt ? Date.parse(String(socket.deadlineAt)) : Infinity;
  const deadlineExpired = Number.isFinite(deadlineMs) && deadlineMs <= nowMs;
  const urgency = Number.isFinite(deadlineMs) && !deadlineExpired
    ? 1 / Math.max(1, deadlineMs - nowMs)
    : 0;

  const blockers = Array.isArray(socket.blockers) ? [...socket.blockers] : [];
  if (deadlineExpired) {
    blockers.push({
      id: 'deadline_expired',
      status: 'expired',
      reason: `WorkSocket deadline expired at ${socket.deadlineAt}`,
    });
  }

  const isBlocked = Boolean(socket.isBlocked || blockers.length > 0 || deadlineExpired);
  const claimable = Boolean(socket.claimable && !deadlineExpired && !isBlocked);
  const leaseExpired = Boolean(socket.claim?.leaseExpired);
  const leaseRecoveryAvailable = Boolean(
    leaseExpired && (socket.status === 'in_progress' || socket.status === 'decomposing') && claimable
  );

  const hierarchyLineage = resolveHierarchyLineage(socket, socketsByKey);
  const acceptanceCriteria = extractAcceptanceCriteria(socket, hierarchyRecord);

  let constraints = [];
  try {
    const targetScopeKey = `visions:${socket.socketType}:${socket.socketId}`;
    const parentScopes = ['visions:root', 'root'];
    if (hierarchyLineage.vision_id && hierarchyLineage.vision_id !== socket.socketId) {
      parentScopes.push(`visions:vision:${hierarchyLineage.vision_id}`);
    }
    if (hierarchyLineage.goal_id && hierarchyLineage.goal_id !== socket.socketId) {
      parentScopes.push(`visions:goal:${hierarchyLineage.goal_id}`);
    }
    const resolved = resolveApplicableConstraints({
      targetScopeKey,
      parentScopeKeys: parentScopes,
      targetNodeId: socket.socketId,
    });
    constraints = Array.isArray(resolved?.statements) ? resolved.statements : [];
  } catch {
    constraints = [];
  }

  return {
    socket_id: socket.socketId,
    socket_type: socket.socketType,
    node_key: socket.nodeKey || socket.socketId,
    title: socket.title || socket.socketId,
    description: socket.description || '',
    system_key: socket.systemKey || 'atax',
    parent_id: hierarchyRecord.parentSocketId ?? socket.parentId ?? null,
    parent_socket_type: hierarchyRecord.parentSocketType ?? null,
    status: socket.status,
    priority: socket.priority,
    priority_rank: socket.priorityRank ?? 2,
    deadline_at: socket.deadlineAt ?? null,
    deadline_expired: deadlineExpired,
    urgency,
    work_classification: classification,
    effective_requirement: effectiveRequirement,
    own_domain_tags: ownDomainTags,
    inherited_domain_tags: inheritedDomainTags,
    domain_tags: effectiveRequirement.domainTags,
    required_capabilities: effectiveRequirement.requiredCapabilities,
    intelligence_fit: fit,
    dependencies: Array.isArray(socket.dependencies) ? socket.dependencies : [],
    blockers,
    is_blocked: isBlocked,
    constraints,
    acceptance_criteria: acceptanceCriteria,
    verification_contract: {
      independent_verification_required: true,
      evidence_required: true,
      self_verification_allowed: false,
      verification_operation: 'atax_verify_task_evidence',
    },
    claim_state: {
      claimable,
      claimed: Boolean(socket.claim),
      claimed_by: socket.claim?.claimedBy ?? null,
      claimed_at: socket.claim?.claimedAt ?? null,
      claim_expires_at: socket.claim?.claimExpiresAt ?? null,
      lease_expired: leaseExpired,
      lease_recovery_available: leaseRecoveryAvailable,
    },
    authorization: {
      claim_required: true,
      intelligence_match_grants_execution: false,
      attachment_grants_execution: false,
      claim_operation: 'atax_claim_socket',
      claim_args: {
        level: ['vision', 'goal', 'task'].includes(socket.socketType) ? socket.socketType : 'task',
        socketId: socket.socketId,
      },
    },
    lineage: {
      request_id: requestId,
      working_brain_id: workingBrainId,
      system_key: hierarchyLineage.system_key,
      vision_id: hierarchyLineage.vision_id,
      goal_id: hierarchyLineage.goal_id,
      task_id: hierarchyLineage.task_id,
      socket_id: socket.socketId,
      socket_type: socket.socketType,
      node_key: socket.nodeKey || socket.socketId,
      required_capabilities: effectiveRequirement.requiredCapabilities,
      intelligence_model_id: agentIdentity?.model_id ?? null,
      agent_id: agentIdentity?.agent_id ?? null,
    },
    source: socket.source || 'work_nodes',
    updated_at: socket.updatedAt ?? null,
  };
}

function compareCandidates(a, b) {
  const aActionable = a.claim_state.claimable && a.intelligence_fit.eligible ? 1 : 0;
  const bActionable = b.claim_state.claimable && b.intelligence_fit.eligible ? 1 : 0;
  if (bActionable !== aActionable) return bActionable - aActionable;
  const aClaim = a.claim_state.claimable ? 1 : 0;
  const bClaim = b.claim_state.claimable ? 1 : 0;
  if (bClaim !== aClaim) return bClaim - aClaim;
  const aElig = a.intelligence_fit.eligible ? 1 : 0;
  const bElig = b.intelligence_fit.eligible ? 1 : 0;
  if (bElig !== aElig) return bElig - aElig;
  if (a.intelligence_fit.distance !== b.intelligence_fit.distance) {
    return a.intelligence_fit.distance - b.intelligence_fit.distance;
  }
  if (b.urgency !== a.urgency) return b.urgency - a.urgency;
  if (b.intelligence_fit.fit !== a.intelligence_fit.fit) return b.intelligence_fit.fit - a.intelligence_fit.fit;
  if ((b.priority_rank ?? 2) !== (a.priority_rank ?? 2)) return (b.priority_rank ?? 2) - (a.priority_rank ?? 2);
  return String(a.socket_id).localeCompare(String(b.socket_id));
}

function enforceContextBudget(payload, maxBudgetChars) {
  const budget = Math.min(Math.max(Number(maxBudgetChars ?? MAX_CONTEXT_CHARS_DEFAULT), 1000), MAX_CONTEXT_CHARS_LIMIT);
  const serialized = JSON.stringify(payload);
  if (serialized.length <= budget) {
    return { payload, budget: { max_chars: budget, used_chars: serialized.length, truncated: false } };
  }
  const trimmed = {
    ...payload,
    cortex: payload.cortex ? sanitizeBoundedMetadata(payload.cortex, { maxDepth: 2, maxKeys: 12, maxStringLength: 160 }) : null,
    context: payload.context ? sanitizeBoundedMetadata(payload.context, { maxDepth: 2, maxKeys: 12, maxStringLength: 160 }) : null,
    blocked_candidates: Array.isArray(payload.blocked_candidates) ? payload.blocked_candidates.slice(0, 5) : [],
  };
  let text = JSON.stringify(trimmed);
  if (text.length > budget && Array.isArray(trimmed.candidates) && trimmed.candidates.length > 1) {
    while (trimmed.candidates.length > 1 && text.length > budget) {
      trimmed.candidates = trimmed.candidates.slice(0, trimmed.candidates.length - 1);
      trimmed.claimable_candidates = trimmed.candidates.filter((c) => c.claim_state.claimable).map((c) => ({
        socket_id: c.socket_id,
        socket_type: c.socket_type,
        title: c.title,
        work_type: c.work_classification.work_type,
        claimable: c.claim_state.claimable,
        eligible: c.intelligence_fit.eligible,
        is_blocked: c.is_blocked,
        deadline_expired: c.deadline_expired,
        blockers: c.blockers,
      }));
      text = JSON.stringify(trimmed);
    }
  }
  return {
    payload: trimmed,
    budget: { max_chars: budget, used_chars: text.length, truncated: true },
  };
}

/**
 * Shared Agent Work Resolution entrypoint invoked by both external MCP clients (`atax_request`)
 * and internal transient inference agents (`server/ataxInferenceTrickle.ts`).
 */
export async function resolveAgentWork({
  intent = '',
  request_id = null,
  working_brain_id = null,
  entity_id = null,
  parent_id = null,
  domain_tags = [],
  hydration_stage = 'task_hydration',
  max_budget_chars = 24000,
  limit_per_type = 6,
  agent = null,
  adapter = 'external',
  filters = {},
  include_blocked = true,
  include_hydration = true,
  raw_sockets = null,
  graph_nodes = null,
  graph_metrics = null,
  model_candidates = null,
  visited_socket_keys = null,
  principal = null,
  db = null,
  env = {},
  nowMs = Date.now(),
} = {}) {
  const normalizedTags = normalizeTags(domain_tags);
  const query = typeof intent === 'string' ? intent.trim() : '';

  const normalizedAgent = normalizeAgentIdentityAndProfile({
    agent,
    principal,
    adapter,
    domainTags: normalizedTags,
  });

  let wake = null;
  let contextPack = null;
  if (include_hydration && query) {
    const wakeTool = findDomainOperation('atax_domain_space_wake');
    const packTool = findDomainOperation('atax_domain_space_context_pack');
    wake = unwrapToolResult(await wakeTool.invoke({
      query,
      domain_tags: normalizedTags,
      entity_id,
      parent_id,
      record_hebbian_edges: false,
      limit_per_type: Math.min(15, Number(limit_per_type ?? 6)),
    }, db, principal, { env }));
    contextPack = unwrapToolResult(await packTool.invoke({
      query,
      domain_tags: normalizedTags,
      entity_id,
      parent_id,
      hydration_stage,
      max_budget_chars,
      limit_per_type: Math.min(15, Number(limit_per_type ?? 6)),
    }, db, principal, { env }));
  }

  const brains = {
    working_brain_id: working_brain_id ?? wake?.working_brain_id ?? contextPack?.working_brain_id ?? null,
    long_term_brains: Array.isArray(wake?.brains)
      ? wake.brains
      : Array.isArray(contextPack?.brains)
        ? contextPack.brains
        : [],
  };
  const rulesAndConstraints = [
    ...(Array.isArray(wake?.rules) ? wake.rules : []),
    ...(Array.isArray(contextPack?.rules) ? contextPack.rules : []),
    ...(Array.isArray(wake?.constraints) ? wake.constraints : []),
  ];
  const memories = [
    ...(Array.isArray(wake?.memories) ? wake.memories : []),
    ...(Array.isArray(contextPack?.memories) ? contextPack.memories : []),
  ];

  let discoveredRawSockets = Array.isArray(raw_sockets) ? raw_sockets : null;
  let discoveredGraphNodes = Array.isArray(graph_nodes) ? graph_nodes : null;
  let discoveredGraphMetrics = graph_metrics ?? null;

  const limit = Math.min(Math.max(Number(filters.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const offset = Math.max(Number(filters.offset ?? 0), 0);

  if (discoveredRawSockets === null && db && typeof db.rpc === 'function') {
    try {
      const res = await db.rpc('atax_work_socket_discover_v1', {
        socket_type_in: filters.socketType ?? null,
        minimum_intelligence_in: filters.minimumIntelligence ?? 0,
        deadline_before_in: filters.deadlineBefore ?? null,
        limit_in: Math.min(Math.max(limit + offset, 20), 100),
      });
      discoveredRawSockets = Array.isArray(res) ? res : [];
    } catch {
      discoveredRawSockets = [];
    }
  }
  if (discoveredRawSockets === null) discoveredRawSockets = [];

  if (discoveredGraphNodes === null) {
    const orch = env?.__orchestrator;
    if (orch && typeof orch.queryGraph === 'function') {
      try {
        const g = await orch.queryGraph({ includeSockets: true });
        discoveredGraphNodes = Array.isArray(g?.nodes) ? g.nodes : [];
        discoveredGraphMetrics = g?.metrics ?? discoveredGraphMetrics;
      } catch {
        discoveredGraphNodes = [];
      }
    } else if (db && typeof db.rpc === 'function') {
      try {
        const g = await db.rpc('atax_work_node_query_graph_v1', {
          root_id_in: null,
          level_in: null,
          include_sockets_in: true,
        });
        discoveredGraphNodes = Array.isArray(g?.nodes) ? g.nodes : [];
        discoveredGraphMetrics = g?.metrics ?? discoveredGraphMetrics;
      } catch {
        discoveredGraphNodes = [];
      }
    } else {
      discoveredGraphNodes = [];
    }
  }

  const fullProjection = discoverWorkSocketsProjection({
    rawSockets: discoveredRawSockets,
    graphNodes: discoveredGraphNodes,
    graphMetrics: discoveredGraphMetrics,
    filters: {
      ...filters,
      status: include_blocked ? 'all' : (filters.status ?? 'ready'),
      readyOnly: include_blocked ? false : (filters.readyOnly ?? true),
      limit: 100,
      offset: 0,
    },
    principal,
    nowMs,
  });

  const { socketsByKey } = buildSocketHierarchyIndex(discoveredRawSockets, discoveredGraphNodes);
  const visitedSet = visited_socket_keys instanceof Set
    ? visited_socket_keys
    : new Set(Array.isArray(visited_socket_keys) ? visited_socket_keys : []);

  let projected = fullProjection.sockets
    .filter((s) => !visitedSet.has(`${s.socketType}:${s.socketId}`))
    .map((socket) => projectWorkSocketCandidate({
      socket,
      socketsByKey,
      agentIdentity: normalizedAgent.identity,
      agentProfile: normalizedAgent.profile,
      requestId: request_id,
      workingBrainId: brains.working_brain_id,
      nowMs,
    }));

  if (!include_blocked) {
    projected = projected.filter((c) => c.claim_state.claimable);
  }

  projected.sort(compareCandidates);

  const toCompactRef = (c) => ({
    socket_id: c.socket_id,
    socket_type: c.socket_type,
    title: c.title,
    work_type: c.work_classification.work_type,
    claimable: c.claim_state.claimable,
    eligible: c.intelligence_fit.eligible,
    is_blocked: c.is_blocked,
    deadline_expired: c.deadline_expired,
    blockers: c.blockers,
  });

  const totalCandidates = projected.length;
  const pagedCandidates = projected.slice(offset, offset + limit);
  const claimableFull = pagedCandidates.filter((c) => c.claim_state.claimable);
  const eligibleFull = claimableFull.filter((c) => c.intelligence_fit.eligible);
  const blockedFull = pagedCandidates.filter((c) => c.is_blocked || !c.claim_state.claimable);
  const claimableCandidates = claimableFull.map(toCompactRef);
  const eligibleClaimableCandidates = eligibleFull.map(toCompactRef);
  const blockedCandidates = blockedFull.map(toCompactRef);
  const recommendedCandidate = eligibleFull[0] ?? null;

  let modelRanking = null;
  if (Array.isArray(model_candidates) && model_candidates.length > 0 && recommendedCandidate) {
    modelRanking = rankIntelligenceCandidates(
      normalizeIntelligenceRequirement(recommendedCandidate.effective_requirement),
      model_candidates,
      nowMs,
    );
  }

  const rawResult = {
    contract_version: WORK_RESOLUTION_CONTRACT_VERSION,
    adapter: normalizedAgent.identity.adapter,
    request_id,
    agent: normalizedAgent,
    brains,
    rules_and_constraints: rulesAndConstraints,
    memories,
    ...(wake ? { cortex: wake } : {}),
    ...(contextPack ? { context: contextPack } : {}),
    candidates: pagedCandidates,
    claimable_candidates: claimableCandidates,
    eligible_candidates: eligibleClaimableCandidates,
    blocked_candidates: blockedCandidates,
    recommended_candidate: recommendedCandidate,
    ...(modelRanking ? { model_ranking: modelRanking } : {}),
    summary: {
      total_discovered: totalCandidates,
      returned: pagedCandidates.length,
      claimable_count: claimableCandidates.length,
      eligible_claimable_count: eligibleClaimableCandidates.length,
      blocked_or_unavailable_count: blockedCandidates.length,
      expired_deadline_count: pagedCandidates.filter((c) => c.deadline_expired).length,
      lease_recovery_count: pagedCandidates.filter((c) => c.claim_state.lease_recovery_available).length,
      by_work_type: {
        vision_decomposition: pagedCandidates.filter((c) => c.work_classification.work_type === 'vision_decomposition').length,
        goal_decomposition: pagedCandidates.filter((c) => c.work_classification.work_type === 'goal_decomposition').length,
        task_execution: pagedCandidates.filter((c) => c.work_classification.work_type === 'task_execution').length,
      },
      metrics: fullProjection.metrics,
    },
    authorization_policy: {
      discovery_is_read_only: true,
      intelligence_match_grants_execution: false,
      attachment_grants_execution: false,
      live_atomic_claim_required: true,
      independent_verification_required: true,
    },
    provenance: {
      resolver: 'agent-work-resolution',
      projection_version: fullProjection.projectionVersion,
      hydration_sources: include_hydration && query
        ? ['atax_domain_space_wake', 'atax_domain_space_context_pack']
        : [],
      discovery_sources: ['atax_work_socket_discover_v1', 'atax_work_node_query_graph_v1'],
      resolved_at: new Date(nowMs).toISOString(),
    },
  };

  const budgeted = enforceContextBudget(rawResult, max_budget_chars);
  return {
    ...budgeted.payload,
    budget: budgeted.budget,
  };
}

/**
 * Canonical atomic claim helper shared by internal and external adapters.
 * Never treats intelligence matching or agent attachment as execution authorization.
 */
export async function claimWorkSocketAtomically({
  orchestrator = null,
  db = null,
  env = {},
  level = null,
  socketId = null,
  leaseSeconds = 90,
  actorId,
} = {}) {
  if (!actorId || typeof actorId !== 'string' || !actorId.trim()) {
    throw new Error('actorId is required to acquire an atomic WorkSocket claim.');
  }
  const orch = orchestrator || env?.__orchestrator || new NodeOrchestrator({ db });
  const claim = await orch.claimSocket({ level, socketId, leaseSeconds }, actorId.trim());
  if (!claim?.claimed || !claim.socket?.claimToken) {
    return {
      claimed: false,
      socket: null,
      claimToken: null,
      claimExpiresAt: null,
      reason: claim?.reason || 'NO_READY_SOCKETS',
    };
  }
  return {
    claimed: true,
    socket: claim.socket,
    claimToken: claim.socket.claimToken,
    claimExpiresAt: claim.socket.claimExpiresAt ?? null,
    claimedBy: claim.socket.claimedBy ?? actorId.trim(),
    constraints: claim.constraints ?? [],
    ruleSets: claim.ruleSets ?? [],
    reason: null,
  };
}

/**
 * Canonical WorkSocket outcome commit helper.
 * Enforces Stage 3 work-type decomposition invariants and records non-self-verified evidence.
 */
export async function commitWorkSocketOutcome({
  orchestrator = null,
  db = null,
  env = {},
  nodeId,
  claimToken,
  actorId,
  socketType = null,
  status = 'completed',
  result = {},
  evidence = [],
  childNodes = [],
  decompositionFlow = null,
} = {}) {
  const normalizedType = socketType ? String(socketType).trim().toLowerCase() : null;
  const hasChildren = Array.isArray(childNodes) && childNodes.length > 0;
  if (normalizedType === 'task' && (hasChildren || decompositionFlow)) {
    throw new Error('tasks are execution sockets and cannot decompose into child work sockets');
  }

  let validatedFlow = null;
  if (decompositionFlow) {
    if (!normalizedType || (normalizedType !== 'vision' && normalizedType !== 'goal')) {
      throw new Error('decompositionFlow is only valid for vision or goal WorkSockets');
    }
    validatedFlow = validateDecompositionFlow(normalizedType, decompositionFlow);
    if (db && typeof db.rpc === 'function') {
      await db.rpc('atax_decomposition_flow_upsert_v1', {
        parent_socket_type_in: normalizedType,
        parent_socket_id_in: nodeId,
        flow_kind_in: validatedFlow.kind,
        flow_in: validatedFlow,
      });
    }
  } else if (hasChildren && (normalizedType === 'vision' || normalizedType === 'goal')) {
    const expectedChildType = normalizedType === 'vision' ? 'goal' : 'task';
    validatedFlow = validateDecompositionFlow(normalizedType, {
      kind: 'sequence',
      children: childNodes.map((child, idx) => ({
        id: String(child.id || child.nodeKey || `child-${idx + 1}`),
        socketType: String(child.level || child.socketType || expectedChildType).toLowerCase(),
      })),
      edges: [],
    });
  }

  const normalizedEvidence = (Array.isArray(evidence) ? evidence : []).map((item) => ({
    ...(item && typeof item === 'object' ? item : { summary: String(item) }),
    recorded_by: actorId,
    independent_verification_required: true,
    verified: false,
  }));

  const normalizedResult = {
    ...(result && typeof result === 'object' ? result : { output: result }),
    verification_status: 'pending_independent_verification',
    independent_verification_required: true,
  };

  const orch = orchestrator || env?.__orchestrator || new NodeOrchestrator({ db });
  const committed = await orch.commitSocket({
    nodeId,
    claimToken,
    status,
    result: normalizedResult,
    evidence: normalizedEvidence,
    childNodes: hasChildren ? childNodes : [],
  }, actorId);

  return {
    ...committed,
    validatedFlow,
    verification_status: 'pending_independent_verification',
    independent_verification_required: true,
  };
}
