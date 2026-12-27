export type ActiveTab =
  | 'master'
  | 'brains'
  | 'hydra'
  | 'ferna'
  | 'terra'
  | 'deployments'
  | 'intelligence'
  | 'skills'
  | 'workflows'
  | 'messages'
  | 'settings';

export type AtaxModuleId = 'techne' | 'neura' | 'hydra' | 'terra' | 'ferna' | 'agora';

export type WorkflowScopeKind = 'reusable' | 'goal_instance';

export interface WorkflowInstanceProvenance {
  sourceWorkflowId: string;
  sourceWorkflowName: string;
  sourceWorkflowRevision: number;
  instantiatedAt: string;
  detachedFromSource?: boolean;
  locallyModified?: boolean;
}

export type BranchingNodeKind = 'multi_in_single_out' | 'single_in_multi_out' | 'fan_out';

export type NodeTypeKey =
  | 'vision'
  | 'goal'
  | 'task'
  | 'agent_task'
  | 'human_task'
  | 'system'
  | 'subsystem'
  | 'capability'
  | 'capability_aspect'
  | 'sub_workflow'
  | 'object_variable'
  | 'field_break'
  | 'eval_node'
  | 'attached_capability'
  | 'script_node'
  | 'task_checklist'
  | BranchingNodeKind;

export type ActivityState =
  | 'idle'
  | 'human_active'
  | 'agent_active'
  | 'both_active'
  | 'blocked_error';

export type PortDataType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'json'
  | 'artifact'
  | 'list'
  | 'any';

export type VariableScopeLevel = 'vision' | 'goal' | 'task';

export type DeadlineUrgencyLevel = 'green' | 'yellow' | 'orange' | 'red' | 'none';

export type StickyNoteType = 'context' | 'rule_set' | 'memory';

export interface AgentAttentionBeacon {
  actorId: string;
  label: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  domainTags?: string[];
  query?: string;
  updatedAt: string;
}

export interface StickyNoteItem {
  id: string;
  scopeKey: string;
  noteType?: StickyNoteType;
  name?: string;
  text: string;
  rules?: string[];
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
  domainTags?: string[];
  domainCoordinate?: DomainCoordinate3D | null;
  sourceRef?: string | null;
  salience?: number;
  confidence?: number;
  recallCount?: number;
  lastRecalledAt?: string | null;
  createdAt?: string | null;
  supersededBy?: string | null;
  archived?: boolean;
  sourceNoteId?: string | null;
  isProxy?: boolean;
  readOnly?: boolean;
  isHeartbeat?: boolean;
  heartbeatAt?: string | null;
  taskId?: string | null;
  usageCount?: number;
  animationSeed?: number;
}

export type ObjectVariableOperation = 'definition' | 'get' | 'set' | 'both';

export interface ObjectVariableItem {
  id: string;
  scopeKey: string;
  ownerScope: VariableScopeLevel;
  ownerId: string;
  variableKey?: string;
  operation?: ObjectVariableOperation;
  portBinding?: 'input' | 'output' | null;
  name: string;
  valueType: PortDataType;
  value: string;
  description?: string;
  schemaFields?: FieldPieceSpec[];
  x: number;
  y: number;
  usageCount?: number;
  isActiveUsage?: boolean;
}

export type FieldBreakDirection = 'break_output' | 'break_input';

export interface FieldPieceSpec {
  id: string;
  name: string;
  valueType: PortDataType;
}

export interface FieldBreakNodeItem {
  id: string;
  scopeKey: string;
  direction: FieldBreakDirection;
  title: string;
  parentType: PortDataType;
  sourceVariableId?: string | null;
  fields: FieldPieceSpec[];
  x: number;
  y: number;
}

export type EvalStatus = 'pending' | 'pass' | 'fail';

export interface EvalNodeItem {
  id: string;
  scopeKey: string;
  title: string;
  sourceType: PortDataType;
  expectedValue: string;
  evaluatorScript: string;
  lastStatus?: EvalStatus;
  lastEvaluatedAt?: string | null;
  lastReason?: string | null;
  lastSourceValue?: string | null;
  x: number;
  y: number;
  usageCount?: number;
  isActiveUsage?: boolean;
}

export type DomainEntityType =
  | 'vision'
  | 'goal'
  | 'task'
  | 'capability'
  | 'capability_workflow'
  | 'context'
  | 'memory'
  | 'ai_model'
  | 'provider'
  | 'provider_account';

export type DomainTagProvenance =
  | 'explicit'
  | 'context_derived'
  | 'system_inferred'
  | 'migrated_model_tag';

export interface DomainTagRecord {
  id?: string;
  slug: string;
  label: string;
  description?: string;
  aliases?: string[];
  parentTagId?: string | null;
  relatedSlugs?: string[];
}

export interface EntityDomainTagEntry {
  slug: string;
  label?: string;
  provenance: DomainTagProvenance;
  confidence: number;
  contextSourceId?: string | null;
  extractionRevision?: string | null;
}

export interface DomainCoordinate3D {
  x: number;
  y: number;
  z: number;
  projectionVersion: string;
  tagSignature: string;
  tagCount: number;
  computedAt?: string | null;
}

export interface VisionSimilarityWeights {
  input: number;
  output: number;
  domain: number;
}

export interface VisionSimilarityBreakdown {
  leftVisionId: string;
  rightVisionId: string;
  aggregate: number;
  inputSimilarity: number | null;
  outputSimilarity: number | null;
  domainSimilarity: number | null;
  weights: VisionSimilarityWeights;
  effectiveWeights: VisionSimilarityWeights;
  sharedTags: string[];
  missingDimensions: Array<'input' | 'output' | 'domain'>;
  euclideanDistance3D: number | null;
  inputDistance: number | null;
  outputDistance: number | null;
}

