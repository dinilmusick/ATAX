/**
 * ATAX Gravity Engine — Stable Routing Contract (gravity.v1)
 *
 * Standalone, provider-independent routing contract across five resource domains:
 *   - compute
 *   - ai_inference
 *   - intelligence
 *   - hosting
 *   - storage
 *
 * Zero vendor lock-in: resources are described purely by normalized capabilities,
 * quotas, cost models, health snapshots, tags, and policy boundaries.
 */

export const GRAVITY_CONTRACT_VERSION = 'gravity.v1';

export const GRAVITY_DOMAINS = Object.freeze({
  COMPUTE: 'compute',
  AI_INFERENCE: 'ai_inference',
  INTELLIGENCE: 'intelligence',
  HOSTING: 'hosting',
  STORAGE: 'storage',
});

export const GRAVITY_DOMAIN_LIST = Object.freeze(Object.values(GRAVITY_DOMAINS));

export const HEALTH_STATES = Object.freeze({
  HEALTHY: 'healthy',
  DEGRADED: 'degraded',
  RATE_LIMITED: 'rate_limited',
  CIRCUIT_OPEN: 'circuit_open',
  UNHEALTHY: 'unhealthy',
  UNKNOWN: 'unknown',
});

export const HEALTH_STATE_LIST = Object.freeze(Object.values(HEALTH_STATES));

export const HEALTH_RANK = Object.freeze({
  [HEALTH_STATES.HEALTHY]: 0,
  [HEALTH_STATES.DEGRADED]: 1,
  [HEALTH_STATES.UNKNOWN]: 2,
  [HEALTH_STATES.RATE_LIMITED]: 3,
  [HEALTH_STATES.CIRCUIT_OPEN]: 4,
  [HEALTH_STATES.UNHEALTHY]: 5,
});

export const COST_TIERS = Object.freeze({
  FREE: 'free',
  INCLUDED: 'included',
  LOW: 'low',
  STANDARD: 'standard',
  PREMIUM: 'premium',
  SCARCE: 'scarce',
});

export const COST_TIER_RANK = Object.freeze({
  [COST_TIERS.FREE]: 0,
  [COST_TIERS.INCLUDED]: 1,
  [COST_TIERS.LOW]: 2,
  [COST_TIERS.STANDARD]: 3,
  [COST_TIERS.PREMIUM]: 4,
  [COST_TIERS.SCARCE]: 5,
});

export const FALLBACK_STRATEGIES = Object.freeze({
  FAIL_CLOSED: 'fail_closed',
  ORDERED_RANKED: 'ordered_ranked',
  DEGRADED_ALLOWED: 'degraded_allowed',
  RELAX_SOFT_CONSTRAINTS: 'relax_soft_constraints',
  CROSS_TIER: 'cross_tier',
});

export const FALLBACK_STRATEGY_LIST = Object.freeze(Object.values(FALLBACK_STRATEGIES));

export const ROUTING_STATUS = Object.freeze({
  ROUTED: 'routed',
  FALLBACK_ROUTED: 'fallback_routed',
  NO_ELIGIBLE_RESOURCE: 'no_eligible_resource',
  INVALID_REQUEST: 'invalid_request',
});

