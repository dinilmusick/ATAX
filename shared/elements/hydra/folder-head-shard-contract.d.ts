/**
 * ATAX Hydra Integration Contract — Folder -> Head -> Shard Architecture.
 *
 * Mirrors `@kloks/hydra` (dinilmusick/Kloks PR #236) and `KloksBLOOD` (PR #1)
 * with identical domain semantics and deterministic `fnv1a64:` manifest checksums.
 *
 * - Folder: logical collection of assets.
 * - Head: complete, independently maintained representation of a Folder backed by 1+ Shards.
 * - Shard: underlying storage resource, non-secret Vault account alias, and namespace.
 * - Main Head: authoritative source for normal reads and writes (strictly 1 when Heads exist).
 * - Synchronization: strictly MAIN HEAD -> SECONDARY HEADS with checkpoint recovery.
 * - Diversification: warns on same provider family (even across different accounts);
 *   emits pending recommendations on new providers without auto-creating Heads.
 */

/**
 * Canonical Hydra storage domain model: Folder -> Head -> Shard.
 *
 * Parity partner: KloksBLOOD (`kloks_blood.hydra`).
 * - Folder: logical collection of assets (repositories, photography, documents, projects, general files).
 * - Head: independently stored, complete representation of a Folder backed by 1+ Shards.
 * - Shard: underlying storage resource, provider account alias, or storage namespace (provider-agnostic).
 * - Main Head: authoritative source for all normal reads and writes; exactly one Main Head whenever
 *   at least one Head is configured on a Folder.
 * - Synchronization flows strictly MAIN HEAD -> SECONDARY HEADS.
 * - Zero ATAX-specific dependencies; zero hardcoded provider names in the domain model.
 */
export type HydraErrorCode = 'EMPTY_ID' | 'EMPTY_NAME' | 'EMPTY_PROVIDER_FAMILY' | 'EMPTY_ACCOUNT_REF' | 'FOLDER_NOT_FOUND' | 'DUPLICATE_FOLDER' | 'PARENT_FOLDER_NOT_FOUND' | 'HEAD_NOT_FOUND' | 'DUPLICATE_HEAD' | 'HEAD_REQUIRES_AT_LEAST_ONE_SHARD' | 'DUPLICATE_SHARD_IN_HEAD' | 'SHARD_NOT_FOUND' | 'DUPLICATE_SHARD' | 'NO_MAIN_HEAD_CONFIGURED' | 'HEAD_DOES_NOT_BELONG_TO_FOLDER' | 'STALE_MAIN_HEAD_PROMOTION_BLOCKED' | 'FORBIDDEN_CREDENTIALS' | 'OWNER_ACCESS_DENIED' | 'ADAPTER_OPERATION_FAILED' | 'SYNC_INTERRUPTED' | 'CHECKSUM_MISMATCH' | 'RECOMMENDATION_NOT_FOUND' | 'RECOMMENDATION_ALREADY_RESOLVED' | 'NO_CHECKPOINT_TO_RESUME' | 'INVALID_VERSION';
export declare class HydraDomainError extends Error {
    readonly code: HydraErrorCode;
    constructor(code: HydraErrorCode, message?: string);
}
export type FolderCollectionKind = 'git_repository' | 'photography' | 'documents' | 'software_project' | 'general_files' | `custom:${string}`;
export type HeadRole = 'main' | 'secondary';
export type HeadSyncState = 'synced' | 'pending' | 'syncing' | 'stale' | 'failed' | 'interrupted';
export type SyncTrigger = 'on_demand' | 'scheduled';
export interface HydraShard {
    shardId: string;
    providerFamily: string;
    accountRef: string;
    namespaceRef: string;
    label: string;
    storageClass: string;
    verifiedTotalBytes: number | null;
    verifiedUsedBytes: number | null;
}
export interface HydraAsset {
    assetId: string;
    logicalPath: string;
    sizeBytes: number;
    contentChecksum: string;
    updatedMs: number;
}
export interface SyncCheckpoint {
    folderId: string;
    sourceHeadId: string;
    targetHeadId: string;
    targetVersion: number;
    transferredAssetCount: number;
    totalAssetCount: number;
    lastAssetId: string | null;
    interruptedAtMs: number;
}
export interface HydraHead {
    headId: string;
    folderId: string;
    label: string;
    role: HeadRole;
    shardIds: string[];
    syncState: HeadSyncState;
    version: number;
    checksum: string | null;
    lastSyncedMs: number | null;
    lastVerifiedMs: number | null;
    lastError: string | null;
    checkpoint: SyncCheckpoint | null;
}
export interface AddHeadInput {
    folderId: string;
    ownerId: string;
    headId: string;
    label: string;
    shardIds: string[];
    makeMain?: boolean;
    nowMs?: number;
}
export interface CreateFolderInput {
    folderId: string;
    ownerId: string;
    name: string;
    parentFolderId?: string | null;
    collectionKind?: FolderCollectionKind;
    nowMs?: number;
}
export interface HydraFolder {
    folderId: string;
    ownerId: string;
    name: string;
    parentFolderId: string | null;
    collectionKind: FolderCollectionKind;
    mainHeadId: string | null;
    version: number;
    checksum: string | null;
    createdMs: number;
    updatedMs: number;
}
export interface MainHeadReadView {
    folderId: string;
    mainHeadId: string;
    version: number;
    checksum: string | null;
    assets: HydraAsset[];
}
export interface HeadSyncRecordPatch {
    syncState: HeadSyncState;
    version: number;
    checksum: string | null;
    lastSyncedMs?: number | null;
    lastVerifiedMs?: number | null;
    lastError: string | null;
    checkpoint: SyncCheckpoint | null;
}
export declare function normalizeProviderFamily(raw: string): string;
export declare function containsForbiddenSecretPattern(raw: string): boolean;
/**
 * Deterministic 64-bit FNV-1a manifest checksum with byte-for-byte parity
 * against KloksBLOOD `kloks_blood.hydra.compute_manifest_checksum`.
 */
