import type { Edge } from '@xyflow/react';
import { MarkerType } from '@xyflow/react';
import type {
  AttachedCapabilityItem,
  CapabilityRecord,
  EvalNodeItem,
  GroupingBoxItem,
  ObjectVariableItem,
  PortDataType,
  StickyNoteItem,
  TaskCheckpointSummary,
  TaskExecutionActorType,
  TaskGraphNodeData,
} from '../types/substrate';
import type { HumanTaskWorkspaceView } from './humanTaskWorkspace';

export const TASK_WORKBENCH_NODE_SIZE = { width: 410, height: 356 };
export const AGENT_WORKBENCH_NODE_SIZE = { width: 404, height: 292 };

export function getTaskWorkbenchNodeSize(
  actorType: TaskExecutionActorType | string | undefined
): { width: number; height: number } {
  return actorType === 'human' ? TASK_WORKBENCH_NODE_SIZE : AGENT_WORKBENCH_NODE_SIZE;
}

export interface TaskWorkbenchNodeData extends Record<string, unknown> {
  id: string;
  task: TaskGraphNodeData;
  humanWorkspace: HumanTaskWorkspaceView | null;
  loadingWorkspace?: boolean;
  workspaceError?: string | null;
  onRefreshWorkspace?: () => void;
  onTaskMutated?: () => void;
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
  workbenchNode: {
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

function makeInternalEdge(
  id: string,
  source: string,
  target: string,
  sourceHandle: string,
  targetHandle: string,
  color: string,
  label?: string
): Edge {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
    type: 'smoothstep',
    label,
    style: { stroke: color, strokeWidth: 1.75, opacity: 0.78 },
    labelStyle: label ? { fill: '#D8CFC2', fontSize: 10, fontFamily: 'monospace' } : undefined,
    labelBgStyle: label ? { fill: '#18100D', fillOpacity: 0.85 } : undefined,
    markerEnd: {
      type: MarkerType.ArrowClosed,
      color,
      width: 13,
      height: 13,
    },
  };
}

export function getTaskWorkbenchNodeId(taskId: string): string {
  return `task-workbench:${taskId}`;
}

export function isProjectedTaskInternalNodeId(id: string, taskId: string): boolean {
  return id === getTaskWorkbenchNodeId(taskId) || id.startsWith(`task-internal:${taskId}:`);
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

  let matchedCapEnv = (exec.capabilities || []).find((c) => {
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
  const workbenchId = getTaskWorkbenchNodeId(task.id);
  const workbenchSize = getTaskWorkbenchNodeSize(task.executionActorType);
  const workbenchX = 680;
  const workbenchY = 90;
  const inputType: PortDataType = task.inputType || 'any';
  const outputType: PortDataType = task.outputType || 'any';
  const running = isActivelyRunningState(task);
  const exec = task.execution;

  const groupBoxes: GroupingBoxItem[] = [];
  const stickyNotes: StickyNoteItem[] = [];
  const attachedCapabilities: AttachedCapabilityItem[] = [];
  const objectVariables: ObjectVariableItem[] = [];
  const evalNodes: EvalNodeItem[] = [];
  const edges: Edge[] = [];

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
      width: 268,
      height: spec.height,
      readOnly: true,
      taskId: task.id,
      usageCount: tel.usageCount,
    });
    edges.push(
      makeInternalEdge(
        `${prefix}:edge:${spec.id}->wb`,
        spec.id,
        workbenchId,
        'out-ctx:context',
        'in-ctx:context',
        '#FBBF24'
      )
    );
    noteY += spec.height + 24;
  }

  groupBoxes.push({
    id: `${prefix}:ctx-frame`,
    scopeKey,
    title: 'Context & Brief',
    color: '#F59E0B',
    x: 20,
    y: 22,
    width: 312,
    height: Math.max(240, noteY - 22 + 12),
  });

  // 2. Heartbeat & Execution Feed notes (unified for both Agent & Human task graphs)
  const hb = exec?.heartbeat;
  const hbAt = hb?.heartbeatAt || task.occupancy.heartbeatAt || null;
  const hbText =
    hb?.text ||
    task.occupancy.currentStep ||
    (task.occupancy.leaseState === 'lease_valid'
      ? `Active lease held by ${task.occupancy.agentDisplayLabel || 'actor'}`
      : '');
  const hbNoteId = hb?.noteId || `heartbeat-note:${task.id}`;
  const hbCount = exec?.heartbeatCount ?? (hbAt ? 1 : 0);

