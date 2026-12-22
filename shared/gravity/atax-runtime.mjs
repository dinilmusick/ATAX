/**
 * Canonical ATAX Gravity runtime boundary.
 *
 * Domain modules route through this module rather than maintaining their own
 * provider/account selectors. Provider-specific adapters are ResourceSources
 * supplied to createAtaxGravityRuntime().
 */
import {
  createAtaxGravityEngine,
  GRAVITY_CONTRACT_VERSION,
  GRAVITY_DOMAIN_PROFILE_IDS,
  GRAVITY_DOMAINS,
} from '../gravity-policy.mjs';

export { GRAVITY_CONTRACT_VERSION, GRAVITY_DOMAIN_PROFILE_IDS, GRAVITY_DOMAINS };

export const ATAX_GRAVITY_DOMAIN_BINDINGS = Object.freeze({
  ferna_furnace: Object.freeze({ domain: GRAVITY_DOMAINS.COMPUTE, profileId: GRAVITY_DOMAIN_PROFILE_IDS.ferna_furnace }),
  terra_burrow: Object.freeze({ domain: GRAVITY_DOMAINS.HOSTING, profileId: GRAVITY_DOMAIN_PROFILE_IDS.terra_burrow }),
  terra_transient: Object.freeze({ domain: GRAVITY_DOMAINS.COMPUTE, profileId: GRAVITY_DOMAIN_PROFILE_IDS.terra_transient }),
  techne_workflow: Object.freeze({ domain: GRAVITY_DOMAINS.COMPUTE, profileId: GRAVITY_DOMAIN_PROFILE_IDS.techne_workflow }),
  hydra_sync: Object.freeze({ domain: GRAVITY_DOMAINS.COMPUTE, profileId: GRAVITY_DOMAIN_PROFILE_IDS.hydra_sync }),
  neura_inference: Object.freeze({ domain: GRAVITY_DOMAINS.AI_INFERENCE, profileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_inference }),
  neura_intelligence: Object.freeze({ domain: GRAVITY_DOMAINS.INTELLIGENCE, profileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_intelligence }),
  hydra_storage: Object.freeze({ domain: GRAVITY_DOMAINS.STORAGE, profileId: GRAVITY_DOMAIN_PROFILE_IDS.hydra_storage }),
});

function resolveBinding(domain) {
  const key = String(domain || '').trim().toLowerCase();
  const binding = ATAX_GRAVITY_DOMAIN_BINDINGS[key];
  if (!binding) throw new Error(`Unknown ATAX Gravity domain: ${key || '(empty)'}`);
  return binding;
}

function bindRequest(domain, request = {}) {
  const binding = resolveBinding(domain);
  if (request.domain && request.domain !== binding.domain) {
    throw new Error(`Request domain does not match ATAX Gravity domain "${domain}"`);
  }
  if (request.profileId && request.profileId !== binding.profileId) {
    throw new Error(`Request profile does not match ATAX Gravity profile for "${domain}"`);
  }
  return { ...request, domain: binding.domain, profileId: binding.profileId };
}

/**
 * Construct one provider-independent Gravity engine with all ATAX domain
 * profiles. This boundary has no legacy-selector fallback.
 *
 * Production callers must supply real provider/account ResourceSource
 * adapters. Descriptors must use stable non-secret IDs and must never contain
 * credentials or secret-bearing metadata.
 */
export function createAtaxGravityRuntime(options = {}) {
  const engine = createAtaxGravityEngine(options);

  for (const [domain, binding] of Object.entries(ATAX_GRAVITY_DOMAIN_BINDINGS)) {
    if (!engine.profiles.get(binding.profileId)) {
      throw new Error(`Gravity profile "${binding.profileId}" required by "${domain}" is not registered`);
    }
  }

  return Object.freeze({
    engine: 'gravity',
    contractVersion: GRAVITY_CONTRACT_VERSION,
    profiles: engine.profiles,
    discovery: engine.discovery,
    healthTracker: engine.healthTracker,
    route(domain, request = {}, routeOptions = {}) {
      return engine.route(bindRequest(domain, request), routeOptions);
    },
    executeWithFallback(domain, request = {}, executor, executeOptions = {}) {
      return engine.executeWithFallback(bindRequest(domain, request), executor, executeOptions);
    },
  });
}
