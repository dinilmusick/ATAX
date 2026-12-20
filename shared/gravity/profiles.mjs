/**
 * ATAX Gravity Engine — Domain Routing Profiles & Extensible Profile Registry
 *
 * Provides canonical, provider-independent routing profiles across all five
 * resource domains (compute, ai_inference, intelligence, hosting, storage),
 * plus an extensible registry for custom or derived profiles.
 */

import {
  EXCLUSION_CODES,
  FALLBACK_STRATEGIES,
  GRAVITY_DOMAINS,
  clampNumber,
  normalizeStringList,
  validateRoutingProfile,
} from './contract.mjs';

function evaluateComputeDomain(resource, request) {
  const req = request?.requirements || {};
  const specs = resource.specs || {};
  const reasons = [];

  if (req.platform) {
    const allowed = normalizeStringList(
      specs.platforms ?? (specs.platform ? [specs.platform] : []),
      { lowercase: true },
    );
    if (!allowed.includes(String(req.platform).trim().toLowerCase())) {
      reasons.push({
        code: EXCLUSION_CODES.PLATFORM_MISMATCH,
        reason: `Compute platform [${allowed.join(', ')}] does not satisfy required "${req.platform}".`,
        hard: true,
      });
    }
  }

  if (req.arch) {
    const allowed = normalizeStringList(
      specs.architectures ?? (specs.arch ? [specs.arch] : []),
      { lowercase: true },
    );
    if (!allowed.includes(String(req.arch).trim().toLowerCase())) {
      reasons.push({
        code: EXCLUSION_CODES.ARCH_MISMATCH,
        reason: `Compute arch [${allowed.join(', ')}] does not satisfy required "${req.arch}".`,
        hard: true,
      });
    }
  }

  if (typeof req.minCpuCores === 'number' && (specs.cpuCores ?? 0) < req.minCpuCores) {
    reasons.push({
      code: EXCLUSION_CODES.COMPUTE_SPEC_INSUFFICIENT,
      reason: `CPU cores (${specs.cpuCores ?? 0}) below required minimum (${req.minCpuCores}).`,
      hard: true,
    });
  }

  if (typeof req.minMemoryGb === 'number' && (specs.memoryGb ?? 0) < req.minMemoryGb) {
    reasons.push({
      code: EXCLUSION_CODES.COMPUTE_SPEC_INSUFFICIENT,
      reason: `Memory GB (${specs.memoryGb ?? 0}) below required minimum (${req.minMemoryGb}).`,
      hard: true,
    });
  }

  if (typeof req.minDiskGb === 'number' && (specs.diskGb ?? 0) < req.minDiskGb) {
    reasons.push({
      code: EXCLUSION_CODES.COMPUTE_SPEC_INSUFFICIENT,
      reason: `Disk GB (${specs.diskGb ?? 0}) below required minimum (${req.minDiskGb}).`,
      hard: true,
    });
  }

  if (req.gpuRequired === true && !specs.gpu) {
    reasons.push({
      code: EXCLUSION_CODES.COMPUTE_SPEC_INSUFFICIENT,
      reason: 'GPU is required, but candidate has no GPU capability.',
      hard: true,
    });
  }

  if (req.ephemeral === true && specs.ephemeral === false) {
    reasons.push({
      code: EXCLUSION_CODES.PROFILE_CONSTRAINT_FAILED,
      reason: 'Ephemeral execution environment required, but candidate is persistent-only.',
      hard: true,
    });
  }

  // Quality/fit score: CPU/RAM headroom + ephemeral match
  const cpuFit = typeof req.minCpuCores === 'number' && req.minCpuCores > 0
    ? clampNumber((specs.cpuCores ?? req.minCpuCores) / (req.minCpuCores * 2), 0.4, 1, 0.7)
    : clampNumber((specs.cpuCores ?? 4) / 16, 0.4, 1, 0.7);
  const memFit = typeof req.minMemoryGb === 'number' && req.minMemoryGb > 0
    ? clampNumber((specs.memoryGb ?? req.minMemoryGb) / (req.minMemoryGb * 2), 0.4, 1, 0.7)
    : clampNumber((specs.memoryGb ?? 8) / 32, 0.4, 1, 0.7);
  const qualityScore = clampNumber(cpuFit * 0.5 + memFit * 0.5, 0, 1, 0.7);

  return { eligible: reasons.length === 0, hardBlocked: reasons.length > 0, qualityScore, reasons };
}

