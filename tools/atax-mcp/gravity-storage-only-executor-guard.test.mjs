import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GRAVITY_STORAGE_ONLY_PROVIDERS,
  createAtaxGravityProfileRegistry,
  isStorageOnlyProvider,
} from '../../shared/gravity-policy.mjs';
import { createAtaxGravityRuntime } from '../../shared/gravity/atax-runtime.mjs';
import { routeTechneWorkflowNodeViaGravity } from './gravity-resource-sources.mjs';
import {
  createDistributedWorkflowDispatcher,
  createGenericComputeTargetAdapter,
  createWorkflowDispatchStore,
  mapGravityResourceToTargetClass,
} from './distributed-workflow-dispatcher.mjs';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');

function storageOnlyAccount(overrides = {}) {
  return {
    id: 'acc_b2_1',
    provider: 'backblaze_b2',
    account_alias: 'tivadjp',
    status: 'active',
    capabilities: ['storage', 'usage'],
    ...overrides,
  };
}

test('storage-only provider policy: Backblaze B2 and peers are never compute providers', () => {
  assert.deepEqual(GRAVITY_STORAGE_ONLY_PROVIDERS, ['backblaze_b2', 'tigris', 'r2', 's3']);
  assert.equal(isStorageOnlyProvider('backblaze_b2'), true);
  assert.equal(isStorageOnlyProvider('Backblaze-B2'), true);
  assert.equal(isStorageOnlyProvider('tigris'), true);
  assert.equal(isStorageOnlyProvider('cloudflare_workers'), false);
  assert.equal(isStorageOnlyProvider('daytona'), false);
  assert.equal(isStorageOnlyProvider(''), false);

  const registry = createAtaxGravityProfileRegistry();
  const techne = registry.list().find((p) => p.id === 'techne.workflow.v1');
  assert.ok(techne, 'techne.workflow.v1 profile is registered');
  for (const provider of GRAVITY_STORAGE_ONLY_PROVIDERS) {
    assert.ok(
      techne.hardExclusions.excludedProviders.includes(provider),
      `techne.workflow.v1 hard-excludes ${provider}`
    );
  }
  assert.ok(
    techne.hardExclusions.rules.some((r) => r.id === 'forbid-storage-only-compute-global'),
    'techne.workflow.v1 carries the storage-only hard rule'
  );
});

test('mapGravityResourceToTargetClass rejects storage-only providers even with a valid meta targetClass', () => {
  for (const provider of ['backblaze_b2', 'tigris', 'r2', 's3']) {
    assert.throws(
      () => mapGravityResourceToTargetClass({ provider, targetClass: 'cloud_sandbox' }),
      (err) => {
        assert.equal(err.code, 'STORAGE_PROVIDER_NOT_COMPUTE');
        assert.equal(err.retryable, false);
        return true;
      },
      `${provider} must be rejected at the dispatch boundary`
    );
  }
  assert.throws(
    () => mapGravityResourceToTargetClass({ provider: 'backblaze_b2', metadata: { targetClass: 'cloud_sandbox' } }),
    (err) => err.code === 'STORAGE_PROVIDER_NOT_COMPUTE'
  );
  assert.equal(
    mapGravityResourceToTargetClass({ provider: 'cloudflare_workers', targetClass: 'cloud_remote' }),
    'cloud_remote',
    'compute providers keep working'
  );
});

test('unified compute pool never synthesizes compute resources for storage-only accounts', async () => {
  const storageOnlyOnly = await routeTechneWorkflowNodeViaGravity(
    { accounts: [storageOnlyAccount()], remoteWorkers: [], deployments: [] },
    { workloadKind: 'workflow_node' },
    NOW
  );
  assert.equal(storageOnlyOnly.ok, false, 'a storage-only account cannot satisfy techne.workflow.v1');
  assert.equal(storageOnlyOnly.selected, null);

  const mixed = await routeTechneWorkflowNodeViaGravity(
    {
      accounts: [
        storageOnlyAccount(),
        {
          id: 'acc_circleci_1',
          provider: 'circleci',
          account_alias: 'circleci-prod',
          status: 'active',
          capabilities: ['ci', 'compute', 'transient'],
        },
      ],
      remoteWorkers: [],
      deployments: [],
    },
    { workloadKind: 'workflow_node' },
    NOW
  );
  assert.equal(mixed.ok, true);
  assert.equal(mixed.selected.provider, 'circleci');
  assert.ok(
    mixed.rankedCandidates.every((c) => c.provider !== 'backblaze_b2'),
    'backblaze_b2 never appears as a ranked compute candidate'
  );
});

