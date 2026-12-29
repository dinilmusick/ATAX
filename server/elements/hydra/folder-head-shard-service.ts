/**
 * ATAX Hydra Folder -> Head -> Shard Service & Route Adapter.
 *
 * Consumes the canonical KLOKS `@kloks/hydra` domain contract (`folder-head-shard-contract.mjs`)
 * without reproducing obsolete Hydrive / Primary-Mirror / Third-Mirror / capacity-parity
 * or mandatory two-drive provider-blocking invariants.
 */

import {
  assessFolderDiversification,
  compareHeadVersions,
  DiversificationAdvisor,
  executeSync,
  HydraDomainError,
  HydraStore,
  MemoryHeadStorageAdapter,
  planSync,
  resumeInterruptedSync,
  verifyHeadIntegrity,
  type DiversificationAssessment,
  type FolderCollectionKind,
  type FolderVersionComparison,
  type HeadIntegrityResult,
  type HeadRecommendation,
  type HeadStorageAdapter,
  type HeadSyncOutcome,
  type HydraAsset,
  type HydraFolder,
  type HydraHead,
  type HydraShard,
  type MainHeadReadView,
  type SyncExecutionReport,
  type SyncPlan,
  type SyncTrigger,
} from '../../../shared/elements/hydra/folder-head-shard-contract.mjs';

export interface HydraFolderTopologyNode {
  folder: HydraFolder;
  heads: HydraHead[];
  diversification: DiversificationAssessment;
  versionComparison: FolderVersionComparison | null;
  staleOrFailedHeadCount: number;
}

export interface HydraTopologyOverview {
  architecture: 'folder_head_shard';
  ownerId: string;
  folders: HydraFolderTopologyNode[];
  shards: HydraShard[];
  recommendations: HeadRecommendation[];
  summary: {
    totalFolders: number;
    totalHeads: number;
    totalShards: number;
    staleOrFailedHeads: number;
    diversificationWarnings: number;
    pendingRecommendations: number;
  };
}

export interface RegisterShardOptions {
  evaluateRecommendations?: boolean;
  nowMs?: number;
}

export interface RegisterShardResult {
  shard: HydraShard;
  recommendations: HeadRecommendation[];
}

export class HydraFolderHeadShardService {
  readonly store: HydraStore;
  readonly adapter: HeadStorageAdapter;
  readonly advisor: DiversificationAdvisor;
  private idSeq = 1;

  constructor(options?: {
    store?: HydraStore;
    adapter?: HeadStorageAdapter;
    advisor?: DiversificationAdvisor;
  }) {
    this.store = options?.store ?? new HydraStore();
    this.adapter = options?.adapter ?? new MemoryHeadStorageAdapter('atax-hydra');
    this.advisor = options?.advisor ?? new DiversificationAdvisor();
  }

  private nextId(prefix: string): string {
    const id = `${prefix}-${this.idSeq}`;
    this.idSeq += 1;
    return id;
  }

  registerShard(
    ownerId: string,
    input: Omit<HydraShard, 'shardId'> & { shardId?: string },
    options?: RegisterShardOptions,
  ): RegisterShardResult {
    const shardId = input.shardId?.trim() || this.nextId('shard');
    const shard = this.store.registerShard({
      shardId,
      providerFamily: input.providerFamily,
      accountRef: input.accountRef,
      namespaceRef: input.namespaceRef,
      label: input.label,
      storageClass: input.storageClass || 'standard',
      verifiedTotalBytes: input.verifiedTotalBytes ?? null,
      verifiedUsedBytes: input.verifiedUsedBytes ?? null,
    });
    const recommendations =
      options?.evaluateRecommendations === false
        ? []
        : this.advisor.evaluateNewProvider(this.store, ownerId, shard.shardId, options?.nowMs);
    return { shard, recommendations };
  }

  listShards(): HydraShard[] {
    return this.store.listShards();
  }

  createFolder(
    ownerId: string,
    input: {
      folderId?: string;
      name: string;
      parentFolderId?: string | null;
      collectionKind?: FolderCollectionKind;
      nowMs?: number;
    },
  ): HydraFolder {
    const folderId = input.folderId?.trim() || this.nextId('folder');
    return this.store.createFolder({
      folderId,
      ownerId,
      name: input.name,
      parentFolderId: input.parentFolderId ?? null,
      collectionKind: input.collectionKind ?? 'general_files',
      nowMs: input.nowMs,
    });
  }

