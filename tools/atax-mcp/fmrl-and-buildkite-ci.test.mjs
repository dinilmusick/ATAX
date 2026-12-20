import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FERNA_FMRL_POLICY,
  FERNA_PROVIDER_CATALOG,
} from '../../shared/elements/ferna/contract.mjs';
import {
  verifyBuildkiteIdentity,
  dispatchBuildkiteBuild,
  inspectBuildkiteBuild,
  selectFernaCiTarget,
} from './buildkite-ci.mjs';
import { loadMcpRuntimeConfig } from './ledger-config.mjs';
import {
  buildBuildkiteAgentBootstrapPlan,
  hasBuildkiteAgentCapability,
} from '../remote-workflow-executor/buildkite-agent.mjs';
import { createLinuxRemoteAdapter } from '../remote-workflow-executor/adapters/linux-adapter.mjs';
import { createMacosRemoteAdapter } from '../remote-workflow-executor/adapters/macos-adapter.mjs';

test('Ferna contract encodes 7-day + 2,000-PR-run FMRL lock, last-ditch policy, and Buildkite/CircleCI routing', () => {
  assert.equal(FERNA_FMRL_POLICY.disposablePublicRepoLastDitchOnly, true);
  assert.equal(FERNA_FMRL_POLICY.fmrlPoolMinRetentionDays, 7);
  assert.equal(FERNA_FMRL_POLICY.fmrlPoolMinRetentionHours, 168);
  assert.equal(FERNA_FMRL_POLICY.fmrlPoolMinPrRunsBeforeDelete, 2000);
  assert.equal(FERNA_FMRL_POLICY.ciPreferenceOrder.at(-1), 'fmrl_disposable_public_bridge');
  assert.equal(FERNA_PROVIDER_CATALOG.buildkite.supportsSelfHostedRemoteAgents, true);
  assert.equal(FERNA_PROVIDER_CATALOG.atax_remote.supportsBuildkiteAgent, true);
  assert.equal(FERNA_PROVIDER_CATALOG.fmrl_bridge.minRetentionHours, 168);
  assert.equal(FERNA_PROVIDER_CATALOG.fmrl_bridge.minPrRunsBeforeDelete, 2000);
});

