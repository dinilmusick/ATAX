const SOCKET_TYPES = new Set(['system','subsystem','vision','goal','task']);
const FLOW_KINDS = new Set(['sequence','parallel','join','conditional']);
const EDGE_KINDS = new Set(['sequence','parallel','join','conditional']);

// Domain is categorical. These are the five numeric model/work dimensions.
const SCORE_DIMENSIONS = Object.freeze(['reasoning','planning','tool_use','context','execution']);

function normalizeTags(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(String).map(v => v.trim().toLowerCase()).filter(Boolean))];
}

export function normalizeIntelligenceRequirement(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('intelligence requirement must be an object');
  const dimensions = {};
  for (const key of SCORE_DIMENSIONS) {
    const value = input.dimensions?.[key] ?? input[key] ?? 0;
    if (!Number.isFinite(value) || value < 0 || value > 100) throw new RangeError(`intelligence ${key} must be 0..100`);
    dimensions[key] = value;
  }
  const minimum = Number.isFinite(input.minimum) ? input.minimum : 0;
  if (minimum < 0 || minimum > 100) throw new RangeError('intelligence minimum must be 0..100');
  const tolerance = Number.isFinite(input.tolerance) ? input.tolerance : 10;
  if (tolerance < 0 || tolerance > 50) throw new RangeError('intelligence tolerance must be 0..50');
  const weights = {};
  for (const key of SCORE_DIMENSIONS) {
    const value = input.weights?.[key] ?? 1;
    if (!Number.isFinite(value) || value < 0) throw new RangeError(`intelligence weight ${key} must be >= 0`);
    weights[key] = value;
  }
  const totalWeight = Object.values(weights).reduce((a,b)=>a+b,0);
  if (totalWeight <= 0) throw new RangeError('at least one intelligence weight must be positive');
  const domainTags = normalizeTags(input.domainTags ?? input.domains ?? []);
  const requiredCapabilities = normalizeTags(input.requiredCapabilities ?? input.capabilities ?? []);
  return Object.freeze({
    minimum,
    tolerance,
    dimensions:Object.freeze(dimensions),
    weights:Object.freeze(weights),
    totalWeight,
    domainTags,
    requiredCapabilities,
  });
}

export function resolveEffectiveSocketRequirement(socket, socketsByKey = new Map()) {
  const visited = new Set();
  const inheritedDomains = new Set();
  let cur = socket;
  let depth = 0;
  while (cur && depth < 8) {
    const sType = String(cur.socketType ?? cur.socket_type ?? '').trim().toLowerCase();
    const sId = String(cur.socketId ?? cur.socket_id ?? '').trim();
    const key = `${sType}:${sId}`;
    if (!sType || !sId || visited.has(key)) break;
    visited.add(key);
    const req = cur.intelligenceRequirement ?? cur.intelligence_requirement ?? {};
    for (const tag of normalizeTags(req.domainTags ?? req.domains ?? [])) {
      inheritedDomains.add(tag);
    }
    const pType = String(cur.parentSocketType ?? cur.parent_socket_type ?? '').trim().toLowerCase();
    const pId = String(cur.parentSocketId ?? cur.parent_socket_id ?? '').trim();
    if (!pType || !pId) break;
    cur = socketsByKey.get(`${pType}:${pId}`) ?? null;
    depth += 1;
  }
  const baseReq = socket?.intelligenceRequirement ?? socket?.intelligence_requirement ?? {};
  return normalizeIntelligenceRequirement({
    ...baseReq,
    domainTags: [...inheritedDomains],
  });
}

export function normalizeIntelligenceProfile(input = {}) {
  const req = normalizeIntelligenceRequirement({
    ...input,
    requiredCapabilities: input.requiredCapabilities ?? input.capabilities ?? [],
    domainTags: input.domainTags ?? input.domains ?? [],
  });
  return Object.freeze({
    id: input.id ?? null,
    modelId: input.modelId ?? null,
    providerId: input.providerId ?? null,
    alias: input.alias ?? null,
    dimensions: req.dimensions,
    minimum: req.minimum,
    weights: req.weights,
    domainTags: req.domainTags,
    requiredCapabilities: req.requiredCapabilities,
  });
}

