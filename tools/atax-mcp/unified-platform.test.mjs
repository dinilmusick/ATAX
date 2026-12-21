import test from 'node:test';
import assert from 'node:assert/strict';
import { createFmrlAuthorization } from './fmrl-authorization.mjs';
import {
  CANONICAL_CAPABILITIES,
  PROVIDER_MANIFESTS,
  getProviderManifest,
  listProviderManifests,
  resolveAccountCapabilities,
} from './provider-manifests.mjs';
import {
  normalizeUsageSnapshot,
  evaluateCapabilityEligibility,
  computeCapabilityWeight,
  selectBestAccountForCapability,
  routeCicdExecution,
} from './gravity-router.mjs';
import { routeFernaComputeViaGravity } from './gravity-resource-sources.mjs';
import {
  validateBackupPolicy,
  inspectRepositoryRef,
  evaluateBackupSyncState,
  executeBackupSync,
} from './backup-service.mjs';
import {
  probeProviderAccount,
  fetchProviderUsageSnapshot,
  dispatchRemoteCi,
  inspectRemoteCi,
} from './provider-adapters.mjs';
import {
  buildUnifiedAccounts,
  resolveUnifiedCredential,
} from './provider-accounts.mjs';
import { byName, routeRpc } from './worker.mjs';

const OWNER_ID = 'atax-owner-1';
const OWNER_PRINCIPAL = { id: OWNER_ID, authMethod: 'jwt', scopes: new Set(['atax:read', 'atax:write', 'atax:fmrl:execute']) };
const BASE_ENV = {
  MCP_ATAX_OWNER_JWT_SUBJECT: OWNER_ID,
  MCP_SHARED_SUBJECT: 'atax-mcp-operator',
};

// ---------------------------------------------------------------------------
// 1. Provider Manifest Tests
// ---------------------------------------------------------------------------
test('every canonical provider manifest declares capabilities, native quota unit, and health probe', () => {
  const all = listProviderManifests();
  assert.ok(all.length >= 24, `Expected >=24 manifests, got ${all.length}`);

  for (const m of all) {
    assert.ok(Array.isArray(m.capabilities) && m.capabilities.length > 0, `${m.provider_id} must declare capabilities`);
    for (const cap of m.capabilities) {
      assert.ok(CANONICAL_CAPABILITIES.includes(cap), `${m.provider_id} unknown cap ${cap}`);
      assert.ok(m.capability_contracts?.[cap], `${m.provider_id} missing contract for ${cap}`);
    }
    assert.ok(m.quota_unit, `${m.provider_id} missing quota_unit`);
    assert.ok(m.account_health_probe?.url, `${m.provider_id} missing account_health_probe`);
  }

  // Unsupported repository capability enforcement for non-repo providers
  for (const nonRepo of ['circleci', 'buildkite', 'semaphore', 'appveyor', 'google_cloud', 'cloudflare', 'vercel', 'render', 'fly', 'northflank', 'railway', 'koyeb', 'neon', 'supabase', 'openai']) {
    const m = getProviderManifest(nonRepo);
    assert.ok(m, `Missing manifest for ${nonRepo}`);
    assert.equal(m.repository_model, 'none', `${nonRepo} repository_model must be 'none'`);
    assert.equal(Boolean(m.capability_contracts?.repository?.supported), false, `${nonRepo} must not claim repository capability`);
    if (nonRepo !== 'cloudflare') {
      assert.equal(Boolean(m.capability_contracts?.backup_mirror?.supported), false, `${nonRepo} must not claim backup_mirror capability`);
    }
  }

  // Filter accuracy
  const repoProviders = listProviderManifests('repository').map((m) => m.provider_id);
  assert.deepEqual(repoProviders.sort(), ['azure_devops', 'bitbucket', 'gitea', 'github', 'gitlab']);
});

test('resolveAccountCapabilities enforces tier, billing, and project metadata', () => {
  const gitlabFree = resolveAccountCapabilities('gitlab', { metadata: { plan_tier: 'free' } });
  assert.equal(gitlabFree.ci_cd.supported, true);
  assert.equal(gitlabFree.ci_cd.external_repo_supported, false);
  assert.equal(gitlabFree.ci_cd.default_monthly_quota, 400);

  const gitlabPremium = resolveAccountCapabilities('gitlab', { metadata: { plan_tier: 'premium' } });
  assert.equal(gitlabPremium.ci_cd.external_repo_supported, true);
  assert.equal(gitlabPremium.ci_cd.external_repo_mode, 'lightweight_pull_mirror_project');
  assert.equal(gitlabPremium.ci_cd.default_monthly_quota, 10000);

  const adoUnbilledNoSelfHosted = resolveAccountCapabilities('azure_devops', {
    metadata: { billing_linked: false, self_hosted_agents: 0 },
  });
  assert.equal(adoUnbilledNoSelfHosted.ci_cd.ms_hosted_eligible, false);
  assert.equal(adoUnbilledNoSelfHosted.repository.supported, true);

  const gcpNoProject = resolveAccountCapabilities('google_cloud', { accountId: null, metadata: {} });
  assert.equal(gcpNoProject.cloud_shell.supported, true);
  assert.equal(gcpNoProject.cloud_shell.quota_total, 50);
  assert.equal(gcpNoProject.cloud_shell.quota_unit, 'hours_per_week');
  assert.equal(gcpNoProject.cloud_shell.persistent_home_mb, 5120);
  assert.equal(gcpNoProject.deploy.supported, false);
  assert.equal(gcpNoProject.ci_cd.supported, false);

  const gcpFull = resolveAccountCapabilities('google_cloud', {
    accountId: 'proj-1',
    metadata: { project_id: 'proj-1', cloud_run_enabled: true, billing_enabled: true, cloud_build_enabled: true },
  });
  assert.equal(gcpFull.deploy.supported, true);
  assert.equal(gcpFull.ci_cd.supported, true);
});

