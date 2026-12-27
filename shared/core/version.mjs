/**
 * Canonical @atax/shared-core version, platform matrix, module inventory,
 * and deterministic contract digest.
 *
 * Pure zero-dependency ESM: runs identically on Node.js, Cloudflare Workers,
 * browsers, Electron, and embedded JS engines (JSC/Hermes/QuickJS).
 */

export const SHARED_CORE_PACKAGE_NAME = '@atax/shared-core';
export const SHARED_CORE_VERSION = '1.0.0';
export const SHARED_CORE_CONTRACT_VERSION = 'atax-shared-core-v1';
export const SHARED_CORE_MIN_COMPATIBLE_VERSION = '1.0.0';
export const SHARED_CORE_CANONICAL_STATE_AUTHORITY = 'supabase';

export const SHARED_CORE_SUPPORTED_PLATFORMS = Object.freeze([
  'main',
  'android',
  'ios',
  'macos',
  'linux',
]);

export const SHARED_CORE_HEADERS = Object.freeze({
  VERSION: 'x-atax-shared-core-version',
  CONTRACT: 'x-atax-shared-core-contract',
  PLATFORM: 'x-atax-remote-platform',
  CONTRACT_DIGEST: 'x-atax-core-contract-digest',
  CLIENT_VERSION: 'x-atax-client-version',
});

/**
 * Authoritative module ownership & dependency boundary inventory for all 10
 * ATAX internal systems.
 *
 * - portableCorePaths: Pure zero-dependency ESM modules directly reusable by
 *   Main ATAX and JS/TS Remote runtimes, and exported as machine-readable
 *   contract bundles for native Swift/Kotlin Remotes.
 * - controlPlanePaths: Runtime-coupled service modules hosted by Main ATAX
 *   (Cloudflare Worker / Node server) backed by Supabase + ATAX Vault and
 *   consumed by all Remotes via authenticated HTTPS (/api/remote/* and /mcp).
 */