export function intelligenceFit(requirement, profile) {
  const req = normalizeIntelligenceRequirement(requirement);
  const p = normalizeIntelligenceProfile(profile);
  const tolerance = req.tolerance ?? 10;
  const scores = {};
  let weighted = 0;
  let distance = 0;
  let specifiedDims = 0;
  const outOfRangeDimensions = [];
  for (const key of SCORE_DIMENSIONS) {
    const score = Number(p.dimensions[key] ?? 0);
    const required = Number(req.dimensions[key] ?? 0);
    if (required > 0) {
      specifiedDims += 1;
      const diff = Math.abs(score - required);
      const deficit = Math.max(0, required - score);
      distance += diff * req.weights[key];
      scores[key] = Math.max(0, 1 - deficit / 100);
      weighted += Math.max(0, 100 - deficit) * req.weights[key];
      if (deficit > tolerance) outOfRangeDimensions.push(key);
    } else {
      scores[key] = 1;
    }
  }
  const avgScore = SCORE_DIMENSIONS.reduce((sum, k) => sum + Number(p.dimensions[k] ?? 0), 0) / SCORE_DIMENSIONS.length;
  const weightedMax = specifiedDims > 0
    ? SCORE_DIMENSIONS.reduce((sum, key) => sum + (Number(req.dimensions[key] ?? 0) > 0 ? 100 * req.weights[key] : 0), 0)
    : 100;
  const minimumDeficit = Math.max(0, req.minimum - avgScore);
  const fit = specifiedDims > 0 && weightedMax > 0
    ? weighted / weightedMax
    : req.minimum > 0
      ? Math.max(0, 1 - minimumDeficit / 100)
      : 1;
  if (specifiedDims === 0 && req.minimum > 0) {
    distance = Math.abs(avgScore - req.minimum);
    if (minimumDeficit > tolerance) outOfRangeDimensions.push('minimum');
  }
  const minimumScore = Math.min(...SCORE_DIMENSIONS.map(k => Number(p.dimensions[k] ?? 0)));
  const profileDomains = new Set(p.domainTags);
  const missingDimensions = outOfRangeDimensions;
  const missingDomains = req.domainTags.filter(tag => !profileDomains.has(tag));
  const missingCapabilities = req.requiredCapabilities.filter(cap => !new Set(p.requiredCapabilities).has(cap));
  const eligible = missingDimensions.length === 0
    && missingDomains.length === 0
    && missingCapabilities.length === 0;
  return Object.freeze({
    fit,
    distance,
    tolerance,
    eligible,
    minimumScore,
    missingDimensions,
    missingDomains,
    missingCapabilities,
    dimensionFit:Object.freeze(scores),
  });
}

const DEFAULT_ROUTING_READINESS_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * Evaluates a candidate's verified readiness & freshness independently from Intelligence Spec suitability.
 */
export function evaluateCandidateReadiness(candidate, now = Date.now(), options = {}) {
  const requireVerified = options.requireVerifiedReadiness === true;
  const ttlMs = Number.isFinite(Number(options.freshnessTtlMs ?? options.maxAgeMs))
    ? Math.max(0, Number(options.freshnessTtlMs ?? options.maxAgeMs))
    : DEFAULT_ROUTING_READINESS_TTL_MS;

  const meta =
    candidate?.provider_model_metadata && typeof candidate.provider_model_metadata === 'object'
      ? candidate.provider_model_metadata
      : candidate?.providerModelMetadata && typeof candidate.providerModelMetadata === 'object'
        ? candidate.providerModelMetadata
        : null;
  const raw =
    (candidate?.readiness && typeof candidate.readiness === 'object' ? candidate.readiness : null) ||
    (meta?.readiness && typeof meta.readiness === 'object' ? meta.readiness : null);
  const explicitStatus = raw?.status ?? candidate?.readinessStatus ?? candidate?.readiness_status ?? null;
  const hasMetadata = Boolean(raw || explicitStatus !== null);

  if (!hasMetadata) {
    if (requireVerified) {
      return Object.freeze({
        status: 'untested',
        eligible: false,
        isFresh: false,
        testedAt: null,
        expiresAt: null,
        reason: 'Model has no verified readiness probe result.',
      });
    }
    return Object.freeze({
      status: 'not_evaluated',
      eligible: true,
      isFresh: true,
      testedAt: null,
      expiresAt: null,
      reason: null,
    });
  }

  const status = String(explicitStatus || 'untested').trim().toLowerCase();
  const testedAt = raw?.testedAt ?? raw?.tested_at ?? candidate?.readinessTestedAt ?? candidate?.readiness_tested_at ?? null;
  const expiresAt = raw?.expiresAt ?? raw?.expires_at ?? candidate?.readinessExpiresAt ?? candidate?.readiness_expires_at ?? null;

  if (status !== 'ready') {
    return Object.freeze({
      status,
      eligible: false,
      isFresh: false,
      testedAt,
      expiresAt,
      reason: raw?.error || `Model readiness status is "${status}".`,
    });
  }

  let isFresh = false;
  if (expiresAt) {
    const expMs = Date.parse(String(expiresAt));
    if (Number.isFinite(expMs)) isFresh = expMs > now;
  } else if (testedAt) {
    const testedMs = Date.parse(String(testedAt));
    if (Number.isFinite(testedMs)) isFresh = now - testedMs <= ttlMs;
  } else if (raw?.isFresh === true) {
    isFresh = true;
  }

  if (!isFresh) {
    return Object.freeze({
      status: 'stale',
      eligible: false,
      isFresh: false,
      testedAt,
      expiresAt,
      reason: 'Model readiness verification is stale or missing a valid freshness timestamp.',
    });
  }

  return Object.freeze({
    status: 'ready',
    eligible: true,
    isFresh: true,
    testedAt,
    expiresAt,
    reason: null,
  });
}