export const EXCLUSION_CODES = Object.freeze({
  INVALID_RESOURCE: 'INVALID_RESOURCE',
  DOMAIN_MISMATCH: 'DOMAIN_MISMATCH',
  RESOURCE_DISABLED: 'RESOURCE_DISABLED',
  HARD_EXCLUDED_ID: 'HARD_EXCLUDED_ID',
  HARD_EXCLUDED_PROVIDER: 'HARD_EXCLUDED_PROVIDER',
  HARD_EXCLUDED_ACCOUNT: 'HARD_EXCLUDED_ACCOUNT',
  HARD_EXCLUDED_REGION: 'HARD_EXCLUDED_REGION',
  HARD_EXCLUDED_TAG: 'HARD_EXCLUDED_TAG',
  HARD_EXCLUDED_CAPABILITY: 'HARD_EXCLUDED_CAPABILITY',
  HARD_EXCLUDED_TIER: 'HARD_EXCLUDED_TIER',
  HARD_EXCLUSION_RULE: 'HARD_EXCLUSION_RULE',
  PROVIDER_NOT_ALLOWED: 'PROVIDER_NOT_ALLOWED',
  ACCOUNT_NOT_ALLOWED: 'ACCOUNT_NOT_ALLOWED',
  REGION_NOT_ALLOWED: 'REGION_NOT_ALLOWED',
  DATA_RESIDENCY_VIOLATION: 'DATA_RESIDENCY_VIOLATION',
  PRIVACY_BOUNDARY_VIOLATION: 'PRIVACY_BOUNDARY_VIOLATION',
  PINNED_TARGET_MISMATCH: 'PINNED_TARGET_MISMATCH',
  TIER_NOT_ALLOWED: 'TIER_NOT_ALLOWED',
  CAPABILITY_MISSING: 'CAPABILITY_MISSING',
  PLATFORM_MISMATCH: 'PLATFORM_MISMATCH',
  ARCH_MISMATCH: 'ARCH_MISMATCH',
  RUNTIME_MISMATCH: 'RUNTIME_MISMATCH',
  COMPUTE_SPEC_INSUFFICIENT: 'COMPUTE_SPEC_INSUFFICIENT',
  CONTEXT_WINDOW_INSUFFICIENT: 'CONTEXT_WINDOW_INSUFFICIENT',
  MODALITY_UNSUPPORTED: 'MODALITY_UNSUPPORTED',
  INTELLIGENCE_BELOW_MINIMUM: 'INTELLIGENCE_BELOW_MINIMUM',
  INTELLIGENCE_DIMENSION_FAILED: 'INTELLIGENCE_DIMENSION_FAILED',
  STORAGE_KIND_MISMATCH: 'STORAGE_KIND_MISMATCH',
  STORAGE_CAPACITY_INSUFFICIENT: 'STORAGE_CAPACITY_INSUFFICIENT',
  STORAGE_DURABILITY_INSUFFICIENT: 'STORAGE_DURABILITY_INSUFFICIENT',
  HOSTING_FEATURE_MISSING: 'HOSTING_FEATURE_MISSING',
  HEALTH_UNHEALTHY: 'HEALTH_UNHEALTHY',
  HEALTH_CIRCUIT_OPEN: 'HEALTH_CIRCUIT_OPEN',
  HEALTH_RATE_LIMITED: 'HEALTH_RATE_LIMITED',
  HEALTH_DEGRADED_BLOCKED: 'HEALTH_DEGRADED_BLOCKED',
  HEALTH_UNKNOWN_BLOCKED: 'HEALTH_UNKNOWN_BLOCKED',
  HEALTH_STALE: 'HEALTH_STALE',
  HEALTH_ERROR_RATE_EXCEEDED: 'HEALTH_ERROR_RATE_EXCEEDED',
  QUOTA_EXHAUSTED: 'QUOTA_EXHAUSTED',
  QUOTA_INSUFFICIENT_HEADROOM: 'QUOTA_INSUFFICIENT_HEADROOM',
  QUOTA_STALE_BLOCKED: 'QUOTA_STALE_BLOCKED',
  CONCURRENCY_EXHAUSTED: 'CONCURRENCY_EXHAUSTED',
  COST_BUDGET_EXCEEDED: 'COST_BUDGET_EXCEEDED',
  FREE_TIER_REQUIRED: 'FREE_TIER_REQUIRED',
  LATENCY_SLA_EXCEEDED: 'LATENCY_SLA_EXCEEDED',
  PROFILE_CONSTRAINT_FAILED: 'PROFILE_CONSTRAINT_FAILED',
});

export const SOFT_CONSTRAINTS = Object.freeze({
  PREFERRED_REGIONS: 'preferred_regions',
  PREFERRED_TAGS: 'preferred_tags',
  PREFERRED_PROVIDERS: 'preferred_providers',
  QUOTA_RESERVE_RATIO: 'quota_reserve_ratio',
  MAX_LATENCY_MS: 'max_latency_ms',
});

