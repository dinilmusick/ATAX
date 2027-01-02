import type {
  AtaxModuleId,
  BrainGraphRecord,
  IntelligenceModelsSubstrateResponse,
  IntelligenceRouterModelRecord,
  NotWorkingInferenceAccountSummary,
  WorkflowDefinition,
  WorkflowScopeKind,
} from '../types/substrate';

const VALID_ATAX_MODULE_IDS = new Set<string>([
  'techne',
  'neura',
  'hydra',
  'terra',
  'ferna',
  'agora',
]);

const VALID_WORKFLOW_STATUSES = new Set<string>([
  'draft',
  'active',
  'archived',
  'queued',
  'running',
  'completed',
  'failed',
  'blocked',
  'expired',
]);

export interface ConstellationBrainSummary extends BrainGraphRecord {
  stickyNoteCount?: number;
  customVisionCount?: number;
  edgeCount?: number;
  topTags?: string[];
  nodeCount?: number;
}

export const INTERNAL_SUBSTRATE_WORKFLOW_SLUGS = new Set<string>([
  '__atax_brain_substrate_state__',
  '__atax_visual_substrate_state__',
]);

const INTELLIGENCE_DIMENSIONS = [
  'reasoning',
  'planning',
  'tool_use',
  'context',
  'execution',
] as const;

type IntelligenceDimensionKey = (typeof INTELLIGENCE_DIMENSIONS)[number];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asStringArray(value: unknown, opts?: { lowercase?: boolean }): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    out.push(opts?.lowercase ? trimmed.toLowerCase() : trimmed);
  }
  return out;
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(num) ? num : fallback;
}

function canonicalizeModelId(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/^((openai|anthropic|google|xai|groq|cerebras|together|nvidia|openrouter|huggingface|meta-llama|meta|qwen|models)\/)+/, '')
    .replace(/:free$/, '')
    .replace(/-free$/, '');
}

export function isInternalSubstrateWorkflowSlug(slugOrId: unknown): boolean {
  const normalized = asNonEmptyString(slugOrId);
  return Boolean(normalized && INTERNAL_SUBSTRATE_WORKFLOW_SLUGS.has(normalized));
}

/**
 * Accepts either the flat ATAX visual-state response or ATAVerse's `{ ok, state }`
 * envelope and returns the inner state object.
 */
export function unwrapVisualStatePayload(payload: unknown): Record<string, unknown> | null {
  const rec = asRecord(payload);
  if (!rec) return null;
  const hasTopLevelStateKeys =
    Array.isArray(rec.stickyNotes) ||
    Array.isArray(rec.workflows) ||
    Array.isArray(rec.customEdges) ||
    Array.isArray(rec.branchingNodes) ||
    Array.isArray(rec.groupBoxes);
  if (!hasTopLevelStateKeys && rec.state && typeof rec.state === 'object' && !Array.isArray(rec.state)) {
    return rec.state as Record<string, unknown>;
  }
  return rec;
}