function evaluateAiInferenceDomain(resource, request) {
  const req = request?.requirements || {};
  const specs = resource.specs || {};
  const reasons = [];

  if (
    typeof req.minContextWindow === 'number' &&
    (specs.contextWindow ?? 0) < req.minContextWindow
  ) {
    reasons.push({
      code: EXCLUSION_CODES.CONTEXT_WINDOW_INSUFFICIENT,
      reason: `Context window (${specs.contextWindow ?? 0}) below required minimum (${req.minContextWindow}).`,
      hard: true,
    });
  }

  const requiredModalities = normalizeStringList(req.modalities, { lowercase: true });
  if (requiredModalities.length > 0) {
    const supported = normalizeStringList(specs.modalities ?? ['text'], { lowercase: true });
    const missing = requiredModalities.filter((m) => !supported.includes(m));
    if (missing.length > 0) {
      reasons.push({
        code: EXCLUSION_CODES.MODALITY_UNSUPPORTED,
        reason: `Unsupported modality(s): [${missing.join(', ')}].`,
        hard: true,
      });
    }
  }

  if (req.requiresStreaming === true && specs.streaming === false) {
    reasons.push({
      code: EXCLUSION_CODES.CAPABILITY_MISSING,
      reason: 'Streaming output required, but candidate does not support streaming.',
      hard: true,
    });
  }

  if (req.requiresToolCalling === true && specs.toolCalling !== true) {
    reasons.push({
      code: EXCLUSION_CODES.CAPABILITY_MISSING,
      reason: 'Tool/function calling required, but candidate does not declare toolCalling=true.',
      hard: true,
    });
  }

  if (req.requiresStructuredOutput === true && specs.structuredOutput !== true) {
    reasons.push({
      code: EXCLUSION_CODES.CAPABILITY_MISSING,
      reason: 'Structured output required, but candidate does not declare structuredOutput=true.',
      hard: true,
    });
  }

  const tps = typeof specs.tokensPerSecond === 'number' && Number.isFinite(specs.tokensPerSecond)
    ? specs.tokensPerSecond
    : 40;
  const throughputScore = clampNumber(tps / 120, 0.1, 1, 0.5);
  const ctxScore = typeof specs.contextWindow === 'number' && specs.contextWindow > 0
    ? clampNumber(Math.log2(specs.contextWindow / 4096 + 1) / 6, 0.2, 1, 0.6)
    : 0.6;
  const qualityScore = clampNumber(throughputScore * 0.6 + ctxScore * 0.4, 0, 1, 0.65);

  return { eligible: reasons.length === 0, hardBlocked: reasons.length > 0, qualityScore, reasons };
}