export interface CapabilitySuggestionItem {
  capabilityId: string;
  capabilitySlug: string;
  capabilityName: string;
  description: string;
  score: number;
  domainSimilarity: number;
  sharedTags: string[];
  matchedTerms: string[];
  capabilityTags: string[];
  explanation: string;
  autoAttach: false;
}

export interface DomainSpaceSearchHit {
  entityType: DomainEntityType;
  entityId: string;
  readableKey?: string;
  title: string;
  description?: string;
  score: number;
  domainSimilarity: number;
  spatialProximity: number;
  textRelevance: number;
  euclideanDistance3D: number;
  coordinate: DomainCoordinate3D;
  matchedTags: string[];
  tags: EntityDomainTagEntry[];
}

export interface GroupingBoxItem {
  id: string;
  scopeKey: string;
  title: string;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
  autoGenerated?: boolean;
  autoGroupKey?: string;
  memberVisionIds?: string[];
  similarityThreshold?: number;
  exitThreshold?: number;
  averageSimilarity?: number;
  domainTags?: string[];
  algorithmVersion?: string;
}

export interface BranchingNodeItem {
  id: string;
  scopeKey: string;
  kind: BranchingNodeKind;
  title: string;
  rule: string;
  description: string;
  portCount: number;
  portLabels: string[];
  x: number;
  y: number;
}

export interface AttachedCapabilityItem {
  id: string;
  scopeKey: string;
  kind: 'capability' | 'workflow';
  targetId: string;
  targetSlug?: string;
  title: string;
  description?: string;
  x: number;
  y: number;
  usageCount?: number;
  isActive?: boolean;
}

export type RepoTopology = 'monorepo' | 'polyrepo';

export interface LinkedRepoSpec {
  repository: string;
  branch?: string;
  topology: RepoTopology;
  path?: string;
}

export interface NativeCapabilityTransferAsset {
  id: string;
  capabilityId: string;
  capabilitySlug: string;
  title: string;
  description?: string;
  kind: 'capability' | 'workflow';
  sourceNodeId: string;
  targetRepo: string;
  targetPath: string;
  transferStatus: 'manifest_ready' | 'transferred';
  assets?: {
    scripts?: Array<{ name: string; path: string; runtime?: string | null }>;
    repos?: Array<{ repository: string; branch?: string; path?: string | null }>;
    endpoints?: Array<{ name: string; method: string; urlTemplate: string }>;
  };
}

export interface CustomDomainNodeItem {
  id: string;
  scopeKey: string;
  domainKind: 'vision' | 'goal' | 'task' | 'system' | 'subsystem';
  parentId?: string | null;
  executionActorType?: TaskExecutionActorType;
  inputType?: PortDataType;
  outputType?: PortDataType;
  inputFields?: FieldPieceSpec[];
  outputFields?: FieldPieceSpec[];
  readableKey: string;
  title: string;
  description: string;
  status: string;
  subtitle: string;
  x: number;
  y: number;
  linkedRepo?: LinkedRepoSpec;
  convertedFromVisionId?: string | null;
  convertedFromKind?: 'vision' | 'goal' | 'task' | null;
  subsystemRole?: 'service' | 'internal_subsystem';
  transferredCapabilities?: NativeCapabilityTransferAsset[];
  domainTags?: string[];
}

export interface CustomEdgeItem {
  id: string;
  scopeKey: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  sourceType?: PortDataType;
  targetType?: PortDataType;
  typed?: boolean;
  label?: string;
  lastPayload?: string | null;
  lastPassedAt?: string | null;
  lastStatus?: 'ok' | 'error' | 'blocked' | null;
}

export interface BrokenProximityEdgeRecord {
  id: string;
  scopeKey: string;
  source: string;
  target: string;
  kind: 'sticky_note' | 'capability';
  reason?: string;
  brokenBy?: 'ui' | 'mcp';
  brokenAt: string;
}

export interface WireTraceRecord {
  edgeId: string;
  sourceNodeId: string;
  targetNodeId: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  value: unknown;
  serializedValue: string;
  valueType: string;
  passedAt: string;
  status: 'ok' | 'error' | 'blocked';
  error?: string | null;
  durationMs?: number | null;
}

export interface TaskNodeExecutionTrace {
  nodeId: string;
  nodeKind: string;
  status: 'idle' | 'running' | 'success' | 'error' | 'blocked_eval';
  input?: unknown;
  output?: unknown;
  serializedOutput?: string | null;
  logs: string[];
  error?: string | null;
  durationMs: number;
  executedAt: string;
}

export interface TaskStepExecutionResult {
  stepId: string;
  stepIndex: number;
  title: string;
  status: 'idle' | 'running' | 'passed' | 'failed' | 'skipped';
  output?: unknown;
  serializedOutput?: string | null;
  evalStatus?: EvalStatus | null;
  failedNodeId?: string | null;
  error?: string | null;
  durationMs: number;
  executedNodeIds: string[];
}

export interface TaskWorkflowRunResult {
  runId: string;
  taskId: string;
  scopeKey: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  status: 'passed' | 'failed' | 'eval_failed';
  stepResults: TaskStepExecutionResult[];
  nodeTraces: Record<string, TaskNodeExecutionTrace>;
  wireTraces: Record<string, WireTraceRecord>;
  finalOutput: unknown;
  serializedFinalOutput: string | null;
  taskEvalResult: {
    evalNodeId?: string | null;
    status: EvalStatus;
    outputReleased: boolean;
    reason: string;
  } | null;
  compiledJs: string;
  error?: string | null;
}

