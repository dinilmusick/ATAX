import type {
  BranchingNodeKind,
  CapabilityRecord,
  FieldPieceSpec,
  ObjectVariableItem,
  PortDataType,
  WorkflowAspectKind,
  WorkflowDefinition,
} from '../types/substrate';
import { arePortTypesCompatible, parseTypedHandle } from './executionProjection';
import { resolveLiveSchemaFieldsForVariable } from './graphFields';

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
  | 'break_var_output'
  | 'break_var_input'
  | 'spawn_eval'
  | 'spawn_script'
  | 'spawn_branching'
  | 'spawn_sticky'
  | 'spawn_system'
  | 'spawn_subsystem'
  | 'split_workflow_aspect'
  | 'spawn_workflow_capability'
  | 'spawn_workflow_subworkflow'
  | 'spawn_attached_capability'
  | 'spawn_attached_workflow';

export interface CompatibleSpawnOption {
  id: string;
  category: 'domain' | 'variable' | 'field_break' | 'eval' | 'branching' | 'annotation' | 'workflow' | 'capability';
  actionType: CompatibleSpawnActionType;
  label: string;
  subtitle?: string;
  accentColor: string;
  capabilityId?: string;
  capabilitySlug?: string;
  targetWorkflowId?: string;
  branchKind?: BranchingNodeKind;
  variableId?: string;
  variableName?: string;
  variableType?: PortDataType;
  parentType?: PortDataType;
  suggestedInputType?: PortDataType;
  suggestedOutputType?: PortDataType;
  presetFields?: FieldPieceSpec[];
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

  const resolvedSuggestedIn: PortDataType =
    direction === 'as_target' && portType !== 'any' ? portType : 'string';
  const resolvedSuggestedOut: PortDataType =
    direction === 'as_source' && portType !== 'any' ? portType : 'string';

