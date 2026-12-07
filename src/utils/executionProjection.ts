import type {
  ActivityState,
  CapabilityEnvironmentProjection,
  EvalStatus,
  ExecutionEventCategory,
  ExecutionLogEntry,
  GoalGraphNodeData,
  PortDataType,
  TaskExecutionActorType,
  TaskExecutionProjection,
  TaskGraphNodeData,
  VisionGraphNodeData,
} from '../types/substrate';
import { executeSandboxedScript } from './scriptEngine';

export interface ActivityVisualToken {
  state: ActivityState;
  label: string;
  color: string;
  borderColor: string;
  bgColor: string;
  textColor: string;
  animate: boolean;
}

export const ACTIVITY_VISUAL_TOKENS: Record<ActivityState, ActivityVisualToken> = {
  idle: {
    state: 'idle',
    label: 'Idle',
    color: '#94A3B8',
    borderColor: '#64748B',
    bgColor: 'rgba(148, 163, 184, 0.14)',
    textColor: '#CBD5E1',
    animate: false,
  },
  human_active: {
    state: 'human_active',
    label: 'Human Active',
    color: '#93C5FD',
    borderColor: '#60A5FA',
    bgColor: 'rgba(147, 197, 253, 0.18)',
    textColor: '#DBEAFE',
    animate: true,
  },
  agent_active: {
    state: 'agent_active',
    label: 'Agent Active',
    color: '#86EFAC',
    borderColor: '#4ADE80',
    bgColor: 'rgba(134, 239, 172, 0.18)',
    textColor: '#DCFCE7',
    animate: true,
  },
  both_active: {
    state: 'both_active',
    label: 'Human & Agent Active',
    color: '#D8B4FE',
    borderColor: '#C084FC',
    bgColor: 'rgba(216, 180, 254, 0.18)',
    textColor: '#F3E8FF',
    animate: true,
  },
  blocked_error: {
    state: 'blocked_error',
    label: 'Blocked / Error',
    color: '#F87171',
    borderColor: '#EF4444',
    bgColor: 'rgba(248, 113, 113, 0.18)',
    textColor: '#FEE2E2',
    animate: false,
  },
};

export function getActivityToken(state?: ActivityState | null): ActivityVisualToken {
  return ACTIVITY_VISUAL_TOKENS[state || 'idle'] || ACTIVITY_VISUAL_TOKENS.idle;
}

export function deriveTaskActivityState(input: {
  status?: string | null;
  blocker?: string | null;
  executionActorType?: TaskExecutionActorType | string | null;
  leaseState?: string | null;
  claimedByHumanSubject?: string | null;
  claimedByAgentId?: string | null;
}): ActivityState {
  const status = String(input.status || '').toLowerCase();
  if (
    status === 'blocked' ||
    status === 'failed' ||
    status === 'abandoned' ||
    (typeof input.blocker === 'string' && input.blocker.trim().length > 0)
  ) {
    return 'blocked_error';
  }

  if (status !== 'running') {
    return 'idle';
  }

  const leaseValid = input.leaseState === 'lease_valid' || input.leaseState === 'unknown';
  if (input.leaseState === 'lease_expired') {
    return 'idle';
  }

  const humanClaimed = Boolean(input.claimedByHumanSubject);
  const agentClaimed = Boolean(input.claimedByAgentId);

  if (humanClaimed && agentClaimed && leaseValid) {
    return 'both_active';
  }

  if (input.executionActorType === 'human') {
    return humanClaimed || leaseValid ? 'human_active' : 'idle';
  }

  return agentClaimed || leaseValid ? 'agent_active' : 'idle';
}

export function aggregateActivityStates(
  states: ActivityState[],
  ownStatus?: string | null
): ActivityState {
  const hasHuman = states.some((s) => s === 'human_active' || s === 'both_active');
  const hasAgent = states.some((s) => s === 'agent_active' || s === 'both_active');

  if (hasHuman && hasAgent) return 'both_active';
  if (hasAgent) return 'agent_active';
  if (hasHuman) return 'human_active';

  const status = String(ownStatus || '').toLowerCase();
  if (
    states.some((s) => s === 'blocked_error') ||
    status === 'blocked' ||
    status === 'failed' ||
    status === 'abandoned'
  ) {
    return 'blocked_error';
  }

  return 'idle';
}