export declare function computeManifestChecksum(assets: readonly HydraAsset[]): string;
export declare class HydraStore {
    private readonly shards;
    private readonly folders;
    private readonly heads;
    private readonly folderAssets;
    registerShard(shard: HydraShard): HydraShard;
    getShard(shardId: string): HydraShard;
    listShards(): HydraShard[];
    createFolder(input: CreateFolderInput): HydraFolder;
    getFolder(folderId: string, ownerId: string): HydraFolder;
    listFolders(ownerId: string): HydraFolder[];
    addHead(input: AddHeadInput): HydraHead;
    reassignMainHead(folderId: string, ownerId: string, targetHeadId: string, allowStalePromotion?: boolean, nowMs?: number): HydraHead;
    getMainHead(folderId: string, ownerId: string): HydraHead;
    listHeads(folderId: string, ownerId: string): HydraHead[];
    listStaleOrFailedHeads(folderId: string, ownerId: string): HydraHead[];
    writeAssetToMainHead(folderId: string, ownerId: string, asset: HydraAsset, nowMs?: number): HydraFolder;
    readFromMainHead(folderId: string, ownerId: string): MainHeadReadView;
    updateHeadSyncRecord(headId: string, patch: HeadSyncRecordPatch): void;
    private cloneHead;
}

export type AdapterFaultCode = 'TRANSIENT_FAILURE' | 'INTERRUPTED_TRANSFER' | 'INTEGRITY_CORRUPTION' | 'NOT_FOUND' | 'UNAUTHORIZED';
export declare class AdapterFaultError extends Error {
    readonly code: AdapterFaultCode;
    constructor(code: AdapterFaultCode, message?: string);
}
export interface HeadSnapshot {
    headId: string;
    version: number;
    checksum: string;
    assets: HydraAsset[];
}
export interface TransferBatchResult {
    transferredCount: number;
    totalCount: number;
    completed: boolean;
    lastAssetId: string | null;
    writtenChecksum: string | null;
    errorMessage: string | null;
}
/**
 * Provider-agnostic Storage Adapter interface for Hydra Heads & Shards.
 * Concrete provider implementations live behind this boundary.
 */
export interface HeadStorageAdapter {
    readonly adapterName: string;
    writeHeadSnapshot(headId: string, shardIds: readonly string[], snapshot: HeadSnapshot): void;
    readHeadSnapshot(headId: string): HeadSnapshot;
    syncHeadFromSnapshot(targetHeadId: string, targetShardIds: readonly string[], sourceSnapshot: HeadSnapshot, resumeFromIndex: number): TransferBatchResult;
    readHeadChecksum(headId: string): string | null;
}
export declare class MemoryHeadStorageAdapter implements HeadStorageAdapter {
    readonly adapterName: string;
    private readonly replicas;
    private readonly failOnceRules;
    private readonly interruptRules;
    constructor(name?: string);
    injectFailNextSync(headId: string, reason: string): void;
    injectInterruptAfter(headId: string, stopAfterCount: number): void;
    corruptStoredChecksum(headId: string, corruptedChecksum: string): boolean;
    writeHeadSnapshot(headId: string, shardIds: readonly string[], snapshot: HeadSnapshot): void;
    readHeadSnapshot(headId: string): HeadSnapshot;
    syncHeadFromSnapshot(targetHeadId: string, targetShardIds: readonly string[], sourceSnapshot: HeadSnapshot, resumeFromIndex: number): TransferBatchResult;
    readHeadChecksum(headId: string): string | null;
}