export type SavedNodePositionsMap = Record<string, Record<string, { x: number; y: number }>>;

export interface GraphViewport {
  x: number;
  y: number;
  zoom: number;
}

export type SavedViewportsMap = Record<string, GraphViewport>;

export interface NodeColorPreferences {
  byType: Record<NodeTypeKey, string>;
  byNodeId: Record<string, string>;
}

export interface NodeIconPreferences {
  byType: Record<string, string>;
  byNodeId: Record<string, string>;
}

export interface NodeDeadlineOverride {
  startAt: string;
  deadlineAt: string;
}

export type ProviderType = string;

export interface NormalizedUsageSnapshot {
  capability: string;
  quota_total: number | null;
  quota_used: number | null;
  quota_remaining: number | null;
  unit: string;
  reset_at: string | null;
  observed_at: string | null;
  source: string;
  confidence: 'fresh' | 'stale' | 'estimated_from_observed' | 'unavailable' | 'error';
  fresh: boolean;
  stale: boolean;
  age_seconds: number | null;
  reset_elapsed: boolean;
  hard_limit: number | null;
  soft_limit: number | null;
  concurrency_remaining: number | null;
  health_state: 'healthy' | 'degraded' | 'unhealthy' | 'not_working';
  consecutive_errors: number;
  note: string | null;
}

export interface CapabilityWeightSummary {
  eligible: boolean;
  weight: number;
  reasons: string[];
  quota_unit: string;
}

export interface ProviderAccountSummary {
  id: string;
  provider: ProviderType;
  alias: string;
  accountId: string | null;
  enabled: boolean;
  metadata?: Record<string, unknown>;
  policyConstraints?: Record<string, unknown>;
  verifiedIdentity?: string | null;
  lastProbeOk?: boolean | null;
  lastProbeStatus?: number | null;
  lastProbeSummary?: string | null;
  lastProbeAt?: string | null;
  capabilities?: Record<string, Record<string, unknown>>;
  usageSnapshots?: Record<string, NormalizedUsageSnapshot>;
  capabilityWeights?: Record<string, CapabilityWeightSummary>;
  createdAt: string;
  updatedAt: string;
}

export interface SettingsStatusResponse {
  backend: {
    configured: boolean;
    reachable: boolean;
    hostLabel?: string | null;
  };
  authentication: {
    required: true;
    authenticated: boolean;
    supabaseUrl?: string | null;
    googleEnabled?: boolean;
  };
  providers: {
    github: boolean;
    cloudflare: boolean;
    neon: boolean;
    vercel: boolean;
    supabase: boolean;
  };
}

export interface ProviderTestResult {
  ok: boolean;
  provider: ProviderType;
  alias: string;
  statusCode: number;
  summary: string;
  checkedAt: string;
  apiReachable?: boolean;
  authVerified?: boolean;
  verifiedIdentity?: string | null;
  computeSupported?: boolean;
  inferenceSupported?: boolean;
}

export interface BackupEndpoint {
  provider: string;
  alias: string;
  repository: string;
  branch?: string;
  visibility?: 'private' | 'public';
  mirrorId?: string | number | null;
  executionSourceAllowed?: boolean;
}