export function propagateActivityStates(
  visions: VisionGraphNodeData[],
  goals: GoalGraphNodeData[],
  tasks: TaskGraphNodeData[]
): {
  visions: VisionGraphNodeData[];
  goals: GoalGraphNodeData[];
  tasks: TaskGraphNodeData[];
} {
  const normalizedTasks = tasks.map((task) => {
    const state =
      task.execution?.activityState ||
      deriveTaskActivityState({
        status: task.status,
        blocker: task.occupancy.blocker,
        executionActorType: task.executionActorType,
        leaseState: task.occupancy.leaseState,
      });
    return {
      ...task,
      execution: task.execution ? { ...task.execution, activityState: state } : undefined,
    };
  });

  const tasksByGoal = new Map<string, ActivityState[]>();
  for (const t of normalizedTasks) {
    if (!t.goalId) continue;
    const list = tasksByGoal.get(t.goalId) ?? [];
    list.push(
      t.execution?.activityState ||
        deriveTaskActivityState({
          status: t.status,
          blocker: t.occupancy.blocker,
          executionActorType: t.executionActorType,
          leaseState: t.occupancy.leaseState,
        })
    );
    tasksByGoal.set(t.goalId, list);
  }

  const normalizedGoals = goals.map((g) => ({
    ...g,
    activityState: aggregateActivityStates(tasksByGoal.get(g.id) ?? [], g.status),
  }));

  const goalsByVision = new Map<string, ActivityState[]>();
  for (const g of normalizedGoals) {
    if (!g.visionId) continue;
    const list = goalsByVision.get(g.visionId) ?? [];
    list.push(g.activityState || 'idle');
    goalsByVision.set(g.visionId, list);
  }

  const normalizedVisions = visions.map((v) => ({
    ...v,
    activityState: aggregateActivityStates(goalsByVision.get(v.id) ?? [], v.status),
  }));

  return {
    visions: normalizedVisions,
    goals: normalizedGoals,
    tasks: normalizedTasks,
  };
}

export function categorizeTaskEvent(eventType: string): ExecutionEventCategory {
  const normalized = eventType.trim().toLowerCase();
  if (normalized === 'context_read' || normalized === 'context_pull' || normalized === 'context_used') {
    return 'context_read';
  }
  if (
    normalized === 'capability_invoked' ||
    normalized === 'capability_use' ||
    normalized === 'tool_call'
  ) {
    return 'capability_invocation';
  }
  if (
    normalized === 'browser_action' ||
    normalized === 'environment_action' ||
    normalized === 'environment_provisioned'
  ) {
    return 'environment_action';
  }
  if (normalized === 'heartbeat' || normalized === 'progress') {
    return 'heartbeat';
  }
  if (
    normalized === 'evidence_produced' ||
    normalized === 'loop_iteration' ||
    normalized === 'checkpoint_predicate' ||
    normalized === 'output_submitted'
  ) {
    return 'evidence';
  }
  if (
    normalized === 'verified' ||
    normalized === 'verification_claimed' ||
    normalized === 'verification_failed' ||
    normalized === 'verification_submitted'
  ) {
    return 'verification';
  }
  if (
    normalized === 'claimed' ||
    normalized === 'released' ||
    normalized === 'completed' ||
    normalized === 'failed' ||
    normalized === 'blocked' ||
    normalized === 'unblocked' ||
    normalized === 'lease_recovered' ||
    normalized === 'registered'
  ) {
    return 'state_transition';
  }
  return 'other';
}

function asRecord(val: unknown): Record<string, unknown> {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return {};
}

function asString(val: unknown): string | null {
  return typeof val === 'string' && val.trim() ? val.trim() : null;
}

