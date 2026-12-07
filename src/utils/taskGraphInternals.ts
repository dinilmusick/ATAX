import type { Edge } from '@xyflow/react';
import type {
  AttachedCapabilityItem,
  CapabilityRecord,
  EvalNodeItem,
  GroupingBoxItem,
  ObjectVariableItem,
  PortDataType,
  ScriptNodeItem,
  StickyNoteItem,
  TaskChecklistStepItem,
  TaskCheckpointSummary,
  TaskGraphNodeData,
  TaskWorkflowRunResult,
} from '../types/substrate';
import type { HumanTaskWorkspaceView } from './humanTaskWorkspace';

export const TASK_CHECKLIST_NODE_SIZE = { width: 500, height: 390 };
export const TASK_HEARTBEAT_NODE_SIZE = { width: 320, height: 156 };

export interface TaskChecklistNodeData extends Record<string, unknown> {
  id: string;
  task: TaskGraphNodeData;
  humanWorkspace: HumanTaskWorkspaceView | null;
  steps: TaskChecklistStepItem[];
  availableCapabilities: Array<{ slug: string; name: string }>;
  availableScripts: ScriptNodeItem[];
  loadingWorkspace?: boolean;
  workspaceError?: string | null;
  onRefreshWorkspace?: () => void;
  onTaskMutated?: () => void;
  onAddStep?: (input: {
    title: string;
    capabilitySlugs?: string[];
    scriptNodeIds?: string[];
    links?: Array<{ label: string; url: string }>;
  }) => void;
  onUpdateStep?: (stepId: string, patch: Partial<TaskChecklistStepItem>) => void;
  onToggleStep?: (stepId: string) => void;
  onDeleteStep?: (stepId: string) => void;
  onRunScript?: (scriptId: string) => void;
  onCreateScriptForStep?: (stepId: string, stepTitle: string) => void;
  onRunTaskWorkflow?: () => void;
  onRunStepWorkflow?: (stepId: string) => void;
  onToggleCompiledCode?: () => void;
  isWorkflowRunning?: boolean;
  lastWorkflowRun?: TaskWorkflowRunResult | null;
  customBodyColor?: string;
}

export interface TaskInternalProjectionInput {
  task: TaskGraphNodeData;
  scopeKey: string;
  humanWorkspace?: HumanTaskWorkspaceView | null;
  capabilitiesCatalog?: CapabilityRecord[];
  parentPortVars?: ObjectVariableItem[];
  existingNotes?: StickyNoteItem[];
  existingGroupBoxes?: GroupingBoxItem[];
  existingVariables?: ObjectVariableItem[];
  existingAttachedCaps?: AttachedCapabilityItem[];
  existingEvalNodes?: EvalNodeItem[];
}

export interface TaskInternalProjectionResult {
  groupBoxes: GroupingBoxItem[];
  stickyNotes: StickyNoteItem[];
  attachedCapabilities: AttachedCapabilityItem[];
  objectVariables: ObjectVariableItem[];
  evalNodes: EvalNodeItem[];
  checklistNode: {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
    task: TaskGraphNodeData;
    humanWorkspace: HumanTaskWorkspaceView | null;
  };
  edges: Edge[];
}

function mapCheckpointStatus(status: TaskCheckpointSummary['status']): 'pass' | 'fail' | 'pending' {
  if (status === 'passed') return 'pass';
  if (status === 'failed') return 'fail';
  return 'pending';
}

export function getTaskChecklistNodeId(taskId: string): string {
  return `task-checklist:${taskId}`;
}

export function isProjectedTaskInternalNodeId(id: string, taskId: string): boolean {
  return id === getTaskChecklistNodeId(taskId) || id.startsWith(`task-internal:${taskId}:`);
}

function isActivelyRunningState(task: TaskGraphNodeData): boolean {
  const s = task.execution?.activityState;
  return s === 'agent_active' || s === 'human_active' || s === 'both_active';
}

