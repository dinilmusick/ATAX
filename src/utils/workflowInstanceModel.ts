import type {
  BranchingNodeItem,
  CustomEdgeItem,
  GroupingBoxItem,
  StickyNoteItem,
  WorkflowAspectNodeItem,
  WorkflowCapabilityNodeItem,
  WorkflowDefinition,
  WorkflowSubWorkflowNodeItem,
} from '../types/substrate';
import type {
  BrainContextWorkflowNodeData,
  FernaFurnaceWorkflowNodeData,
  HydraDriveWorkflowNodeData,
  TerraBurrowWorkflowNodeData,
} from '../components/WorkflowNodes';

export interface WorkflowGraphSnapshot {
  capNodes: WorkflowCapabilityNodeItem[];
  aspectNodes: WorkflowAspectNodeItem[];
  subWorkflowNodes: WorkflowSubWorkflowNodeItem[];
  hydraNodes: Array<HydraDriveWorkflowNodeData & { x: number; y: number }>;
  fernaNodes: Array<FernaFurnaceWorkflowNodeData & { x: number; y: number }>;
  terraNodes: Array<TerraBurrowWorkflowNodeData & { x: number; y: number }>;
  brainNodes: Array<BrainContextWorkflowNodeData & { x: number; y: number }>;
  branchingNodes: BranchingNodeItem[];
  stickyNotes: StickyNoteItem[];
  groupBoxes: GroupingBoxItem[];
  customEdges: CustomEdgeItem[];
}

export interface WorkflowHierarchyStep {
  level: 'goal' | 'module' | 'workflow_node' | 'workflow_graph' | 'graph_nodes';
  label: string;
  detail?: string;
}

export function isGoalWorkflowInstance(wf: WorkflowDefinition): boolean {
  return wf.scope === 'goal_instance' || Boolean(wf.goalId);
}

export function isReusableWorkflow(wf: WorkflowDefinition): boolean {
  return !isGoalWorkflowInstance(wf);
}

/**
 * Produces the canonical ATAX 3.0 hierarchy trail:
 * - Goal-scoped instance: Goal -> Workflow Node -> Workflow Node Graph -> Graph Nodes
 * - Reusable definition:  Techne -> Reusable Workflow -> Workflow Node Graph -> Graph Nodes
 */
export function getWorkflowHierarchyTrail(
  wf: WorkflowDefinition,
  graphNodeCount = 0
): WorkflowHierarchyStep[] {
  const nodeCountLabel = `${graphNodeCount} graph node${graphNodeCount === 1 ? '' : 's'}`;
  if (isGoalWorkflowInstance(wf)) {
    return [
      {
        level: 'goal',
        label: wf.goalTitle || wf.goalId || 'Goal',
        detail: 'Goal',
      },
      {
        level: 'workflow_node',
        label: wf.name,
        detail: 'Workflow Node',
      },
      {
        level: 'workflow_graph',
        label: `Workflow Node Graph (rev ${wf.revision ?? 1})`,
        detail: 'Workflow Node Graph',
      },
      {
        level: 'graph_nodes',
        label: nodeCountLabel,
        detail: 'Graph Nodes',
      },
    ];
  }
  return [
    {
      level: 'module',
      label: 'Techne',
      detail: 'Module',
    },
    {
      level: 'workflow_node',
      label: wf.name,
      detail: 'Reusable Workflow',
    },
    {
      level: 'workflow_graph',
      label: `Workflow Node Graph (rev ${wf.revision ?? 1})`,
      detail: 'Workflow Node Graph',
    },
    {
      level: 'graph_nodes',
      label: nodeCountLabel,
      detail: 'Graph Nodes',
    },
  ];
}

function makeClonedId(prefix: string, idx: number, suffix: string): string {
  return `${prefix}_${suffix}_${idx}`;
}

/**
 * Deep-clones all graph nodes and edges from `sourceWorkflowId` into `targetWorkflowId`
 * with freshly generated node/edge IDs so edits to one graph never mutate the other.
 */
