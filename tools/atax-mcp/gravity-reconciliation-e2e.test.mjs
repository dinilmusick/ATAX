import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  GRAVITY_CONTRACT_VERSION,
  GRAVITY_DOMAINS,
} from '../../shared/gravity/index.mjs';
import {
  GRAVITY_CLOUD_SANDBOX_PROVIDERS,
  GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS,
  GRAVITY_DOMAIN_PROFILE_IDS,
  GRAVITY_DOMAIN_PROFILES,
  GRAVITY_LOW_RESOURCE_EDGE_FALLBACK_POLICY,
  createAtaxGravityEngine,
  createAtaxGravityProfileRegistry,
  evaluateGravityHardExclusions,
  isDatabaseEdgeFunctionProvider,
} from '../../shared/gravity-policy.mjs';
import {
  FERNA_GRAVITY_ROUTING_POLICY,
  FERNA_PROVIDER_CATALOG,
  normalizeFernaProvider,
  validateFernaShardInput,
} from '../../shared/elements/ferna/contract.mjs';
import {
  checkFernaInputCompatibility,
  executeFernaWorkflowNode,
  validateFernaWorkflowNode,
} from '../../shared/elements/ferna/workflow-node-adapter.mjs';
import {
  TECHNE_WORKFLOW_BURROW_SPEC,
  TERRA_GRAVITY_ROUTING_POLICY,
  TERRA_PROVIDER_CATALOG,
  buildTechneBurrowSeedInput,
  isPersistentProtectedBurrow,
  normalizeTerraProvider,
  validateTerraShardInput,
} from '../../shared/elements/terra/contract.mjs';
import {
  checkTerraInputCompatibility,
  executeTerraWorkflowNode,
  validateTerraWorkflowNode,
} from '../../shared/elements/terra/workflow-node-adapter.mjs';
import { NEURA_GRAVITY_ROUTING_POLICY } from '../../shared/neura/contract.mjs';
import {
  GRAVITY_STORAGE_ROUTING_PROFILE,
  routeCicdExecution,
  routeStorageOperation,
  routeStoragePlacement,
} from './gravity-router.mjs';
import { routeFernaComputeViaGravity } from './gravity-resource-sources.mjs';
import { PROVIDER_MANIFESTS } from './provider-manifests.mjs';

test('pure Gravity Engine invariant: shared/gravity has zero domain/provider coupling while ATAX loads profiles on top', () => {
  const gravityDir = path.resolve(process.cwd(), 'shared/gravity');
  const files = fs.readdirSync(gravityDir).filter((f) => f.endsWith('.mjs'));
  assert.ok(files.length >= 5);
  const forbidden = /\b(ferna|terra|hydra|neura|daytona|e2b|snapdeploy|supabase|neon|buildkite|fmrl)\b/i;
  for (const file of files) {
    const content = fs.readFileSync(path.join(gravityDir, file), 'utf8');
    assert.equal(forbidden.test(content), false, `shared/gravity/${file} must remain 100% pure and provider-independent`);
  }

  const registry = createAtaxGravityProfileRegistry();
  for (const profileId of Object.values(GRAVITY_DOMAIN_PROFILE_IDS)) {
    const profile = registry.get(profileId);
    assert.ok(profile, `Expected ATAX profile "${profileId}" to be loaded onto pure Gravity ProfileRegistry`);
  }
});