export interface BackupPolicyRecord {
  id: string;
  name: string;
  enabled: boolean;
  source: BackupEndpoint;
  destinations: BackupEndpoint[];
  syncMode: 'manual' | 'scheduled_poll' | 'webhook_verified';
  scheduleCron: string | null;
  branchPolicy: string;
  refs: string[];
  visibilityPolicy: 'match_source' | 'private_only' | 'allow_public';
  lfsPolicy: string;
  artifactPolicy: string;
  conflictPolicy: 'source_wins' | 'fail_on_conflict' | 'manual_review';
  lastSyncAt: string | null;
  lastVerifiedState: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface RoutingCandidateSummary {
  provider: string;
  providerLabel: string;
  alias: string;
  accountId: string | null;
  identity: string | null;
  capability: string;
  eligible: boolean;
  weight: number;
  fitScore: number;
  reasons: string[];
  reason: string;
  remaining_native_quota: number | null;
  quota_total: number | null;
  quota_used: number | null;
  unit: string;
  reset_at: string | null;
  confidence: string;
  health_state: string;
}

export interface RoutingEvaluationResponse {
  router: 'ci_cd' | 'compute';
  tier?: string;
  execution_mode?: string;
  fmrl_used?: boolean;
  capability?: string;
  reason?: string;
  selected: Partial<RoutingCandidateSummary> | null;
  candidates: RoutingCandidateSummary[];
  evaluatedAt: string;
}

export interface RoutingExecutionRecord {
  id: string;
  routerKind: 'ci_cd' | 'compute';
  capability: string;
  tier: string;
  executionMode: string;
  provider: string;
  alias: string;
  executionId: string | null;
  externalRunId: string | null;
  status: string;
  weight: number | null;
  reason: string | null;
  estimatedUsage: Record<string, unknown>;
  actualUsage: Record<string, unknown>;
  evidence: Record<string, unknown>;
  cleanupVerified: boolean | null;
  createdAt: string;
  updatedAt: string;
}

export type SystemRelationType =
  | 'depends_on'
  | 'integrates_with'
  | 'interacts_with'
  | 'hosts'
  | 'deployed_on'
  | 'derived_from'
  | 'related_to'
  | 'dispatches_to';

export interface SystemFunctionSummary {
  key: string;
  name: string;
  inputContract: string;
  outputContract: string;
  description?: string;
  status?: string;
}

export interface SubstrateSubsystem {
  id: string;
  systemId: string;
  readableKey: string;
  name: string;
  subsystemType: string;
  status: string;
  contract: string;
  description: string;
}

export interface SubstrateUniverse {
  id: string;
  universeKey: string;
  name: string;
  description: string;
  status: string;
}

export interface SubstrateSystem {
  id: string;
  universeId?: string | null;
  universeName?: string | null;
  systemKey: string;
  name: string;
  systemType: string;
  status: string;
  description: string;
  contextVersion: number;
  parameters: Record<string, string | number | boolean | unknown>;
  functions: SystemFunctionSummary[];
  memoriesCount: number;
  constraintsCount: number;
  subsystems: SubstrateSubsystem[];
  position: { x: number; y: number };
}

export interface SubstrateSystemEdge {
  id: string;
  source: string;
  target: string;
  relationType: SystemRelationType | 'wormhole';
  label: string;
  isWormhole?: boolean;
  syncMode?: 'bidirectional' | 'source_to_target' | 'target_to_source';
}

export interface SystemsSubstrateResponse {
  universes: SubstrateUniverse[];
  systems: SubstrateSystem[];
  edges: SubstrateSystemEdge[];
  fetchedAt: string;
}

export interface VisionGraphNodeData {
  id: string;
  readableKey: string;
  title: string;
  description: string;
  targetType: string;
  targetLabel: string;
  status: string;
  activityState?: ActivityState;
  inputType?: PortDataType;
  outputType?: PortDataType;
  inputFields?: FieldPieceSpec[];
  outputFields?: FieldPieceSpec[];
  goalsCount: number;
  createdAt?: string | null;
  deadlineAt?: string | null;
  domainTags?: string[];
  domainTagEntries?: EntityDomainTagEntry[];
  domainCoordinate?: DomainCoordinate3D | null;
  tagAnglesRad?: Record<string, number>;
  isDerived?: boolean;
  position: { x: number; y: number };
}

export interface GoalGraphNodeData {
  id: string;
  readableKey: string;
  visionId: string | null;
  visionTargetLabel?: string | null;
  systemKey?: string | null;
  title: string;
  description?: string;
  goalType: string;
  priority: number;
  status: string;
  activityState?: ActivityState;
  inputType?: PortDataType;
  outputType?: PortDataType;
  inputFields?: FieldPieceSpec[];
  outputFields?: FieldPieceSpec[];
  blockerNotoriety: number;
  progress: number;
  maxIterations: number;
  currentIteration: number;
  tasksCount: number;
  createdAt?: string | null;
  deadlineAt?: string | null;
  domainTags?: string[];
  tagAnglesRad?: Record<string, number>;
  position: { x: number; y: number };
}

export interface TaskContextLimit {
  usedTokens: number;
  maxTokens: number;
  windowLabel: string;
}

export interface TaskCheckpointSummary {
  parameterId: string;
  objective: string;
  status: string;
  predicateKey?: string | null;
}

export type TaskExecutionActorType = 'agent' | 'human';

export interface HumanWorkspaceResourceSummary {
  label: string;
  url: string;
  description: string | null;
}

export interface HumanWorkspaceSummary {
  instructions: string | null;
  resources: HumanWorkspaceResourceSummary[];
  resultPrompt: string | null;
}

export interface TaskOccupancyInfo {
  agentDisplayLabel: string | null;
  claimedAt: string | null;
  heartbeatAt: string | null;
  claimExpiresAt: string | null;
  leaseState: 'lease_valid' | 'lease_expired' | 'no_claim' | 'unknown';
  currentStep: string | null;
  blocker: string | null;
}

export type ExecutionEventCategory =
  | 'context_read'
  | 'capability_invocation'
  | 'environment_action'
  | 'state_transition'
  | 'heartbeat'
  | 'evidence'
  | 'verification'
  | 'other';

export interface ExecutionLogEntry {
  id: string;
  taskId: string;
  eventType: string;
  category: ExecutionEventCategory;
  actorType: TaskExecutionActorType;
  actorLabel: string | null;
  message: string;
  occurredAt: string | null;
  contextNodeId?: string | null;
  contextNodeName?: string | null;
  capabilitySlug?: string | null;
  environmentKind?: string | null;
  environmentSessionId?: string | null;
  payload?: Record<string, unknown>;
}

export interface CapabilityEnvironmentProjection {
  capabilitySlug: string;
  capabilityName: string;
  environmentKind: 'browser' | 'cloud_shell' | 'container' | 'vm' | 'runtime' | string;
  sessionScope: 'human_task' | 'agent_task';
  sessionId: string | null;
  active: boolean;
  status: 'idle' | 'active' | 'completed' | 'error';
  lastActionAt: string | null;
  lastActionMessage: string | null;
  isolationBoundary: string;
  usageCount?: number;
}

export interface TaskExecutionProjection {
  activityState: ActivityState;
  activeContextNodeId: string | null;
  activeContextName: string | null;
  activeCapabilitySlug: string | null;
  activeEnvironmentKind: string | null;
  activeEnvironmentSessionId: string | null;
  heartbeat: {
    noteId: string;
    text: string | null;
    heartbeatAt: string | null;
    currentStep: string | null;
    stale: boolean;
  };
  capabilities: CapabilityEnvironmentProjection[];
  executionLog: ExecutionLogEntry[];
  capabilityUsageCounts?: Record<string, number>;
  contextUsageCounts?: Record<string, number>;
  heartbeatCount?: number;
  evalUsageCount?: number;
  evalPredicateCounts?: Record<string, number>;
  variableUsageCounts?: {
    input: number;
    output: number;
  };
}

export interface TaskGraphNodeData {
  id: string;
  readableKey: string;
  goalId: string | null;
  parentTaskId?: string | null;
  title: string;
  description?: string;
  taskType: string;
  status: string;
  verificationStatus: string;
  executionActorType: TaskExecutionActorType;
  inputType?: PortDataType;
  outputType?: PortDataType;
  inputFields?: FieldPieceSpec[];
  outputFields?: FieldPieceSpec[];
  humanWorkspace: HumanWorkspaceSummary | null;
  evalScript: string;
  inputs: string[];
  outputs: string[];
  toolsAvailable: string[];
  contextLimit: TaskContextLimit | null;
  checkpoints: TaskCheckpointSummary[];
  occupancy: TaskOccupancyInfo;
  execution?: TaskExecutionProjection;
  blockerNotoriety: number;
  startedAt?: string | null;
  dueAt?: string | null;
  updatedAt?: string | null;
  domainTags?: string[];
  position: { x: number; y: number };
}

export interface VisionGoalTaskEdge {
  id: string;
  source: string;
  target: string;
  edgeKind: 'vision_dependency' | 'goal_dependency' | 'task_dependency' | 'artifact_flow';
  dependencyType?: 'blocking' | 'advisory';
  label: string;
}

export interface VisionsGoalsSubstrateResponse {
  visions: VisionGraphNodeData[];
  goals: GoalGraphNodeData[];
  tasks: TaskGraphNodeData[];
  edges: VisionGoalTaskEdge[];
  fetchedAt: string;
}

export interface WorkSocketBudgetSummary {
  maxInput: number;
  maxOutput: number;
  maxTotal: number;
  inputUsed: number;
  outputUsed: number;
}

export interface WorkSocketPredicateReceipt {
  checkpointIndex: number;
  predicateKey: string;
  predicateVersion: number;
  passed: boolean;
  evidenceCount: number;
  createdAt: string | null;
}

export interface WorkSocketAuditEvent {
  eventType: string;
  message: string;
  actorLabel: string | null;
  occurredAt: string | null;
}

export interface WorkSocketAuthoritySummary {
  parentTaskId: string | null;
  allowedSocketCapabilities: string[];
  allowedToolScopes: string[];
  repositoryScope: string[];
  resourceScope: Record<string, unknown>;
  authorityVersion: number;
}

export type WorkSocketType = 'vision' | 'goal' | 'task' | 'system' | 'subsystem';

export interface WorkSocketTaskRecord {
  id: string;
  socketType?: WorkSocketType;
  taskKey: string;
  visionId?: string | null;
  visionKey?: string | null;
  visionTitle?: string | null;
  goalId: string | null;
  goalKey: string | null;
  goalName: string | null;
  systemKey: string | null;
  parentTaskId: string | null;
  name: string;
  description: string;
  status: string;
  executionActorType?: TaskExecutionActorType;
  activityState?: ActivityState;
  executionModel: string;
  taskRole: string;
  loopScriptStatus: string;
  verificationStatus: string;
  requiredCapabilities: string[];
  domainTags?: string[];
  deadlineAt?: string | null;
  socketRegistered?: boolean;
  source?: 'supabase' | 'custom_domain';
  occupancy: TaskOccupancyInfo;
  budget: WorkSocketBudgetSummary | null;
  authority: WorkSocketAuthoritySummary | null;
  nextContextOffset: number;
  childCount: number;
  predicates: WorkSocketPredicateReceipt[];
  events: WorkSocketAuditEvent[];
  updatedAt: string | null;
}

export interface WorkSocketWorkerRecord {
  label: string;
  name: string;
  role: string;
  enabled: boolean;
  capabilities: string[];
  lastSeenAt: string | null;
  expiresAt: string | null;
  source: 'agent_registry' | 'socket_invocation' | 'intelligence_profile' | 'agent_instance';
  domainAffinities?: Record<string, number>;
  toolFamiliarity?: string[];
  resourceCapacity?: Record<string, unknown>;
  modelFamilies?: string[];
}

export interface WorkSocketSubstrateResponse {
  tasks: WorkSocketTaskRecord[];
  workers: WorkSocketWorkerRecord[];
  fetchedAt: string;
}

export interface ComputeUsageSnapshot {
  capability?: string;
  quota_total?: number | null;
  quota_used?: number | null;
  quota_remaining?: number | null;
  unit?: string | null;
  observed_at?: string | null;
  confidence?: string | null;
  source?: string | null;
  note?: string | null;
  rate_limit_remaining?: number | null;
  rate_limit_limit?: number | null;
  rate_limit_reset_at?: string | null;
}

export interface ComputeEnvironmentAccount {
  provider: string;
  providerLabel: string;
  quotaUnit?: string | null;
  alias: string;
  accountId: string | null;
  enabled: boolean;
  verifiedIdentity?: string | null;
  lastProbeOk?: boolean | null;
  lastProbeAt?: string | null;
  capabilities: string[];
  usageSnapshots: Record<string, ComputeUsageSnapshot>;
  lastObservedAt?: string | null;
}

export interface ComputeEnvironmentSnapshotResponse {
  accounts: ComputeEnvironmentAccount[];
  checkedAt: string;
  error?: string;
}

export interface LocalComputeWorkerRecord {
  worker_id?: string;
  hostname?: string;
  platform?: string;
  arch?: string;
  os_release?: string;
  cpus?: number;
  status?: string;
  current_job_id?: string | null;
  online?: boolean;
  capabilities?: string[];
  metadata?: Record<string, unknown>;
  connected_at?: string | null;
  last_heartbeat_at?: string | null;
  updated_at?: string | null;
  heartbeat_age_seconds?: number | null;
}

export interface LocalComputeWorkersResponse {
  providerId?: string;
  backend?: string;
  count?: number;
  onlineCount?: number;
  workers: LocalComputeWorkerRecord[];
  error?: string;
}

export interface WorkSocketSuitabilityComponents {
  capability: number;
  reliability: number;
  domain_affinity: number;
  tool_familiarity: number;
  verification: number;
  latency: number;
  context_efficiency: number;
  resource_fit: number;
}

export interface WorkSocketSuitabilityCandidate {
  evaluation_id: string;
  agent_id: string;
  agent_name: string;
  agent_type: string;
  suitability_score: number;
  capability_complete: boolean;
  components: WorkSocketSuitabilityComponents;
  evidence: Record<string, number | null>;
}

export interface WorkSocketSuitabilityResponse {
  task_id: string;
  evaluated_at: string;
  candidate_count: number;
  suitability_only: true;
  authorization_note: string;
  candidates: WorkSocketSuitabilityCandidate[];
}

export interface SkillRecord {
  id: number;
  name: string;
  slug: string;
  path: string;
  description?: string;
  category: string;
  version: string;
  status: string;
  tools: Array<{
    slug: string;
    name?: string;
    type: string;
    required: boolean;
  }>;
}

export interface SkillsSubstrateResponse {
  skills: SkillRecord[];
  categories: string[];
  fetchedAt: string;
}

export interface CapabilitySkillAttachment {
  skillId: number;
  slug: string;
  name: string;
  role: string;
  priority: number;
  description?: string;
  instructions?: string;
}

export interface CapabilityServiceAccountLink {
  provider: string;
  alias: string;
  accountId: string | null;
  verifiedIdentity?: string | null;
  enabled?: boolean;
  priority?: number;
}

export interface CapabilityServiceRecord {
  id: string;
  slug: string;
  name: string;
  serviceType: 'api' | 'mcp';
  description: string;
  provider?: string | null;
  transport?: string | null;
  baseUri?: string | null;
  authReference: string | null;
  status: string;
  sourceKind?: 'capability_services' | 'capability_endpoints' | 'capability_mcp_servers' | string;
  operationsCount?: number;
  linkedAccounts: CapabilityServiceAccountLink[];
}

export interface CapabilityScriptRecord {
  id: string;
  skillId?: number;
  skillSlug?: string;
  name: string;
  path: string;
  assetType: string;
  executable: boolean;
  mode?: string | null;
  language?: string | null;
  runtime?: string | null;
  runtimeVersion?: string | null;
  dependencies?: string[];
  targetEnvironments?: string[];
  selectedEnvironment?: string | null;
  compatibilityStatus?: string | null;
  inputs: string[];
  outputs: string[];
  description?: string;
}

export interface CapabilityRepoOperationRecord {
  id: string;
  slug: string;
  name: string;
  description?: string;
  entrypoint?: string | null;
  runtime?: string | null;
  targetEnvironments?: string[];
  sideEffect?: string;
  idempotent?: boolean;
}

export interface CapabilityRepoRecord {
  id?: string;
  slug?: string;
  name?: string;
  repository: string;
  originUrl?: string | null;
  branch?: string;
  path?: string;
  role?: string;
  sourceAssetRef?: string | null;
  sourceAssetSha256?: string | null;
  revision?: string | null;
  syncStatus?: string | null;
  targetEnvironments?: string[];
  operations?: CapabilityRepoOperationRecord[];
}

export type CapabilityEndpointRole = 'definition' | 'action';
export type CapabilityExecutionKind = 'none' | 'script' | 'repo' | 'api' | 'mcp';

export interface CapabilityEndpointRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  endpointRole?: CapabilityEndpointRole;
  skillMd?: string;
  rulesMd?: string | null;
  executionKind?: CapabilityExecutionKind;
  executionTarget?: Record<string, unknown>;
  method: string;
  urlTemplate: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  authReference: string | null;
  sideEffect: 'read' | 'write' | 'destructive' | string;
  idempotent: boolean;
  mcpExposed: boolean;
  confirmationRequired: boolean;
}