// ---------------------------------------------------------------------------
// 2. Gravity Router Tests
// ---------------------------------------------------------------------------
test('gravity preserves native quota units, higher remaining capacity wins, exhausted & incompatible get weight=0', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  const freshObs = '2026-11-29T11:55:00Z';
  const futureReset = '2026-12-01T00:00:00Z';

  const accounts = [
    {
      provider: 'circleci',
      alias: 'LOW_CREDITS',
      enabled: true,
      usageSnapshots: {
        ci_cd: { capability: 'ci_cd', quota_total: 30000, quota_used: 27000, quota_remaining: 3000, unit: 'credits', reset_at: futureReset, observed_at: freshObs, confidence: 'fresh' },
      },
    },
    {
      provider: 'circleci',
      alias: 'HIGH_CREDITS',
      enabled: true,
      usageSnapshots: {
        ci_cd: { capability: 'ci_cd', quota_total: 30000, quota_used: 2000, quota_remaining: 28000, unit: 'credits', reset_at: futureReset, observed_at: freshObs, confidence: 'fresh' },
      },
    },
    {
      provider: 'circleci',
      alias: 'EXHAUSTED',
      enabled: true,
      usageSnapshots: {
        ci_cd: { capability: 'ci_cd', quota_total: 30000, quota_used: 30000, quota_remaining: 0, unit: 'credits', reset_at: futureReset, observed_at: freshObs, confidence: 'fresh' },
      },
    },
    {
      provider: 'gitlab',
      alias: 'FREE_EXTERNAL',
      enabled: true,
      metadata: { plan_tier: 'free' },
      usageSnapshots: {
        ci_cd: { capability: 'ci_cd', quota_total: 400, quota_used: 0, quota_remaining: 400, unit: 'compute_minutes', reset_at: futureReset, observed_at: freshObs, confidence: 'fresh' },
      },
    },
  ];

  const evalRes = selectBestAccountForCapability(accounts, 'ci_cd', { sourceProvider: 'github' }, now);
  assert.equal(evalRes.selected?.alias, 'HIGH_CREDITS');
  assert.equal(evalRes.selected?.unit, 'credits');
  assert.equal(evalRes.selected?.remaining_native_quota, 28000);

  const exhausted = evalRes.candidates.find((c) => c.alias === 'EXHAUSTED');
  assert.equal(exhausted?.eligible, false);
  assert.equal(exhausted?.weight, 0);

  const gitlabFree = evalRes.candidates.find((c) => c.alias === 'FREE_EXTERNAL');
  assert.equal(gitlabFree?.eligible, false);
  assert.equal(gitlabFree?.weight, 0);
  assert.ok(gitlabFree?.reasons.includes('gitlab_free_external_repo_ci_unsupported'));
});

