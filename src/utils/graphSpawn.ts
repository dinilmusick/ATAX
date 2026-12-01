import type {
  BranchingNodeKind,
  ObjectVariableItem,
  PortDataType,
  WorkflowAspectKind,
} from '../types/substrate';
import { arePortTypesCompatible, parseTypedHandle } from './executionProjection';

export type SpawnGraphKind = 'visions' | 'systems' | 'workflows';

export interface HandleDragOrigin {
  graphKind: SpawnGraphKind;
  nodeId: string;
  nodeType: string;
  handleId: string | null;
  handleType: 'source' | 'target';
  /** For workflows capability aspect handles */
  capabilitySlug?: string;
}

export type CompatibleSpawnActionType =
  | 'spawn_vision'
  | 'spawn_goal'
  | 'spawn_agent_task'
  | 'spawn_human_task'
  | 'spawn_var_get'
  | 'spawn_var_set'
  | 'spawn_eval'
  | 'spawn_branching'
  | 'spawn_sticky'
  | 'spawn_system'
  | 'spawn_subsystem'
  | 'split_workflow_aspect'
  | 'spawn_workflow_capability';

export interface CompatibleSpawnOption {
  id: string;
  category: 'domain' | 'variable' | 'eval' | 'branching' | 'annotation' | 'workflow';
  actionType: CompatibleSpawnActionType;
  label: string;
  subtitle?: string;
  accentColor: string;
  branchKind?: BranchingNodeKind;
  variableId?: string;
  variableName?: string;
  variableType?: PortDataType;
  suggestedInputType?: PortDataType;
  suggestedOutputType?: PortDataType;
  aspectKind?: WorkflowAspectKind;
  aspectDirection?: 'input' | 'output';
  /** Handle ID on the newly spawned node */
  newNodeHandleId: string;
  edgeLabel: string;
}

export function parseWorkflowAspectHandle(
  handleId?: string | null
): { direction: 'input' | 'output'; aspectKind: WorkflowAspectKind } | null {
  if (!handleId) return null;
  const [dir, kind] = handleId.split(':');
  if (dir !== 'in' && dir !== 'out') return null;
  if (kind !== 'mcp' && kind !== 'api' && kind !== 'scripts' && kind !== 'repo' && kind !== 'skills') {
    return null;
  }
  return {
    direction: dir === 'in' ? 'input' : 'output',
    aspectKind: kind,
  };
}