test('all modules (Ferna, Terra, Neura AI Inference, Hydra) consume the same gravity.v1 contract', () => {
  assert.equal(FERNA_GRAVITY_ROUTING_POLICY.contractVersion, GRAVITY_CONTRACT_VERSION);
  assert.equal(FERNA_GRAVITY_ROUTING_POLICY.gravityProfileId, 'ferna.furnace.v1');
  assert.equal(FERNA_GRAVITY_ROUTING_POLICY.gravityDomain, GRAVITY_DOMAINS.COMPUTE);

  assert.equal(TERRA_GRAVITY_ROUTING_POLICY.contractVersion, GRAVITY_CONTRACT_VERSION);
  assert.equal(TERRA_GRAVITY_ROUTING_POLICY.gravityProfileId, 'terra.burrow.v1');
  assert.equal(TERRA_GRAVITY_ROUTING_POLICY.gravityDomain, GRAVITY_DOMAINS.HOSTING);

  assert.equal(NEURA_GRAVITY_ROUTING_POLICY.contractVersion, GRAVITY_CONTRACT_VERSION);
  assert.equal(NEURA_GRAVITY_ROUTING_POLICY.gravityProfileId, 'neura.inference.v1');
  assert.equal(NEURA_GRAVITY_ROUTING_POLICY.intelligenceProfileId, 'neura.intelligence.v1');
  assert.equal(NEURA_GRAVITY_ROUTING_POLICY.gravityDomain, GRAVITY_DOMAINS.AI_INFERENCE);

  assert.equal(GRAVITY_STORAGE_ROUTING_PROFILE.contractVersion, GRAVITY_CONTRACT_VERSION);
  assert.equal(GRAVITY_STORAGE_ROUTING_PROFILE.gravityProfileId, 'hydra.storage.v1');
  assert.equal(GRAVITY_STORAGE_ROUTING_PROFILE.gravityDomain, GRAVITY_DOMAINS.STORAGE);
});

test('Daytona, E2B, and SnapDeploy are dual-use in BOTH Ferna Furnaces and Terra Burrows + provider manifests', () => {
  for (const provider of ['daytona', 'e2b', 'snapdeploy']) {
    assert.ok(GRAVITY_CLOUD_SANDBOX_PROVIDERS.includes(provider));
    assert.ok(GRAVITY_DOMAIN_PROFILES.ferna_furnace.providerPreferenceOrder.includes(provider));
    assert.ok(GRAVITY_DOMAIN_PROFILES.terra_burrow.providerPreferenceOrder.includes(provider));

    assert.ok(FERNA_PROVIDER_CATALOG[provider], `Ferna catalog must include ${provider}`);
    assert.equal(FERNA_PROVIDER_CATALOG[provider].supportsDualUse, true);

    assert.ok(TERRA_PROVIDER_CATALOG[provider], `Terra catalog must include ${provider}`);
    assert.equal(TERRA_PROVIDER_CATALOG[provider].supportsDualUse, true);

    const manifest = PROVIDER_MANIFESTS[provider];
    assert.ok(manifest, `PROVIDER_MANIFESTS must include ${provider}`);
    assert.ok(manifest.capabilities.includes('compute'), `${provider} must support compute for Ferna`);
    assert.ok(manifest.capabilities.includes('deploy'), `${provider} must support deploy for Terra`);
  }

  assert.equal(validateFernaShardInput({ category: 'container', provider: 'snapdeploy' }).ok, true);
  assert.equal(validateTerraShardInput({ category: 'hosting', provider: 'snapdeploy' }).ok, true);
  assert.equal(validateTerraShardInput({ category: 'container', provider: 'daytona' }).ok, true);
  assert.equal(validateTerraShardInput({ category: 'container', provider: 'e2b' }).ok, true);
});

