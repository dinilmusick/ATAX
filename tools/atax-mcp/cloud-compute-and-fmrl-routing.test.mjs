import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALL_PROVIDER_MANIFESTS,
  INFERENCE_PROVIDER_IDS,
  SERVICE_TIERS,
  getProviderManifest,
  resolveServiceTier,
} from './provider-manifests.mjs';
import {
  buildCanonicalEnvironmentCatalog,
  normalizeProviderManifestToServices,
} from './service-environment-adapter.mjs';
import { discoverProviderIdentity } from './provider-identity.mjs';
import { fetchProviderUsageSnapshot } from './provider-adapters.mjs';
import {
  computeGrossProviderPools,
  routeComputeExecution,
  selectBestAccountForCapability,
} from './gravity-router.mjs';
import {
  createAccountRotatorState,
  harvestProviderResponseHeaders,
  selectRotatedAccount,
} from './account-rotator.mjs';
import { buildCiQuotaMap } from './ci-allocator.mjs';
import {
  buildFmrlCloudWorkspacePlan,
  buildLocalMachineWorkspacePlan,
} from './fmrl-orchestrator.mjs';

const NOW = Date.parse('2026-12-11T10:00:00.000Z');

function makeAccount(provider, alias, { remaining = null, total = null, unit = null, metadata = {}, enabled = true, health = { ok: true, state: 'healthy' }, dispatchCount = 0 } = {}) {
  const manifest = getProviderManifest(provider);
  const effectiveUnit = unit || manifest?.quota_unit || 'units';
  const snap =
    remaining !== null || total !== null
      ? {
          quota_total: total,
          quota_remaining: remaining,
          quota_used: total !== null && remaining !== null ? Math.max(0, total - remaining) : null,
          unit: effectiveUnit,
          observed_at: new Date(NOW - 60_000).toISOString(),
          confidence: remaining !== null ? 'fresh' : 'unavailable',
          health_state: health?.state || 'healthy',
        }
      : null;

  const usageSnapshots = {};
  if (snap && manifest) {
    for (const cap of manifest.capabilities) {
      usageSnapshots[cap] = { ...snap, capability: cap };
    }
  }

  return {
    provider,
    alias,
    accountId: `${provider}-${alias.toLowerCase()}`,
    verifiedIdentity: `${provider}:${alias.toLowerCase()}`,
    enabled,
    metadata,
    health,
    usageSnapshots,
    allocationStats: { dispatchCount, activeCount: 0, consecutiveErrors: 0 },
  };
}