export interface HeadVersionComparison {
    headId: string;
    role: HeadRole;
    headVersion: number;
    mainVersion: number;
    versionLag: number;
    checksumMatchesMain: boolean;
    syncState: HeadSyncState;
    isStale: boolean;
    isFailed: boolean;
}
export interface FolderVersionComparison {
    folderId: string;
    mainHeadId: string;
    mainVersion: number;
    mainChecksum: string | null;
    heads: HeadVersionComparison[];
}
export interface HeadIntegrityResult {
    headId: string;
    expectedChecksum: string | null;
    actualChecksum: string | null;
    verified: boolean;
    detail: string;
}
export declare function compareHeadVersions(store: HydraStore, folderId: string, ownerId: string): FolderVersionComparison;
export declare function verifyHeadIntegrity(store: HydraStore, adapter: HeadStorageAdapter, folderId: string, ownerId: string, headId: string, nowMs?: number): HeadIntegrityResult;
export type SyncActionKind = 'full_sync' | 'resume_checkpoint' | 'already_synced';
export interface SyncStep {
    sourceHeadId: string;
    targetHeadId: string;
    sourceVersion: number;
    targetVersion: number;
    resumeFromIndex: number;
    action: SyncActionKind;
}
export interface SyncPlan {
    folderId: string;
    mainHeadId: string;
    mainVersion: number;
    trigger: SyncTrigger;
    steps: SyncStep[];
}
export interface HeadSyncOutcome {
    headId: string;
    syncState: HeadSyncState;
    syncedVersion: number;
    checksum: string | null;
    transferredAssets: number;
    resumedFromCheckpoint: boolean;
    errorMessage: string | null;
}
export interface SyncExecutionReport {
    folderId: string;
    mainHeadId: string;
    trigger: SyncTrigger;
    targetVersion: number;
    outcomes: HeadSyncOutcome[];
    allSucceeded: boolean;
}
export declare function planSync(store: HydraStore, folderId: string, ownerId: string, trigger: SyncTrigger): SyncPlan;
export declare function executeSync(store: HydraStore, adapter: HeadStorageAdapter, folderId: string, ownerId: string, trigger: SyncTrigger, nowMs?: number): SyncExecutionReport;
export declare function resumeInterruptedSync(store: HydraStore, adapter: HeadStorageAdapter, folderId: string, ownerId: string, targetHeadId: string, nowMs?: number): HeadSyncOutcome;
export type DiversificationWarningKind = 'single_head_no_redundancy' | 'same_provider_family_across_heads' | 'same_provider_family_different_accounts';
export interface DiversificationWarning {
    kind: DiversificationWarningKind;
    providerFamily: string;
    affectedHeadIds: string[];
    message: string;
}
export interface DiversificationAssessment {
    folderId: string;
    totalHeads: number;
    distinctProviderFamilies: string[];
    isDiversified: boolean;
    warnings: DiversificationWarning[];
}
export type RecommendationStatus = 'pending' | 'approved' | 'rejected';
export interface HeadRecommendation {
    recommendationId: string;
    folderId: string;
    ownerId: string;
    recommendedShardId: string;
    providerFamily: string;
    reason: string;
    status: RecommendationStatus;
    createdMs: number;
    resolvedMs: number | null;
    createdHeadId: string | null;
    rejectionReason: string | null;
}
export interface ApproveRecommendationInput {
    recommendationId: string;
    ownerId: string;
    newHeadId: string;
    newHeadLabel: string;
    nowMs?: number;
}
export declare function assessFolderDiversification(store: HydraStore, folderId: string, ownerId: string): DiversificationAssessment;
export declare class DiversificationAdvisor {
    private readonly recommendations;
    private nextSeq;
    listRecommendations(ownerId: string): HeadRecommendation[];
    /**
     * Evaluates a newly available Shard provider and emits Pending recommendations for Folders
     * that would benefit from another Head. NEVER creates a Head or copies data automatically.
     */
    evaluateNewProvider(store: HydraStore, ownerId: string, newShardId: string, nowMs?: number): HeadRecommendation[];
    approveRecommendation(store: HydraStore, input: ApproveRecommendationInput): HydraHead;
    rejectRecommendation(recommendationId: string, ownerId: string, reason: string, nowMs?: number): void;
}

/**
 * DEPRECATED TEMPORARY COMPATIBILITY ADAPTER
 *
 * Removal boundary: `@ultrst-armada/kloks` 4.0.0 (`HYDRIVE_COMPAT_REMOVAL_VERSION = '4.0.0'`).
 *
 * Legacy drive/mirror concepts (Hydrive, Primary/Mirror Drive, Third Mirror, equal-capacity
 * mirror matching, mirror capacity parity, fixed mirror counts, mandatory two-drive
 * provider-family blocking) have been removed. This adapter delegates directly to
 * `HydraStore` (Folder -> Head -> Shard) without reproducing obsolete invariants.
 */
export declare const HYDRIVE_COMPAT_REMOVAL_VERSION = "4.0.0";
export declare class HydriveCompatAdapter {
    readonly store: HydraStore;
    constructor(store?: HydraStore);
    registerShard(shard: HydraShard): HydraShard;
    createFolder(input: CreateFolderInput): HydraFolder;
    attachHead(input: AddHeadInput): HydraHead;
}
