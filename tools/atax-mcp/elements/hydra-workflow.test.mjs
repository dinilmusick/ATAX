import test from 'node:test';
import assert from 'node:assert/strict';
import { validateWorkflowDefinition } from '../../../shared/capability-workflow-contract.mjs';
import { HYDRA_DRIVE_NODE_KIND } from '../../../shared/elements/hydra/contract.mjs';
import { createCapabilityWorkflowService } from '../capability-workflow-service.mjs';
import { hydraTools } from './hydra-tools.mjs';

test('hydraTools exposes all 7 first-class Hydrive capability endpoints', () => {
  const names = hydraTools.map((t) => t.name);
  assert.deepEqual(names, [
    'atax_hydra_overview',
    'atax_hydra_asset_write',
    'atax_hydra_asset_read',
    'atax_hydra_asset_list',
    'atax_hydra_asset_search',
    'atax_hydra_asset_delete',
    'atax_hydra_asset_restore',
    'atax_hydra_sync',
  ]);
});

test('Capability Workflow contract validates hydra_drive nodes and blocks private-to-cloud or raw secret leaks', () => {
  const valid = validateWorkflowDefinition({
    nodes: [
      {
        id: 'push_media',
        kind: HYDRA_DRIVE_NODE_KIND,
        operation: 'write',
        shardCategory: 'bucket',
        logicalPath: 'media/trailer.mp4',
      },
      {
        id: 'push_doc',
        kind: HYDRA_DRIVE_NODE_KIND,
        operation: 'write',
        shardCategory: 'git',
        logicalPath: 'docs/spec.md',
      },
      {
        id: 'push_db',
        kind: HYDRA_DRIVE_NODE_KIND,
        operation: 'write',
        shardCategory: 'database',
        logicalPath: 'tables/orders.ndjson',
      },
    ],
    edges: [
      { source: 'push_media', target: 'push_doc' },
      { source: 'push_doc', target: 'push_db' },
    ],
    outputNodeId: 'push_db',
  });
  assert.equal(valid.valid, true, `Expected valid workflow, got errors: ${valid.errors.join('; ')}`);

  // Private asset routed to cloud bucket must fail validation
  const privateCloud = validateWorkflowDefinition({
    nodes: [
      {
        id: 'bad_private',
        kind: HYDRA_DRIVE_NODE_KIND,
        operation: 'write',
        shardCategory: 'bucket',
        sensitivity: 'private_local_only',
        logicalPath: 'private/keys.txt',
      },
    ],
    edges: [],
    outputNodeId: 'bad_private',
  });
  assert.equal(privateCloud.valid, false);
  assert.match(privateCloud.errors.join(' '), /private_local_only/i);

  // Raw secret token in node definition must fail validation
  const secretLeak = validateWorkflowDefinition({
    nodes: [
      {
        id: 'bad_secret',
        kind: HYDRA_DRIVE_NODE_KIND,
        operation: 'write',
        shardCategory: 'git',
        logicalPath: 'docs/a.md',
        apiKey: 'ghp_1234567890abcdefghijklmnop',
      },
    ],
    edges: [],
    outputNodeId: 'bad_secret',
  });
  assert.equal(secretLeak.valid, false);
  assert.match(secretLeak.errors.join(' '), /credential|secret/i);
});

