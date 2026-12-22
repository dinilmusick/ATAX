/**
 * End-to-End Test Suite: Gitea, Buildkite, Semaphore, and AppVeyor
 *
 * Verifies:
 *  1. Provider manifests, capability contracts, service tiers, and UI catalog grouping
 *  2. Env credential discovery & account ID mapping
 *  3. Upstream identity probing & auth header schemes (mocked fetch)
 *  4. Usage snapshots, remote CI dispatch, and remote CI inspection (mocked fetch)
 *  5. Gitea repository backup validation & HEAD ref inspection (and CI-only backup rejection)
 *  6. Ferna contract registration & selectFernaCiTarget Gravity routing
 *  7. Gravity Engine integration across Ferna (ferna.furnace.v1), Terra (terra.burrow.v1),
 *     general Techne compute hard exclusions, and Hydra storage exclusions
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getProviderManifest,
  listProviderManifests,
  resolveAccountCapabilities,
  resolveServiceTier,
} from './provider-manifests.mjs';
import { buildUnifiedAccounts } from './provider-accounts.mjs';
import { discoverProviderIdentity } from './provider-identity.mjs';
import {
  fetchProviderUsageSnapshot,
  dispatchRemoteCi,
  inspectRemoteCi,
} from './provider-adapters.mjs';
import {
  validateBackupPolicy,
  inspectRepositoryRef,
} from './backup-service.mjs';
import {
  SUPPORTED_CI_PROVIDERS,
  detectPushMirrorCiBridge,
  buildCiAccountInventory,
} from './ci-allocator.mjs';
import {
  FERNA_CI_ROUTING_ORDER,
  selectFernaCiTarget,
} from './buildkite-ci.mjs';
import {
  routeCicdExecution,
  GRAVITY_STORAGE_EXCLUDED_PROVIDERS,
} from './gravity-router.mjs';
import { createAccountPoolResourceSource } from './gravity-resource-sources.mjs';
import {
  GRAVITY_REPO_HOST_CI_PROVIDERS,
  GRAVITY_DOMAIN_PROFILES,
  evaluateGravityHardExclusions,
  createAtaxGravityEngine,
} from '../../shared/gravity-policy.mjs';
import {
  FERNA_PROVIDER_CATALOG,
  FERNA_FMRL_POLICY,
  normalizeFernaProvider,
  mapVaultProviderToFernaProviders,
  isSoftwareDevelopmentCapability,
} from '../../shared/elements/ferna/contract.mjs';

function mockJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

// ---------------------------------------------------------------------------
// 1. Manifests, Capabilities & Service Tier Registration
// ---------------------------------------------------------------------------
test('manifests for gitea, buildkite, semaphore, and appveyor are registered with accurate capabilities', () => {
  const gitea = getProviderManifest('gitea');
  assert.ok(gitea, 'gitea manifest missing');
  assert.equal(gitea.label, 'Gitea');
  assert.equal(gitea.repository_model, 'native_git_host');
  assert.ok(gitea.capabilities.includes('repository'));
  assert.ok(gitea.capabilities.includes('ci_cd'));
  assert.ok(gitea.capabilities.includes('backup_mirror'));
  assert.equal(resolveServiceTier('gitea', 'ci_cd'), 'abundant_ci');

  for (const id of ['buildkite', 'semaphore', 'appveyor']) {
    const m = getProviderManifest(id);
    assert.ok(m, `${id} manifest missing`);
    assert.equal(m.repository_model, 'none');
    assert.ok(m.capabilities.includes('ci_cd'));
    assert.equal(Boolean(m.capability_contracts?.repository?.supported), false);
    assert.equal(resolveServiceTier(id, 'ci_cd'), 'abundant_ci');
    assert.ok(SUPPORTED_CI_PROVIDERS.includes(id), `${id} must be in SUPPORTED_CI_PROVIDERS`);
  }
  assert.ok(SUPPORTED_CI_PROVIDERS.includes('gitea'));

  const repoIds = listProviderManifests('repository').map((m) => m.provider_id);
  assert.ok(repoIds.includes('gitea'));
  assert.ok(!repoIds.includes('buildkite'));
  assert.ok(!repoIds.includes('semaphore'));
  assert.ok(!repoIds.includes('appveyor'));

  // Capability resolution
  const bkCaps = resolveAccountCapabilities('buildkite', { metadata: { self_hosted_agents: 2 } });
  assert.equal(bkCaps.ci_cd.supported, true);
  assert.equal(bkCaps.ci_cd.default_monthly_quota, 5000);

  const giteaSelfHosted = resolveAccountCapabilities('gitea', { metadata: { self_hosted_runners: true } });
  assert.equal(giteaSelfHosted.ci_cd.supported, true);
  assert.equal(giteaSelfHosted.ci_cd.default_monthly_quota, null);
});

// ---------------------------------------------------------------------------
// 2. Environment Account Discovery
// ---------------------------------------------------------------------------
test('buildUnifiedAccounts discovers Gitea, Buildkite, Semaphore, and AppVeyor credentials from env', () => {
  const env = {
    MCP_SHARED_TOKEN_SHA256: 'abc123',
    GITEA_TOKEN_PRIMARY: 'gitea_secret_1',
    GITEA_OWNER_PRIMARY: 'dinil',
    BUILDKITE_TOKEN_MAIN: 'bkua_secret_2',
    BUILDKITE_ORG_MAIN: 'atax-org',
    SEMAPHORE_KEY_CI: 'sem_secret_3',
    SEMAPHORE_ORG_CI: 'atax-sem',
    APPVEYOR_TOKEN_WIN: 'av_secret_4',
    APPVEYOR_ACCOUNT_WIN: 'atax-av',
  };
  const principal = { authMethod: 'shared', id: 'atax-mcp-operator' };
  const accounts = buildUnifiedAccounts(env, principal);
  const byProv = Object.fromEntries(accounts.map((a) => [a.provider, a]));

  assert.equal(byProv.gitea?.alias, 'PRIMARY');
  assert.equal(byProv.gitea?.accountId, 'dinil');
  assert.equal(byProv.buildkite?.alias, 'MAIN');
  assert.equal(byProv.buildkite?.accountId, 'atax-org');
  assert.equal(byProv.semaphore?.alias, 'CI');
  assert.equal(byProv.semaphore?.accountId, 'atax-sem');
  assert.equal(byProv.appveyor?.alias, 'WIN');
  assert.equal(byProv.appveyor?.accountId, 'atax-av');
});

// ---------------------------------------------------------------------------
// 3. Identity Probing & Auth Schemes
// ---------------------------------------------------------------------------
test('discoverProviderIdentity verifies Gitea, Buildkite, Semaphore, and AppVeyor with proper auth headers', async () => {
  const seenAuth = {};
  const mockFetch = async (url, init = {}) => {
    const auth = init?.headers?.Authorization || '';
    if (url.includes('gitea.com/api/v1/user/orgs')) {
      return mockJsonResponse([{ id: 10, username: 'atax-gitea', full_name: 'ATAX Gitea' }]);
    }
    if (url.includes('gitea.com/api/v1/user')) {
      seenAuth.gitea = auth;
      return mockJsonResponse({ id: 42, login: 'dinil-gt', full_name: 'Dinil GT', email: 'dinil@example.com' });
    }
    if (url.includes('api.buildkite.com/v2/user')) {
      seenAuth.buildkite = auth;
      return mockJsonResponse({ id: 'bk-u-1', name: 'Dinil BK', email: 'bk@example.com' });
    }
    if (url.includes('api.buildkite.com/v2/organizations')) {
      return mockJsonResponse([{ id: 'bk-o-1', slug: 'atax-bk', name: 'ATAX BK' }]);
    }
    if (url.includes('atax-sem.semaphoreci.com/api/v1alpha/projects')) {
      seenAuth.semaphore = auth;
      return mockJsonResponse([{ metadata: { id: 'p1', name: 'atax', owner_id: 'sem-owner-1' } }]);
    }
    if (url.includes('ci.appveyor.com/api/projects')) {
      seenAuth.appveyor = auth;
      return mockJsonResponse([{ accountId: 9001, accountName: 'atax-av', slug: 'atax-web' }]);
    }
    return mockJsonResponse({ message: 'Not found' }, 404);
  };

  const gt = await discoverProviderIdentity(
    { provider: 'gitea', alias: 'PRIMARY', token: 'gt-tok-123' },
    mockFetch
  );
  assert.equal(gt.ok, true);
  assert.equal(seenAuth.gitea, 'token gt-tok-123');
  assert.equal(gt.verifiedIdentity, 'dinil-gt');

  const bk = await discoverProviderIdentity(
    { provider: 'buildkite', alias: 'MAIN', token: 'bk-tok-123' },
    mockFetch
  );
  assert.equal(bk.ok, true);
  assert.equal(seenAuth.buildkite, 'Bearer bk-tok-123');
  assert.equal(bk.verifiedIdentity, 'atax-bk');

  const sem = await discoverProviderIdentity(
    { provider: 'semaphore', alias: 'CI', token: 'sem-tok-123', metadata: { org_slug: 'atax-sem' } },
    mockFetch
  );
  assert.equal(sem.ok, true);
  assert.equal(seenAuth.semaphore, 'Token sem-tok-123');
  assert.equal(sem.verifiedIdentity, 'atax-sem');

  const av = await discoverProviderIdentity(
    { provider: 'appveyor', alias: 'WIN', token: 'av-tok-123' },
    mockFetch
  );
  assert.equal(av.ok, true);
  assert.equal(seenAuth.appveyor, 'Bearer av-tok-123');
  assert.equal(av.verifiedIdentity, 'atax-av');
});

// ---------------------------------------------------------------------------
// 4. Usage Snapshots, CI Dispatch & CI Inspection
// ---------------------------------------------------------------------------
test('provider adapters fetch usage, dispatch CI, and inspect runs for Buildkite, Semaphore, AppVeyor, and Gitea', async () => {
  const mockFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    // Buildkite
    if (url.includes('api.buildkite.com/v2/organizations/atax-bk/agents')) {
      return mockJsonResponse([{ id: 'a1', connection_state: 'connected' }, { id: 'a2', connection_state: 'connected' }]);
    }
    if (url.includes('api.buildkite.com/v2/organizations/atax-bk/pipelines/core/builds') && method === 'POST') {
      return mockJsonResponse({ id: 'bk-build-uuid', number: 17, state: 'scheduled', web_url: 'https://buildkite.com/atax-bk/core/builds/17' }, 201);
    }
    if (url.includes('api.buildkite.com/v2/organizations/atax-bk/pipelines/core/builds/17') && method === 'GET') {
      return mockJsonResponse({ id: 'bk-build-uuid', number: 17, state: 'passed', web_url: 'https://buildkite.com/atax-bk/core/builds/17' });
    }
    // Semaphore
    if (url.includes('atax-sem.semaphoreci.com/api/v1alpha/projects')) {
      return mockJsonResponse([{ metadata: { id: 'proj-1' } }]);
    }
    if (url.includes('atax-sem.semaphoreci.com/api/v1alpha/plumber-workflows') && method === 'POST') {
      return mockJsonResponse({ workflow_id: 'wf-1', ppl_id: 'ppl-1' }, 200);
    }
    if (url.includes('atax-sem.semaphoreci.com/api/v1alpha/pipelines/ppl-1') && method === 'GET') {
      return mockJsonResponse({ pipeline: { state: 'done', result: 'passed' } });
    }
    // AppVeyor
    if (url.includes('ci.appveyor.com/api/projects') && method === 'GET' && !url.includes('/build/')) {
      return mockJsonResponse([{ accountName: 'atax-av', slug: 'atax-web' }]);
    }
    if (url.includes('ci.appveyor.com/api/builds') && method === 'POST') {
      return mockJsonResponse({ buildId: 501, buildNumber: 12, version: '1.0.12', status: 'queued' }, 200);
    }
    if (url.includes('ci.appveyor.com/api/projects/atax-av/atax-web/build/1.0.12') && method === 'GET') {
      return mockJsonResponse({ build: { buildId: 501, status: 'success' } });
    }
    // Gitea
    if (url.endsWith('/api/v1/user')) {
      return mockJsonResponse({ id: 42, login: 'dinil-gt' });
    }
    if (url.includes('/actions/workflows/ci.yml/dispatches') && method === 'POST') {
      return mockJsonResponse({ id: 9901 }, 204);
    }
    if (url.includes('/actions/tasks') && method === 'GET') {
      return mockJsonResponse({ workflow_runs: [{ id: 9901, status: 'success', url: 'https://gitea.com/dinil-gt/demo/actions/runs/9901' }] });
    }
    return mockJsonResponse({ message: `Unmocked ${method} ${url}` }, 404);
  };

  // Usage snapshots
  const bkUsage = await fetchProviderUsageSnapshot(
    { provider: 'buildkite', alias: 'MAIN', token: 't', metadata: { org_slug: 'atax-bk' }, capability: 'ci_cd' },
    mockFetch
  );
  assert.equal(bkUsage.unit, 'jobs');
  assert.equal(bkUsage.concurrency_remaining, 2);

  const semUsage = await fetchProviderUsageSnapshot(
    { provider: 'semaphore', alias: 'CI', token: 't', metadata: { org_slug: 'atax-sem' }, capability: 'ci_cd' },
    mockFetch
  );
  assert.equal(semUsage.unit, 'minutes');
  assert.equal(semUsage.quota_total, 1300);

  const avUsage = await fetchProviderUsageSnapshot(
    { provider: 'appveyor', alias: 'WIN', token: 't', capability: 'ci_cd' },
    mockFetch
  );
  assert.equal(avUsage.unit, 'minutes');
  assert.equal(avUsage.quota_total, 1000);

  const gtUsage = await fetchProviderUsageSnapshot(
    { provider: 'gitea', alias: 'PRIMARY', token: 't', capability: 'ci_cd' },
    mockFetch
  );
  assert.equal(gtUsage.unit, 'minutes');
  assert.equal(gtUsage.quota_total, 2000);

  // Dispatch + Inspect for all 4
  const bkDispatched = await dispatchRemoteCi(
    { tier: 'B_EXTERNAL_CI', selected: { provider: 'buildkite', alias: 'MAIN' } },
    { token: 't', metadata: { org_slug: 'atax-bk', default_pipeline_slug: 'core' } },
    { branch: 'main' },
    mockFetch
  );
  assert.equal(bkDispatched.provider, 'buildkite');
  assert.equal(bkDispatched.external_run_id, '17');
  const bkInspected = await inspectRemoteCi(bkDispatched, { token: 't', metadata: { org_slug: 'atax-bk', default_pipeline_slug: 'core' } }, mockFetch);
  assert.equal(bkInspected.status, 'passed');

  const semDispatched = await dispatchRemoteCi(
    { tier: 'B_EXTERNAL_CI', selected: { provider: 'semaphore', alias: 'CI' } },
    { token: 't', metadata: { org_slug: 'atax-sem', project_id: 'proj-1' } },
    { branch: 'main' },
    mockFetch
  );
  assert.equal(semDispatched.provider, 'semaphore');
  const semInspected = await inspectRemoteCi(semDispatched, { token: 't', metadata: { org_slug: 'atax-sem' } }, mockFetch);
  assert.equal(semInspected.conclusion, 'passed');

  const avDispatched = await dispatchRemoteCi(
    { tier: 'B_EXTERNAL_CI', selected: { provider: 'appveyor', alias: 'WIN' } },
    { token: 't', metadata: { account_name: 'atax-av', project_slug: 'atax-web' } },
    { branch: 'main' },
    mockFetch
  );
  assert.equal(avDispatched.provider, 'appveyor');
  const avInspected = await inspectRemoteCi(avDispatched, { token: 't', metadata: { account_name: 'atax-av', project_slug: 'atax-web' } }, mockFetch);
  assert.equal(avInspected.status, 'success');

  const gtDispatched = await dispatchRemoteCi(
    { tier: 'B_EXTERNAL_CI', selected: { provider: 'gitea', alias: 'PRIMARY' } },
    { token: 't', metadata: {} },
    { repository: 'dinil-gt/demo', branch: 'main' },
    mockFetch
  );
  assert.equal(gtDispatched.provider, 'gitea');
  const gtInspected = await inspectRemoteCi(gtDispatched, { token: 't', metadata: {} }, mockFetch);
  assert.equal(gtInspected.status, 'success');
});

// ---------------------------------------------------------------------------
// 5. Gitea Backup Mirroring & CI-only Backup Rejection
// ---------------------------------------------------------------------------
test('Gitea is valid for repository backup & ref inspection, while Buildkite/Semaphore/AppVeyor are rejected', async () => {
  const validPolicy = validateBackupPolicy({
    name: 'GitHub to Gitea Mirror',
    source: { provider: 'github', alias: 'PRIMARY', repository: 'dinil/demo', branch: 'main', visibility: 'private' },
    destinations: [{ provider: 'gitea', alias: 'PRIMARY', repository: 'dinil/demo-mirror', branch: 'main', visibility: 'private' }],
    visibilityPolicy: 'private_only',
  });
  assert.equal(validPolicy.valid, true, `Expected valid Gitea backup policy, got errors: ${validPolicy.errors.join(', ')}`);

  for (const ciOnly of ['buildkite', 'semaphore', 'appveyor']) {
    const invalid = validateBackupPolicy({
      name: `Invalid ${ciOnly} backup`,
      source: { provider: 'github', alias: 'PRIMARY', repository: 'dinil/demo', branch: 'main', visibility: 'private' },
      destinations: [{ provider: ciOnly, alias: 'PRIMARY', repository: 'dinil/demo-mirror', branch: 'main', visibility: 'private' }],
    });
    assert.equal(invalid.valid, false, `${ciOnly} must NOT be accepted as a backup destination`);
  }

  const ref = await inspectRepositoryRef(
    { provider: 'gitea', alias: 'PRIMARY', repository: 'dinil/demo-mirror', branch: 'main' },
    { token: 'gt-secret', metadata: {} },
    async (url) => {
      if (url.endsWith('/branches/main')) {
        return mockJsonResponse({ commit: { id: 'abcdef1234567890' } });
      }
      return mockJsonResponse({ private: true, default_branch: 'main' });
    }
  );
  assert.equal(ref.ok, true);
  assert.equal(ref.sha, 'abcdef1234567890');
  assert.equal(ref.visibility, 'private');

  // Push-mirror CI bridge includes Gitea
  const bridge = detectPushMirrorCiBridge(
    [{ provider: 'gitea', alias: 'PRIMARY', enabled: true }],
    { sourceProvider: 'github', repository: 'dinil/demo' }
  );
  assert.equal(bridge.available, true);
  assert.equal(bridge.bridgeTargets[0].provider, 'gitea');
});

// ---------------------------------------------------------------------------
// 6. Ferna Contract & Multi-CI Target Selection
// ---------------------------------------------------------------------------
test('Ferna contract and selectFernaCiTarget recognize Buildkite, Semaphore, AppVeyor, Azure DevOps, and Gitea', () => {
  for (const key of ['buildkite', 'semaphore', 'appveyor', 'azure_devops', 'gitea_actions']) {
    assert.ok(FERNA_PROVIDER_CATALOG[key], `FERNA_PROVIDER_CATALOG missing ${key}`);
    assert.equal(FERNA_PROVIDER_CATALOG[key].category, 'ci');
  }
  assert.equal(normalizeFernaProvider('gitea'), 'gitea_actions');
  assert.equal(normalizeFernaProvider('semaphore_ci'), 'semaphore');
  assert.equal(normalizeFernaProvider('appveyor_ci'), 'appveyor');
  assert.equal(normalizeFernaProvider('buildkite_cloud'), 'buildkite');
  assert.equal(mapVaultProviderToFernaProviders('gitea')[0]?.id, 'gitea_actions');
  assert.equal(isSoftwareDevelopmentCapability({ name: 'Run Semaphore CI suite' }), true);
  assert.equal(isSoftwareDevelopmentCapability({ name: 'AppVeyor Windows build' }), true);
  assert.equal(isSoftwareDevelopmentCapability({ name: 'Gitea Actions workflow' }), true);

  for (const p of ['buildkite_remote_agent', 'buildkite_cloud', 'semaphore', 'appveyor', 'azure_devops', 'gitea_actions']) {
    assert.ok(FERNA_CI_ROUTING_ORDER.includes(p), `FERNA_CI_ROUTING_ORDER missing ${p}`);
  }
  assert.ok(FERNA_FMRL_POLICY.preferredCiProviders.includes('semaphore'));
  assert.ok(FERNA_FMRL_POLICY.preferredCiProviders.includes('appveyor'));
  assert.ok(FERNA_FMRL_POLICY.preferredCiProviders.includes('gitea_actions'));

  // Routing order fallback verification
  const semPick = selectFernaCiTarget({
    ciAccounts: [
      { provider: 'semaphore', alias: 'SEM1', enabled: true, lastProbeOk: true },
      { provider: 'github', alias: 'GH1', enabled: true, lastProbeOk: true },
    ],
  });
  assert.equal(semPick.provider, 'semaphore');
  assert.equal(semPick.tier, 'B_EXTERNAL_CI_SEMAPHORE');

  const avPick = selectFernaCiTarget({
    ciAccounts: [
      { provider: 'appveyor', alias: 'AV1', enabled: true, lastProbeOk: true },
      { provider: 'github', alias: 'GH1', enabled: true, lastProbeOk: true },
    ],
  });
  assert.equal(avPick.provider, 'appveyor');
  assert.equal(avPick.tier, 'B_EXTERNAL_CI_APPVEYOR');

  const gtPick = selectFernaCiTarget({
    ciAccounts: [
      { provider: 'gitea', alias: 'GT1', enabled: true, lastProbeOk: true },
      { provider: 'github', alias: 'GH1', enabled: true, lastProbeOk: true },
    ],
  });
  assert.equal(gtPick.provider, 'gitea');
  assert.equal(gtPick.tier, 'B_EXTERNAL_CI_GITEA');
});

// ---------------------------------------------------------------------------
// 7. Gravity Engine End-to-End (Ferna + Terra + Hard Exclusions)
// ---------------------------------------------------------------------------
test('Gravity Engine routes Buildkite, Semaphore, AppVeyor, and Gitea in Ferna while hard-excluding them in Terra and general Techne compute', async () => {
  // Policy registration checks
  // Non-repository CI providers are eligible for general compute & Ferna, but excluded from Terra Burrow persistent hosting
  for (const p of ['buildkite', 'semaphore', 'appveyor']) {
    assert.ok(!GRAVITY_REPO_HOST_CI_PROVIDERS.includes(p), `${p} is non-repo CI, not repo-host CI`);
    assert.ok(GRAVITY_DOMAIN_PROFILES.ferna_furnace.providerPreferenceOrder.includes(p), `${p} must be in ferna_furnace preference order`);
    assert.ok(GRAVITY_DOMAIN_PROFILES.terra_burrow.excludedProviders.includes(p), `${p} must be excluded from terra_burrow`);
    const terraGate = evaluateGravityHardExclusions({ domain: 'terra_burrow', provider: p });
    assert.equal(terraGate.allowed, false, `${p} must be blocked from terra_burrow`);
  }
  // Repository-hosted CI (Gitea / Gitea Actions) is blocked from general Techne compute and Terra Burrow
  for (const p of ['gitea', 'gitea_actions']) {
    assert.ok(GRAVITY_REPO_HOST_CI_PROVIDERS.includes(p), `${p} must be in GRAVITY_REPO_HOST_CI_PROVIDERS`);
    assert.ok(GRAVITY_DOMAIN_PROFILES.terra_burrow.excludedProviders.includes(p), `${p} must be excluded from terra_burrow`);
    const generalComputeGate = evaluateGravityHardExclusions({
      domain: 'ferna_furnace',
      provider: p,
      isGeneralTechneCompute: true,
    });
    assert.equal(generalComputeGate.allowed, false, `${p} must be blocked from general Techne compute`);
    assert.equal(generalComputeGate.code, 'GRAVITY_HARD_EXCLUSION_REPO_HOST_CI');
    const terraGate = evaluateGravityHardExclusions({ domain: 'terra_burrow', provider: p });
    assert.equal(terraGate.allowed, false, `${p} must be blocked from terra_burrow`);
  }

  // Storage hard exclusions: CI-only excluded, Gitea Git repo allowed
  for (const ciOnly of ['buildkite', 'semaphore', 'appveyor', 'gitea_actions']) {
    assert.ok(GRAVITY_STORAGE_EXCLUDED_PROVIDERS.includes(ciOnly), `${ciOnly} must be excluded from Hydra storage`);
  }
  assert.ok(!GRAVITY_STORAGE_EXCLUDED_PROVIDERS.includes('gitea'), 'gitea must remain valid for Hydra Git storage');

  // Gravity Router CI/CD Tier B selection across Buildkite, Semaphore, AppVeyor
  const accounts = [
    {
      provider: 'buildkite',
      alias: 'BK1',
      enabled: true,
      health: { ok: true, authVerified: true, state: 'healthy' },
      usageSnapshots: { ci_cd: { quota_total: 1000, quota_used: 100, quota_remaining: 900, unit: 'jobs', confidence: 'fresh', observed_at: new Date().toISOString() } },
    },
    {
      provider: 'semaphore',
      alias: 'SEM1',
      enabled: true,
      health: { ok: true, authVerified: true, state: 'healthy' },
      usageSnapshots: { ci_cd: { quota_total: 1300, quota_used: 50, quota_remaining: 1250, unit: 'minutes', confidence: 'fresh', observed_at: new Date().toISOString() } },
    },
    {
      provider: 'appveyor',
      alias: 'AV1',
      enabled: true,
      health: { ok: true, authVerified: true, state: 'healthy' },
      usageSnapshots: { ci_cd: { quota_total: 1000, quota_used: 200, quota_remaining: 800, unit: 'minutes', confidence: 'fresh', observed_at: new Date().toISOString() } },
    },
    {
      provider: 'gitea',
      alias: 'GT1',
      enabled: true,
      health: { ok: true, authVerified: true, state: 'healthy' },
      usageSnapshots: { ci_cd: { quota_total: 2000, quota_used: 100, quota_remaining: 1900, unit: 'minutes', confidence: 'fresh', observed_at: new Date().toISOString() } },
    },
  ];

  // External GitHub repo -> Tier B selects among Buildkite/Semaphore/AppVeyor (Gitea requires native/mirrored Gitea repo)
  const ghCiRoute = routeCicdExecution(accounts, {
    sourceProvider: 'github',
    visibility: 'private',
    requireRemoteEvidence: true,
  });
  assert.equal(ghCiRoute.tier, 'B_EXTERNAL_CI');
  assert.ok(['buildkite', 'semaphore', 'appveyor'].includes(ghCiRoute.selected.provider));

  // Native Gitea repo -> Tier B selects Gitea Actions
  const giteaCiRoute = routeCicdExecution(
    [accounts[3]],
    {
      sourceProvider: 'gitea',
      visibility: 'private',
      requireRemoteEvidence: true,
    }
  );
  assert.equal(giteaCiRoute.tier, 'B_EXTERNAL_CI');
  assert.equal(giteaCiRoute.selected.provider, 'gitea');

  // CI account inventory includes all 4 providers
  const inv = buildCiAccountInventory(accounts, { sourceProvider: 'github' });
  const invProviders = inv.accounts.map((a) => a.provider).sort();
  assert.deepEqual(invProviders, ['appveyor', 'buildkite', 'gitea', 'semaphore']);

  // Live Gravity Engine (createAtaxGravityEngine) — Terra Burrow profile rejects all 4 CI providers and picks Cloudflare
  const terraSource = createAccountPoolResourceSource({
    id: 'terra-mixed-pool',
    domain: 'hosting',
    capability: 'deploy',
    accounts: [
      ...accounts,
      {
        provider: 'cloudflare',
        alias: 'CF1',
        enabled: true,
        capabilities: ['deploy', 'functions', 'compute'],
        health: { ok: true, authVerified: true, state: 'healthy' },
      },
    ],
  });
  const engine = createAtaxGravityEngine({ sources: [terraSource] });
  const terraDecision = await engine.route({
    domain: 'hosting',
    profileId: 'terra.burrow.v1',
    requirements: {},
  });
  assert.equal(terraDecision.status, 'routed');
  assert.equal(terraDecision.selected.resource.provider, 'cloudflare');
  // Confirm none of the 4 CI providers were selected or ranked in Terra
  const terraCandidateProviders = (terraDecision.ranked || []).map((c) => c.resource?.provider);
  for (const p of ['buildkite', 'semaphore', 'appveyor', 'gitea']) {
    assert.ok(!terraCandidateProviders.includes(p), `Terra hosting must never route to ${p}`);
  }
});