test('Database-backed edge functions (Supabase, Neon, Firebase, Turso) are included in BOTH Ferna & Terra for low-resource/trivial fallback', () => {
  assert.equal(GRAVITY_LOW_RESOURCE_EDGE_FALLBACK_POLICY.enabled, true);
  assert.deepEqual(
    [...GRAVITY_LOW_RESOURCE_EDGE_FALLBACK_POLICY.applicableDomains],
    ['ferna_furnace', 'terra_burrow'],
  );

  for (const provider of ['supabase_edge_functions', 'neon_edge_compute', 'firebase_functions', 'turso_edge']) {
    assert.ok(GRAVITY_DATABASE_EDGE_FUNCTION_PROVIDERS.includes(provider));
    assert.equal(isDatabaseEdgeFunctionProvider(provider), true);
    assert.ok(GRAVITY_DOMAIN_PROFILES.ferna_furnace.providerPreferenceOrder.includes(provider));
    assert.ok(GRAVITY_DOMAIN_PROFILES.terra_burrow.providerPreferenceOrder.includes(provider));

    assert.ok(FERNA_PROVIDER_CATALOG[provider]);
    assert.equal(FERNA_PROVIDER_CATALOG[provider].supportsDualUse, true);
    assert.equal(FERNA_PROVIDER_CATALOG[provider].lowResourceFallback, true);

    assert.ok(TERRA_PROVIDER_CATALOG[provider]);
    assert.equal(TERRA_PROVIDER_CATALOG[provider].supportsDualUse, true);
    assert.equal(TERRA_PROVIDER_CATALOG[provider].lowResourceFallback, true);
  }

  assert.equal(normalizeFernaProvider('supabase'), 'supabase_edge_functions');
  assert.equal(normalizeFernaProvider('neon'), 'neon_edge_compute');
  assert.equal(normalizeTerraProvider('supabase'), 'supabase_edge_functions');
  assert.equal(normalizeTerraProvider('neon'), 'neon_edge_compute');

  assert.equal(validateFernaShardInput({ category: 'worker', provider: 'supabase' }).ok, true);
  assert.equal(validateFernaShardInput({ category: 'worker', provider: 'neon' }).ok, true);
  assert.equal(validateTerraShardInput({ category: 'edge', provider: 'supabase' }).ok, true);
  assert.equal(validateTerraShardInput({ category: 'edge', provider: 'neon' }).ok, true);
});