export function resolveContextNoteTelemetry(
  task: TaskGraphNodeData | null | undefined,
  note: Pick<StickyNoteItem, 'id' | 'name' | 'sourceNoteId' | 'isHeartbeat'>
): { usageCount: number; isActive: boolean } {
  const exec = task?.execution;
  if (!exec) return { usageCount: 0, isActive: false };

  const running = isActivelyRunningState(task);
  if (note.isHeartbeat) {
    const count = exec.heartbeatCount ?? (exec.heartbeat?.heartbeatAt ? 1 : 0);
    const active = Boolean(running && exec.heartbeat?.heartbeatAt && !exec.heartbeat?.stale);
    return { usageCount: count, isActive: active };
  }

  const counts = exec.contextUsageCounts || {};
  const idCount = counts[note.id] || (note.sourceNoteId ? counts[note.sourceNoteId] || 0 : 0);
  const nameKey = note.name ? `name:${note.name.trim().toLowerCase()}` : '';
  const nameCount = nameKey ? counts[nameKey] || 0 : 0;

  let kindCount = 0;
  if (note.id.endsWith(':instructions')) {
    kindCount = counts['kind:instructions'] || 0;
  } else if (note.id.endsWith(':context')) {
    kindCount = (counts['kind:context'] || 0) + (counts.__default_context__ || 0);
  } else if (note.id.includes(':resource:')) {
    kindCount = counts['kind:resource'] || 0;
  }

  const usageCount = Math.max(idCount, nameCount, kindCount);

  const activeById = Boolean(
    exec.activeContextNodeId &&
      (exec.activeContextNodeId === note.id ||
        (note.sourceNoteId && exec.activeContextNodeId === note.sourceNoteId))
  );
  const activeByName = Boolean(
    exec.activeContextName &&
      note.name &&
      exec.activeContextName.trim().toLowerCase() === note.name.trim().toLowerCase()
  );

  return {
    usageCount,
    isActive: Boolean(running && (activeById || activeByName)),
  };
}

export function resolveCapabilityTelemetry(
  task: TaskGraphNodeData | null | undefined,
  cap: Pick<AttachedCapabilityItem, 'targetId' | 'targetSlug' | 'title'>
): { usageCount: number; isActive: boolean } {
  const exec = task?.execution;
  if (!exec) return { usageCount: 0, isActive: false };

  const candidates = [cap.targetSlug, cap.targetId, cap.title]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map((v) => v.trim().toLowerCase());

  const counts = exec.capabilityUsageCounts || {};
  let usageCount = 0;
  for (const key of candidates) {
    if (typeof counts[key] === 'number' && counts[key] > usageCount) {
      usageCount = counts[key];
    }
  }

  const matchedCapEnv = (exec.capabilities || []).find((c) => {
    const slugLower = c.capabilitySlug.trim().toLowerCase();
    const nameLower = c.capabilityName.trim().toLowerCase();
    return candidates.includes(slugLower) || candidates.includes(nameLower);
  });

  if (matchedCapEnv && typeof matchedCapEnv.usageCount === 'number') {
    usageCount = Math.max(usageCount, matchedCapEnv.usageCount);
  }

  const running = isActivelyRunningState(task);
  const activeSlugLower = exec.activeCapabilitySlug?.trim().toLowerCase() || null;
  const activeBySlug = Boolean(
    running && activeSlugLower && candidates.includes(activeSlugLower)
  );
  const activeByEnv = Boolean(running && matchedCapEnv?.active);

  return {
    usageCount,
    isActive: activeBySlug || activeByEnv,
  };
}