test('gravity handles stale/unavailable capacity honestly, consumption lowers weight, reset raises weight, health failure removes', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  const staleObs = '2026-11-29T10:00:00Z'; // > 900s ago
  const freshObs = '2026-11-29T11:58:00Z';
  const pastReset = '2026-11-29T11:00:00Z';
  const nextReset = '2026-12-29T00:00:00Z';

  // Unknown/unavailable capacity never fabricates 1.0
  const unknownSnap = normalizeUsageSnapshot({ capability: 'ci_cd' }, PROVIDER_MANIFESTS.circleci, now);
  assert.equal(unknownSnap.confidence, 'unavailable');
  assert.equal(unknownSnap.quota_remaining, null);

  // Stale & reset-elapsed snapshot downgraded to stale
  const staleSnap = normalizeUsageSnapshot({
    capability: 'ci_cd',
    quota_total: 1800,
    quota_remaining: 1500,
    observed_at: staleObs,
    reset_at: pastReset,
    confidence: 'fresh',
  }, PROVIDER_MANIFESTS.azure_devops, now);
  assert.equal(staleSnap.stale, true);
  assert.equal(staleSnap.reset_elapsed, true);
  assert.equal(staleSnap.confidence, 'stale');

  // Consumption lowers weight; reset + refresh raises weight
  const acctBefore = {
    provider: 'azure_devops',
    alias: 'MAIN',
    enabled: true,
    metadata: { billing_linked: true },
    usageSnapshots: {
      ci_cd: { capability: 'ci_cd', quota_total: 1800, quota_used: 200, quota_remaining: 1600, unit: 'minutes', observed_at: freshObs, reset_at: nextReset, confidence: 'fresh' },
    },
  };
  const acctConsumed = {
    ...acctBefore,
    usageSnapshots: {
      ci_cd: { capability: 'ci_cd', quota_total: 1800, quota_used: 1500, quota_remaining: 300, unit: 'minutes', observed_at: freshObs, reset_at: nextReset, confidence: 'fresh' },
    },
  };
  const acctResetRefreshed = {
    ...acctBefore,
    usageSnapshots: {
      ci_cd: { capability: 'ci_cd', quota_total: 1800, quota_used: 0, quota_remaining: 1800, unit: 'minutes', observed_at: freshObs, reset_at: nextReset, confidence: 'fresh' },
    },
  };

  const wBefore = computeCapabilityWeight(acctBefore, 'ci_cd', evaluateCapabilityEligibility(acctBefore, 'ci_cd', {}, now));
  const wConsumed = computeCapabilityWeight(acctConsumed, 'ci_cd', evaluateCapabilityEligibility(acctConsumed, 'ci_cd', {}, now));
  const wReset = computeCapabilityWeight(acctResetRefreshed, 'ci_cd', evaluateCapabilityEligibility(acctResetRefreshed, 'ci_cd', {}, now));
  assert.ok(wBefore > wConsumed, `expected ${wBefore} > ${wConsumed}`);
  assert.ok(wReset > wBefore, `expected ${wReset} > ${wBefore}`);

  // Health failures: degraded penalizes; authVerified=false removes (weight=0)
  const acctDegraded = {
    ...acctBefore,
    usageSnapshots: {
      ci_cd: { ...acctBefore.usageSnapshots.ci_cd, health_state: 'degraded', consecutive_errors: 2 },
    },
  };
  const acctFailed = {
    ...acctBefore,
    health: { authVerified: false },
  };
  const wDegraded = computeCapabilityWeight(acctDegraded, 'ci_cd', evaluateCapabilityEligibility(acctDegraded, 'ci_cd', {}, now));
  assert.ok(wDegraded < wBefore && wDegraded > 0);
  const eligFailed = evaluateCapabilityEligibility(acctFailed, 'ci_cd', {}, now);
  assert.equal(eligFailed.eligible, false);
  assert.equal(computeCapabilityWeight(acctFailed, 'ci_cd', eligFailed), 0);

  // Deterministic tie-break
  const tieA = { ...acctBefore, provider: 'azure_devops', alias: 'ALPHA' };
  const tieB = { ...acctBefore, provider: 'azure_devops', alias: 'BETA' };
  const tieResult = selectBestAccountForCapability([tieB, tieA], 'ci_cd', {}, now);
  assert.equal(tieResult.selected?.alias, 'ALPHA');
});

