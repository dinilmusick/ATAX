/**
 * Canonical Cross-Platform Shared-Core Parity Harness & Golden Vectors.
 *
 * Consumed by:
 *   1. Main ATAX CI (shared/core/shared-core-parity.test.mjs)
 *   2. Linux Remote CI (direct ESM import or CLI)
 *   3. Android, iOS, and macOS Remote CI (machine-readable golden JSON vectors
 *      exported via `buildParityVectorBundle()` / `scripts/build-shared-core-release.mjs`)
 *
 * Covers all required parity domains:
 *   - Gravity routing parity (compute, inference, storage)
 *   - Indra intelligence-routing parity (classification, class isolation, Intelligence Spec)
 *   - Christos brain/intelligence parity (Brain definitions, Working Brain binding)
 *   - Neura brain and model readiness parity
 *   - Techne workflow schema, cycle prevention, and execution contract parity
 *   - Capability registry parity
 *   - Vault authorization and credential isolation
 *   - Agora authorization and worker isolation
 *   - Compatibility negotiation, local MCP auth/audit, and offline unavailability
 */

import {
  agora,
  assertCanonicalDurableStateBoundary,
  buildOfflineUnavailabilityReport,
  buildSharedCoreManifest,
  christos,
  createSharedCoreReceipt,
  evaluateLocalMcpToolAccess,
  evaluateSharedCoreCompatibility,
  gravity,
  hydra,
  indra,
  neura,
  SHARED_CORE_CONTRACT_DIGEST,
  SHARED_CORE_CONTRACT_VERSION,
  SHARED_CORE_ERROR_CODES,
  SHARED_CORE_VERSION,
  techne,
  validateSharedCoreReceipt,
  vault,
} from './index.mjs';

export const PARITY_SUITE_VERSION = 'atax-parity-suite-v1';

export async function runGravityRoutingParityVector() {
  const engine = gravity.createAtaxGravityEngine();
  const candidatesA = [
    {
      id: 'res_cloud_b',
      provider: 'daytona',
      domain: 'compute',
      account: 'ACCT_B',
      health: { state: 'healthy' },
      quotas: { minutes: { remaining: 500, limit: 1000, unit: 'minutes' } },
      cost: { tier: 'free', freeTierRemaining: 500 },
      specs: { platform: 'linux', arch: 'x64', scarcityTier: 'tier_2_sandbox', memoryMb: 4096 },
    },
    {
      id: 'res_cloud_a',
      provider: 'e2b',
      domain: 'compute',
      account: 'ACCT_A',
      health: { state: 'healthy' },
      quotas: { minutes: { remaining: 900, limit: 1000, unit: 'minutes' } },
      cost: { tier: 'free', freeTierRemaining: 900 },
      specs: { platform: 'linux', arch: 'x64', scarcityTier: 'tier_2_sandbox', memoryMb: 4096 },
    },
    {
      id: 'res_exhausted',
      provider: 'modal',
      domain: 'compute',
      account: 'ACCT_C',
      health: { state: 'healthy' },
      quotas: { minutes: { remaining: 0, limit: 1000, unit: 'minutes' } },
      cost: { tier: 'free', freeTierRemaining: 0 },
      specs: { platform: 'linux', arch: 'x64', scarcityTier: 'tier_2_sandbox', memoryMb: 4096 },
    },
  ];
  const candidatesReversed = [...candidatesA].reverse();

  const req = {
    domain: 'compute',
    profileId: gravity.GRAVITY_DOMAIN_PROFILE_IDS.ferna_furnace,
    requirements: { platform: 'linux', arch: 'x64' },
  };
  const decisionA = await engine.route({ ...req, candidates: candidatesA });
  const decisionB = await engine.route({ ...req, candidates: candidatesReversed });

  const storageDecision = gravity.routeStoragePlacement({
    role: 'mirror',
    asset: { assetId: 'asset-1', logicalPath: 'docs/spec.md', sizeBytes: 4096, classificationCategory: 'bucket' },
    primaryShard: { shardId: 'p-r2', role: 'primary', category: 'bucket', provider: 'cloudflare_r2', enabled: true, writable: true, healthStatus: 'healthy' },
    mirrorShards: [
      { shardId: 'm-r2-overlap', role: 'mirror', category: 'bucket', provider: 'cloudflare_r2', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'verified', quotaAvailableBytes: 100_000_000 },
      { shardId: 'm-b2-ok', role: 'mirror', category: 'bucket', provider: 'backblaze_b2', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'verified', quotaAvailableBytes: 100_000_000 },
      { shardId: 'm-ci-forbidden', role: 'mirror', category: 'bucket', provider: 'github_actions', enabled: true, writable: true, healthStatus: 'healthy', capacityStatus: 'verified', quotaAvailableBytes: 100_000_000 },
    ],
  });

  const passed =
    decisionA.selected?.resource?.id === 'res_cloud_a' &&
    decisionB.selected?.resource?.id === decisionA.selected?.resource?.id &&
    (decisionA.excludedCandidates || []).some((e) => e.resource?.id === 'res_exhausted') &&
    storageDecision.selectedShard?.shardId === 'm-b2-ok' &&
    storageDecision.ineligibleShards.some((s) => s.shardId === 'm-r2-overlap' && s.reason === 'H1_PROVIDER_FAMILY_OVERLAP') &&
    storageDecision.ineligibleShards.some((s) => s.shardId === 'm-ci-forbidden' && s.reason === 'EXCLUDED_NON_STORAGE_PROVIDER');

  return {
    id: 'gravity_routing_parity',
    domain: 'gravity',
    passed,
    expected: {
      selectedComputeId: 'res_cloud_a',
      orderIndependent: true,
      selectedStorageMirrorId: 'm-b2-ok',
    },
    actual: {
      selectedComputeId: decisionA.selected?.resource?.id || null,
      orderIndependent: decisionA.selected?.resource?.id === decisionB.selected?.resource?.id,
      selectedStorageMirrorId: storageDecision.selectedShard?.shardId || null,
    },
  };
}