function addDomainSpawnOptions(
  navLevel: 'root' | 'vision' | 'goal' | 'task',
  direction: 'as_source' | 'as_target',
  portType: PortDataType,
  fixedTargetHandle?: string
): CompatibleSpawnOption[] {
  const mkHandle = (isTargetSide: boolean): string => {
    if (isTargetSide) {
      return fixedTargetHandle || `in-typed:${portType}`;
    }
    return `out-typed:${portType}`;
  };

  const handleOnNew = direction === 'as_target' ? mkHandle(true) : mkHandle(false);
  const typeTag = fixedTargetHandle === 'in-ctx:context'
    ? 'Context'
    : fixedTargetHandle === 'in-cap:capabilities'
      ? 'Capabilities'
      : `type: ${portType}`;

  if (navLevel === 'root') {
    return [
      {
        id: `domain-vision-${direction}`,
        category: 'domain',
        actionType: 'spawn_vision',
        label: 'Vision Node',
        subtitle: typeTag,
        accentColor: '#10B981',
        suggestedInputType: direction === 'as_target' ? portType : 'any',
        suggestedOutputType: direction === 'as_source' ? portType : 'any',
        newNodeHandleId: handleOnNew,
        edgeLabel: fixedTargetHandle === 'in-ctx:context' ? 'context' : portType,
      },
    ];
  }
  if (navLevel === 'vision') {
    return [
      {
        id: `domain-goal-${direction}`,
        category: 'domain',
        actionType: 'spawn_goal',
        label: 'Goal Node',
        subtitle: typeTag,
        accentColor: '#F59E0B',
        suggestedInputType: direction === 'as_target' ? portType : 'any',
        suggestedOutputType: direction === 'as_source' ? portType : 'any',
        newNodeHandleId: handleOnNew,
        edgeLabel: fixedTargetHandle === 'in-ctx:context' ? 'context' : portType,
      },
    ];
  }
  return [
    {
      id: `domain-agent-task-${direction}`,
      category: 'domain',
      actionType: 'spawn_agent_task',
      label: 'Agent Task',
      subtitle: typeTag,
      accentColor: '#38BDF8',
      suggestedInputType: direction === 'as_target' ? portType : 'any',
      suggestedOutputType: direction === 'as_source' ? portType : 'any',
      newNodeHandleId: handleOnNew,
      edgeLabel: fixedTargetHandle === 'in-ctx:context' ? 'context' : portType,
    },
    {
      id: `domain-human-task-${direction}`,
      category: 'domain',
      actionType: 'spawn_human_task',
      label: 'Human Task',
      subtitle: typeTag,
      accentColor: '#F59E0B',
      suggestedInputType: direction === 'as_target' ? portType : 'any',
      suggestedOutputType: direction === 'as_source' ? portType : 'any',
      newNodeHandleId: handleOnNew,
      edgeLabel: fixedTargetHandle === 'in-ctx:context' ? 'context' : portType,
    },
  ];
}

function addBranchingSpawnOptions(
  direction: 'as_source' | 'as_target',
  edgeLabel: string
): CompatibleSpawnOption[] {
  const newNodeHandleId = direction === 'as_target' ? 'in-0' : 'out-0';
  return [
    {
      id: `branch-miso-${direction}`,
      category: 'branching',
      actionType: 'spawn_branching',
      branchKind: 'multi_in_single_out',
      label: 'Multi-In Selector',
      subtitle: 'Converge branches',
      accentColor: '#06B6D4',
      newNodeHandleId,
      edgeLabel,
    },
    {
      id: `branch-simo-${direction}`,
      category: 'branching',
      actionType: 'spawn_branching',
      branchKind: 'single_in_multi_out',
      label: 'Single-In Router',
      subtitle: 'Route conditionally',
      accentColor: '#F43F5E',
      newNodeHandleId,
      edgeLabel,
    },
    {
      id: `branch-fan-${direction}`,
      category: 'branching',
      actionType: 'spawn_branching',
      branchKind: 'fan_out',
      label: 'Fan-Out Fork',
      subtitle: 'Parallel broadcast',
      accentColor: '#84CC16',
      newNodeHandleId,
      edgeLabel,
    },
  ];
}