export function rankIntelligenceCandidates(requirement, candidates = [], now = Date.now(), options = {}) {
  const req = normalizeIntelligenceRequirement(requirement);
  return candidates.map((candidate) => {
    const fit = intelligenceFit(req, candidate.profile ?? candidate);
    const readiness = evaluateCandidateReadiness(candidate, now, options);
    const deadlineAt = candidate.deadlineAt ? Date.parse(candidate.deadlineAt) : Infinity;
    const deadlineUrgency = Number.isFinite(deadlineAt) ? 1 / Math.max(1, deadlineAt - now) : 0;
    const quota = Number.isFinite(candidate.quotaRemaining) ? Math.max(0, candidate.quotaRemaining) : 1;
    const health = candidate.healthy === false ? 0 : 1;
    const available = readiness.eligible && health === 1 && quota > 0;
    const score = fit.eligible && available ? fit.fit * 100 + deadlineUrgency * 1000000 + health * 0.01 + Math.min(1, quota) * 0.01 : 0;
    return { ...candidate, available, readiness, readinessEligible: readiness.eligible, suitability: fit, routingScore: score };
  }).sort((a,b)=>b.routingScore-a.routingScore || String(a.modelId ?? '').localeCompare(String(b.modelId ?? '')));
}

export function validateDecompositionFlow(parentType, flow) {
  if (!SOCKET_TYPES.has(parentType)) throw new Error(`Unsupported WorkSocket type: ${parentType}`);
  if (!flow || typeof flow !== 'object' || Array.isArray(flow)) throw new TypeError('flow must be an object');
  const children = Array.isArray(flow.children) ? flow.children : [];
  const edges = Array.isArray(flow.edges) ? flow.edges : [];
  const kind = String(flow.kind || 'sequence');
  if (!FLOW_KINDS.has(kind)) throw new Error(`Unsupported flow kind: ${kind}`);
  if (children.length < 1) throw new Error('decomposition flow requires at least one child');
  const ids = new Set();
  for (const child of children) {
    if (!child || typeof child !== 'object' || Array.isArray(child)) throw new TypeError('invalid flow child');
    if (typeof child.id !== 'string' || !child.id.trim()) throw new Error('flow child id is required');
    if (ids.has(child.id)) throw new Error(`duplicate flow child: ${child.id}`);
    ids.add(child.id);
    const expected = parentType === 'vision' ? 'goal' : parentType === 'goal' ? 'task' : null;
    if (expected && child.socketType !== expected) throw new Error(`${parentType} may decompose only into ${expected} sockets`);
  }
  for (const edge of edges) {
    if (!edge || typeof edge !== 'object' || !ids.has(edge.from) || !ids.has(edge.to)) throw new Error('flow edge references unknown child');
    if (!EDGE_KINDS.has(edge.kind)) throw new Error(`unsupported edge kind: ${edge.kind}`);
    if (edge.kind === 'conditional' && (!edge.condition || typeof edge.condition !== 'object')) throw new Error('conditional edge requires a condition');
  }
  if (parentType === 'task' && children.length > 0) throw new Error('tasks are execution sockets and cannot decompose into child work sockets');
  return Object.freeze({ parentType, kind, children, edges, inputs:flow.inputs ?? {}, outputs:flow.outputs ?? {}, metadata:flow.metadata ?? {} });
}

export function isWorkSocketType(value) { return SOCKET_TYPES.has(String(value)); }
export const WORK_SOCKET_TYPES = Object.freeze([...SOCKET_TYPES]);
export const INTELLIGENCE_DIMENSIONS = Object.freeze([...SCORE_DIMENSIONS]);
export const INTELLIGENCE_DOMAIN_TAGS = Object.freeze(['domain']);

