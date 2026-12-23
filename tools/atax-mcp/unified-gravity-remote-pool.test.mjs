import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createRemoteWorkerResourceSource,
  isRemoteWorkerOnline,
  normalizeRemoteWorkerToGravityDescriptor,
  resolveModuleGravityDomain,
  routeUnifiedComputeViaGravity,
} from './gravity-remote-compute-pool.mjs';
import { dispatchCapabilityArtifactToCi } from './capability-artifact-dispatcher.mjs';
import { fernaTools } from './elements/ferna-tools.mjs';
import { terraTools } from './elements/terra-tools.mjs';

const NOW = Date.parse('2026-12-23T06:00:00.000Z');

const SAMPLE_REMOTE_WORKERS = [
  {
    worker_id: 'mac-mini-darwin-x64',
    hostname: 'Monking-MacMini-1.local',
    platform: 'darwin',
    arch: 'x64',
    cpus: 4,
    status: 'idle',
    online: true,
    capabilities: ['bash', 'git', 'node', 'python3', 'ferna_worker', 'terra_worker', 'hydra_volume'],
    metadata: {
      maxConcurrency: 4,
      activeInvocations: 0,
      protocolVersions: ['atax-workflow-execution-v1'],
      fernaWorkerEnabled: true,
      terraWorkerEnabled: true,
      hydraVolumeEnabled: true,
    },
    last_heartbeat_at: '2026-12-23T05:59:50.000Z',
  },
  {
    worker_id: 'linux-hunter-x64',
    hostname: 'todadjp-hunter',
    platform: 'linux',
    arch: 'x64',
    cpus: 2,
    status: 'idle',
    online: true,
    capabilities: ['bash', 'git', 'node', 'python3'],
    metadata: {
      maxConcurrency: 4,
      activeInvocations: 1,
      protocolVersions: ['atax-workflow-execution-v1'],
    },
    last_heartbeat_at: '2026-12-23T05:59:40.000Z',
  },
  {
    worker_id: 'android-arm64-phone',
    hostname: 'Pixel-Android',
    platform: 'android',
    arch: 'arm64-v8a',
    cpus: 8,
    status: 'idle',
    online: true,
    capabilities: ['android', 'sh'],
    metadata: {
      maxConcurrency: 2,
      activeInvocations: 0,
      protocolVersions: ['atax-workflow-execution-v1'],
    },
    last_heartbeat_at: '2026-12-23T05:59:45.000Z',
  },
  {
    worker_id: 'ios-arm64-iphone',
    hostname: 'Dinil-iPhone',
    platform: 'ios',
    arch: 'arm64',
    cpus: 6,
    status: 'idle',
    online: true,
    capabilities: ['ios', 'shortcuts'],
    metadata: {
      maxConcurrency: 2,
      activeInvocations: 0,
      protocolVersions: ['atax-workflow-execution-v1'],
    },
    last_heartbeat_at: '2026-12-23T05:59:45.000Z',
  },
  {
    worker_id: 'offline-stale-worker',
    hostname: 'Offline-Box',
    platform: 'linux',
    arch: 'x64',
    cpus: 4,
    status: 'idle',
    online: false,
    connection_state: 'stale',
    last_heartbeat_at: '2026-12-22T01:00:00.000Z',
  },
];

const SAMPLE_CLOUD_AND_CI_ACCOUNTS = [
  {
    provider: 'circleci',
    providerId: 'circleci',
    alias: 'CIRCLE_PRIMARY',
    capabilities: ['ci_cd', 'compute'],
    health_state: 'healthy',
    quota_remaining: 5000,
    quota_total: 6000,
  },
  {
    provider: 'daytona',
    providerId: 'daytona',
    alias: 'DAYTONA_1',
    capabilities: ['compute'],
    health_state: 'healthy',
    quota_remaining: 100,
    quota_total: 100,
  },
  {
    provider: 'render',
    providerId: 'render',
    alias: 'RENDER_1',
    capabilities: ['hosting', 'compute'],
    health_state: 'healthy',
    quota_remaining: 700,
    quota_total: 750,
  },
];

