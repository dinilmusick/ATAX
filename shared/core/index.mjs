/**
 * @atax/shared-core — Single Canonical Shared-Core Entrypoint
 *
 * Re-exports the one authoritative implementation of every ATAX internal system
 * without duplication or behavioral forks:
 *   - Gravity:  shared/gravity/*, shared/gravity-policy.mjs, shared/gravity-storage-router.mjs
 *   - Indra:    shared/neura/indra-contract.mjs, shared/neura/intelligence-routing.mjs
 *   - Christos: shared/brain-definition.mjs, shared/working-brain-session-contract.mjs,
 *               shared/working-brain-agent-contract.mjs, shared/semantic-nlp-kernel.mjs,
 *               shared/vision-to-system.mjs
 *   - Neura:    shared/neura/contract.mjs, shared/neura/indra-contract.mjs,
 *               shared/neura/intelligence-routing.mjs
 *   - Techne:   shared/techne-workflow-contract.mjs, shared/capability-workflow-contract.mjs,
 *               shared/capability-workflow-identity-contract.mjs, shared/distributed-workflow-contract.mjs,
 *               shared/capability-endpoints.mjs, shared/stock-capabilities.mjs,
 *               shared/provider-capability-registry.mjs, shared/remote-workflow-protocol.mjs,
 *               shared/remote-session-launch-contract.mjs, shared/work-socket-delegation-contract.mjs
 *   - Hydra:    shared/elements/hydra/contract.mjs, workflow-node-adapter, inventory-intra-drive,
 *               multi-lane, shared/storage-volume-contract.mjs
 *   - Terra:    shared/elements/terra/contract.mjs, workflow-node-adapter
 *   - Ferna:    shared/elements/ferna/contract.mjs, workflow-node-adapter
 *   - Agora:    shared/elements/agora/contract.mjs, shared/mention-authorization-contract.mjs,
 *               shared/atax-remote-contracts.mjs
 *   - Vault:    shared/atax-remote-contracts.mjs (bindings/env isolation) + shared/core/api-contracts.mjs
 */

import * as gravityEngine from '../gravity/index.mjs';
import * as gravityRuntime from '../gravity/atax-runtime.mjs';
import * as gravityPolicy from '../gravity-policy.mjs';
import * as gravityStorage from '../gravity-storage-router.mjs';

import * as indraContract from '../neura/indra-contract.mjs';
import * as intelligenceRouting from '../neura/intelligence-routing.mjs';
import * as neuraContract from '../neura/contract.mjs';

import * as brainDefinition from '../brain-definition.mjs';
import * as workingBrainSession from '../working-brain-session-contract.mjs';
import * as workingBrainAgent from '../working-brain-agent-contract.mjs';
import * as semanticNlpKernel from '../semantic-nlp-kernel.mjs';
import * as visionToSystem from '../vision-to-system.mjs';

import * as techneWorkflow from '../techne-workflow-contract.mjs';
import * as capabilityWorkflow from '../capability-workflow-contract.mjs';
import * as capabilityWorkflowIdentity from '../capability-workflow-identity-contract.mjs';
import * as distributedWorkflow from '../distributed-workflow-contract.mjs';
import * as capabilityEndpoints from '../capability-endpoints.mjs';
import * as stockCapabilities from '../stock-capabilities.mjs';
import * as providerCapabilityRegistry from '../provider-capability-registry.mjs';
import * as remoteWorkflowProtocol from '../remote-workflow-protocol.mjs';
import * as remoteSessionLaunch from '../remote-session-launch-contract.mjs';
import * as workSocketDelegation from '../work-socket-delegation-contract.mjs';

import * as hydraContract from '../elements/hydra/contract.mjs';
import * as hydraWorkflowAdapter from '../elements/hydra/workflow-node-adapter.mjs';
import * as hydraInventoryIntraDrive from '../elements/hydra/inventory-intra-drive-contract.mjs';
import * as hydraMultiLane from '../elements/hydra/multi-lane-contract.mjs';
import * as storageVolumeContract from '../storage-volume-contract.mjs';

import * as terraContract from '../elements/terra/contract.mjs';
import * as terraWorkflowAdapter from '../elements/terra/workflow-node-adapter.mjs';

import * as fernaContract from '../elements/ferna/contract.mjs';
import * as fernaWorkflowAdapter from '../elements/ferna/workflow-node-adapter.mjs';