function inferEnvironmentKind(slug: string): string {
  const lower = slug.toLowerCase();
  if (lower.includes('browser') || lower.includes('playwright')) return 'browser';
  if (lower.includes('cloud-shell') || lower.includes('cloud_shell')) return 'cloud_shell';
  if (lower.includes('fly') || lower.includes('container') || lower.includes('docker')) {
    return 'container';
  }
  if (lower.includes('vm')) return 'vm';
  return 'runtime';
}

export function projectTaskExecution(input: {
  taskId: string;
  status: string;
  executionActorType: TaskExecutionActorType;
  leaseState: string;
  claimedByAgentId?: string | null;
  claimedByHumanSubject?: string | null;
  blocker?: string | null;
  heartbeatAt?: string | null;
  currentStep?: string | null;
  heartbeatContext?: Record<string, unknown> | null;
  toolsAvailable: string[];
  events: Array<{
    id?: string | number;
    event_type?: string;
    agent_id?: string | null;
    message?: string | null;
    payload?: unknown;
    occurred_at?: string | null;
  }>;
  nowMs?: number;
}): TaskExecutionProjection {
  const nowMs = input.nowMs ?? Date.now();
  const activityState = deriveTaskActivityState({
    status: input.status,
    blocker: input.blocker,
    executionActorType: input.executionActorType,
    leaseState: input.leaseState,
    claimedByHumanSubject: input.claimedByHumanSubject,
    claimedByAgentId: input.claimedByAgentId,
  });

  const sortedEvents = [...input.events].sort((a, b) => {
    const ta = a.occurred_at ? Date.parse(a.occurred_at) : 0;
    const tb = b.occurred_at ? Date.parse(b.occurred_at) : 0;
    return tb - ta;
  });

  const mapEventRowToEntry = (
    ev: {
      id?: string | number;
      event_type?: string;
      agent_id?: string | null;
      message?: string | null;
      payload?: unknown;
      occurred_at?: string | null;
    },
    idx: number
  ): ExecutionLogEntry => {
    const payload = asRecord(ev.payload);
    const eventType = String(ev.event_type || 'event');
    const actorType: TaskExecutionActorType =
      payload.actor_type === 'human'
        ? 'human'
        : payload.actor_type === 'agent'
        ? 'agent'
        : input.executionActorType;

    const contextNodeId =
      asString(payload.context_node_id) ||
      asString(payload.sticky_note_id) ||
      asString(payload.context_id);
    const contextNodeName =
      asString(payload.context_node_name) || asString(payload.sticky_note_name);
    const capabilitySlug =
      asString(payload.capability_slug) ||
      asString(payload.capability) ||
      asString(payload.tool);
    const environmentKind =
      asString(payload.environment_kind) ||
      (capabilitySlug ? inferEnvironmentKind(capabilitySlug) : null);
    const environmentSessionId =
      asString(payload.session_id) || asString(payload.environment_session_id);

    return {
      id: String(ev.id ?? `${input.taskId}-ev-${idx}`),
      taskId: input.taskId,
      eventType,
      category: categorizeTaskEvent(eventType),
      actorType,
      actorLabel: asString(ev.agent_id),
      message: String(ev.message || eventType),
      occurredAt: asString(ev.occurred_at),
      contextNodeId,
      contextNodeName,
      capabilitySlug,
      environmentKind,
      environmentSessionId,
      payload: Object.keys(payload).length > 0 ? payload : undefined,
    };
  };

  const allMappedEvents: ExecutionLogEntry[] = sortedEvents.map(mapEventRowToEntry);
  const executionLog: ExecutionLogEntry[] = allMappedEvents.slice(0, 50);

  // Active context & capability are strictly projected from persisted events when active
  const isActivelyRunning =
    activityState === 'agent_active' ||
    activityState === 'human_active' ||
    activityState === 'both_active';

  let activeContextNodeId: string | null = null;
  let activeContextName: string | null = null;
  let activeCapabilitySlug: string | null = null;
  let activeEnvironmentKind: string | null = null;
  let activeEnvironmentSessionId: string | null = null;

  if (isActivelyRunning) {
    const latestContextEvent = allMappedEvents.find(
      (e) => e.category === 'context_read' || Boolean(e.contextNodeId)
    );
    if (latestContextEvent) {
      activeContextNodeId = latestContextEvent.contextNodeId ?? null;
      activeContextName = latestContextEvent.contextNodeName ?? null;
    }

    const latestCapEvent = allMappedEvents.find(
      (e) =>
        e.category === 'capability_invocation' ||
        e.category === 'environment_action' ||
        Boolean(e.capabilitySlug)
    );
    if (latestCapEvent) {
      activeCapabilitySlug = latestCapEvent.capabilitySlug ?? null;
      activeEnvironmentKind = latestCapEvent.environmentKind ?? null;
      activeEnvironmentSessionId = latestCapEvent.environmentSessionId ?? null;
    }
  }

  // Build capabilities + environment/session projections (browser is a capability!)
  const capMap = new Map<string, CapabilityEnvironmentProjection>();
  const sessionScope: 'human_task' | 'agent_task' =
    input.executionActorType === 'human' ? 'human_task' : 'agent_task';

  const ensureCapability = (slug: string, name?: string) => {
    const existingKey = Array.from(capMap.keys()).find(
      (k) => k.toLowerCase() === slug.toLowerCase()
    );
    if (existingKey) return capMap.get(existingKey)!;
    const envKind = inferEnvironmentKind(slug);
    const isBrowser = envKind === 'browser';
    const proj: CapabilityEnvironmentProjection = {
      capabilitySlug: slug,
      capabilityName: name || slug,
      environmentKind: envKind,
      sessionScope,
      sessionId: isBrowser ? `${sessionScope}:${slug}:${input.taskId}` : null,
      active: false,
      status: 'idle',
      lastActionAt: null,
      lastActionMessage: null,
      isolationBoundary:
        sessionScope === 'human_task'
          ? 'Human-scoped interactive environment (isolated cookies, storage, and session identity)'
          : 'Agent-scoped isolated automation environment (Playwright / Cloudflare Browser Run)',
      usageCount: 0,
    };
    capMap.set(slug, proj);
    return proj;
  };

  for (const tool of input.toolsAvailable) {
    if (tool.trim()) ensureCapability(tool.trim());
  }

  // Always represent browser as a capability scoped to the actor type if browser is referenced or as available capability
  const defaultBrowserSlug =
    input.executionActorType === 'human' ? 'human-browser' : 'browser-automation';
  const defaultBrowserName =
    input.executionActorType === 'human'
      ? 'Interactive Browser (Human)'
      : 'Browser Automation (Playwright / CF)';
  if (
    !Array.from(capMap.keys()).some((k) => inferEnvironmentKind(k) === 'browser')
  ) {
    ensureCapability(defaultBrowserSlug, defaultBrowserName);
  }

  const capabilityUsageCounts: Record<string, number> = {};
  const contextUsageCounts: Record<string, number> = {};
  const evalPredicateCounts: Record<string, number> = {};
  let heartbeatCount = 0;
  let evalUsageCount = 0;
  const variableUsageCounts = { input: 0, output: 0 };

  for (const ev of allMappedEvents) {
    const payload = ev.payload || {};
    const lowerType = ev.eventType.trim().toLowerCase();

    // Lifetime Capability counts
    const slugsForEvent = new Set<string>();
    if (ev.capabilitySlug) slugsForEvent.add(ev.capabilitySlug.trim());
    const addToolsCollection = (col: unknown) => {
      if (Array.isArray(col)) {
        for (const item of col) {
          if (typeof item === 'string' && item.trim()) slugsForEvent.add(item.trim());
        }
      } else if (col && typeof col === 'object') {
        for (const key of Object.keys(col as Record<string, unknown>)) {
          if (key.trim()) slugsForEvent.add(key.trim());
        }
      }
    };
    addToolsCollection(payload.tools_used);
    addToolsCollection(payload.capabilities_used);
    if (
      slugsForEvent.size === 0 &&
      (ev.category === 'environment_action' || lowerType === 'browser_action')
    ) {
      slugsForEvent.add(defaultBrowserSlug);
    }

    for (const rawSlug of slugsForEvent) {
      const proj = ensureCapability(rawSlug);
      const lowerSlug = proj.capabilitySlug.toLowerCase();
      capabilityUsageCounts[lowerSlug] = (capabilityUsageCounts[lowerSlug] || 0) + 1;
      proj.usageCount = (proj.usageCount || 0) + 1;
      if (!proj.lastActionAt) {
        proj.lastActionAt = ev.occurredAt;
        proj.lastActionMessage = ev.message;
        if (ev.environmentSessionId) {
          proj.sessionId =
            proj.environmentKind === 'browser' &&
            !ev.environmentSessionId.startsWith(`${sessionScope}:`)
              ? `${sessionScope}:${input.taskId}:${ev.environmentSessionId}`
              : ev.environmentSessionId;
        }
      }
    }

    // Lifetime Context counts
    const contextKind = asString(payload.context_kind);
    if (
      ev.category === 'context_read' ||
      ev.contextNodeId ||
      ev.contextNodeName ||
      contextKind
    ) {
      if (ev.contextNodeId) {
        contextUsageCounts[ev.contextNodeId] = (contextUsageCounts[ev.contextNodeId] || 0) + 1;
      }
      if (ev.contextNodeName) {
        const nameKey = `name:${ev.contextNodeName.trim().toLowerCase()}`;
        contextUsageCounts[nameKey] = (contextUsageCounts[nameKey] || 0) + 1;
      }
      if (contextKind) {
        const kindKey = `kind:${contextKind.toLowerCase()}`;
        contextUsageCounts[kindKey] = (contextUsageCounts[kindKey] || 0) + 1;
      }
      if (!ev.contextNodeId && !ev.contextNodeName && !contextKind) {
        contextUsageCounts.__default_context__ =
          (contextUsageCounts.__default_context__ || 0) + 1;
      }
    }

    // Lifetime Heartbeat count
    if (ev.category === 'heartbeat') {
      heartbeatCount += 1;
    }

    // Lifetime Verification / Eval gate counts
    const hasEvidenceItems = Array.isArray(payload.evidence) && payload.evidence.length > 0;
    if (ev.category === 'verification' || ev.category === 'evidence' || hasEvidenceItems) {
      evalUsageCount += hasEvidenceItems ? (payload.evidence as unknown[]).length : 1;
      const predKey =
        asString(payload.predicate_key) || asString(payload.parameter_id);
      if (predKey) {
        const normPred = predKey.toLowerCase();
        evalPredicateCounts[normPred] = (evalPredicateCounts[normPred] || 0) + 1;
      }
    }

    // Lifetime Variable I/O usage counts
    const varBinding = asString(payload.variable_binding);
    if (
      varBinding === 'input' ||
      lowerType === 'claimed' ||
      lowerType === 'context_read' ||
      lowerType === 'input_read'
    ) {
      variableUsageCounts.input += 1;
    }
    if (
      varBinding === 'output' ||
      lowerType === 'output_submitted' ||
      lowerType === 'result_submitted' ||
      lowerType === 'completed' ||
      lowerType === 'evidence_produced' ||
      lowerType === 'verification_submitted'
    ) {
      variableUsageCounts.output += 1;
    }
  }

  if (isActivelyRunning) {
    const activeSlugLower = activeCapabilitySlug?.toLowerCase() || null;
    for (const proj of capMap.values()) {
      const matchedSlug =
        activeSlugLower !== null && proj.capabilitySlug.toLowerCase() === activeSlugLower;
      const matchedEnv =
        !activeSlugLower &&
        activeEnvironmentKind !== null &&
        proj.environmentKind === activeEnvironmentKind;
      if (matchedSlug || matchedEnv) {
        proj.active = true;
        proj.status = 'active';
        if (!activeEnvironmentSessionId && proj.sessionId) {
          activeEnvironmentSessionId = proj.sessionId;
        }
      }
    }
  }

  // Heartbeat Sticky Note projection (strictly from persisted state, never synthesized)
  const latestHeartbeatEvent = allMappedEvents.find((e) => e.category === 'heartbeat');
  const hbCtx = asRecord(input.heartbeatContext);
  const hbProgress = asString(hbCtx.progress) || asString(hbCtx.next_action);
  const persistedText =
    (latestHeartbeatEvent?.message && latestHeartbeatEvent.message !== 'heartbeat'
      ? latestHeartbeatEvent.message
      : null) ||
    hbProgress ||
    asString(input.currentStep) ||
    null;
  const heartbeatAt =
    asString(input.heartbeatAt) || latestHeartbeatEvent?.occurredAt || null;
  const heartbeatMs = heartbeatAt ? Date.parse(heartbeatAt) : NaN;
  const stale =
    Boolean(heartbeatAt) &&
    !Number.isNaN(heartbeatMs) &&
    nowMs - heartbeatMs > 5 * 60 * 1000;
  if (heartbeatCount === 0 && heartbeatAt) {
    heartbeatCount = 1;
  }

  return {
    activityState,
    activeContextNodeId,
    activeContextName,
    activeCapabilitySlug,
    activeEnvironmentKind,
    activeEnvironmentSessionId,
    heartbeat: {
      noteId: `heartbeat-note:${input.taskId}`,
      text: persistedText,
      heartbeatAt,
      currentStep: asString(input.currentStep),
      stale,
    },
    capabilities: Array.from(capMap.values()),
    executionLog,
    capabilityUsageCounts,
    contextUsageCounts,
    heartbeatCount,
    evalUsageCount,
    evalPredicateCounts,
    variableUsageCounts,
  };
}