test('Capability Workflow executes hydra_drive nodes with shard routing (git, bucket, database) and read-back', async () => {
  const recordedCalls = [];
  const svc = createCapabilityWorkflowService({
    hydraDriveExecutor: async (req) => {
      recordedCalls.push(req);
      if (req.operation === 'write') {
        return {
          ok: true,
          operation: 'write',
          logicalPath: req.logicalPath,
          shardCategory: req.shardCategory,
          shardId: req.shardId || `shard_${req.shardCategory}_primary`,
          protected: true,
        };
      }
      if (req.operation === 'read') {
        return {
          ok: true,
          operation: 'read',
          logicalPath: req.logicalPath,
          contentText: '{"orderId":"ord_42"}',
        };
      }
      return { ok: true, operation: req.operation };
    },
  });

  const principal = { id: 'owner-wf-hydra', scopes: ['atax:hydra:read', 'atax:hydra:write'] };
  const result = await svc.executeWorkflow({
    db: null,
    principal,
    confirmed: true,
    definition: {
      nodes: [
        {
          id: 'store_doc',
          kind: HYDRA_DRIVE_NODE_KIND,
          operation: 'write',
          shardCategory: 'git',
          logicalPath: 'notes/plan.md',
          content: '# Plan',
          mimeType: 'text/markdown',
        },
        {
          id: 'store_db',
          kind: HYDRA_DRIVE_NODE_KIND,
          operation: 'write',
          shardCategory: 'database',
          shardId: 'shard_neon_1',
          logicalPath: 'records/orders.ndjson',
          content: '{"orderId":"ord_42"}',
          structuredRecord: true,
          tableName: 'orders',
        },
        {
          id: 'read_db',
          kind: HYDRA_DRIVE_NODE_KIND,
          operation: 'read',
          logicalPath: 'records/orders.ndjson',
        },
      ],
      edges: [
        { source: 'store_doc', target: 'store_db' },
        { source: 'store_db', target: 'read_db' },
      ],
      outputNodeId: 'read_db',
    },
  });

  assert.equal(result.status, 'completed');
  assert.equal(recordedCalls.length, 3);
  assert.equal(recordedCalls[0].driveId, 'primary');
  assert.equal(recordedCalls[0].mandatoryPrimaryDrive, true);
  assert.equal(recordedCalls[0].autoMirrorBackup, true);
  assert.equal(recordedCalls[0].mirrorReplicationMode, 'automatic_deterministic');
  assert.equal(recordedCalls[0].shardCategory, 'git');
  assert.equal(recordedCalls[1].shardCategory, 'database');
  assert.equal(recordedCalls[1].shardId, 'shard_neon_1');
  assert.equal(recordedCalls[2].operation, 'read');
  assert.equal(result.finalOutputSummary.contentText, '{"orderId":"ord_42"}');
});

test('evaluateMandatoryMirrorCompliance enforces independent mirror coverage for every primary category', async () => {
  const { evaluateMandatoryMirrorCompliance } = await import('../../../shared/elements/hydra/contract.mjs');
  const partial = evaluateMandatoryMirrorCompliance(
    [
      { role: 'primary', category: 'git', provider: 'github', providerFamily: 'github', enabled: true },
      { role: 'primary', category: 'bucket', provider: 'backblaze_b2', providerFamily: 'backblaze', enabled: true },
    ],
    [
      { role: 'mirror', category: 'git', provider: 'gitlab', providerFamily: 'gitlab', enabled: true },
    ]
  );
  assert.equal(partial.primaryDriveRequired, true);
  assert.equal(partial.mirrorRequired, true);
  assert.equal(partial.providerIndependent, true);
  assert.deepEqual(partial.coveredMirrorCategories, ['git']);
  assert.deepEqual(partial.missingMirrorCategories, ['bucket']);
  assert.equal(partial.compliant, false);

  const full = evaluateMandatoryMirrorCompliance(
    [
      { role: 'primary', category: 'git', provider: 'github', providerFamily: 'github', enabled: true },
      { role: 'primary', category: 'bucket', provider: 'backblaze_b2', providerFamily: 'backblaze', enabled: true },
    ],
    [
      { role: 'mirror', category: 'git', provider: 'gitlab', providerFamily: 'gitlab', enabled: true },
      { role: 'mirror', category: 'bucket', provider: 'cloudflare_r2', providerFamily: 'cloudflare', enabled: true },
    ]
  );
  assert.equal(full.compliant, true);
  assert.deepEqual(full.missingMirrorCategories, []);
});

test('computeDeterministicAnalogousLinks produces order-independent primary->mirror category linkages', async () => {
  const { computeDeterministicAnalogousLinks } = await import('../../../shared/elements/hydra/contract.mjs');
  const primaries = [
    { shardId: 'gh_2', role: 'primary', category: 'git', provider: 'github', providerFamily: 'github', priority: 20, enabled: true },
    { shardId: 'gh_1', role: 'primary', category: 'git', provider: 'github', providerFamily: 'github', priority: 10, enabled: true },
    { shardId: 'b2_1', role: 'primary', category: 'bucket', provider: 'backblaze_b2', providerFamily: 'backblaze', priority: 10, enabled: true },
  ];
  const mirrors = [
    { shardId: 'gl_1', role: 'mirror', category: 'git', provider: 'gitlab', providerFamily: 'gitlab', priority: 10, enabled: true },
    { shardId: 'r2_1', role: 'mirror', category: 'bucket', provider: 'cloudflare_r2', providerFamily: 'cloudflare', priority: 10, enabled: true },
  ];

  const runA = computeDeterministicAnalogousLinks(primaries, mirrors, 'drv_1');
  const runB = computeDeterministicAnalogousLinks([...primaries].reverse(), [...mirrors].reverse(), 'drv_1');

  assert.equal(runA.fullyLinked, true);
  assert.deepEqual(runA.links, runB.links);
  assert.equal(runA.links.length, 3);
  assert.equal(runA.links.find((l) => l.primaryShardId === 'gh_1')?.mirrorShardId, 'gl_1');
  assert.equal(runA.links.find((l) => l.primaryShardId === 'gh_2')?.mirrorShardId, 'gl_1');
  assert.equal(runA.links.find((l) => l.primaryShardId === 'b2_1')?.mirrorShardId, 'r2_1');
  assert.equal(runA.links.every((l) => l.autoReplicate === true && l.isMandatory === true && l.replicationMode === 'automatic_deterministic'), true);
});