export const SHARED_CORE_MODULE_INVENTORY = Object.freeze({
  gravity: Object.freeze({
    id: 'gravity',
    name: 'Gravity',
    role: 'Unified compute, inference, intelligence, hosting, and storage routing engine',
    runtimeTier: 'portable_core_and_control_plane',
    canonicalStateAuthority: 'supabase',
    portableCorePaths: Object.freeze([
      'shared/gravity/index.mjs',
      'shared/gravity/engine.mjs',
      'shared/gravity/contract.mjs',
      'shared/gravity/policies.mjs',
      'shared/gravity/profiles.mjs',
      'shared/gravity/discovery.mjs',
      'shared/gravity/atax-runtime.mjs',
      'shared/gravity-policy.mjs',
      'shared/gravity-storage-router.mjs',
    ]),
    controlPlanePaths: Object.freeze([
      'tools/atax-mcp/gravity-router.mjs',
      'tools/atax-mcp/gravity-resource-sources.mjs',
      'tools/atax-mcp/gravity-remote-compute-pool.mjs',
    ]),
  }),
  indra: Object.freeze({
    id: 'indra',
    name: 'Indra',
    role: 'Fluid intelligence operation classification, decision/generation routing policy, and Intelligence Spec scoring',
    runtimeTier: 'portable_core_and_control_plane',
    canonicalStateAuthority: 'supabase',
    portableCorePaths: Object.freeze([
      'shared/neura/indra-contract.mjs',
      'shared/neura/intelligence-routing.mjs',
    ]),
    controlPlanePaths: Object.freeze([
      'tools/atax-mcp/indra-service.mjs',
      'tools/atax-mcp/indra-decision-providers.mjs',
    ]),
  }),
  christos: Object.freeze({
    id: 'christos',
    name: 'Christos',
    role: 'Crystallized intelligence: canonical Brain definitions, Working Brain session binding, focal viewport, and semantic domain space',
    runtimeTier: 'portable_core_and_control_plane',
    canonicalStateAuthority: 'supabase',
    portableCorePaths: Object.freeze([
      'shared/brain-definition.mjs',
      'shared/working-brain-session-contract.mjs',
      'shared/working-brain-agent-contract.mjs',
      'shared/semantic-nlp-kernel.mjs',
      'shared/vision-to-system.mjs',
    ]),
    controlPlanePaths: Object.freeze([
      'tools/atax-mcp/brain-store.mjs',
      'tools/atax-mcp/working-brain-session-service.mjs',
      'server/brainStateSync.ts',
      'server/domainSpaceService.ts',
    ]),
  }),
  neura: Object.freeze({
    id: 'neura',
    name: 'Neura',
    role: 'Brain lifecycle/context, Intelligence Specs, model readiness/ranking, and composed Brain+LLM workflow nodes',
    runtimeTier: 'portable_core_and_control_plane',
    canonicalStateAuthority: 'supabase',
    portableCorePaths: Object.freeze([
      'shared/neura/contract.mjs',
      'shared/neura/indra-contract.mjs',
      'shared/neura/intelligence-routing.mjs',
    ]),
    controlPlanePaths: Object.freeze([
      'tools/atax-mcp/neura-workflow-adapters.mjs',
      'tools/atax-mcp/model-readiness.mjs',
      'tools/atax-mcp/inference-tools.mjs',
    ]),
  }),
  techne: Object.freeze({
    id: 'techne',
    name: 'Techne',
    role: 'Capability catalogue, canonical Workflow graph/schema, cycle prevention, admission/decomposition, and execution receipts',
    runtimeTier: 'portable_core_and_control_plane',
    canonicalStateAuthority: 'supabase',
    portableCorePaths: Object.freeze([
      'shared/techne-workflow-contract.mjs',
      'shared/capability-workflow-contract.mjs',
      'shared/capability-workflow-identity-contract.mjs',
      'shared/capability-workflow-migration.mjs',
      'shared/distributed-workflow-contract.mjs',
      'shared/capability-endpoints.mjs',
      'shared/stock-capabilities.mjs',
      'shared/provider-capability-registry.mjs',
      'shared/remote-workflow-protocol.mjs',
      'shared/remote-session-launch-contract.mjs',
      'shared/work-socket-delegation-contract.mjs',
    ]),
    controlPlanePaths: Object.freeze([
      'tools/atax-mcp/capability-workflow-service.mjs',
      'tools/atax-mcp/workflow-entrypoint.mjs',
      'tools/atax-mcp/distributed-workflow-dispatcher.mjs',
      'tools/atax-mcp/remote-workflow-adapter.mjs',
    ]),
  }),
  hydra: Object.freeze({
    id: 'hydra',
    name: 'Hydra',
    role: 'Unified storage / Hydrive placement invariants, multi-lane distribution, and storage-volume contracts',
    runtimeTier: 'portable_core_and_control_plane',
    canonicalStateAuthority: 'supabase',
    portableCorePaths: Object.freeze([
      'shared/elements/hydra/contract.mjs',
      'shared/elements/hydra/workflow-node-adapter.mjs',
      'shared/elements/hydra/inventory-intra-drive-contract.mjs',
      'shared/elements/hydra/multi-lane-contract.mjs',
      'shared/storage-volume-contract.mjs',
      'shared/gravity-storage-router.mjs',
    ]),
    controlPlanePaths: Object.freeze([
      'tools/atax-mcp/elements/hydra-tools.mjs',
      'server/elements/hydra/service.ts',
    ]),
  }),
  terra: Object.freeze({
    id: 'terra',
    name: 'Terra',
    role: 'Burrow runtime/deployment contracts and workflow node adapters',
    runtimeTier: 'portable_core_and_control_plane',
    canonicalStateAuthority: 'supabase',
    portableCorePaths: Object.freeze([
      'shared/elements/terra/contract.mjs',
      'shared/elements/terra/workflow-node-adapter.mjs',
    ]),
    controlPlanePaths: Object.freeze([
      'tools/atax-mcp/elements/terra-tools.mjs',
      'server/elements/terra/service.ts',
    ]),
  }),
  ferna: Object.freeze({
    id: 'ferna',
    name: 'Ferna',
    role: 'Furnace build/compute/script execution contracts and workflow node adapters',
    runtimeTier: 'portable_core_and_control_plane',
    canonicalStateAuthority: 'supabase',
    portableCorePaths: Object.freeze([
      'shared/elements/ferna/contract.mjs',
      'shared/elements/ferna/workflow-node-adapter.mjs',
    ]),
    controlPlanePaths: Object.freeze([
      'tools/atax-mcp/elements/ferna-tools.mjs',
      'server/elements/ferna/service.ts',
    ]),
  }),
  agora: Object.freeze({
    id: 'agora',
    name: 'Agora',
    role: 'Canonical messaging, mention authorization, destructive approval gating, and strict worker/device isolation',
    runtimeTier: 'portable_core_and_control_plane',
    canonicalStateAuthority: 'supabase',
    portableCorePaths: Object.freeze([
      'shared/elements/agora/contract.mjs',
      'shared/mention-authorization-contract.mjs',
      'shared/atax-remote-contracts.mjs',
    ]),
    controlPlanePaths: Object.freeze([
      'tools/atax-mcp/elements/agora-workflow-adapter.mjs',
      'tools/atax-mcp/elements/agora-approval-tools.mjs',
      'tools/atax-mcp/local-worker-routes.mjs',
      'server/elements/agora/destructiveApprovals.ts',
    ]),
  }),
  vault: Object.freeze({
    id: 'vault',
    name: 'ATAX Vault',
    role: 'Sole-provider credential authority, short-lived Vault leases, app env isolation, and device-scoped reference bindings',
    runtimeTier: 'portable_core_and_control_plane',
    canonicalStateAuthority: 'supabase',
    portableCorePaths: Object.freeze([
      'shared/atax-remote-contracts.mjs',
      'shared/core/api-contracts.mjs',
    ]),
    controlPlanePaths: Object.freeze([
      'tools/atax-mcp/vault-credential-broker.mjs',
      'tools/atax-mcp/provider-accounts.mjs',
      'server/credentialVaultService.ts',
      'server/supabaseVault.ts',
    ]),
  }),
});