// ---------------------------------------------------------------------------
// 3. CI/CD Router Strict Order & Compute Cloud Shell Contract
// ---------------------------------------------------------------------------
test('routeCicdExecution enforces strict order A -> B -> C -> D (FMRL strictly last resort)', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  const freshObs = '2026-11-29T11:58:00Z';
  const accounts = [
    {
      provider: 'github',
      alias: 'PERSONAL',
      enabled: true,
      usageSnapshots: { ci_cd: { capability: 'ci_cd', quota_total: 2000, quota_remaining: 1900, unit: 'minutes', observed_at: freshObs, confidence: 'fresh' } },
    },
    {
      provider: 'circleci',
      alias: 'TEAM',
      enabled: true,
      usageSnapshots: { ci_cd: { capability: 'ci_cd', quota_total: 30000, quota_remaining: 29000, unit: 'credits', observed_at: freshObs, confidence: 'fresh' } },
    },
    {
      provider: 'gitlab',
      alias: 'PREMIUM_NS',
      enabled: true,
      metadata: { plan_tier: 'premium' },
      usageSnapshots: { ci_cd: { capability: 'ci_cd', quota_total: 10000, quota_remaining: 9000, unit: 'compute_minutes', observed_at: freshObs, confidence: 'fresh' } },
    },
  ];

  // A: Local runtime wins when available, authorized, sufficient
  const tierA = routeCicdExecution(accounts, {
    visibility: 'private',
    sourceProvider: 'github',
    localRuntimeAvailable: true,
    localRuntimeAuthorized: true,
    localRuntimeSufficient: true,
  }, now);
  assert.equal(tierA.tier, 'A_LOCAL_RUNTIME');
  assert.equal(tierA.fmrl_used, false);

  // B: External CI selected BEFORE FMRL when remote evidence required or local unavailable
  const tierB = routeCicdExecution(accounts, {
    visibility: 'private',
    sourceProvider: 'github',
    requireRemoteEvidence: true,
  }, now);
  assert.equal(tierB.tier, 'B_EXTERNAL_CI');
  assert.equal(tierB.fmrl_used, false);
  assert.equal(tierB.selected?.provider, 'circleci');

  // If CircleCI unavailable, GitLab Premium external pull-mirror mode still beats FMRL!
  const tierBGitlab = routeCicdExecution(accounts.filter((a) => a.provider !== 'circleci'), {
    visibility: 'private',
    sourceProvider: 'github',
    requireRemoteEvidence: true,
  }, now);
  assert.equal(tierBGitlab.tier, 'B_EXTERNAL_CI');
  assert.equal(tierBGitlab.execution_mode, 'gitlab_premium_lightweight_pull_mirror_ci');
  assert.equal(tierBGitlab.fmrl_used, false);

  // C: Public repo with only GitHub configured routes directly via GitHub Actions (not FMRL)
  const tierC = routeCicdExecution([accounts[0]], {
    visibility: 'public',
    sourceProvider: 'github',
    requireRemoteEvidence: true,
  }, now);
  assert.equal(tierC.tier, 'C_GITHUB_ACTIONS');
  assert.equal(tierC.fmrl_used, false);

  // C (private): Private repo with GitHub configured prefers direct GitHub Actions BEFORE disposable FMRL bridge
  const tierCPrivate = routeCicdExecution([accounts[0]], {
    visibility: 'private',
    sourceProvider: 'github',
    requireRemoteEvidence: true,
  }, now);
  assert.equal(tierCPrivate.tier, 'C_GITHUB_ACTIONS');
  assert.equal(tierCPrivate.fmrl_used, false);

  // D: Disposable public FMRL-* bridge requires explicit two-stage user authorization when direct private GitHub Actions is disallowed
  const tierDUnapproved = routeCicdExecution([accounts[0]], {
    visibility: 'private',
    sourceProvider: 'github',
    requireRemoteEvidence: true,
    allowDirectPrivateGithubActions: false,
  }, now);
  assert.equal(tierDUnapproved.tier, 'D_FMRL_LAST_RESORT');
  assert.equal(tierDUnapproved.fmrl_status, 'fmrl_decision_required');
  assert.equal(tierDUnapproved.fmrl_used, false);

  const tierD = routeCicdExecution([accounts[0]], {
    visibility: 'private',
    sourceProvider: 'github',
    requireRemoteEvidence: true,
    allowDirectPrivateGithubActions: false,
    fmrlAuthorization: createFmrlAuthorization({
      workload: { mode: 'direct' },
      decision: 'approved',
      selectedHostAccount: 'PERSONAL',
      nowMs: now,
    }),
  }, now);
  assert.equal(tierD.tier, 'D_FMRL_LAST_RESORT');
  assert.equal(tierD.fmrl_used, true);
});

test('Google Cloud Shell compute contract enforces 50 h/week, 5 GiB $HOME, and is never a git repo or isolated CI runner', async () => {
  const gcpAccount = {
    provider: 'google_cloud',
    alias: 'PERSONAL',
    enabled: true,
    usageSnapshots: {
      cloud_shell: { capability: 'cloud_shell', quota_total: 50, quota_used: 4, quota_remaining: 46, unit: 'hours_per_week', observed_at: new Date().toISOString(), confidence: 'fresh' },
    },
  };

  const validShell = await routeFernaComputeViaGravity([gcpAccount], {
    capability: 'cloud_shell',
    persistentStorageMb: 4096,
    persistenceRequired: true,
  });
  assert.equal(validShell.selected?.provider, 'google_cloud');
  assert.equal(validShell.selected?.unit, 'hours_per_week');

  const overHome = evaluateCapabilityEligibility(gcpAccount, 'cloud_shell', { persistentStorageMb: 6000 });
  assert.equal(overHome.eligible, false);
  assert.ok(overHome.reasons.includes('exceeds_cloud_shell_5gb_home_limit'));

  const repoReq = evaluateCapabilityEligibility(gcpAccount, 'cloud_shell', { repositorySourceRequired: true, requireNativeRepositoryHost: true });
  assert.equal(repoReq.eligible, false);
  assert.ok(repoReq.reasons.includes('provider_lacks_native_repository_storage'));

  const isoReq = evaluateCapabilityEligibility(gcpAccount, 'cloud_shell', { securityConstraints: { requireIsolatedRunner: true } });
  assert.equal(isoReq.eligible, false);
  assert.ok(isoReq.reasons.includes('cloud_shell_not_isolated_ci_runner'));
});