export function normalizeIntelligenceModelRecord(raw: unknown): IntelligenceRouterModelRecord | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (rec.enabled === false) return null;

  const modelId =
    asNonEmptyString(rec.modelId) ||
    asNonEmptyString(rec.model_id) ||
    asNonEmptyString(rec.canonicalModelId) ||
    asNonEmptyString(rec.canonical_model_id) ||
    asNonEmptyString(rec.runtimeModelId) ||
    asNonEmptyString(rec.runtime_model_id);
  const rawDisplayName =
    asNonEmptyString(rec.displayName) ||
    asNonEmptyString(rec.display_name) ||
    asNonEmptyString(rec.name);

  if (!modelId && !rawDisplayName) return null;

  const resolvedModelId = modelId || rawDisplayName!;
  const canonicalModelId =
    asNonEmptyString(rec.canonicalModelId) ||
    asNonEmptyString(rec.canonical_model_id) ||
    canonicalizeModelId(resolvedModelId) ||
    resolvedModelId;
  const runtimeModelId =
    asNonEmptyString(rec.runtimeModelId) ||
    asNonEmptyString(rec.runtime_model_id) ||
    resolvedModelId;
  const providerId = (
    asNonEmptyString(rec.providerId) ||
    asNonEmptyString(rec.provider_id) ||
    asNonEmptyString(rec.provider) ||
    'other'
  ).toLowerCase();
  const displayName = (rawDisplayName || resolvedModelId).replace(/\s+on\s+\S+$/i, '').trim() || resolvedModelId;

  const rawDims = asRecord(rec.dimensions);
  const dimensions = {} as Record<IntelligenceDimensionKey, number>;
  for (const key of INTELLIGENCE_DIMENSIONS) {
    dimensions[key] = asFiniteNumber(rawDims?.[key], 0);
  }

  const accountCount = Math.max(0, Math.trunc(asFiniteNumber(rec.accountCount ?? rec.account_count, 1)));
  const rawProviders = Array.isArray(rec.providers)
    ? rec.providers
    : Array.isArray(rec.provider_variants)
      ? rec.provider_variants
      : [];
  const providers: Array<{ providerId: string; modelId: string; accountCount: number }> = [];
  for (const entry of rawProviders) {
    const p = asRecord(entry);
    if (!p) continue;
    const pId = (
      asNonEmptyString(p.providerId) ||
      asNonEmptyString(p.provider_id) ||
      asNonEmptyString(p.provider) ||
      providerId
    ).toLowerCase();
    const pModelId =
      asNonEmptyString(p.modelId) ||
      asNonEmptyString(p.model_id) ||
      resolvedModelId;
    providers.push({
      providerId: pId,
      modelId: pModelId,
      accountCount: Math.max(0, Math.trunc(asFiniteNumber(p.accountCount ?? p.account_count, accountCount))),
    });
  }
  if (providers.length === 0) {
    providers.push({ providerId, modelId: resolvedModelId, accountCount });
  }

  const rawReadiness = asNonEmptyString(rec.readinessStatus ?? rec.readiness_status)?.toLowerCase();
  const readinessStatus: IntelligenceRouterModelRecord['readinessStatus'] =
    rawReadiness === 'ready' || rawReadiness === 'unavailable' || rawReadiness === 'untested'
      ? rawReadiness
      : 'untested';

  return {
    modelId: resolvedModelId,
    canonicalModelId,
    runtimeModelId,
    providerId,
    displayName,
    providers,
    domainTags: [...new Set(asStringArray(rec.domainTags ?? rec.domain_tags, { lowercase: true }))],
    dimensions,
    intelligenceScore: asFiniteNumber(rec.intelligenceScore ?? rec.intelligence_score, 0),
    capabilities: [...new Set(asStringArray(rec.capabilities))],
    confidence: asFiniteNumber(rec.confidence, 0.5),
    scoreVersion:
      asNonEmptyString(rec.scoreVersion) ||
      asNonEmptyString(rec.score_version) ||
      'v3-multidimensional',
    enabled: rec.enabled !== false,
    liveVerifiedAt:
      asNonEmptyString(rec.liveVerifiedAt) ||
      asNonEmptyString(rec.live_verified_at) ||
      null,
    liveSource:
      asNonEmptyString(rec.liveSource) ||
      asNonEmptyString(rec.live_source) ||
      null,
    updatedAt:
      asNonEmptyString(rec.updatedAt) ||
      asNonEmptyString(rec.updated_at) ||
      null,
    readinessStatus,
    readinessTestedAt:
      asNonEmptyString(rec.readinessTestedAt) ||
      asNonEmptyString(rec.readiness_tested_at) ||
      null,
    readinessLatencyMs:
      rec.readinessLatencyMs !== undefined || rec.readiness_latency_ms !== undefined
        ? asFiniteNumber(rec.readinessLatencyMs ?? rec.readiness_latency_ms, 0)
        : null,
    readinessError:
      asNonEmptyString(rec.readinessError) ||
      asNonEmptyString(rec.readiness_error) ||
      null,
    readinessWorkingAliases: asStringArray(rec.readinessWorkingAliases ?? rec.readiness_working_aliases),
    accountCount,
    totalSafeQuota: Math.max(0, asFiniteNumber(rec.totalSafeQuota ?? rec.total_safe_quota, 0)),
    remainingSafeCalls: Math.max(0, asFiniteNumber(rec.remainingSafeCalls ?? rec.remaining_safe_calls, 0)),
    completedCalls: Math.max(0, asFiniteNumber(rec.completedCalls ?? rec.completed_calls, 0)),
    reservedCalls: Math.max(0, asFiniteNumber(rec.reservedCalls ?? rec.reserved_calls, 0)),
  };
}