  stickyNotes.push({
    id: hbNoteId,
    scopeKey,
    name: task.executionActorType === 'human' ? 'Human Heartbeat' : 'Agent Heartbeat',
    text: hbText,
    color: '#BBF7D0',
    x: 24,
    y: -195,
    width: 260,
    height: 152,
    isHeartbeat: true,
    readOnly: true,
    heartbeatAt: hbAt,
    taskId: task.id,
    usageCount: hbCount,
  });

  const execLog = exec?.executionLog || [];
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
      x: workbenchX + 290,
      y: -195,
      width: 310,
      height: 158,
      readOnly: true,
      taskId: task.id,
      usageCount: execLog.length,
    });
  }

  // 3. Mid-Left Column: Required Capabilities & Input Port Variable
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

  let midLeftY = 44;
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
      x: 382,
      y: midLeftY,
    };
    const tel = resolveCapabilityTelemetry(task, candidateCap);
    attachedCapabilities.push({
      ...candidateCap,
      usageCount: Math.max(entry.usageCount ?? 0, tel.usageCount),
      isActive: Boolean(entry.isActive || tel.isActive),
    });
    edges.push(
      makeInternalEdge(
        `${prefix}:edge:${capNodeId}->wb`,
        capNodeId,
        workbenchId,
        'out-cap:capabilities',
        'in-cap:capabilities',
        '#2DD4BF'
      )
    );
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
      x: 368,
      y: Math.max(midLeftY + 12, 220),
      usageCount: inputCount,
      isActiveUsage: Boolean(running && inputCount > 0),
    });
    edges.push(
      makeInternalEdge(
        `${prefix}:edge:${varInId}->wb`,
        varInId,
        workbenchId,
        `get:${inputPortDef.valueType}`,
        `in-typed:${inputType}`,
        '#14B8A6',
        inputPortDef.valueType
      )
    );
  }

  // 4. Right Column: Checkpoints / Eval Gates & Output Port Variable (NO subtasks)
  let rightY = 40;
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
        x: 1170,
        y: rightY,
        usageCount: Math.max(predCount, totalEvalCount > 0 && idx === 0 ? totalEvalCount : 0),
        isActiveUsage: Boolean(
          running && exec?.executionLog?.[0] && (exec.executionLog[0].category === 'verification' || exec.executionLog[0].category === 'evidence')
        ),
      });
      edges.push(
        makeInternalEdge(
          `${prefix}:edge:wb->${evalId}`,
          workbenchId,
          evalId,
          `out-typed:${outputType}`,
          `source-in:${outputType}`,
          '#A78BFA'
        )
      );
      rightY += 170;
    });
  } else if (task.evalScript && task.evalScript.trim()) {
    const evalId = `${prefix}:eval:script`;
    evalNodes.push({
      id: evalId,
      scopeKey,
      title: 'Acceptance Eval Gate',
      sourceType: outputType,
      expectedValue: task.humanWorkspace?.resultPrompt || 'verified output',
      evaluatorScript: task.evalScript,
      lastStatus:
        task.verificationStatus === 'passed'
          ? 'pass'
          : task.verificationStatus === 'failed'
            ? 'fail'
            : 'pending',
      x: 1170,
      y: rightY,
      usageCount: totalEvalCount,
      isActiveUsage: Boolean(
        running && exec?.executionLog?.[0] && (exec.executionLog[0].category === 'verification' || exec.executionLog[0].category === 'evidence')
      ),
    });
    edges.push(
      makeInternalEdge(
        `${prefix}:edge:wb->${evalId}`,
        workbenchId,
        evalId,
        `out-typed:${outputType}`,
        `source-in:${outputType}`,
        '#A78BFA'
      )
    );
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
      x: 1182,
      y: Math.max(rightY + 12, 220),
      usageCount: outputCount,
      isActiveUsage: Boolean(running && outputCount > 0),
    });
    edges.push(
      makeInternalEdge(
        `${prefix}:edge:wb->${varOutId}`,
        workbenchId,
        varOutId,
        `out-typed:${outputType}`,
        `set:${outputPortDef.valueType}`,
        '#F59E0B',
        outputPortDef.valueType
      )
    );
  }

  return {
    groupBoxes,
    stickyNotes,
    attachedCapabilities,
    objectVariables,
    evalNodes,
    workbenchNode: {
      id: workbenchId,
      x: workbenchX,
      y: workbenchY,
      width: workbenchSize.width,
      height: workbenchSize.height,
      task,
      humanWorkspace,
    },
    edges,
  };
}