test('Gravity Engine routes Ferna Furnaces & Terra Burrows across Daytona/E2B/SnapDeploy and falls back to Supabase/Neon edge functions', async () => {
  const engine = createAtaxGravityEngine();

  // Register Ferna compute & Terra hosting resources via Gravity Discovery source
  const resources = [
    {
      id: 'ferna-daytona-todadjp',
      domain: GRAVITY_DOMAINS.COMPUTE,
      provider: 'daytona',
      account: 'TODADJP',
      health: { state: 'healthy', latencyMs: 120 },
      quota: { limit: 200, used: 10, unit: 'credits_usd' },
      cost: { tier: 'free', freeTierRemaining: 190 },
      specs: { platforms: ['linux'], architectures: ['x64'], cpuCores: 4, memoryGb: 8, ephemeral: true },
    },
    {
      id: 'ferna-e2b-todadjp',
      domain: GRAVITY_DOMAINS.COMPUTE,
      provider: 'e2b',
      account: 'TODADJP',
      health: { state: 'healthy', latencyMs: 140 },
      quota: { limit: 100, used: 15, unit: 'credits_usd' },
      cost: { tier: 'free', freeTierRemaining: 85 },
      specs: { platforms: ['linux'], architectures: ['x64'], cpuCores: 2, memoryGb: 4, ephemeral: true },
    },
    {
      id: 'ferna-supabase-edge-todadjp',
      domain: GRAVITY_DOMAINS.COMPUTE,
      provider: 'supabase_edge_functions',
      account: 'TODADJP',
      health: { state: 'healthy', latencyMs: 80 },
      quota: { limit: 500000, used: 1000, unit: 'invocations' },
      cost: { tier: 'free', freeTierRemaining: 499000 },
      specs: { platforms: ['linux'], architectures: ['x64'], cpuCores: 1, memoryGb: 0.5, ephemeral: true },
    },
    {
      id: 'ferna-neon-edge-todadjp',
      domain: GRAVITY_DOMAINS.COMPUTE,
      provider: 'neon_edge_compute',
      account: 'TODADJP',
      health: { state: 'healthy', latencyMs: 95 },
      quota: { limit: 190, used: 5, unit: 'compute_hours' },
      cost: { tier: 'free', freeTierRemaining: 185 },
      specs: { platforms: ['linux'], architectures: ['x64'], cpuCores: 1, memoryGb: 1, ephemeral: true },
    },
    // Terra hosting/burrow targets
    {
      id: 'terra-snapdeploy-todadjp',
      domain: GRAVITY_DOMAINS.HOSTING,
      provider: 'snapdeploy',
      account: 'TODADJP',
      health: { state: 'healthy', latencyMs: 110 },
      quota: { limit: 100, used: 5, unit: 'instance_hours' },
      cost: { tier: 'free', freeTierRemaining: 95 },
      specs: { runtimes: ['docker', 'node'], customDomain: true, edge: false },
    },
    {
      id: 'terra-supabase-edge-todadjp',
      domain: GRAVITY_DOMAINS.HOSTING,
      provider: 'supabase_edge_functions',
      account: 'TODADJP',
      health: { state: 'healthy', latencyMs: 70 },
      quota: { limit: 500000, used: 2000, unit: 'invocations' },
      cost: { tier: 'free', freeTierRemaining: 498000 },
      specs: { runtimes: ['deno', 'edge'], customDomain: false, edge: true },
    },
  ];
  engine.discovery.registerSource({
    id: 'test-ferna-terra-source',
    domains: [GRAVITY_DOMAINS.COMPUTE, GRAVITY_DOMAINS.HOSTING],
    discover: ({ domain }) => resources.filter((r) => r.domain === domain),
  });

  // 1. Ferna dev build routed to Daytona (highest CPU/RAM headroom)
  const fernaDecision = await engine.route({
    domain: GRAVITY_DOMAINS.COMPUTE,
    profileId: 'ferna.furnace.v1',
    requirements: { platform: 'linux', minCpuCores: 2, minMemoryGb: 4 },
  });
  assert.equal(fernaDecision.status, 'routed');
  assert.equal(fernaDecision.selected.resource.provider, 'daytona');

  // 2. When primary sandboxes are excluded (simulating exhausted capacity), Ferna falls back to DB edge functions
  const fernaFallback = await engine.route({
    domain: GRAVITY_DOMAINS.COMPUTE,
    profileId: 'ferna.furnace.v1',
    exclusions: { excludedProviders: ['daytona', 'e2b'] },
    requirements: { platform: 'linux' },
  });
  assert.equal(fernaFallback.status, 'routed');
  assert.ok(['supabase_edge_functions', 'neon_edge_compute'].includes(fernaFallback.selected.resource.provider));

  // 3. Terra Burrow deployment routed to SnapDeploy for Docker runtime
  const terraDecision = await engine.route({
    domain: GRAVITY_DOMAINS.HOSTING,
    profileId: 'terra.burrow.v1',
    requirements: { runtime: 'docker' },
  });
  assert.equal(terraDecision.status, 'routed');
  assert.equal(terraDecision.selected.resource.provider, 'snapdeploy');

  // 4. Terra lightweight/trivial edge function fallback routed to Supabase Edge Functions
  const terraEdgeFallback = await engine.route({
    domain: GRAVITY_DOMAINS.HOSTING,
    profileId: 'terra.burrow.v1',
    requirements: { runtime: 'deno', edgeRequired: true },
  });
  assert.equal(terraEdgeFallback.status, 'routed');
  assert.equal(terraEdgeFallback.selected.resource.provider, 'supabase_edge_functions');

  // 5. routeComputeExecution falls back to database edge functions when primary compute accounts are exhausted
  const now = Date.now();
  const computeFallback = await routeFernaComputeViaGravity(
    [
      {
        provider: 'daytona',
        alias: 'TODADJP',
        enabled: true,
        usageSnapshots: {
          compute: { quota_total: 200, quota_used: 200, quota_remaining: 0, unit: 'credits_usd', observed_at: new Date(now).toISOString() },
        },
      },
      {
        provider: 'supabase',
        alias: 'TODADJP',
        enabled: true,
        usageSnapshots: {
          functions: { quota_total: 500000, quota_used: 1000, quota_remaining: 499000, unit: 'api_requests', observed_at: new Date(now).toISOString() },
        },
      },
    ],
    { runtime: 'deno' },
    now,
  );
  assert.equal(computeFallback.lowResourceEdgeFallbackUsed, true);
  assert.equal(computeFallback.selected.provider, 'supabase');
  assert.equal(computeFallback.gravityContractVersion, 'gravity.v1');
});