function evaluateIntelligenceDomain(resource, request) {
  const req = request?.requirements || {};
  const specs = resource.specs || {};
  const reasons = [];

  const overall = typeof specs.intelligenceScore === 'number' && Number.isFinite(specs.intelligenceScore)
    ? clampNumber(specs.intelligenceScore, 0, 100, 0)
    : 0;
  const minimum = typeof req.minimumIntelligence === 'number' && Number.isFinite(req.minimumIntelligence)
    ? clampNumber(req.minimumIntelligence, 0, 100, 0)
    : 0;
  const tolerance = typeof req.tolerance === 'number' && Number.isFinite(req.tolerance)
    ? clampNumber(req.tolerance, 0, 50, 0)
    : 0;

  if (overall < minimum - tolerance) {
    reasons.push({
      code: EXCLUSION_CODES.INTELLIGENCE_BELOW_MINIMUM,
      reason: `Intelligence score (${overall}) below minimum threshold (${minimum - tolerance}, min=${minimum}, tol=${tolerance}).`,
      hard: true,
    });
  }

  // Multi-dimensional capability floor checks (e.g., reasoning, coding, planning)
  const dims = specs.dimensions && typeof specs.dimensions === 'object' ? specs.dimensions : {};
  const minDims = req.minDimensions && typeof req.minDimensions === 'object' ? req.minDimensions : {};
  const dimScores = [];
  for (const [dimName, floor] of Object.entries(minDims)) {
    if (typeof floor !== 'number' || !Number.isFinite(floor)) continue;
    const actual = typeof dims[dimName] === 'number' && Number.isFinite(dims[dimName]) ? dims[dimName] : 0;
    if (actual < floor - tolerance) {
      reasons.push({
        code: EXCLUSION_CODES.INTELLIGENCE_DIMENSION_FAILED,
        reason: `Intelligence dimension "${dimName}" (${actual}) below floor (${floor - tolerance}).`,
        hard: true,
      });
    } else {
      dimScores.push(clampNumber(actual / 100, 0, 1, 0.5));
    }
  }

  // Domain tag resonance
  const reqTags = normalizeStringList(req.domainTags, { lowercase: true });
  let tagAffinity = 0.6;
  if (reqTags.length > 0) {
    const matched = reqTags.filter((t) => resource.tags.includes(t)).length;
    tagAffinity = clampNumber(matched / reqTags.length, 0, 1, 0);
  }

  const baseIntelScore = clampNumber(overall / 100, 0, 1, 0.5);
  const dimAvg = dimScores.length > 0
    ? dimScores.reduce((a, b) => a + b, 0) / dimScores.length
    : baseIntelScore;
  const qualityScore = clampNumber(baseIntelScore * 0.45 + dimAvg * 0.35 + tagAffinity * 0.2, 0, 1, 0.6);

  return { eligible: reasons.length === 0, hardBlocked: reasons.length > 0, qualityScore, reasons };
}

function evaluateHostingDomain(resource, request) {
  const req = request?.requirements || {};
  const specs = resource.specs || {};
  const reasons = [];

  if (req.runtime) {
    const runtimes = normalizeStringList(
      specs.runtimes ?? (specs.runtime ? [specs.runtime] : []),
      { lowercase: true },
    );
    if (!runtimes.includes(String(req.runtime).trim().toLowerCase())) {
      reasons.push({
        code: EXCLUSION_CODES.RUNTIME_MISMATCH,
        reason: `Hosting runtimes [${runtimes.join(', ')}] do not include required "${req.runtime}".`,
        hard: true,
      });
    }
  }

  if (req.requiresCustomDomain === true && specs.customDomain !== true) {
    reasons.push({
      code: EXCLUSION_CODES.HOSTING_FEATURE_MISSING,
      reason: 'Custom domain support required, but candidate does not support custom domains.',
      hard: true,
    });
  }

  if (req.requiresTls === true && specs.tls === false) {
    reasons.push({
      code: EXCLUSION_CODES.HOSTING_FEATURE_MISSING,
      reason: 'TLS support required, but candidate declares tls=false.',
      hard: true,
    });
  }

  if (req.requiresWebsocket === true && specs.websocket !== true) {
    reasons.push({
      code: EXCLUSION_CODES.HOSTING_FEATURE_MISSING,
      reason: 'WebSocket support required, but candidate does not declare websocket=true.',
      hard: true,
    });
  }

  if (typeof req.minUptimeSla === 'number' && (specs.uptimeSla ?? 0) < req.minUptimeSla) {
    reasons.push({
      code: EXCLUSION_CODES.PROFILE_CONSTRAINT_FAILED,
      reason: `Uptime SLA (${specs.uptimeSla ?? 0}%) below required minimum (${req.minUptimeSla}%).`,
      hard: true,
    });
  }

  const slaScore = typeof specs.uptimeSla === 'number'
    ? clampNumber((specs.uptimeSla - 95) / 5, 0.1, 1, 0.7)
    : 0.7;
  const coldStartMs = typeof specs.coldStartMs === 'number' && Number.isFinite(specs.coldStartMs)
    ? specs.coldStartMs
    : 150;
  const coldStartScore = clampNumber(1 / (1 + coldStartMs / 500), 0.1, 1, 0.75);
  const qualityScore = clampNumber(slaScore * 0.55 + coldStartScore * 0.45, 0, 1, 0.7);

  return { eligible: reasons.length === 0, hardBlocked: reasons.length > 0, qualityScore, reasons };
}