export interface CapabilityMcpToolRecord {
  toolName: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface CapabilityMcpServerRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  serverUri: string;
  transport: string;
  authReference: string | null;
  status: string;
  tools: CapabilityMcpToolRecord[];
}

export interface CapabilityMcpExportRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  transport: string;
  enabled: boolean;
}

export type CapabilityCategory = 'stock' | 'custom';

export interface CapabilityRecord {
  id: string;
  slug: string;
  category?: CapabilityCategory;
  name: string;
  description: string;
  status: string;
  isSkillBacked?: boolean;
  definitionEndpoint?: CapabilityEndpointRecord;
  skills: CapabilitySkillAttachment[];
  services?: CapabilityServiceRecord[];
  scripts: CapabilityScriptRecord[];
  repos: CapabilityRepoRecord[];
  endpoints: CapabilityEndpointRecord[];
  mcpServers: CapabilityMcpServerRecord[];
  mcpExports: CapabilityMcpExportRecord[];
}

export interface CapabilitiesSubstrateResponse {
  capabilities: CapabilityRecord[];
  fetchedAt: string;
}

export type WorkflowAspectKind = 'mcp' | 'api' | 'scripts' | 'repo' | 'skills';

export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  kind?: 'temporary' | 'saved';
  scope?: WorkflowScopeKind;
  ownerModule?: AtaxModuleId;
  goalId?: string | null;
  goalTitle?: string | null;
  provenance?: WorkflowInstanceProvenance | null;
  revision?: number;
  status: 'draft' | 'active' | 'archived' | 'queued' | 'running' | 'completed' | 'failed' | 'blocked' | 'expired';
  lastRunId?: string | null;
  expiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRunNodeSummary {
  nodeId: string;
  kind: string;
  capabilityId?: string;
  endpointId?: string;
  status: string;
  durationMs: number;
  error?: string;
}