test('AI inference routing runs as a pure profile (neura.inference.v1) on Gravity Engine and blocks repo-host CI', async () => {
  const engine = createAtaxGravityEngine();
  const inferenceResources = [
    {
      id: 'neura-groq-primary',
      domain: GRAVITY_DOMAINS.AI_INFERENCE,
      provider: 'groq',
      account: 'PRIMARY',
      health: { state: 'healthy', latencyMs: 90 },
      quota: { limit: 100000, used: 5000, unit: 'tokens' },
      cost: { tier: 'free', freeTierRemaining: 95000 },
      specs: { contextWindow: 131072, modalities: ['text'], streaming: true, toolCalling: true, tokensPerSecond: 180 },
    },
    {
      id: 'bad-ci-pretending-inference',
      domain: GRAVITY_DOMAINS.AI_INFERENCE,
      provider: 'github_actions',
      account: 'BAD',
      health: { state: 'healthy', latencyMs: 50 },
      quota: { limit: 100000, used: 0, unit: 'tokens' },
      specs: { contextWindow: 131072, modalities: ['text'], streaming: true, toolCalling: true },
    },
  ];
  engine.discovery.registerSource({
    id: 'test-neura-source',
    domains: [GRAVITY_DOMAINS.AI_INFERENCE],
    discover: () => inferenceResources,
  });

  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.AI_INFERENCE,
    profileId: 'neura.inference.v1',
    requirements: { minContextWindow: 32768, requiresToolCalling: true },
  });
  assert.equal(decision.status, 'routed');
  assert.equal(decision.selected.resource.provider, 'groq');
  assert.ok(decision.excludedCandidates.some((e) => (e.resourceId || e.id || e.resource?.id) === 'bad-ci-pretending-inference'));
});

test('obsolete FMRL general routing is hard-blocked across Gravity Engine and gravity-router', () => {
  const blockedTechne = routeCicdExecution([], { isGeneralTechneCompute: true, repository: 'user/app' });
  assert.equal(blockedTechne.tier, 'NONE_ELIGIBLE');
  assert.equal(blockedTechne.hard_exclusion_code, 'GRAVITY_HARD_EXCLUSION_REPO_HOST_CI');

  const ataxGate = evaluateGravityHardExclusions({
    domain: 'ferna_furnace',
    provider: 'fmrl_disposable_public_bridge',
    furnaceContext: true,
    userApprovedFmrlFallback: true,
    primaryProvidersExhausted: true,
    repository: 'dinilmusick/ATAX',
  });
  assert.equal(ataxGate.allowed, false);
  assert.equal(ataxGate.code, 'FMRL_FORBIDDEN_FOR_ATAX_REPO');
});