function evaluateStorageDomain(resource, request) {
  const req = request?.requirements || {};
  const specs = resource.specs || {};
  const reasons = [];

  if (req.storageKind) {
    const kinds = normalizeStringList(
      specs.storageKinds ?? (specs.storageKind ? [specs.storageKind] : []),
      { lowercase: true },
    );
    if (!kinds.includes(String(req.storageKind).trim().toLowerCase())) {
      reasons.push({
        code: EXCLUSION_CODES.STORAGE_KIND_MISMATCH,
        reason: `Storage kind(s) [${kinds.join(', ')}] do not match required "${req.storageKind}".`,
        hard: true,
      });
    }
  }

  if (typeof req.minCapacityGb === 'number' && (specs.availableCapacityGb ?? 0) < req.minCapacityGb) {
    reasons.push({
      code: EXCLUSION_CODES.STORAGE_CAPACITY_INSUFFICIENT,
      reason: `Available storage (${specs.availableCapacityGb ?? 0} GB) below required minimum (${req.minCapacityGb} GB).`,
      hard: true,
    });
  }

  if (
    typeof req.minDurabilityNines === 'number' &&
    (specs.durabilityNines ?? 0) < req.minDurabilityNines
  ) {
    reasons.push({
      code: EXCLUSION_CODES.STORAGE_DURABILITY_INSUFFICIENT,
      reason: `Storage durability (${specs.durabilityNines ?? 0} nines) below required (${req.minDurabilityNines}).`,
      hard: true,
    });
  }

  if (req.requiresEncryptionAtRest === true && specs.encryptionAtRest !== true) {
    reasons.push({
      code: EXCLUSION_CODES.PROFILE_CONSTRAINT_FAILED,
      reason: 'Encryption at rest required, but candidate does not declare encryptionAtRest=true.',
      hard: true,
    });
  }

  if (req.requiresReplication === true && (specs.replicationFactor ?? 1) < 2) {
    reasons.push({
      code: EXCLUSION_CODES.PROFILE_CONSTRAINT_FAILED,
      reason: `Replication required, but candidate replicationFactor is ${specs.replicationFactor ?? 1}.`,
      hard: true,
    });
  }

  const durabilityScore = typeof specs.durabilityNines === 'number'
    ? clampNumber(specs.durabilityNines / 11, 0.2, 1, 0.7)
    : 0.7;
  const replicationScore = typeof specs.replicationFactor === 'number'
    ? clampNumber(specs.replicationFactor / 3, 0.33, 1, 0.66)
    : 0.66;
  const qualityScore = clampNumber(durabilityScore * 0.6 + replicationScore * 0.4, 0, 1, 0.7);

  return { eligible: reasons.length === 0, hardBlocked: reasons.length > 0, qualityScore, reasons };
}