test('All 7 new compute/sandbox/DB providers + extended huggingface are registered in ALL_PROVIDER_MANIFESTS and normalized cleanly', () => {
  const expectedProviders = [
    { id: 'modal', caps: ['compute', 'containers', 'functions', 'usage'], tier: 'cloud_sandbox' },
    { id: 'blaxel', caps: ['compute', 'containers', 'vm', 'usage'], tier: 'cloud_sandbox' },
    { id: 'daytona', caps: ['compute', 'containers', 'cloud_shell', 'usage'], tier: 'cloud_sandbox' },
    { id: 'e2b', caps: ['compute', 'vm', 'containers', 'usage'], tier: 'cloud_sandbox' },
    { id: 'snapdeploy', caps: ['deploy', 'containers', 'compute', 'usage'], tier: 'abundant_serverless' },
    { id: 'turso', caps: ['storage', 'usage'], tier: 'abundant_serverless' },
    { id: 'oracle_cloud', caps: ['vm', 'compute', 'containers', 'usage'], tier: 'scarce_interactive_cloud' },
  ];

  for (const spec of expectedProviders) {
    const manifest = ALL_PROVIDER_MANIFESTS[spec.id];
    assert.ok(manifest, `Missing manifest for ${spec.id}`);
    assert.equal(manifest.provider_id, spec.id);
    for (const cap of spec.caps) {
      assert.ok(manifest.capabilities.includes(cap), `${spec.id} missing capability ${cap}`);
    }
    assert.equal(resolveServiceTier(spec.id), spec.tier);
    const normalized = normalizeProviderManifestToServices(manifest);
    assert.ok(normalized.services.length >= spec.caps.length);
    assert.ok(normalized.environments.length >= 1);
  }

  // Extended huggingface preserves inference AND supports Spaces Docker containers/deploy/compute
  const hf = ALL_PROVIDER_MANIFESTS.huggingface;
  assert.ok(hf);
  assert.ok(INFERENCE_PROVIDER_IDS.has('huggingface'));
  for (const cap of ['inference', 'containers', 'deploy', 'compute', 'usage']) {
    assert.ok(hf.capabilities.includes(cap), `huggingface missing capability ${cap}`);
  }
  assert.equal(resolveServiceTier('huggingface', 'containers'), 'abundant_serverless');

  // Canonical environment catalog includes all new runtime environments
  const catalog = buildCanonicalEnvironmentCatalog();
  const envIds = new Set(catalog.environments.map((e) => e.id));
  for (const expectedEnvId of [
    'modal:modal_sandbox',
    'blaxel:blaxel_microvm',
    'daytona:daytona_sandbox',
    'e2b:e2b_firecracker_microvm',
    'snapdeploy:snapdeploy_docker',
    'turso:libsql_sqlite',
    'oracle_cloud:oci_arm_vm',
    'huggingface:hf_spaces_docker',
  ]) {
    assert.ok(envIds.has(expectedEnvId), `Missing canonical environment ${expectedEnvId}`);
  }

  // Scarcity tiers are well-ordered
  assert.ok(SERVICE_TIERS.abundant_ci.default_weight_multiplier > SERVICE_TIERS.cloud_sandbox.default_weight_multiplier);
  assert.ok(SERVICE_TIERS.cloud_sandbox.default_weight_multiplier > SERVICE_TIERS.scarce_interactive_cloud.default_weight_multiplier);
  assert.ok(SERVICE_TIERS.scarce_interactive_cloud.default_weight_multiplier > SERVICE_TIERS.local_compute.default_weight_multiplier);
});

const tokenFixture = (prefix = 'fixture') => [prefix, 'test', 'fixture', '123456'].join('_');