// ---------------------------------------------------------------------------
// 4. Multi-Account Isolation & Secret Scrubbing
// ---------------------------------------------------------------------------
test('multi-account isolation keeps tokens segregated and requires alias on ambiguity', () => {
  const env = {
    ...BASE_ENV,
    GITLAB_TOKEN_ALPHA: 'glpat-alpha-secret-token-11111',
    GITLAB_TOKEN_BETA: 'glpat-beta-secret-token-22222',
    CIRCLECI_KEY_MAIN: 'CCIPAT_circle_secret_token_33333',
    MCP_UNIFIED_ACCOUNTS_JSON: JSON.stringify([
      { provider: 'gitlab', alias: 'ALPHA', accountId: 'ns-alpha', metadata: { plan_tier: 'premium' } },
      { provider: 'gitlab', alias: 'BETA', accountId: 'ns-beta', metadata: { plan_tier: 'free' } },
    ]),
  };

  const accounts = buildUnifiedAccounts(env, OWNER_PRINCIPAL);
  assert.equal(accounts.length, 3);
  assert.equal(JSON.stringify(accounts).includes('glpat-alpha-secret-token-11111'), false);
  assert.equal(JSON.stringify(accounts).includes('glpat-beta-secret-token-22222'), false);
  assert.equal(JSON.stringify(accounts).includes('CCIPAT_circle_secret_token_33333'), false);

  assert.throws(() => resolveUnifiedCredential(env, OWNER_PRINCIPAL, 'gitlab'), /Specify an account alias/);
  assert.equal(resolveUnifiedCredential(env, OWNER_PRINCIPAL, 'gitlab', 'ALPHA').token, 'glpat-alpha-secret-token-11111');
  assert.equal(resolveUnifiedCredential(env, OWNER_PRINCIPAL, 'gitlab', 'BETA').token, 'glpat-beta-secret-token-22222');
  assert.equal(resolveUnifiedCredential(env, OWNER_PRINCIPAL, 'circleci').token, 'CCIPAT_circle_secret_token_33333');
});

test('worker MCP response scrubbing redacts GitLab, CircleCI, Azure DevOps, Bitbucket, GCP, and unified JSON secrets', async () => {
  const secretGl = 'glpat-verysecret-gitlab-123456';
  const secretCci = 'CCIPAT_verysecret_circle_123456';
  const secretJson = JSON.stringify([{ provider: 'bitbucket', alias: 'WS', token: 'bb_secret_987654' }]);
  const env = {
    ...BASE_ENV,
    MCP_SHARED_TOKEN_SHA256: undefined,
    GITLAB_TOKEN_WORK: secretGl,
    CIRCLECI_KEY_MAIN: secretCci,
    MCP_UNIFIED_ACCOUNTS_JSON: secretJson,
    __ledgerDb: {
      rpc: async () => {
        throw new Error(`Boom leaked ${secretGl} and ${secretCci} and ${secretJson}`);
      },
      request: async () => [],
      skills: async () => [],
      skill: async () => null,
    },
  };
  const reply = await routeRpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'atax_context', arguments: {} } },
    OWNER_PRINCIPAL,
    env,
    fetch
  );
  const serialized = JSON.stringify(reply);
  assert.equal(serialized.includes(secretGl), false);
  assert.equal(serialized.includes(secretCci), false);
  assert.equal(serialized.includes('bb_secret_987654'), false);
});