export interface WorkflowCheckpointRef {
  checkpointId: string;
  nodeId: string;
  phase: 'input' | 'output';
  sizeBytes: number;
  truncated: boolean;
  redacted: boolean;
  capturedAt: string;
}

export interface WorkflowRunSummary {
  id: string;
  workflowId: string;
  workflowRevision: number;
  status: string;
  durationMs: number;
  startedAt: string;
  completedAt: string | null;
  nodeSummaries?: WorkflowRunNodeSummary[];
  checkpoints?: WorkflowCheckpointRef[];
  failure?: { nodeId?: string | null; code?: string; message?: string } | null;
}

export interface TemporaryWorkflowSummary {
  id: string;
  kind: 'temporary' | 'saved';
  name: string;
  description: string;
  revision: number;
  status: string;
  lastRunId?: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  runs?: WorkflowRunSummary[];
  definition?: Record<string, unknown>;
}

export interface WorkflowCapabilityNodeItem {
  id: string;
  workflowId: string;
  capabilityId: string;
  capabilitySlug: string;
  label: string;
  x: number;
  y: number;
}

export interface WorkflowAspectSelectedItem {
  id: string;
  label: string;
  detail?: string;
  text?: string;
  inputs?: string[];
  outputs?: string[];
}

export interface WorkflowAspectNodeItem {
  id: string;
  workflowId: string;
  parentCapabilityNodeId: string;
  capabilitySlug: string;
  aspectKind: WorkflowAspectKind;
  direction: 'input' | 'output';
  title: string;
  subtitle: string;
  selectedItems: WorkflowAspectSelectedItem[];
  inputs: string[];
  outputs: string[];
  x: number;
  y: number;
}