  addHead(
    ownerId: string,
    folderId: string,
    input: {
      headId?: string;
      label: string;
      shardIds: string[];
      makeMain?: boolean;
      nowMs?: number;
    },
  ): HydraHead {
    const headId = input.headId?.trim() || this.nextId('head');
    return this.store.addHead({
      folderId,
      ownerId,
      headId,
      label: input.label,
      shardIds: input.shardIds,
      makeMain: input.makeMain,
      nowMs: input.nowMs,
    });
  }

  reassignMainHead(
    ownerId: string,
    folderId: string,
    targetHeadId: string,
    allowStalePromotion = false,
    nowMs?: number,
  ): HydraHead {
    return this.store.reassignMainHead(folderId, ownerId, targetHeadId, allowStalePromotion, nowMs);
  }

  writeAsset(
    ownerId: string,
    folderId: string,
    asset: Omit<HydraAsset, 'updatedMs'> & { updatedMs?: number },
    nowMs?: number,
  ): HydraFolder {
    return this.store.writeAssetToMainHead(
      folderId,
      ownerId,
      {
        assetId: asset.assetId,
        logicalPath: asset.logicalPath,
        sizeBytes: asset.sizeBytes,
        contentChecksum: asset.contentChecksum,
        updatedMs: asset.updatedMs ?? nowMs ?? Date.now(),
      },
      nowMs,
    );
  }

  readFolderAssets(ownerId: string, folderId: string): MainHeadReadView {
    return this.store.readFromMainHead(folderId, ownerId);
  }

  planFolderSync(ownerId: string, folderId: string, trigger: SyncTrigger = 'on_demand'): SyncPlan {
    return planSync(this.store, folderId, ownerId, trigger);
  }

  syncFolder(
    ownerId: string,
    folderId: string,
    trigger: SyncTrigger = 'on_demand',
    nowMs?: number,
  ): SyncExecutionReport {
    return executeSync(this.store, this.adapter, folderId, ownerId, trigger, nowMs);
  }

  resumeHeadSync(ownerId: string, folderId: string, headId: string, nowMs?: number): HeadSyncOutcome {
    return resumeInterruptedSync(this.store, this.adapter, folderId, ownerId, headId, nowMs);
  }

  verifyHead(ownerId: string, folderId: string, headId: string, nowMs?: number): HeadIntegrityResult {
    return verifyHeadIntegrity(this.store, this.adapter, folderId, ownerId, headId, nowMs);
  }

  assessDiversification(ownerId: string, folderId: string): DiversificationAssessment {
    return assessFolderDiversification(this.store, folderId, ownerId);
  }

  listRecommendations(ownerId: string): HeadRecommendation[] {
    return this.advisor.listRecommendations(ownerId);
  }

  approveRecommendation(
    ownerId: string,
    recommendationId: string,
    input: { headId?: string; label: string; nowMs?: number },
  ): HydraHead {
    return this.advisor.approveRecommendation(this.store, {
      recommendationId,
      ownerId,
      newHeadId: input.headId?.trim() || this.nextId('head'),
      newHeadLabel: input.label,
      nowMs: input.nowMs,
    });
  }

  rejectRecommendation(ownerId: string, recommendationId: string, reason: string, nowMs?: number): void {
    this.advisor.rejectRecommendation(recommendationId, ownerId, reason, nowMs);
  }

  getTopologyOverview(ownerId: string): HydraTopologyOverview {
    const folders = this.store.listFolders(ownerId);
    const shards = this.store.listShards();
    const recommendations = this.advisor.listRecommendations(ownerId);

    let totalHeads = 0;
    let staleOrFailedHeads = 0;
    let diversificationWarnings = 0;

    const folderNodes: HydraFolderTopologyNode[] = folders.map((folder) => {
      const heads = this.store.listHeads(folder.folderId, ownerId);
      const diversification = assessFolderDiversification(this.store, folder.folderId, ownerId);
      const versionComparison = folder.mainHeadId
        ? compareHeadVersions(this.store, folder.folderId, ownerId)
        : null;
      const staleCount = this.store.listStaleOrFailedHeads(folder.folderId, ownerId).length;

      totalHeads += heads.length;
      staleOrFailedHeads += staleCount;
      diversificationWarnings += diversification.warnings.length;

      return {
        folder,
        heads,
        diversification,
        versionComparison,
        staleOrFailedHeadCount: staleCount,
      };
    });

    return {
      architecture: 'folder_head_shard',
      ownerId,
      folders: folderNodes,
      shards,
      recommendations,
      summary: {
        totalFolders: folderNodes.length,
        totalHeads,
        totalShards: shards.length,
        staleOrFailedHeads,
        diversificationWarnings,
        pendingRecommendations: recommendations.filter((r) => r.status === 'pending').length,
      },
    };
  }
}

