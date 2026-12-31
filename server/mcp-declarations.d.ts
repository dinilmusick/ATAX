declare module '*.mjs' {
  const value: any;
  export default value;
  export const createHandler: (fetcher?: any, configLoader?: any) => (req: Request, bootstrapEnv?: Record<string, string | undefined>, ctx?: unknown) => Promise<Response>;
  export const TOOLS: any;
  export const byName: any;
  export const getBrainState: () => any;
  export const getBrainStateRef: () => any;
  export const configuredInferenceAccounts: any;
  export const isOwnerPrincipal: any;
  export const AI_PROVIDER_ENDPOINTS: any;
  export const INFERENCE_PROVIDER_IDS: any;
  export const executeWeightedInference: any;
  export const loadMcpRuntimeConfig: any;
  export const setBrainState: (incoming: any) => any;
  export const resetBrainState: (target?: string, scopeKey?: string) => any;
  export const hasMeaningfulBrainState: (candidate?: any) => boolean;
  export const replaceBrainStateFromRemote: (remoteState: any, options?: { returnClone?: boolean }) => any;
  export const hydrateWorkflowFromRemote: (row: any) => any;
  export const getCapabilityOverlayState: () => any;
  export const mergeCapabilitiesWithStore: (baseCapabilities: any[]) => any[];
  export const createCapabilityInStore: (payload: any, baseCapabilities?: any[]) => any;
  export const updateCapabilityInStore: (idOrSlug: string, payload: any, baseCapabilities?: any[]) => any;
  export const deleteCapabilityFromStore: (idOrSlug: string) => any;
  export const DEFAULT_NODE_BODY_COLORS: Record<string, string>;
  export const loadMcpRuntimeConfig: (env?: Record<string, string | undefined>) => any;
  export const listWorkflows: () => any[];
  export const getWorkflowGraph: (workflowId: string) => any;
  export const createWorkflow: (payload: any) => any;
  export const updateWorkflow: (workflowId: string, payload: any) => any;
  export const deleteWorkflow: (workflowId: string) => any;
  export const addWorkflowCapabilityNode: (item: any) => any;
  export const deleteWorkflowCapabilityNode: (id: string) => any;
  export const addWorkflowAspectNode: (item: any) => any;
  export const deleteWorkflowAspectNode: (id: string) => any;
  export const addWorkflowSubWorkflowNode: (item: any) => any;
  export const deleteWorkflowSubWorkflowNode: (id: string) => any;
  export const NodeOrchestrator: any;
  export const createNodeOrchestrator: any;
  export const buildNodeTree: any;
  export const listBrains: () => any[];
  export const getBrain: (id: string) => any;
  export const createBrain: (payload?: any) => any;
  export const updateBrain: (id: string, patch?: any) => any;
  export const deleteBrain: (id: string) => boolean;
  export const resolveBrainScopeKey: (brainId?: string) => string;
  export const ensureNodeAnimationSeed: (nodeId: string, options?: any) => number;
  export const ensureNodeAnimationSeeds: (nodeIds?: string[]) => Record<string, number>;
  export const isSemanticFabricScope: (scopeKey?: string) => boolean;
  export const addStickyNote: (item: any) => any;
  export const deleteStickyNote: (id: string) => boolean;
  export const addCustomDomainNode: (item: any) => any;
  export const deleteCustomDomainNode: (id: string) => boolean;
  export const computeScopeFabricAndGhostWires: (scopeKey: string, externalNodes?: any[], options?: any) => any;
  export const getBrainDefinition: (idOrScopeKey: string) => any;
  export const listWorkingBrains: () => any[];
  export const createWorkingBrain: (input?: any) => any;
  export const updateWorkingBrain: (idOrName: string, updates?: any) => any;
  export const selectWorkingBrain: (idOrName: string) => any;
  export const getWorkingBrain: (workingBrainId?: string | null) => any;
  export const mountBrainIntoWorking: (input: any) => any;
  export const unmountBrainFromWorking: (brainId: string, workingBrainId?: string | null) => any;
  export const ejectWorkingBrain: (options?: any) => any;
  export const promoteWorkingBrainToLongTerm: (input?: any) => any;
  export const listWorkingBrainHistory: () => any[];
  export const restoreWorkingBrainFromHistory: (historyId: string, workingBrainId?: string | null) => any;
  export const upsertWorkingBrainMask: (input: any) => any;
  export const deleteWorkingBrainMask: (maskId: string, workingBrainId?: string | null) => any;
  export const getAutoConnectProximity: () => boolean;
  export const setAutoConnectProximity: (enabled: boolean) => { success: boolean; autoConnectProximity: boolean };
  export const listBrokenProximityEdges: (scopeKey?: string) => Array<{
    id: string;
    scopeKey: string;
    source: string;
    target: string;
    kind: 'sticky_note' | 'capability';
    reason?: string;
    brokenBy?: 'ui' | 'mcp';
    brokenAt: string;
  }>;
  export const breakProximityEdge: (input?: any) => any;
  export const restoreProximityEdge: (input?: any) => any;
  export const deleteCustomEdge: (id: string) => { success: boolean; id: string; deleted: boolean; suppressedProximity: boolean };
  export const addCustomEdge: (edge: any) => any;
  export const makeSemanticCapabilityNodeId: (slugOrId: string) => string;
  export const buildAmbientCapabilityFabricNodes: (baseCapabilities?: any[]) => any[];
  export const reconcileScopeSemanticSpace: (scopeKey: string, options?: any) => any;
  export const getWorkingBrainViewport: (options?: any) => any;
  export const jumpWorkingBrainViewport: (input?: any, options?: any) => any;
  export const resolveParentGoalContext: (goalId: string, options?: any) => any;
  export const setWorkingBrainAutoMountMode: (mode: string, workingBrainId?: string | null) => any;
  export const routeWorkingBrainMounts: (signal?: any, options?: any) => any;
  export const consolidateWorkingBrainToLongTerm: (targetBrainId?: string, options?: any) => any;
  export const computeProximityAutoEdgesInFabric: (nodes: any[], options?: any) => any[];
  export const buildCortexContextPush: (toolName: string, args?: any, cortexState?: any) => any;
  export const getAtaxGitHubAccount: () => any;
  export const setAtaxGitHubAccount: (input?: any) => any;
  export const getAtaxCapabilitiesBackupPlan: (options?: any) => any;
  export const saveTaskAsCapabilityWorkflow: (taskId: string, options?: any) => any;
  export const convertVisionToSystemInStore: (visionId: string, options?: any) => any;
  export const addAttachedCapability: (item: any) => any;
  export const addScriptNode: (item: any) => any;
  export const addTaskStep: (item: any) => any;
  export const parseStructuredDecompositionContract: (rawResponse: any, parentType: string) => any;
  export const buildHandoffReceiptEnvelope: (params?: any) => any;
  export const clampInt: (value: unknown, min: number, max: number, fallback: number) => number;
  export const validateDecompositionFlow: (parentType: string, flow: any) => any;
  export const rankIntelligenceCandidates: (requirement: any, candidates?: any[], now?: number) => any[];
  export const resolveEffectiveSocketRequirement: (socket: any, socketsByKey?: Map<string, any>) => any;
  export const claimWorkSocketAtomically: (options?: any) => Promise<any>;
  export const commitWorkSocketOutcome: (options?: any) => Promise<any>;
  export const openControlPlaneLedger: (env?: any, fetcher?: any) => Promise<any>;
  export const listAvailableModelsForSocket: (args?: any, context?: any) => Promise<any>;
  export const buildDelegationGuidance: (input?: any) => any;
  export const buildGeneralHierarchyGuidance: () => any;
  export const formatDelegationGuidancePrompt: (guidance: any) => string;
  export const createRunBudgetTracker: (input?: any) => any;
  export const buildContinuityHandoffEnvelope: (input?: any) => any;
  export const normalizeContextBudget: (input?: any) => any;
  export const normalizeJournalEntry: (input?: any) => any;
  export const createAgentWorkContinuityService: (adapters?: any) => any;
  export const filterVerifiedReadyModels: (...args: any[]) => any;
  export const loadNotWorkingInferenceAccounts: (...args: any[]) => Promise<any>;
  export const extractModelReadiness: (...args: any[]) => any;
  export const runModelReadinessTest: (...args: any[]) => Promise<any>;
  export const createSupabaseContinuityAdapters: () => any;
  export const defaultWorkflowPersistenceStore: any;

  // Storage Volume & Hydra / Hydrive contract exports
  export type HydraCategory = 'git' | 'bucket' | 'database' | 'physical';
  export type HydraDriveOperation = 'overview' | 'read' | 'write' | 'list' | 'delete' | 'restore' | 'sync';
  export type HydraLayoutRole = 'primary' | 'mirror';
  export type HydraSyncScheduleMode = 'manual' | 'daily' | 'three_times_daily' | 'custom';
  export type HydraHealthStatus = 'healthy' | 'degraded' | 'offline' | 'error' | 'unknown';
  export type HydraCapacityStatus = 'verified' | 'unknown' | 'stale' | 'error';
  export type HydraSensitivity = 'standard' | 'private_local_only';

  export interface HydraProviderMeta {
    provider: string;
    family: string;
    category: HydraCategory;
    label: string;
    supportsChecksum: boolean;
    requiresAccountAlias: boolean;
    requiresWorkerId: boolean;
  }

  export interface HydraShardRecord {
    shardId: string;
    driveId: string;
    layoutId: string;
    ownerSubject: string;
    role: HydraLayoutRole;
    category: HydraCategory;
    provider: string;
    providerFamily: string;
    accountAlias: string | null;
    providerAccountId: string | null;
    credentialRef: string | null;
    workerId: string | null;
    targetNamespace: string;
    basePath: string;
    enabled: boolean;
    writable: boolean;
    healthStatus: HydraHealthStatus;
    quotaTotalBytes: number | null;
    quotaUsedBytes: number | null;
    quotaAvailableBytes: number | null;
    capacityStatus: HydraCapacityStatus;
    capacityMeasuredAt: string | null;
    priority: number;
    metadata: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
  }

  export interface HydraIndependenceViolation {
    code: 'PROVIDER_FAMILY_OVERLAP' | 'PHYSICAL_WORKER_OVERLAP';
    providerFamily?: string;
    workerId?: string;
    primaryShardIds: string[];
    mirrorShardIds: string[];
    message: string;
  }

  export interface HydraIndependenceReport {
    independent: boolean;
    primaryProviderFamilies: string[];
    mirrorProviderFamilies: string[];
    primaryWorkerIds: string[];
    mirrorWorkerIds: string[];
    overlappingProviders: string[];
    overlappingWorkers: string[];
    violations: HydraIndependenceViolation[];
  }

  export interface HydraCapacityWarning {
    code: string;
    severity: 'warning' | 'error';
    category?: HydraCategory;
    limitingSide?: HydraLayoutRole;
    imbalanceRatio?: number;
    message: string;
  }

  export interface HydraCapacitySummary {
    parityStatus: 'verified' | 'mismatch' | 'unknown' | 'unconfigured';
    aggregateVerified: boolean;
    usableTotalBytes: number | null;
    usableAvailableBytes: number | null;
    imbalanceRatio: number | null;
    primary: any;
    mirror: any;
    categoryParity: Record<HydraCategory, any>;
    missingCategories: Array<{ category: HydraCategory; missingOn: HydraLayoutRole }>;
    warnings: HydraCapacityWarning[];
  }

  export interface HydraAssetClassification {
    category: HydraCategory;
    sensitivity: HydraSensitivity;
    cloudAllowed: boolean;
    reason: string;
  }

  export interface HydraBackendKeyMapping {
    category: HydraCategory;
    namespace?: string;
    workerId?: string;
    rootDir?: string;
    objectKey: string;
    resolvedAbsolutePath?: string;
    displayUri: string;
  }

  export const normalizeVolumePath: (rawPath: unknown, options?: { allowEmpty?: boolean }) => string;
  export const hasForbiddenVolumeCredentials: (value: unknown) => boolean;
  export const HYDRA_CATEGORIES: readonly HydraCategory[];
  export const HYDRA_DRIVE_NODE_KIND: 'hydra_drive';
  export const HYDRA_DRIVE_OPERATIONS: readonly HydraDriveOperation[];
  export const validateHydraDriveNode: (node: unknown) => { valid: boolean; errors: string[] };
  export const mapVaultProviderToHydraProviders: (vaultProviderId: unknown) => HydraProviderMeta[];
  export const HYDRA_LAYOUT_ROLES: readonly HydraLayoutRole[];
  export const HYDRA_SYNC_SCHEDULE_MODES: readonly HydraSyncScheduleMode[];
  export const HYDRA_DEFAULT_GIT_SIZE_LIMIT_BYTES: number;
  export const HYDRA_DEFAULT_CAPACITY_IMBALANCE_THRESHOLD: number;
  export const HYDRA_PROVIDER_CATALOG: Record<string, HydraProviderMeta>;
  export const normalizeHydraProvider: (rawProvider: unknown, categoryHint?: HydraCategory | null) => string;
  export const resolveProviderFamily: (rawProvider: unknown) => string;
  export const getHydraProviderMeta: (rawProvider: unknown) => HydraProviderMeta | null;
  export const hasForbiddenHydraCredentials: (value: unknown) => boolean;
  export const assertNoHydraCredentials: (value: unknown, contextLabel?: string) => void;
  export const validateHydraShardInput: (shard: unknown) => { valid: boolean; errors: string[] };
  export const validateProviderIndependence: (
    primaryShards?: Partial<HydraShardRecord>[],
    mirrorShards?: Partial<HydraShardRecord>[]
  ) => HydraIndependenceReport;
  export const computeHydraCapacitySummary: (
    primaryShards?: Partial<HydraShardRecord>[],
    mirrorShards?: Partial<HydraShardRecord>[],
    options?: { imbalanceThreshold?: number }
  ) => HydraCapacitySummary;
  export const classifyHydraAsset: (input?: Record<string, unknown>) => HydraAssetClassification;
  export const mapLogicalPathToBackendKey: (input: {
    logicalPath: string;
    shard: Pick<HydraShardRecord, 'category' | 'provider' | 'targetNamespace' | 'basePath' | 'workerId'>;
  }) => HydraBackendKeyMapping;
  export const resolveScheduleIntervalMinutes: (scheduleMode: HydraSyncScheduleMode, customMinutes?: number) => number | null;
  export const computeNextSyncAt: (scheduleMode: HydraSyncScheduleMode, customMinutes?: number, fromDate?: Date) => string | null;
  export const createRemoteControlStore: (env?: any, options?: any) => any;
}