import * as agoraContract from '../elements/agora/contract.mjs';
import * as mentionAuthorization from '../mention-authorization-contract.mjs';
import * as remoteContracts from '../atax-remote-contracts.mjs';
import * as moduleRegistry from '../atax-module-registry.mjs';

import {
  assertCanonicalDurableStateBoundary,
  buildSharedCoreManifest,
  SHARED_CORE_API_ENDPOINTS,
  validateAgoraWorkerAccess,
  validateVaultBrokerRequest,
  VAULT_ALIAS_RE,
  VAULT_PROVIDER_ID_RE,
  VAULT_SOLE_PROVIDER_CONTRACT,
} from './api-contracts.mjs';

export * from './version.mjs';
export * from './errors.mjs';
export * from './receipts.mjs';
export * from './compatibility.mjs';
export * from './local-mcp-contract.mjs';
export * from './api-contracts.mjs';

export const gravity = Object.freeze({
  ...gravityEngine,
  ...gravityRuntime,
  ...gravityPolicy,
  ...gravityStorage,
});

export const indra = Object.freeze({
  ...indraContract,
  ...intelligenceRouting,
});

export const christos = Object.freeze({
  ...brainDefinition,
  ...workingBrainSession,
  ...workingBrainAgent,
  ...semanticNlpKernel,
  ...visionToSystem,
});

export const neura = Object.freeze({
  ...neuraContract,
  ...indraContract,
  ...intelligenceRouting,
});

export const techne = Object.freeze({
  ...techneWorkflow,
  ...capabilityWorkflow,
  ...capabilityWorkflowIdentity,
  ...distributedWorkflow,
  ...capabilityEndpoints,
  ...stockCapabilities,
  ...providerCapabilityRegistry,
  ...remoteWorkflowProtocol,
  ...remoteSessionLaunch,
  ...workSocketDelegation,
  ...moduleRegistry,
});

export const hydra = Object.freeze({
  ...hydraContract,
  ...hydraWorkflowAdapter,
  ...hydraInventoryIntraDrive,
  ...hydraMultiLane,
  ...storageVolumeContract,
});

export const terra = Object.freeze({
  ...terraContract,
  ...terraWorkflowAdapter,
});

export const ferna = Object.freeze({
  ...fernaContract,
  ...fernaWorkflowAdapter,
});

export const agora = Object.freeze({
  ...agoraContract,
  ...mentionAuthorization,
  validateAgoraWorkerAccess,
  REMOTE_MESSAGE_CONTENT_FORMATS: remoteContracts.REMOTE_MESSAGE_CONTENT_FORMATS,
  normalizeMessageContentFormat: remoteContracts.normalizeMessageContentFormat,
  validateMessageContentFormat: remoteContracts.validateMessageContentFormat,
});

export const vault = Object.freeze({
  VAULT_SOLE_PROVIDER_CONTRACT,
  VAULT_PROVIDER_ID_RE,
  VAULT_ALIAS_RE,
  VAULT_BINDINGS_ENV_KEY: remoteContracts.VAULT_BINDINGS_ENV_KEY,
  FORBIDDEN_APP_ENV_EXACT: remoteContracts.FORBIDDEN_APP_ENV_EXACT,
  FORBIDDEN_APP_ENV_PREFIXES: remoteContracts.FORBIDDEN_APP_ENV_PREFIXES,
  validateVaultBindings: remoteContracts.validateVaultBindings,
  extractVaultBindingsFromAppRow: remoteContracts.extractVaultBindingsFromAppRow,
  stripInternalAppEnvKeys: remoteContracts.stripInternalAppEnvKeys,
  isForbiddenAppEnvKey: remoteContracts.isForbiddenAppEnvKey,
  buildIsolatedAppEnv: remoteContracts.buildIsolatedAppEnv,
  validateVaultBrokerRequest,
});

export const ATAX_SHARED_CORE_SYSTEMS = Object.freeze({
  gravity,
  indra,
  christos,
  neura,
  techne,
  hydra,
  terra,
  ferna,
  agora,
  vault,
});

export default Object.freeze({
  buildSharedCoreManifest,
  assertCanonicalDurableStateBoundary,
  SHARED_CORE_API_ENDPOINTS,
  systems: ATAX_SHARED_CORE_SYSTEMS,
});