export function cloneWorkflowGraphRecords(
  sourceWorkflowId: string,
  targetWorkflowId: string,
  snapshot: WorkflowGraphSnapshot,
  idSuffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
): WorkflowGraphSnapshot {
  const sourceScope = `workflow:${sourceWorkflowId}`;
  const targetScope = `workflow:${targetWorkflowId}`;
  const idMap = new Map<string, string>();

  const capNodes: WorkflowCapabilityNodeItem[] = snapshot.capNodes
    .filter((n) => n.workflowId === sourceWorkflowId)
    .map((n, idx) => {
      const nextId = makeClonedId('wfcap', idx, idSuffix);
      idMap.set(n.id, nextId);
      return { ...n, id: nextId, workflowId: targetWorkflowId };
    });

  const aspectNodes: WorkflowAspectNodeItem[] = snapshot.aspectNodes
    .filter((n) => n.workflowId === sourceWorkflowId)
    .map((n, idx) => {
      const nextId = makeClonedId('wfasp', idx, idSuffix);
      idMap.set(n.id, nextId);
      return {
        ...n,
        id: nextId,
        workflowId: targetWorkflowId,
        parentCapabilityNodeId: idMap.get(n.parentCapabilityNodeId) || n.parentCapabilityNodeId,
        selectedItems: n.selectedItems.map((si) => ({ ...si })),
        inputs: [...n.inputs],
        outputs: [...n.outputs],
      };
    });

  const subWorkflowNodes: WorkflowSubWorkflowNodeItem[] = snapshot.subWorkflowNodes
    .filter((n) => n.workflowId === sourceWorkflowId)
    .map((n, idx) => {
      const nextId = makeClonedId('wfsub', idx, idSuffix);
      idMap.set(n.id, nextId);
      return { ...n, id: nextId, workflowId: targetWorkflowId };
    });

  const hydraNodes = snapshot.hydraNodes.map((n, idx) => {
    const nextId = makeClonedId('hydra', idx, idSuffix);
    idMap.set(n.id, nextId);
    return { ...n, id: nextId, tags: n.tags ? [...n.tags] : undefined };
  });

  const fernaNodes = snapshot.fernaNodes.map((n, idx) => {
    const nextId = makeClonedId('ferna', idx, idSuffix);
    idMap.set(n.id, nextId);
    return { ...n, id: nextId };
  });

  const terraNodes = snapshot.terraNodes.map((n, idx) => {
    const nextId = makeClonedId('terra', idx, idSuffix);
    idMap.set(n.id, nextId);
    return { ...n, id: nextId };
  });

  const brainNodes = snapshot.brainNodes.map((n, idx) => {
    const nextId = makeClonedId('brain', idx, idSuffix);
    idMap.set(n.id, nextId);
    return { ...n, id: nextId };
  });

  const branchingNodes: BranchingNodeItem[] = snapshot.branchingNodes
    .filter((n) => n.scopeKey === sourceScope)
    .map((n, idx) => {
      const nextId = makeClonedId('branch', idx, idSuffix);
      idMap.set(n.id, nextId);
      return {
        ...n,
        id: nextId,
        scopeKey: targetScope,
        portLabels: [...n.portLabels],
      };
    });

  const stickyNotes: StickyNoteItem[] = snapshot.stickyNotes
    .filter((n) => n.scopeKey === sourceScope)
    .map((n, idx) => {
      const nextId = makeClonedId('sticky', idx, idSuffix);
      idMap.set(n.id, nextId);
      return { ...n, id: nextId, scopeKey: targetScope };
    });

  const groupBoxes: GroupingBoxItem[] = snapshot.groupBoxes
    .filter((n) => n.scopeKey === sourceScope)
    .map((n, idx) => {
      const nextId = makeClonedId('group', idx, idSuffix);
      idMap.set(n.id, nextId);
      return { ...n, id: nextId, scopeKey: targetScope };
    });

  const customEdges: CustomEdgeItem[] = snapshot.customEdges
    .filter((e) => e.scopeKey === sourceScope)
    .map((e, idx) => ({
      ...e,
      id: makeClonedId('edge', idx, idSuffix),
      scopeKey: targetScope,
      source: idMap.get(e.source) || e.source,
      target: idMap.get(e.target) || e.target,
    }));

  return {
    capNodes,
    aspectNodes,
    subWorkflowNodes,
    hydraNodes,
    fernaNodes,
    terraNodes,
    brainNodes,
    branchingNodes,
    stickyNotes,
    groupBoxes,
    customEdges,
  };
}

/**
 * Instantiates a reusable Workflow definition into an independently editable
 * Goal-scoped Workflow Node instance while preserving source Workflow ID and
 * revision provenance.
 */