export function buildTaskInternalProjection(
  input: TaskInternalProjectionInput
): TaskInternalProjectionResult {
  const {
    task,
    scopeKey,
    humanWorkspace = null,
    capabilitiesCatalog = [],
    parentPortVars = [],
    existingAttachedCaps = [],
    existingVariables = [],
  } = input;

  const prefix = `task-internal:${task.id}`;
  const checklistId = getTaskChecklistNodeId(task.id);
  const checklistX = 636;
  const checklistY = 204;
  const outputType: PortDataType = task.outputType || 'any';
  const running = isActivelyRunningState(task);
  const exec = task.execution;

  const groupBoxes: GroupingBoxItem[] = [];
  const stickyNotes: StickyNoteItem[] = [];
  const attachedCapabilities: AttachedCapabilityItem[] = [];
  const objectVariables: ObjectVariableItem[] = [];
  const evalNodes: EvalNodeItem[] = [];

  // 1. Left Column: Task Instructions, Context, and Resources inside a Context & Brief Frame
  const ctxNotesToBuild: Array<{
    id: string;
    name: string;
    text: string;
    color: string;
    height: number;
  }> = [];

  const instructionsText =
    humanWorkspace?.workspace?.instructions ||
    task.humanWorkspace?.instructions ||
    task.description ||
    `Complete "${task.title}" (${task.readableKey}).`;

  ctxNotesToBuild.push({
    id: `${prefix}:instructions`,
    name: task.executionActorType === 'human' ? 'Instructions' : 'Task Objective',
    text: instructionsText,
    color: '#FEF08A',
    height: 158,
  });

  const contextLines: string[] = [];
  if (humanWorkspace?.workspace?.context) {
    contextLines.push(humanWorkspace.workspace.context);
  } else if (
    task.description &&
    humanWorkspace?.workspace?.instructions &&
    task.description.trim() !== humanWorkspace.workspace.instructions.trim()
  ) {
    contextLines.push(task.description.trim());
  }
  if (task.contextLimit) {
    contextLines.push(
      `Context budget: ${task.contextLimit.usedTokens.toLocaleString()} / ${task.contextLimit.maxTokens.toLocaleString()} tokens`
    );
  }
  if (task.inputs.length > 0 || task.outputs.length > 0) {
    if (task.inputs.length > 0) contextLines.push(`Inputs: ${task.inputs.join(', ')}`);
    if (task.outputs.length > 0) contextLines.push(`Outputs: ${task.outputs.join(', ')}`);
  }

  if (contextLines.length > 0) {
    ctxNotesToBuild.push({
      id: `${prefix}:context`,
      name: 'Task Context',
      text: contextLines.join('\n\n'),
      color: '#BAE6FD',
      height: 152,
    });
  }

  const resources =
    humanWorkspace?.workspace?.resources ||
    task.humanWorkspace?.resources ||
    [];
  resources.forEach((res, idx) => {
    const body = res.description ? `${res.url}\n\n${res.description}` : res.url;
    ctxNotesToBuild.push({
      id: `${prefix}:resource:${idx}`,
      name: res.label || `Resource ${idx + 1}`,
      text: body,
      color: '#E9D5FF',
      height: 142,
    });
  });

  let noteY = 74;
  for (const spec of ctxNotesToBuild) {
    const tel = resolveContextNoteTelemetry(task, {
      id: spec.id,
      name: spec.name,
      isHeartbeat: false,
    });
    stickyNotes.push({
      id: spec.id,
      scopeKey,
      name: spec.name,
      text: spec.text,
      color: spec.color,
      x: 42,
      y: noteY,
      width: 276,
      height: spec.height,
      readOnly: true,
      taskId: task.id,
      usageCount: tel.usageCount,
    });
    noteY += spec.height + 24;
  }

  groupBoxes.push({
    id: `${prefix}:ctx-frame`,
    scopeKey,
    title: 'Context & Brief',
    color: '#F59E0B',
    x: 20,
    y: 24,
    width: 320,
    height: Math.max(240, noteY - 24 + 12),
  });

  // 2. Top-Center Heartbeat Sticky Note (shows live task status & heartbeat for both Agent & Human tasks)
  const hb = exec?.heartbeat;
  const hbAt = hb?.heartbeatAt || task.occupancy.heartbeatAt || null;
  const leaseStatusLabel =
    task.occupancy.leaseState === 'lease_valid'
      ? `Leased (${task.occupancy.agentDisplayLabel || 'actor'})`
      : task.occupancy.leaseState === 'lease_expired'
        ? 'Lease expired'
        : 'Open socket';
  const statusHeader = `Status: ${task.status.toUpperCase()} · Verify: ${task.verificationStatus.toUpperCase()} · ${leaseStatusLabel}`;
  const hbDetail =
    hb?.text ||
    task.occupancy.currentStep ||
    (task.occupancy.leaseState === 'lease_valid'
      ? `Active execution on ${task.readableKey}`
      : 'Awaiting step execution');
  const hbText = `${statusHeader}\n${hbDetail}`;
  const hbNoteId = hb?.noteId || `heartbeat-note:${task.id}`;
  const hbCount = exec?.heartbeatCount ?? (hbAt ? 1 : 0);

  stickyNotes.push({
    id: hbNoteId,
    scopeKey,
    name: task.executionActorType === 'human' ? 'Human Heartbeat' : 'Agent Heartbeat',
    text: hbText,
    color: '#BBF7D0',
    x: checklistX + Math.round((TASK_CHECKLIST_NODE_SIZE.width - TASK_HEARTBEAT_NODE_SIZE.width) / 2),
    y: 24,
    width: TASK_HEARTBEAT_NODE_SIZE.width,
    height: TASK_HEARTBEAT_NODE_SIZE.height,
    isHeartbeat: true,
    readOnly: true,
    heartbeatAt: hbAt,
    taskId: task.id,
    usageCount: hbCount,
  });

  // 3. Mid-Left Column: Required Capabilities & Input Port Variable (detached handleless nodes)
  const existingCapSlugsInScope = new Set(
    existingAttachedCaps
      .filter((ac) => ac.scopeKey === scopeKey)
      .flatMap((ac) => [ac.targetId, ac.targetSlug].filter((v): v is string => Boolean(v)))
      .map((v) => v.toLowerCase())
  );

  const rawCapabilitySlugs: Array<{
    slug: string;
    title?: string;
    description?: string;
    usageCount?: number;
    isActive?: boolean;
  }> = [];
  const seenSlugs = new Set<string>();

  for (const capEnv of exec?.capabilities || []) {
    const norm = capEnv.capabilitySlug?.trim().toLowerCase();
    if (!norm || seenSlugs.has(norm)) continue;
    seenSlugs.add(norm);
    rawCapabilitySlugs.push({
      slug: capEnv.capabilitySlug,
      title: capEnv.capabilityName || capEnv.capabilitySlug,
      description: `${capEnv.environmentKind} · ${capEnv.isolationBoundary}`,
      usageCount: capEnv.usageCount,
      isActive: capEnv.active,
    });
  }
  for (const toolSlug of task.toolsAvailable || []) {
    const norm = toolSlug?.trim().toLowerCase();
    if (!norm || seenSlugs.has(norm)) continue;
    seenSlugs.add(norm);
    rawCapabilitySlugs.push({ slug: toolSlug });
  }

  let midLeftY = 24;
  rawCapabilitySlugs.forEach((entry, idx) => {
    if (existingCapSlugsInScope.has(entry.slug.toLowerCase())) return;
    const match = capabilitiesCatalog.find(
      (c) =>
        c.slug.toLowerCase() === entry.slug.toLowerCase() ||
        c.id.toLowerCase() === entry.slug.toLowerCase()
    );
    const capNodeId = `${prefix}:cap:${idx}:${entry.slug}`;
    const candidateCap: AttachedCapabilityItem = {
      id: capNodeId,
      scopeKey,
      kind: 'capability',
      targetId: match?.id || entry.slug,
      targetSlug: match?.slug || entry.slug,
      title: match?.name || entry.title || entry.slug,
      description: match?.description || entry.description || `Capability ${entry.slug}`,
      x: 376,
      y: midLeftY,
    };
    const tel = resolveCapabilityTelemetry(task, candidateCap);
    attachedCapabilities.push({
      ...candidateCap,
      usageCount: Math.max(entry.usageCount ?? 0, tel.usageCount),
      isActive: Boolean(entry.isActive || tel.isActive),
    });
    midLeftY += 132;
  });

  const existingVarKeysInScope = new Set(
    existingVariables
      .filter((v) => v.scopeKey === scopeKey && v.operation !== 'definition' && v.variableKey)
      .map((v) => v.variableKey as string)
  );

  const inputPortDef = parentPortVars.find((v) => v.portBinding === 'input');
  if (inputPortDef && (!inputPortDef.variableKey || !existingVarKeysInScope.has(inputPortDef.variableKey))) {
    const varInId = `${prefix}:var-in`;
    const inputCount = exec?.variableUsageCounts?.input ?? 0;
    objectVariables.push({
      ...inputPortDef,
      id: varInId,
      scopeKey,
      operation: 'get',
      x: 376,
      y: Math.max(midLeftY + 12, 204),
      usageCount: inputCount,
      isActiveUsage: Boolean(running && inputCount > 0),
    });
  }

  // 4. Right Column: Execution Feed, Checkpoints / Eval Gates & Output Port Variable (NO subtasks, NO edges)
  const execLog = exec?.executionLog || [];
  let rightY = 24;
  if (execLog.length > 0) {
    const logLines = execLog.slice(0, 5).map((entry) => {
      const tag = entry.category.replace(/_/g, ' ');
      return `[${tag}] ${entry.message}`;
    });
    stickyNotes.push({
      id: `${prefix}:exec-log`,
      scopeKey,
      name: 'Execution Feed',
      text: logLines.join('\n'),
      color: '#BBF7D0',
      x: 1180,
      y: rightY,
      width: 290,
      height: 156,
      readOnly: true,
      taskId: task.id,
      usageCount: execLog.length,
    });
    rightY += 180;
  }

  const checkpoints = task.checkpoints || [];
  const evalCountsByPred = exec?.evalPredicateCounts || {};
  const totalEvalCount = exec?.evalUsageCount ?? 0;

  if (checkpoints.length > 0) {
    checkpoints.forEach((cp, idx) => {
      const evalId = `${prefix}:eval:cp:${idx}:${cp.parameterId}`;
      const predCount =
        evalCountsByPred[(cp.predicateKey || '').toLowerCase()] ??
        evalCountsByPred[(cp.parameterId || '').toLowerCase()] ??
        (cp.status === 'passed' ? 1 : 0);
      evalNodes.push({
        id: evalId,
        scopeKey,
        title: cp.predicateKey || `Checkpoint ${idx + 1}`,
        sourceType: outputType,
        expectedValue: cp.objective || 'verified',
        evaluatorScript: task.evalScript || 'nonempty',
        lastStatus: mapCheckpointStatus(cp.status),
        x: 1180,
        y: rightY,
        usageCount: Math.max(predCount, totalEvalCount > 0 && idx === 0 ? totalEvalCount : 0),
        isActiveUsage: Boolean(
          running && exec?.executionLog?.[0] && (exec.executionLog[0].category === 'verification' || exec.executionLog[0].category === 'evidence')
        ),
      });
      rightY += 170;
    });
  } else {
    // Always project a core Task Evaluator gate so every task is evaluatable & debuggable
    const evalId = `${prefix}:eval:script`;
    evalNodes.push({
      id: evalId,
      scopeKey,
      title: 'Task Evaluator Gate',
      sourceType: outputType,
      expectedValue: task.humanWorkspace?.resultPrompt || 'verified output',
      evaluatorScript: task.evalScript && task.evalScript.trim() ? task.evalScript : 'nonempty',
      lastStatus:
        task.verificationStatus === 'passed'
          ? 'pass'
          : task.verificationStatus === 'failed'
            ? 'fail'
            : 'pending',
      x: 1180,
      y: rightY,
      usageCount: totalEvalCount,
      isActiveUsage: Boolean(
        running && exec?.executionLog?.[0] && (exec.executionLog[0].category === 'verification' || exec.executionLog[0].category === 'evidence')
      ),
    });
    rightY += 170;
  }

  const outputPortDef = parentPortVars.find((v) => v.portBinding === 'output');
  if (outputPortDef && (!outputPortDef.variableKey || !existingVarKeysInScope.has(outputPortDef.variableKey))) {
    const varOutId = `${prefix}:var-out`;
    const outputCount = exec?.variableUsageCounts?.output ?? 0;
    objectVariables.push({
      ...outputPortDef,
      id: varOutId,
      scopeKey,
      operation: 'set',
      x: 1180,
      y: Math.max(rightY + 12, 204),
      usageCount: outputCount,
      isActiveUsage: Boolean(running && outputCount > 0),
    });
  }

  return {
    groupBoxes,
    stickyNotes,
    attachedCapabilities,
    objectVariables,
    evalNodes,
    checklistNode: {
      id: checklistId,
      x: checklistX,
      y: checklistY,
      width: TASK_CHECKLIST_NODE_SIZE.width,
      height: TASK_CHECKLIST_NODE_SIZE.height,
      task,
      humanWorkspace,
    },
    edges: [],
  };
}