export function runIndraRoutingParityVector() {
  const decisionPlan = indra.createIndraRoutingPlan({
    operation: 'workflow_compose',
    intention: 'Compose verification workflow',
  });
  const generationPlan = indra.createIndraRoutingPlan({
    operation: 'code_generate',
    intention: 'Generate Kotlin adapter',
    intelligenceSpec: { minimumScore: 70 },
  });
  let unknownRejected = false;
  try {
    indra.createIndraRoutingPlan({ operation: 'nonexistent_op_xyz' });
  } catch {
    unknownRejected = true;
  }

  const ranked = indra.rankIntelligenceCandidates(
    {
      minimum: 80,
      dimensions: { reasoning: 75 },
      requiredCapabilities: ['tools'],
    },
    [
      {
        candidateId: 'model-weak',
        profile: { intelligence_score: 55, dimensions: { reasoning: 50, planning: 50, tool_use: 50 }, capabilities: ['json'] },
        health: 'healthy',
        quotaRemaining: 100,
      },
      {
        candidateId: 'model-strong',
        profile: { intelligence_score: 92, dimensions: { reasoning: 90, planning: 88, tool_use: 91 }, capabilities: ['json', 'tools'] },
        health: 'healthy',
        quotaRemaining: 100,
      },
    ],
  );

  const topEligible = Array.isArray(ranked) ? ranked.find((entry) => entry.suitability?.eligible && entry.readinessEligible) : null;
  const topCandidateId = topEligible?.candidateId || null;
  const passed =
    decisionPlan.operationClass === 'decision' &&
    decisionPlan.gravityProfileId === 'neura.indra.decision.v1' &&
    generationPlan.operationClass === 'generation' &&
    generationPlan.gravityProfileId === 'neura.indra.generation.v1' &&
    unknownRejected &&
    topCandidateId === 'model-strong';

  return {
    id: 'indra_intelligence_routing_parity',
    domain: 'indra',
    passed,
    expected: {
      decisionProfile: 'neura.indra.decision.v1',
      generationProfile: 'neura.indra.generation.v1',
      unknownRejected: true,
      topCandidateId: 'model-strong',
    },
    actual: {
      decisionProfile: decisionPlan.gravityProfileId,
      generationProfile: generationPlan.gravityProfileId,
      unknownRejected,
      topCandidateId,
    },
  };
}