export interface FolderHeadShardHttpResult {
  status: number;
  body: Record<string, unknown>;
}

const singletonService = new HydraFolderHeadShardService();

export function getDefaultHydraFolderHeadShardService(): HydraFolderHeadShardService {
  return singletonService;
}

function mapDomainErrorStatus(code: string): number {
  switch (code) {
    case 'OWNER_ACCESS_DENIED':
      return 403;
    case 'FOLDER_NOT_FOUND':
    case 'PARENT_FOLDER_NOT_FOUND':
    case 'HEAD_NOT_FOUND':
    case 'SHARD_NOT_FOUND':
    case 'RECOMMENDATION_NOT_FOUND':
      return 404;
    case 'DUPLICATE_FOLDER':
    case 'DUPLICATE_HEAD':
    case 'DUPLICATE_SHARD':
    case 'STALE_MAIN_HEAD_PROMOTION_BLOCKED':
    case 'RECOMMENDATION_ALREADY_RESOLVED':
    case 'NO_CHECKPOINT_TO_RESUME':
      return 409;
    default:
      return 400;
  }
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

/**
 * Handles canonical Folder -> Head -> Shard HTTP routes under `/api/hydra/*`.
 * Returns `null` when the pathname is not a Folder/Head/Shard route.
 */
export async function handleHydraFolderHeadShardRoute(
  request: Request,
  ownerId: string,
  service: HydraFolderHeadShardService = singletonService,
): Promise<FolderHeadShardHttpResult | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  try {
    if (path === '/api/hydra/topology' && method === 'GET') {
      return { status: 200, body: { ok: true, topology: service.getTopologyOverview(ownerId) } };
    }

    if (path === '/api/hydra/shards' && method === 'GET') {
      return { status: 200, body: { ok: true, shards: service.listShards() } };
    }

    if (path === '/api/hydra/shards/register' && method === 'POST') {
      const body = await readJsonBody(request);
      const result = service.registerShard(
        ownerId,
        {
          shardId: typeof body.shardId === 'string' ? body.shardId : undefined,
          providerFamily: String(body.providerFamily ?? ''),
          accountRef: String(body.accountRef ?? ''),
          namespaceRef: String(body.namespaceRef ?? ''),
          label: String(body.label ?? ''),
          storageClass: typeof body.storageClass === 'string' ? body.storageClass : 'standard',
          verifiedTotalBytes: typeof body.verifiedTotalBytes === 'number' ? body.verifiedTotalBytes : null,
          verifiedUsedBytes: typeof body.verifiedUsedBytes === 'number' ? body.verifiedUsedBytes : null,
        },
        { evaluateRecommendations: body.evaluateRecommendations !== false },
      );
      return { status: 201, body: { ok: true, ...result } };
    }

    if (path === '/api/hydra/folders' && method === 'GET') {
      const topology = service.getTopologyOverview(ownerId);
      return { status: 200, body: { ok: true, folders: topology.folders } };
    }

    if (path === '/api/hydra/folders/v2' && method === 'POST') {
      const body = await readJsonBody(request);
      const folder = service.createFolder(ownerId, {
        folderId: typeof body.folderId === 'string' ? body.folderId : undefined,
        name: String(body.name ?? ''),
        parentFolderId: typeof body.parentFolderId === 'string' ? body.parentFolderId : null,
        collectionKind: (typeof body.collectionKind === 'string'
          ? body.collectionKind
          : 'general_files') as FolderCollectionKind,
      });
      return { status: 201, body: { ok: true, folder } };
    }

    const headsMatch = /^\/api\/hydra\/folders\/([^/]+)\/heads$/.exec(path);
    if (headsMatch && method === 'POST') {
      const folderId = decodeURIComponent(headsMatch[1]!);
      const body = await readJsonBody(request);
      const head = service.addHead(ownerId, folderId, {
        headId: typeof body.headId === 'string' ? body.headId : undefined,
        label: String(body.label ?? ''),
        shardIds: Array.isArray(body.shardIds) ? body.shardIds.map(String) : [],
        makeMain: Boolean(body.makeMain),
      });
      return { status: 201, body: { ok: true, head } };
    }

    const mainHeadMatch = /^\/api\/hydra\/folders\/([^/]+)\/main-head$/.exec(path);
    if (mainHeadMatch && (method === 'PUT' || method === 'POST')) {
      const folderId = decodeURIComponent(mainHeadMatch[1]!);
      const body = await readJsonBody(request);
      const head = service.reassignMainHead(
        ownerId,
        folderId,
        String(body.headId ?? ''),
        Boolean(body.allowStalePromotion),
      );
      return { status: 200, body: { ok: true, mainHead: head } };
    }

    const assetsMatch = /^\/api\/hydra\/folders\/([^/]+)\/assets$/.exec(path);
    if (assetsMatch && method === 'GET') {
      const folderId = decodeURIComponent(assetsMatch[1]!);
      return { status: 200, body: { ok: true, view: service.readFolderAssets(ownerId, folderId) } };
    }
    if (assetsMatch && method === 'POST') {
      const folderId = decodeURIComponent(assetsMatch[1]!);
      const body = await readJsonBody(request);
      const folder = service.writeAsset(ownerId, folderId, {
        assetId: String(body.assetId ?? ''),
        logicalPath: String(body.logicalPath ?? ''),
        sizeBytes: Number(body.sizeBytes ?? 0),
        contentChecksum: String(body.contentChecksum ?? ''),
      });
      return { status: 201, body: { ok: true, folder } };
    }

    const syncMatch = /^\/api\/hydra\/folders\/([^/]+)\/sync$/.exec(path);
    if (syncMatch && method === 'POST') {
      const folderId = decodeURIComponent(syncMatch[1]!);
      const body = await readJsonBody(request);
      const trigger: SyncTrigger = body.trigger === 'scheduled' ? 'scheduled' : 'on_demand';
      const report = service.syncFolder(ownerId, folderId, trigger);
      return { status: 200, body: { ok: true, report } };
    }

    const resumeMatch = /^\/api\/hydra\/folders\/([^/]+)\/heads\/([^/]+)\/resume$/.exec(path);
    if (resumeMatch && method === 'POST') {
      const folderId = decodeURIComponent(resumeMatch[1]!);
      const headId = decodeURIComponent(resumeMatch[2]!);
      const outcome = service.resumeHeadSync(ownerId, folderId, headId);
      return { status: 200, body: { ok: true, outcome } };
    }

    const verifyMatch = /^\/api\/hydra\/folders\/([^/]+)\/heads\/([^/]+)\/verify$/.exec(path);
    if (verifyMatch && method === 'POST') {
      const folderId = decodeURIComponent(verifyMatch[1]!);
      const headId = decodeURIComponent(verifyMatch[2]!);
      const verification = service.verifyHead(ownerId, folderId, headId);
      return { status: 200, body: { ok: true, verification } };
    }

    const divMatch = /^\/api\/hydra\/folders\/([^/]+)\/diversification$/.exec(path);
    if (divMatch && method === 'GET') {
      const folderId = decodeURIComponent(divMatch[1]!);
      return { status: 200, body: { ok: true, assessment: service.assessDiversification(ownerId, folderId) } };
    }

    if (path === '/api/hydra/recommendations' && method === 'GET') {
      return { status: 200, body: { ok: true, recommendations: service.listRecommendations(ownerId) } };
    }

    const approveMatch = /^\/api\/hydra\/recommendations\/([^/]+)\/approve$/.exec(path);
    if (approveMatch && method === 'POST') {
      const recId = decodeURIComponent(approveMatch[1]!);
      const body = await readJsonBody(request);
      const head = service.approveRecommendation(ownerId, recId, {
        headId: typeof body.headId === 'string' ? body.headId : undefined,
        label: String(body.label ?? 'Approved Secondary Head'),
      });
      return { status: 201, body: { ok: true, head } };
    }

    const rejectMatch = /^\/api\/hydra\/recommendations\/([^/]+)\/reject$/.exec(path);
    if (rejectMatch && method === 'POST') {
      const recId = decodeURIComponent(rejectMatch[1]!);
      const body = await readJsonBody(request);
      service.rejectRecommendation(ownerId, recId, String(body.reason ?? 'Rejected by owner'));
      return { status: 200, body: { ok: true, rejected: true } };
    }

    return null;
  } catch (err) {
    if (err instanceof HydraDomainError) {
      return {
        status: mapDomainErrorStatus(err.code),
        body: { ok: false, code: err.code, error: err.message },
      };
    }
    return {
      status: 500,
      body: { ok: false, code: 'INTERNAL_ERROR', error: err instanceof Error ? err.message : 'Unexpected Hydra error' },
    };
  }
}
