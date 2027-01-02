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

export interface PersistedHydraShardInput {
  shardId?: string;
  shard_id?: string;
  provider?: string;
  providerFamily?: string;
  accountAlias?: string;
  account_alias?: string;
  providerAccountId?: string | null;
  provider_account_id?: string | null;
  targetNamespace?: string | null;
  target_namespace?: string | null;
  label?: string;
  storageClass?: string;
  verifiedTotalBytes?: number | null;
  verifiedUsedBytes?: number | null;
}

export interface PersistedHydraFolderInput {
  folderId?: string;
  folder_id?: string;
  logicalPath?: string;
  logical_path?: string;
  name?: string;
  parentFolderId?: string | null;
  parent_folder_id?: string | null;
  collectionKind?: FolderCollectionKind;
}

export interface PersistedHydraAssetInput {
  assetId?: string;
  asset_id?: string;
  logicalPath?: string;
  logical_path?: string;
  folderPath?: string | null;
  folder_path?: string | null;
  sizeBytes?: number;
  size_bytes?: number;
  sha256?: string;
  contentChecksum?: string;
  primaryShardId?: string | null;
  primary_shard_id?: string | null;
  mirrorShardIds?: string[];
  mirror_shard_ids?: string[];
  deletedAt?: string | null;
  deleted_at?: string | null;
  updatedAt?: string;
  updated_at?: string;
}