export function runChristosBrainParityVector() {
  const brainDef = christos.buildBrainDefinition({
    id: 'brain-canonical-1',
    name: 'ATAX Shared Core',
    kind: 'working',
    tags: ['atax', 'shared-core'],
  });

  let unboundRejected = false;
  try {
    christos.assertWorkingBrainSelected(null, [{ id: 'working-1', name: 'ATAX 3.0' }]);
  } catch (err) {
    unboundRejected = err instanceof christos.WorkingBrainSessionError || Boolean(err);
  }

  const boundOk = christos.assertWorkingBrainSelected(
    { workingBrainId: 'working-1', scopeKey: 'visions:working:working-1' },
    [{ id: 'working-1', name: 'ATAX 3.0' }],
  );

  const passed =
    Boolean(brainDef && brainDef.id === 'brain-canonical-1') &&
    unboundRejected &&
    boundOk === 'working-1';

  return {
    id: 'christos_brain_parity',
    domain: 'christos',
    passed,
    expected: {
      brainId: 'brain-canonical-1',
      unboundRejected: true,
      boundWorkingBrainId: 'working-1',
    },
    actual: {
      brainId: brainDef?.id || null,
      unboundRejected,
      boundWorkingBrainId: boundOk || null,
    },
  };
}

export function runNeuraModelReadinessParityVector() {
  const rankNodeCheck = neura.validateNeuraModelRankNode({
    id: 'rank_step',
    kind: neura.NEURA_MODEL_RANK_NODE_KIND,
    operation: 'rank_models',
    input: { minimumIntelligence: 75 },
  });
  const brainNodeCheck = neura.validateNeuraBrainContextNode({
    id: 'ctx_step',
    kind: neura.NEURA_BRAIN_CONTEXT_NODE_KIND,
    operation: 'viewport',
    input: { workingBrainId: 'working-1' },
  });
  const invalidNodeCheck = neura.validateNeuraModelRankNode({
    id: 'bad_rank',
    kind: neura.NEURA_MODEL_RANK_NODE_KIND,
    operation: 'nonexistent_op',
    input: {},
  });

  const passed =
    rankNodeCheck.valid === true &&
    brainNodeCheck.valid === true &&
    invalidNodeCheck.valid === false &&
    neura.NEURA_WORKFLOW_NODE_KINDS.includes('neura_model_rank') &&
    neura.NEURA_WORKFLOW_NODE_KINDS.includes('neura_intelligence');

  return {
    id: 'neura_brain_model_readiness_parity',
    domain: 'neura',
    passed,
    expected: {
      rankNodeValid: true,
      brainNodeValid: true,
      invalidNodeRejected: true,
    },
    actual: {
      rankNodeValid: rankNodeCheck.valid,
      brainNodeValid: brainNodeCheck.valid,
      invalidNodeRejected: invalidNodeCheck.valid === false,
    },
  };
}

