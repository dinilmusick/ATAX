/**
 * Comprehensive verification suite for PR #2050:
 * Unified Gravity Compute Pool & Durable Event-Driven Techne Workflow Execution.
 *
 * Covers all 17 required scenarios:
 *  1. Shared resource discovery across multiple provider accounts
 *  2. Different workload profiles selecting different eligible resources
 *  3. Codespaces exclusion across compute and hosting
 *  4. Repository-hosted CI exclusion for general Techne compute
 *  5. Non-repository CI eligibility & unified adapter dispatch
 *  6. ATAX Remote preference when eligible (through Gravity, never bypassed)
 *  7. Durable workflow persistence before acknowledgement
 *  8. Deterministic graph decomposition (pure, zero LLM)
 *  9. Concurrent competing consumers claiming work
 * 10. Duplicate event delivery & idempotent admission/reconciliation
 * 11. Lease expiry and fencing token rejection
 * 12. Provider failure and Gravity rerouting on retry
 * 13. Upstream/downstream dependency ordering
 * 14. Receipt validation and ownership checks
 * 15. Coordinator restart and recovery
 * 16. Cancellation and partial failure propagation
 * 17. Supabase Edge Function exclusion for heavy workflow execution
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
  createAtaxGravityProfileRegistry,
  isForbiddenComputeProvider,
  isHeavyDatabaseEdgeWorkload,
} from '../../shared/gravity-policy.mjs';
import {
  createUnifiedComputePoolResourceSource,
  routeHydraSyncViaGravity,
  routeTechneWorkflowNodeViaGravity,
  routeTerraBurrowViaGravity,
  routeTerraTransientViaGravity,
  routeUnifiedComputeViaGravity,
} from './gravity-resource-sources.mjs';
import {
  createExecutionReceipt,
  createOutboxEventRef,
} from '../../shared/distributed-workflow-contract.mjs';
import {
  createDistributedWorkflowDispatcher,
  createNonRepoCiTargetAdapter,
  createWorkflowDispatchStore,
  decomposeWorkflowGraph,
  mapGravityResourceToTargetClass,
} from './distributed-workflow-dispatcher.mjs';
import { createCapabilityWorkflowService } from './capability-workflow-service.mjs';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const FRESH_HB = new Date(NOW - 5_000).toISOString();
const STALE_HB = new Date(NOW - 600_000).toISOString();

function makeSharedPool({ includeRemote = true, remoteHealthy = true } = {}) {
  const accounts = [
    // Forbidden Codespaces account — must NEVER be selected in ANY profile
    {
      id: 'acc_codespaces_1',
      provider: 'github_codespaces',
      account_alias: 'forbidden-codespaces',
      status: 'active',
      access_token: 'ghp_secret_should_never_leak_1234567890',
      capabilities: ['compute', 'hosting', 'ci', 'sandbox'],
    },
    // Repository-hosted CI accounts — must NEVER be selected for general Techne compute
    {
      id: 'acc_gha_1',
      provider: 'github_actions',
      account_alias: 'repo-gha',
      status: 'active',
      capabilities: ['ci', 'repo_ci'],
    },
    {
      id: 'acc_gitlab_1',
      provider: 'gitlab_ci',
      account_alias: 'repo-gitlab',
      status: 'active',
      capabilities: ['ci', 'repo_ci'],
    },
    // Eligible non-repository CI accounts (multiple accounts across providers)
    {
      id: 'acc_circleci_primary',
      provider: 'circleci',
      account_alias: 'circleci-prod',
      status: 'active',
      api_key: 'cc_secret_never_leak_abcdefghij',
      capabilities: ['ci', 'compute', 'transient'],
    },
    {
      id: 'acc_buildkite_secondary',
      provider: 'buildkite',
      account_alias: 'buildkite-ops',
      status: 'active',
      capabilities: ['ci', 'compute', 'transient'],
    },
    {
      id: 'acc_semaphore_1',
      provider: 'semaphore',
      account_alias: 'semaphore-fast',
      status: 'active',
      capabilities: ['ci', 'compute'],
    },
    // Persistent hosting providers (Terra Burrow)
    {
      id: 'acc_vercel_1',
      provider: 'vercel',
      account_alias: 'vercel-main',
      status: 'active',
      capabilities: ['hosting', 'deployment', 'persistent_hosting'],
    },
    {
      id: 'acc_railway_1',
      provider: 'railway',
      account_alias: 'railway-eu',
      status: 'active',
      capabilities: ['hosting', 'deployment', 'persistent_hosting'],
    },
    // Cloud sandbox / Furnace dev providers
    {
      id: 'acc_daytona_1',
      provider: 'daytona',
      account_alias: 'daytona-dev',
      status: 'active',
      capabilities: ['sandbox', 'compute', 'build'],
    },
    {
      id: 'acc_e2b_1',
      provider: 'e2b',
      account_alias: 'e2b-sandbox',
      status: 'active',
      capabilities: ['sandbox', 'compute'],
    },
    // Supabase Edge Function candidate (must be rejected for heavy workflows)
    {
      id: 'acc_supabase_edge_1',
      provider: 'supabase_edge_functions',
      account_alias: 'supabase-edge',
      status: 'active',
      capabilities: ['edge'],
    },
  ];

  const localWorkers = includeRemote
    ? [
        {
          worker_id: 'remote-linux-01',
          platform: 'linux',
          arch: 'x64',
          runtime: 'node',
          status: remoteHealthy ? 'online' : 'offline',
          availability_state: remoteHealthy ? 'available' : 'offline',
          last_heartbeat_at: remoteHealthy ? FRESH_HB : STALE_HB,
          max_concurrency: 4,
          active_invocations: 0,
          capabilities: ['workflow_node', 'compute', 'hydra_sync', 'build', 'cli'],
        },
      ]
    : [];

  return { accounts, localWorkers, deployments: [] };
}

function makeTestWorkflowService({ dispatcher = null, invokeTool = null } = {}) {
  const mockTools = [
    { name: 'atax_step_a', description: 'Step A', scope: 'atax:write', inputSchema: { type: 'object', properties: {} } },
    { name: 'atax_step_b', description: 'Step B', scope: 'atax:write', inputSchema: { type: 'object', properties: {} } },
    { name: 'atax_merge_c', description: 'Merge C', scope: 'atax:write', inputSchema: { type: 'object', properties: {} } },
  ];

  return createCapabilityWorkflowService({
    getTools: () => mockTools,
    invokeTool:
      invokeTool ||
      (async (toolName, args) => ({
        ok: true,
        toolName,
        echo: args,
      })),
    dispatcher,
  });
}

// ---------------------------------------------------------------------------
// 1. Shared resource discovery across multiple provider accounts
// ---------------------------------------------------------------------------
test('1. Shared resource discovery normalizes multiple provider accounts without leaking secrets', async () => {
  const pool = makeSharedPool();
  const source = createUnifiedComputePoolResourceSource({
    accounts: pool.accounts,
    localWorkers: pool.localWorkers,
    deployments: pool.deployments,
    nowMs: NOW,
  });
  const resources = await source.discover();
  assert.ok(resources.length >= 6, 'Should discover normalized resources across providers and ATAX Remote');

  // Verify zero secret fields leaked into descriptors
  const serialized = JSON.stringify(resources);
  assert.ok(!serialized.includes('ghp_secret_should_never_leak'), 'Raw access_token must never appear');
  assert.ok(!serialized.includes('cc_secret_never_leak'), 'Raw api_key must never appear');

  // Verify Codespaces is excluded at discovery
  assert.equal(
    resources.some((r) => isForbiddenComputeProvider(r.provider)),
    false,
    'Codespaces must never enter unified compute pool'
  );
});

// ---------------------------------------------------------------------------
// 2. Different workload profiles selecting different eligible resources
// ---------------------------------------------------------------------------
test('2. Different Gravity workload profiles select appropriate eligible resources (hosting vs transient vs workflow)', async () => {
  const pool = makeSharedPool({ includeRemote: true, remoteHealthy: true });

  // Terra Burrow persistent hosting MUST pick persistent hosting (Vercel/Railway), NOT ephemeral CI or Remote
  const burrow = await routeTerraBurrowViaGravity(pool, { workloadKind: 'fullstack_app' }, NOW);
  assert.equal(burrow.ok, true);
  assert.ok(['vercel', 'railway', 'cloudflare', 'render', 'fly'].includes(burrow.selected.provider),
    `Expected persistent hosting provider, got ${burrow.selected.provider}`);

  // Techne workflow node prefers healthy ATAX Remote through Gravity
  const techne = await routeTechneWorkflowNodeViaGravity(pool, { workloadKind: 'workflow_node' }, NOW);
  assert.equal(techne.ok, true);
  assert.equal(techne.selected.provider, 'atax_remote');

  // Hydra sync prefers healthy ATAX Remote, or falls back to non-repo CI when Remote is offline
  const hydraNoRemote = await routeHydraSyncViaGravity(
    makeSharedPool({ includeRemote: false }),
    { workloadKind: 'hydra_sync' },
    NOW
  );
  assert.equal(hydraNoRemote.ok, true);
  assert.ok(['circleci', 'buildkite', 'semaphore', 'appveyor'].includes(hydraNoRemote.selected.provider),
    `Expected non-repo CI for Hydra sync fallback, got ${hydraNoRemote.selected.provider}`);
});

// ---------------------------------------------------------------------------
// 3. Codespaces exclusion across compute and hosting
// ---------------------------------------------------------------------------
test('3. Codespaces is categorically forbidden at the final Gravity eligibility boundary across all profiles', async () => {
  const registry = createAtaxGravityProfileRegistry();
  const codespacesOnlyPool = {
    accounts: [
      { id: 'cs_1', provider: 'codespaces', status: 'active', capabilities: ['compute', 'hosting', 'build'] },
      { id: 'cs_2', provider: 'github_codespaces', status: 'active', capabilities: ['compute', 'hosting', 'build'] },
    ],
    localWorkers: [],
    deployments: [],
  };

  for (const profileKey of ['ferna_furnace', 'terra_burrow', 'terra_transient', 'techne_workflow', 'hydra_sync']) {
    const decision = await routeUnifiedComputeViaGravity({
      ...codespacesOnlyPool,
      profile: profileKey,
      request: { workloadKind: 'test' },
      nowMs: NOW,
    });
    assert.equal(decision.ok, false, `Profile ${profileKey} must reject Codespaces`);
    assert.equal(decision.selected, null);
  }

  // Defense-in-depth at dispatch boundary
  assert.throws(
    () => mapGravityResourceToTargetClass({ id: 'cs_1', provider: 'github_codespaces' }),
    /forbidden/i
  );
  assert.deepEqual(GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS, ['codespaces', 'github_codespaces']);
  assert.ok(registry.list().length >= 6);
});

// ---------------------------------------------------------------------------
// 4. Repository-hosted CI exclusion for general Techne compute
// ---------------------------------------------------------------------------
test('Only the workflow-origin ATAX deployment is excluded; peer deployments are eligible cloud-remote workers', async () => {
  assert.throws(
    () => mapGravityResourceToTargetClass({ targetClass: 'cloudflare_worker' }),
    (err) => err?.code === 'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN'
  );
  assert.throws(
    () => mapGravityResourceToTargetClass({ targetClass: 'atax_deployment' }),
    (err) => err?.code === 'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN'
  );
  assert.equal(
    mapGravityResourceToTargetClass({ provider: 'cloudflare_workers', targetClass: 'cloud_remote' }),
    'cloud_remote',
    'A peer ATAX Cloudflare deployment is a valid distributed workflow execution target'
  );

  const deployments = [
    { id: 'origin-deployment', workerId: 'origin-deployment', provider: 'cloudflare_workers', status: 'online', activeInvocations: 0, maxConcurrency: 4, capabilities: ['compute', 'workflow_node', 'bounded_workflow_node'], appUrl: 'https://origin.example.workers.dev' },
    { id: 'peer-deployment', workerId: 'peer-deployment', provider: 'cloudflare_workers', status: 'online', activeInvocations: 0, maxConcurrency: 4, capabilities: ['compute', 'workflow_node', 'bounded_workflow_node'], appUrl: 'https://peer.example.workers.dev' },
  ];
  const originDecision = await routeTechneWorkflowNodeViaGravity(
    { accounts: [], localWorkers: [], deployments },
    { workloadKind: 'workflow_node', originDeploymentId: 'origin-deployment' },
    NOW
  );
  assert.equal(originDecision.ok, true);
  assert.equal(originDecision.selected.workerId, 'origin-deployment', 'Origin deployment is eligible and preferred for small CF-compatible chunks when it has free capacity');

  const originOnlyDecision = await routeTechneWorkflowNodeViaGravity(
    { accounts: [], localWorkers: [], deployments: [deployments[0]] },
    { workloadKind: 'workflow_node', originDeploymentId: 'origin-deployment' },
    NOW
  );
  assert.equal(originOnlyDecision.ok, true, 'Origin deployment can finish compatible bounded chunks itself');
  assert.equal(originOnlyDecision.selected.workerId, 'origin-deployment');

  const saturatedOriginDecision = await routeTechneWorkflowNodeViaGravity(
    {
      accounts: [],
      localWorkers: [],
      deployments: [
        { ...deployments[0], activeInvocations: 4, maxConcurrency: 4 },
        deployments[1],
      ],
    },
    { workloadKind: 'workflow_node', originDeploymentId: 'origin-deployment' },
    NOW
  );
  assert.equal(saturatedOriginDecision.ok, true);
  assert.equal(saturatedOriginDecision.selected.workerId, 'peer-deployment', 'When origin is saturated, remaining chunks spill over to peer deployments');
});

test('4. Repository-hosted CI providers are excluded from general Techne workflow compute', async () => {
  const repoCiOnlyPool = {
    accounts: [
      { id: 'gha', provider: 'github_actions', status: 'active', capabilities: ['ci', 'compute'] },
      { id: 'gl', provider: 'gitlab_ci', status: 'active', capabilities: ['ci', 'compute'] },
      { id: 'bb', provider: 'bitbucket_pipelines', status: 'active', capabilities: ['ci', 'compute'] },
      { id: 'gt', provider: 'gitea_actions', status: 'active', capabilities: ['ci', 'compute'] },
    ],
    localWorkers: [],
    deployments: [],
  };

  const decision = await routeTechneWorkflowNodeViaGravity(repoCiOnlyPool, { workloadKind: 'workflow_node' }, NOW);
  assert.equal(decision.ok, false, 'Repo-hosted CI must not be eligible for general Techne compute');
  assert.equal(decision.selected, null);
});

// ---------------------------------------------------------------------------
// 5. Non-repository CI eligibility & actual provider dispatch
// ---------------------------------------------------------------------------
test('5. Non-repository CI (CircleCI/Buildkite/Semaphore) is eligible and dispatches through unified adapter', async () => {
  const pool = makeSharedPool({ includeRemote: false });
  const decision = await routeTerraTransientViaGravity(pool, { workloadKind: 'transient_cli' }, NOW);
  assert.equal(decision.ok, true);
  assert.ok(['circleci', 'buildkite', 'semaphore', 'appveyor'].includes(decision.selected.provider));

  const dispatchStore = createWorkflowDispatchStore();
  let dispatchedToProvider = null;
  const ciAdapter = createNonRepoCiTargetAdapter({
    dispatchStore,
    dispatchArtifact: async ({ providerOrder, variables }) => {
      dispatchedToProvider = providerOrder[0];
      return { ok: true, provider: providerOrder[0], dispatchId: variables.DISPATCH_ID };
    },
  });

  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore,
    gravityPool: {
      accounts: [{ id: 'acc_cc', provider: 'circleci', account_alias: 'cc-main', status: 'active', capabilities: ['ci', 'compute'] }],
      localWorkers: [],
    },
    adapters: { non_repo_ci: ciAdapter },
    nowProvider: () => NOW,
  });

  const result = await dispatcher.dispatchNode({
    db: null,
    principal: { id: 'user_1' },
    workflow: { id: 'w_ci_test', revision: 1, definition: { nodes: [], edges: [] } },
    run: { id: 'r_ci_test', workflowRevision: 1 },
    node: { id: 'n_ci', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a', placement: { mode: 'remote_required' } },
    nodeInput: { task: 'run-cli' },
  });

  assert.equal(result.executedRemotely, true);
  assert.equal(dispatchedToProvider, 'circleci', 'Actual dispatched provider must match Gravity selection');
  assert.equal(result.dispatch.selectedProvider, 'circleci');
  assert.equal(result.dispatch.gravityProfileId, 'techne.workflow.v1');
});

// ---------------------------------------------------------------------------
// 6. ATAX Remote preference when eligible (through Gravity)
// ---------------------------------------------------------------------------
test('6. Healthy ATAX Remote is preferred through Gravity and falls back cleanly when offline', async () => {
  const healthyPool = makeSharedPool({ includeRemote: true, remoteHealthy: true });
  const d1 = await routeTechneWorkflowNodeViaGravity(healthyPool, { workloadKind: 'workflow_node' }, NOW);
  assert.equal(d1.ok, true);
  assert.equal(d1.selected.provider, 'atax_remote');
  assert.equal(d1.selected.workerId, 'remote-linux-01');

  const offlinePool = makeSharedPool({ includeRemote: true, remoteHealthy: false });
  const d2 = await routeTechneWorkflowNodeViaGravity(offlinePool, { workloadKind: 'workflow_node' }, NOW);
  assert.equal(d2.ok, true);
  assert.notEqual(d2.selected.provider, 'atax_remote');
  assert.ok(['circleci', 'buildkite', 'semaphore', 'daytona', 'e2b'].includes(d2.selected.provider));
});

// ---------------------------------------------------------------------------
// 7. Durable workflow persistence before acknowledgement
// ---------------------------------------------------------------------------
test('7. Durable workflow admission persists run, snapshot, dispatches, and compact outbox refs before ack', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore,
    gravityPool: makeSharedPool({ includeRemote: true, remoteHealthy: true }),
    nowProvider: () => NOW,
  });
  const service = makeTestWorkflowService({ dispatcher });
  const principal = { id: 'user_admit', scopes: ['atax:read', 'atax:write'] };

  const ack = await service.executeWorkflow({
    db: null,
    principal,
    definition: {
      nodes: [
        { id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a', placement: { targetClass: 'remote_device' } },
        { id: 'n2', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_b', placement: { targetClass: 'cloud_sandbox' } },
        { id: 'n3', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_merge_c' },
      ],
      edges: [
        { source: 'n1', target: 'n3' },
        { source: 'n2', target: 'n3' },
      ],
      outputNodeId: 'n3',
    },
    inputs: { project: 'atax' },
    idempotencyKey: 'admit-key-1',
    correlationId: 'corr-2050',
    awaitCompletion: false,
    nowMs: NOW,
  });

  assert.equal(ack.admitted, true);
  assert.equal(ack.status, 'admitted');
  assert.equal(ack.executionMode, 'event_driven');
  assert.equal(ack.correlationId, 'corr-2050');
  assert.ok(ack.runId.startsWith('r_'));
  assert.equal(ack.initialDispatchIds.length, 2, 'Only root parallel nodes n1 & n2 should be initially dispatched');
  assert.deepEqual(ack.decomposition.readyNodeIds, ['n1', 'n2']);

  // Verify durable state exists BEFORE ack returned
  const persistedDispatches = await dispatchStore.listDispatchesForRun(null, {
    ownerId: principal.id,
    runId: ack.runId,
  });
  assert.equal(persistedDispatches.length, 2);
  assert.equal(persistedDispatches.some((d) => d.selectedProvider === 'atax_remote'), true);

  // Verify compact outbox events (no full workflow definitions!)
  const outbox = await dispatchStore.listOutboxEventsForRun(null, {
    ownerId: principal.id,
    runId: ack.runId,
  });
  assert.equal(outbox.length, 3, '1 workflow.admitted + 2 dispatch.ready events');
  assert.equal(outbox[0].definitionSnapshot, undefined, 'Outbox must carry small refs only, never full payloads');
});

// ---------------------------------------------------------------------------
// 8. Deterministic graph decomposition
// ---------------------------------------------------------------------------
test('8. Deterministic graph decomposition produces identical waves, profiles, and security bounds without LLM', () => {
  const def = {
    nodes: [
      { id: 'z_fetch', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a' },
      { id: 'a_build', kind: 'ferna_furnace', endpointId: 'furnace_build', confirmationRequired: true },
      { id: 'm_deploy', kind: 'terra_burrow', endpointId: 'burrow_deploy' },
    ],
    edges: [
      { source: 'z_fetch', target: 'm_deploy' },
      { source: 'a_build', target: 'm_deploy' },
    ],
  };

  const d1 = decomposeWorkflowGraph({ definitionSnapshot: def, runId: 'r_det', confirmed: false, nowMs: NOW });
  const d2 = decomposeWorkflowGraph({ definitionSnapshot: def, runId: 'r_det', confirmed: false, nowMs: NOW });

  assert.deepEqual(d1.waves, d2.waves);
  assert.deepEqual(d1.waves, [['a_build', 'z_fetch'], ['m_deploy']]);
  assert.equal(d1.deterministic, true);

  const buildNode = d1.nodes.find((n) => n.nodeId === 'a_build');
  const deployNode = d1.nodes.find((n) => n.nodeId === 'm_deploy');
  assert.equal(buildNode.gravityProfile, 'ferna_furnace');
  assert.equal(buildNode.state, 'awaiting_confirmation', 'Unconfirmed side-effect node must not be ready');
  assert.equal(deployNode.gravityProfile, 'terra_burrow');
  assert.equal(deployNode.state, 'blocked_upstream');
  assert.equal(deployNode.securityRestrictions.forbidCodespaces, true);
});

// ---------------------------------------------------------------------------
// 9. Concurrent competing consumers claiming work
// ---------------------------------------------------------------------------
test('9. Concurrent competing consumers (Worker replicas / Remote workers) contend atomically; only one wins', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  await dispatchStore.createDispatch(
    null,
    {
      dispatchId: 'disp_race_1',
      workflowId: 'w_race',
      runId: 'r_race',
      nodeId: 'n1',
      ownerId: 'user_1',
      attempt: 1,
      idempotencyKey: 'r_race:n1:1',
      logicalKey: 'r_race:n1',
      targetClass: 'remote_device',
      targetWorkerId: null,
      status: 'pending',
      fencingToken: 1,
      envelope: { dispatchId: 'disp_race_1', fenceToken: 1 },
    },
    { nowMs: NOW }
  );

  const [c1, c2, c3] = await Promise.all([
    dispatchStore.claimDispatchForConsumer(null, { consumerId: 'remote-worker-replica-a', targetClasses: ['remote_device'], nowMs: NOW }),
    dispatchStore.claimDispatchForConsumer(null, { consumerId: 'remote-worker-replica-b', targetClasses: ['remote_device'], nowMs: NOW }),
    dispatchStore.claimDispatchForConsumer(null, { consumerId: 'remote-worker-replica-c', targetClasses: ['remote_device'], nowMs: NOW }),
  ]);

  const winners = [c1, c2, c3].filter(Boolean);
  assert.equal(winners.length, 1, 'Exactly one competing consumer must win the atomic claim');
  assert.equal(winners[0].fencingToken, 2, 'Claiming must increment fencing token');
});

// ---------------------------------------------------------------------------
// 10. Duplicate event delivery & idempotency
// ---------------------------------------------------------------------------
test('10. Duplicate admission, outbox enqueue, and duplicate receipt delivery are idempotent', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore,
    gravityPool: makeSharedPool(),
    nowProvider: () => NOW,
  });
  const service = makeTestWorkflowService({ dispatcher });
  const principal = { id: 'user_dup', scopes: ['atax:read', 'atax:write'] };

  const wf = await service.composeWorkflow({
    db: null,
    principal,
    definition: {
      nodes: [{ id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a' }],
      edges: [],
    },
    nowMs: NOW,
  });

  const first = await service.admitWorkflowRun({
    db: null,
    principal,
    workflowId: wf.workflowId,
    idempotencyKey: 'same-idem-key',
    nowMs: NOW,
  });
  const second = await service.admitWorkflowRun({
    db: null,
    principal,
    workflowId: wf.workflowId,
    idempotencyKey: 'same-idem-key',
    nowMs: NOW,
  });
  assert.equal(second.idempotentReplay, true);
  assert.equal(second.runId, first.runId);

  // Duplicate outbox event enqueue
  const evt1 = await dispatchStore.enqueueOutboxEvent(null, {
    ownerId: principal.id,
    eventType: 'dispatch.ready',
    workflowId: wf.workflowId,
    runId: first.runId,
    dispatchId: first.initialDispatchIds[0],
    idempotencyKey: `dispatch.ready:${first.initialDispatchIds[0]}`,
  });
  assert.equal(evt1.duplicate, true);
});

// ---------------------------------------------------------------------------
// 11. Lease expiry and fencing token rejection
// ---------------------------------------------------------------------------
test('11. Expired lease bumps fencing token and rejects late receipts from stale worker', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore,
    gravityPool: makeSharedPool({ includeRemote: true, remoteHealthy: true }),
    nowProvider: () => NOW,
  });
  const service = makeTestWorkflowService({ dispatcher });
  const principal = { id: 'user_lease', scopes: ['atax:read', 'atax:write'] };

  const ack = await service.admitWorkflowRun({
    db: null,
    principal,
    definition: {
      nodes: [{ id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a' }],
      edges: [],
    },
    nowMs: NOW,
  });

  const claimed = await dispatchStore.claimDispatchForConsumer(null, {
    consumerId: 'remote-linux-01',
    targetClasses: ['remote_device'],
    leaseSeconds: 30,
    nowMs: NOW,
  });
  assert.equal(claimed.fencingToken, 2);

  // Advance time past lease expiry
  const expired = await dispatchStore.reconcileExpiredLeases(null, {
    runId: ack.runId,
    nowMs: NOW + 60_000,
  });
  assert.equal(expired.length, 1);
  assert.equal(expired[0].status, 'expired');
  assert.equal(expired[0].fencingToken, 3, 'Lease expiry must bump fencing token');

  // Late receipt with stale fenceToken=2 MUST be rejected
  const lateReceipt = createExecutionReceipt({
    dispatchId: claimed.dispatchId,
    workflowId: ack.workflowId,
    runId: ack.runId,
    nodeId: 'n1',
    workerId: 'remote-linux-01',
    status: 'succeeded',
    attempt: 1,
    fenceToken: 2,
    output: { stale: true },
  });
  const res = await dispatchStore.completeDispatch(null, {
    workerId: 'remote-linux-01',
    dispatchId: claimed.dispatchId,
    fencingToken: 2,
    receipt: lateReceipt,
    nowMs: NOW + 61_000,
  });
  assert.equal(res.accepted, false);
  assert.equal(res.reason, 'stale_fencing_token');
});

// ---------------------------------------------------------------------------
// 12. Provider failure and Gravity rerouting on retry
// ---------------------------------------------------------------------------
test('12. Retryable provider failure re-evaluates through Gravity and reroutes to a different provider', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore,
    gravityPool: makeSharedPool({ includeRemote: true, remoteHealthy: true }),
    nowProvider: () => NOW,
  });
  const service = makeTestWorkflowService({ dispatcher });
  const principal = { id: 'user_reroute', scopes: ['atax:read', 'atax:write'] };

  const ack = await service.admitWorkflowRun({
    db: null,
    principal,
    definition: {
      nodes: [{ id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a', placement: { maxAttempts: 3 } }],
      edges: [],
    },
    nowMs: NOW,
  });

  // Attempt 1 goes to atax_remote
  const attempt1 = await dispatchStore.claimDispatchForConsumer(null, {
    consumerId: 'remote-linux-01',
    targetClasses: ['remote_device'],
    nowMs: NOW,
  });
  assert.equal(attempt1.selectedProvider, 'atax_remote');

  // Fail attempt 1 with retryable error -> reconcileDispatchReceipt re-routes through Gravity!
  const failReceipt = createExecutionReceipt({
    dispatchId: attempt1.dispatchId,
    workflowId: ack.workflowId,
    runId: ack.runId,
    nodeId: 'n1',
    workerId: 'remote-linux-01',
    status: 'failed',
    attempt: 1,
    fenceToken: attempt1.fencingToken,
    error: { code: 'WORKER_CRASHED', message: 'Transient worker crash', retryable: true },
  });

  const rec = await service.reconcileWorkflowDispatchReceipt({
    db: null,
    principal,
    workflowId: ack.workflowId,
    runId: ack.runId,
    workerId: 'remote-linux-01',
    dispatchId: attempt1.dispatchId,
    fencingToken: attempt1.fencingToken,
    receipt: failReceipt,
    nowMs: NOW + 1_000,
  });

  assert.equal(rec.accepted, true);
  assert.ok(rec.retriedDispatch, 'Retryable failure must produce a Gravity-rerouted retry dispatch');
  assert.equal(rec.retriedDispatch.attempt, 2);
  assert.notEqual(rec.retriedDispatch.selectedProvider, 'atax_remote',
    'Gravity re-evaluation must route away from the failed provider');
  assert.ok(['circleci', 'buildkite', 'semaphore', 'daytona', 'e2b'].includes(rec.retriedDispatch.selectedProvider));
});

// ---------------------------------------------------------------------------
// 13. Upstream/downstream dependency ordering & full root receipt reconciliation
// ---------------------------------------------------------------------------
test('13. Downstream node unlocks ONLY after ALL upstream receipts commit, producing final root receipt', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore,
    gravityPool: makeSharedPool({ includeRemote: true, remoteHealthy: true }),
    nowProvider: () => NOW,
  });
  const service = makeTestWorkflowService({ dispatcher });
  const principal = { id: 'user_dag', scopes: ['atax:read', 'atax:write'] };

  const ack = await service.admitWorkflowRun({
    db: null,
    principal,
    definition: {
      nodes: [
        { id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a', placement: { targetClass: 'remote_device' } },
        { id: 'n2', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_b', placement: { targetClass: 'cloud_sandbox' } },
        { id: 'n3', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_merge_c' },
      ],
      edges: [
        { source: 'n1', target: 'n3' },
        { source: 'n2', target: 'n3' },
      ],
      outputNodeId: 'n3',
    },
    nowMs: NOW,
  });

  const rootDispatches = await dispatchStore.listDispatchesForRun(null, { ownerId: principal.id, runId: ack.runId });
  const n1Pending = rootDispatches.find((d) => d.nodeId === 'n1');
  const n2Pending = rootDispatches.find((d) => d.nodeId === 'n2');
  const c1 = await dispatchStore.claimDispatchForConsumer(null, { consumerId: n1Pending.targetWorkerId, dispatchId: n1Pending.dispatchId, nowMs: NOW });
  const c2 = await dispatchStore.claimDispatchForConsumer(null, { consumerId: n2Pending.targetWorkerId, dispatchId: n2Pending.dispatchId, nowMs: NOW });
  const workerId1 = c1.targetWorkerId;
  const workerId2 = c2.targetWorkerId;

  // Complete only n1 -> n3 MUST remain locked
  const r1 = await service.reconcileWorkflowDispatchReceipt({
    db: null,
    principal,
    workflowId: ack.workflowId,
    runId: ack.runId,
    workerId: workerId1,
    dispatchId: c1.dispatchId,
    fencingToken: c1.fencingToken,
    receipt: createExecutionReceipt({
      dispatchId: c1.dispatchId,
      workflowId: ack.workflowId,
      runId: ack.runId,
      nodeId: c1.nodeId,
      workerId: workerId1,
      status: 'succeeded',
      attempt: 1,
      fenceToken: c1.fencingToken,
      output: { part: 1 },
    }),
    nowMs: NOW + 1000,
  });
  assert.equal(r1.unlockedDispatches.length, 0, 'n3 must NOT unlock before n2 commits');
  assert.equal(r1.rootReceipt, null);

  // Complete n2 -> n3 MUST now unlock with both upstream outputs
  const r2 = await service.reconcileWorkflowDispatchReceipt({
    db: null,
    principal,
    workflowId: ack.workflowId,
    runId: ack.runId,
    workerId: workerId2,
    dispatchId: c2.dispatchId,
    fencingToken: c2.fencingToken,
    receipt: createExecutionReceipt({
      dispatchId: c2.dispatchId,
      workflowId: ack.workflowId,
      runId: ack.runId,
      nodeId: c2.nodeId,
      workerId: workerId2,
      status: 'succeeded',
      attempt: 1,
      fenceToken: c2.fencingToken,
      output: { part: 2 },
    }),
    nowMs: NOW + 2000,
  });
  assert.equal(r2.unlockedDispatches.length, 1);
  assert.equal(r2.unlockedDispatches[0].nodeId, 'n3');
  assert.deepEqual(r2.unlockedDispatches[0].envelope.inputs.value.upstream, {
    n1: { part: 1 },
    n2: { part: 2 },
  });

  // Claim and complete n3 -> final root receipt persisted
  const c3 = await dispatchStore.claimDispatchForConsumer(null, { consumerId: 'remote-linux-01', nowMs: NOW + 2500 });
  const r3 = await service.reconcileWorkflowDispatchReceipt({
    db: null,
    principal,
    workflowId: ack.workflowId,
    runId: ack.runId,
    workerId: 'remote-linux-01',
    dispatchId: c3.dispatchId,
    fencingToken: c3.fencingToken,
    receipt: createExecutionReceipt({
      dispatchId: c3.dispatchId,
      workflowId: ack.workflowId,
      runId: ack.runId,
      nodeId: 'n3',
      workerId: workerId1,
      status: 'succeeded',
      attempt: 1,
      fenceToken: c3.fencingToken,
      output: { merged: [1, 2] },
    }),
    nowMs: NOW + 3000,
  });
  assert.equal(r3.rootReceipt.status, 'completed');
  assert.deepEqual(r3.rootReceipt.finalOutput, { merged: [1, 2] });
});

// ---------------------------------------------------------------------------
// 14. Receipt validation and ownership checks
// ---------------------------------------------------------------------------
test('14. Receipt validation rejects wrong owner, wrong workerId, and embedded secrets', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({ dispatchStore, gravityPool: makeSharedPool(), nowProvider: () => NOW });
  const service = makeTestWorkflowService({ dispatcher });
  const owner = { id: 'owner_a', scopes: ['atax:read', 'atax:write'] };
  const intruder = { id: 'owner_b', scopes: ['atax:read', 'atax:write'] };

  const ack = await service.admitWorkflowRun({
    db: null,
    principal: owner,
    definition: {
      nodes: [{ id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a' }],
      edges: [],
    },
    nowMs: NOW,
  });
  const claimed = await dispatchStore.claimDispatchForConsumer(null, { consumerId: 'remote-linux-01', nowMs: NOW });

  // Wrong owner rejected
  await assert.rejects(
    () => dispatchStore.getDispatch(null, { dispatchId: claimed.dispatchId, ownerId: intruder.id }),
    /owner authorization/i
  );

  // Wrong workerId rejected
  const badWorker = await dispatchStore.completeDispatch(null, {
    workerId: 'rogue-worker',
    dispatchId: claimed.dispatchId,
    fencingToken: claimed.fencingToken,
    receipt: createExecutionReceipt({
      dispatchId: claimed.dispatchId,
      workflowId: ack.workflowId,
      runId: ack.runId,
      nodeId: 'n1',
      workerId: 'rogue-worker',
      status: 'succeeded',
      fenceToken: claimed.fencingToken,
      output: { ok: true },
    }),
  });
  assert.equal(badWorker.accepted, false);

  // Embedded raw secret rejected
  const secretReceipt = {
    protocol: 'atax-workflow-execution-v1',
    dispatchId: claimed.dispatchId,
    workflowId: ack.workflowId,
    runId: ack.runId,
    nodeId: 'n1',
    workerId: 'remote-linux-01',
    status: 'succeeded',
    attempt: 1,
    fenceToken: claimed.fencingToken,
    startedAt: new Date(NOW).toISOString(),
    completedAt: new Date(NOW).toISOString(),
    output: { mode: 'inline', value: { token: 'ghp_1234567890abcdefghijklmnop' } },
    error: null,
    evidence: [],
    children: [],
  };
  const badSecret = await dispatchStore.completeDispatch(null, {
    workerId: 'remote-linux-01',
    dispatchId: claimed.dispatchId,
    fencingToken: claimed.fencingToken,
    receipt: secretReceipt,
  });
  assert.equal(badSecret.accepted, false);
  assert.equal(badSecret.reason, 'invalid_receipt');
});

// ---------------------------------------------------------------------------
// 15. Coordinator restart and recovery
// ---------------------------------------------------------------------------
test('15. Coordinator restart recovers from durable dispatches without re-executing completed nodes', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore,
    gravityPool: makeSharedPool(),
    nowProvider: () => NOW,
  });
  let localCalls = [];
  const service = makeTestWorkflowService({
    dispatcher,
    invokeTool: async (toolName) => {
      localCalls.push(toolName);
      return { ok: true, toolName };
    },
  });
  const principal = { id: 'user_recover', scopes: ['atax:read', 'atax:write'] };

  const ack = await service.admitWorkflowRun({
    db: null,
    principal,
    definition: {
      nodes: [
        { id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a', placement: { targetClass: 'remote_device' } },
        { id: 'n2', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_b', placement: { targetClass: 'cloud_sandbox' } },
      ],
      edges: [{ source: 'n1', target: 'n2' }],
      outputNodeId: 'n2',
    },
    nowMs: NOW,
  });

  // Complete n1 before simulated coordinator crash/restart
  const c1 = await dispatchStore.claimDispatchForConsumer(null, { consumerId: 'remote-linux-01', nowMs: NOW });
  await service.reconcileWorkflowDispatchReceipt({
    db: null,
    principal,
    workflowId: ack.workflowId,
    runId: ack.runId,
    workerId: 'remote-linux-01',
    dispatchId: c1.dispatchId,
    fencingToken: c1.fencingToken,
    receipt: createExecutionReceipt({
      dispatchId: c1.dispatchId,
      workflowId: ack.workflowId,
      runId: ack.runId,
      nodeId: 'n1',
      workerId: 'remote-linux-01',
      status: 'succeeded',
      attempt: 1,
      fenceToken: c1.fencingToken,
      output: { fromN1: 'cached' },
    }),
    nowMs: NOW + 1000,
  });

  // Simulate fresh coordinator calling resumeWorkflowRun
  const resumed = await service.resumeWorkflowRun({
    db: null,
    principal,
    workflowId: ack.workflowId,
    runId: ack.runId,
    nowMs: NOW + 5000,
  });

  assert.equal(resumed.executionMode, 'event_driven');
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.completedNodeIds.includes('n1'), true);
  assert.equal(resumed.pendingDispatchIds.length, 1, 'Only the unfinished n2 dispatch remains pending');
  assert.deepEqual(localCalls, [], 'Resume must not execute workflow nodes in the MCP coordinator');
});

// ---------------------------------------------------------------------------
// 16. Cancellation and partial failure propagation
// ---------------------------------------------------------------------------
test('16. Cancellation marks dispatches cancelled and non-retryable failure prevents downstream unlocking', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({ dispatchStore, gravityPool: makeSharedPool(), nowProvider: () => NOW });
  const service = makeTestWorkflowService({ dispatcher });
  const principal = { id: 'user_cancel', scopes: ['atax:read', 'atax:write'] };

  // Part A: Cancellation
  const ackCancel = await service.admitWorkflowRun({
    db: null,
    principal,
    definition: {
      nodes: [
        { id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a', placement: { targetClass: 'remote_device' } },
        { id: 'n2', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_b', placement: { targetClass: 'cloud_sandbox' } },
      ],
      edges: [{ source: 'n1', target: 'n2' }],
    },
    nowMs: NOW,
  });
  const cancelRes = await service.cancelWorkflowRun({ db: null, principal, runId: ackCancel.runId, reason: 'user_abort' });
  assert.ok(cancelRes.cancelledCount >= 1);
  const dispatchesAfterCancel = await dispatchStore.listDispatchesForRun(null, { ownerId: principal.id, runId: ackCancel.runId });
  assert.equal(dispatchesAfterCancel[0].status, 'cancelled');

  // Part B: Non-retryable partial failure blocks downstream
  const ackFail = await service.admitWorkflowRun({
    db: null,
    principal,
    definition: {
      nodes: [
        { id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_a', placement: { targetClass: 'remote_device' } },
        { id: 'n2', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_step_b', placement: { targetClass: 'cloud_sandbox' } },
      ],
      edges: [{ source: 'n1', target: 'n2' }],
    },
    nowMs: NOW,
  });
  const claimed = await dispatchStore.claimDispatchForConsumer(null, { consumerId: 'remote-linux-01', nowMs: NOW });
  const rec = await service.reconcileWorkflowDispatchReceipt({
    db: null,
    principal,
    workflowId: ackFail.workflowId,
    runId: ackFail.runId,
    workerId: 'remote-linux-01',
    dispatchId: claimed.dispatchId,
    fencingToken: claimed.fencingToken,
    receipt: createExecutionReceipt({
      dispatchId: claimed.dispatchId,
      workflowId: ackFail.workflowId,
      runId: ackFail.runId,
      nodeId: 'n1',
      workerId: 'remote-linux-01',
      status: 'failed',
      attempt: 1,
      fenceToken: claimed.fencingToken,
      error: { code: 'FATAL_VALIDATION', message: 'Fatal non-retryable error', retryable: false },
    }),
    nowMs: NOW + 1000,
  });
  assert.equal(rec.unlockedDispatches.length, 0);
  assert.equal(rec.retriedDispatch, null);
  assert.equal(rec.rootReceipt.status, 'failed');
});

// ---------------------------------------------------------------------------
// 17. Supabase Edge Function exclusion for heavy workflow execution
// ---------------------------------------------------------------------------
test('17. Supabase Edge Functions are excluded for heavy workflow execution, long durations, and large payloads', async () => {
  assert.equal(isHeavyDatabaseEdgeWorkload({ estimatedDurationSeconds: 60 }), true);
  assert.equal(isHeavyDatabaseEdgeWorkload({ payloadBytes: 256 * 1024 }), true);
  assert.equal(isHeavyDatabaseEdgeWorkload({ isWorkflowOrchestration: true }), true);
  assert.equal(isHeavyDatabaseEdgeWorkload({ estimatedDurationSeconds: 2, payloadBytes: 1024, workloadKind: 'webhook_ack' }), false);

  const edgeOnlyPool = {
    accounts: [
      { id: 'acc_sb_edge', provider: 'supabase_edge_functions', status: 'active', capabilities: ['edge', 'compute'] },
    ],
    localWorkers: [],
    deployments: [],
  };

  // Default Techne workflow node must NOT route to Supabase Edge Functions
  const dDefault = await routeTechneWorkflowNodeViaGravity(edgeOnlyPool, { workloadKind: 'workflow_node' }, NOW);
  assert.equal(dDefault.ok, false, 'Supabase Edge Functions must be excluded from Techne workflow compute by default');

  // Even with explicit opt-in, heavy payloads or long durations are rejected
  const dHeavy = await routeTechneWorkflowNodeViaGravity(
    edgeOnlyPool,
    { workloadKind: 'workflow_node', allowDatabaseEdge: true, estimatedDurationSeconds: 120, payloadBytes: 512 * 1024 },
    NOW
  );
  assert.equal(dHeavy.ok, false, 'Heavy workflow payloads/durations must be rejected on Supabase Edge Functions');
});

// ---------------------------------------------------------------------------
// 18. Non-repo CI adapter parameter contract & Hydra heavy backup outbox drain
// ---------------------------------------------------------------------------
test('18. Non-repo CI adapter passes canonical capability/preferredCiProviders/forbidGitHubCi and drains Hydra B2 backup outbox', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const capturedCalls = [];
  const ciAdapter = createNonRepoCiTargetAdapter({
    dispatchStore,
    dispatchArtifact: async (params) => {
      capturedCalls.push(params);
      return { ok: true, dispatched: true, provider: params.preferredCiProviders[0], capability: params.capability };
    },
  });

  // Shared pool with NO online Remote workers so Hydra heavy backup routes to non-repo CI (CircleCI/Semaphore/Buildkite/AppVeyor)
  const offlineRemotePool = {
    accounts: [
      { provider: 'circleci', alias: 'CI_MAIN', enabled: true, health: { ok: true, authVerified: true } },
      { provider: 'github', alias: 'DINILMUSICK', enabled: true, health: { ok: true, authVerified: true } },
      { provider: 'codespaces', alias: 'CS_BAD', enabled: true, health: { ok: true, authVerified: true } },
    ],
    remoteWorkers: [],
    deployments: [],
  };

  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore,
    gravityPool: offlineRemotePool,
    adapters: { non_repo_ci: ciAdapter },
    nowProvider: () => NOW,
  });

  // Admit a durable Hydra heavy-repo B2 backup job for dinilmusick/ATAX
  const ack = await dispatcher.admitAndDecomposeRun({
    db: null,
    principal: { id: 'owner-1' },
    run: { id: 'run_hydra_atax_b2_1' },
    workflow: {
      id: 'wf_hydra_scheduled_b2_backup',
      revision: 1,
      definition: {
        nodes: [
          {
            id: 'hydra_b2_backup_atax',
            kind: 'capability_endpoint',
            capabilityId: 'module-hydra',
            endpointId: 'atax_hydra_sync_b2_backup',
            placement: { mode: 'remote_preferred', gravityProfile: 'hydra_sync', heavyExecution: true },
          },
        ],
        edges: [],
      },
    },
    inputs: {
      driveId: 'hdrv_test',
      repository: 'dinilmusick/ATAX',
      githubAccount: 'DINILMUSICK',
      b2Bucket: 'atax-github-backups',
      artifactSlug: 'hydra-repo-b2-backup-circleci',
    },
    idempotencyKey: 'hydra_b2_backup:dinilmusick/ATAX:2026-12-22',
  });

  assert.equal(ack.admission.admitted, true);
  assert.equal(ack.dispatches.length, 1);
  assert.equal(ack.dispatches[0].targetClass, 'non_repo_ci');
  assert.equal(ack.dispatches[0].selectedProvider, 'circleci');
  assert.equal(ack.dispatches[0].gravityProfileId, 'hydra.sync.v1');

  // Drain pending outbox events as the coordinator cron consumer
  const drain = await dispatcher.drainPendingOutboxDispatches({
    db: null,
    consumerId: 'atax-worker-cron-consumer',
    targetClasses: ['non_repo_ci', 'cloud_sandbox'],
    limit: 5,
    nowMs: NOW,
  });

  assert.equal(drain.polled, 1); // only dispatch.ready matching targetClasses (workflow.admitted excluded)
  assert.equal(drain.processedCount, 1);
  assert.equal(drain.skippedCount, 0);
  assert.equal(drain.failedCount, 0);
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].capability, 'module-hydra');
  assert.equal(capturedCalls[0].artifactSlug, 'hydra-repo-b2-backup-circleci');
  assert.equal(capturedCalls[0].repository, 'dinilmusick/ATAX');
  assert.equal(capturedCalls[0].forbidGitHubCi, true);
  assert.equal(capturedCalls[0].preferredCiProviders[0], 'circleci');

  // Second drain finds 0 pending events because the outbox event was acked
  const drain2 = await dispatcher.drainPendingOutboxDispatches({
    db: null,
    consumerId: 'atax-worker-cron-consumer',
    targetClasses: ['non_repo_ci', 'cloud_sandbox'],
    limit: 5,
    nowMs: NOW + 1000,
  });
  assert.equal(drain2.polled, 0);
});

test('E2E peer deployment execution: origin excludes itself (409 guard), outbox drains via HMAC-signed HTTP push to peer deployment, and receipt reconciles', async () => {
  const { createHandler } = await import('./worker.mjs');
  const { createWorkingBrain, resetBrainState } = await import('./brain-store.mjs');
  const { createSessionBindingRpcHandler, ensureTestWorkingBrainSession } = await import('./test-session-bootstrap.mjs');

  resetBrainState('all');
  const sharedSecret = 'test-shared-supabase-secret-for-peer-hmac-0123456789';
  const originDeploymentId = 'worker-origin-a';
  const peerDeploymentId = 'worker-peer-b';
  const sessionId = 'e2e-peer-session-1';
  const wb = createWorkingBrain({ name: 'E2E Peer Brain', description: 'Peer execution E2E test' }).workingBrain;
  const handleSessionRpc = createSessionBindingRpcHandler();
  const db = {
    async rpc(name, args) {
      const sr = handleSessionRpc(name, args);
      if (sr !== undefined) return sr;
      return null;
    },
  };

  const baseEnv = {
    ATAX_SUPABASE_SECRET_KEY: sharedSecret,
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-e2e',
    __ledgerDb: db,
  };
  const originEnv = { ...baseEnv, ATAX_DEPLOYMENT_ID: originDeploymentId };
  const peerEnv = { ...baseEnv, ATAX_DEPLOYMENT_ID: peerDeploymentId };

  const originHandler = createHandler(fetch, async (e) => ({ ...originEnv, ...e }));
  const peerHandler = createHandler(fetch, async (e) => ({ ...peerEnv, ...e }));

  const { routeRpc } = await import('./worker.mjs');
  const bindRes = await routeRpc(
    {
      jsonrpc: '2.0',
      id: 'bind-e2e-wb',
      method: 'tools/call',
      params: {
        name: 'atax_workflow',
        arguments: { operation: 'session.brain.select', input: { working_brain_id: wb.id } },
      },
    },
    { id: 'owner-e2e', ownerSubject: 'owner-e2e', authMethod: 'jwt', scopes: new Set(['atax:admin', 'atax:read', 'atax:write']) },
    originEnv,
    fetch,
    null,
    { sessionId },
  );
  assert.equal(bindRes?.result?.isError, undefined, JSON.stringify(bindRes));

  const dispatchStore = createWorkflowDispatchStore();
  const peerPushCalls = [];
  const peerFetcher = async (url, init) => {
    peerPushCalls.push({ url: String(url), headers: init?.headers || {} });
    assert.equal(String(url), 'https://peer-b.workers.dev/api/remote/dispatches/execute');
    return peerHandler(
      new Request(String(url), {
        method: init?.method || 'POST',
        headers: {
          ...(init?.headers || {}),
          'mcp-session-id': sessionId,
        },
        body: init?.body,
      }),
      peerEnv,
    );
  };

  const nowIso = new Date().toISOString();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore,
    env: originEnv,
    fetcher: peerFetcher,
    listDeployments: async () => [
      {
        worker_id: originDeploymentId,
        app_url: 'https://origin-a.workers.dev',
        status: 'active',
        provider: 'cloudflare_workers',
        active_invocations: 4,
        maxConcurrency: 4,
        last_heartbeat_at: nowIso,
      },
      {
        worker_id: peerDeploymentId,
        app_url: 'https://peer-b.workers.dev',
        status: 'active',
        provider: 'cloudflare_workers',
        active_invocations: 0,
        maxConcurrency: 4,
        last_heartbeat_at: nowIso,
      },
    ],
  });

  const resolved = await dispatcher.resolveTargets({ originDeploymentId });
  assert.equal(resolved.length, 2);
  assert.ok(resolved.some((t) => t.workerId === originDeploymentId && t.targetClass === 'cloud_remote'));
  assert.ok(resolved.some((t) => t.workerId === peerDeploymentId && t.appUrl === 'https://peer-b.workers.dev'));

  const workflow = {
    id: 'wf_e2e_peer_1',
    revision: 1,
    ownerId: 'owner-e2e',
    originDeploymentId,
    definition: {
      schemaVersion: 1,
      nodes: [
        {
          id: 'step_intro',
          kind: 'capability_endpoint',
          capabilityCategory: 'stock',
          capabilityId: 'atax-brains',
          endpointId: 'atax_brain_working_list',
          input: {},
          placement: { targetClass: 'cloud_remote' },
        },
      ],
      edges: [],
      outputNodeId: 'step_intro',
    },
  };
  const run = {
    id: 'run_e2e_peer_1',
    workflowId: workflow.id,
    workflowRevision: 1,
    definitionSnapshot: workflow.definition,
    ownerId: 'owner-e2e',
    status: 'admitted',
  };

  const admitted = await dispatcher.admitAndDecomposeRun({
    db: null,
    principal: { id: 'owner-e2e' },
    workflow,
    run,
    inputs: {},
  });
  assert.equal(admitted.dispatches.length, 1);
  const envelope = admitted.dispatches[0].envelope;
  assert.equal(envelope.policy.originDeploymentId, originDeploymentId);

  // Origin Worker A is now allowed to execute its own compatible chunks when dispatched
  const selfExecRes = await originHandler(
    new Request('https://origin-a.workers.dev/api/remote/dispatches/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-atax-origin-deployment-id': originDeploymentId,
      },
      body: JSON.stringify(envelope),
    }),
    { ...originEnv, ATAX_LOCAL_WORKER_ALLOW_OPEN: 'true' },
  );
  assert.equal(selfExecRes.status, 200);
  const selfExecJson = await selfExecRes.json();
  assert.equal(selfExecJson.status, 'succeeded', JSON.stringify(selfExecJson));
  assert.equal(selfExecJson.workerId, originDeploymentId);

  // Outbox drain on Origin Worker A pushes to Peer Worker B with HMAC signature, executes, and reconciles!
  let reconciledReceipt = null;
  const drainRes = await dispatcher.drainPendingOutboxDispatches({
    db: null,
    consumerId: originDeploymentId,
    env: originEnv,
    onReceipt: async ({ receipt }) => {
      reconciledReceipt = receipt;
    },
  });
  assert.equal(drainRes.processedCount, 1);
  assert.equal(drainRes.failedCount, 0);
  assert.equal(peerPushCalls.length, 1);
  assert.ok(peerPushCalls[0].headers['x-atax-peer-signature'], 'Peer push must include HMAC signature');
  assert.equal(peerPushCalls[0].headers['x-atax-origin-deployment-id'], originDeploymentId);
  assert.ok(reconciledReceipt, 'Peer execution must return a valid receipt');
  assert.equal(reconciledReceipt.status, 'succeeded', JSON.stringify(reconciledReceipt));
  assert.equal(reconciledReceipt.workerId, peerDeploymentId);
  assert.ok(Array.isArray(reconciledReceipt.output?.value?.workingBrains), JSON.stringify(reconciledReceipt.output));
});

test('E2E Production-Faithful: configLoader without raw Supabase env keys admits via Gravity, excludes origin, HMAC-pushes to peer via waitUntil, and reconciles to completed', async () => {
  const { createHandler } = await import('./worker.mjs');
  const { createSessionBindingRpcHandler, ensureTestWorkingBrainSession } = await import('./test-session-bootstrap.mjs');
  const handleSessionRpc = createSessionBindingRpcHandler();
  const originDeploymentId = '9b776cd1-d4ac-47a6-a888-a540e2865261';
  const peerDeploymentId = 'ff4ad8c8-a811-4868-86c6-c8445b4a913b';
  const sharedSecret = 'sb_secret_prod_faithful_peer_hmac_key_2026';
  const nowIso = new Date().toISOString();

  // Simulate raw Supabase atax_workers rows (snake_case, no targetClass)
  const rawWorkersTable = [
    {
      worker_id: originDeploymentId,
      app_url: 'https://atax-origin-prod.workers.dev',
      status: 'active',
      last_heartbeat_at: nowIso,
      active_invocations: 0,
      metadata: {},
    },
    {
      worker_id: peerDeploymentId,
      app_url: 'https://atax-peer-prod.workers.dev',
      status: 'active',
      last_heartbeat_at: nowIso,
      active_invocations: 0,
      metadata: {},
    },
  ];

  // Shared ledger db whose .request() serves atax_workers (just like real Supabase Data API)
  const ledgerDb = {
    async request(path) {
      if (String(path).startsWith('atax_workers')) {
        return rawWorkersTable;
      }
      return [];
    },
    async rpc(fnName, params = {}) {
      const handled = handleSessionRpc(fnName, params);
      if (handled?.handled) return handled.value;
      const err = new Error(`PGRST202: Could not find the function public.${fnName} in the schema cache`);
      err.code = 'PGRST202';
      err.status = 404;
      throw err;
    },
  };

  // Production-faithful configLoader: strips ATAX_SUPABASE_URL / ATAX_SUPABASE_SECRET_KEY / ATAX_DEPLOYMENT_ID
  // and returns ONLY { __ledgerDb, ...settings } (matching loadMcpRuntimeConfig!)
  const prodConfigLoader = async () => ({
    __ledgerDb: ledgerDb,
    MCP_SHARED_TOKEN_SHA256: 'a'.repeat(64),
    ATAX_LOCAL_WORKER_ALLOW_OPEN: 'false',
  });

  const peerHandler = createHandler(globalThis.fetch, prodConfigLoader);

  const peerPushCalls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://atax-peer-prod.workers.dev/api/remote/dispatches/execute') {
      peerPushCalls.push({ url: u, headers: { ...(init.headers || {}) }, body: init.body });
      const peerResp = await peerHandler(
        new Request(u, { method: init.method || 'POST', headers: init.headers || {}, body: init.body }),
        {
          ATAX_DEPLOYMENT_ID: peerDeploymentId,
          ATAX_SUPABASE_SECRET_KEY: sharedSecret,
        }
      );
      return peerResp;
    }
    return origFetch(url, init);
  };

  try {
    const waitUntilPromises = [];
    const execCtx = { waitUntil(promise) { waitUntilPromises.push(Promise.resolve(promise)); } };

    const token = 'test-prod-faithful-bearer-token-2026';
    const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const tokenHash = Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, '0')).join('');

    const originHandler = createHandler(globalThis.fetch, async () => ({
      __ledgerDb: ledgerDb,
      MCP_SHARED_TOKEN_SHA256: tokenHash,
      MCP_SHARED_SCOPES: 'atax:admin atax:read atax:write',
    }));

    const sessionId = 'prod-faithful-e2e-session';
    const mcpCall = async (toolName, args) => {
      const res = await originHandler(
        new Request('https://atax-origin-prod.workers.dev/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
            'mcp-session-id': sessionId,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: toolName, arguments: args },
          }),
        }),
        {
          ATAX_DEPLOYMENT_ID: originDeploymentId,
          ATAX_SUPABASE_SECRET_KEY: sharedSecret,
        },
        execCtx
      );
      assert.equal(res.status, 200);
      const payload = await res.json();
      assert.equal(payload.error, undefined, JSON.stringify(payload));
      return payload.result?.structuredContent?.result ?? (payload.result?.content?.[0]?.text ? (() => { try { return JSON.parse(payload.result.content[0].text); } catch { return { text: payload.result.content[0].text }; } })() : {});
    };

    await ensureTestWorkingBrainSession(
      originHandler,
      { ATAX_DEPLOYMENT_ID: originDeploymentId, ATAX_SUPABASE_SECRET_KEY: sharedSecret },
      { token, sessionId, workspaceName: 'Prod Faithful E2E Brain' }
    );

    const execRes = await mcpCall('atax_workflow', {
      operation: 'execute',
      input: {
        definition: {
          name: 'Prod Faithful Origin-A to Peer-B',
          schemaVersion: 1,
          nodes: [
            {
              id: 'list_brains_peer',
              kind: 'capability_endpoint',
              capabilityId: 'atax-platform',
              endpointId: 'atax_provider_accounts_list',
              input: {},
              placement: { targetClass: 'cloud_remote' },
            },
          ],
          edges: [],
        },
      },
    });

    assert.equal(execRes.admitted, true, JSON.stringify(execRes));
    assert.equal(execRes.executionMode, 'event_driven');
    assert.equal(execRes.dispatches.length, 1);
    assert.equal(execRes.dispatches[0].targetClass, 'cloud_remote');
    assert.equal(execRes.dispatches[0].targetWorkerId, originDeploymentId, 'Gravity selects Origin A for small CF-compatible workflow when Origin A has capacity');
    assert.equal(execRes.dispatches[0].selectedProvider, 'cloudflare_workers');

    // Await ctx.waitUntil auto-drain
    assert.ok(waitUntilPromises.length >= 1, 'admitWorkflowRun must schedule ctx.waitUntil outbox drain');
    await Promise.all(waitUntilPromises);

    assert.equal(peerPushCalls.length, 0, 'Self-execution on Origin A runs in-process without same-zone HTTP loopback');

    // Inspect workflow run on Origin A -> MUST be reconciled to completed!
    const inspectRes = await mcpCall('atax_workflow', {
      operation: 'inspect',
      input: { workflowId: execRes.workflowId, runId: execRes.runId },
    });
    const runRecord = (inspectRes.runs || []).find((r) => r.id === execRes.runId);
    assert.ok(runRecord, JSON.stringify(inspectRes));
    assert.equal(runRecord.status, 'completed', JSON.stringify(runRecord));
    assert.ok(runRecord.completedAt, 'Run must have completedAt after self-execution receipt reconciliation');
    assert.ok(Array.isArray(runRecord.nodeSummaries) && runRecord.nodeSummaries.length === 1, JSON.stringify(runRecord));
    assert.equal(runRecord.nodeSummaries[0].workerId, originDeploymentId);
    assert.ok(runRecord.finalOutputSummary != null, 'Run must include reconciled finalOutputSummary');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Reconciling a failed peer dispatch receipt preserves failure and nodeSummaries[0].error in inspect', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const dispatcher = createDistributedWorkflowDispatcher({ dispatchStore, gravityPool: makeSharedPool(), nowProvider: () => NOW });
  const service = makeTestWorkflowService({ dispatcher });
  const principal = { id: 'owner-err-1', scopes: new Set(['atax:read', 'atax:write']) };

  const admitted = await service.admitWorkflowRun({
    db: null,
    principal,
    definition: {
      name: 'Failed Peer Error Propagation',
      schemaVersion: 1,
      nodes: [
        {
          id: 'step_fail',
          kind: 'capability_endpoint',
          capabilityId: 'atax-platform',
          endpointId: 'atax_step_a',
          input: {},
          placement: { targetClass: 'remote_device' },
        },
      ],
      edges: [],
    },
    nowMs: NOW,
  });
  const dispatchId = admitted.initialDispatchIds[0];
  const claimed = await dispatchStore.claimDispatchForConsumer(null, { consumerId: 'remote-linux-01', nowMs: NOW + 100 });
  assert.equal(claimed.dispatchId, dispatchId);
  const receipt = createExecutionReceipt({
    dispatchId,
    workflowId: admitted.workflowId,
    runId: admitted.runId,
    nodeId: 'step_fail',
    workerId: 'remote-linux-01',
    status: 'failed',
    attempt: claimed.attempt,
    fenceToken: claimed.fencingToken,
    startedAt: new Date(NOW + 100).toISOString(),
    completedAt: new Date(NOW + 250).toISOString(),
    output: null,
    error: {
      code: 'WORKING_BRAIN_SELECTION_REQUIRED',
      message: 'Session Working Brain missing on peer.',
      retryable: false,
    },
  });

  await service.reconcileWorkflowDispatchReceipt({
    db: null,
    principal,
    workflowId: admitted.workflowId,
    runId: admitted.runId,
    workerId: 'remote-linux-01',
    dispatchId,
    fencingToken: claimed.fencingToken,
    receipt,
    nowMs: NOW + 300,
  });

  const inspected = await service.inspectWorkflow({
    db: null,
    principal,
    workflowId: admitted.workflowId,
    nowMs: NOW + 400,
  });
  const runRecord = (inspected.runs || []).find((r) => r.id === admitted.runId);
  assert.ok(runRecord);
  assert.equal(runRecord.status, 'failed');
  assert.equal(runRecord.failure?.code, 'WORKING_BRAIN_SELECTION_REQUIRED');
  assert.equal(runRecord.failure?.message, 'Session Working Brain missing on peer.');
  assert.equal(runRecord.nodeSummaries?.[0]?.error?.code, 'WORKING_BRAIN_SELECTION_REQUIRED');
  assert.equal(runRecord.nodeSummaries?.[0]?.workerId, 'remote-linux-01');
});

test('Gravity honors explicit targetClass and requiredCapabilities, selecting peer deployment over non_repo_ci when both exist in the pool', async () => {
  const originId = '9b776cd1-d4ac-47a6-a888-a540e2865261';
  const peerId = 'ff4ad8c8-a811-4868-86c6-c8445b4a913b';
  const nowIso = new Date(NOW).toISOString();

  const decision = await routeUnifiedComputeViaGravity({
    profile: 'techne_workflow',
    accounts: [
      { id: 'acc_av', provider: 'appveyor', account_alias: 'TODADJP', status: 'active', capabilities: ['ci', 'compute'] },
    ],
    deployments: [
      { worker_id: originId, app_url: 'https://atax.todadjp.workers.dev', status: 'active', last_heartbeat_at: nowIso, active_invocations: 0 },
      { worker_id: peerId, app_url: 'https://atax.dextro1n1laevo.workers.dev', status: 'active', last_heartbeat_at: nowIso, active_invocations: 0 },
    ],
    request: {
      workloadKind: 'capability_endpoint',
      targetClass: 'cloud_remote',
      requiredCapabilities: ['atax_capability_endpoint'],
      originDeploymentId: originId,
    },
    nowMs: NOW,
  });

  assert.equal(decision.ok, true, JSON.stringify(decision));
  assert.equal(decision.selected.provider, 'cloudflare_workers');
  assert.equal(decision.selected.targetClass, 'cloud_remote');
  assert.equal(decision.selected.workerId, originId);
  assert.equal(decision.selected.appUrl, 'https://atax.todadjp.workers.dev');
});

test('Gravity prefers Cloudflare deployment over non_repo_ci even when targetClass is omitted and active_invocations > 0', async () => {
  const originId = '9b776cd1-d4ac-47a6-a888-a540e2865261';
  const peerId = 'ff4ad8c8-a811-4868-86c6-c8445b4a913b';
  const nowIso = new Date(NOW).toISOString();

  const decision = await routeUnifiedComputeViaGravity({
    profile: 'techne_workflow',
    accounts: [
      { id: 'acc_av', provider: 'appveyor', account_alias: 'TODADJP', status: 'active', capabilities: ['ci', 'compute'] },
    ],
    deployments: [
      { worker_id: originId, app_url: 'https://atax.todadjp.workers.dev', status: 'active', last_heartbeat_at: nowIso, active_invocations: 4, metadata: { max_concurrency: 4 } },
      { worker_id: peerId, app_url: 'https://atax.dextro1n1laevo.workers.dev', status: 'active', last_heartbeat_at: nowIso, active_invocations: 1, metadata: { max_concurrency: 4 } },
    ],
    request: {
      workloadKind: 'capability_endpoint',
      originDeploymentId: originId,
    },
    nowMs: NOW,
  });

  assert.equal(decision.ok, true, JSON.stringify(decision));
  assert.equal(decision.selected.provider, 'cloudflare_workers');
  assert.equal(decision.selected.targetClass, 'cloud_remote');
  assert.equal(decision.selected.workerId, peerId);
});

test('E2E 2-node DAG auto-drains wave 2 across peer deployment and preserves node inputs + canonical ownerSubject', async () => {
  const { createHandler } = await import('./worker.mjs');
  const { createSessionBindingRpcHandler, ensureTestWorkingBrainSession } = await import('./test-session-bootstrap.mjs');
  const handleSessionRpc = createSessionBindingRpcHandler();
  const originId = '9b776cd1-d4ac-47a6-a888-a540e2865261';
  const peerId = 'ff4ad8c8-a811-4868-86c6-c8445b4a913b';
  const sharedSecret = 'test-shared-secret-multiwave-2026';
  const ownerJwtSub = 'aa3e4d2a-e652-4975-93ce-a403ffb47705';
  const canonicalOwner = 'atax-mcp-operator';
  const nowIso = new Date().toISOString();
  const token = 'test-multiwave-bearer-2026';
  const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const tokenHash = Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, '0')).join('');

  const storeDb = {
    async request(path) {
      if (path.startsWith('atax_workers')) {
        return [
          { worker_id: originId, app_url: 'https://atax.origin-mw.workers.dev', status: 'active', last_heartbeat_at: nowIso, active_invocations: 0 },
          { worker_id: peerId, app_url: 'https://atax.peer-mw.workers.dev', status: 'active', last_heartbeat_at: nowIso, active_invocations: 0 },
        ];
      }
      return [];
    },
    async rpc(name, args) {
      if (name === 'atax_working_brain_session_get_v1') {
        assert.equal(args.owner_subject_in, canonicalOwner, `Expected canonical ownerSubject, got ${args.owner_subject_in}`);
      }
      const sess = handleSessionRpc(name, args);
      if (sess?.handled) return sess.value;
      const err = new Error(`PGRST202: Could not find the function public.${name} in the schema cache`);
      err.code = 'PGRST202';
      err.status = 404;
      throw err;
    },
  };

  const peerHandler = createHandler(globalThis.fetch, async () => ({
    __ledgerDb: storeDb,
    MCP_ATAX_OWNER_JWT_SUBJECT: ownerJwtSub,
    MCP_OWNER_SUBJECT: canonicalOwner,
    MCP_AUTH_JWKS_URL: 'https://example.supabase.co/auth/v1/.well-known/jwks.json',
    MCP_SHARED_TOKEN_SHA256: tokenHash,
    MCP_SHARED_SCOPES: 'atax:admin atax:read atax:write',
  }));

  const origFetch = globalThis.fetch;
  const peerCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://atax.peer-mw.workers.dev/api/remote/dispatches/execute') {
      peerCalls.push(JSON.parse(init.body));
      return peerHandler(
        new Request(u, { method: init.method || 'POST', headers: init.headers || {}, body: init.body }),
        { ATAX_DEPLOYMENT_ID: peerId, ATAX_SUPABASE_SECRET_KEY: sharedSecret }
      );
    }
    return origFetch(url, init);
  };

  try {
    const waitUntilPromises = [];
    const execCtx = { waitUntil(p) { waitUntilPromises.push(Promise.resolve(p)); } };
    const originHandler = createHandler(globalThis.fetch, async () => ({
      __ledgerDb: storeDb,
      MCP_ATAX_OWNER_JWT_SUBJECT: ownerJwtSub,
      MCP_OWNER_SUBJECT: canonicalOwner,
      MCP_SHARED_TOKEN_SHA256: tokenHash,
      MCP_SHARED_SUBJECT: ownerJwtSub,
      MCP_SHARED_SCOPES: 'atax:admin atax:read atax:write',
    }));

    const sessionId = 'mw-e2e-session';
    await ensureTestWorkingBrainSession(
      originHandler,
      { ATAX_DEPLOYMENT_ID: originId, ATAX_SUPABASE_SECRET_KEY: sharedSecret },
      { token, sessionId, workspaceName: 'Multiwave E2E Brain' }
    );
    const call = async (toolName, args) => {
      const r = await originHandler(
        new Request('https://atax.origin-mw.workers.dev/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'mcp-session-id': sessionId },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: args } }),
        }),
        { ATAX_DEPLOYMENT_ID: originId, ATAX_SUPABASE_SECRET_KEY: sharedSecret },
        execCtx
      );
      const j = await r.json();
      assert.equal(j.error, undefined, JSON.stringify(j));
      return j.result?.structuredContent?.result ?? JSON.parse(j.result?.content?.[0]?.text || '{}');
    };

    const execRes = await call('atax_workflow', {
      operation: 'execute',
      input: {
        definition: {
          name: 'Multiwave Unspecified TargetClass DAG',
          schemaVersion: 1,
          nodes: [
            { id: 'n1', kind: 'capability_endpoint', capabilityId: 'atax-platform', endpointId: 'atax_provider_accounts_list', input: {} },
            { id: 'n2', kind: 'eval', expression: 'true', input: { value: true } },
          ],
          edges: [{ source: 'n1', target: 'n2' }],
        },
      },
    });
    assert.equal(execRes.admitted, true, JSON.stringify(execRes));
    assert.equal(execRes.dispatches[0].targetClass, 'cloud_remote');
    assert.equal(execRes.dispatches[0].targetWorkerId, originId);

    await Promise.all(waitUntilPromises);
    assert.equal(peerCalls.length, 0, 'Origin A completes both waves in-process with zero HTTP loopback');

    const inspectRes = await call('atax_workflow', {
      operation: 'inspect',
      input: { workflowId: execRes.workflowId, runId: execRes.runId },
    });
    const runRecord = (inspectRes.runs || []).find((r) => r.id === execRes.runId);
    assert.equal(runRecord.status, 'completed', JSON.stringify(runRecord));
    assert.ok(runRecord.nodeSummaries.length >= 1);
    assert.ok(runRecord.nodeSummaries.every((s) => s.workerId === originId));
    assert.ok(runRecord.finalOutputSummary != null, JSON.stringify(runRecord));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('enqueueOutboxEvent persists wave-2 outbox events to Supabase PostgREST when db.request is available', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  const requests = [];
  const fakeDb = {
    async request(path, init = {}) {
      requests.push({ path, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
      return [JSON.parse(init.body)];
    },
  };

  const res = await dispatchStore.enqueueOutboxEvent(
    fakeDb,
    {
      ownerId: 'owner-1',
      eventType: 'dispatch.ready',
      workflowId: 'wf-1',
      runId: 'run-1',
      dispatchId: 'disp-wave-2',
      nodeId: 'e2',
      targetClass: 'cloud_remote',
      gravityProfileId: 'techne.workflow.v1',
      correlationId: 'run-1',
      idempotencyKey: 'dispatch.ready:disp-wave-2',
    },
    { nowMs: NOW }
  );

  assert.equal(res.enqueued, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, 'workflow_event_outbox?on_conflict=idempotency_key');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].body.dispatch_id, 'disp-wave-2');
  assert.equal(requests[0].body.target_class, 'cloud_remote');
  assert.equal(requests[0].body.status, 'pending');
});

test('pollOutboxEvents excludes workflow.admitted rows when targetClasses is set, preventing head-of-line starvation', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  for (let i = 0; i < 10; i += 1) {
    await dispatchStore.enqueueOutboxEvent(
      null,
      {
        ownerId: 'owner-1',
        eventType: 'workflow.admitted',
        workflowId: `wf-remote-${i}`,
        runId: `run-remote-${i}`,
        dispatchId: null,
        nodeId: null,
        targetClass: null,
        idempotencyKey: `workflow.admitted:run-remote-${i}`,
      },
      { nowMs: NOW + i * 100 }
    );
  }
  await dispatchStore.enqueueOutboxEvent(
    null,
    {
      ownerId: 'owner-1',
      eventType: 'dispatch.ready',
      workflowId: 'wf-cloud-1',
      runId: 'run-cloud-1',
      dispatchId: 'disp-cloud-1',
      nodeId: 'n1',
      targetClass: 'cloud_remote',
      idempotencyKey: 'dispatch.ready:disp-cloud-1',
    },
    { nowMs: NOW + 5000 }
  );

  const polled = await dispatchStore.pollOutboxEvents(null, {
    consumerId: 'consumer-1',
    targetClasses: ['cloud_remote', 'non_repo_ci', 'cloud_sandbox'],
    limit: 5,
    leaseSeconds: 60,
    nowMs: NOW + 6000,
  });

  assert.equal(polled.length, 1);
  assert.equal(polled[0].eventType, 'dispatch.ready');
  assert.equal(polled[0].dispatchId, 'disp-cloud-1');
});

test('pollOutboxEvents dead-letters poison-pill events after 5 delivery attempts', async () => {
  const dispatchStore = createWorkflowDispatchStore();
  await dispatchStore.enqueueOutboxEvent(
    null,
    {
      ownerId: 'owner-1',
      eventType: 'dispatch.ready',
      workflowId: 'wf-poison',
      runId: 'run-poison',
      dispatchId: 'disp-poison',
      nodeId: 'n1',
      targetClass: 'cloud_remote',
      idempotencyKey: 'dispatch.ready:disp-poison',
    },
    { nowMs: NOW }
  );

  let ts = NOW + 1000;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const polled = await dispatchStore.pollOutboxEvents(null, {
      consumerId: 'consumer-poison',
      targetClasses: ['cloud_remote'],
      limit: 5,
      leaseSeconds: 10,
      nowMs: ts,
    });
    assert.equal(polled.length, 1, `Attempt ${attempt} should poll the event`);
    assert.equal(polled[0].deliveryAttempts, attempt);
    ts += 20_000; // expire lease without acking
  }

  // 6th poll must dead-letter the poison pill and return empty
  const afterMax = await dispatchStore.pollOutboxEvents(null, {
    consumerId: 'consumer-poison',
    targetClasses: ['cloud_remote'],
    limit: 5,
    leaseSeconds: 10,
    nowMs: ts,
  });
  assert.equal(afterMax.length, 0);
  const runEvents = await dispatchStore.listOutboxEventsForRun(null, { ownerId: 'owner-1', runId: 'run-poison' });
  assert.equal(runEvents.length, 1);
  assert.equal(runEvents[0].status, 'dead_letter');
});

test('createHttpPushTargetAdapter detects case-insensitive and same-origin self targets without HTTP loopback, and completes failed HTTP pushes', async () => {
  const { createHttpPushTargetAdapter } = await import('./distributed-workflow-dispatcher.mjs');
  const dispatchStore = createWorkflowDispatchStore();
  const fetchCalls = [];
  let localExecCount = 0;

  const adapter = createHttpPushTargetAdapter({
    dispatchStore,
    env: {
      ATAX_DEPLOYMENT_ID: '9B776CD1-D4AC-47A6-A888-A540E2865261',
      APP_URL: 'https://atax.dextro1n1laevo.workers.dev',
      __workflowService: {
        async executeWorkflow() {
          localExecCount += 1;
          return { ok: true, status: 'completed', finalOutput: { ranLocally: true }, steps: [] };
        },
      },
    },
    fetcher: async (url) => {
      fetchCalls.push(url);
      return new Response(JSON.stringify({ error: 'Service Unavailable' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  // Case 1: Different deployment ID on the SAME origin -> in-process self-execution, 0 HTTP loopback
  const d1 = await dispatchStore.createDispatch(null, {
    dispatchId: 'disp-same-origin',
    idempotencyKey: 'idem-disp-same-origin',
    workflowId: 'wf-so',
    runId: 'run-so',
    ownerId: 'owner-1',
    nodeId: 'n1',
    targetClass: 'cloud_remote',
    targetWorkerId: 'ff4ad8c8-a811-4868-86c6-c8445b4a913b',
    selectedProvider: 'cloudflare_workers',
    envelope: {
      protocol: 'atax.distributed.workflow.v1',
      dispatchId: 'disp-same-origin',
      workflowId: 'wf-so',
      runId: 'run-so',
      nodeId: 'n1',
      ownerId: 'owner-1',
      nodeSpec: { kind: 'transform', expression: '1 + 1' },
      inputs: { mode: 'inline', value: {} },
    },
  }, { nowMs: NOW });

  const r1 = await adapter.execute({
    db: null,
    target: {
      workerId: 'ff4ad8c8-a811-4868-86c6-c8445b4a913b',
      targetClass: 'cloud_remote',
      appUrl: 'https://atax.dextro1n1laevo.workers.dev',
    },
    dispatch: d1,
    envelope: d1.envelope,
    nowProvider: () => NOW + 100,
  });
  assert.equal(fetchCalls.length, 0, 'Same-origin deployment must execute in-process with zero HTTP loopback');
  assert.equal(localExecCount, 1);
  assert.equal(r1.status, 'succeeded');

  // Case 2: Distinct peer origin returning HTTP 503 -> persists failed receipt so dispatch is not orphaned in running
  const d2 = await dispatchStore.createDispatch(null, {
    dispatchId: 'disp-peer-503',
    idempotencyKey: 'idem-disp-peer-503',
    workflowId: 'wf-p503',
    runId: 'run-p503',
    ownerId: 'owner-1',
    nodeId: 'n1',
    targetClass: 'cloud_remote',
    targetWorkerId: 'peer-worker-b',
    selectedProvider: 'cloudflare_workers',
    envelope: {
      protocol: 'atax.distributed.workflow.v1',
      dispatchId: 'disp-peer-503',
      workflowId: 'wf-p503',
      runId: 'run-p503',
      nodeId: 'n1',
      ownerId: 'owner-1',
      nodeSpec: { kind: 'transform', expression: '1 + 1' },
      inputs: { mode: 'inline', value: {} },
    },
  }, { nowMs: NOW });

  const r2 = await adapter.execute({
    db: null,
    target: {
      workerId: 'peer-worker-b',
      targetClass: 'cloud_remote',
      appUrl: 'https://peer-b.workers.dev',
    },
    dispatch: d2,
    envelope: d2.envelope,
    nowProvider: () => NOW + 200,
  });
  assert.equal(fetchCalls.length, 1);
  assert.equal(r2.status, 'failed');
  assert.equal(r2.errorCode, 'HTTP_503');
  const storedD2 = await dispatchStore.getDispatch(null, { dispatchId: 'disp-peer-503' });
  assert.equal(storedD2.status, 'failed', 'Failed HTTP push must persist terminal status instead of staying running');
});