export function isLlmDeathError(error) {
  const status = Number(error?.status ?? error?.httpStatus ?? 0);
  if (status === 401 || status === 402 || status === 403 || status === 429) return true;
  const msg = String(error instanceof Error ? error.message : error || '').toLowerCase();
  return (
    msg.includes('rate limit') ||
    msg.includes('quota') ||
    msg.includes('credit') ||
    msg.includes('insufficient') ||
    msg.includes('unauthorized') ||
    msg.includes('all ai inference accounts failed') ||
    msg.includes('no enabled ai inference accounts') ||
    msg.includes('http 401') ||
    msg.includes('http 402') ||
    msg.includes('http 403') ||
    msg.includes('http 429')
  );
}

/**
 * UnboundAgent: wraps an LLM with its intelligence spec and roams the Visions WorkSocket graph
 * programmatically (no LLM decision) to find and bind to the closest matching WorkSocket.
 */
export class UnboundAgent {
  constructor({
    agentId,
    providerId,
    modelId,
    runtimeModelId,
    accountAlias,
    intelligenceScore = 0,
    intelligenceProfile = {},
    db = null,
    maxCycles = 5,
  }) {
    this.state = 'unbound';
    this.agentId = agentId;
    this.providerId = providerId;
    this.modelId = modelId;
    this.runtimeModelId = runtimeModelId || modelId;
    this.accountAlias = accountAlias;
    this.intelligenceScore = Number(intelligenceScore || 0);
    this.intelligenceProfile = normalizeIntelligenceProfile({
      ...intelligenceProfile,
      modelId,
      providerId,
      alias: accountAlias,
    });
    this.db = db;
    this.maxCycles = maxCycles;
    this.cyclesCompleted = 0;
  }

  async hydrate(hydratedContext = {}, expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString()) {
    if (!this.db) return this;
    await this.db.rpc('atax_agent_hydrate_v1', {
      agent_id_in: this.agentId,
      provider_id_in: this.providerId,
      model_id_in: this.modelId,
      account_alias_in: this.accountAlias ?? null,
      intelligence_profile_in: {
        intelligence_score: this.intelligenceScore,
        dimensions: this.intelligenceProfile.dimensions,
        domainTags: this.intelligenceProfile.domainTags,
        capabilities: this.intelligenceProfile.requiredCapabilities,
      },
      hydrated_context_in: hydratedContext,
      expires_at_in: expiresAt,
    });
    return this;
  }

  /**
   * Programmatically traverse the Visions graph of WorkSockets and pick the closest match
   * within +/-tolerance (default 10) and satisfying inherited domain tags.
   */
  roamVisionsGraph(sockets = [], visitedSocketKeys = new Set(), nowMs = Date.now()) {
    const byKey = new Map();
    for (const s of sockets) {
      const sType = String(s.socketType ?? s.socket_type ?? '').trim().toLowerCase();
      const sId = String(s.socketId ?? s.socket_id ?? '').trim();
      if (sType && sId) byKey.set(`${sType}:${sId}`, s);
    }

    const visionsGraphTypes = new Set(['vision', 'goal', 'task']);
    const scored = [];
    for (const socket of sockets) {
      const sType = String(socket.socketType ?? socket.socket_type ?? '').trim().toLowerCase();
      const sId = String(socket.socketId ?? socket.socket_id ?? '').trim();
      const status = String(socket.status ?? '').trim().toLowerCase();
      if (!visionsGraphTypes.has(sType)) continue;
      if (status !== 'ready' && status !== 'queued') continue;
      const key = `${sType}:${sId}`;
      if (visitedSocketKeys.has(key)) continue;

      const deadlineStr = socket.deadlineAt ?? socket.deadline_at ?? null;
      const deadlineMs = deadlineStr ? Date.parse(String(deadlineStr)) : Infinity;
      if (Number.isFinite(deadlineMs) && deadlineMs <= nowMs) continue;

      const effectiveReq = resolveEffectiveSocketRequirement(socket, byKey);
      const fit = intelligenceFit(effectiveReq, this.intelligenceProfile);
      if (!fit.eligible) continue;

      const urgency = Number.isFinite(deadlineMs) ? 1 / Math.max(1, deadlineMs - nowMs) : 0;
      scored.push({
        socket,
        socketType: sType,
        socketId: sId,
        effectiveRequirement: effectiveReq,
        fit,
        urgency,
      });
    }

    scored.sort(
      (a, b) =>
        a.fit.distance - b.fit.distance ||
        b.urgency - a.urgency ||
        b.fit.fit - a.fit.fit ||
        a.socketId.localeCompare(b.socketId)
    );
    return scored[0] ?? null;
  }