export function runTechneWorkflowParityVector() {
  const validGraph = {
    name: 'Parity Verification Workflow',
    schemaVersion: 1,
    nodes: [
      {
        id: 'step_1',
        kind: 'capability_endpoint',
        capabilityCategory: 'stock',
        capabilityId: 'atax-platform',
        endpointId: 'atax_provider_accounts_list',
        input: {},
      },
    ],
    edges: [],
    outputNodeId: 'step_1',
  };

  const validRes = techne.validateWorkflowDefinition(validGraph);

  const cyclicGraph = {
    name: 'Cyclic Workflow',
    schemaVersion: 1,
    nodes: [
      { id: 'a', kind: 'script', input: {} },
      { id: 'b', kind: 'script', input: {} },
    ],
    edges: [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'a' },
    ],
  };
  const cyclicRes = techne.validateWorkflowDefinition(cyclicGraph);

  const passed =
    validRes.valid === true &&
    cyclicRes.valid === false &&
    techne.HARD_MAX_NESTING_DEPTH === 8;

  return {
    id: 'techne_workflow_parity',
    domain: 'techne',
    passed,
    expected: {
      validGraphAccepted: true,
      cyclicGraphRejected: true,
      hardMaxNestingDepth: 8,
    },
    actual: {
      validGraphAccepted: validRes.valid,
      cyclicGraphRejected: cyclicRes.valid === false,
      hardMaxNestingDepth: techne.HARD_MAX_NESTING_DEPTH,
    },
  };
}

export function runCapabilityRegistryParityVector() {
  const providerSummary = techne.summarizeProviderCapabilities();
  const stockGroups = techne.STOCK_CAPABILITY_GROUPS || [];
  const endpointCheck = techne.validateCapabilityEndpoint({
    slug: 'health-check',
    name: 'Health Check',
    role: 'endpoint',
    execution_kind: 'api',
    execution_target: { method: 'GET', url_template: 'https://example.com/health' },
    skill_md: 'Check service health endpoint.',
  });
  const endpointValid = Boolean(endpointCheck && endpointCheck.slug === 'health-check' && endpointCheck.executionKind === 'api');

  const passed =
    Array.isArray(stockGroups) &&
    stockGroups.length > 0 &&
    Boolean(providerSummary) &&
    endpointValid;

  return {
    id: 'capability_registry_parity',
    domain: 'capabilities',
    passed,
    expected: {
      hasStockGroups: true,
      endpointValid: true,
    },
    actual: {
      hasStockGroups: Array.isArray(stockGroups) && stockGroups.length > 0,
      endpointValid,
    },
  };
}

export function runVaultAuthorizationParityVector() {
  const validReq = vault.validateVaultBrokerRequest({
    principalId: 'principal-1',
    workerId: 'worker_macos_01',
    provider: 'github',
    alias: 'DINILMUSICK',
  });
  const badAlias = vault.validateVaultBrokerRequest({
    principalId: 'principal-1',
    workerId: 'worker_macos_01',
    provider: 'github',
    alias: 'lowercase_invalid',
  });
  const forbiddenEnv = vault.validateVaultBrokerRequest({
    principalId: 'principal-1',
    workerId: 'worker_macos_01',
    provider: 'github',
    alias: 'DINILMUSICK',
    targetEnvKey: 'ATAX_SUPABASE_SECRET_KEY',
  });
  const syntheticVaultFixture = ['ghp', '1234567890abcdef'].join('_');
  const rawSecretRejected = vault.validateVaultBrokerRequest({
    principalId: 'principal-1',
    workerId: 'worker_macos_01',
    provider: 'github',
    alias: 'DINILMUSICK',
    secret: syntheticVaultFixture,
  });
  const isolatedEnv = vault.buildIsolatedAppEnv(
    { APP_MODE: 'production', ATAX_SUPABASE_SECRET_KEY: 'should_strip' },
    { PATH: '/usr/bin', GH_KEY_DINILMUSICK: 'must_not_leak' },
  );

  const passed =
    validReq.authorized === true &&
    badAlias.authorized === false &&
    forbiddenEnv.authorized === false &&
    forbiddenEnv.errorEnvelope?.error?.code === SHARED_CORE_ERROR_CODES.VAULT_CREDENTIAL_EXPOSURE_BLOCKED &&
    rawSecretRejected.authorized === false &&
    isolatedEnv.APP_MODE === 'production' &&
    isolatedEnv.ATAX_SUPABASE_SECRET_KEY === undefined &&
    isolatedEnv.GH_KEY_DINILMUSICK === undefined;

  return {
    id: 'vault_authorization_parity',
    domain: 'vault',
    passed,
    expected: {
      validAuthorized: true,
      badAliasDenied: true,
      forbiddenEnvBlocked: true,
      rawSecretBlocked: true,
      envIsolated: true,
    },
    actual: {
      validAuthorized: validReq.authorized,
      badAliasDenied: !badAlias.authorized,
      forbiddenEnvBlocked: !forbiddenEnv.authorized,
      rawSecretBlocked: !rawSecretRejected.authorized,
      envIsolated: isolatedEnv.ATAX_SUPABASE_SECRET_KEY === undefined && isolatedEnv.GH_KEY_DINILMUSICK === undefined,
    },
  };
}