  if (navLevel === 'root') {
    return [
      {
        id: `domain-vision-${direction}`,
        category: 'domain',
        actionType: 'spawn_vision',
        label: 'Vision Node',
        subtitle: typeTag,
        accentColor: '#10B981',
        suggestedInputType: resolvedSuggestedIn,
        suggestedOutputType: resolvedSuggestedOut,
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
        suggestedInputType: resolvedSuggestedIn,
        suggestedOutputType: resolvedSuggestedOut,
        newNodeHandleId: handleOnNew,
        edgeLabel: fixedTargetHandle === 'in-ctx:context' ? 'context' : portType,
      },
    ];
  }
  if (navLevel === 'task') {
    return [];
  }
  return [
    {
      id: `domain-agent-task-${direction}`,
      category: 'domain',
      actionType: 'spawn_agent_task',
      label: 'Agent Task',
      subtitle: typeTag,
      accentColor: '#38BDF8',
      suggestedInputType: resolvedSuggestedIn,
      suggestedOutputType: resolvedSuggestedOut,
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
      suggestedInputType: resolvedSuggestedIn,
      suggestedOutputType: resolvedSuggestedOut,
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
  allVariables?: ObjectVariableItem[];
  focusedSystemId?: string | null;
  capabilities?: CapabilityRecord[];
  workflows?: WorkflowDefinition[];
}): CompatibleSpawnOption[] {
  const {
    origin,
    navLevel = 'root',
    availableVariables = [],
    allVariables = [],
    focusedSystemId = null,
    capabilities = [],
    workflows = [],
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
    options.push({
      id: `wf-sub-${isDraggingFromSource ? 'target' : 'source'}`,
      category: 'workflow',
      actionType: 'spawn_workflow_subworkflow',
      label: 'Sub-Workflow Node...',
      subtitle: 'Call an existing workflow',
      accentColor: '#A78BFA',
      newNodeHandleId: isDraggingFromSource ? 'wf-in:input' : 'wf-out:output',
      edgeLabel: 'workflow',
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

  // Execution flow pin dragging (exec-step:<stepId> or exec-out* -> spawn Script, Eval Gate, or Capability wired via exec-in)
  const isExecOrigin =
    parsed.role === 'exec-step' ||
    parsed.role === 'exec-out' ||
    parsed.role.startsWith('exec-out-');
  if (origin.handleType === 'source' && isExecOrigin) {
    const execOptions: CompatibleSpawnOption[] = [
      {
        id: 'exec-spawn-script',
        category: 'workflow',
        actionType: 'spawn_script',
        label: 'Script Node (JS)',
        subtitle: 'Run sandboxed JavaScript action',
        accentColor: '#34D399',
        newNodeHandleId: 'exec-in',
        edgeLabel: 'exec',
      },
      {
        id: 'exec-spawn-eval',
        category: 'eval',
        actionType: 'spawn_eval',
        label: 'Intra-Task Eval Gate',
        subtitle: 'Verify step output before continuing',
        accentColor: '#A855F7',
        variableType: 'any',
        newNodeHandleId: 'exec-in',
        edgeLabel: 'exec',
      },
    ];
    for (const cap of capabilities.slice(0, 8)) {
      execOptions.push({
        id: `exec-cap-${cap.id || cap.slug}`,
        category: 'capability',
        actionType: 'spawn_attached_capability',
        label: cap.name || cap.slug,
        subtitle: cap.description
          ? (cap.description.length > 48 ? `${cap.description.slice(0, 46)}...` : cap.description)
          : `Invoke capability: ${cap.slug}`,
        accentColor: '#DF6B3B',
        capabilityId: cap.id,
        capabilitySlug: cap.slug,
        newNodeHandleId: 'exec-in',
        edgeLabel: 'exec',
      });
    }
    return execOptions;
  }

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

  // Target: Capabilities multi-in -> ONLY capabilities and workflows!
  if (origin.handleType === 'target' && parsed.role === 'in-cap') {
    const options: CompatibleSpawnOption[] = [];

    for (const cap of capabilities) {
      options.push({
        id: `cap-opt-${cap.id || cap.slug}`,
        category: 'capability',
        actionType: 'spawn_attached_capability',
        label: cap.name || cap.slug,
        subtitle: cap.description
          ? (cap.description.length > 50 ? `${cap.description.slice(0, 48)}...` : cap.description)
          : `Capability: ${cap.slug}`,
        accentColor: '#DF6B3B',
        capabilityId: cap.id,
        capabilitySlug: cap.slug,
        newNodeHandleId: 'out-cap:capabilities',
        edgeLabel: 'capability',
      });
    }

    for (const wf of workflows) {
      options.push({
        id: `wf-opt-${wf.id}`,
        category: 'workflow',
        actionType: 'spawn_attached_workflow',
        label: wf.name,
        subtitle: wf.description
          ? (wf.description.length > 50 ? `${wf.description.slice(0, 48)}...` : wf.description)
          : 'Capability workflow',
        accentColor: '#A78BFA',
        targetWorkflowId: wf.id,
        newNodeHandleId: 'out-cap:capabilities',
        edgeLabel: 'workflow',
      });
    }

    if (options.length === 0) {
      options.push({
        id: 'cap-opt-generic',
        category: 'capability',
        actionType: 'spawn_attached_capability',
        label: 'Attach Capability...',
        subtitle: 'Connect capability to input',
        accentColor: '#DF6B3B',
        newNodeHandleId: 'out-cap:capabilities',
        edgeLabel: 'capability',
      });
      options.push({
        id: 'wf-opt-generic',
        category: 'workflow',
        actionType: 'spawn_attached_workflow',
        label: 'Attach Capability Workflow...',
        subtitle: 'Connect workflow to input',
        accentColor: '#A78BFA',
        newNodeHandleId: 'out-cap:capabilities',
        edgeLabel: 'workflow',
      });
    }

    return options;
  }

  // Source: Attached Capability or Workflow output
  if (origin.handleType === 'source' && parsed.role === 'out-cap') {
    return [
      ...addDomainSpawnOptions(navLevel, 'as_target', 'any', 'in-cap:capabilities'),
    ];
  }

  // Source: Sticky Note context output
  if (origin.handleType === 'source' && parsed.role === 'out-ctx') {
    return [
      ...addDomainSpawnOptions(navLevel, 'as_target', 'any', 'in-ctx:context'),
      ...addBranchingSpawnOptions('as_target', 'context'),
    ];
  }

  // Source handle (out-typed:<T>, get:<T>, field-out.*:<T>, out-whole:<T>, gated-out:<T>, out-*, out)
  if (origin.handleType === 'source') {
    const emittedType = parsed.dataType;
    const compatibleVars = availableVariables.filter(
      (v) => v.portBinding !== 'input' && arePortTypesCompatible(emittedType, v.valueType)
    );
    const options: CompatibleSpawnOption[] = [];

    if (origin.nodeType === 'objectVariableNode') {
      const resolved = resolveLiveSchemaFieldsForVariable({
        nodeId: origin.nodeId,
        allVariables,
        availableVariables,
      });
      const schemaFields = resolved.schemaFields;

      if (schemaFields.length > 0) {
        const fieldNames = schemaFields.map((f) => f.name).join(', ');
        const shortNames = fieldNames.length > 32 ? fieldNames.slice(0, 30) + '...' : fieldNames;
        options.push({
          id: `break-all-fields-${origin.nodeId}`,
          category: 'field_break',
          actionType: 'break_var_output',
          label: `Break All Fields (${shortNames})`,
          subtitle: `Extract all ${schemaFields.length} defined fields`,
          accentColor: '#38BDF8',
          variableId: origin.nodeId,
          parentType: emittedType,
          presetFields: schemaFields,
          newNodeHandleId: `in-whole:${emittedType}`,
          edgeLabel: emittedType,
        });

        for (const f of schemaFields) {
          options.push({
            id: `break-single-${origin.nodeId}-${f.id}`,
            category: 'field_break',
            actionType: 'break_var_output',
            label: `Extract '${f.name}' (${f.valueType})`,
            subtitle: `Defined field from schema`,
            accentColor: '#38BDF8',
            variableId: origin.nodeId,
            parentType: emittedType,
            presetFields: [f],
            newNodeHandleId: `in-whole:${emittedType}`,
            edgeLabel: f.name,
          });
        }

        options.push({
          id: `break-var-output-config-${origin.nodeId}`,
          category: 'field_break',
          actionType: 'break_var_output',
          label: 'Choose Defined Fields...',
          subtitle: `Pick a subset of the ${schemaFields.length} defined fields`,
          accentColor: '#0284C7',
          variableId: origin.nodeId,
          parentType: emittedType,
          presetFields: schemaFields,
          newNodeHandleId: `in-whole:${emittedType}`,
          edgeLabel: emittedType,
        });
      } else {
        options.push({
          id: `break-var-output-${origin.nodeId}`,
          category: 'field_break',
          actionType: 'break_var_output',
          label: 'Break Output Into Fields...',
          subtitle: resolved.isParentPort
            ? 'No fields defined yet — set fields in Details Pane'
            : `No fields defined on ${emittedType} variable`,
          accentColor: '#38BDF8',
          variableId: origin.nodeId,
          parentType: emittedType,
          presetFields: [],
          newNodeHandleId: `in-whole:${emittedType}`,
          edgeLabel: emittedType,
        });
      }
    }

    options.push(
      ...addDomainSpawnOptions(navLevel, 'as_target', emittedType),
      ...compatibleVars.map((v) => ({
        id: `var-set-${v.id}`,
        category: 'variable' as const,
        actionType: 'spawn_var_set' as const,
        label: `Set ${v.name}`,
        subtitle: v.portBinding === 'output'
          ? `Parent ${v.ownerScope} output · ${v.valueType}`
          : `${v.ownerScope} · ${v.valueType}`,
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
      ...addBranchingSpawnOptions('as_target', emittedType === 'any' ? 'flow' : emittedType)
    );

    return options;
  }

  // Target handle (in-typed:<T>, set:<T>, field-in.*:<T>, in-whole:<T>, source-in:<T>, expected-in:<T>, in-*, in)
  const desiredType = parsed.dataType;
  const compatibleVars = availableVariables.filter(
    (v) => v.portBinding !== 'output' && arePortTypesCompatible(v.valueType, desiredType)
  );
  const options: CompatibleSpawnOption[] = [];

    if (origin.nodeType === 'objectVariableNode') {
      const resolved = resolveLiveSchemaFieldsForVariable({
        nodeId: origin.nodeId,
        allVariables,
        availableVariables,
      });
      const schemaFields = resolved.schemaFields;

      if (schemaFields.length > 0) {
        const fieldNames = schemaFields.map((f) => f.name).join(', ');
        const shortNames = fieldNames.length > 32 ? fieldNames.slice(0, 30) + '...' : fieldNames;
        options.push({
          id: `assemble-all-fields-${origin.nodeId}`,
          category: 'field_break',
          actionType: 'break_var_input',
          label: `Assemble All Fields (${shortNames})`,
          subtitle: `Assign all ${schemaFields.length} defined fields`,
          accentColor: '#F59E0B',
          variableId: origin.nodeId,
          parentType: desiredType,
          presetFields: schemaFields,
          newNodeHandleId: `out-whole:${desiredType}`,
          edgeLabel: desiredType,
        });

        for (const f of schemaFields) {
          options.push({
            id: `assemble-single-${origin.nodeId}-${f.id}`,
            category: 'field_break',
            actionType: 'break_var_input',
            label: `Assemble '${f.name}' (${f.valueType})`,
            subtitle: `Defined field from schema`,
            accentColor: '#F59E0B',
            variableId: origin.nodeId,
            parentType: desiredType,
            presetFields: [f],
            newNodeHandleId: `out-whole:${desiredType}`,
            edgeLabel: f.name,
          });
        }

        options.push({
          id: `break-var-input-config-${origin.nodeId}`,
          category: 'field_break',
          actionType: 'break_var_input',
          label: 'Choose Defined Fields...',
          subtitle: `Pick a subset of the ${schemaFields.length} defined fields`,
          accentColor: '#D97706',
          variableId: origin.nodeId,
          parentType: desiredType,
          presetFields: schemaFields,
          newNodeHandleId: `out-whole:${desiredType}`,
          edgeLabel: desiredType,
        });
      } else {
        options.push({
          id: `break-var-input-${origin.nodeId}`,
          category: 'field_break',
          actionType: 'break_var_input',
          label: 'Break Input Into Fields...',
          subtitle: resolved.isParentPort
            ? 'No fields defined yet — set fields in Details Pane'
            : `No fields defined on ${desiredType} variable`,
          accentColor: '#F59E0B',
          variableId: origin.nodeId,
          parentType: desiredType,
          presetFields: [],
          newNodeHandleId: `out-whole:${desiredType}`,
          edgeLabel: desiredType,
        });
      }
    }

  options.push(
    ...addDomainSpawnOptions(navLevel, 'as_source', desiredType),
    ...compatibleVars.map((v) => ({
      id: `var-get-${v.id}`,
      category: 'variable' as const,
      actionType: 'spawn_var_get' as const,
      label: `Get ${v.name}`,
      subtitle: v.portBinding === 'input'
        ? `Parent ${v.ownerScope} input · ${v.valueType}`
        : `${v.ownerScope} · ${v.valueType}`,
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
    ...addBranchingSpawnOptions('as_source', desiredType === 'any' ? 'flow' : desiredType)
  );

  return options;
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

export function filterCapabilitiesByQuery(
  capabilities: CapabilityRecord[],
  query: string
): CapabilityRecord[] {
  const q = query.trim().toLowerCase();
  if (!q) return capabilities;
  return capabilities.filter(
    (c) =>
      c.name.toLowerCase().includes(q) ||
      c.slug.toLowerCase().includes(q) ||
      (c.description || '').toLowerCase().includes(q)
  );
}

export function filterWorkflowsByQuery(
  workflows: WorkflowDefinition[],
  query: string
): WorkflowDefinition[] {
  const q = query.trim().toLowerCase();
  if (!q) return workflows;
  return workflows.filter(
    (w) =>
      w.name.toLowerCase().includes(q) ||
      (w.description || '').toLowerCase().includes(q)
  );
}