export const BUILTIN_ROUTING_PROFILES = Object.freeze({
  [GRAVITY_DOMAINS.COMPUTE]: Object.freeze({
    id: 'compute.default',
    domain: GRAVITY_DOMAINS.COMPUTE,
    version: '1.0.0',
    description: 'Balanced compute routing prioritizing quota headroom, health, scarcity tier, and cost.',
    weights: Object.freeze({
      health: 0.22,
      quota: 0.24,
      cost: 0.14,
      tier: 0.16,
      quality: 0.10,
      latency: 0.04,
      preference: 0.04,
      spread: 0.06,
    }),
    healthPolicy: Object.freeze({
      allowDegraded: false,
      allowUnknown: true,
      targetLatencyMs: 1500,
    }),
    quotaPolicy: Object.freeze({
      defaultReserveRatio: 0.05,
    }),
    defaultFallback: Object.freeze({
      strategies: Object.freeze([
        FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS,
        FALLBACK_STRATEGIES.DEGRADED_ALLOWED,
      ]),
      maxAttempts: 3,
    }),
    evaluateDomain: evaluateComputeDomain,
  }),

  [GRAVITY_DOMAINS.AI_INFERENCE]: Object.freeze({
    id: 'ai_inference.default',
    domain: GRAVITY_DOMAINS.AI_INFERENCE,
    version: '1.0.0',
    description: 'AI inference routing balancing health, rate-limit/token quotas, cost efficiency, and latency.',
    weights: Object.freeze({
      health: 0.24,
      quota: 0.22,
      cost: 0.20,
      tier: 0.06,
      quality: 0.10,
      latency: 0.10,
      preference: 0.02,
      spread: 0.06,
    }),
    healthPolicy: Object.freeze({
      allowDegraded: false,
      allowUnknown: true,
      targetLatencyMs: 800,
    }),
    quotaPolicy: Object.freeze({
      defaultReserveRatio: 0.05,
    }),
    defaultFallback: Object.freeze({
      strategies: Object.freeze([
        FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS,
        FALLBACK_STRATEGIES.DEGRADED_ALLOWED,
      ]),
      maxAttempts: 3,
    }),
    evaluateDomain: evaluateAiInferenceDomain,
  }),

  [GRAVITY_DOMAINS.INTELLIGENCE]: Object.freeze({
    id: 'intelligence.default',
    domain: GRAVITY_DOMAINS.INTELLIGENCE,
    version: '1.0.0',
    description: 'Intelligence-spec routing prioritizing cognitive/dimensional quality fit alongside health, quota, and cost.',
    weights: Object.freeze({
      health: 0.18,
      quota: 0.16,
      cost: 0.14,
      tier: 0.04,
      quality: 0.34,
      latency: 0.06,
      preference: 0.04,
      spread: 0.04,
    }),
    healthPolicy: Object.freeze({
      allowDegraded: false,
      allowUnknown: true,
      targetLatencyMs: 1200,
    }),
    quotaPolicy: Object.freeze({
      defaultReserveRatio: 0.05,
    }),
    defaultFallback: Object.freeze({
      strategies: Object.freeze([
        FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS,
        FALLBACK_STRATEGIES.DEGRADED_ALLOWED,
      ]),
      maxAttempts: 3,
    }),
    evaluateDomain: evaluateIntelligenceDomain,
  }),

  [GRAVITY_DOMAINS.HOSTING]: Object.freeze({
    id: 'hosting.default',
    domain: GRAVITY_DOMAINS.HOSTING,
    version: '1.0.0',
    description: 'Hosting routing prioritizing reliability, low latency, SLA quality, and cost.',
    weights: Object.freeze({
      health: 0.28,
      quota: 0.14,
      cost: 0.16,
      tier: 0.06,
      quality: 0.12,
      latency: 0.16,
      preference: 0.04,
      spread: 0.04,
    }),
    healthPolicy: Object.freeze({
      allowDegraded: false,
      allowUnknown: true,
      targetLatencyMs: 300,
    }),
    quotaPolicy: Object.freeze({
      defaultReserveRatio: 0.10,
    }),
    defaultFallback: Object.freeze({
      strategies: Object.freeze([
        FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS,
        FALLBACK_STRATEGIES.DEGRADED_ALLOWED,
      ]),
      maxAttempts: 3,
    }),
    evaluateDomain: evaluateHostingDomain,
  }),

  [GRAVITY_DOMAINS.STORAGE]: Object.freeze({
    id: 'storage.default',
    domain: GRAVITY_DOMAINS.STORAGE,
    version: '1.0.0',
    description: 'Storage routing prioritizing durability, health, capacity quota headroom, and cost.',
    weights: Object.freeze({
      health: 0.26,
      quota: 0.20,
      cost: 0.16,
      tier: 0.06,
      quality: 0.22,
      latency: 0.04,
      preference: 0.02,
      spread: 0.04,
    }),
    healthPolicy: Object.freeze({
      allowDegraded: false,
      allowUnknown: true,
      targetLatencyMs: 500,
    }),
    quotaPolicy: Object.freeze({
      defaultReserveRatio: 0.10,
    }),
    defaultFallback: Object.freeze({
      strategies: Object.freeze([
        FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS,
        FALLBACK_STRATEGIES.DEGRADED_ALLOWED,
      ]),
      maxAttempts: 3,
    }),
    evaluateDomain: evaluateStorageDomain,
  }),
});

