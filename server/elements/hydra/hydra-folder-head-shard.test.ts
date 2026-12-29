import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeManifestChecksum,
  HYDRIVE_COMPAT_REMOVAL_VERSION,
  HydraDomainError,
  HydriveCompatAdapter,
  MemoryHeadStorageAdapter,
} from '../../../shared/elements/hydra/contract.mjs';
import {
  handleHydraFolderHeadShardRoute,
  HydraFolderHeadShardService,
} from './folder-head-shard-service.ts';

function jsonReq(path: string, method = 'GET', body?: unknown): Request {
  return new Request(`https://atax.local${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

describe('ATAX Hydra — Folder -> Head -> Shard integration (consuming KLOKS contract)', () => {
  it('supports canonical ATAX (GitHub MAIN -> B2, GitLab) and Photography (B2 MAIN -> R2) topologies', async () => {
    const adapter = new MemoryHeadStorageAdapter('atax-test');
    const svc = new HydraFolderHeadShardService({ adapter });

    // Register Shards via non-secret Vault account aliases
    svc.registerShard('owner-dinil', {
      shardId: 'sh-github',
      providerFamily: 'github',
      accountRef: 'DINILMUSICK',
      namespaceRef: 'dinilmusick/ATAX',
      label: 'GitHub ATAX Repo Shard',
      storageClass: 'git',
      verifiedTotalBytes: null,
      verifiedUsedBytes: null,
    }, { evaluateRecommendations: false });

    svc.registerShard('owner-dinil', {
      shardId: 'sh-b2',
      providerFamily: 'backblaze_b2',
      accountRef: 'B2_PRIMARY',
      namespaceRef: 'atax-hydra-bucket/atax',
      label: 'Backblaze B2 Bucket Shard',
      storageClass: 'object',
      verifiedTotalBytes: 10_000_000_000,
      verifiedUsedBytes: 500_000,
    }, { evaluateRecommendations: false });

    svc.registerShard('owner-dinil', {
      shardId: 'sh-gitlab',
      providerFamily: 'gitlab',
      accountRef: 'GITLAB_MAIN',
      namespaceRef: 'dinilmusick/atax-mirror',
      label: 'GitLab Mirror Shard',
      storageClass: 'git',
      verifiedTotalBytes: null,
      verifiedUsedBytes: null,
    }, { evaluateRecommendations: false });

    svc.registerShard('owner-dinil', {
      shardId: 'sh-r2',
      providerFamily: 'cloudflare_r2',
      accountRef: 'CF_MAIN',
      namespaceRef: 'photos-r2/archive',
      label: 'Cloudflare R2 Shard',
      storageClass: 'object',
      verifiedTotalBytes: 10_000_000_000,
      verifiedUsedBytes: 100_000,
    }, { evaluateRecommendations: false });

    // Folder 1: ATAX (GitHub MAIN -> Backblaze B2, GitLab)
    const atax = svc.createFolder('owner-dinil', {
      folderId: 'fld-atax',
      name: 'ATAX',
      collectionKind: 'git_repository',
      nowMs: 1000,
    });
    assert.equal(atax.mainHeadId, null);

    const ghHead = svc.addHead('owner-dinil', 'fld-atax', {
      headId: 'head-atax-gh',
      label: 'GitHub',
      shardIds: ['sh-github'],
      makeMain: true,
      nowMs: 1001,
    });
    const b2Head = svc.addHead('owner-dinil', 'fld-atax', {
      headId: 'head-atax-b2',
      label: 'Backblaze',
      shardIds: ['sh-b2'],
      makeMain: false,
      nowMs: 1002,
    });
    const glHead = svc.addHead('owner-dinil', 'fld-atax', {
      headId: 'head-atax-gl',
      label: 'GitLab',
      shardIds: ['sh-gitlab'],
      makeMain: false,
      nowMs: 1003,
    });

    assert.equal(ghHead.role, 'main');
    assert.equal(b2Head.role, 'secondary');
    assert.equal(glHead.role, 'secondary');

    // Folder 2: Photography (Backblaze B2 MAIN -> Cloudflare R2)
    svc.createFolder('owner-dinil', {
      folderId: 'fld-photo',
      name: 'Photography',
      collectionKind: 'photography',
      nowMs: 1004,
    });
    svc.addHead('owner-dinil', 'fld-photo', {
      headId: 'head-photo-b2',
      label: 'Backblaze',
      shardIds: ['sh-b2'],
      makeMain: true,
      nowMs: 1005,
    });
    svc.addHead('owner-dinil', 'fld-photo', {
      headId: 'head-photo-r2',
      label: 'Cloudflare R2',
      shardIds: ['sh-r2'],
      makeMain: false,
      nowMs: 1006,
    });

    // Write to Main Head, verify secondary heads become stale, then sync MAIN -> SECONDARY
    svc.writeAsset('owner-dinil', 'fld-atax', {
      assetId: 'src-1',
      logicalPath: '/server/elements/hydra/routes.ts',
      sizeBytes: 4096,
      contentChecksum: 'sha256:routes1',
    }, 1010);

    const overviewBeforeSync = svc.getTopologyOverview('owner-dinil');
    assert.equal(overviewBeforeSync.architecture, 'folder_head_shard');
    assert.equal(overviewBeforeSync.summary.totalFolders, 2);
    assert.equal(overviewBeforeSync.summary.totalHeads, 5);
    assert.equal(overviewBeforeSync.summary.staleOrFailedHeads, 2);

    const syncReport = svc.syncFolder('owner-dinil', 'fld-atax', 'on_demand', 1020);
    assert.equal(syncReport.allSucceeded, true);
    assert.equal(syncReport.mainHeadId, 'head-atax-gh');
    assert.equal(syncReport.outcomes.length, 2);

    const verifyB2 = svc.verifyHead('owner-dinil', 'fld-atax', 'head-atax-b2', 1025);
    assert.equal(verifyB2.verified, true);

    // Diversification check: ATAX has 3 distinct provider families -> fully diversified
    const div = svc.assessDiversification('owner-dinil', 'fld-atax');
    assert.equal(div.isDiversified, true);
    assert.equal(div.warnings.length, 0);
  });

  it('enforces same-provider-family warnings, explicit recommendations, interrupted sync recovery, and HTTP route contract', async () => {
    const adapter = new MemoryHeadStorageAdapter('atax-http');
    const svc = new HydraFolderHeadShardService({ adapter });

    // HTTP: create folder without auto-provisioning any Head
    const createRes = await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/folders/v2', 'POST', { folderId: 'fld-docs', name: 'Documents', collectionKind: 'documents' }),
      'owner-a',
      svc,
    );
    assert.equal(createRes?.status, 201);

    // Owner isolation on HTTP read
    const denied = await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/folders/fld-docs/diversification', 'GET'),
      'owner-b',
      svc,
    );
    assert.equal(denied?.status, 403);

    // Register two accounts in the SAME provider family -> must emit diversification warning
    await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/shards/register', 'POST', {
        shardId: 'sh-p1',
        providerFamily: 'ObjectStore',
        accountRef: 'OBJ_PERSONAL',
        namespaceRef: 'bkt/personal',
        label: 'Personal',
        evaluateRecommendations: false,
      }),
      'owner-a',
      svc,
    );
    await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/shards/register', 'POST', {
        shardId: 'sh-p2',
        providerFamily: 'objectstore',
        accountRef: 'OBJ_WORK',
        namespaceRef: 'bkt/work',
        label: 'Work',
        evaluateRecommendations: false,
      }),
      'owner-a',
      svc,
    );

    await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/folders/fld-docs/heads', 'POST', { headId: 'h-1', label: 'Personal Head', shardIds: ['sh-p1'], makeMain: true }),
      'owner-a',
      svc,
    );
    await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/folders/fld-docs/heads', 'POST', { headId: 'h-2', label: 'Work Head', shardIds: ['sh-p2'], makeMain: false }),
      'owner-a',
      svc,
    );

    const divRes = await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/folders/fld-docs/diversification', 'GET'),
      'owner-a',
      svc,
    );
    assert.equal(divRes?.status, 200);
    const assessment = divRes?.body.assessment as { isDiversified: boolean; warnings: Array<{ kind: string }> };
    assert.equal(assessment.isDiversified, false);
    assert.equal(assessment.warnings[0]?.kind, 'same_provider_family_different_accounts');

    // Register a NEW independent provider -> emits pending recommendation, does NOT auto-create Head
    const regNew = await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/shards/register', 'POST', {
        shardId: 'sh-indep',
        providerFamily: 'vault_archive',
        accountRef: 'VAULT_ARCHIVE_1',
        namespaceRef: 'archive/docs',
        label: 'Independent Archive',
      }),
      'owner-a',
      svc,
    );
    assert.equal(regNew?.status, 201);
    const recs = regNew?.body.recommendations as Array<{ recommendationId: string; status: string }>;
    assert.equal(recs.length, 1);
    assert.equal(recs[0]?.status, 'pending');
    assert.equal(svc.store.listHeads('fld-docs', 'owner-a').length, 2);

    // Owner explicitly approves recommendation -> creates 3rd Head
    const approveRes = await handleHydraFolderHeadShardRoute(
      jsonReq(`/api/hydra/recommendations/${recs[0]!.recommendationId}/approve`, 'POST', {
        headId: 'h-3',
        label: 'Independent Archive Head',
      }),
      'owner-a',
      svc,
    );
    assert.equal(approveRes?.status, 201);
    assert.equal(svc.store.listHeads('fld-docs', 'owner-a').length, 3);

    // Write 3 assets, inject interruption on h-3, verify stale promotion blocked, then resume checkpoint
    svc.writeAsset('owner-a', 'fld-docs', { assetId: 'd1', logicalPath: '/1.pdf', sizeBytes: 10, contentChecksum: 'sha:1' }, 2000);
    svc.writeAsset('owner-a', 'fld-docs', { assetId: 'd2', logicalPath: '/2.pdf', sizeBytes: 20, contentChecksum: 'sha:2' }, 2001);
    svc.writeAsset('owner-a', 'fld-docs', { assetId: 'd3', logicalPath: '/3.pdf', sizeBytes: 30, contentChecksum: 'sha:3' }, 2002);

    const blockedPromote = await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/folders/fld-docs/main-head', 'PUT', { headId: 'h-3', allowStalePromotion: false }),
      'owner-a',
      svc,
    );
    assert.equal(blockedPromote?.status, 409);

    adapter.injectInterruptAfter('h-3', 1);
    const syncRes = await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/folders/fld-docs/sync', 'POST', { trigger: 'scheduled' }),
      'owner-a',
      svc,
    );
    assert.equal(syncRes?.status, 200);
    const report = syncRes?.body.report as { allSucceeded: boolean };
    assert.equal(report.allSucceeded, false);

    const resumeRes = await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/folders/fld-docs/heads/h-3/resume', 'POST'),
      'owner-a',
      svc,
    );
    assert.equal(resumeRes?.status, 200);
    const outcome = resumeRes?.body.outcome as { syncState: string; resumedFromCheckpoint: boolean; transferredAssets: number };
    assert.equal(outcome.syncState, 'synced');
    assert.equal(outcome.resumedFromCheckpoint, true);
    assert.equal(outcome.transferredAssets, 3);

    // Promote h-3 to Main Head now that it is synced
    const promoteOk = await handleHydraFolderHeadShardRoute(
      jsonReq('/api/hydra/folders/fld-docs/main-head', 'PUT', { headId: 'h-3', allowStalePromotion: false }),
      'owner-a',
      svc,
    );
    assert.equal(promoteOk?.status, 200);
  });

  it('rejects raw credentials and preserves exact Kloks / KloksBLOOD fnv1a64 checksum parity', () => {
    const svc = new HydraFolderHeadShardService();
    assert.throws(
      () =>
        svc.registerShard('owner-a', {
          providerFamily: 'postgres_cloud',
          accountRef: 'postgres://user:secret@host/db',
          namespaceRef: 'ns',
          label: 'Bad',
          storageClass: 'db',
          verifiedTotalBytes: null,
          verifiedUsedBytes: null,
        }),
      (err: unknown) => err instanceof HydraDomainError && err.code === 'FORBIDDEN_CREDENTIALS',
    );

    const cs = computeManifestChecksum([
      { assetId: 'a1', logicalPath: '/a.txt', sizeBytes: 10, contentChecksum: 'sha256:abc', updatedMs: 100 },
      { assetId: 'a2', logicalPath: '/b.txt', sizeBytes: 20, contentChecksum: 'sha256:def', updatedMs: 100 },
    ]);
    assert.equal(cs, 'fnv1a64:64e86d71da7ad709');
    assert.equal(HYDRIVE_COMPAT_REMOVAL_VERSION, '4.0.0');
    const compat = new HydriveCompatAdapter();
    assert.ok(compat.store);
  });
});