  async bind(match, tools = [], context = {}) {
    if (!match) throw new Error('Cannot bind UnboundAgent without a matched WorkSocket');
    if (this.db) {
      await this.db.rpc('atax_agent_attach_socket_v1', {
        agent_id_in: this.agentId,
        socket_type_in: match.socketType,
        socket_id_in: match.socketId,
      });
    }
    return new BoundAgent({
      unboundAgent: this,
      workSocket: match.socket,
      socketType: match.socketType,
      socketId: match.socketId,
      effectiveRequirement: match.effectiveRequirement,
      tools,
      context,
      claimToken: context?.claimToken ?? null,
      claimExpiresAt: context?.claimExpiresAt ?? null,
      claimedBy: context?.claimedBy ?? null,
      workClassification: match?.workClassification ?? null,
    });
  }

  async terminate(success = true, metadata = {}) {
    this.state = 'terminated';
    if (this.db) {
      await this.db.rpc('atax_agent_complete_v1', {
        agent_id_in: this.agentId,
        success_in: Boolean(success),
        metadata_in: {
          terminated: true,
          cyclesCompleted: this.cyclesCompleted,
          ...metadata,
        },
      });
    }
    return this;
  }
}

/**
 * BoundAgent: attached to a specific WorkSocket with its tools and context.
 * Performs work, writes a closing message (success or failure), and ejects back to UnboundAgent.
 */
export class BoundAgent {
  constructor({
    unboundAgent,
    workSocket,
    socketType,
    socketId,
    effectiveRequirement,
    tools = [],
    context = {},
    claimToken = null,
    claimExpiresAt = null,
    claimedBy = null,
    workClassification = null,
  }) {
    this.state = 'bound';
    this.unboundAgent = unboundAgent;
    this.agentId = unboundAgent.agentId;
    this.workSocket = workSocket;
    this.socketType = socketType;
    this.socketId = socketId;
    this.effectiveRequirement = effectiveRequirement;
    this.tools = tools;
    this.context = context;
    this.claimToken = claimToken;
    this.claimExpiresAt = claimExpiresAt;
    this.claimedBy = claimedBy;
    this.workClassification = workClassification;
  }

  attachClaim({ claimToken, claimExpiresAt = null, claimedBy = null } = {}) {
    if (!claimToken || typeof claimToken !== 'string' || !claimToken.trim()) {
      throw new Error('A valid atomic claimToken is required.');
    }
    this.claimToken = claimToken.trim();
    this.claimExpiresAt = claimExpiresAt;
    this.claimedBy = claimedBy;
    return this;
  }

  hasLiveClaim(nowMs = Date.now()) {
    if (!this.claimToken || typeof this.claimToken !== 'string' || !this.claimToken.trim()) {
      return false;
    }
    if (this.claimExpiresAt) {
      const expiresMs = Date.parse(String(this.claimExpiresAt));
      if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
        return false;
      }
    }
    return true;
  }

  assertLiveClaim(nowMs = Date.now()) {
    if (!this.hasLiveClaim(nowMs)) {
      throw new Error(
        'Execution denied: agent attachment and intelligence matching do not authorize execution; a live atomic claim with fencing lease is required.'
      );
    }
    return true;
  }

  async performWork(executor, { nowMs = Date.now() } = {}) {
    if (typeof executor !== 'function') {
      throw new Error('BoundAgent.performWork requires an executor function');
    }
    this.assertLiveClaim(nowMs);
    return executor({
      agent: this,
      workSocket: this.workSocket,
      socketType: this.socketType,
      socketId: this.socketId,
      tools: this.tools,
      context: this.context,
      effectiveRequirement: this.effectiveRequirement,
      claimToken: this.claimToken,
      claimExpiresAt: this.claimExpiresAt,
      workClassification: this.workClassification,
    });
  }

  async unbind(closingMessage, success = true, metadata = {}) {
    if (this.unboundAgent.db) {
      await this.unboundAgent.db.rpc('atax_agent_unbind_v1', {
        agent_id_in: this.agentId,
        closing_message_in: String(closingMessage || (success ? 'Completed work socket.' : 'Work socket failed.')),
        success_in: Boolean(success),
        metadata_in: metadata,
      });
    }
    this.unboundAgent.cyclesCompleted += 1;
    this.unboundAgent.state = 'unbound';
    return this.unboundAgent;
  }
}