function normalizeNotWorkingAccounts(raw: unknown): NotWorkingInferenceAccountSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: NotWorkingInferenceAccountSummary[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const provider = asNonEmptyString(rec.provider) || asNonEmptyString(rec.provider_id);
    const alias = asNonEmptyString(rec.alias) || asNonEmptyString(rec.account_alias);
    if (!provider && !alias) continue;
    out.push({
      provider: provider || 'unknown',
      alias: alias || 'default',
      health_state: asNonEmptyString(rec.health_state ?? rec.healthState) || 'not_working',
      note: asNonEmptyString(rec.note) || null,
      testedAt: asNonEmptyString(rec.testedAt ?? rec.tested_at) || null,
    });
  }
  return out;
}

export interface NormalizedIntelligenceModelsResult extends IntelligenceModelsSubstrateResponse {
  valid: boolean;
  droppedCount: number;
  error?: string;
}

export function normalizeIntelligenceModelsResponse(payload: unknown): NormalizedIntelligenceModelsResult {
  const rec = asRecord(payload);
  if (!rec || !Array.isArray(rec.models)) {
    return {
      valid: false,
      models: [],
      notWorkingAccounts: [],
      droppedCount: 0,
      fetchedAt: new Date().toISOString(),
      error: 'Intelligence models endpoint returned an invalid payload (expected a models array).',
    };
  }

  const models: IntelligenceRouterModelRecord[] = [];
  let droppedCount = 0;
  for (const rawModel of rec.models) {
    const normalized = normalizeIntelligenceModelRecord(rawModel);
    if (normalized) {
      models.push(normalized);
    } else {
      const mRec = asRecord(rawModel);
      if (mRec?.enabled !== false) droppedCount += 1;
    }
  }

  return {
    valid: true,
    models,
    notWorkingAccounts: normalizeNotWorkingAccounts(rec.notWorkingAccounts ?? rec.not_working_accounts),
    droppedCount,
    fetchedAt: asNonEmptyString(rec.fetchedAt ?? rec.fetched_at) || new Date().toISOString(),
  };
}

export function resolveProviderProbeCount(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.trunc(value);
  return 0;
}

export function normalizeBrainRecord(raw: unknown): ConstellationBrainSummary | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const id = asNonEmptyString(rec.id);
  if (!id) return null;

  const rawKind = asNonEmptyString(rec.kind)?.toLowerCase();
  const kind: BrainGraphRecord['kind'] = rawKind === 'working' ? 'working' : 'long_term';
  const rawMode = asNonEmptyString(rec.autoMountMode ?? rec.auto_mount_mode)?.toLowerCase();
  const autoMountMode: BrainGraphRecord['autoMountMode'] =
    rawMode === 'off' || rawMode === 'suggest' || rawMode === 'auto' ? rawMode : undefined;

  const createdAt =
    asNonEmptyString(rec.createdAt) ||
    asNonEmptyString(rec.created_at) ||
    new Date(0).toISOString();
  const updatedAt =
    asNonEmptyString(rec.updatedAt) ||
    asNonEmptyString(rec.updated_at) ||
    createdAt;

  return {
    ...(rec as unknown as ConstellationBrainSummary),
    id,
    name: asNonEmptyString(rec.name) || id,
    description: typeof rec.description === 'string' ? rec.description : '',
    kind,
    scopeKey:
      asNonEmptyString(rec.scopeKey) ||
      asNonEmptyString(rec.scope_key) ||
      (kind === 'working' ? `visions:working:${id}` : `visions:brain:${id}`),
    color: asNonEmptyString(rec.color) || (kind === 'working' ? '#38BDF8' : '#E04819'),
    tags: asStringArray(rec.tags, { lowercase: true }),
    isDefault: Boolean(rec.isDefault ?? rec.is_default),
    ...(autoMountMode ? { autoMountMode } : {}),
    ...(asNonEmptyString(rec.expiresAt ?? rec.expires_at)
      ? { expiresAt: asNonEmptyString(rec.expiresAt ?? rec.expires_at)! }
      : {}),
    ...(asNonEmptyString(rec.archivedAt ?? rec.archived_at)
      ? { archivedAt: asNonEmptyString(rec.archivedAt ?? rec.archived_at)! }
      : {}),
    ...(typeof (rec.isGuardrail ?? rec.is_guardrail) === 'boolean'
      ? { isGuardrail: Boolean(rec.isGuardrail ?? rec.is_guardrail) }
      : {}),
    ...(Array.isArray(rec.mounts) ? { mounts: rec.mounts } : {}),
    createdAt,
    updatedAt,
  };
}