test('Module-driven workflow: Brain + Hydra -> Ferna Furnace -> Terra Burrow executes end-to-end and validates port compatibility', async () => {
  const {
    BRAIN_CONTEXT_NODE_KIND,
    validateWorkflowDefinition,
  } = await import('../../../shared/capability-workflow-contract.mjs');
  const { FERNA_FURNACE_NODE_KIND } = await import('../../../shared/elements/ferna/contract.mjs');
  const { TERRA_BURROW_NODE_KIND } = await import('../../../shared/elements/terra/contract.mjs');

  const definition = {
    name: 'Hydra Repo -> Furnace Build -> Terra Burrow Deploy',
    nodes: [
      {
        id: 'brain_ctx',
        kind: BRAIN_CONTEXT_NODE_KIND,
        operation: 'get_context',
        brainId: 'working-main',
        query: 'deployment architecture',
      },
      {
        id: 'hydra_repo',
        kind: HYDRA_DRIVE_NODE_KIND,
        operation: 'search',
        query: 'atax-web',
        tags: ['repo'],
      },
      {
        id: 'furnace_build',
        kind: FERNA_FURNACE_NODE_KIND,
        operation: 'build',
        furnaceId: 'furnace-node-ts',
        command: 'npm run build',
        inputBindings: {
          assetHandle: { fromNode: 'hydra_repo', path: 'assetHandle' },
          brainContext: { fromNode: 'brain_ctx', path: 'brainContext' },
        },
      },
      {
        id: 'terra_deploy',
        kind: TERRA_BURROW_NODE_KIND,
        operation: 'deploy',
        burrowId: 'burrow-prod-web',
        inputBindings: {
          furnaceOutput: { fromNode: 'furnace_build', path: 'furnaceOutput' },
          brainContext: { fromNode: 'brain_ctx', path: 'brainContext' },
        },
      },
    ],
    edges: [
      { source: 'brain_ctx', target: 'furnace_build' },
      { source: 'hydra_repo', target: 'furnace_build' },
      { source: 'furnace_build', target: 'terra_deploy' },
      { source: 'brain_ctx', target: 'terra_deploy' },
    ],
    outputNodeId: 'terra_deploy',
  };

  const validation = validateWorkflowDefinition(definition);
  assert.equal(validation.valid, true, `Expected valid module workflow, got errors: ${validation.errors.join('; ')}`);

  // Port compatibility check warns when wiring a Hydra media asset directly to a Terra Burrow
  const mediaWarnCheck = validateWorkflowDefinition({
    name: 'Media to Burrow Warning',
    nodes: [
      { id: 'h_media', kind: HYDRA_DRIVE_NODE_KIND, operation: 'read', logicalPath: 'media/logo.png', assetKind: 'media', tags: ['media'] },
      { id: 't_burrow', kind: TERRA_BURROW_NODE_KIND, operation: 'deploy', burrowId: 'burrow-1' },
    ],
    edges: [{ source: 'h_media', target: 't_burrow' }],
  });
  assert.ok(mediaWarnCheck.warnings.some((w) => w.includes('not directly deployable to Terra Burrow')));

  const captured = [];
  const svc = createCapabilityWorkflowService({
    hydraDriveExecutor: async (payload) => {
      captured.push({ stage: 'hydra', query: payload.query, tags: payload.tags });
      return {
        ok: true,
        driveId: 'primary',
        hits: [
          {
            assetId: 'hass_repo_1',
            logicalPath: 'repos/atax-web',
            assetKind: 'folder_repo',
            tags: ['repo', 'folder'],
            primaryUrl: 'https://github.com/dinilmusick/ATAX',
            mirrorUrl: 'https://gitlab.com/dinilmusick/ATAX',
          },
        ],
      };
    },
    brainContextExecutor: async (payload) => {
      captured.push({ stage: 'brain', brainId: payload.brainId });
      return { ok: true, brainId: payload.brainId, brainContext: { summary: 'Prod deploy rules' } };
    },
    fernaFurnaceExecutor: async (payload) => {
      captured.push({ stage: 'ferna', furnaceId: payload.furnaceId, repoUrl: payload.repoUrl, hasBrain: Boolean(payload.brainContext) });
      return { ok: true, furnaceId: payload.furnaceId, artifactRef: 'furnace://furnace-node-ts/dist.tar.gz', repoRef: payload.repoUrl };
    },
    terraBurrowExecutor: async (payload) => {
      captured.push({ stage: 'terra', burrowId: payload.burrowId, artifactRef: payload.furnaceOutput?.artifactRef });
      return { ok: true, burrowId: payload.burrowId, appUrl: 'https://atax-web.example.com', status: 'active' };
    },
  });

  const principal = { id: 'operator-1', scopes: ['atax:read', 'atax:write', 'atax:hydra:read', 'atax:hydra:write'] };
  const executed = await svc.executeWorkflow({ db: null, principal, confirmed: true, definition });
  assert.equal(executed.status, 'completed');
  assert.equal(captured.length, 4);
  assert.equal(captured.find((c) => c.stage === 'ferna').repoUrl, 'https://github.com/dinilmusick/ATAX');
  assert.equal(captured.find((c) => c.stage === 'ferna').hasBrain, true);
  assert.equal(captured.find((c) => c.stage === 'terra').artifactRef, 'furnace://furnace-node-ts/dist.tar.gz');
});
test('PR #2014: Existing hydra_drive workflow nodes execute end-to-end against real HydraService (search, read with mirror fallback, redistribution, delete, restore, downstream consumption)', async () => {
  const { createHydraService, InMemoryHydraStore } = await import('../../../server/elements/hydra/service.ts');
  const { createHydraAdapterRegistry, InMemoryHydraShardAdapter } = await import('../../../server/elements/hydra/adapters.ts');
  const { FERNA_FURNACE_NODE_KIND } = await import('../../../shared/elements/ferna/contract.mjs');

  const gitAdapter = new InMemoryHydraShardAdapter('git');
  const service = createHydraService({
    store: new InMemoryHydraStore(),
    adapters: createHydraAdapterRegistry({ git: gitAdapter }),
  });
  const owner = 'owner-wf-e2e';
  const GB = 1024 ** 3;

  const pGit = await service.upsertShard(owner, {
    shardId: 'p_gh_wf',
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'GH_WF',
    targetNamespace: 'dinilmusick/wf-repo',
    quotaTotalBytes: 10 * GB,
    quotaAvailableBytes: 10 * GB,
    capacityStatus: 'verified',
  });
  await service.upsertShard(owner, {
    shardId: 'm_gl_wf_1',
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'GL_WF_1',
    targetNamespace: 'mirror1/wf-repo',
    quotaTotalBytes: 10 * GB,
    quotaAvailableBytes: 10 * GB,
    capacityStatus: 'verified',
  });

  // Wire real HydraService into hydraDriveExecutor covering all 8 canonical operations
  const realExecutor = async (payload) => {
    switch (payload.operation) {
      case 'overview':
        return { ok: true, ...(await service.getOverview(owner)) };
      case 'write':
        return { ok: true, ...(await service.writeAsset(owner, {
          logicalPath: payload.logicalPath,
          content: payload.content ?? '',
          mimeType: payload.mimeType || undefined,
          explicitCategory: payload.shardCategory !== 'auto' ? payload.shardCategory : null,
          tags: payload.tags,
        })) };
      case 'search':
        return { ok: true, ...(await service.searchAssets(owner, {
          query: payload.query || '',
          category: payload.shardCategory !== 'auto' ? payload.shardCategory : null,
          tags: payload.tags,
          limit: payload.limit || 25,
        })) };
      case 'read':
        return { ok: true, ...(await service.readAsset(owner, {
          assetId: payload.assetId || undefined,
          logicalPath: payload.logicalPath || undefined,
        })) };
      case 'list':
        return { ok: true, ...(await service.listAssets(owner, {
          category: payload.shardCategory !== 'auto' ? payload.shardCategory : null,
          pathPrefix: payload.pathPrefix || null,
        })) };
      case 'sync':
        return { ok: true, run: await service.runSync(owner, { triggerType: payload.triggerType || 'manual' }) };
      case 'delete': {
        const targetId = payload.assetId || (await service.listAssets(owner)).assets.find((a) => a.logicalPath === payload.logicalPath)?.assetId;
        return { ok: true, ...(await service.deleteAsset(owner, targetId, { reason: payload.reason || 'workflow' })) };
      }
      case 'restore': {
        const targetId = payload.assetId || (await service.listAssets(owner, { includeDeleted: true })).assets.find((a) => a.logicalPath === payload.logicalPath)?.assetId;
        return { ok: true, ...(await service.restoreAsset(owner, targetId)) };
      }
      default:
        throw new Error(`Unexpected operation ${payload.operation}`);
    }
  };

  let downstreamSawContent = null;
  const svc = createCapabilityWorkflowService({
    hydraDriveExecutor: realExecutor,
    fernaFurnaceExecutor: async (payload) => {
      downstreamSawContent = payload.scriptContent ?? payload.assetHandle?.contentText ?? null;
      return { ok: true, furnaceId: payload.furnaceId, artifactRef: 'furnace://ok', sawContent: downstreamSawContent };
    },
  });
  const principal = { id: owner, scopes: ['atax:read', 'atax:write', 'atax:hydra:read', 'atax:hydra:write'] };

  // 1. Write -> Search -> List -> Overview workflow
  const writeWf = await svc.executeWorkflow({
    db: null,
    principal,
    confirmed: true,
    definition: {
      nodes: [
        { id: 'n_write', kind: HYDRA_DRIVE_NODE_KIND, operation: 'write', shardCategory: 'git', logicalPath: 'repos/app/deploy.sh', content: '#!/bin/sh\necho ok', mimeType: 'text/x-shellscript', tags: ['script', 'deploy'] },
        { id: 'n_search', kind: HYDRA_DRIVE_NODE_KIND, operation: 'search', query: 'deploy' },
        { id: 'n_list', kind: HYDRA_DRIVE_NODE_KIND, operation: 'list', shardCategory: 'git' },
        { id: 'n_overview', kind: HYDRA_DRIVE_NODE_KIND, operation: 'overview' },
      ],
      edges: [
        { source: 'n_write', target: 'n_search' },
        { source: 'n_search', target: 'n_list' },
        { source: 'n_list', target: 'n_overview' },
      ],
      outputNodeId: 'n_search',
    },
  });
  assert.equal(writeWf.status, 'completed');
  const searchCheck = await service.searchAssets(owner, { query: 'deploy' });
  assert.equal(searchCheck.hits.length, 1);
  assert.equal(searchCheck.hits[0].logicalPath, 'repos/app/deploy.sh');

  // 2. Wipe primary shard -> Read node falls back to verified mirror copy & passes usable data to downstream Furnace node!
  const asset = (await service.listAssets(owner)).assets[0];
  await gitAdapter.deleteObject(pGit.shard, asset.primaryObjectKey);

  const readDownstreamWf = await svc.executeWorkflow({
    db: null,
    principal,
    confirmed: true,
    definition: {
      nodes: [
        { id: 'n_read', kind: HYDRA_DRIVE_NODE_KIND, operation: 'read', logicalPath: 'repos/app/deploy.sh' },
        {
          id: 'n_build',
          kind: FERNA_FURNACE_NODE_KIND,
          operation: 'build',
          furnaceId: 'furnace-ci',
          command: 'sh deploy.sh',
          inputBindings: { assetHandle: { fromNode: 'n_read', path: 'assetHandle' } },
        },
      ],
      edges: [{ source: 'n_read', target: 'n_build' }],
      outputNodeId: 'n_build',
    },
  });
  assert.equal(readDownstreamWf.status, 'completed');
  assert.equal(downstreamSawContent, '#!/bin/sh\necho ok');

  // 3. Delete -> Restore -> Sync workflow
  const lifecycleWf = await svc.executeWorkflow({
    db: null,
    principal,
    confirmed: true,
    definition: {
      nodes: [
        { id: 'n_del', kind: HYDRA_DRIVE_NODE_KIND, operation: 'delete', assetId: asset.assetId, reason: 'wf-test' },
        { id: 'n_res', kind: HYDRA_DRIVE_NODE_KIND, operation: 'restore', assetId: asset.assetId },
        { id: 'n_sync', kind: HYDRA_DRIVE_NODE_KIND, operation: 'sync', triggerType: 'manual' },
      ],
      edges: [
        { source: 'n_del', target: 'n_res' },
        { source: 'n_res', target: 'n_sync' },
      ],
      outputNodeId: 'n_sync',
    },
  });
  assert.equal(lifecycleWf.status, 'completed');
  const syncRuns = await service.store.listSyncRuns((await service.ensureDrive(owner)).drive.driveId, 5);
  assert.ok(syncRuns.length >= 1);
  assert.equal(syncRuns[0].status, 'completed');
  assert.equal(syncRuns[0].placementReconciled, true);
});