test('Identity probes and honest usage fetchers work for new providers without fabricating unknown balances', async () => {
  const mockFetcher = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('api.modal.com/v1/workspaces')) {
      return Response.json({ workspaces: [{ id: 'ws-1', name: 'modal-main' }] }, { status: 200 });
    }
    if (u.includes('api.blaxel.ai/v0/workspaces')) {
      return Response.json([{ id: 'bl-ws-1', name: 'blaxel-dev' }], { status: 200 });
    }
    if (u.includes('app.daytona.io/api/sandbox')) {
      return Response.json([{ id: 'sb-1' }, { id: 'sb-2' }], { status: 200 });
    }
    if (u.includes('api.e2b.dev/sandboxes')) {
      assert.equal(init.headers['X-API-Key'], tokenFixture('e2b'));
      return Response.json([{ sandboxID: 'e2b-1' }], { status: 200 });
    }
    if (u.includes('api.snapdeploy.io/v1/containers')) {
      return Response.json({ containers: [{ id: 'c1' }] }, { status: 200 });
    }
    if (u.includes('api.turso.tech/v1/organizations/acme/databases')) {
      return Response.json({ databases: [{ name: 'db1' }, { name: 'db2' }, { name: 'db3' }] }, { status: 200 });
    }
    if (u.includes('api.turso.tech/v1/organizations')) {
      return Response.json([{ slug: 'acme', name: 'Acme Org' }], { status: 200 });
    }
    if (u.includes('oraclecloud.com/20160918/tenancies')) {
      return Response.json({ id: 'ocid1.tenancy.oc1..test', name: 'oci-free-tenancy' }, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const modalProbe = await discoverProviderIdentity({ provider: 'modal', alias: 'M1', token: tokenFixture('ak') }, mockFetcher);
  assert.equal(modalProbe.ok, true);
  assert.equal(modalProbe.verifiedIdentity, 'modal-main');
  const modalUsage = await fetchProviderUsageSnapshot({ provider: 'modal', alias: 'M1', token: tokenFixture('ak'), capability: 'compute' }, mockFetcher);
  assert.equal(modalUsage.quota_total, 30);
  assert.equal(modalUsage.quota_remaining, null);
  assert.equal(modalUsage.confidence, 'unavailable');

  const e2bProbe = await discoverProviderIdentity({ provider: 'e2b', alias: 'E1', token: tokenFixture('e2b') }, mockFetcher);
  assert.equal(e2bProbe.ok, true);
  const e2bUsage = await fetchProviderUsageSnapshot({ provider: 'e2b', alias: 'E1', token: tokenFixture('e2b'), capability: 'vm' }, mockFetcher);
  assert.equal(e2bUsage.quota_total, 100);
  assert.equal(e2bUsage.quota_remaining, null);
  assert.equal(e2bUsage.concurrency_remaining, 19);
  assert.equal(e2bUsage.confidence, 'unavailable');

  const tursoUsage = await fetchProviderUsageSnapshot({ provider: 'turso', alias: 'T1', token: tokenFixture('turso'), capability: 'storage' }, mockFetcher);
  assert.equal(tursoUsage.quota_total, 500);
  assert.equal(tursoUsage.quota_used, 3);
  assert.equal(tursoUsage.quota_remaining, 497);
  assert.equal(tursoUsage.confidence, 'fresh');

  const daytonaProbe = await discoverProviderIdentity({ provider: 'daytona', alias: 'D1', token: tokenFixture('dtn') }, mockFetcher);
  assert.equal(daytonaProbe.ok, true);
  const blaxelProbe = await discoverProviderIdentity({ provider: 'blaxel', alias: 'B1', token: tokenFixture('bl') }, mockFetcher);
  assert.equal(blaxelProbe.ok, true);
  const snapProbe = await discoverProviderIdentity({ provider: 'snapdeploy', alias: 'S1', token: tokenFixture('snap') }, mockFetcher);
  assert.equal(snapProbe.ok, true);
  const ociProbe = await discoverProviderIdentity({ provider: 'oracle_cloud', alias: 'O1', token: tokenFixture('oci') }, mockFetcher);
  assert.equal(ociProbe.ok, true);
  assert.equal(ociProbe.verifiedIdentity, 'oci-free-tenancy');
});

test('Graceful availability filtering skips unconfigured providers (0 accounts) without throwing or blocking', () => {
  // Empty account list never throws
  const emptyCompute = routeComputeExecution([], { capability: 'compute' }, NOW);
  assert.equal(emptyCompute.selected, null);
  assert.deepEqual(emptyCompute.gross_provider_pools, {});

  const emptyPlan = buildFmrlCloudWorkspacePlan([], { repository: 'dinilmusick/ATAX', nowMs: NOW });
  assert.equal(emptyPlan.readyPlanesCount, 0);
  assert.equal(emptyPlan.localMachineWorkspace.selectedPlane, 'none');

  // Only 1 provider configured (e.g. e2b): all other unconfigured providers are cleanly skipped
  const singleAcc = [makeAccount('e2b', 'E2B_MAIN', { remaining: 95, total: 100 })];
  const routed = routeComputeExecution(singleAcc, { capability: 'compute' }, NOW);
  assert.equal(routed.selected.provider, 'e2b');
  assert.equal(routed.selected.alias, 'E2B_MAIN');
  assert.equal(routed.service_tier, 'cloud_sandbox');
  assert.equal(routed.cloud_first_applied, true);
  assert.equal(routed.local_compute_minimized, true);
});

test('Gross usage aggregation across multiple accounts rewards abundant multi-account pools and rotates across all accounts', () => {
  // 3 Modal accounts ($30 each = $90 gross pool) vs 1 E2B account ($100 single pool, same 90% ratio)
  const accounts = [
    makeAccount('modal', 'MODAL_A', { remaining: 27, total: 30 }),
    makeAccount('modal', 'MODAL_B', { remaining: 27, total: 30 }),
    makeAccount('modal', 'MODAL_C', { remaining: 27, total: 30 }),
    makeAccount('e2b', 'E2B_ONLY', { remaining: 90, total: 100 }),
  ];

  const decision = selectBestAccountForCapability(accounts, 'compute', {}, NOW);
  assert.equal(decision.selected.provider, 'modal');
  assert.equal(decision.gross_provider_pool.provider, 'modal');
  assert.equal(decision.gross_provider_pool.eligible_accounts, 3);
  assert.equal(decision.gross_provider_pool.gross_quota_total, 90);
  assert.equal(decision.gross_provider_pool.gross_quota_remaining, 81);
  assert.ok(decision.gross_provider_pool.pool_abundance_factor > decision.gross_provider_pools.e2b.pool_abundance_factor);

  // Rotation across the 3 Modal accounts spreads dispatches evenly as each is used
  const state = createAccountRotatorState();
  const picks = [];
  for (let i = 0; i < 3; i += 1) {
    const sel = selectRotatedAccount(accounts, 'compute', { provider: 'modal' }, { state, nowMs: NOW + i * 1000 });
    assert.ok(sel.selected);
    picks.push(sel.selected.alias);
    harvestProviderResponseHeaders(state, 'modal', sel.selected.alias, { statusCode: 200, nowMs: NOW + i * 1000 });
  }
  assert.deepEqual(new Set(picks), new Set(['MODAL_A', 'MODAL_B', 'MODAL_C']));

  // CI quota map also aggregates gross multi-account pool capacity
  const ciAccounts = [
    makeAccount('circleci', 'CC_1', { remaining: 25000, total: 30000 }),
    makeAccount('circleci', 'CC_2', { remaining: 28000, total: 30000 }),
    makeAccount('circleci', 'CC_3', { remaining: 29000, total: 30000 }),
  ];
  const ciMap = buildCiQuotaMap(ciAccounts, { visibility: 'private', sourceProvider: 'github' }, { nowMs: NOW });
  const ccSummary = ciMap.by_provider.find((p) => p.provider === 'circleci');
  assert.ok(ccSummary);
  assert.equal(ccSummary.eligible_accounts, 3);
  assert.equal(ccSummary.gross_quota_total, 90000);
  assert.equal(ccSummary.gross_quota_remaining, 82000);
  assert.equal(ccSummary.service_tier, 'abundant_ci');
  assert.ok(ccSummary.pool_abundance_factor > 1.25);

  // computeGrossProviderPools handles mixed pools cleanly
  const pools = computeGrossProviderPools(decision.candidates, 'compute');
  assert.equal(pools.modal.eligible_accounts, 3);
  assert.equal(pools.e2b.eligible_accounts, 1);
});

test('Service-type scarcity routing protects scarce interactive cloud and minimizes local compute', () => {
  // 1. Compute / container selection: Tier 1 abundant_serverless > Tier 2 cloud_sandbox > Tier 3 scarce_interactive_cloud > Tier 4 local_compute
  const mixedCompute = [
    makeAccount('local_daemon', 'MAC_MINI', { remaining: 100, total: 100 }),
    makeAccount('oracle_cloud', 'OCI_1', { remaining: 3000, total: 3000 }),
    makeAccount('modal', 'MODAL_1', { remaining: 30, total: 30 }),
    makeAccount('snapdeploy', 'SNAP_1', { remaining: 100, total: 100 }),
  ];
  const tier1Pick = routeComputeExecution(mixedCompute, { capability: 'compute' }, NOW);
  assert.equal(tier1Pick.selected.provider, 'snapdeploy');
  assert.equal(tier1Pick.service_tier, 'abundant_serverless');
  assert.equal(tier1Pick.cloud_first_applied, true);
  assert.equal(tier1Pick.local_compute_minimized, true);

  // Without Tier 1 -> picks Tier 2 cloud_sandbox (Modal) over Tier 3 Oracle Cloud and Tier 4 local_daemon
  const tier2Pick = routeComputeExecution(mixedCompute.filter((a) => a.provider !== 'snapdeploy'), { capability: 'compute' }, NOW);
  assert.equal(tier2Pick.selected.provider, 'modal');
  assert.equal(tier2Pick.service_tier, 'cloud_sandbox');

  // Without Tier 1 & Tier 2 -> picks Tier 3 scarce_interactive_cloud (Oracle Cloud) over Tier 4 local_daemon
  const tier3Pick = routeComputeExecution(
    mixedCompute.filter((a) => a.provider !== 'snapdeploy' && a.provider !== 'modal'),
    { capability: 'compute' },
    NOW,
  );
  assert.equal(tier3Pick.selected.provider, 'oracle_cloud');
  assert.equal(tier3Pick.service_tier, 'scarce_interactive_cloud');
  assert.equal(tier3Pick.local_compute_minimized, true);

  // 2. Interactive cloud_shell: Tier 2 Daytona beats Tier 3 scarce Google Cloud Shell
  const shellAccounts = [
    makeAccount('google_cloud', 'GCP_1', { remaining: 50, total: 50 }),
    makeAccount('daytona', 'DAYTONA_1', { remaining: 200, total: 200 }),
  ];
  const shellPick = routeComputeExecution(shellAccounts, { capability: 'cloud_shell' }, NOW);
  assert.equal(shellPick.selected.provider, 'daytona');
  assert.equal(shellPick.service_tier, 'cloud_sandbox');

  // 3. Explicit requiresLocalOnly pins Tier 4 local_daemon even when abundant cloud providers exist
  const localOnlyPick = routeComputeExecution(mixedCompute, { capability: 'compute', requiresLocalOnly: true }, NOW);
  assert.equal(localOnlyPick.selected.provider, 'local_daemon');
  assert.equal(localOnlyPick.service_tier, 'local_compute');
  assert.equal(localOnlyPick.cloud_first_applied, false);
  assert.equal(localOnlyPick.local_compute_minimized, false);

  // 4. FMRL local_machine_cli with Daytona + Codespaces + online local worker picks Daytona (Tier 2),
  //    falls back to Codespaces (Tier 3) when Daytona is gone, and only touches local_daemon (Tier 4) when all cloud is gone
  const onlineWorkers = [
    { worker_id: 'local-mac-1', hostname: 'mac.local', platform: 'darwin', arch: 'x64', cpus: 8, status: 'idle', online: true, capabilities: ['git', 'node'] },
  ];
  const withDaytona = buildLocalMachineWorkspacePlan(
    [makeAccount('daytona', 'D1', { remaining: 180, total: 200 }), makeAccount('github', 'GH1')],
    { repository: 'dinilmusick/ATAX', localWorkers: onlineWorkers, nowMs: NOW },
  );
  assert.equal(withDaytona.selectedPlane, 'cloud_sandbox');
  assert.equal(withDaytona.selectedCloudSandbox.provider, 'daytona');
  assert.equal(withDaytona.codespacesTokensSaved, true);
  assert.equal(withDaytona.local_compute_minimized, true);

  const withoutDaytona = buildLocalMachineWorkspacePlan(
    [makeAccount('github', 'GH1')],
    { repository: 'dinilmusick/ATAX', localWorkers: onlineWorkers, nowMs: NOW },
  );
  assert.equal(withoutDaytona.selectedPlane, 'github_codespaces');
  assert.equal(withoutDaytona.service_tier, 'scarce_interactive_cloud');
  assert.equal(withoutDaytona.local_compute_minimized, true);

  const noCloudAtAll = buildLocalMachineWorkspacePlan(
    [],
    { repository: 'dinilmusick/ATAX', localWorkers: onlineWorkers, nowMs: NOW },
  );
  assert.equal(noCloudAtAll.selectedPlane, 'local_daemon');
  assert.equal(noCloudAtAll.selectedTier, 'TIER_4_LOCAL_COMPUTE');
  assert.equal(noCloudAtAll.fallbackUsed, true);
});