export function arePortTypesCompatible(
  sourceType?: PortDataType | string | null,
  targetType?: PortDataType | string | null
): boolean {
  const src = (sourceType || 'any').toLowerCase();
  const tgt = (targetType || 'any').toLowerCase();
  if (src === 'any' || tgt === 'any') return true;
  return src === tgt;
}

export function parseTypedHandle(
  handleId?: string | null
): { role: string; dataType: PortDataType } {
  if (!handleId) return { role: 'default', dataType: 'any' };
  const colonIdx = handleId.indexOf(':');
  if (colonIdx === -1) {
    return { role: handleId, dataType: 'any' };
  }
  const role = handleId.slice(0, colonIdx) || 'default';
  const rawType = (handleId.slice(colonIdx + 1) || 'any').toLowerCase();
  const validTypes: PortDataType[] = [
    'string',
    'number',
    'boolean',
    'json',
    'artifact',
    'list',
    'any',
  ];
  const dataType = validTypes.includes(rawType as PortDataType)
    ? (rawType as PortDataType)
    : 'any';
  return { role, dataType };
}

export interface ConnectionValidationResult {
  valid: boolean;
  reason?: string;
  sourceType: PortDataType;
  targetType: PortDataType;
  label: string;
}

export function validateVisionsGraphConnection(
  connection: {
    source?: string | null;
    target?: string | null;
    sourceHandle?: string | null;
    targetHandle?: string | null;
    sourceNodeType?: string | null;
    targetNodeType?: string | null;
  },
  existingEdges: Array<{
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
  }> = []
): ConnectionValidationResult {
  if (!connection.source || !connection.target || connection.source === connection.target) {
    return {
      valid: false,
      reason: 'Connections must join two distinct nodes.',
      sourceType: 'any',
      targetType: 'any',
      label: 'flow',
    };
  }

  const srcPort = parseTypedHandle(connection.sourceHandle);
  const tgtPort = parseTypedHandle(connection.targetHandle);

  // Execution flow pins: exec-step:<stepId> / exec-out* -> exec-in
  const isSrcExec =
    srcPort.role === 'exec-out' ||
    srcPort.role === 'exec-step' ||
    srcPort.role.startsWith('exec-out-');
  const isTgtExec = tgtPort.role === 'exec-in';
  if (isSrcExec || isTgtExec) {
    if (isSrcExec && isTgtExec) {
      return {
        valid: true,
        sourceType: 'any',
        targetType: 'any',
        label: 'exec',
      };
    }
    return {
      valid: false,
      reason: 'Execution pins (⚡) can only connect to execution input pins (exec-in).',
      sourceType: srcPort.dataType,
      targetType: tgtPort.dataType,
      label: 'exec',
    };
  }

  const isTargetSystemOrSubsystem =
    connection.targetNodeType === 'systemNode' ||
    connection.targetNodeType === 'subsystemNode' ||
    connection.targetNodeType === 'system' ||
    connection.targetNodeType === 'subsystem';

  if (isTargetSystemOrSubsystem && (tgtPort.role === 'in-cap' || tgtPort.role === 'in-ctx')) {
    return {
      valid: false,
      reason:
        tgtPort.role === 'in-cap'
          ? 'System and Subsystem nodes own capabilities natively and do not accept runtime capability inputs.'
          : 'System and Subsystem nodes do not accept runtime context inputs.',
      sourceType: srcPort.dataType,
      targetType: 'any',
      label: tgtPort.role === 'in-cap' ? 'capabilities' : 'context',
    };
  }

  // Context input accepts Sticky Notes (out-ctx), branching outputs (out-*), or generic 'any'
  if (tgtPort.role === 'in-ctx') {
    if (
      srcPort.role !== 'out-ctx' &&
      !/^out-\d+$/.test(srcPort.role) &&
      srcPort.role !== 'out' &&
      srcPort.role !== 'default'
    ) {
      return {
        valid: false,
        reason: 'Context input expects a Sticky Note, Context output, or Branching output.',
        sourceType: srcPort.dataType,
        targetType: 'any',
        label: 'context',
      };
    }
    return {
      valid: true,
      sourceType: srcPort.dataType,
      targetType: 'any',
      label: 'context',
    };
  }

  // Capabilities input accepts multi-in capability or branching streams
  if (tgtPort.role === 'in-cap') {
    return {
      valid: true,
      sourceType: srcPort.dataType,
      targetType: 'any',
      label: 'capabilities',
    };
  }

  // Typed Input port is strictly single-in and type-checked
  if (tgtPort.role === 'in-typed') {
    const alreadyConnected = existingEdges.some(
      (e) =>
        e.target === connection.target &&
        (e.targetHandle === connection.targetHandle ||
          parseTypedHandle(e.targetHandle).role === 'in-typed')
    );
    if (alreadyConnected) {
      return {
        valid: false,
        reason: 'Typed Input is single-in and already connected. Remove the existing wire or insert a Multi-In Selector.',
        sourceType: srcPort.dataType,
        targetType: tgtPort.dataType,
        label: tgtPort.dataType,
      };
    }
  }

  // Field Break whole-input and individual field-in.* handles are single-in per handle ID
  if (tgtPort.role === 'in-whole' || tgtPort.role.startsWith('field-in.')) {
    const alreadyConnected = existingEdges.some(
      (e) =>
        e.target === connection.target &&
        (e.targetHandle || '') === (connection.targetHandle || '')
    );
    if (alreadyConnected) {
      return {
        valid: false,
        reason: `Port "${tgtPort.role}" is single-in and already connected. Remove the existing wire first.`,
        sourceType: srcPort.dataType,
        targetType: tgtPort.dataType,
        label: tgtPort.dataType,
      };
    }
  }

  if (!arePortTypesCompatible(srcPort.dataType, tgtPort.dataType)) {
    return {
      valid: false,
      reason: `Incompatible typed connection: ${srcPort.dataType} output cannot connect to ${tgtPort.dataType} input.`,
      sourceType: srcPort.dataType,
      targetType: tgtPort.dataType,
      label: srcPort.dataType,
    };
  }

  const label =
    srcPort.dataType !== 'any'
      ? srcPort.dataType
      : tgtPort.dataType !== 'any'
        ? tgtPort.dataType
        : 'flow';

  return {
    valid: true,
    sourceType: srcPort.dataType,
    targetType: tgtPort.dataType,
    label,
  };
}