export interface WorkflowSubWorkflowNodeItem {
  id: string;
  workflowId: string;
  targetWorkflowId: string;
  label: string;
  x: number;
  y: number;
}

export interface TaskChecklistStepLink {
  id: string;
  label: string;
  url: string;
}

export interface TaskChecklistStepItem {
  id: string;
  scopeKey: string;
  taskId: string;
  title: string;
  completed: boolean;
  completedAt?: string | null;
  completedBy?: string | null;
  capabilitySlugs: string[];
  scriptNodeIds: string[];
  links: TaskChecklistStepLink[];
  createdAt: string;
  order: number;
  lastRunStatus?: 'idle' | 'running' | 'passed' | 'failed' | null;
  lastOutput?: string | null;
  lastError?: string | null;
  lastRunAt?: string | null;
}

export interface ScriptNodeItem {
  id: string;
  scopeKey: string;
  title: string;
  code: string;
  inputType?: PortDataType;
  outputType?: PortDataType;
  x: number;
  y: number;
  width?: number;
  height?: number;
  runCount?: number;
  lastRunAt?: string | null;
  lastOutput?: string | null;
  lastLogs?: string[];
  lastError?: string | null;
  lastDurationMs?: number | null;
}

export interface AtaxDeploymentRecord {
  deploymentId: string;
  /** @deprecated Internal persistence compatibility alias for deploymentId. */
  workerId: string;
  appUrl: string;
  status: 'active' | 'draining' | 'disabled' | 'stale' | string;
  eligible: boolean;
  registeredAt: string;
  lastHeartbeatAt: string;
  heartbeatAgeSeconds: number | null;
  lastUsedAt: string | null;
  activeInvocations: number;
  invocationCount: number;
  maxConcurrency?: number;
  dispatchWeight?: number;
  usageWindowStartedAt?: string | null;
  usageWindowInvocations?: number;
  usageWindowUnits?: number;
  lastAssignmentAt?: string | null;
  balanceScore?: number;
  capacityShare?: number;
  observedShare?: number;
  concurrencyUtilization?: number;
  saturated?: boolean;
  region?: string | null;
  capabilities?: string[];
  lastDurationMs?: number | null;
  metadata: Record<string, unknown>;
}

export interface FleetBalanceTelemetry {
  status: 'idle' | 'balanced' | 'skewed' | 'saturated';
  eligibleCount: number;
  saturatedCount: number;
  drainingCount: number;
  staleCount: number;
  totalActiveInvocations: number;
  totalMaxConcurrency: number;
  fleetConcurrencyUtilization: number;
  totalDispatchWeight: number;
  totalWindowInvocations: number;
  totalWindowUnits: number;
  jainFairnessIndex: number;
  imbalanceRatio: number | null;
  maxShareDeviation: number;
  windowSeconds: number;
}

/** @deprecated Use AtaxDeploymentRecord. */
export type ActiveWorkerFleetRecord = AtaxDeploymentRecord;

export interface ActiveWorkTriggerSummary {
  triggerId: string;
  triggerType: string;
  status: string;
  priority: number;
  targetDeploymentId?: string | null;
  claimedDeploymentId?: string | null;
  targetWorkerId: string | null;
  claimedWorkerId: string | null;
  workSocketType: string | null;
  workSocketId: string | null;
  attemptCount: number;
  createdAt: string;
  completedAt: string | null;
}