export interface NormalizedBrainsResult {
  valid: boolean;
  brains: ConstellationBrainSummary[];
  workingBrains: ConstellationBrainSummary[];
  history: ConstellationBrainSummary[];
  selectedWorkingBrainId: string | null;
  error?: string;
}

export function normalizeBrainsResponse(payload: unknown): NormalizedBrainsResult {
  const rec = asRecord(payload);
  const hasBrainsArray = Boolean(rec && Array.isArray(rec.brains));
  const hasWorkingBrainsArray = Boolean(rec && Array.isArray(rec.workingBrains ?? rec.working_brains));
  const hasWorkingBrainObj = Boolean(rec && asRecord(rec.workingBrain ?? rec.working_brain));

  if (!rec || (!hasBrainsArray && !hasWorkingBrainsArray && !hasWorkingBrainObj)) {
    return {
      valid: false,
      brains: [],
      workingBrains: [],
      history: [],
      selectedWorkingBrainId: null,
      error:
        'Brains endpoint did not return canonical brains/workingBrains state. Ensure the backend implements /api/domain-space/brains.',
    };
  }

  const brains = hasBrainsArray
    ? (rec.brains as unknown[]).map(normalizeBrainRecord).filter((b): b is ConstellationBrainSummary => Boolean(b))
    : [];

  const rawWorkingList = hasWorkingBrainsArray
    ? ((rec.workingBrains ?? rec.working_brains) as unknown[])
    : [];
  const normalizedWorking = rawWorkingList
    .map(normalizeBrainRecord)
    .filter((b): b is ConstellationBrainSummary => Boolean(b));
  const singleWorking = normalizeBrainRecord(rec.workingBrain ?? rec.working_brain);
  const workingBrains =
    normalizedWorking.length > 0 ? normalizedWorking : singleWorking ? [singleWorking] : [];

  const history = Array.isArray(rec.history)
    ? rec.history.map(normalizeBrainRecord).filter((b): b is ConstellationBrainSummary => Boolean(b))
    : [];

  return {
    valid: true,
    brains,
    workingBrains,
    history,
    selectedWorkingBrainId: asNonEmptyString(rec.selectedWorkingBrainId ?? rec.selected_working_brain_id),
  };
}

