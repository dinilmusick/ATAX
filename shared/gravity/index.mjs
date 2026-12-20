/**
 * ATAX Gravity Engine — Public Entrypoint (gravity.v1)
 *
 * Standalone, provider-independent routing engine for compute, ai_inference,
 * intelligence, hosting, and storage.
 */

export {
  COST_TIERS,
  COST_TIER_RANK,
  EXCLUSION_CODES,
  FALLBACK_STRATEGIES,
  FALLBACK_STRATEGY_LIST,
  GRAVITY_CONTRACT_VERSION,
  GRAVITY_DOMAINS,
  GRAVITY_DOMAIN_LIST,
  HEALTH_RANK,
  HEALTH_STATES,
  HEALTH_STATE_LIST,
  ROUTING_STATUS,
  SOFT_CONSTRAINTS,
  clampNumber,
  normalizeResourceDescriptor,
  normalizeStringList,
  parseTimestampMs,
  validateExclusionPolicy,
  validateFallbackPolicy,
  validateResourceDescriptor,
  validateRouteRequest,
  validateRoutingProfile,
} from './contract.mjs';

export { createResourceDiscoveryRegistry } from './discovery.mjs';

export {
  createHealthTracker,
  evaluateBaseEligibility,
  evaluateCost,
  evaluateHardExclusions,
  evaluateHealth,
  evaluateQuota,
} from './policies.mjs';

export {
  BUILTIN_ROUTING_PROFILES,
  createProfileRegistry,
} from './profiles.mjs';

export { createGravityEngine } from './engine.mjs';