export const SHARED_CORE_SYSTEM_IDS = Object.freeze(Object.keys(SHARED_CORE_MODULE_INVENTORY));

function fnv1a32Hex(input, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  const str = String(input || '');
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Pure, runtime-agnostic 64-bit contract fingerprint computed from the
 * canonical shared-core version and module inventory.
 */
export function computeSharedCoreContractDigest(extraSeed = '') {
  const payload = JSON.stringify({
    pkg: SHARED_CORE_PACKAGE_NAME,
    version: SHARED_CORE_VERSION,
    contractVersion: SHARED_CORE_CONTRACT_VERSION,
    minCompatibleVersion: SHARED_CORE_MIN_COMPATIBLE_VERSION,
    stateAuthority: SHARED_CORE_CANONICAL_STATE_AUTHORITY,
    systems: SHARED_CORE_SYSTEM_IDS.map((id) => ({
      id,
      portable: SHARED_CORE_MODULE_INVENTORY[id].portableCorePaths,
      controlPlane: SHARED_CORE_MODULE_INVENTORY[id].controlPlanePaths,
    })),
    extraSeed: String(extraSeed || ''),
  });
  const lo = fnv1a32Hex(payload, 0x811c9dc5);
  const hi = fnv1a32Hex(`atax-core:${payload}`, 0x9e3779b1);
  return `sc1_${hi}${lo}`;
}

export const SHARED_CORE_CONTRACT_DIGEST = computeSharedCoreContractDigest();