export function runAgoraIsolationParityVector() {
  const ownDirect = agora.validateAgoraWorkerAccess({
    callerPrincipalId: 'principal-1',
    channelPrincipalId: 'principal-1',
    boundWorkerId: 'worker_android_01',
    requestedWorkerId: 'worker_android_01',
  });
  const crossWorker = agora.validateAgoraWorkerAccess({
    callerPrincipalId: 'principal-1',
    channelPrincipalId: 'principal-1',
    boundWorkerId: 'worker_android_01',
    requestedWorkerId: 'worker_linux_02',
  });
  const crossPrincipal = agora.validateAgoraWorkerAccess({
    callerPrincipalId: 'principal-1',
    channelPrincipalId: 'principal-2',
    boundWorkerId: 'worker_android_01',
    requestedWorkerId: 'worker_android_01',
  });
  const nonMemberGroup = agora.validateAgoraWorkerAccess({
    callerPrincipalId: 'principal-1',
    channelPrincipalId: 'principal-1',
    boundWorkerId: 'worker_android_01',
    groupId: 'grp_ops',
    groupMemberWorkerIds: ['worker_linux_02', 'worker_macos_03'],
  });
  const memberGroup = agora.validateAgoraWorkerAccess({
    callerPrincipalId: 'principal-1',
    channelPrincipalId: 'principal-1',
    boundWorkerId: 'worker_android_01',
    groupId: 'grp_ops',
    groupMemberWorkerIds: ['worker_android_01', 'worker_macos_03'],
  });

  const passed =
    ownDirect.allowed === true &&
    crossWorker.allowed === false &&
    crossWorker.errorEnvelope?.error?.code === SHARED_CORE_ERROR_CODES.AGORA_WORKER_ISOLATION_VIOLATION &&
    crossPrincipal.allowed === false &&
    nonMemberGroup.allowed === false &&
    memberGroup.allowed === true;

  return {
    id: 'agora_authorization_isolation_parity',
    domain: 'agora',
    passed,
    expected: {
      ownDirectAllowed: true,
      crossWorkerDenied: true,
      crossPrincipalDenied: true,
      nonMemberGroupDenied: true,
      memberGroupAllowed: true,
    },
    actual: {
      ownDirectAllowed: ownDirect.allowed,
      crossWorkerDenied: !crossWorker.allowed,
      crossPrincipalDenied: !crossPrincipal.allowed,
      nonMemberGroupDenied: !nonMemberGroup.allowed,
      memberGroupAllowed: memberGroup.allowed,
    },
  };
}