export function normalizeWorkflowRecord(raw: unknown): WorkflowDefinition | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const id = asNonEmptyString(rec.id) || asNonEmptyString(rec.workflowId) || asNonEmptyString(rec.workflow_id);
  const slug = asNonEmptyString(rec.slug);
  if (!id || isInternalSubstrateWorkflowSlug(id) || isInternalSubstrateWorkflowSlug(slug)) {
    return null;
  }

  const rawStatus = asNonEmptyString(rec.status)?.toLowerCase();
  const status: WorkflowDefinition['status'] =
    rawStatus && VALID_WORKFLOW_STATUSES.has(rawStatus)
      ? (rawStatus as WorkflowDefinition['status'])
      : 'draft';

  const rawKind = asNonEmptyString(rec.kind)?.toLowerCase();
  const kind: WorkflowDefinition['kind'] =
    rawKind === 'temporary' || rawKind === 'saved' ? rawKind : undefined;

  const rawScope = asNonEmptyString(rec.scope)?.toLowerCase();
  const scope: WorkflowScopeKind | undefined =
    rawScope === 'reusable' || rawScope === 'goal_instance'
      ? rawScope
      : undefined;

  const rawOwnerModule = asNonEmptyString(rec.ownerModule ?? rec.owner_module)?.toLowerCase();
  const ownerModule: AtaxModuleId | undefined =
    rawOwnerModule && VALID_ATAX_MODULE_IDS.has(rawOwnerModule)
      ? (rawOwnerModule as AtaxModuleId)
      : undefined;

  const createdAt =
    asNonEmptyString(rec.createdAt) ||
    asNonEmptyString(rec.created_at) ||
    new Date(0).toISOString();
  const updatedAt =
    asNonEmptyString(rec.updatedAt) ||
    asNonEmptyString(rec.updated_at) ||
    createdAt;

  const goalId = asNonEmptyString(rec.goalId ?? rec.goal_id);
  const goalTitle = asNonEmptyString(rec.goalTitle ?? rec.goal_title);
  const lastRunId = asNonEmptyString(rec.lastRunId ?? rec.last_run_id);
  const revision = rec.revision !== undefined ? Math.max(1, Math.trunc(asFiniteNumber(rec.revision, 1))) : undefined;

  return {
    ...(rec as unknown as WorkflowDefinition),
    id,
    name: asNonEmptyString(rec.name) || id,
    description: typeof rec.description === 'string' ? rec.description : '',
    status,
    ...(kind ? { kind } : {}),
    ...(scope ? { scope } : {}),
    ...(ownerModule ? { ownerModule } : {}),
    ...(goalId ? { goalId } : {}),
    ...(goalTitle ? { goalTitle } : {}),
    ...(lastRunId ? { lastRunId } : {}),
    ...(revision !== undefined ? { revision } : {}),
    createdAt,
    updatedAt,
  };
}

export interface NormalizedWorkflowsResult {
  valid: boolean;
  workflows: WorkflowDefinition[];
  error?: string;
}

export function normalizeWorkflowsResponse(payload: unknown): NormalizedWorkflowsResult {
  const rec = asRecord(payload);
  if (!rec || !Array.isArray(rec.workflows)) {
    return {
      valid: false,
      workflows: [],
      error: 'Workflows endpoint did not return a canonical workflows array.',
    };
  }
  const workflows = rec.workflows
    .map(normalizeWorkflowRecord)
    .filter((w): w is WorkflowDefinition => Boolean(w));
  return { valid: true, workflows };
}

/**
 * Merges canonical workflows from `/api/substrate/workflows` with locally cached
 * visual-state records so server workflows always appear while preserving richer
 * client-side metadata (scope, goal provenance, owner module, revision) and
 * filtering out internal substrate storage rows.
 */
export function mergeCanonicalWorkflows(
  serverWorkflows: WorkflowDefinition[],
  localWorkflows: WorkflowDefinition[],
): WorkflowDefinition[] {
  const merged = new Map<string, WorkflowDefinition>();

  for (const localRaw of localWorkflows) {
    const local = normalizeWorkflowRecord(localRaw);
    if (!local) continue;
    merged.set(local.id, local);
  }

  for (const serverRaw of serverWorkflows) {
    const server = normalizeWorkflowRecord(serverRaw);
    if (!server) continue;
    const local = merged.get(server.id);
    if (!local) {
      merged.set(server.id, server);
      continue;
    }
    merged.set(server.id, {
      ...local,
      ...server,
      name: server.name || local.name,
      description: server.description || local.description,
      ownerModule: server.ownerModule || local.ownerModule,
      scope: server.scope || local.scope,
      kind: server.kind || local.kind,
      goalId: server.goalId || local.goalId,
      goalTitle: server.goalTitle || local.goalTitle,
      provenance: server.provenance || local.provenance,
      revision: server.revision ?? local.revision,
      lastRunId: server.lastRunId || local.lastRunId,
    });
  }

  return Array.from(merged.values());
}