function normalizePersistedFolderPath(rawPath: string | null | undefined): string | null {
  const cleaned = String(rawPath || '').trim().replace(/\/+/g, '/').replace(/\/+$/, '');
  if (!cleaned || cleaned === '/') return null;
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

function deriveFolderPathFromAsset(asset: PersistedHydraAssetInput): string | null {
  const explicit = normalizePersistedFolderPath(asset.folderPath ?? asset.folder_path);
  if (explicit) return explicit;
  const logical = normalizePersistedFolderPath(asset.logicalPath ?? asset.logical_path);
  if (!logical) return null;
  const lastSlash = logical.lastIndexOf('/');
  if (lastSlash <= 0) return null;
  return logical.slice(0, lastSlash);
}

function deterministicDerivedFolderId(folderPath: string): string {
  const slug = folderPath
    .replace(/^\/+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, '-')
    .replace(/\//g, '__')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return `folder:${slug || 'root'}`;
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

  hydrateFromPersistedState(
    ownerId: string,
    state: {
      shards?: PersistedHydraShardInput[];
      folders?: PersistedHydraFolderInput[];
      assets?: PersistedHydraAssetInput[];
    },
    nowMs = Date.now(),
  ): { hydratedShards: number; hydratedFolders: number; hydratedAssets: number } {
    let hydratedShards = 0;
    let hydratedFolders = 0;
    let hydratedAssets = 0;

    const existingShardIds = new Set(this.store.listShards().map((s) => s.shardId));
    for (const raw of state.shards || []) {
      const shardId = String(raw.shardId ?? raw.shard_id ?? '').trim();
      if (!shardId || existingShardIds.has(shardId)) continue;
      const providerFamily = String(raw.providerFamily ?? raw.provider ?? 'generic').trim() || 'generic';
      const accountRef =
        String(raw.accountAlias ?? raw.account_alias ?? raw.providerAccountId ?? raw.provider_account_id ?? shardId).trim() ||
        shardId;
      const namespaceRef =
        String(raw.targetNamespace ?? raw.target_namespace ?? accountRef).trim() || accountRef;
      const label = String(raw.label ?? namespaceRef ?? shardId).trim() || shardId;
      this.store.registerShard({
        shardId,
        providerFamily,
        accountRef,
        namespaceRef,
        label,
        storageClass: raw.storageClass || 'standard',
        verifiedTotalBytes: typeof raw.verifiedTotalBytes === 'number' ? raw.verifiedTotalBytes : null,
        verifiedUsedBytes: typeof raw.verifiedUsedBytes === 'number' ? raw.verifiedUsedBytes : null,
      });
      existingShardIds.add(shardId);
      hydratedShards += 1;
    }

    const allShards = this.store.listShards();
    const existingFolders = this.store.listFolders(ownerId);
    const existingFolderIds = new Set(existingFolders.map((f) => f.folderId));
    const existingFolderByName = new Map(existingFolders.map((f) => [f.name, f.folderId]));

    for (const raw of state.folders || []) {
      const name = normalizePersistedFolderPath(raw.logicalPath ?? raw.logical_path ?? raw.name) || String(raw.name || '').trim();
      if (!name) continue;
      const folderId = String(raw.folderId ?? raw.folder_id ?? '').trim() || deterministicDerivedFolderId(name);
      if (existingFolderIds.has(folderId) || existingFolderByName.has(name)) continue;
      const collectionKind: FolderCollectionKind =
        raw.collectionKind ?? (name.startsWith('/git/') || name.startsWith('/remotes/') ? 'code_repos' : 'general_files');
      this.store.createFolder({
        folderId,
        ownerId,
        name,
        parentFolderId: raw.parentFolderId ?? raw.parent_folder_id ?? null,
        collectionKind,
        nowMs,
      });
      existingFolderIds.add(folderId);
      existingFolderByName.set(name, folderId);
      hydratedFolders += 1;
    }

    const assetsByFolder = new Map<string, PersistedHydraAssetInput[]>();
    for (const asset of state.assets || []) {
      if (asset.deletedAt || asset.deleted_at) continue;
      const folderPath = deriveFolderPathFromAsset(asset);
      if (!folderPath) continue;
      if (folderPath === '/_hydra_intra_backup' || folderPath.startsWith('/_hydra_intra_backup/')) continue;
      const list = assetsByFolder.get(folderPath) || [];
      list.push(asset);
      assetsByFolder.set(folderPath, list);
    }

    const sortedFolderPaths = [...assetsByFolder.keys()].sort((a, b) => a.localeCompare(b));
    for (const folderPath of sortedFolderPaths) {
      const folderAssets = assetsByFolder.get(folderPath) || [];
      const folderId = existingFolderByName.get(folderPath) || deterministicDerivedFolderId(folderPath);
      if (!existingFolderIds.has(folderId)) {
        const collectionKind: FolderCollectionKind =
          folderPath.startsWith('/git/') || folderPath.startsWith('/remotes/') ? 'code_repos' : 'general_files';
        this.store.createFolder({
          folderId,
          ownerId,
          name: folderPath,
          parentFolderId: null,
          collectionKind,
          nowMs,
        });
        existingFolderIds.add(folderId);
        existingFolderByName.set(folderPath, folderId);
        hydratedFolders += 1;
      }

      const existingHeads = this.store.listHeads(folderId, ownerId);
      if (existingHeads.length === 0 && allShards.length > 0) {
        const primaryShardIds = new Set<string>();
        const mirrorShardIds = new Set<string>();
        for (const a of folderAssets) {
          const pid = String(a.primaryShardId ?? a.primary_shard_id ?? '').trim();
          if (pid && existingShardIds.has(pid)) primaryShardIds.add(pid);
          for (const mid of a.mirrorShardIds ?? a.mirror_shard_ids ?? []) {
            const cleanedMid = String(mid || '').trim();
            if (cleanedMid && existingShardIds.has(cleanedMid) && !primaryShardIds.has(cleanedMid)) {
              mirrorShardIds.add(cleanedMid);
            }
          }
        }
        if (primaryShardIds.size === 0) {
          const tail = folderPath.split('/').filter(Boolean).pop()?.toLowerCase() || '';
          const matched = allShards.find(
            (s) => s.accountRef.toLowerCase() === tail || s.namespaceRef.toLowerCase() === tail,
          );
          if (matched) primaryShardIds.add(matched.shardId);
        }
        const resolvedPrimary = primaryShardIds.size > 0 ? [...primaryShardIds] : [allShards[0]!.shardId];
        this.store.addHead({
          folderId,
          ownerId,
          headId: `head:main:${folderId}`,
          label: 'Primary Head',
          shardIds: resolvedPrimary,
          makeMain: true,
          nowMs,
        });
        if (mirrorShardIds.size > 0) {
          this.store.addHead({
            folderId,
            ownerId,
            headId: `head:mirror:${folderId}`,
            label: 'Replica Head',
            shardIds: [...mirrorShardIds],
            makeMain: false,
            nowMs,
          });
        }
      }

      const headsNow = this.store.listHeads(folderId, ownerId);
      if (headsNow.length > 0) {
        let existingAssetIds = new Set<string>();
        try {
          existingAssetIds = new Set(this.store.readFromMainHead(folderId, ownerId).assets.map((a) => a.assetId));
        } catch {
          existingAssetIds = new Set();
        }
        for (const a of folderAssets) {
          const assetId = String(a.assetId ?? a.asset_id ?? '').trim();
          const logicalPath = String(a.logicalPath ?? a.logical_path ?? '').trim();
          if (!assetId || !logicalPath || existingAssetIds.has(assetId)) continue;
          const updatedRaw = a.updatedAt ?? a.updated_at;
          const updatedMs = updatedRaw ? Date.parse(updatedRaw) || nowMs : nowMs;
          this.store.writeAssetToMainHead(
            folderId,
            ownerId,
            {
              assetId,
              logicalPath,
              sizeBytes: Number(a.sizeBytes ?? a.size_bytes ?? 0) || 0,
              contentChecksum: String(a.contentChecksum ?? a.sha256 ?? '').trim() || 'unverified',
              updatedMs,
            },
            nowMs,
          );
          existingAssetIds.add(assetId);
          hydratedAssets += 1;
        }
      }
    }

    return { hydratedShards, hydratedFolders, hydratedAssets };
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

export interface FolderHeadShardRouteOptions {
  hydrate?: () => Promise<void>;
}

/**
 * Handles canonical Folder -> Head -> Shard HTTP routes under `/api/hydra/*`.
 * Returns `null` when the pathname is not a Folder/Head/Shard route.
 */
export async function handleHydraFolderHeadShardRoute(
  request: Request,
  ownerId: string,
  service: HydraFolderHeadShardService = singletonService,
  options?: FolderHeadShardRouteOptions,
): Promise<FolderHeadShardHttpResult | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  try {
    if (path === '/api/hydra/topology' && method === 'GET') {
      if (options?.hydrate) await options.hydrate();
      return { status: 200, body: { ok: true, topology: service.getTopologyOverview(ownerId) } };
    }

    if (path === '/api/hydra/shards' && method === 'GET') {
      if (options?.hydrate) await options.hydrate();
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
      if (options?.hydrate) await options.hydrate();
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
      if (options?.hydrate) await options.hydrate();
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