export interface EvalEvaluationResult {
  status: EvalStatus;
  outputReleased: boolean;
  outputValue: string | null;
  reason: string;
}

export function evaluateEvalNode(input: {
  sourceValue?: string | null;
  expectedValue?: string | null;
  evaluatorScript?: string | null;
}): EvalEvaluationResult {
  const rawSource = input.sourceValue ?? '';
  const source = String(rawSource).trim();
  const expected = String(input.expectedValue ?? '').trim();
  const script = String(input.evaluatorScript ?? '').trim();

  if (!source) {
    return {
      status: 'pending',
      outputReleased: false,
      outputValue: null,
      reason: 'Awaiting upstream typed source output.',
    };
  }

  let passed = false;
  let reason = '';

  const lowerScript = script.toLowerCase();
  if (!script || lowerScript === 'equals' || lowerScript === 'exact') {
    passed = expected ? source === expected : source.length > 0;
    reason = passed
      ? 'Source output matched expected target.'
      : `Expected "${expected}", got "${source}".`;
  } else if (lowerScript === 'nonempty' || lowerScript === 'present') {
    passed = source.length > 0;
    reason = passed ? 'Source output is non-empty.' : 'Source output is empty.';
  } else if (lowerScript.startsWith('contains:')) {
    const needle = script.slice('contains:'.length).trim();
    passed = source.includes(needle);
    reason = passed ? `Contains "${needle}".` : `Missing substring "${needle}".`;
  } else if (lowerScript === 'contains') {
    passed = expected ? source.includes(expected) : source.length > 0;
    reason = passed ? `Contains "${expected}".` : `Missing substring "${expected}".`;
  } else if (lowerScript.startsWith('regex:')) {
    const pattern = script.slice('regex:'.length).trim();
    try {
      const re = new RegExp(pattern);
      passed = re.test(source);
      reason = passed ? `Matched /${pattern}/.` : `Did not match /${pattern}/.`;
    } catch {
      passed = false;
      reason = `Invalid regex predicate: ${pattern}`;
    }
  } else if (lowerScript.startsWith('gt:')) {
    const threshold = Number(script.slice('gt:'.length).trim());
    const num = Number(source);
    passed = Number.isFinite(num) && Number.isFinite(threshold) && num > threshold;
    reason = passed ? `${num} > ${threshold}.` : `${source} is not > ${threshold}.`;
  } else if (lowerScript.startsWith('gte:')) {
    const threshold = Number(script.slice('gte:'.length).trim());
    const num = Number(source);
    passed = Number.isFinite(num) && Number.isFinite(threshold) && num >= threshold;
    reason = passed ? `${num} >= ${threshold}.` : `${source} is not >= ${threshold}.`;
  } else if (lowerScript.startsWith('js:') || /\breturn\b/.test(script)) {
    const jsBody = lowerScript.startsWith('js:') ? script.slice(3).trim() : script;
    let parsedValue: unknown = rawSource;
    if (typeof rawSource === 'string') {
      const trimmed = rawSource.trim();
      if (
        (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))
      ) {
        try {
          parsedValue = JSON.parse(trimmed);
        } catch {
          parsedValue = rawSource;
        }
      } else if (trimmed === 'true') {
        parsedValue = true;
      } else if (trimmed === 'false') {
        parsedValue = false;
      } else if (trimmed !== '' && Number.isFinite(Number(trimmed))) {
        parsedValue = Number(trimmed);
      }
    }
    const execRes = executeSandboxedScript(jsBody, {
      timeoutMs: 150,
      maxSteps: 10_000,
      context: {
        value: parsedValue,
        source,
        rawSource,
        expected,
      },
    });
    if (!execRes.ok) {
      passed = false;
      reason = `Evaluator JS error: ${execRes.error || 'execution failed'}`;
    } else {
      passed = Boolean(execRes.value);
      reason = passed
        ? 'JS evaluator predicate passed.'
        : `JS evaluator predicate returned ${String(execRes.value)}.`;
    }
  } else {
    passed = expected ? source === expected : source.length > 0;
    reason = passed ? 'Predicate passed.' : 'Predicate did not pass.';
  }

  return {
    status: passed ? 'pass' : 'fail',
    outputReleased: passed,
    outputValue: passed ? String(rawSource) : null,
    reason,
  };
}