test('Gravity engine hard-excludes storage-only descriptors at the profile boundary (defense in depth)', async () => {
  const runtime = createAtaxGravityRuntime();
  runtime.discovery.registerSource({
    id: 'test-storage-only-source',
    domains: ['compute'],
    discover: async () => [
      {
        id: 'compute:backblaze_b2:TIVADJP',
        domain: 'compute',
        provider: 'backblaze_b2',
        account: 'TIVADJP',
        capabilities: ['cloud_sandbox'],
        health: { state: 'healthy' },
        load: { active: 0, recentDispatches: 0 },
        quota: { total: 10, used: 0, remaining: 10, unit: 'gb_storage' },
        tier: 'free',
        cost: { tier: 'free' },
        specs: {
          platforms: ['linux'],
          architectures: ['x64'],
          cpuCores: 2,
          memoryGb: 4,
          ephemeral: true,
          persistence: 'ephemeral',
          executionClass: 'cloud_sandbox',
          targetClass: 'cloud_sandbox',
        },
        preference: 0.95,
        tags: ['cloud_sandbox'],
        metadata: { providerId: 'backblaze_b2', alias: 'TIVADJP', targetClass: 'cloud_sandbox', executionClass: 'cloud_sandbox' },
      },
    ],
  });

  for (const profileKey of ['techne_workflow', 'ferna_furnace', 'terra_transient', 'hydra_sync']) {
    const decision = await runtime.route(profileKey, { requirements: { workloadKind: 'workflow_node' } }, { nowMs: NOW });
    const selectedProvider = decision.selected?.resource?.provider || null;
    assert.notEqual(selectedProvider, 'backblaze_b2', `${profileKey} must never select a storage-only provider`);
  }
});

test('generic compute target adapter reports executorConfigured', () => {
  const withoutExecutor = createGenericComputeTargetAdapter({ targetClass: 'cloud_sandbox' });
  assert.equal(withoutExecutor.executorConfigured, false);
  const withExecutor = createGenericComputeTargetAdapter({
    targetClass: 'cloud_sandbox',
    executor: async () => ({ ok: true }),
  });
  assert.equal(withExecutor.executorConfigured, true);
});

test('selectExecutableGravityTarget quarantines executor-less target classes and fails over', async () => {
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore: createWorkflowDispatchStore(),
    gravityPool: {
      accounts: [
        {
          id: 'acc_daytona_1',
          provider: 'daytona',
          account_alias: 'daytona-dev',
          status: 'active',
          weight: 3,
          capabilities: ['sandbox', 'compute'],
        },
        {
          id: 'acc_circleci_1',
          provider: 'circleci',
          account_alias: 'circleci-prod',
          status: 'active',
          capabilities: ['ci', 'compute', 'transient'],
        },
      ],
      remoteWorkers: [],
      deployments: [],
    },
  });

  const decision = await dispatcher.selectExecutableGravityTarget({
    node: { id: 'node-1', kind: 'workflow_node' },
    workflow: null,
    policy: {},
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.selected.provider, 'circleci', 'failover reaches an executable target class');
  assert.ok(
    decision.quarantinedProviders.includes('daytona'),
    'the executor-less cloud_sandbox provider is quarantined'
  );
});

test('selectExecutableGravityTarget returns not-ok when every candidate lacks an executor', async () => {
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore: createWorkflowDispatchStore(),
    gravityPool: {
      accounts: [
        {
          id: 'acc_daytona_1',
          provider: 'daytona',
          account_alias: 'daytona-dev',
          status: 'active',
          capabilities: ['sandbox', 'compute'],
        },
      ],
      remoteWorkers: [],
      deployments: [],
    },
  });

  const decision = await dispatcher.selectExecutableGravityTarget({
    node: { id: 'node-1', kind: 'workflow_node' },
    workflow: null,
    policy: {},
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.selected, null);
  assert.deepEqual(decision.quarantinedProviders, ['daytona']);
});