test('createRemoteWorkerResourceSource normalizes macOS, Linux, Android, and iOS workers into secret-free Gravity descriptors', () => {
  const source = createRemoteWorkerResourceSource({
    workers: SAMPLE_REMOTE_WORKERS,
    nowMs: NOW,
  });
  const descriptors = source.discover();
  assert.equal(descriptors.length, 5);

  const byId = new Map(descriptors.map((d) => [d.id, d]));
  assert.equal(byId.get('atax_remote:mac-mini-darwin-x64')?.enabled, true);
  assert.equal(byId.get('atax_remote:mac-mini-darwin-x64')?.specs?.platform, 'darwin');
  assert.ok(byId.get('atax_remote:mac-mini-darwin-x64')?.capabilities.includes('workflow_chunk'));
  assert.equal(byId.get('atax_remote:linux-hunter-x64')?.enabled, true);
  assert.equal(byId.get('atax_remote:android-arm64-phone')?.specs?.platform, 'android');
  assert.equal(byId.get('atax_remote:ios-arm64-iphone')?.specs?.platform, 'ios');
  assert.equal(byId.get('atax_remote:offline-stale-worker')?.enabled, false);
  assert.equal(isRemoteWorkerOnline(SAMPLE_REMOTE_WORKERS[4], NOW), false);

  const nullDesc = normalizeRemoteWorkerToGravityDescriptor({}, { nowMs: NOW });
  assert.equal(nullDesc, null);
});

test('routeUnifiedComputeViaGravity routes Techne, Ferna, Terra, and Hydra through ONE Gravity engine with distinct profiles and remote workers in the compute pool', async () => {
  const computeProfiles = [
    ['techne_workflow', 'techne.workflow.v1'],
    ['ferna_furnace', 'ferna.furnace.v1'],
    ['terra_transient', 'terra.transient.v1'],
    ['hydra_sync', 'hydra.sync.v1'],
  ];

  for (const [domain, expectedProfileId] of computeProfiles) {
    const res = await routeUnifiedComputeViaGravity({
      domain,
      accounts: SAMPLE_CLOUD_AND_CI_ACCOUNTS,
      remoteWorkers: SAMPLE_REMOTE_WORKERS,
      nowMs: NOW,
    });

    assert.equal(res.engine, 'gravity');
    assert.equal(res.domain, domain);
    assert.equal(res.profileId, expectedProfileId);
    assert.equal(res.status, 'routed');
    assert.equal(res.remoteWorkersConsidered, 5);
    assert.equal(res.onlineRemoteWorkersCount, 4);
    assert.ok(
      res.rankedCandidates.some((c) => c.resource?.provider === 'atax_remote'),
      `${domain} must include online atax_remote workers in ranked compute pool`
    );
    assert.equal(res.selectedProvider, 'atax_remote', `${domain} should prefer healthy free atax_remote worker when online`);
    assert.equal(res.selectedIsRemoteWorker, true);
  }

  // Terra persistent hosting uses the same Gravity engine under its distinct hosting profile (`terra.burrow.v1`)
  const hostingRes = await routeUnifiedComputeViaGravity({
    domain: 'terra_burrow',
    accounts: SAMPLE_CLOUD_AND_CI_ACCOUNTS,
    remoteWorkers: SAMPLE_REMOTE_WORKERS,
    nowMs: NOW,
  });
  assert.equal(hostingRes.engine, 'gravity');
  assert.equal(hostingRes.domain, 'terra_burrow');
  assert.equal(hostingRes.profileId, 'terra.burrow.v1');
  assert.equal(hostingRes.status, 'routed');
  assert.equal(hostingRes.selectedProvider, 'render');

  // When all remote workers are offline, Gravity fails over cleanly to external CI / cloud compute
  const offlineOnly = [SAMPLE_REMOTE_WORKERS[4]];
  const failover = await routeUnifiedComputeViaGravity({
    domain: 'hydra_sync',
    accounts: SAMPLE_CLOUD_AND_CI_ACCOUNTS,
    remoteWorkers: offlineOnly,
    nowMs: NOW,
  });
  assert.equal(failover.profileId, 'hydra.sync.v1');
  assert.equal(failover.onlineRemoteWorkersCount, 0);
  assert.equal(failover.selectedIsRemoteWorker, false);
  assert.notEqual(failover.selectedProvider, 'atax_remote');
  assert.ok(failover.selectedProvider, 'Should select a non-remote provider when remote workers are offline');
});

test('resolveModuleGravityDomain maps every module slug cleanly to its canonical Gravity profile', () => {
  assert.equal(resolveModuleGravityDomain('module-hydra'), 'hydra_sync');
  assert.equal(resolveModuleGravityDomain('module-terra'), 'terra_transient');
  assert.equal(resolveModuleGravityDomain('module-terra', 'burrow_hosting'), 'terra_burrow');
  assert.equal(resolveModuleGravityDomain('module-ferna'), 'ferna_furnace');
  assert.equal(resolveModuleGravityDomain('module-techne'), 'techne_workflow');
});