test('selectFernaCiTarget prefers Buildkite Remote -> CircleCI -> Buildkite Cloud -> Direct GitHub Actions -> FMRL last-ditch only', () => {
  const bkAccount = { provider: 'buildkite', alias: 'BK_FREE', enabled: true, lastProbeOk: true, metadata: { queue: 'atax-remote' } };
  const cciAccount = { provider: 'circleci', alias: 'TODADJP', enabled: true, lastProbeOk: true };
  const ghAccount = { provider: 'github', alias: 'DINILMUSICK', enabled: true, lastProbeOk: true };
  const onlineRemote = {
    workerId: 'linux-todadjp-hunter',
    online: true,
    available: true,
    availabilityState: 'available',
    capabilities: ['bash', 'git', 'node', 'buildkite-agent'],
  };

  const r1 = selectFernaCiTarget({
    ciAccounts: [ghAccount, cciAccount, bkAccount],
    remoteWorkers: [onlineRemote],
    repository: 'dinilmusick/pocket-calc',
  });
  assert.equal(r1.tier, 'A_BUILDKITE_REMOTE_AGENT');
  assert.equal(r1.provider, 'buildkite');
  assert.equal(r1.remoteWorker.workerId, 'linux-todadjp-hunter');
  assert.equal(r1.fmrlUsed, false);

  const r2 = selectFernaCiTarget({
    ciAccounts: [ghAccount, cciAccount, bkAccount],
    remoteWorkers: [],
    repository: 'dinilmusick/pocket-calc',
  });
  assert.equal(r2.tier, 'B_EXTERNAL_CI_CIRCLECI');
  assert.equal(r2.provider, 'circleci');
  assert.equal(r2.fmrlUsed, false);

  const r3 = selectFernaCiTarget({
    ciAccounts: [ghAccount, bkAccount],
    remoteWorkers: [],
    repository: 'dinilmusick/pocket-calc',
  });
  assert.equal(r3.tier, 'B_EXTERNAL_CI_BUILDKITE');
  assert.equal(r3.provider, 'buildkite');
  assert.equal(r3.fmrlUsed, false);

  const r4 = selectFernaCiTarget({
    ciAccounts: [ghAccount],
    remoteWorkers: [],
    repository: 'dinilmusick/pocket-calc',
  });
  assert.equal(r4.tier, 'C_GITHUB_ACTIONS_DIRECT');
  assert.equal(r4.provider, 'github_actions');
  assert.equal(r4.fmrlUsed, false);

  const r5Blocked = selectFernaCiTarget({
    ciAccounts: [ghAccount],
    remoteWorkers: [],
    repository: 'dinilmusick/pocket-calc',
    allowDirectGithubActions: false,
  });
  assert.equal(r5Blocked.tier, 'FMRL_APPROVAL_REQUIRED');
  assert.equal(r5Blocked.fmrlUsed, false);
  assert.equal(r5Blocked.fmrlApprovalRequired, true);
  assert.equal(r5Blocked.routingEngine, 'gravity');

  const r5Approved = selectFernaCiTarget({
    ciAccounts: [ghAccount],
    remoteWorkers: [],
    repository: 'dinilmusick/pocket-calc',
    allowDirectGithubActions: false,
    allowFmrlFallback: true,
    userApprovedFmrlFallback: true,
  });
  assert.equal(r5Approved.tier, 'D_FMRL_LAST_RESORT');
  assert.equal(r5Approved.fmrlUsed, true);
  assert.equal(r5Approved.lastDitchFallback, true);
  assert.equal(r5Approved.explicitUserApproval, true);
  assert.equal(r5Approved.routingEngine, 'gravity');
  assert.equal(r5Approved.retentionPolicy.minRetentionHours, 168);
  assert.equal(r5Approved.retentionPolicy.minPrRunsBeforeDelete, 2000);

  const r5AtaxBlocked = selectFernaCiTarget({
    ciAccounts: [ghAccount],
    remoteWorkers: [],
    repository: 'dinilmusick/ATAX',
    allowDirectGithubActions: false,
    allowFmrlFallback: true,
    userApprovedFmrlFallback: true,
  });
  assert.equal(r5AtaxBlocked.fmrlUsed, false);
  assert.equal(r5AtaxBlocked.code, 'FMRL_FORBIDDEN_FOR_ATAX_REPO');
});

test('Buildkite API adapter verifies identity, dispatches to ATAX Remote queue, inspects builds, and redacts secrets', async () => {
  const token = 'bkua_fixture_secret_token_never_leak_12345';
  const fetcher = async (url, init = {}) => {
    if (String(url).endsWith('/user')) {
      return Response.json({ id: 'u-bk-1', email: 'ops@atax.local' });
    }
    if (String(url).endsWith('/organizations')) {
      return Response.json([{ slug: 'atax-org', name: 'ATAX Org' }]);
    }
    if (String(url).endsWith('/builds') && init.method === 'POST') {
      return Response.json({ id: 'bk-build-1', number: 12, state: 'scheduled', web_url: 'https://buildkite.com/atax-org/pocket-calc/builds/12' }, { status: 201 });
    }
    if (String(url).endsWith('/builds/12') && init.method === 'GET') {
      return Response.json({ id: 'bk-build-1', number: 12, state: 'passed', web_url: 'https://buildkite.com/atax-org/pocket-calc/builds/12', jobs: [{ id: 'j1' }] });
    }
    return new Response(`Unauthorized for ${token}`, { status: 401 });
  };

  const identity = await verifyBuildkiteIdentity({ token }, fetcher);
  assert.equal(identity.ok, true);
  assert.equal(identity.identity, 'ops@atax.local');
  assert.equal(identity.organizations[0].slug, 'atax-org');

  const dispatched = await dispatchBuildkiteBuild(
    {
      token,
      orgSlug: 'atax-org',
      pipelineSlug: 'pocket-calc',
      branch: 'main',
      remoteWorkerId: 'Monking-MacMini-1-darwin-x64',
    },
    fetcher
  );
  assert.equal(dispatched.provider, 'buildkite');
  assert.equal(dispatched.runnerMode, 'atax_remote_buildkite_agent');
  assert.equal(dispatched.queue, 'atax-remote');
  assert.equal(dispatched.build_number, 12);

  const inspected = await inspectBuildkiteBuild(
    { token, orgSlug: 'atax-org', pipelineSlug: 'pocket-calc', buildNumber: 12 },
    fetcher
  );
  assert.equal(inspected.conclusion, 'success');
  assert.equal(inspected.jobs_count, 1);

  const failed = await verifyBuildkiteIdentity(
    { token },
    async () => new Response(`Rejected token ${token}`, { status: 401 })
  );
  assert.equal(failed.ok, false);
  assert.equal(failed.error.includes(token), false);
});