export function getCompatibleSpawnOptions(params: {
  origin: HandleDragOrigin;
  navLevel?: 'root' | 'vision' | 'goal' | 'task';
  availableVariables?: ObjectVariableItem[];
  focusedSystemId?: string | null;
}): CompatibleSpawnOption[] {
  const {
    origin,
    navLevel = 'root',
    availableVariables = [],
    focusedSystemId = null,
  } = params;

  if (origin.graphKind === 'systems') {
    const isDraggingFromSource = origin.handleType === 'source';
    const domainAction: CompatibleSpawnActionType = focusedSystemId
      ? 'spawn_subsystem'
      : 'spawn_system';
    const domainLabel = focusedSystemId ? 'Subsystem Node' : 'System Node';
    const domainHandle = isDraggingFromSource ? 't-left' : 's-right';
    const options: CompatibleSpawnOption[] = [
      {
        id: `sys-domain-${domainAction}`,
        category: 'domain',
        actionType: domainAction,
        label: domainLabel,
        subtitle: focusedSystemId ? 'Inside focused system' : 'Root architecture system',
        accentColor: focusedSystemId ? '#A78BFA' : '#E04819',
        newNodeHandleId: domainHandle,
        edgeLabel: 'flow',
      },
      ...addBranchingSpawnOptions(isDraggingFromSource ? 'as_target' : 'as_source', 'flow'),
    ];
    if (!isDraggingFromSource) {
      options.push({
        id: 'sys-sticky-note',
        category: 'annotation',
        actionType: 'spawn_sticky',
        label: 'Sticky Note (Context)',
        subtitle: 'Attach architecture note',
        accentColor: '#FDE047',
        newNodeHandleId: 'out-ctx:context',
        edgeLabel: 'context',
      });
    }
    return options;
  }

  if (origin.graphKind === 'workflows') {
    const isDraggingFromSource = origin.handleType === 'source';
    const aspectParsed =
      origin.nodeType === 'capabilityNode'
        ? parseWorkflowAspectHandle(origin.handleId)
        : null;
    const options: CompatibleSpawnOption[] = [];
    if (aspectParsed) {
      options.push({
        id: `wf-split-${aspectParsed.aspectKind}`,
        category: 'workflow',
        actionType: 'split_workflow_aspect',
        label: `Split ${aspectParsed.aspectKind.toUpperCase()} Item(s)...`,
        subtitle: `Choose ${aspectParsed.aspectKind} sub-nodes`,
        accentColor: '#DF6B3B',
        aspectKind: aspectParsed.aspectKind,
        aspectDirection: aspectParsed.direction,
        newNodeHandleId: 'in-0',
        edgeLabel: aspectParsed.aspectKind,
      });
    }
    options.push({
      id: `wf-cap-${isDraggingFromSource ? 'target' : 'source'}`,
      category: 'workflow',
      actionType: 'spawn_workflow_capability',
      label: 'Capability Node...',
      subtitle: 'Pick & connect capability',
      accentColor: '#DF6B3B',
      newNodeHandleId: isDraggingFromSource ? 'in:mcp' : 'out:skills',
      edgeLabel: aspectParsed ? aspectParsed.aspectKind : 'chain',
    });
    options.push(
      ...addBranchingSpawnOptions(
        isDraggingFromSource ? 'as_target' : 'as_source',
        aspectParsed ? aspectParsed.aspectKind : 'chain'
      )
    );
    if (!isDraggingFromSource) {
      options.push({
        id: 'wf-sticky-note',
        category: 'annotation',
        actionType: 'spawn_sticky',
        label: 'Sticky Note (Context)',
        subtitle: 'Attach context note',
        accentColor: '#FDE047',
        newNodeHandleId: 'out-ctx:context',
        edgeLabel: 'context',
      });
    }
    return options;
  }

  // Visions / Goals / Tasks graph
  const parsed = parseTypedHandle(origin.handleId);

  // Target: Context multi-in
  if (origin.handleType === 'target' && parsed.role === 'in-ctx') {
    return [
      {
        id: 'vis-sticky-source',
        category: 'annotation',
        actionType: 'spawn_sticky',
        label: 'Sticky Note (Context)',
        subtitle: 'Feed context text',
        accentColor: '#FDE047',
        newNodeHandleId: 'out-ctx:context',
        edgeLabel: 'context',
      },
      ...addBranchingSpawnOptions('as_source', 'context'),
    ];
  }

  // Target: Capabilities multi-in
  if (origin.handleType === 'target' && parsed.role === 'in-cap') {
    return [
      ...addBranchingSpawnOptions('as_source', 'capabilities'),
      ...addDomainSpawnOptions(navLevel, 'as_source', 'any'),
    ];
  }

  // Source: Sticky Note context output
  if (origin.handleType === 'source' && parsed.role === 'out-ctx') {
    return [
      ...addDomainSpawnOptions(navLevel, 'as_target', 'any', 'in-ctx:context'),
      ...addBranchingSpawnOptions('as_target', 'context'),
    ];
  }

  // Source handle (out-typed:<T>, get:<T>, gated-out:<T>, out-*, out)
  if (origin.handleType === 'source') {
    const emittedType = parsed.dataType;
    const compatibleVars = availableVariables.filter((v) =>
      arePortTypesCompatible(emittedType, v.valueType)
    );
    return [
      ...addDomainSpawnOptions(navLevel, 'as_target', emittedType),
      ...compatibleVars.map((v) => ({
        id: `var-set-${v.id}`,
        category: 'variable' as const,
        actionType: 'spawn_var_set' as const,
        label: `Set ${v.name}`,
        subtitle: `${v.ownerScope} · ${v.valueType}`,
        accentColor: '#F59E0B',
        variableId: v.id,
        variableName: v.name,
        variableType: v.valueType,
        newNodeHandleId: `set:${v.valueType}`,
        edgeLabel: v.valueType,
      })),
      {
        id: `eval-source-${emittedType}`,
        category: 'eval',
        actionType: 'spawn_eval',
        label: 'Eval Gate (Source)',
        subtitle: `Evaluate ${emittedType} output`,
        accentColor: '#A855F7',
        variableType: emittedType,
        newNodeHandleId: `source-in:${emittedType}`,
        edgeLabel: emittedType,
      },
      ...addBranchingSpawnOptions('as_target', emittedType === 'any' ? 'flow' : emittedType),
    ];
  }

  // Target handle (in-typed:<T>, set:<T>, source-in:<T>, expected-in:<T>, in-*, in)
  const desiredType = parsed.dataType;
  const compatibleVars = availableVariables.filter((v) =>
    arePortTypesCompatible(v.valueType, desiredType)
  );
  return [
    ...addDomainSpawnOptions(navLevel, 'as_source', desiredType),
    ...compatibleVars.map((v) => ({
      id: `var-get-${v.id}`,
      category: 'variable' as const,
      actionType: 'spawn_var_get' as const,
      label: `Get ${v.name}`,
      subtitle: `${v.ownerScope} · ${v.valueType}`,
      accentColor: '#14B8A6',
      variableId: v.id,
      variableName: v.name,
      variableType: v.valueType,
      newNodeHandleId: `get:${v.valueType}`,
      edgeLabel: v.valueType,
    })),
    {
      id: `eval-gated-${desiredType}`,
      category: 'eval',
      actionType: 'spawn_eval',
      label: 'Eval Gate (Gated Output)',
      subtitle: `Pass-gated ${desiredType}`,
      accentColor: '#A855F7',
      variableType: desiredType,
      newNodeHandleId: `gated-out:${desiredType}`,
      edgeLabel: desiredType,
    },
    ...addBranchingSpawnOptions('as_source', desiredType === 'any' ? 'flow' : desiredType),
  ];
}

export function buildSpawnEdgeParams(
  origin: HandleDragOrigin,
  spawnedNodeId: string,
  option: Pick<CompatibleSpawnOption, 'newNodeHandleId' | 'edgeLabel' | 'variableType'>
): {
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
  label: string;
  sourceType?: PortDataType;
  targetType?: PortDataType;
} {
  const originParsed = parseTypedHandle(origin.handleId);
  const newParsed = parseTypedHandle(option.newNodeHandleId);

  if (origin.handleType === 'source') {
    return {
      source: origin.nodeId,
      target: spawnedNodeId,
      sourceHandle: origin.handleId,
      targetHandle: option.newNodeHandleId,
      label: option.edgeLabel,
      sourceType: originParsed.dataType,
      targetType: newParsed.dataType,
    };
  }
  return {
    source: spawnedNodeId,
    target: origin.nodeId,
    sourceHandle: option.newNodeHandleId,
    targetHandle: origin.handleId,
    label: option.edgeLabel,
    sourceType: newParsed.dataType,
    targetType: originParsed.dataType,
  };
}