export function runCompatibilityLocalMcpOfflineParityVector() {
  const compatExact = evaluateSharedCoreCompatibility({
    clientVersion: SHARED_CORE_VERSION,
    clientContractVersion: SHARED_CORE_CONTRACT_VERSION,
    platform: 'ios',
  });
  const compatMajorMismatch = evaluateSharedCoreCompatibility({
    clientVersion: '2.0.0',
    clientContractVersion: SHARED_CORE_CONTRACT_VERSION,
    platform: 'android',
  });

  const localMcpOk = evaluateLocalMcpToolAccess({
    toolName: 'atax_workflow',
    auth: {
      principalId: 'principal-1',
      workerId: 'worker_macos_01',
      platform: 'macos',
      authMethod: 'bearer_token',
      tokenVerified: true,
      scopes: ['atax:shared:invoke'],
    },
  });
  const localMcpForbidden = evaluateLocalMcpToolAccess({
    toolName: 'vault_raw_secret_read',
    auth: {
      principalId: 'principal-1',
      workerId: 'worker_macos_01',
      platform: 'macos',
      authMethod: 'bearer_token',
      tokenVerified: true,
      scopes: ['atax:shared:invoke'],
    },
  });

  const offlineBlocked = buildOfflineUnavailabilityReport({
    platform: 'android',
    requestedOperation: 'brain_mutation',
    cachedCatalogAvailable: true,
  });
  const offlineLocalOk = buildOfflineUnavailabilityReport({
    platform: 'android',
    requestedOperation: 'local_catalog_read_cached',
    cachedCatalogAvailable: true,
  });
  const shadowDbBlocked = assertCanonicalDurableStateBoundary({
    authority: 'local_sqlite',
    kind: 'brains_db',
  });
  const receiptCheck = validateSharedCoreReceipt(
    createSharedCoreReceipt({
      domain: 'compatibility',
      operation: 'parity_check',
      status: 'succeeded',
      platform: 'linux',
    }),
  );

  const passed =
    compatExact.compatible === true &&
    compatMajorMismatch.compatible === false &&
    compatMajorMismatch.errorEnvelope?.error?.httpStatus === 426 &&
    localMcpOk.allowed === true &&
    localMcpForbidden.allowed === false &&
    offlineBlocked.ok === false &&
    offlineBlocked.error?.code === SHARED_CORE_ERROR_CODES.OFFLINE_UNAVAILABLE &&
    offlineLocalOk.ok === true &&
    shadowDbBlocked.valid === false &&
    receiptCheck.valid === true;

  return {
    id: 'compatibility_local_mcp_offline_parity',
    domain: 'compatibility',
    passed,
    expected: {
      exactCompatible: true,
      majorMismatchRejected426: true,
      localMcpAuthorized: true,
      localMcpForbiddenDenied: true,
      offlineMutationBlocked: true,
      offlineCachedReadAllowed: true,
      shadowDbRejected: true,
      receiptValid: true,
    },
    actual: {
      exactCompatible: compatExact.compatible,
      majorMismatchRejected426: !compatMajorMismatch.compatible && compatMajorMismatch.errorEnvelope?.error?.httpStatus === 426,
      localMcpAuthorized: localMcpOk.allowed,
      localMcpForbiddenDenied: !localMcpForbidden.allowed,
      offlineMutationBlocked: !offlineBlocked.ok,
      offlineCachedReadAllowed: offlineLocalOk.ok,
      shadowDbRejected: !shadowDbBlocked.valid,
      receiptValid: receiptCheck.valid,
    },
  };
}

export async function runSharedCoreParitySuite() {
  const results = [
    await runGravityRoutingParityVector(),
    runIndraRoutingParityVector(),
    runChristosBrainParityVector(),
    runNeuraModelReadinessParityVector(),
    runTechneWorkflowParityVector(),
    runCapabilityRegistryParityVector(),
    runVaultAuthorizationParityVector(),
    runAgoraIsolationParityVector(),
    runCompatibilityLocalMcpOfflineParityVector(),
  ];
  const passedCount = results.filter((r) => r.passed).length;
  return {
    suiteVersion: PARITY_SUITE_VERSION,
    sharedCoreVersion: SHARED_CORE_VERSION,
    contractVersion: SHARED_CORE_CONTRACT_VERSION,
    contractDigest: SHARED_CORE_CONTRACT_DIGEST,
    allPassed: passedCount === results.length,
    passedCount,
    totalCount: results.length,
    results,
  };
}

export async function buildParityVectorBundle() {
  const suite = await runSharedCoreParitySuite();
  const manifest = buildSharedCoreManifest();
  return {
    bundleSchemaVersion: 'atax-shared-core-contracts-bundle-v1',
    generatedForPlatforms: manifest.supportedPlatforms,
    manifest,
    paritySuite: suite,
  };
}