test('ATAX Remote Linux and macOS adapters advertise Buildkite agent capability and generate token-safe bootstrap plans', () => {
  const linux = createLinuxRemoteAdapter({ workerId: 'linux-todadjp-hunter', hostname: 'todadjp-hunter' });
  const macos = createMacosRemoteAdapter({ workerId: 'Monking-MacMini-1-darwin-x64', hostname: 'Monking-MacMini-1.local', arch: 'x64' });

  const linuxProfile = linux.getRegistrationProfile();
  const macosProfile = macos.getRegistrationProfile();
  assert.equal(hasBuildkiteAgentCapability(linuxProfile.capabilities), true);
  assert.equal(hasBuildkiteAgentCapability(macosProfile.capabilities), true);
  assert.equal(linuxProfile.buildkiteAgent.enabled, true);
  assert.equal(macosProfile.buildkiteAgent.queue, 'atax-remote');
  assert.ok(macosProfile.buildkiteAgent.tags.includes('worker_id=Monking-MacMini-1-darwin-x64'));

  const macPlan = buildBuildkiteAgentBootstrapPlan({ workerId: 'Monking-MacMini-1-darwin-x64', platform: 'darwin', arch: 'x64' });
  const linuxPlan = buildBuildkiteAgentBootstrapPlan({ workerId: 'linux-todadjp-hunter', platform: 'linux', arch: 'x64' });
  const androidPlan = buildBuildkiteAgentBootstrapPlan({ workerId: 'phone-1', platform: 'android', arch: 'arm64-v8a' });

  assert.equal(macPlan.supported, true);
  assert.match(macPlan.installScript, /brew install buildkite\/buildkite\/buildkite-agent/);
  assert.match(macPlan.installScript, /BUILDKITE_AGENT_TOKEN/);
  assert.equal(linuxPlan.supported, true);
  assert.match(linuxPlan.installScript, /buildkite\/agent\/main\/install\.sh/);
  assert.equal(androidPlan.supported, false);
});

test('ledger-config maps Buildkite Vault account token, org slug, agent token, and queue', async () => {
  const resolved = await loadMcpRuntimeConfig(
    { __bypassConfigCache: true },
    async () => ({
      rpc: async () => ({
        settings: {},
        accounts: [
          {
            provider: 'buildkite',
            alias: 'FREE_TIER',
            accountId: 'atax-org',
            token: 'bkua_fixture_vault_token_1234567890',
            metadata: {
              agent_token: 'bkag_fixture_agent_token_1234567890',
              queue: 'atax-remote',
            },
          },
        ],
      }),
    })
  );
  assert.equal(resolved.BUILDKITE_TOKEN_FREE_TIER, 'bkua_fixture_vault_token_1234567890');
  assert.equal(resolved.BUILDKITE_ORG_SLUG_FREE_TIER, 'atax-org');
  assert.equal(resolved.BUILDKITE_AGENT_TOKEN_FREE_TIER, 'bkag_fixture_agent_token_1234567890');
  assert.equal(resolved.BUILDKITE_QUEUE_FREE_TIER, 'atax-remote');
});