/**
 * Create an extensible ProfileRegistry preloaded with the 5 canonical domain profiles.
 */
export function createProfileRegistry(initialProfiles = []) {
  /** @type {Map<string, object>} */
  const profiles = new Map();
  /** @type {Map<string, string>} */
  const domainDefaults = new Map();

  for (const [domain, profile] of Object.entries(BUILTIN_ROUTING_PROFILES)) {
    profiles.set(profile.id, profile);
    domainDefaults.set(domain, profile.id);
  }

  function register(profile, { setAsDomainDefault = false } = {}) {
    const check = validateRoutingProfile(profile);
    if (!check.valid) {
      throw new Error(`Invalid RoutingProfile: ${check.errors.join(' ')}`);
    }
    const baseDomainEvaluator = BUILTIN_ROUTING_PROFILES[profile.domain]?.evaluateDomain;
    const stored = Object.freeze({
      version: '1.0.0',
      description: '',
      healthPolicy: {},
      quotaPolicy: {},
      hardExclusions: null,
      defaultFallback: { strategies: [FALLBACK_STRATEGIES.FAIL_CLOSED], maxAttempts: 1 },
      evaluateDomain: baseDomainEvaluator,
      ...profile,
      id: profile.id.trim(),
    });
    profiles.set(stored.id, stored);
    if (setAsDomainDefault) {
      domainDefaults.set(stored.domain, stored.id);
    }
    return stored;
  }

  function extend(baseProfileId, overrides = {}, options = {}) {
    const base = profiles.get(baseProfileId);
    if (!base) {
      throw new Error(`Cannot extend unknown RoutingProfile "${baseProfileId}".`);
    }
    const merged = {
      ...base,
      ...overrides,
      weights: { ...base.weights, ...(overrides.weights || {}) },
      healthPolicy: { ...(base.healthPolicy || {}), ...(overrides.healthPolicy || {}) },
      quotaPolicy: { ...(base.quotaPolicy || {}), ...(overrides.quotaPolicy || {}) },
      defaultFallback: overrides.defaultFallback ?? base.defaultFallback,
      hardExclusions: overrides.hardExclusions ?? base.hardExclusions,
      evaluateDomain: overrides.evaluateDomain ?? base.evaluateDomain,
    };
    return register(merged, options);
  }

  function get(profileId) {
    return profiles.get(profileId) ?? null;
  }

  function getDefaultForDomain(domain) {
    const id = domainDefaults.get(domain);
    return id ? profiles.get(id) ?? null : null;
  }

  function list(domain = null) {
    return Array.from(profiles.values())
      .filter((p) => !domain || p.domain === domain)
      .sort((a, b) => a.domain.localeCompare(b.domain) || a.id.localeCompare(b.id));
  }

  for (const custom of initialProfiles) {
    register(custom);
  }

  return {
    register,
    extend,
    get,
    getDefaultForDomain,
    list,
  };
}