/**
 * Clamp a numeric value to [min, max], returning fallback if non-finite.
 */
export function clampNumber(value, min, max, fallback = min) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Normalize an array of non-empty trimmed strings (preserving uniqueness).
 */
export function normalizeStringList(values, { lowercase = false } = {}) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const normalized = lowercase ? trimmed.toLowerCase() : trimmed;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

/**
 * Parse an ISO-8601 timestamp or epoch ms into finite epoch ms, or null.
 */
export function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Validate a provider-independent ResourceDescriptor.
 * Ensures no secret fields are accepted and required identity/domain fields exist.
 */
export function validateResourceDescriptor(resource) {
  const errors = [];
  if (!resource || typeof resource !== 'object' || Array.isArray(resource)) {
    return { valid: false, errors: ['Resource must be a non-null object.'] };
  }

  if (typeof resource.id !== 'string' || !resource.id.trim()) {
    errors.push('Resource requires a non-empty string id.');
  }
  if (!GRAVITY_DOMAIN_LIST.includes(resource.domain)) {
    errors.push(`Resource domain must be one of: ${GRAVITY_DOMAIN_LIST.join(', ')}.`);
  }
  if (typeof resource.provider !== 'string' || !resource.provider.trim()) {
    errors.push('Resource requires a non-empty string provider identifier.');
  }

  if (resource.health !== undefined && resource.health !== null) {
    if (typeof resource.health !== 'object' || Array.isArray(resource.health)) {
      errors.push('Resource health must be an object when provided.');
    } else if (
      resource.health.state !== undefined &&
      !HEALTH_STATE_LIST.includes(resource.health.state)
    ) {
      errors.push(`Resource health.state must be one of: ${HEALTH_STATE_LIST.join(', ')}.`);
    }
  }

  if (resource.cost !== undefined && resource.cost !== null) {
    if (typeof resource.cost !== 'object' || Array.isArray(resource.cost)) {
      errors.push('Resource cost must be an object when provided.');
    } else if (
      resource.cost.tier !== undefined &&
      !(resource.cost.tier in COST_TIER_RANK)
    ) {
      errors.push(`Resource cost.tier must be one of: ${Object.keys(COST_TIER_RANK).join(', ')}.`);
    }
  }

  if (resource.quotas !== undefined && resource.quotas !== null) {
    if (typeof resource.quotas !== 'object' || Array.isArray(resource.quotas)) {
      errors.push('Resource quotas must be an object when provided.');
    }
  }

  // Secret hygiene guard: reject raw credential fields on descriptors
  const forbiddenSecretKeys = ['apiKey', 'api_key', 'secret', 'password', 'token', 'accessToken', 'privateKey'];
  for (const key of forbiddenSecretKeys) {
    if (key in resource && resource[key] !== undefined && resource[key] !== null) {
      errors.push(`Resource descriptor must not contain raw secret field "${key}".`);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validate a HardExclusionPolicy.
 */
export function validateExclusionPolicy(policy) {
  const errors = [];
  if (policy === undefined || policy === null) {
    return { valid: true, errors: [] };
  }
  if (typeof policy !== 'object' || Array.isArray(policy)) {
    return { valid: false, errors: ['HardExclusionPolicy must be an object.'] };
  }

  const listFields = [
    'excludedResourceIds',
    'excludedProviders',
    'excludedAccounts',
    'excludedRegions',
    'excludedTags',
    'excludedCapabilities',
    'excludedTiers',
    'allowedProviders',
    'allowedAccounts',
    'allowedRegions',
    'allowedTiers',
    'requiredDataResidency',
    'forbiddenPrivacyBoundaries',
  ];
  for (const field of listFields) {
    if (policy[field] !== undefined && !Array.isArray(policy[field])) {
      errors.push(`HardExclusionPolicy.${field} must be an array when provided.`);
    }
  }

  if (policy.rules !== undefined) {
    if (!Array.isArray(policy.rules)) {
      errors.push('HardExclusionPolicy.rules must be an array when provided.');
    } else {
      for (let i = 0; i < policy.rules.length; i += 1) {
        const rule = policy.rules[i];
        if (!rule || typeof rule !== 'object') {
          errors.push(`HardExclusionPolicy.rules[${i}] must be an object.`);
          continue;
        }
        if (typeof rule.id !== 'string' || !rule.id.trim()) {
          errors.push(`HardExclusionPolicy.rules[${i}].id must be a non-empty string.`);
        }
        const hasPredicate = typeof rule.predicate === 'function';
        const hasMatcher =
          typeof rule.field === 'string' &&
          typeof rule.op === 'string';
        if (!hasPredicate && !hasMatcher) {
          errors.push(`HardExclusionPolicy.rules[${i}] must define either predicate() or { field, op, value }.`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validate a FallbackPolicy.
 */
export function validateFallbackPolicy(policy) {
  const errors = [];
  if (policy === undefined || policy === null) {
    return { valid: true, errors: [] };
  }
  if (typeof policy !== 'object' || Array.isArray(policy)) {
    return { valid: false, errors: ['FallbackPolicy must be an object.'] };
  }

  if (policy.strategy !== undefined && !FALLBACK_STRATEGY_LIST.includes(policy.strategy)) {
    errors.push(`FallbackPolicy.strategy must be one of: ${FALLBACK_STRATEGY_LIST.join(', ')}.`);
  }
  if (policy.strategies !== undefined) {
    if (!Array.isArray(policy.strategies)) {
      errors.push('FallbackPolicy.strategies must be an array of fallback strategies.');
    } else {
      for (const s of policy.strategies) {
        if (!FALLBACK_STRATEGY_LIST.includes(s)) {
          errors.push(`Unknown fallback strategy "${s}".`);
        }
      }
    }
  }
  if (
    policy.maxAttempts !== undefined &&
    (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1 || policy.maxAttempts > 50)
  ) {
    errors.push('FallbackPolicy.maxAttempts must be an integer between 1 and 50.');
  }
  if (
    policy.maxFallbacks !== undefined &&
    (!Number.isInteger(policy.maxFallbacks) || policy.maxFallbacks < 0 || policy.maxFallbacks > 50)
  ) {
    errors.push('FallbackPolicy.maxFallbacks must be an integer between 0 and 50.');
  }
  if (policy.bypassHardExclusions === true) {
    errors.push('FallbackPolicy cannot set bypassHardExclusions=true; hard exclusions are inviolable.');
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validate a RouteRequest against the gravity.v1 contract.
 */
export function validateRouteRequest(request) {
  const errors = [];
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return { valid: false, errors: ['RouteRequest must be a non-null object.'] };
  }

  if (!GRAVITY_DOMAIN_LIST.includes(request.domain)) {
    errors.push(`RouteRequest.domain must be one of: ${GRAVITY_DOMAIN_LIST.join(', ')}.`);
  }

  if (request.profileId !== undefined && (typeof request.profileId !== 'string' || !request.profileId.trim())) {
    errors.push('RouteRequest.profileId must be a non-empty string when provided.');
  }

  if (request.candidates !== undefined && !Array.isArray(request.candidates)) {
    errors.push('RouteRequest.candidates must be an array when provided.');
  }

  if (request.budget !== undefined && request.budget !== null) {
    if (typeof request.budget !== 'object' || Array.isArray(request.budget)) {
      errors.push('RouteRequest.budget must be an object when provided.');
    } else if (
      request.budget.maxEstimatedCost !== undefined &&
      (typeof request.budget.maxEstimatedCost !== 'number' ||
        !Number.isFinite(request.budget.maxEstimatedCost) ||
        request.budget.maxEstimatedCost < 0)
    ) {
      errors.push('RouteRequest.budget.maxEstimatedCost must be a non-negative finite number.');
    }
  }

  if (request.exclusions !== undefined) {
    const exCheck = validateExclusionPolicy(request.exclusions);
    if (!exCheck.valid) errors.push(...exCheck.errors);
  }

  if (request.fallback !== undefined) {
    const fbCheck = validateFallbackPolicy(request.fallback);
    if (!fbCheck.valid) errors.push(...fbCheck.errors);
  }

  if (request.pin !== undefined && request.pin !== null) {
    if (typeof request.pin !== 'object' || Array.isArray(request.pin)) {
      errors.push('RouteRequest.pin must be an object when provided.');
    } else if (!request.pin.resourceId && !request.pin.provider && !request.pin.account) {
      errors.push('RouteRequest.pin must specify at least one of resourceId, provider, or account.');
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validate a RoutingProfile definition.
 */
export function validateRoutingProfile(profile) {
  const errors = [];
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    return { valid: false, errors: ['RoutingProfile must be a non-null object.'] };
  }
  if (typeof profile.id !== 'string' || !profile.id.trim()) {
    errors.push('RoutingProfile.id must be a non-empty string.');
  }
  if (!GRAVITY_DOMAIN_LIST.includes(profile.domain)) {
    errors.push(`RoutingProfile.domain must be one of: ${GRAVITY_DOMAIN_LIST.join(', ')}.`);
  }
  if (!profile.weights || typeof profile.weights !== 'object' || Array.isArray(profile.weights)) {
    errors.push('RoutingProfile.weights must be an object.');
  } else {
    let total = 0;
    for (const [k, v] of Object.entries(profile.weights)) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        errors.push(`RoutingProfile.weights.${k} must be a non-negative finite number.`);
      } else {
        total += v;
      }
    }
    if (total <= 0) {
      errors.push('RoutingProfile.weights must sum to a positive number.');
    }
  }

  if (profile.hardExclusions !== undefined) {
    const exCheck = validateExclusionPolicy(profile.hardExclusions);
    if (!exCheck.valid) errors.push(...exCheck.errors);
  }
  if (profile.defaultFallback !== undefined) {
    const fbCheck = validateFallbackPolicy(profile.defaultFallback);
    if (!fbCheck.valid) errors.push(...fbCheck.errors);
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Normalize a valid ResourceDescriptor into a canonical read-only shape.
 */
export function normalizeResourceDescriptor(raw) {
  return {
    id: raw.id.trim(),
    domain: raw.domain,
    provider: raw.provider.trim().toLowerCase(),
    account: typeof raw.account === 'string' && raw.account.trim() ? raw.account.trim() : null,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : raw.id.trim(),
    enabled: raw.enabled !== false,
    region: typeof raw.region === 'string' && raw.region.trim() ? raw.region.trim().toLowerCase() : null,
    regions: normalizeStringList(
      raw.regions ?? (raw.region ? [raw.region] : []),
      { lowercase: true },
    ),
    dataResidency: normalizeStringList(raw.dataResidency ?? [], { lowercase: true }),
    privacyBoundary: typeof raw.privacyBoundary === 'string' && raw.privacyBoundary.trim()
      ? raw.privacyBoundary.trim().toLowerCase()
      : 'standard',
    capabilities: normalizeStringList(raw.capabilities ?? [], { lowercase: true }),
    tags: normalizeStringList(raw.tags ?? [], { lowercase: true }),
    tier: raw.tier && raw.tier in COST_TIER_RANK
      ? raw.tier
      : (raw.cost?.tier && raw.cost.tier in COST_TIER_RANK ? raw.cost.tier : COST_TIERS.STANDARD),
    priority: typeof raw.priority === 'number' && Number.isFinite(raw.priority) ? raw.priority : 0,
    ...(typeof raw.preference === 'number' && Number.isFinite(raw.preference) ? { preference: raw.preference } : {}),
    specs: raw.specs && typeof raw.specs === 'object' ? raw.specs : {},
    health: raw.health && typeof raw.health === 'object' ? raw.health : { state: HEALTH_STATES.UNKNOWN },
    quotas: raw.quotas && typeof raw.quotas === 'object' ? raw.quotas : {},
    cost: raw.cost && typeof raw.cost === 'object' ? raw.cost : {},
    load: raw.load && typeof raw.load === 'object' ? raw.load : {},
    metadata: raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {},
    discoveredAt: parseTimestampMs(raw.discoveredAt),
    sourceId: typeof raw.sourceId === 'string' ? raw.sourceId : null,
  };
}
