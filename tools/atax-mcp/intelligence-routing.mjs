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
    dimensions:Object.freeze(dimensions),
    weights:Object.freeze(weights),
    totalWeight,
    domainTags,
    requiredCapabilities,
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
  const scores = {};
  let weighted = 0;
  for (const key of SCORE_DIMENSIONS) {
    const score = Number(p.dimensions[key] ?? 0);
    const required = Number(req.dimensions[key] ?? 0);
    scores[key] = required <= 0 ? 1 : Math.min(1, score / required);
    weighted += Math.min(score, required) * req.weights[key];
  }
  const weightedMax = SCORE_DIMENSIONS.reduce((sum,key) => sum + Math.max(req.dimensions[key],1) * req.weights[key], 0);
  const fit = weightedMax > 0 ? weighted / weightedMax : 1;
  const minimumScore = Math.min(...SCORE_DIMENSIONS.map(k => Number(p.dimensions[k] ?? 0)));
  const profileDomains = new Set(p.domainTags);
  const missingDimensions = SCORE_DIMENSIONS.filter(k => Number(p.dimensions[k] ?? 0) < Number(req.dimensions[k] ?? 0));
  const missingDomains = req.domainTags.filter(tag => !profileDomains.has(tag));
  const missingCapabilities = req.requiredCapabilities.filter(cap => !new Set(p.requiredCapabilities).has(cap));
  const eligible = minimumScore >= Math.min(req.minimum, 100)
    && missingDimensions.length === 0
    && missingDomains.length === 0
    && missingCapabilities.length === 0;
  return Object.freeze({
    fit,
    eligible,
    minimumScore,
    missingDimensions,
    missingDomains,
    missingCapabilities,
    dimensionFit:Object.freeze(scores),
  });
}

export function rankIntelligenceCandidates(requirement, candidates = [], now = Date.now()) {
  const req = normalizeIntelligenceRequirement(requirement);
  return candidates.map((candidate) => {
    const fit = intelligenceFit(req, candidate.profile ?? candidate);
    const deadlineAt = candidate.deadlineAt ? Date.parse(candidate.deadlineAt) : Infinity;
    const deadlineUrgency = Number.isFinite(deadlineAt) ? 1 / Math.max(1, deadlineAt - now) : 0;
    const quota = Number.isFinite(candidate.quotaRemaining) ? Math.max(0, candidate.quotaRemaining) : 1;
    const health = candidate.healthy === false ? 0 : 1;
    const available = health === 1 && quota > 0;
    const score = fit.eligible && available ? fit.fit * 100 + deadlineUrgency * 1000000 + health * 0.01 + Math.min(1, quota) * 0.01 : 0;
    return { ...candidate, available, suitability: fit, routingScore: score };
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