export interface ActiveAtaxDeploymentsSubstrateResponse {
  deployments: AtaxDeploymentRecord[];
  /** @deprecated Compatibility alias populated for legacy /api/substrate/workers callers. */
  workers?: AtaxDeploymentRecord[];
  recentTriggers: ActiveWorkTriggerSummary[];
  fleetBalance?: FleetBalanceTelemetry;
  staleThresholdSeconds: number;
  fetchedAt: string;
}

export interface IntelligenceRouterModelRecord {
  modelId: string;
  providerId: string;
  displayName: string;
  canonicalModelId?: string;
  runtimeModelId?: string;
  liveVerifiedAt?: string | null;
  liveSource?: string | null;
  providers?: Array<{ providerId: string; modelId: string; accountCount: number }>;
  domainTags: string[];
  dimensions: Record<'reasoning' | 'planning' | 'tool_use' | 'context' | 'execution', number>;
  intelligenceScore: number;
  capabilities: string[];
  confidence: number;
  scoreVersion: string;
  enabled: boolean;
  updatedAt: string | null;
  readinessStatus?: 'ready' | 'unavailable' | 'untested';
  readinessTestedAt?: string | null;
  readinessLatencyMs?: number | null;
  readinessError?: string | null;
  readinessWorkingAliases?: string[];
  accountCount: number;
  totalSafeQuota: number;
  remainingSafeCalls: number;
  completedCalls: number;
  reservedCalls: number;
}

export interface NotWorkingInferenceAccountSummary {
  provider: string;
  alias: string;
  health_state: string;
  note: string | null;
  testedAt: string | null;
}

export interface IntelligenceModelsSubstrateResponse {
  models: IntelligenceRouterModelRecord[];
  notWorkingAccounts?: NotWorkingInferenceAccountSummary[];
  fetchedAt: string;
}

export interface AgentInstanceRecord {
  agentId: string;
  providerId: string;
  modelId: string;
  accountAlias: string | null;
  status: 'unbound' | 'bound' | 'hydrated' | 'attached' | 'running' | 'completed' | 'failed' | 'expired' | 'terminated' | string;
  socketType: string | null;
  socketId: string | null;
  intelligenceScore: number;
  dimensions: Record<string, number>;
  domainTags: string[];
  cyclesCompleted: number;
  lastClosingMessage: string | null;
  attachedAt: string | null;
  expiresAt: string | null;
  updatedAt: string | null;
}

export interface ActiveAgentsSubstrateResponse {
  agents: AgentInstanceRecord[];
  fetchedAt: string;
}

export type BrainKind = 'long_term' | 'working' | 'episodic';
export type BrainMountOp = 'add' | 'subtract';

export interface BrainMountRecord {
  brainId: string;
  name: string;
  color?: string;
  op: BrainMountOp;
  weight: number;
  source?: 'manual' | 'auto';
  resonanceScore?: number;
  missedTurns?: number;
  lastMatchedAt?: string;
  mountedAt: string;
}

export interface BrainDistortionMask {
  id: string;
  name: string;
  anchorTags: string[];
  intensity: number;
  radius: number;
  invert: boolean;
  targetBrainId: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BrainDistortionDeltaSummary {
  dims: number;
  pinnedTagCount: number;
  pinnedTags: string[];
  tagDeltas64: Record<string, number[]>;
  warpPairs: Array<{ tagA: string; tagB: string; strength: number; source: 'proximity' | 'edge' }>;
  versionHash: string;
}

export interface BrainGraphRecord {
  id: string;
  name: string;
  description: string;
  kind?: BrainKind;
  scopeKey: string;
  color: string;
  tags: string[];
  isDefault?: boolean;
  isGuardrail?: boolean;
  triggerThreshold?: number;
  autoMountMode?: 'off' | 'suggest' | 'auto';
  mounts?: BrainMountRecord[];
  masks?: BrainDistortionMask[];
  distortion?: BrainDistortionDeltaSummary;
  pinnedTagCount?: number;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  expiresAt?: string;
}

export interface PredictiveCapabilitySuggestion {
  id: string;
  kind: 'capability' | 'workflow';
  targetId: string;
  slug: string;
  name: string;
  description?: string;
  score: number;
  baseScore?: number;
  fabricBoost?: number;
  matchedTags: string[];
  fabricMatchedTags?: string[];
  reason: string;
}


export type ActiveWorkersSubstrateResponse = ActiveAtaxDeploymentsSubstrateResponse;

export type StorageVolumeProvider =
  | 'backblaze_b2'
  | 'cloudflare_r2'
  | 'remote_macos'
  | 'remote_linux'
  | 's3_compatible'
  | 'supabase_storage'
  | 'google_drive'
  | 'custom';

export type StorageVolumeOperation = 'read' | 'write' | 'list' | 'delete';

export interface StorageVolumeWorkflowNodeConfig {
  id: string;
  kind: 'storage_volume';
  label?: string;
  volumeId: string;
  provider: StorageVolumeProvider;
  operation: StorageVolumeOperation;
  permissions: StorageVolumeOperation[];
  path?: string;
  basePath?: string;
  accountAlias?: string | null;
}

export type MentionResourceKind =
  | 'agent'
  | 'atax'
  | 'brain'
  | 'vision'
  | 'goal'
  | 'storage_volume'
  | 'capability_workflow';

export interface MentionAuthorizationGrant {
  grantId: string;
  runId: string;
  actorId: string;
  resourceKind: MentionResourceKind;
  resourceId: string;
  operations: string[];
  issuedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  exposesCredentials: false;
}