test('dispatchCapabilityArtifactToCi routes Hydra and Terra through unified Gravity profiles and dispatches to online ATAX Remote workers first', async () => {
  const executedOnRemote = [];
  const hydraRes = await dispatchCapabilityArtifactToCi({
    capability: 'module-hydra',
    repository: 'dinilmusick/ATAX',
    accounts: SAMPLE_CLOUD_AND_CI_ACCOUNTS,
    remoteWorkers: SAMPLE_REMOTE_WORKERS,
    remoteWorkerExecutor: async (payload) => {
      executedOnRemote.push(payload);
      return { ok: true, dispatched: true, jobId: 'job_remote_hydra_1' };
    },
    variables: {
      DRIVE_ID: 'primary',
      TARGET_REPOSITORY: 'dinilmusick/ATAX',
      MAX_REPOS: 10,
      ATAX_VAULT_BROKER_URL: 'https://atax.example/broker',
      ATAX_VAULT_LEASE_TOKEN: 'lease_test',
    },
    nowMs: NOW,
  });

  assert.equal(hydraRes.ok, true);
  assert.equal(hydraRes.orchestrator_mode, 'unified_gravity_remote_worker');
  assert.equal(hydraRes.gravity.profileId, 'hydra.sync.v1');
  assert.equal(hydraRes.gravity.selectedProvider, 'atax_remote');
  assert.equal(hydraRes.dispatch.provider, 'atax_remote');
  assert.equal(executedOnRemote.length, 1);

  const terraRes = await dispatchCapabilityArtifactToCi({
    capability: 'module-terra',
    repository: 'dinilmusick/ATAX',
    workloadType: 'burrow_deploy',
    accounts: SAMPLE_CLOUD_AND_CI_ACCOUNTS,
    remoteWorkers: SAMPLE_REMOTE_WORKERS,
    remoteWorkerExecutor: async () => ({ ok: true, dispatched: true, jobId: 'job_remote_terra_1' }),
    variables: {
      BURROW_ID: 'burrow_1',
      BURROW_NAME: 'Test Burrow',
      TARGET_PROVIDER: 'cloudflare',
      BUILD_COMMAND: 'npm run build',
      DEPLOY_COMMAND: 'npm run deploy',
    },
    nowMs: NOW,
  });

  assert.equal(terraRes.ok, true);
  assert.equal(terraRes.forbid_github_ci, true);
  assert.equal(terraRes.gravity.profileId, 'terra.transient.v1');
  assert.equal(terraRes.gravity.selectedProvider, 'atax_remote');
});

test('atax_ferna_shard_attach and atax_terra_shard_attach enforce Codespaces ban without ReferenceError and allow atax_remote', async () => {
  const fernaAttach = fernaTools.find((t) => t.name === 'atax_ferna_shard_attach');
  const terraAttach = terraTools.find((t) => t.name === 'atax_terra_shard_attach');
  assert.ok(fernaAttach);
  assert.ok(terraAttach);

  const fernaBlocked = await fernaAttach.invoke(
    { furnaceId: 'f_1', category: 'worker', provider: 'github_codespaces' },
    { env: { __dispatchFerna: async () => ({ status: 200, body: { ok: true } }) } },
  );
  assert.equal(fernaBlocked.ok, false);
  assert.match(fernaBlocked.error, /Codespaces/i);

  const terraBlocked = await terraAttach.invoke(
    { burrowId: 'b_1', category: 'worker', provider: 'codespaces' },
    { env: { __dispatchTerra: async () => ({ status: 200, body: { ok: true } }) } },
  );
  assert.equal(terraBlocked.ok, false);
  assert.match(terraBlocked.error, /Codespaces/i);

  const fernaRemote = await fernaAttach.invoke(
    { furnaceId: 'f_1', category: 'worker', provider: 'atax_remote', remoteWorkerId: 'mac-mini-darwin-x64' },
    { env: { __dispatchFerna: async () => ({ status: 201, body: { ok: true, id: 'shard_1' } }) } },
  );
  assert.equal(fernaRemote.ok, true);

  const terraRemote = await terraAttach.invoke(
    { burrowId: 'b_1', category: 'worker', provider: 'atax_remote', remoteWorkerId: 'mac-mini-darwin-x64' },
    { env: { __dispatchTerra: async () => ({ status: 201, body: { ok: true, id: 'shard_2' } }) } },
  );
  assert.equal(terraRemote.ok, true);
});