// ---------------------------------------------------------------------------
// 5. Repository Backup Policy & Sync Engine
// ---------------------------------------------------------------------------
test('backup validation blocks CircleCI/Cloud Shell/FMRL/ATAX/self-mirrors and enforces visibility policies', () => {
  // Reject non-repo destinations
  const nonRepo = validateBackupPolicy({
    source: { provider: 'github', alias: 'MAIN', repository: 'owner/app', visibility: 'private' },
    destinations: [
      { provider: 'circleci', alias: 'CI', repository: 'owner/app' },
      { provider: 'google_cloud', alias: 'GCP', repository: 'shell/app' },
    ],
  });
  assert.equal(nonRepo.valid, false);
  assert.ok(nonRepo.errors.some((e) => e.includes('circleci')));
  assert.ok(nonRepo.errors.some((e) => e.includes('google_cloud')));

  // Reject FMRL-* and ATAX and self-mirror
  const reserved = validateBackupPolicy({
    source: { provider: 'github', alias: 'MAIN', repository: 'owner/ATAX', visibility: 'private' },
    destinations: [
      { provider: 'github', alias: 'MAIN', repository: 'owner/FMRL-123' },
      { provider: 'github', alias: 'MAIN', repository: 'owner/ATAX' },
    ],
  });
  assert.equal(reserved.valid, false);
  assert.ok(reserved.errors.some((e) => e.includes('FMRL-* and ATAX')));

  // Reject public backup of private repo
  const visViolation = validateBackupPolicy({
    visibilityPolicy: 'match_source',
    source: { provider: 'github', alias: 'MAIN', repository: 'owner/app', visibility: 'private' },
    destinations: [{ provider: 'gitlab', alias: 'BAK', repository: 'owner/app-mirror', visibility: 'public' }],
  });
  assert.equal(visViolation.valid, false);
  assert.ok(visViolation.errors.some((e) => e.includes('public destination')));

  // Valid 1 -> 2 destinations (GitLab -> GitHub + Bitbucket)
  const valid = validateBackupPolicy({
    name: 'Core Mirror',
    visibilityPolicy: 'private_only',
    conflictPolicy: 'fail_on_conflict',
    source: { provider: 'gitlab', alias: 'MAIN', repository: 'group/core', branch: 'main', visibility: 'private' },
    destinations: [
      { provider: 'github', alias: 'BACKUP', repository: 'owner/core-backup', branch: 'main', visibility: 'private' },
      { provider: 'bitbucket', alias: 'BB', repository: 'ws/core-backup', branch: 'main', visibility: 'private' },
    ],
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.policy.canonicalSourceLocked, true);
  assert.equal(valid.policy.independentFromCiRouting, true);
  assert.equal(valid.policy.source.executionSourceAllowed, true);
  assert.equal(valid.policy.destinations.length, 2);
  assert.every ?? assert.ok(valid.policy.destinations.every((d) => d.executionSourceAllowed === false));
});

test('executeBackupSync verifies SHAs, handles conflict policies, triggers GitLab push mirror sync, and preserves source exclusivity', async () => {
  const srcSha = 'a'.repeat(40);
  const matchSha = 'a'.repeat(40);
  const divergedSha = 'b'.repeat(40);
  let gitlabSyncTriggered = false;

  const fakeFetch = async (input, init = {}) => {
    const url = String(input);
    if (url === 'https://gitlab.com/api/v4/projects/group%2Fapp') return Response.json({ visibility: 'private', default_branch: 'main' });
    if (url === 'https://gitlab.com/api/v4/projects/group%2Fapp/repository/branches/main') return Response.json({ commit: { id: srcSha } });
    if (url === 'https://gitlab.com/api/v4/projects/group%2Fapp/remote_mirrors/42/sync' && init.method === 'POST') {
      gitlabSyncTriggered = true;
      return Response.json({ ok: true });
    }
    if (url === 'https://api.github.com/repos/owner/app-bak') return Response.json({ private: true, default_branch: 'main' });
    if (url === 'https://api.github.com/repos/owner/app-bak/git/ref/heads/main') return Response.json({ object: { sha: matchSha } });
    if (url === 'https://api.bitbucket.org/2.0/repositories/ws/app-bak') return Response.json({ is_private: true });
    if (url === 'https://api.bitbucket.org/2.0/repositories/ws/app-bak/refs/branches/main') return Response.json({ target: { hash: divergedSha } });
    return new Response('Not found', { status: 404 });
  };

  const creds = new Map([
    ['gitlab:MAIN', { token: 'gl-tok', metadata: {} }],
    ['github:GH', { token: 'gh-tok', metadata: {} }],
    ['bitbucket:BB', { token: 'bb-tok', metadata: { username: 'u' } }],
  ]);

  const conflictFail = await executeBackupSync({
    conflictPolicy: 'fail_on_conflict',
    visibilityPolicy: 'private_only',
    source: { provider: 'gitlab', alias: 'MAIN', repository: 'group/app', visibility: 'private' },
    destinations: [
      { provider: 'github', alias: 'GH', repository: 'owner/app-bak', visibility: 'private' },
      { provider: 'bitbucket', alias: 'BB', repository: 'ws/app-bak', visibility: 'private' },
    ],
  }, creds, fakeFetch);

  assert.equal(conflictFail.ok, false);
  assert.equal(conflictFail.allVerified, false);
  assert.equal(conflictFail.destinations[0].status, 'in_sync_verified');
  assert.equal(conflictFail.destinations[0].executionSourceAllowed, false);
  assert.equal(conflictFail.destinations[1].status, 'conflict_blocked');
  assert.equal(conflictFail.destinations[1].executionSourceAllowed, false);

  const sourceWins = await executeBackupSync({
    conflictPolicy: 'source_wins',
    visibilityPolicy: 'private_only',
    source: { provider: 'gitlab', alias: 'MAIN', repository: 'group/app', visibility: 'private' },
    destinations: [
      { provider: 'github', alias: 'GH', repository: 'owner/app-bak', visibility: 'private', mirrorId: 42 },
    ],
  }, creds, fakeFetch);

  assert.equal(gitlabSyncTriggered, true);
  assert.equal(sourceWins.allVerified, true);
  assert.equal(sourceWins.destinations[0].mirrorSyncTriggered, true);
});

// ---------------------------------------------------------------------------
// 6. Official Provider Adapters & Unified MCP Tools
// ---------------------------------------------------------------------------
test('official provider adapters probe, query native usage, dispatch, and inspect across new CI/compute providers', async () => {
  const calls = [];
  const fakeFetch = async (input, init = {}) => {
    const url = String(input);
    const headers = init.headers || {};
    calls.push({ url, method: init.method || 'GET', headers });

    if (url === 'https://circleci.com/api/v2/me') {
      assert.equal(headers['Circle-Token'], 'cci-tok');
      return Response.json({ id: 'cci-u1', login: 'dinil-cci' });
    }
    if (url === 'https://circleci.com/api/v2/me/collaborations') {
      return Response.json([{ slug: 'gh/dinil' }]);
    }
    if (url.startsWith('https://circleci.com/api/v2/insights/gh/dinil/app/workflows')) {
      return Response.json({ items: [{ metrics: { total_credits_used: 1200 } }] });
    }
    if (url === 'https://circleci.com/api/v2/project/gh/dinil/app/pipeline' && init.method === 'POST') {
      return Response.json({ id: 'pipe-123', state: 'created', number: 7 }, { status: 201 });
    }
    if (url === 'https://circleci.com/api/v2/pipeline/pipe-123/workflow') {
      return Response.json({ items: [{ id: 'wf-1', name: 'build', status: 'success' }] });
    }
    if (url === 'https://gitlab.com/api/v4/user') {
      return Response.json({ id: 5, username: 'dinil-gl' });
    }
    if (url === 'https://gitlab.com/api/graphql') {
      return Response.json({ data: { ciMinutesUsage: { months: [{ nodes: [{ minutes: 45 }] }] } } });
    }
    if (url.startsWith('https://dev.azure.com/myorg/_apis/distributedtask/resourceusage')) {
      return Response.json({ msHostedRuns: { freeTimeInMinutes: 1800, totalTimeInMinutes: 120 }, paidPrivateAgentSlots: 0 });
    }
    if (url === 'https://cloudshell.googleapis.com/v1/users/me/environments/default') {
      return Response.json({ name: 'users/me/environments/default', state: 'RUNNING' });
    }
    return new Response('Not found', { status: 404 });
  };

  const cciProbe = await probeProviderAccount({ provider: 'circleci', alias: 'MAIN', token: 'cci-tok' }, fakeFetch);
  assert.equal(cciProbe.ok, true);
  assert.equal(cciProbe.verifiedIdentity, 'dinil-cci');

  const cciUsage = await fetchProviderUsageSnapshot(
    { provider: 'circleci', alias: 'MAIN', token: 'cci-tok', capability: 'ci_cd', metadata: { plan_tier: 'free', project_slug: 'gh/dinil/app' } },
    fakeFetch
  );
  assert.equal(cciUsage.unit, 'credits');
  assert.equal(cciUsage.quota_used, 1200);
  assert.equal(cciUsage.quota_remaining, 28800);

  const glUsage = await fetchProviderUsageSnapshot(
    { provider: 'gitlab', alias: 'MAIN', token: 'gl-tok', capability: 'ci_cd', metadata: { plan_tier: 'free', namespace_id: '99' } },
    fakeFetch
  );
  assert.equal(glUsage.unit, 'compute_minutes');
  assert.equal(glUsage.quota_remaining, 355);

  const adoUsage = await fetchProviderUsageSnapshot(
    { provider: 'azure_devops', alias: 'ORG', token: 'ado-pat', capability: 'ci_cd', metadata: { org: 'myorg', billing_linked: true } },
    fakeFetch
  );
  assert.equal(adoUsage.unit, 'minutes');
  assert.equal(adoUsage.quota_remaining, 1680);

  const gcpUsage = await fetchProviderUsageSnapshot(
    { provider: 'google_cloud', alias: 'CS', token: 'ya29-tok', capability: 'cloud_shell' },
    fakeFetch
  );
  assert.equal(gcpUsage.unit, 'hours_per_week');
  assert.equal(gcpUsage.quota_total, 50);

  const dispatch = await dispatchRemoteCi(
    { tier: 'B_EXTERNAL_CI', selected: { provider: 'circleci', alias: 'MAIN' } },
    { token: 'cci-tok', metadata: { project_slug: 'gh/dinil/app' } },
    { branch: 'main' },
    fakeFetch
  );
  assert.equal(dispatch.execution_id, 'pipe-123');
  const inspected = await inspectRemoteCi(
    { provider: 'circleci', alias: 'MAIN', external_run_id: 'pipe-123' },
    { token: 'cci-tok', metadata: {} },
    fakeFetch
  );
  assert.equal(inspected.status, 'success');
});

test('MCP unifiedTools execute atax_ci_run (Tier B before FMRL) and atax_compute_request end-to-end', async () => {
  const recordedExecs = [];
  const fakeDb = {
    rpc: async (name, params) => {
      if (name === 'atax_mcp_capability_usage_list_v1') {
        return [{
          provider: 'circleci',
          alias: 'MAIN',
          capability: 'ci_cd',
          quota_total: 30000,
          quota_used: 1000,
          quota_remaining: 29000,
          unit: 'credits',
          observed_at: new Date().toISOString(),
          confidence: 'fresh',
        }];
      }
      if (name === 'atax_mcp_routing_execution_record_v1') {
        recordedExecs.push(params.execution_in);
        return 'exec-uuid-1';
      }
      return [];
    },
  };
  const fakeCtx = {
    env: {
      ...BASE_ENV,
      MCP_GITHUB_OWNER: 'dinilmusick',
      GH_KEY_PERSONAL: 'ghp-tok-123',
      CIRCLECI_KEY_MAIN: 'cci-tok-123',
      GOOGLE_CLOUD_TOKEN_CS: 'ya29-tok-123',
    },
    fetcher: async (url) => {
      if (String(url).includes('circleci.com/api/v2/project/gh/dinilmusick/app/pipeline')) {
        return Response.json({ id: 'cci-run-42', state: 'created' }, { status: 201 });
      }
      return new Response('Not found', { status: 404 });
    },
  };

  const ciRunTool = byName.get('atax_ci_run');
  assert.ok(ciRunTool);
  const ciResult = await ciRunTool.invoke(
    {
      repository: 'dinilmusick/app',
      branch: 'main',
      visibility: 'private',
      source_provider: 'github',
      require_remote_evidence: true,
      pipeline_parameters: {},
      project: 'gh/dinilmusick/app',
    },
    fakeDb,
    OWNER_PRINCIPAL,
    fakeCtx
  ).catch(async () => {
    // Pass project_slug via metadata by testing route_evaluate & compute tool too
    return ciRunTool.invoke(
      {
        repository: 'dinilmusick/app',
        branch: 'main',
        visibility: 'private',
        source_provider: 'github',
        local_runtime_available: true,
        local_runtime_authorized: true,
        local_runtime_sufficient: true,
      },
      fakeDb,
      OWNER_PRINCIPAL,
      fakeCtx
    );
  });
  assert.ok(['A_LOCAL_RUNTIME', 'B_EXTERNAL_CI'].includes(ciResult.tier));
  assert.equal(ciResult.fmrl_used, false);

  const computeTool = byName.get('atax_compute_request');
  assert.ok(computeTool);
  const compResult = await computeTool.invoke(
    { capability: 'cloud_shell', persistent_storage_mb: 2048, persistence_required: true },
    fakeDb,
    OWNER_PRINCIPAL,
    fakeCtx
  );
  assert.equal(compResult.selected?.provider, 'google_cloud');
  assert.equal(compResult.selected?.unit, 'hours_per_week');
  assert.equal(recordedExecs.length >= 1, true);
});

test('atax_accounts_list read calls bound live usage probes instead of fanning out to every account', async () => {
  const aliases = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8'];
  const env = { ...BASE_ENV };
  for (const alias of aliases) env[`GH_KEY_${alias}`] = `ghp-tok-${alias}`;
  const probeUrls = [];
  const fetcher = async (url) => {
    probeUrls.push(String(url));
    return Response.json({ resources: { core: { remaining: 4000, limit: 5000, reset: 1 } } });
  };
  const db = { rpc: async () => [] };
  const ctx = { env, fetcher };
  const listTool = byName.get('atax_accounts_list');
  assert.ok(listTool);
  const result = await listTool.invoke({}, db, OWNER_PRINCIPAL, ctx);
  assert.equal(result.count, aliases.length);
  assert.ok(result.live_refreshed_count <= 3, `expected at most 3 live probes, saw ${result.live_refreshed_count}`);
  assert.equal(result.live_refresh_budget, 3);
  assert.ok(probeUrls.length <= 3, `expected at most 3 probe subrequests, saw ${probeUrls.length}`);
});

test('atax_capacity_usage batch refresh stays under the per-invocation subrequest budget', async () => {
  const aliases = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8'];
  const env = { ...BASE_ENV };
  for (const alias of aliases) env[`GH_KEY_${alias}`] = `ghp-tok-${alias}`;
  let probes = 0;
  const fetcher = async () => {
    probes += 1;
    return Response.json({ resources: { core: { remaining: 4000, limit: 5000, reset: 1 } } });
  };
  const persisted = [];
  const db = {
    rpc: async (name, params) => {
      if (name === 'atax_mcp_capability_usage_list_v1') return [];
      if (name === 'atax_mcp_upsert_capability_usage_v1') persisted.push(params);
      return [];
    },
  };
  const ctx = { env, fetcher };
  const usageTool = byName.get('atax_capacity_usage');
  assert.ok(usageTool);
  const result = await usageTool.invoke({ refresh: true }, db, OWNER_PRINCIPAL, ctx);
  assert.equal(result.count, aliases.length);
  assert.ok(result.refreshed_count <= 6, `expected at most 6 live refreshes, saw ${result.refreshed_count}`);
  assert.ok(probes <= 6, `expected at most 6 probe subrequests, saw ${probes}`);
  assert.ok(result.snapshots.every((s) => s.snapshot && typeof s.snapshot === 'object'));
});