export function instantiateWorkflowForGoal(params: {
  sourceWorkflow: WorkflowDefinition;
  goalId: string;
  goalTitle?: string;
  instanceName?: string;
  sourceSnapshot: WorkflowGraphSnapshot;
  nowIso?: string;
  idSuffix?: string;
}): {
  instanceWorkflow: WorkflowDefinition;
  instanceSnapshot: WorkflowGraphSnapshot;
} {
  const {
    sourceWorkflow,
    goalId,
    goalTitle,
    instanceName,
    sourceSnapshot,
    nowIso = new Date().toISOString(),
    idSuffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
  } = params;

  const instanceId = `wf-inst-${idSuffix}`;
  const sourceRev =
    typeof sourceWorkflow.revision === 'number' && sourceWorkflow.revision >= 1
      ? sourceWorkflow.revision
      : 1;

  const instanceWorkflow: WorkflowDefinition = {
    id: instanceId,
    name: instanceName?.trim() || `${sourceWorkflow.name} (${goalTitle || goalId})`,
    description: sourceWorkflow.description,
    kind: 'saved',
    scope: 'goal_instance',
    ownerModule: 'techne',
    goalId: goalId.trim(),
    goalTitle: goalTitle?.trim() || goalId.trim(),
    revision: 1,
    status: 'draft',
    provenance: {
      sourceWorkflowId: sourceWorkflow.id,
      sourceWorkflowName: sourceWorkflow.name,
      sourceWorkflowRevision: sourceRev,
      instantiatedAt: nowIso,
      locallyModified: false,
      detachedFromSource: false,
    },
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const instanceSnapshot = cloneWorkflowGraphRecords(
    sourceWorkflow.id,
    instanceId,
    sourceSnapshot,
    idSuffix
  );

  return { instanceWorkflow, instanceSnapshot };
}

/**
 * Marks a Goal-scoped Workflow Node instance as locally modified without
 * touching its reusable source Workflow definition.
 */
export function markGoalInstanceModified(
  wf: WorkflowDefinition,
  nowIso = new Date().toISOString()
): WorkflowDefinition {
  const nextRevision = (typeof wf.revision === 'number' ? wf.revision : 1) + 1;
  if (!isGoalWorkflowInstance(wf) || !wf.provenance) {
    return {
      ...wf,
      revision: nextRevision,
      updatedAt: nowIso,
    };
  }
  return {
    ...wf,
    revision: nextRevision,
    updatedAt: nowIso,
    provenance: {
      ...wf.provenance,
      locallyModified: true,
    },
  };
}

/**
 * Explicitly saves a Goal-scoped Workflow Node instance back into its reusable
 * source Workflow preset, bumping the preset's revision and refreshing the
 * instance's provenance pointer.
 */
export function saveGoalInstanceBackToPreset(params: {
  instanceWorkflow: WorkflowDefinition;
  sourceWorkflow: WorkflowDefinition;
  instanceSnapshot: WorkflowGraphSnapshot;
  nowIso?: string;
  idSuffix?: string;
}): {
  updatedSourceWorkflow: WorkflowDefinition;
  updatedSourceSnapshot: WorkflowGraphSnapshot;
  updatedInstanceWorkflow: WorkflowDefinition;
} {
  const {
    instanceWorkflow,
    sourceWorkflow,
    instanceSnapshot,
    nowIso = new Date().toISOString(),
    idSuffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
  } = params;

  const nextSourceRev = (typeof sourceWorkflow.revision === 'number' ? sourceWorkflow.revision : 1) + 1;
  const updatedSourceWorkflow: WorkflowDefinition = {
    ...sourceWorkflow,
    revision: nextSourceRev,
    updatedAt: nowIso,
  };

  const updatedSourceSnapshot = cloneWorkflowGraphRecords(
    instanceWorkflow.id,
    sourceWorkflow.id,
    instanceSnapshot,
    idSuffix
  );

  const updatedInstanceWorkflow: WorkflowDefinition = {
    ...instanceWorkflow,
    updatedAt: nowIso,
    provenance: instanceWorkflow.provenance
      ? {
          ...instanceWorkflow.provenance,
          sourceWorkflowName: updatedSourceWorkflow.name,
          sourceWorkflowRevision: nextSourceRev,
          locallyModified: false,
        }
      : null,
  };

  return {
    updatedSourceWorkflow,
    updatedSourceSnapshot,
    updatedInstanceWorkflow,
  };
}

/**
 * Promotes a Goal-scoped Workflow Node instance into a brand-new reusable
 * Workflow preset without mutating the original source preset.
 */
export function promoteGoalInstanceToNewReusableWorkflow(params: {
  instanceWorkflow: WorkflowDefinition;
  newName: string;
  instanceSnapshot: WorkflowGraphSnapshot;
  nowIso?: string;
  idSuffix?: string;
}): {
  newReusableWorkflow: WorkflowDefinition;
  newReusableSnapshot: WorkflowGraphSnapshot;
} {
  const {
    instanceWorkflow,
    newName,
    instanceSnapshot,
    nowIso = new Date().toISOString(),
    idSuffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
  } = params;

  const newId = `wf-${idSuffix}`;
  const newReusableWorkflow: WorkflowDefinition = {
    id: newId,
    name: newName.trim() || `${instanceWorkflow.name} (Reusable)`,
    description: instanceWorkflow.description,
    kind: 'saved',
    scope: 'reusable',
    ownerModule: 'techne',
    goalId: null,
    goalTitle: null,
    provenance: null,
    revision: 1,
    status: 'draft',
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const newReusableSnapshot = cloneWorkflowGraphRecords(
    instanceWorkflow.id,
    newId,
    instanceSnapshot,
    idSuffix
  );

  return { newReusableWorkflow, newReusableSnapshot };
}
