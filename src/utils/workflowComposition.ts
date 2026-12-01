import type {
  CapabilityRecord,
  CustomEdgeItem,
  WorkflowAspectNodeItem,
  WorkflowCapabilityNodeItem,
  WorkflowDefinition,
  WorkflowSubWorkflowNodeItem,
} from '../types/substrate';

export function wouldCreateWorkflowCycle(
  parentWorkflowId: string,
  candidateChildWorkflowId: string,
  allSubWorkflowNodes: WorkflowSubWorkflowNodeItem[]
): boolean {
  if (!parentWorkflowId || !candidateChildWorkflowId) return false;
  if (parentWorkflowId === candidateChildWorkflowId) return true;

  const adj = new Map<string, string[]>();
  for (const node of allSubWorkflowNodes) {
    const list = adj.get(node.workflowId) ?? [];
    list.push(node.targetWorkflowId);
    adj.set(node.workflowId, list);
  }

  const visited = new Set<string>();
  const queue: string[] = [candidateChildWorkflowId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (curr === parentWorkflowId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const nextId of adj.get(curr) ?? []) {
      if (!visited.has(nextId)) {
        queue.push(nextId);
      }
    }
  }
  return false;
}

export function getCallableWorkflowOptions(
  currentWorkflowId: string,
  allWorkflows: WorkflowDefinition[],
  allSubWorkflowNodes: WorkflowSubWorkflowNodeItem[]
): WorkflowDefinition[] {
  return allWorkflows.filter(
    (wf) =>
      wf.id !== currentWorkflowId &&
      !wouldCreateWorkflowCycle(currentWorkflowId, wf.id, allSubWorkflowNodes)
  );
}

export interface SubWorkflowPortSpec {
  id: string;
  label: string;
  kind: 'workflow' | 'mcp' | 'api' | 'scripts' | 'repo' | 'skills';
}

export interface SubWorkflowSummary {
  inputPorts: SubWorkflowPortSpec[];
  outputPorts: SubWorkflowPortSpec[];
  capabilityCount: number;
  aspectCount: number;
  nestedWorkflowCount: number;
  stepLabels: string[];
}

export function deriveSubWorkflowPorts(params: {
  targetWorkflowId: string;
  capNodes: WorkflowCapabilityNodeItem[];
  aspectNodes: WorkflowAspectNodeItem[];
  subWorkflowNodes: WorkflowSubWorkflowNodeItem[];
  capabilitiesBySlug: Map<string, CapabilityRecord>;
}): SubWorkflowSummary {
  const { targetWorkflowId, capNodes, aspectNodes, subWorkflowNodes, capabilitiesBySlug } = params;
  const targetCaps = capNodes.filter((n) => n.workflowId === targetWorkflowId);
  const targetAspects = aspectNodes.filter((n) => n.workflowId === targetWorkflowId);
  const targetNested = subWorkflowNodes.filter((n) => n.workflowId === targetWorkflowId);

  const inputPorts: SubWorkflowPortSpec[] = [{ id: 'wf-in:input', label: 'Input', kind: 'workflow' }];
  const outputPorts: SubWorkflowPortSpec[] = [
    { id: 'wf-out:output', label: 'Output', kind: 'workflow' },
  ];

  const seenIn = new Set<string>(['wf-in:input']);
  const seenOut = new Set<string>(['wf-out:output']);

  for (const aspect of targetAspects) {
    for (const inp of aspect.inputs) {
      const id = `wf-in:${inp}`;
      if (!seenIn.has(id) && inputPorts.length < 4) {
        seenIn.add(id);
        inputPorts.push({ id, label: inp, kind: aspect.aspectKind });
      }
    }
    for (const out of aspect.outputs) {
      const id = `wf-out:${out}`;
      if (!seenOut.has(id) && outputPorts.length < 4) {
        seenOut.add(id);
        outputPorts.push({ id, label: out, kind: aspect.aspectKind });
      }
    }
  }

  for (const cn of targetCaps) {
    const cap = capabilitiesBySlug.get(cn.capabilitySlug);
    if (!cap) continue;
    if (cap.endpoints.length > 0 && !seenIn.has('wf-in:api') && inputPorts.length < 4) {
      seenIn.add('wf-in:api');
      inputPorts.push({ id: 'wf-in:api', label: 'API', kind: 'api' });
    }
    if (cap.scripts.length > 0 && !seenOut.has('wf-out:scripts') && outputPorts.length < 4) {
      seenOut.add('wf-out:scripts');
      outputPorts.push({ id: 'wf-out:scripts', label: 'Scripts', kind: 'scripts' });
    }
  }

  const stepLabels = [
    ...targetCaps.map((c) => c.label || c.capabilitySlug),
    ...targetNested.map((nw) => nw.label),
  ];

  return {
    inputPorts,
    outputPorts,
    capabilityCount: targetCaps.length,
    aspectCount: targetAspects.length,
    nestedWorkflowCount: targetNested.length,
    stepLabels,
  };
}

export function cascadeDeleteWorkflowSubNodes(params: {
  deletedWorkflowId: string;
  subWorkflowNodes: WorkflowSubWorkflowNodeItem[];
  customEdges: CustomEdgeItem[];
}): {
  subWorkflowNodes: WorkflowSubWorkflowNodeItem[];
  customEdges: CustomEdgeItem[];
} {
  const removedNodeIds = new Set<string>();
  const remainingSubNodes = params.subWorkflowNodes.filter((n) => {
    const shouldRemove =
      n.workflowId === params.deletedWorkflowId ||
      n.targetWorkflowId === params.deletedWorkflowId;
    if (shouldRemove) removedNodeIds.add(n.id);
    return !shouldRemove;
  });

  const deletedScopeKey = `workflow:${params.deletedWorkflowId}`;
  const remainingEdges = params.customEdges.filter(
    (e) =>
      e.scopeKey !== deletedScopeKey &&
      !removedNodeIds.has(e.source) &&
      !removedNodeIds.has(e.target)
  );

  return {
    subWorkflowNodes: remainingSubNodes,
    customEdges: remainingEdges,
  };
}