test('End-to-end verification: Idea -> Hydra (backup/restore) -> Ferna (Furnace) -> Terra (Burrow + persistent Techne Burrow) -> Techne Workflow', async () => {
  // Stage 1: Idea -> Hydra Storage placement & backup/restore integrity (H1 provider-family independence)
  const hydraShards = [
    {
      shardId: 'shard-gh-primary',
      provider: 'github',
      providerFamily: 'github',
      accountAlias: 'DINILMUSICK',
      category: 'git',
      role: 'primary',
      enabled: true,
      healthStatus: 'healthy',
      writable: true,
      capacityStatus: 'verified',
      quotaTotalBytes: 5 * 1024 * 1024 * 1024,
      quotaUsedBytes: 1 * 1024 * 1024 * 1024,
      quotaFreeBytes: 4 * 1024 * 1024 * 1024,
    },
    {
      shardId: 'shard-r2-mirror',
      provider: 'cloudflare_r2',
      providerFamily: 'cloudflare',
      accountAlias: 'TODADJP',
      category: 'bucket',
      role: 'mirror',
      enabled: true,
      healthStatus: 'healthy',
      writable: true,
      capacityStatus: 'verified',
      quotaTotalBytes: 10 * 1024 * 1024 * 1024,
      quotaUsedBytes: 2 * 1024 * 1024 * 1024,
      quotaFreeBytes: 8 * 1024 * 1024 * 1024,
    },
  ];
  const placement = routeStoragePlacement({
    role: 'primary',
    asset: { assetId: 'ideas/sample-app/repo', logicalPath: 'ideas/sample-app/repo', sizeBytes: 256 * 1024, classificationCategory: 'git' },
    category: 'git',
    primaryShards: [hydraShards[0]],
    mirrorShards: [hydraShards[1]],
  });
  assert.equal(placement.engine, 'gravity');
  assert.equal(placement.profileId, 'hydra_storage_v1');
  assert.equal(placement.selectedShard.shardId, 'shard-gh-primary');

  const restorePlan = routeStorageOperation({
    operation: 'restore',
    asset: { assetId: 'ideas/sample-app/repo', logicalPath: 'ideas/sample-app/repo', sizeBytes: 256 * 1024, classificationCategory: 'git' },
    primaryShards: [hydraShards[0]],
    mirrorShards: [hydraShards[1]],
  });
  assert.equal(restorePlan.engine, 'gravity');
  assert.equal(restorePlan.profileId, 'hydra_storage_v1');

  // Stage 2: Hydra -> Ferna Furnace node compatibility & execution (Daytona/E2B/SnapDeploy-backed)
  const hydraNode = { id: 'node_hydra_repo', kind: 'hydra_drive', assetKind: 'folder_repo', tags: ['repo'] };
  const fernaNode = { id: 'node_ferna_build', kind: 'ferna_furnace', operation: 'build', furnaceId: 'furnace-sample-app', stackProfile: 'node_ts' };
  const terraNode = { id: 'node_terra_deploy', kind: 'terra_burrow', operation: 'deploy', burrowId: 'burrow-sample-app' };

  assert.equal(checkFernaInputCompatibility(hydraNode, fernaNode).compatible, true);
  assert.equal(validateFernaWorkflowNode(fernaNode).valid, true);
  assert.equal(checkTerraInputCompatibility(fernaNode, terraNode).compatible, true);
  assert.equal(validateTerraWorkflowNode(terraNode).valid, true);

  const fernaExec = await executeFernaWorkflowNode({
    node: fernaNode,
    nodeInput: { repoUrl: 'https://github.com/example/sample-app', brainContext: { idea: 'Deploy sample app' } },
    fernaFurnaceExecutor: async (payload) => ({
      ok: true,
      furnaceId: payload.furnaceId,
      provider: 'daytona',
      artifactUrl: 'https://artifacts.example.com/sample-app-build.tar.gz',
    }),
  });
  assert.equal(fernaExec.ok, true);
  assert.equal(fernaExec.provider, 'daytona');

  // Stage 3: Ferna -> Terra Burrow deployment
  const terraExec = await executeTerraWorkflowNode({
    node: terraNode,
    nodeInput: { artifactUrl: fernaExec.artifactUrl },
    terraBurrowExecutor: async (payload) => ({
      ok: true,
      burrowId: payload.burrowId,
      provider: 'snapdeploy',
      appUrl: 'https://sample-app.snapdeploy.io',
      status: 'active',
    }),
  });
  assert.equal(terraExec.ok, true);
  assert.equal(terraExec.provider, 'snapdeploy');

  // Stage 4: Persistent Techne Workflow Burrow protection invariant
  const techneSeed = buildTechneBurrowSeedInput({ appUrl: 'https://atax.workers.dev' });
  assert.equal(techneSeed.slug, TECHNE_WORKFLOW_BURROW_SPEC.slug);
  assert.equal(isPersistentProtectedBurrow(techneSeed), true);
  assert.equal(techneSeed.controls.canPause, false);
  assert.equal(techneSeed.metadata.protectedFromDeletion, true);
});
