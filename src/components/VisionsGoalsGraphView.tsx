import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type OnConnectEnd,
  type OnConnectStart,
} from '@xyflow/react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Bot,
  Box,
  CalendarClock,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Code2,
  Compass,
  Cpu,
  FileCode2,
  Flag,
  FolderOpen,
  GitBranch,
  GitMerge,
  Hand,
  Info,
  Loader2,
  Maximize2,
  MousePointer2,
  Palette,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Split,
  Square,
  StickyNote,
  Target,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  ActiveAgentsSubstrateResponse,
  AgentInstanceRecord,
  AttachedCapabilityItem,
  BrainGraphRecord,
  BranchingNodeItem,
  BranchingNodeKind,
  CapabilityRecord,
  PredictiveCapabilitySuggestion,
  CapabilitySuggestionItem,
  CustomDomainNodeItem,
  BrokenProximityEdgeRecord,
  CustomEdgeItem,
  EvalNodeItem,
  FieldBreakDirection,
  FieldBreakNodeItem,
  FieldPieceSpec,
  GoalGraphNodeData,
  GroupingBoxItem,
  LinkedRepoSpec,
  NodeColorPreferences,
  NodeDeadlineOverride,
  NodeIconPreferences,
  NodeTypeKey,
  ObjectVariableItem,
  PortDataType,
  RepoTopology,
  SavedNodePositionsMap,
  ScriptNodeItem,
  StickyNoteItem,
  StickyNoteType,
  TaskChecklistStepItem,
  TaskExecutionActorType,
  TaskGraphNodeData,
  TaskOccupancyInfo,
  TaskWorkflowRunResult,
  VariableScopeLevel,
  VisionGraphNodeData,
  VisionsGoalsSubstrateResponse,
  WorkflowDefinition,
} from '../types/substrate';
import {
  fetchHumanTaskWorkspace,
  type HumanTaskWorkspaceView,
} from '../utils/humanTaskWorkspace';
import {
  buildTaskInternalProjection,
  getTaskChecklistNodeId,
  isProjectedTaskInternalNodeId,
  resolveCapabilityTelemetry,
  resolveContextNoteTelemetry,
} from '../utils/taskGraphInternals';
import { TaskChecklistNode } from './TaskChecklistNode';
import { SCRIPT_NODE_SIZE, ScriptNode } from './ScriptNode';
import { executeSandboxedScript } from '../utils/scriptEngine';
import {
  compileTaskWorkflowToJS,
  executeTaskWorkflow,
  isExecutionEdge,
} from '../utils/taskWorkflowRunner';
import { StatusLed } from './StatusLed';
import {
  EVAL_NODE_SIZE,
  EvalFlowNode,
  FIELD_BREAK_NODE_WIDTH,
  FieldBreakFlowNode,
  getFieldBreakNodeSize,
  OBJECT_VARIABLE_NODE_SIZE,
  ObjectVariableNode,
} from './ObjectEvalNodes';
import {
  evaluateEvalNode,
  getActivityToken,
  parseTypedHandle,
  validateVisionsGraphConnection,
} from '../utils/executionProjection';
import {
  buildVisionsGoalsGraph,
  formatContextUsage,
  projectSemanticCoordinateTo2D,
  projectSemanticMemoryTo2D,
  GOAL_NODE_SIZE,
  normalizeVisionsHierarchy,
  SUBSYSTEM_NODE_SIZE,
  SYSTEM_NODE_SIZE,
  TASK_NODE_SIZE,
  VISION_NODE_SIZE,
  type VisionsGoalsScope,
} from '../utils/graphData';
import {
  convertVisionHierarchyToSystem,
  slugifySegment,
} from '../../shared/vision-to-system.mjs';
import {
  autocompleteDomainSpace,
  computeAutoVisionGroups,
  computeVisionSimilarity,
  buildAmbientSemanticCapabilityNodes,
  SEMANTIC_CAPABILITY_NODE_PREFIX,
  computeProximityAutoEdges,
  computeSemanticFabricLayout2D,
  deriveCapabilityDomainTags,
  projectDomainTagsTo3D,
  resolveVisionTagEntries,
  suggestCapabilitiesAndWorkflowsInFabric,
  computeSemanticFabricDistortion,
  computeProximityGhostWires,
  type AutocompleteNodeCandidate,
  type FabricSuggestionItem,
} from '../utils/domainSpace';
import {
  analyzeSemanticDistortion,
  projectNestedSemanticTagsTo3D,
  type SemanticFaultZone,
} from '../../shared/semantic-nlp-kernel.mjs';
import {
  composeBrainDistortions,
  extractSparseDistortionDelta,
} from '../../shared/brain-definition.mjs';
import {
  computeDeadlineHighlight,
  getContrastTextPalette,
} from '../utils/deadlineHighlight';
import {
  appendUniqueCustomEdge,
  createBranchingNode,
  createCustomDomainNode,
  createAttachedCapability,
  createCustomEdge,
  createEvalNode,
  createFieldBreakNode,
  createGroupingBox,
  createObjectVariable,
  createScriptNode,
  createStickyNote,
  createTaskStep,
  DEFAULT_NODE_BODY_COLORS,
  defaultPortLabelsForBranching,
  ensureUniqueStickyNoteName,
  formatRuleSetText,
  getEncompassedScopeKey,
  getVariableDefinitionsForScopes,
  loadAttachedCapabilities,
  loadBranchingNodes,
  loadCustomDomainNodes,
  loadCustomEdges,
  loadDeadlineOverrides,
  loadAutoConnectProximity,
  loadBrokenProximityEdges,
  loadDismissedAutoCapKeys,
  loadDismissedEdgeIds,
  loadEvalNodes,
  loadFieldBreakNodes,
  loadGroupingBoxes,
  loadNodeColorPreferences,
  loadNodeIconPreferences,
  loadNodePortSchemas,
  loadObjectVariables,
  loadSavedNodePositions,
  loadScriptNodes,
  loadStickyNotes,
  loadTaskSteps,
  loadWorkflows,
  NODE_COLOR_PRESETS,
  type NodePortSchemasMap,
  parseRuleSetText,
  pullVisualStateFromServer,
  resolveNodeBodyColor,
  resolveScopedContextNotes,
  saveAttachedCapabilities,
  saveBranchingNodes,
  saveCustomDomainNodes,
  saveCustomEdges,
  saveDeadlineOverrides,
  saveAutoConnectProximity,
  saveBrokenProximityEdges,
  saveDismissedAutoCapKeys,
  saveDismissedEdgeIds,
  saveEvalNodes,
  saveFieldBreakNodes,
  saveGroupingBoxes,
  saveNodeColorPreferences,
  saveNodeIconPreferences,
  saveNodePortSchemas,
  saveObjectVariables,
  saveSavedNodePositions,
  saveScriptNodes,
  saveStickyNotes,
  saveTaskSteps,
  syncVisualStateToServer,
} from '../utils/graphAnnotations';
import {
  resolveNodeSpriteIconId,
  resolveNodeSpriteState,
} from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { SpriteIconPicker } from './SpriteIconPicker';
import { OrbitingTagGlobes } from './OrbitingTagGlobes';
import { PredictiveGhostLayer } from './PredictiveGhostLayer';
import { DeletableEdge } from './DeletableEdge';
import { getHandleColor, HANDLE_ROLE_COLORS } from '../utils/handleColors';
import {
  computeOriginViewport,
  getStoredViewport,
  isValidViewport,
  loadSavedViewports,
  resolveInitialViewportAction,
  saveSavedViewport,
  shouldIgnoreViewportShortcut,
} from '../utils/graphViewport';
import {
  assembleFieldsToJson,
  buildParentPortVariables,
  extractFieldPreviewValue,
  isPortDefined,
  parseFieldHandleRole,
  removePortField,
  resolveLiveSchemaFieldsForVariable,
  syncFieldBreakFieldsWithSchema,
  upsertPortField,
} from '../utils/graphFields';
import {
  buildSpawnEdgeParams,
  getCompatibleSpawnOptions,
  type CompatibleSpawnOption,
  type HandleDragOrigin,
} from '../utils/graphSpawn';
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../utils/nodeTypography';
import { useGraphInteraction } from '../hooks/useGraphInteraction';
import { useSubstrateEvents } from '../hooks/useSubstrateEvents';
import { IconButton } from './IconButton';
import { Button } from './ui/Button';
import { SelectInput, TextAreaInput, TextInput } from './ui/Surface';
import {
  GroupBoxNode,
  StickyNoteNode,
  type GroupBoxNodeData,
  type StickyNoteNodeData,
} from './GraphAnnotationNodes';
import {
  ATTACHED_CAPABILITY_NODE_SIZE,
  AttachedCapabilityNode,
} from './AttachedCapabilityNode';
import {
  BRANCHING_NODE_SIZE,
  FanOutNode,
  MultiInSingleOutNode,
  SingleInMultiOutNode,
} from './BranchingLogicNodes';
import { GraphContextMenu, type ContextMenuState } from './GraphContextMenu';
import {
  NodeFieldEditDialog,
  NodePortFieldsSection,
  type NodeFieldDialogState,
} from './NodePortFieldsSection';
import { useATAXTheme } from '../theme/ATAXTheme';

interface VisionsGoalsGraphViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
  brainId?: string;
  brainName?: string;
  brainScopeKey?: string;
  activeBrain?: BrainGraphRecord;
  allBrains?: BrainGraphRecord[];
  onBackToBrains?: () => void;
}

type SelectedGraphItem =
  | { kind: 'vision'; data: VisionGraphNodeData; isCustom?: boolean }
  | { kind: 'goal'; data: GoalGraphNodeData; isCustom?: boolean }
  | { kind: 'task'; data: TaskGraphNodeData; isCustom?: boolean }
  | { kind: 'sticky_note'; data: StickyNoteItem }
  | { kind: 'system'; data: CustomDomainNodeItem }
  | { kind: 'subsystem'; data: CustomDomainNodeItem }
  | { kind: 'branching'; data: BranchingNodeItem }
  | { kind: 'object_variable'; data: ObjectVariableItem }
  | { kind: 'field_break'; data: FieldBreakNodeItem }
  | { kind: 'eval_node'; data: EvalNodeItem }
  | { kind: 'edge'; data: CustomEdgeItem };

type EnrichedSystemDomainNodeData = CustomDomainNodeItem & {
  customBodyColor?: string;
  customIconId?: string;
  deadlineOverride?: NodeDeadlineOverride;
};

type EnrichedVisionNodeData = VisionGraphNodeData & {
  customBodyColor?: string;
  customIconId?: string;
  deadlineOverride?: NodeDeadlineOverride;
};

type EnrichedGoalNodeData = GoalGraphNodeData & {
  customBodyColor?: string;
  customIconId?: string;
  deadlineOverride?: NodeDeadlineOverride;
};

type EnrichedTaskNodeData = TaskGraphNodeData & {
  customBodyColor?: string;
  customIconId?: string;
  deadlineOverride?: NodeDeadlineOverride;
};

function toDatetimeLocalValue(iso?: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toCustomFlowEdge(ce: CustomEdgeItem): Edge {
  return {
    id: ce.id,
    type: 'smoothstep',
    source: ce.source,
    target: ce.target,
    sourceHandle: ce.sourceHandle ?? undefined,
    targetHandle: ce.targetHandle ?? undefined,
    label: ce.label || 'flow',
    animated: false,
    zIndex: 30,
    markerEnd: {
      type: MarkerType.ArrowClosed,
      color: 'var(--atax-theme-edge)',
      width: 15,
      height: 15,
    },
    style: {
      stroke: 'var(--atax-theme-edge)',
      strokeWidth: 2,
    },
    labelStyle: {
      fill: 'var(--atax-theme-node-text)',
      fontSize: 10,
      fontFamily: 'JetBrains Mono, ui-monospace, monospace',
    },
    labelBgStyle: {
      fill: 'var(--atax-theme-canvas-panel-strong)',
      fillOpacity: 0.94,
    },
    labelBgPadding: [6, 3] as [number, number],
  };
}

const PORT_DATA_TYPES: PortDataType[] = [
  'any',
  'string',
  'number',
  'boolean',
  'json',
  'artifact',
  'list',
];

/**
 * VISION NODE — Crowned Observatory Archway / Stepped Citadel Crest (356 x 162)
 * Structured 3-In (Capabilities, Context, Typed Input) + 1-Out (Typed Output).
 */
const VisionNode = React.memo(function VisionNode({ data, selected }: NodeProps) {
  const { theme } = useATAXTheme();
  const vision = data as unknown as EnrichedVisionNodeData;
  const titleColor = theme.tokens.nodeText;
  const highlight = computeDeadlineHighlight({
    startAt: vision.deadlineOverride?.startAt || vision.createdAt,
    deadlineAt: vision.deadlineOverride?.deadlineAt || vision.deadlineAt,
    status: vision.status,
    defaultStroke: 'var(--atax-theme-node-border)',
  });
  const stroke = selected ? 'var(--atax-theme-node-border-selected)' : highlight.strokeColor;
  const inputType = vision.inputType || 'any';
  const outputType = vision.outputType || 'any';
  const titleLayout = computeNodeTitleLayout({
    title: vision.title,
    widthPx: Math.floor((VISION_NODE_SIZE.width - 52) * 0.5),
    heightPx: VISION_NODE_SIZE.height - 22,
    compact: false,
  });

  return (
    <div
      data-node-id={vision.id}
      data-node-shape="vision-arch"
      data-deadline-level={highlight.level}
      style={{
        boxShadow: selected
          ? `0 0 0 2.5px ${stroke}, var(--atax-theme-shadow)`
          : highlight.level !== 'none'
            ? `0 0 0 2px ${stroke}`
            : undefined,
      }}
      className="group relative w-full h-full cursor-default select-none"
    >
      <OrbitingTagGlobes
        tags={vision.domainTags}
        tagAnglesRad={vision.tagAnglesRad}
        animationSeed={(vision as unknown as { animationSeed?: number }).animationSeed}
        accentColor={vision.customBodyColor || 'var(--atax-theme-accent)'}
        radiusX={Math.round(VISION_NODE_SIZE.width * 0.5 + 22)}
        radiusY={Math.round(VISION_NODE_SIZE.height * 0.5 + 22)}
      />
      {/* Structured Left Inputs: Capabilities (multi), Context (multi), Typed Input (single) */}
      <Handle
        id="in-cap:capabilities"
        type="target"
        position={Position.Left}
        title="Capabilities (multi-in)"
        style={{
          top: '28%',
          backgroundColor: getHandleColor({ handleId: 'in-cap:capabilities' }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-full cursor-crosshair"
      />

      <Handle
        id="in-ctx:context"
        type="target"
        position={Position.Left}
        title="Context (multi-in)"
        style={{
          top: '53%',
          backgroundColor: getHandleColor({ handleId: 'in-ctx:context' }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-full cursor-crosshair"
      />

      <Handle
        id={`in-typed:${inputType}`}
        type="target"
        position={Position.Left}
        title={`Typed Input (${inputType}, single-in)`}
        style={{
          top: '78%',
          backgroundColor: getHandleColor({ handleId: `in-typed:${inputType}`, dataType: inputType }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-none cursor-crosshair"
      />
      <Handle
        id="in"
        type="target"
        position={Position.Left}
        style={{ top: '78%', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
      />

      {/* Node Body: 50% Left Icon (full height) + 50% Right Wrapped Centered Title */}
      <div className="relative z-10 w-full h-full flex flex-row items-center px-6 pt-3 pb-2 gap-2">
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden">
          <SpriteIcon
            packId={vision.customIconId}
            fallbackRole="vision"
            state={resolveNodeSpriteState({
              status: vision.status,
              activityState: vision.activityState,
            })}
            size={100}
            animationSeed={(vision as unknown as { animationSeed?: number }).animationSeed}
          />
        </div>
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden px-1">
          <h3
            className="atax-text-node-title w-full text-center m-0"
            style={getNodeTitleWrapStyle(titleColor, titleLayout)}
            title={vision.title}
          >
            {vision.title}
          </h3>
        </div>
      </div>

      <Handle
        id={`out-typed:${outputType}`}
        type="source"
        position={Position.Right}
        title={`Typed Output (${outputType})`}
        style={{
          top: '50%',
          backgroundColor: getHandleColor({ handleId: `out-typed:${outputType}`, dataType: outputType }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full cursor-crosshair"
      />
      <Handle
        id="out"
        type="source"
        position={Position.Right}
        style={{ top: '50%', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
      />
    </div>
  );
});

/**
 * GOAL NODE — Faceted Pointed Hexagon (316 x 132)
 * Structured 3-In (Capabilities, Context, Typed Input) + 1-Out (Typed Output).
 */
const GoalNode = React.memo(function GoalNode({ data, selected }: NodeProps) {
  const { theme } = useATAXTheme();
  const goal = data as unknown as EnrichedGoalNodeData;
  const titleColor = theme.tokens.nodeText;
  const highlight = computeDeadlineHighlight({
    startAt: goal.deadlineOverride?.startAt || goal.createdAt,
    deadlineAt: goal.deadlineOverride?.deadlineAt || goal.deadlineAt,
    status: goal.status,
    defaultStroke: 'var(--atax-theme-node-border)',
  });
  const stroke = selected ? 'var(--atax-theme-node-border-selected)' : highlight.strokeColor;
  const inputType = goal.inputType || 'any';
  const outputType = goal.outputType || 'any';
  const titleLayout = computeNodeTitleLayout({
    title: goal.title,
    widthPx: Math.floor((GOAL_NODE_SIZE.width - 64) * 0.5),
    heightPx: GOAL_NODE_SIZE.height - 16,
    compact: true,
  });

  return (
    <div
      data-node-id={goal.id}
      data-node-shape="goal-hexagon"
      data-deadline-level={highlight.level}
      style={{
        boxShadow: selected
          ? `0 0 0 2.5px ${stroke}, var(--atax-theme-shadow)`
          : highlight.level !== 'none'
            ? `0 0 0 2px ${stroke}`
            : undefined,
      }}
      className="group relative w-full h-full cursor-default select-none"
    >
      <OrbitingTagGlobes
        tags={goal.domainTags}
        tagAnglesRad={goal.tagAnglesRad}
        animationSeed={(goal as unknown as { animationSeed?: number }).animationSeed}
        accentColor={goal.customBodyColor || 'var(--atax-theme-accent)'}
        radiusX={Math.round(GOAL_NODE_SIZE.width * 0.5 + 22)}
        radiusY={Math.round(GOAL_NODE_SIZE.height * 0.5 + 22)}
      />
      <Handle
        id="in-cap:capabilities"
        type="target"
        position={Position.Left}
        title="Capabilities (multi-in)"
        style={{
          top: '26%',
          backgroundColor: getHandleColor({ handleId: 'in-cap:capabilities' }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-full cursor-crosshair"
      />

      <Handle
        id="in-ctx:context"
        type="target"
        position={Position.Left}
        title="Context (multi-in)"
        style={{
          top: '52%',
          backgroundColor: getHandleColor({ handleId: 'in-ctx:context' }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-full cursor-crosshair"
      />

      <Handle
        id={`in-typed:${inputType}`}
        type="target"
        position={Position.Left}
        title={`Typed Input (${inputType}, single-in)`}
        style={{
          top: '78%',
          backgroundColor: getHandleColor({ handleId: `in-typed:${inputType}`, dataType: inputType }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-none cursor-crosshair"
      />
      <Handle
        id="in"
        type="target"
        position={Position.Left}
        style={{ top: '78%', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
      />

      {/* Node Body: 50% Left Icon (full height) + 50% Right Wrapped Centered Title */}
      <div className="relative z-10 w-full h-full flex flex-row items-center px-7 py-2 gap-2">
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden">
          <SpriteIcon
            packId={goal.customIconId}
            fallbackRole="goal"
            state={resolveNodeSpriteState({
              status: goal.status,
              activityState: goal.activityState,
            })}
            size={92}
            animationSeed={(goal as unknown as { animationSeed?: number }).animationSeed}
          />
        </div>
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden px-1">
          <h3
            className="atax-text-node-title w-full text-center m-0"
            style={getNodeTitleWrapStyle(titleColor, titleLayout)}
            title={goal.title}
          >
            {goal.title}
          </h3>
        </div>
      </div>

      <Handle
        id={`out-typed:${outputType}`}
        type="source"
        position={Position.Right}
        title={`Typed Output (${outputType})`}
        style={{
          top: '50%',
          backgroundColor: getHandleColor({ handleId: `out-typed:${outputType}`, dataType: outputType }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full cursor-crosshair"
      />
      <Handle
        id="out"
        type="source"
        position={Position.Right}
        style={{ top: '50%', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
      />
    </div>
  );
});

/**
 * TASK NODE — Distinct visual bodies for Agent Task (cobalt dog-ear ticket)
 * vs Human Task (amber chamfered workbench dossier) (296 x 124).
 * Structured 3-In (Capabilities, Context, Typed Input) + 1-Out (Typed Output).
 */
const TaskNode = React.memo(function TaskNode({ data, selected }: NodeProps) {
  const { theme } = useATAXTheme();
  const task = data as unknown as EnrichedTaskNodeData;
  const isHuman = task.executionActorType === 'human';
  const titleColor = theme.tokens.nodeText;
  const highlight = computeDeadlineHighlight({
    startAt: task.deadlineOverride?.startAt || task.startedAt,
    deadlineAt: task.deadlineOverride?.deadlineAt || task.dueAt,
    status: task.status,
    defaultStroke: 'var(--atax-theme-node-border)',
  });
  const stroke = selected ? 'var(--atax-theme-node-border-selected)' : highlight.strokeColor;
  const inputType = task.inputType || 'any';
  const outputType = task.outputType || 'any';
  const titleLayout = computeNodeTitleLayout({
    title: task.title,
    widthPx: Math.floor((TASK_NODE_SIZE.width - 44) * 0.5),
    heightPx: TASK_NODE_SIZE.height - 16,
    compact: true,
  });

  return (
    <div
      data-node-id={task.id}
      data-actor-type={isHuman ? 'human' : 'agent'}
      data-node-shape={isHuman ? 'human-task-workbench' : 'agent-task-chassis'}
      data-deadline-level={highlight.level}
      style={{
        boxShadow: selected
          ? `0 0 0 2.5px ${stroke}, var(--atax-theme-shadow)`
          : highlight.level !== 'none'
            ? `0 0 0 2px ${stroke}`
            : undefined,
      }}
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >
      {/* Structured Left Inputs: Capabilities (multi), Context (multi), Typed Input (single) */}
      <Handle
        id="in-cap:capabilities"
        type="target"
        position={Position.Left}
        title="Capabilities (multi-in)"
        style={{
          top: '26%',
          backgroundColor: getHandleColor({ handleId: 'in-cap:capabilities' }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-full cursor-crosshair"
      />

      <Handle
        id="in-ctx:context"
        type="target"
        position={Position.Left}
        title="Context (multi-in)"
        style={{
          top: '52%',
          backgroundColor: getHandleColor({ handleId: 'in-ctx:context' }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-full cursor-crosshair"
      />

      <Handle
        id={`in-typed:${inputType}`}
        type="target"
        position={Position.Left}
        title={`Typed Input (${inputType}, single-in)`}
        style={{
          top: '78%',
          backgroundColor: getHandleColor({ handleId: `in-typed:${inputType}`, dataType: inputType }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-none cursor-crosshair"
      />
      <Handle
        id="in"
        type="target"
        position={Position.Left}
        style={{ top: '78%', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
      />

      {/* Node Body: 50% Left Icon (full height) + 50% Right Wrapped Centered Title */}
      <div className="relative z-10 w-full h-full flex flex-row items-center px-5 py-2 gap-2">
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden">
          <SpriteIcon
            packId={task.customIconId}
            fallbackRole={isHuman ? 'human_task' : 'agent_task'}
            state={resolveNodeSpriteState({
              status: task.status,
              activityState: task.execution?.activityState,
              leaseState: task.occupancy?.leaseState,
              blocker: task.occupancy?.blocker,
            })}
            size={92}
            animationSeed={(task as unknown as { animationSeed?: number }).animationSeed}
          />
        </div>
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden px-1">
          <h3
            className="atax-text-node-title w-full text-center m-0"
            style={getNodeTitleWrapStyle(titleColor, titleLayout)}
            title={task.title}
          >
            {task.title}
          </h3>
        </div>
      </div>

      <Handle
        id={`out-typed:${outputType}`}
        type="source"
        position={Position.Right}
        title={`Typed Output (${outputType})`}
        style={{
          top: '50%',
          backgroundColor: getHandleColor({ handleId: `out-typed:${outputType}`, dataType: outputType }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-full cursor-crosshair"
      />
      <Handle
        id="out"
        type="source"
        position={Position.Right}
        style={{ top: '50%', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
      />
    </div>
  );
});

const AgentRoamNode = React.memo(function AgentRoamNode({ data }: NodeProps) {
  const agent = data as unknown as AgentInstanceRecord & { shortModel: string };
  const isBound = agent.status === 'bound' || agent.status === 'attached' || agent.status === 'running';
  const isTerminated = agent.status === 'terminated' || agent.status === 'failed';
  const isFinished = agent.status === 'completed';
  const spriteState = isTerminated ? 'blocked' : isFinished ? 'finished' : 'active';
  const role = isBound ? 'bound_agent' : 'unbound_agent';

  return (
    <div
      data-testid={`agent-roam-sprite-${agent.agentId}`}
      data-agent-status={agent.status}
      title={`${agent.modelId} (${agent.status}) · ${agent.cyclesCompleted} cycle(s)${agent.lastClosingMessage ? ` — ${agent.lastClosingMessage}` : ''}`}
      className={`pointer-events-auto select-none flex flex-col items-center gap-1 ${
        isBound ? 'atax-agent-bound-ring rounded-full p-1 bg-[var(--atax-theme-canvas-panel)]/90' : 'atax-agent-roaming-float'
      }`}
    >
      <SpriteIcon
        fallbackRole={role}
        state={spriteState}
        size={48}
        label={`${agent.modelId} (${agent.status})`}
      />
      <span
        className={`px-1.5 py-0.5 rounded-xs border font-mono text-[9px] whitespace-nowrap shadow-md ${
          isBound
            ? 'bg-[var(--atax-theme-accent)] border-transparent text-[var(--atax-theme-canvas)] font-bold'
            : 'bg-[var(--atax-theme-canvas-panel-strong)]/95 border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)]'
        }`}
      >
        {isBound ? 'Working' : isFinished ? 'Done' : isTerminated ? 'Stopped' : 'Roam'} · {agent.shortModel}
      </span>
    </div>
  );
});

const FaultZoneNode = React.memo(function FaultZoneNode({ data }: NodeProps) {
  const fz = data as unknown as SemanticFaultZone;
  const simPct = Math.round((fz.highDimSimilarity ?? 0) * 100);
  const title = `False neighbor barrier: ${fz.sourceTitle} ↔ ${fz.targetTitle} appear close in 2D (${fz.distance2D}px), but are ${fz.distanceMultiplier}× farther apart in true high-D semantic space (${simPct}% similarity).`;
  return (
    <div
      className="relative flex items-center justify-center pointer-events-none select-none"
      style={{ width: 140, height: 48 }}
      data-testid="semantic-fault-zone-node"
    >
      <div
        aria-hidden="true"
        className="absolute w-32 h-3 rounded-full border border-dashed border-amber-400/70 bg-amber-500/15"
        style={{
          transform: `rotate(${fz.bisectorAngleDeg}deg)`,
          backgroundImage:
            'repeating-linear-gradient(45deg, rgba(245,158,11,0.22) 0px, rgba(245,158,11,0.22) 4px, transparent 4px, transparent 8px)',
        }}
      />
      <div
        title={title}
        className="relative z-10 pointer-events-auto px-2 py-0.5 rounded-full border border-amber-400/80 bg-[#1B120F]/95 text-amber-300 font-mono text-[10px] font-semibold shadow-md whitespace-nowrap"
      >
        ×{fz.distanceMultiplier} warp
      </div>
    </div>
  );
});

/**
 * SYSTEM NODE — Converted Vision Application Node (300 x 124).
 * Retains ONLY typed Input (`in-typed:<type>`) and typed Output (`out-typed:<type>`).
 * Owns its capabilities natively inside its linked repository (no `in-cap` or `in-ctx` handles).
 */
const SystemNode = React.memo(function SystemNode({ data, selected }: NodeProps) {
  const { theme } = useATAXTheme();
  const sys = data as unknown as EnrichedSystemDomainNodeData;
  const titleColor = theme.tokens.nodeText;
  const stroke = selected
    ? 'var(--atax-theme-node-border-selected)'
    : 'var(--atax-theme-node-border)';
  const inputType = sys.inputType || 'string';
  const outputType = sys.outputType || 'string';
  const titleLayout = computeNodeTitleLayout({
    title: sys.title,
    widthPx: Math.floor((SYSTEM_NODE_SIZE.width - 48) * 0.54),
    heightPx: SYSTEM_NODE_SIZE.height - 32,
    compact: true,
  });
  const repoLabel = sys.linkedRepo?.repository
    ? `${sys.linkedRepo.topology === 'polyrepo' ? 'poly' : 'mono'} · ${sys.linkedRepo.repository}`
    : null;

  return (
    <div
      data-node-id={sys.id}
      data-node-kind="system"
      data-node-shape="system-chassis"
      style={{
        boxShadow: selected ? `0 0 0 2.5px ${stroke}, var(--atax-theme-shadow)` : undefined,
      }}
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >
      <Handle
        id={`in-typed:${inputType}`}
        type="target"
        position={Position.Left}
        title={`Typed Input (${inputType}, single-in)`}
        style={{
          top: '50%',
          backgroundColor: getHandleColor({ handleId: `in-typed:${inputType}`, dataType: inputType }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-none cursor-crosshair"
      />

      <div className="relative z-10 w-full h-full flex flex-col justify-between px-5 py-2.5">
        <div className="flex-1 min-h-0 flex flex-row items-center gap-2">
          <div className="w-[46%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden">
            <SpriteIcon
              packId={sys.customIconId}
              fallbackRole="system"
              state={resolveNodeSpriteState({ status: sys.status })}
              size={76}
            />
          </div>
          <div className="w-[54%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden px-1">
            <h3
              className="atax-text-node-title w-full text-center m-0"
              style={getNodeTitleWrapStyle(titleColor, titleLayout)}
              title={sys.title}
            >
              {sys.title}
            </h3>
          </div>
        </div>
        {repoLabel && (
          <div
            data-testid={`system-repo-badge-${sys.id}`}
            className="mx-auto max-w-full px-2 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)]/90 font-mono text-[9px] text-[var(--atax-theme-text-muted)] truncate"
            title={repoLabel}
          >
            {repoLabel}
          </div>
        )}
      </div>

      <Handle
        id={`out-typed:${outputType}`}
        type="source"
        position={Position.Right}
        title={`Typed Output (${outputType})`}
        style={{
          top: '50%',
          backgroundColor: getHandleColor({ handleId: `out-typed:${outputType}`, dataType: outputType }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full cursor-crosshair"
      />
    </div>
  );
});

/**
 * SUBSYSTEM NODE — Microservice / Internal Module Node inside a System or Subsystem (268 x 90).
 * Retains ONLY typed Input (`in-typed:<type>`) and typed Output (`out-typed:<type>`).
 */
const SubsystemNode = React.memo(function SubsystemNode({ data, selected }: NodeProps) {
  const { theme } = useATAXTheme();
  const sub = data as unknown as EnrichedSystemDomainNodeData;
  const titleColor = theme.tokens.nodeText;
  const stroke = selected
    ? 'var(--atax-theme-node-border-selected)'
    : 'var(--atax-theme-node-border)';
  const inputType = sub.inputType || 'string';
  const outputType = sub.outputType || 'string';
  const titleLayout = computeNodeTitleLayout({
    title: sub.title,
    widthPx: Math.floor((SUBSYSTEM_NODE_SIZE.width - 44) * 0.58),
    heightPx: SUBSYSTEM_NODE_SIZE.height - 26,
    compact: true,
  });
  const repoTarget = sub.linkedRepo?.path
    ? `${sub.linkedRepo.repository}:${sub.linkedRepo.path}`
    : sub.linkedRepo?.repository || null;

  return (
    <div
      data-node-id={sub.id}
      data-node-kind="subsystem"
      data-node-shape="subsystem-module"
      style={{
        boxShadow: selected ? `0 0 0 2.5px ${stroke}, var(--atax-theme-shadow)` : undefined,
      }}
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >
      <Handle
        id={`in-typed:${inputType}`}
        type="target"
        position={Position.Left}
        title={`Typed Input (${inputType}, single-in)`}
        style={{
          top: '50%',
          backgroundColor: getHandleColor({ handleId: `in-typed:${inputType}`, dataType: inputType }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-none cursor-crosshair"
      />

      <div className="relative z-10 w-full h-full flex flex-col justify-between px-4 py-1.5">
        <div className="flex-1 min-h-0 flex flex-row items-center gap-2">
          <div className="w-[40%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden">
            <SpriteIcon
              packId={sub.customIconId}
              fallbackRole="subsystem"
              state={resolveNodeSpriteState({ status: sub.status })}
              size={58}
            />
          </div>
          <div className="w-[60%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden px-1">
            <h3
              className="atax-text-node-title w-full text-center m-0"
              style={getNodeTitleWrapStyle(titleColor, titleLayout)}
              title={sub.title}
            >
              {sub.title}
            </h3>
          </div>
        </div>
        {repoTarget && (
          <div
            data-testid={`subsystem-repo-badge-${sub.id}`}
            className="mx-auto max-w-full px-1.5 py-px rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)]/90 font-mono text-[8px] text-[var(--atax-theme-text-muted)] truncate"
            title={repoTarget}
          >
            {repoTarget}
          </div>
        )}
      </div>

      <Handle
        id={`out-typed:${outputType}`}
        type="source"
        position={Position.Right}
        title={`Typed Output (${outputType})`}
        style={{
          top: '50%',
          backgroundColor: getHandleColor({ handleId: `out-typed:${outputType}`, dataType: outputType }),
          borderColor: 'var(--atax-theme-handle-border)',
        }}
        className="!w-3 !h-3 !border-2 !rounded-full cursor-crosshair"
      />
    </div>
  );
});

const nodeTypes = {
  visionNode: VisionNode,
  goalNode: GoalNode,
  taskNode: TaskNode,
  systemNode: SystemNode,
  subsystemNode: SubsystemNode,
  agentRoamNode: AgentRoamNode,
  taskChecklistNode: TaskChecklistNode,
  scriptNode: ScriptNode,
  attachedCapabilityNode: AttachedCapabilityNode,
  multiInSingleOutNode: MultiInSingleOutNode,
  singleInMultiOutNode: SingleInMultiOutNode,
  fanOutNode: FanOutNode,
  objectVariableNode: ObjectVariableNode,
  fieldBreakNode: FieldBreakFlowNode,
  evalFlowNode: EvalFlowNode,
  stickyNoteNode: StickyNoteNode,
  groupBoxNode: GroupBoxNode,
  faultZoneNode: FaultZoneNode,
};

const edgeTypes = {
  smoothstep: DeletableEdge,
  deletable: DeletableEdge,
};

function getScopeKey(scope: VisionsGoalsScope, rootScopeKey = 'visions:root'): string {
  switch (scope.level) {
    case 'vision':
      return `visions:vision:${scope.visionId}`;
    case 'goal':
      return `visions:goal:${scope.goalId}`;
    case 'task':
      return `visions:task:${scope.taskId}`;
    case 'system':
      return `visions:system:${scope.systemId}`;
    case 'subsystem':
      return `visions:subsystem:${scope.subsystemId}`;
    default:
      return rootScopeKey;
  }
}

function branchingNodeTypeFromKind(kind: BranchingNodeKind): string {
  switch (kind) {
    case 'multi_in_single_out':
      return 'multiInSingleOutNode';
    case 'single_in_multi_out':
      return 'singleInMultiOutNode';
    case 'fan_out':
      return 'fanOutNode';
  }
}

function VisionsGoalsGraphCanvas({
  refreshTick = 0,
  onLoadingChange,
  brainId,
  brainName,
  brainScopeKey = 'visions:root',
  activeBrain: propActiveBrain,
  allBrains: propAllBrains,
  onBackToBrains,
}: VisionsGoalsGraphViewProps) {
  const { theme } = useATAXTheme();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rawSubstrate, setRawSubstrate] = useState<VisionsGoalsSubstrateResponse | null>(null);
  const [fetchedBrains, setFetchedBrains] = useState<BrainGraphRecord[]>([]);

  const [navScope, setNavScope] = useState<VisionsGoalsScope>({ level: 'root' });
  const [selectedItem, setSelectedItem] = useState<SelectedGraphItem | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);

  const [colorPrefs, setColorPrefs] = useState<NodeColorPreferences>(() => loadNodeColorPreferences());
  const [iconPrefs, setIconPrefs] = useState<NodeIconPreferences>(() => loadNodeIconPreferences());
  const [stickyNotes, setStickyNotes] = useState<StickyNoteItem[]>(() => loadStickyNotes());
  const [groupBoxes, setGroupBoxes] = useState<GroupingBoxItem[]>(() => loadGroupingBoxes());
  const [branchingNodes, setBranchingNodes] = useState<BranchingNodeItem[]>(() =>
    loadBranchingNodes()
  );
  const [customDomainNodes, setCustomDomainNodes] = useState<CustomDomainNodeItem[]>(() =>
    loadCustomDomainNodes()
  );
  const [objectVariables, setObjectVariables] = useState<ObjectVariableItem[]>(() =>
    loadObjectVariables()
  );
  const [fieldBreakNodes, setFieldBreakNodes] = useState<FieldBreakNodeItem[]>(() =>
    loadFieldBreakNodes()
  );
  const [evalNodes, setEvalNodes] = useState<EvalNodeItem[]>(() => loadEvalNodes());
  const [scriptNodes, setScriptNodes] = useState<ScriptNodeItem[]>(() => loadScriptNodes());
  const scriptNodesRef = useRef<ScriptNodeItem[]>(scriptNodes);
  scriptNodesRef.current = scriptNodes;
  const [taskSteps, setTaskSteps] = useState<TaskChecklistStepItem[]>(() => loadTaskSteps());
  const [customEdges, setCustomEdges] = useState<CustomEdgeItem[]>(() => loadCustomEdges());
  const [dismissedEdgeIds, setDismissedEdgeIds] = useState<string[]>(() => loadDismissedEdgeIds());
  const [dismissedAutoCaps, setDismissedAutoCaps] = useState<string[]>(() => loadDismissedAutoCapKeys());
  const [brokenProximityEdges, setBrokenProximityEdges] = useState<BrokenProximityEdgeRecord[]>(() =>
    loadBrokenProximityEdges()
  );
  const [autoConnectProximity, setAutoConnectProximity] = useState<boolean>(() =>
    loadAutoConnectProximity()
  );
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>(() => loadWorkflows());
  const [capabilities, setCapabilities] = useState<CapabilityRecord[]>([]);
  const [attachedCapabilities, setAttachedCapabilities] = useState<AttachedCapabilityItem[]>(() =>
    loadAttachedCapabilities()
  );
  const [connectionWarning, setConnectionWarning] = useState<string | null>(null);
  const [savedPositions, setSavedPositions] = useState<SavedNodePositionsMap>(() =>
    loadSavedNodePositions()
  );
  const [deadlineOverrides, setDeadlineOverrides] = useState<Record<string, NodeDeadlineOverride>>(
    () => loadDeadlineOverrides()
  );
  const [interactionTool, setInteractionTool] = useState<'select' | 'pan'>('select');
  const [dockCapabilityMenuOpen, setDockCapabilityMenuOpen] = useState(false);
  const [taskLiveDetail, setTaskLiveDetail] = useState<TaskGraphNodeData | null>(null);
  const [humanLiveWorkspace, setHumanLiveWorkspace] = useState<HumanTaskWorkspaceView | null>(null);
  const [loadingTaskWorkspace, setLoadingTaskWorkspace] = useState(false);
  const [taskWorkspaceError, setTaskWorkspaceError] = useState<string | null>(null);
  const [domainCreateDialog, setDomainCreateDialog] = useState<{
    domainKind: 'vision' | 'goal' | 'task' | 'system' | 'subsystem';
    actorType?: TaskExecutionActorType;
    flowX: number;
    flowY: number;
    title: string;
    description: string;
    domainTagsText: string;
    inputType: PortDataType;
    outputType: PortDataType;
    connectFrom?: { origin: HandleDragOrigin; option: CompatibleSpawnOption };
  } | null>(null);
  const [convertVisionDialog, setConvertVisionDialog] = useState<{
    vision: VisionGraphNodeData;
    storageMode: 'external_app' | 'atax_account';
    repository: string;
    branch: string;
    topology: RepoTopology;
    path: string;
    subsystemRepoOverrides: Record<string, string>;
    submitting?: boolean;
    error: string | null;
  } | null>(null);
  const [ataxGitHubAccount, setAtaxGitHubAccount] = useState<{
    configured: boolean;
    alias: string | null;
    owner: string | null;
    skillsOnlyRepo: string;
    capabilitiesRepo: string;
  }>({
    configured: false,
    alias: null,
    owner: null,
    skillsOnlyRepo: 'atax-skills-capabilities',
    capabilitiesRepo: 'atax-capabilities',
  });
  const [savingTaskWorkflow, setSavingTaskWorkflow] = useState(false);
  const [taskWorkflowNotice, setTaskWorkflowNotice] = useState<string | null>(null);
  const [varCreateDialog, setVarCreateDialog] = useState<{
    ownerScope: VariableScopeLevel;
    ownerId: string;
    name: string;
    valueType: PortDataType;
    initialValue: string;
  } | null>(null);
  const [fieldBreakDialog, setFieldBreakDialog] = useState<{
    direction: FieldBreakDirection;
    title: string;
    parentType: PortDataType;
    sourceVariableId: string | null;
    sourceOwner?: {
      nodeId: string;
      nodeTitle: string;
      portDirection: 'input' | 'output';
    } | null;
    flowX: number;
    flowY: number;
    availableFields: FieldPieceSpec[];
    selectedFieldIds: string[];
    origin: HandleDragOrigin;
    option: CompatibleSpawnOption;
  } | null>(null);
  const [nodePortSchemas, setNodePortSchemas] = useState<NodePortSchemasMap>(() => loadNodePortSchemas());
  const [nodeFieldDialog, setNodeFieldDialog] = useState<NodeFieldDialogState | null>(null);
  const [domainTagInput, setDomainTagInput] = useState('');
  const [domainTagSaving, setDomainTagSaving] = useState(false);
  const [domainTagError, setDomainTagError] = useState<string | null>(null);
  const [semanticSearchQuery, setSemanticSearchQuery] = useState('');
  const [semanticSearchOpen, setSemanticSearchOpen] = useState(false);
  const [semanticActionNotice, setSemanticActionNotice] = useState<string | null>(null);
  const [showWarpOverlay, setShowWarpOverlay] = useState(false);
  const [activeAgents, setActiveAgents] = useState<AgentInstanceRecord[]>([]);
  const [roamTick, setRoamTick] = useState(0);
  const [spawningAgents, setSpawningAgents] = useState(false);
  const [spawnNotice, setSpawnNotice] = useState<string | null>(null);
  const [taskWorkflowRuns, setTaskWorkflowRuns] = useState<Record<string, TaskWorkflowRunResult>>({});
  const [runningTaskWorkflow, setRunningTaskWorkflow] = useState(false);
  const [compiledCodeModal, setCompiledCodeModal] = useState<{
    title: string;
    code: string;
    run: TaskWorkflowRunResult | null;
  } | null>(null);

  const connectOriginRef = useRef<HandleDragOrigin | null>(null);
  const pendingNodeClickTimerRef = useRef<number | null>(null);
  const { fitView, getViewport, setViewport, setCenter, screenToFlowPosition } = useReactFlow();
  const canvasWrapperRef = useRef<HTMLDivElement | null>(null);

  const scopeKey = useMemo(() => getScopeKey(navScope, brainScopeKey), [navScope, brainScopeKey]);
  const [nodeSeeds, setNodeSeeds] = useState<Record<string, number>>({});
  const [predictiveActive, setPredictiveActive] = useState(false);
  const [predictiveScenarioIndex, setPredictiveScenarioIndex] = useState(0);

  const fetchData = useCallback(async () => {
    setLoading(true);
    onLoadingChange?.(true);
    setError(null);
    try {
      await pullVisualStateFromServer();
      setStickyNotes(loadStickyNotes());
      setGroupBoxes(loadGroupingBoxes());
      setBranchingNodes(loadBranchingNodes());
      setCustomDomainNodes(loadCustomDomainNodes());
      setObjectVariables(loadObjectVariables());
      setFieldBreakNodes(loadFieldBreakNodes());
      setEvalNodes(loadEvalNodes());
      setScriptNodes(loadScriptNodes());
      setTaskSteps(loadTaskSteps());
      setCustomEdges(loadCustomEdges());
      setDismissedEdgeIds(loadDismissedEdgeIds());
      setDismissedAutoCaps(loadDismissedAutoCapKeys());
      setBrokenProximityEdges(loadBrokenProximityEdges());
      setAutoConnectProximity(loadAutoConnectProximity());
      setWorkflows(loadWorkflows());
      setAttachedCapabilities(loadAttachedCapabilities());
      setSavedPositions(loadSavedNodePositions());
      setColorPrefs(loadNodeColorPreferences());
      setIconPrefs(loadNodeIconPreferences());
      setDeadlineOverrides(loadDeadlineOverrides());
      setNodePortSchemas(loadNodePortSchemas());

      const [res, capPayload, agentsPayload, brainsPayload] = await Promise.all([
        fetch('/api/substrate/visions-goals'),
        fetch('/api/substrate/capabilities')
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetch('/api/substrate/agents')
          .then((r) => (r.ok ? (r.json() as Promise<ActiveAgentsSubstrateResponse>) : null))
          .catch(() => null),
        fetch('/api/domain-space/brains')
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      if (!res.ok) {
        throw new Error(`Failed to load Visions substrate (${res.status} ${res.statusText})`);
      }
      const json: VisionsGoalsSubstrateResponse = await res.json();
      setRawSubstrate(json);
      if (capPayload && Array.isArray((capPayload as { capabilities?: unknown }).capabilities)) {
        setCapabilities((capPayload as { capabilities: CapabilityRecord[] }).capabilities);
      }
      if (agentsPayload && Array.isArray(agentsPayload.agents)) {
        setActiveAgents(agentsPayload.agents);
      }
      if (brainsPayload && typeof brainsPayload === 'object') {
        const bp = brainsPayload as { brains?: BrainGraphRecord[]; workingBrain?: BrainGraphRecord };
        const list: BrainGraphRecord[] = [
          ...(Array.isArray(bp.brains) ? bp.brains : []),
          ...(bp.workingBrain ? [bp.workingBrain] : []),
        ];
        if (list.length > 0) setFetchedBrains(list);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  useEffect(() => {
    fetchData();
  }, [fetchData, refreshTick]);

  // Event-driven live updates from Supabase Realtime (zero polling)
  useSubstrateEvents({
    tables: ['atax_agent_instances', 'atax_work_sockets', 'visions', 'goals', 'tasks', 'work_nodes'],
    onEvent: (event) => {
      if (event.table === 'atax_agent_instances') {
        setRoamTick((t) => t + 1);
        const rec = event.record;
        const oldRec = event.oldRecord;
        if (event.eventType === 'DELETE') {
          const deletedId = String(oldRec?.agent_id || rec?.agent_id || '');
          if (deletedId) {
            setActiveAgents((prev) => prev.filter((a) => a.agentId !== deletedId));
          }
          return;
        }
        if (rec && rec.agent_id) {
          const profileObj = rec.intelligence_profile && typeof rec.intelligence_profile === 'object' && !Array.isArray(rec.intelligence_profile)
            ? (rec.intelligence_profile as Record<string, unknown>)
            : null;
          const mapped: AgentInstanceRecord = {
            agentId: String(rec.agent_id),
            modelId: String(rec.model_id || ''),
            providerId: rec.provider_id ? String(rec.provider_id) : '',
            accountAlias: rec.account_alias ? String(rec.account_alias) : null,
            status: String(rec.status || 'unbound'),
            socketType: rec.socket_type ? String(rec.socket_type) : null,
            socketId: rec.socket_id ? String(rec.socket_id) : null,
            intelligenceScore: Number(rec.intelligence_score ?? profileObj?.intelligence_score ?? 0),
            dimensions: profileObj?.dimensions && typeof profileObj.dimensions === 'object' && !Array.isArray(profileObj.dimensions)
              ? (profileObj.dimensions as Record<string, number>)
              : {},
            domainTags: Array.isArray(profileObj?.domainTags) ? profileObj.domainTags.map(String) : [],
            cyclesCompleted: Number(rec.cycles_completed ?? 0),
            lastClosingMessage: rec.last_closing_message ? String(rec.last_closing_message) : null,
            attachedAt: rec.attached_at ? String(rec.attached_at) : null,
            expiresAt: rec.expires_at ? String(rec.expires_at) : null,
            updatedAt: String(rec.updated_at || new Date().toISOString()),
          };
          setActiveAgents((prev) => {
            const idx = prev.findIndex((a) => a.agentId === mapped.agentId);
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = mapped;
              return next;
            }
            return [mapped, ...prev];
          });
        }
        return;
      }
      void fetchData();
    },
  });

  const handleTriggerAgentSpawn = useCallback(async () => {
    if (spawningAgents) return;
    setSpawningAgents(true);
    setSpawnNotice(null);
    try {
      const res = await fetch('/api/substrate/agents/spawn', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ maxAgents: 3, maxCyclesPerAgent: 5 }),
      });
      const body = (await res.json().catch(() => null)) as {
        spawned?: number;
        cyclesCompleted?: number;
        reason?: string;
        error?: string;
      } | null;
      if (!res.ok) {
        throw new Error(body?.error || `HTTP ${res.status}`);
      }
      const spawned = Number(body?.spawned ?? 0);
      const cycles = Number(body?.cyclesCompleted ?? 0);
      setSpawnNotice(
        spawned > 0
          ? `Spawned ${spawned} agent(s) · ${cycles} socket cycle(s)`
          : body?.reason === 'no_ready_sockets'
            ? 'No ready WorkSockets on graph'
            : 'Agent sweep complete (0 matched)'
      );
      await fetchData();
    } catch (err) {
      setSpawnNotice(err instanceof Error ? err.message : 'Unable to spawn agents.');
    } finally {
      setSpawningAgents(false);
    }
  }, [fetchData, spawningAgents]);

  const customDomainIds = useMemo(
    () => new Set(customDomainNodes.map((n) => n.id)),
    [customDomainNodes]
  );

  const convertedVisionIds = useMemo(
    () =>
      new Set(
        customDomainNodes
          .filter((n) => n.domainKind === 'system' && n.convertedFromVisionId)
          .map((n) => n.convertedFromVisionId as string)
      ),
    [customDomainNodes]
  );

  // Merge custom user-created Visions/Goals/Tasks cleanly into substrateData
  const substrateData = useMemo(() => {
    if (!rawSubstrate) return null;

    const customVisions: VisionGraphNodeData[] = customDomainNodes
      .filter((n) => n.domainKind === 'vision')
      .map((n) => {
        const tags = Array.isArray(n.domainTags) ? n.domainTags : [];
        return {
          id: n.id,
          readableKey: n.readableKey,
          title: n.title,
          description: n.description,
          targetType: 'custom',
          targetLabel: n.subtitle || 'flow',
          status: n.status || 'active',
          inputType: nodePortSchemas[n.id]?.inputType ?? n.inputType ?? 'any',
          outputType: nodePortSchemas[n.id]?.outputType ?? n.outputType ?? 'any',
          inputFields: nodePortSchemas[n.id]?.inputFields ?? n.inputFields ?? [],
          outputFields: nodePortSchemas[n.id]?.outputFields ?? n.outputFields ?? [],
          goalsCount: customDomainNodes.filter((g) => g.domainKind === 'goal' && g.parentId === n.id)
            .length,
          createdAt: null,
          deadlineAt: null,
          domainTags: tags,
          domainCoordinate: tags.length > 0 ? projectDomainTagsTo3D(tags) : null,
          position: { x: n.x, y: n.y },
        };
      });

    const customGoals: GoalGraphNodeData[] = customDomainNodes
      .filter((n) => n.domainKind === 'goal')
      .map((n) => ({
        id: n.id,
        readableKey: n.readableKey,
        visionId: n.parentId || null,
        title: n.title,
        description: n.description,
        goalType: n.subtitle || 'flow',
        priority: 0.75,
        status: n.status || 'active',
        inputType: nodePortSchemas[n.id]?.inputType ?? n.inputType ?? 'any',
        outputType: nodePortSchemas[n.id]?.outputType ?? n.outputType ?? 'any',
        inputFields: nodePortSchemas[n.id]?.inputFields ?? n.inputFields ?? [],
        outputFields: nodePortSchemas[n.id]?.outputFields ?? n.outputFields ?? [],
        blockerNotoriety: 0,
        progress: 0,
        maxIterations: 0,
        currentIteration: 0,
        tasksCount: customDomainNodes.filter((t) => t.domainKind === 'task' && t.parentId === n.id)
          .length,
        createdAt: null,
        deadlineAt: null,
        domainTags: Array.isArray(n.domainTags) ? n.domainTags : [],
        position: { x: n.x, y: n.y },
      }));

    const customTasks: TaskGraphNodeData[] = customDomainNodes
      .filter((n) => n.domainKind === 'task')
      .map((n) => ({
        id: n.id,
        readableKey: n.readableKey,
        goalId: n.parentId || null,
        parentTaskId: null,
        title: n.title,
        description: n.description,
        taskType: n.subtitle || 'flow',
        status: n.status || 'queued',
        verificationStatus: 'not_started',
        executionActorType: n.executionActorType || 'agent',
        inputType: nodePortSchemas[n.id]?.inputType ?? n.inputType ?? 'any',
        outputType: nodePortSchemas[n.id]?.outputType ?? n.outputType ?? 'any',
        inputFields: nodePortSchemas[n.id]?.inputFields ?? n.inputFields ?? [],
        outputFields: nodePortSchemas[n.id]?.outputFields ?? n.outputFields ?? [],
        humanWorkspace: null,
        evalScript: '',
        inputs: n.inputType ? [`typed:${n.inputType}`] : [],
        outputs: n.outputType ? [`typed:${n.outputType}`] : [],
        toolsAvailable: [],
        contextLimit: null,
        checkpoints: [],
        occupancy: {
          agentDisplayLabel: null,
          claimedAt: null,
          heartbeatAt: null,
          claimExpiresAt: null,
          leaseState: 'no_claim',
          currentStep: null,
          blocker: null,
        },
        blockerNotoriety: 0,
        domainTags: Array.isArray(n.domainTags) ? n.domainTags : [],
        position: { x: n.x, y: n.y },
      }));

    const mergedVisions: VisionGraphNodeData[] = rawSubstrate.visions
      .map((v) => ({
        ...v,
        inputType: nodePortSchemas[v.id]?.inputType ?? v.inputType,
        outputType: nodePortSchemas[v.id]?.outputType ?? v.outputType,
        inputFields: nodePortSchemas[v.id]?.inputFields ?? v.inputFields ?? [],
        outputFields: nodePortSchemas[v.id]?.outputFields ?? v.outputFields ?? [],
      } as VisionGraphNodeData))
      .concat(customVisions);

    const mergedGoals: GoalGraphNodeData[] = rawSubstrate.goals
      .map((g) => ({
        ...g,
        inputType: nodePortSchemas[g.id]?.inputType ?? g.inputType,
        outputType: nodePortSchemas[g.id]?.outputType ?? g.outputType,
        inputFields: nodePortSchemas[g.id]?.inputFields ?? g.inputFields ?? [],
        outputFields: nodePortSchemas[g.id]?.outputFields ?? g.outputFields ?? [],
      } as GoalGraphNodeData))
      .concat(customGoals);

    const mergedTasks: TaskGraphNodeData[] = rawSubstrate.tasks
      .map((t) => ({
        ...t,
        inputType: nodePortSchemas[t.id]?.inputType ?? t.inputType,
        outputType: nodePortSchemas[t.id]?.outputType ?? t.outputType,
        inputFields: nodePortSchemas[t.id]?.inputFields ?? t.inputFields ?? [],
        outputFields: nodePortSchemas[t.id]?.outputFields ?? t.outputFields ?? [],
      } as TaskGraphNodeData))
      .concat(customTasks);

    const normalized = normalizeVisionsHierarchy(mergedVisions, mergedGoals);

    return {
      ...rawSubstrate,
      visions: normalized.visions,
      goals: normalized.goals,
      tasks: mergedTasks,
    };
  }, [rawSubstrate, customDomainNodes, nodePortSchemas]);

  // Base layout computed from rawSubstrate + navScope + scoped customEdges (enabling edge-induced semantic warp & nested parent-anchored space)
  const baseSubstrateGraph = useMemo(() => {
    if (!rawSubstrate) return { nodes: [], edges: [] };
    const normalized = normalizeVisionsHierarchy(rawSubstrate.visions, rawSubstrate.goals);
    const scopedFlowEdges = customEdges
      .filter((ce) => ce.scopeKey === scopeKey)
      .map((ce) => ({ source: ce.source, target: ce.target }));
    return buildVisionsGoalsGraph({
      visions: normalized.visions,
      goals: normalized.goals,
      tasks: rawSubstrate.tasks,
      edges: rawSubstrate.edges,
      customEdges: scopedFlowEdges,
      scope: navScope,
    });
  }, [rawSubstrate, navScope, customEdges, scopeKey]);

  const resolvedBrains = useMemo(
    () => (propAllBrains && propAllBrains.length > 0 ? propAllBrains : fetchedBrains),
    [propAllBrains, fetchedBrains]
  );

  const resolvedActiveBrain = useMemo(() => {
    if (propActiveBrain) return propActiveBrain;
    return (
      resolvedBrains.find((b) =>
        brainId ? b.id === brainId : b.scopeKey === brainScopeKey
      ) || null
    );
  }, [propActiveBrain, resolvedBrains, brainId, brainScopeKey]);

  const capabilityCandidateTags = useMemo(() => {
    const slugs = new Set<string>();
    for (const cap of capabilities) {
      for (const entry of deriveCapabilityDomainTags(cap)) {
        if (entry.slug) slugs.add(entry.slug);
      }
    }
    return Array.from(slugs);
  }, [capabilities]);

  const composeBrainFabricFn = useMemo(() => {
    if (!resolvedActiveBrain) return undefined;
    const mounts = Array.isArray(resolvedActiveBrain.mounts) ? resolvedActiveBrain.mounts : [];
    const masks = Array.isArray(resolvedActiveBrain.masks) ? resolvedActiveBrain.masks : [];
    if (mounts.length === 0 && masks.length === 0) return undefined;

    type ComposeMountItem = NonNullable<Parameters<typeof composeBrainDistortions>[1]>[number];
    type BrainWithOptionalGraph = BrainGraphRecord & {
      graph?: {
        customNodes?: Array<Record<string, unknown>>;
        stickyNotes?: Array<Record<string, unknown>>;
        edges?: Array<{ source?: string; target?: string }>;
      };
    };

    const mountedItems: ComposeMountItem[] = mounts.map((m) => {
      const targetBrain = resolvedBrains.find((b) => b.id === m.brainId) as
        | BrainWithOptionalGraph
        | undefined;
      let distortion: ComposeMountItem['distortion'] =
        (targetBrain?.distortion as ComposeMountItem['distortion']) ?? null;
      if (!distortion && targetBrain?.graph) {
        const gCustom = Array.isArray(targetBrain.graph.customNodes)
          ? targetBrain.graph.customNodes
          : [];
        const gNotes = Array.isArray(targetBrain.graph.stickyNotes)
          ? targetBrain.graph.stickyNotes
          : [];
        const gEdges = Array.isArray(targetBrain.graph.edges) ? targetBrain.graph.edges : [];
        const localInputs = [
          ...gCustom.map((cn: Record<string, unknown>) => ({
            id: String(cn.id || ''),
            kind: String(cn.domainKind || 'vision'),
            title: String(cn.title || cn.id || ''),
            x: Number(cn.x) || 0,
            y: Number(cn.y) || 0,
            domainTags: Array.isArray(cn.domainTags) ? (cn.domainTags as string[]) : [],
          })),
          ...gNotes.map((sn: Record<string, unknown>) => ({
            id: String(sn.id || ''),
            kind: 'sticky_note',
            title: String(sn.name || sn.id || ''),
            x: Number(sn.x) || 0,
            y: Number(sn.y) || 0,
            domainTags: Array.isArray(sn.domainTags) ? (sn.domainTags as string[]) : [],
          })),
        ].filter((item) => item.id && item.domainTags.length > 0);
        if (localInputs.length > 0) {
          const validEdges = gEdges
            .filter((e): e is { source: string; target: string } => Boolean(e?.source && e?.target));
          distortion = extractSparseDistortionDelta(
            computeSemanticFabricDistortion(localInputs, validEdges)
          );
        }
      }
      return {
        brainId: m.brainId,
        name: m.name,
        op: m.op,
        weight: m.weight,
        distortion,
      };
    });

    return (localFabric: ReturnType<typeof computeSemanticFabricDistortion>) =>
      composeBrainDistortions(
        localFabric,
        mountedItems,
        masks as unknown as Parameters<typeof composeBrainDistortions>[2]
      ) as unknown as ReturnType<typeof computeSemanticFabricDistortion>;
  }, [resolvedActiveBrain, resolvedBrains]);

  // Focus-driven 64D Brain Router: entering a Vision inside the Working Brain automatically
  // evaluates 64D resonance and shifts mounted preset Brains to match that Vision's domain.
  useEffect(() => {
    if (navScope.level !== 'vision' || resolvedActiveBrain?.kind !== 'working') return;
    if ((resolvedActiveBrain.autoMountMode || 'auto') !== 'auto') return;
    const visionId = navScope.visionId;
    if (!visionId) return;
    void fetch('/api/domain-space/brains/working/route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ focusVisionId: visionId }),
    }).catch(() => undefined);
  }, [navScope, resolvedActiveBrain?.kind, resolvedActiveBrain?.autoMountMode]);

  // Semantic 64D spacing applies at the Vision level (root/brain) and Goal level (inside a Vision).
  // Tasks inside a Goal (navScope.level === 'goal') use plain node-graph spacing (no semantic layout/distortion).
  const isSemanticLayoutScope = navScope.level === 'root' || navScope.level === 'vision';

  // Inside a Vision (navScope.level === 'vision'), Goals only see Capabilities & Sticky Notes connected
  // to the parent Vision, and the inner semantic space starts distorted by the parent Vision's tags.
  const parentVisionScopedContext = useMemo(() => {
    if (navScope.level !== 'vision') {
      return {
        parentVisionTags: [] as string[],
        connectedCapabilities: capabilities,
        inheritedStickyNotes: [] as StickyNoteItem[],
      };
    }
    const visionId = navScope.visionId;
    const subVision = substrateData?.visions.find((v) => v.id === visionId) || null;
    const customVision = customDomainNodes.find((cn) => cn.id === visionId) || null;
    let parentVisionTags: string[] = [];
    if (subVision) {
      const explicit = Array.isArray(subVision.domainTags) ? subVision.domainTags : [];
      parentVisionTags =
        explicit.length > 0 ? explicit : resolveVisionTagEntries(subVision).map((t) => t.slug);
    } else if (customVision && Array.isArray(customVision.domainTags)) {
      parentVisionTags = customVision.domainTags;
    }

    const connectedCapSlugs = new Set<string>();
    const connectedCapIds = new Set<string>();
    const connectedNoteIds = new Set<string>();

    const attachedById = new Map(attachedCapabilities.map((ac) => [ac.id, ac]));
    for (const edge of customEdges) {
      if (edge.scopeKey === scopeKey) continue;
      const otherId =
        edge.source === visionId ? edge.target : edge.target === visionId ? edge.source : null;
      if (!otherId) continue;
      if (otherId.startsWith(SEMANTIC_CAPABILITY_NODE_PREFIX)) {
        connectedCapSlugs.add(otherId.slice(SEMANTIC_CAPABILITY_NODE_PREFIX.length).toLowerCase());
      } else if (attachedById.has(otherId)) {
        const ac = attachedById.get(otherId)!;
        if (ac.targetSlug) connectedCapSlugs.add(ac.targetSlug.toLowerCase());
        if (ac.targetId) connectedCapIds.add(ac.targetId);
      } else {
        connectedNoteIds.add(otherId);
      }
    }

    const connectedCapabilities = capabilities.filter((cap) => {
      const slug = String(cap.slug || '').trim().toLowerCase();
      const id = String(cap.id || '').trim();
      return (slug && connectedCapSlugs.has(slug)) || (id && connectedCapIds.has(id));
    });

    const localSourceIds = new Set(
      stickyNotes
        .filter((n) => n.scopeKey === scopeKey)
        .map((n) => n.sourceNoteId || n.id)
    );
    const inheritedStickyNotes: StickyNoteItem[] = [];
    let proxyIdx = 0;
    for (const note of stickyNotes) {
      if (note.isHeartbeat || note.scopeKey === scopeKey) continue;
      const stableId = note.sourceNoteId || note.id;
      if (!connectedNoteIds.has(note.id) && !connectedNoteIds.has(stableId)) continue;
      if (localSourceIds.has(stableId)) continue;
      localSourceIds.add(stableId);
      const resolvedType =
        note.noteType === 'rule_set'
          ? 'rule_set'
          : note.noteType === 'memory'
            ? 'memory'
            : 'context';
      inheritedStickyNotes.push({
        id: `proxy:${scopeKey}:${stableId}`,
        scopeKey,
        noteType: resolvedType,
        name: note.name || (resolvedType === 'rule_set' ? `Vision Rules ${proxyIdx + 1}` : `Vision Memory ${proxyIdx + 1}`),
        text: note.text,
        ...(resolvedType === 'rule_set' && note.rules ? { rules: [...note.rules] } : {}),
        ...(Array.isArray(note.domainTags) && note.domainTags.length > 0
          ? { domainTags: [...note.domainTags] }
          : {}),
        color: note.color,
        x: 24 + (proxyIdx % 3) * 240,
        y: -200 - Math.floor(proxyIdx / 3) * 180,
        width: note.width || 220,
        height: note.height || 164,
        sourceNoteId: stableId,
        isProxy: true,
        readOnly: true,
      });
      proxyIdx += 1;
    }

    return {
      parentVisionTags,
      connectedCapabilities,
      inheritedStickyNotes,
    };
  }, [navScope, substrateData, customDomainNodes, customEdges, scopeKey, attachedCapabilities, capabilities, stickyNotes]);

  // Inside a Goal (navScope.level === 'goal'), Tasks use plain node-graph spacing and inherit
  // all Capabilities & Sticky Notes connected to the parent Goal.
  const parentGoalInheritedContext = useMemo(() => {
    if (navScope.level !== 'goal') {
      return {
        inheritedCapabilities: [] as AttachedCapabilityItem[],
        inheritedStickyNotes: [] as StickyNoteItem[],
      };
    }
    const goalId = navScope.goalId;
    const connectedCapSlugs = new Set<string>();
    const connectedCapIds = new Set<string>();
    const connectedNoteIds = new Set<string>();
    const attachedById = new Map(attachedCapabilities.map((ac) => [ac.id, ac]));

    for (const edge of customEdges) {
      if (edge.scopeKey === scopeKey) continue;
      const otherId =
        edge.source === goalId ? edge.target : edge.target === goalId ? edge.source : null;
      if (!otherId) continue;
      if (otherId.startsWith(SEMANTIC_CAPABILITY_NODE_PREFIX)) {
        connectedCapSlugs.add(otherId.slice(SEMANTIC_CAPABILITY_NODE_PREFIX.length).toLowerCase());
      } else if (attachedById.has(otherId)) {
        const ac = attachedById.get(otherId)!;
        if (ac.targetSlug) connectedCapSlugs.add(ac.targetSlug.toLowerCase());
        if (ac.targetId) connectedCapIds.add(ac.targetId);
      } else {
        connectedNoteIds.add(otherId);
        // Unwrap proxy:<visionScope>:<stableNoteId> back to stableNoteId
        if (otherId.startsWith('proxy:')) {
          const parts = otherId.split(':');
          const unwrapped = parts[parts.length - 1];
          if (unwrapped) connectedNoteIds.add(unwrapped);
        }
      }
    }

    const localCapSlugs = new Set(
      attachedCapabilities
        .filter((ac) => ac.scopeKey === scopeKey)
        .map((ac) => String(ac.targetSlug || ac.targetId || '').toLowerCase())
    );
    const inheritedCapabilities: AttachedCapabilityItem[] = [];
    let capIdx = 0;
    for (const cap of capabilities) {
      const slug = String(cap.slug || '').trim().toLowerCase();
      const id = String(cap.id || '').trim();
      if (!((slug && connectedCapSlugs.has(slug)) || (id && connectedCapIds.has(id)))) continue;
      if (localCapSlugs.has(slug) || localCapSlugs.has(id.toLowerCase())) continue;
      inheritedCapabilities.push({
        id: `inherited-cap:${scopeKey}:${slug || id}`,
        scopeKey,
        kind: 'capability',
        targetId: cap.id,
        targetSlug: cap.slug,
        title: cap.name,
        description: cap.description || '',
        x: 40 + (capIdx % 3) * 260,
        y: -170 - Math.floor(capIdx / 3) * 140,
      });
      capIdx += 1;
    }

    const localSourceIds = new Set(
      stickyNotes
        .filter((n) => n.scopeKey === scopeKey)
        .map((n) => n.sourceNoteId || n.id)
    );
    const inheritedStickyNotes: StickyNoteItem[] = [];
    let noteIdx = 0;
    for (const note of stickyNotes) {
      if (note.isHeartbeat || note.scopeKey === scopeKey) continue;
      const stableId = note.sourceNoteId || note.id;
      if (!connectedNoteIds.has(note.id) && !connectedNoteIds.has(stableId)) continue;
      if (localSourceIds.has(stableId)) continue;
      localSourceIds.add(stableId);
      const resolvedType =
        note.noteType === 'rule_set'
          ? 'rule_set'
          : note.noteType === 'memory'
            ? 'memory'
            : 'context';
      inheritedStickyNotes.push({
        id: `proxy:${scopeKey}:${stableId}`,
        scopeKey,
        noteType: resolvedType,
        name: note.name || (resolvedType === 'rule_set' ? `Goal Rules ${noteIdx + 1}` : `Goal Context ${noteIdx + 1}`),
        text: note.text,
        ...(resolvedType === 'rule_set' && note.rules ? { rules: [...note.rules] } : {}),
        ...(Array.isArray(note.domainTags) && note.domainTags.length > 0
          ? { domainTags: [...note.domainTags] }
          : {}),
        color: note.color,
        x: 40 + (noteIdx % 3) * 250,
        y: -340 - Math.floor(noteIdx / 3) * 180,
        width: note.width || 220,
        height: note.height || 164,
        sourceNoteId: stableId,
        isProxy: true,
        readOnly: true,
      });
      noteIdx += 1;
    }

    return { inheritedCapabilities, inheritedStickyNotes };
  }, [navScope, attachedCapabilities, customEdges, scopeKey, capabilities, stickyNotes]);

  const semanticLayoutState = useMemo(() => {
    if (!isSemanticLayoutScope) return null;
    const semanticNodes: Array<{
      id: string;
      kind: string;
      noteType?: string;
      isHeartbeat?: boolean;
      isProxy?: boolean;
      allowProximity?: boolean;
      title: string;
      width: number;
      height: number;
      domainTags: string[];
    }> = [];

    for (const node of baseSubstrateGraph.nodes) {
      if (
        scopeKey === 'visions:root' &&
        node.type === 'visionNode' &&
        convertedVisionIds.has(node.id)
      ) {
        continue;
      }
      const rawData = node.data as Record<string, unknown>;
      if (node.type === 'visionNode') {
        const visionObj = rawData as unknown as VisionGraphNodeData;
        const explicitTags = Array.isArray(visionObj.domainTags) ? visionObj.domainTags : [];
        const tags =
          explicitTags.length > 0
            ? explicitTags
            : resolveVisionTagEntries(visionObj).map((t) => t.slug);
        semanticNodes.push({
          id: node.id,
          kind: 'vision',
          title: String(rawData.title || node.id),
          width: VISION_NODE_SIZE.width,
          height: VISION_NODE_SIZE.height,
          domainTags: tags,
        });
      } else if (node.type === 'goalNode') {
        const rawTags = Array.isArray(rawData.domainTags) ? (rawData.domainTags as string[]) : [];
        semanticNodes.push({
          id: node.id,
          kind: 'goal',
          title: String(rawData.title || node.id),
          width: GOAL_NODE_SIZE.width,
          height: GOAL_NODE_SIZE.height,
          domainTags: rawTags,
        });
      }
    }

    for (const cn of customDomainNodes) {
      if (cn.scopeKey !== scopeKey) continue;
      if (cn.domainKind === 'vision' && !(scopeKey === 'visions:root' && convertedVisionIds.has(cn.id))) {
        semanticNodes.push({
          id: cn.id,
          kind: 'vision',
          title: cn.title,
          width: VISION_NODE_SIZE.width,
          height: VISION_NODE_SIZE.height,
          domainTags: Array.isArray(cn.domainTags) ? cn.domainTags : [],
        });
      } else if (cn.domainKind === 'goal') {
        semanticNodes.push({
          id: cn.id,
          kind: 'goal',
          title: cn.title,
          width: GOAL_NODE_SIZE.width,
          height: GOAL_NODE_SIZE.height,
          domainTags: Array.isArray(cn.domainTags) ? cn.domainTags : [],
        });
      }
    }

    const resolvedNotes =
      navScope.level === 'vision'
        ? [
            ...resolveScopedContextNotes(stickyNotes, scopeKey, []),
            ...parentVisionScopedContext.inheritedStickyNotes,
          ]
        : resolveScopedContextNotes(stickyNotes, scopeKey, []);
    for (const n of resolvedNotes) {
      semanticNodes.push({
        id: n.id,
        kind: 'sticky_note',
        noteType: n.noteType || 'context',
        isHeartbeat: Boolean(n.isHeartbeat),
        isProxy: Boolean(n.isProxy),
        allowProximity: navScope.level === 'vision' && Boolean(n.isProxy),
        title: n.name || n.text || n.id,
        width: n.width || 220,
        height: n.height || 164,
        domainTags: Array.isArray(n.domainTags) ? n.domainTags : [],
      });
    }

    // Root (Vision level) exposes all global capabilities; Vision inner space (Goal level)
    // exposes ONLY capabilities connected to the parent Vision.
    const scopedCapabilitiesForFabric =
      navScope.level === 'vision'
        ? parentVisionScopedContext.connectedCapabilities
        : capabilities;
    const ambientCapabilities =
      navScope.level === 'root' || navScope.level === 'vision'
        ? buildAmbientSemanticCapabilityNodes(scopedCapabilitiesForFabric, {
            width: ATTACHED_CAPABILITY_NODE_SIZE.width,
            height: ATTACHED_CAPABILITY_NODE_SIZE.height,
          })
        : [];
    for (const ac of ambientCapabilities) {
      semanticNodes.push({
        id: ac.id,
        kind: 'capability',
        title: ac.title,
        width: ac.width,
        height: ac.height,
        domainTags: ac.domainTags,
      });
    }

    const dismissedSet = new Set(dismissedEdgeIds);
    const activeEdgesForLayout = [
      ...baseSubstrateGraph.edges
        .filter((e) => !dismissedSet.has(e.id))
        .map((e) => ({ source: e.source, target: e.target })),
      ...customEdges
        .filter(
          (ce) =>
            ce.scopeKey === scopeKey &&
            !ce.id.startsWith('auto-prox:') &&
            !ce.id.startsWith('auto-prox-cap:')
        )
        .map((ce) => ({ source: ce.source, target: ce.target })),
    ];

    const layout = computeSemanticFabricLayout2D(semanticNodes, activeEdgesForLayout, {
      composeFabric: composeBrainFabricFn,
      extraCandidateTags: capabilityCandidateTags,
      parentContextTags:
        navScope.level === 'vision' ? parentVisionScopedContext.parentVisionTags : undefined,
    });

    return {
      ...layout,
      semanticNodes,
    };
  }, [
    isSemanticLayoutScope,
    baseSubstrateGraph.nodes,
    baseSubstrateGraph.edges,
    scopeKey,
    convertedVisionIds,
    customDomainNodes,
    navScope,
    substrateData,
    stickyNotes,
    dismissedEdgeIds,
    customEdges,
    composeBrainFabricFn,
    capabilityCandidateTags,
    capabilities,
    parentVisionScopedContext,
  ]);

  const loadTaskInternalsWorkspace = useCallback(
    async (taskId: string, actorType?: TaskExecutionActorType) => {
      if (taskId.startsWith('custom-task-')) {
        setTaskLiveDetail(null);
        setHumanLiveWorkspace(null);
        setTaskWorkspaceError(null);
        setLoadingTaskWorkspace(false);
        return;
      }
      setLoadingTaskWorkspace(true);
      setTaskWorkspaceError(null);
      try {
        const res = await fetch(`/api/substrate/tasks/${encodeURIComponent(taskId)}/workspace`);
        let resolvedActor = actorType;
        if (res.ok) {
          const body = (await res.json()) as TaskGraphNodeData;
          if (body && body.id) {
            setTaskLiveDetail(body);
            resolvedActor = body.executionActorType;
          }
        }
        if (resolvedActor === 'human') {
          const hw = await fetchHumanTaskWorkspace(taskId);
          setHumanLiveWorkspace(hw);
        } else {
          setHumanLiveWorkspace(null);
        }
      } catch (err) {
        setTaskWorkspaceError(
          err instanceof Error ? err.message : 'Unable to refresh live task workspace.'
        );
      } finally {
        setLoadingTaskWorkspace(false);
      }
    },
    []
  );

  useEffect(() => {
    setDockCapabilityMenuOpen(false);
    if (navScope.level !== 'task') {
      setTaskLiveDetail(null);
      setHumanLiveWorkspace(null);
      setTaskWorkspaceError(null);
      setLoadingTaskWorkspace(false);
      return;
    }
    const actor =
      substrateData?.tasks.find((t) => t.id === navScope.taskId)?.executionActorType ||
      rawSubstrate?.tasks.find((t) => t.id === navScope.taskId)?.executionActorType;
    void loadTaskInternalsWorkspace(navScope.taskId, actor);
  }, [navScope, loadTaskInternalsWorkspace]); // eslint-disable-line react-hooks/exhaustive-deps

  const focusedTaskForInternals = useMemo((): TaskGraphNodeData | null => {
    if (navScope.level !== 'task') return null;
    const baseTask = substrateData?.tasks.find((t) => t.id === navScope.taskId) || null;
    if (taskLiveDetail && taskLiveDetail.id === navScope.taskId) {
      return baseTask
        ? {
            ...baseTask,
            ...taskLiveDetail,
            inputType: baseTask.inputType ?? taskLiveDetail.inputType,
            outputType: baseTask.outputType ?? taskLiveDetail.outputType,
            inputFields: baseTask.inputFields ?? taskLiveDetail.inputFields,
            outputFields: baseTask.outputFields ?? taskLiveDetail.outputFields,
          }
        : taskLiveDetail;
    }
    return baseTask;
  }, [navScope, substrateData, taskLiveDetail]);

  const taskInternalProjection = useMemo(() => {
    if (navScope.level !== 'task' || !focusedTaskForInternals) return null;
    const taskScopeKey = `visions:task:${focusedTaskForInternals.id}`;
    const taskParentPortVars = buildParentPortVariables({
      navLevel: 'task',
      parentNode: focusedTaskForInternals,
      existingVariables: objectVariables,
    });
    return buildTaskInternalProjection({
      task: focusedTaskForInternals,
      scopeKey: taskScopeKey,
      humanWorkspace:
        humanLiveWorkspace && humanLiveWorkspace.task.id === focusedTaskForInternals.id
          ? humanLiveWorkspace
          : null,
      capabilitiesCatalog: capabilities,
      parentPortVars: taskParentPortVars,
      existingNotes: stickyNotes,
      existingGroupBoxes: groupBoxes,
      existingVariables: objectVariables,
      existingAttachedCaps: attachedCapabilities,
      existingEvalNodes: evalNodes,
    });
  }, [
    navScope,
    focusedTaskForInternals,
    objectVariables,
    humanLiveWorkspace,
    capabilities,
    stickyNotes,
    groupBoxes,
    attachedCapabilities,
    evalNodes,
  ]);

  // Sticky note & grouping box mutation callbacks
  const handleUpdateNoteName = useCallback(
    (id: string, name: string) => {
      setStickyNotes((prev) => {
        const current = prev.find((n) => n.id === id);
        if (!current) return prev;
        const unique = ensureUniqueStickyNoteName(prev, current.scopeKey, name, id);
        const next = prev.map((n) => (n.id === id ? { ...n, name: unique } : n));
        saveStickyNotes(next);
        return next;
      });
    },
    []
  );

  const handleUpdateNoteText = useCallback((id: string, text: string) => {
    setStickyNotes((prev) => {
      const next = prev.map((n) => (n.id === id ? { ...n, text } : n));
      saveStickyNotes(next);
      return next;
    });
  }, []);

  const handleUpdateNoteType = useCallback((id: string, noteType: StickyNoteType) => {
    setStickyNotes((prev) => {
      const next = prev.map((n) => {
        if (n.id !== id) return n;
        if (noteType === 'rule_set') {
          const rules =
            Array.isArray(n.rules) && n.rules.length > 0
              ? n.rules
              : parseRuleSetText(n.text);
          return {
            ...n,
            noteType: 'rule_set' as const,
            rules,
            text: formatRuleSetText(rules),
          };
        }
        if (noteType === 'memory') {
          return {
            ...n,
            noteType: 'memory' as const,
          };
        }
        return {
          ...n,
          noteType: 'context' as const,
        };
      });
      saveStickyNotes(next);
      return next;
    });
  }, []);

  const handleUpdateNoteRules = useCallback((id: string, rules: string[]) => {
    setStickyNotes((prev) => {
      const next = prev.map((n) =>
        n.id === id
          ? {
              ...n,
              noteType: 'rule_set' as const,
              rules,
              text: formatRuleSetText(rules),
            }
          : n
      );
      saveStickyNotes(next);
      return next;
    });
  }, []);

  const handleUpdateNoteColor = useCallback((id: string, color: string) => {
    setStickyNotes((prev) => {
      const next = prev.map((n) => (n.id === id ? { ...n, color } : n));
      saveStickyNotes(next);
      return next;
    });
  }, []);

  const handleDeleteNote = useCallback((id: string) => {
    setStickyNotes((prev) => {
      const next = prev.filter((n) => n.id !== id);
      saveStickyNotes(next);
      return next;
    });
  }, []);

  const handleResizeNote = useCallback(
    (id: string, width: number, height: number, x: number, y: number) => {
      setStickyNotes((prev) => {
        const next = prev.map((n) =>
          n.id === id
            ? {
                ...n,
                width: Math.round(width),
                height: Math.round(height),
                x: Math.round(x),
                y: Math.round(y),
              }
            : n
        );
        saveStickyNotes(next);
        return next;
      });
    },
    []
  );

  const handleUpdateGroupTitle = useCallback((id: string, title: string) => {
    setGroupBoxes((prev) => {
      const next = prev.map((g) => (g.id === id ? { ...g, title } : g));
      saveGroupingBoxes(next);
      return next;
    });
  }, []);

  const handleUpdateGroupColor = useCallback((id: string, color: string) => {
    setGroupBoxes((prev) => {
      const next = prev.map((g) => (g.id === id ? { ...g, color } : g));
      saveGroupingBoxes(next);
      return next;
    });
  }, []);

  const handleDeleteGroup = useCallback((id: string) => {
    setGroupBoxes((prev) => {
      const next = prev.filter((g) => g.id !== id);
      saveGroupingBoxes(next);
      return next;
    });
  }, []);

  const handleResizeGroup = useCallback(
    (id: string, width: number, height: number, x: number, y: number) => {
      setGroupBoxes((prev) => {
        const next = prev.map((g) =>
          g.id === id
            ? {
                ...g,
                width: Math.round(width),
                height: Math.round(height),
                x: Math.round(x),
                y: Math.round(y),
              }
            : g
        );
        saveGroupingBoxes(next);
        return next;
      });
    },
    []
  );

  const handleUpdateObjectValue = useCallback((id: string, value: string) => {
    setObjectVariables((prev) => {
      const target = prev.find((v) => v.id === id);
      const sharedKey = target?.variableKey;
      const next = prev.map((v) =>
        v.id === id || (sharedKey && v.variableKey === sharedKey) ? { ...v, value } : v
      );
      saveObjectVariables(next);
      return next;
    });
  }, []);

  const handleAddScriptNodeAt = useCallback(
    (flowX: number, flowY: number, customTitle?: string): string => {
      const count = scriptNodesRef.current.filter((sn) => sn.scopeKey === scopeKey).length + 1;
      const item = createScriptNode(
        scopeKey,
        flowX - SCRIPT_NODE_SIZE.width * 0.5,
        flowY - SCRIPT_NODE_SIZE.height * 0.5,
        customTitle || `Script ${count}`
      );
      setScriptNodes((prev) => {
        const next = [...prev, item];
        saveScriptNodes(next);
        return next;
      });
      return item.id;
    },
    [scopeKey]
  );

  const handleUpdateScriptTitle = useCallback((id: string, title: string) => {
    setScriptNodes((prev) => {
      const next = prev.map((sn) => (sn.id === id ? { ...sn, title } : sn));
      saveScriptNodes(next);
      return next;
    });
  }, []);

  const handleUpdateScriptCode = useCallback((id: string, code: string) => {
    setScriptNodes((prev) => {
      const next = prev.map((sn) => (sn.id === id ? { ...sn, code } : sn));
      saveScriptNodes(next);
      return next;
    });
  }, []);

  const handleRunScriptNode = useCallback(
    (scriptId: string) => {
      const target = scriptNodesRef.current.find((sn) => sn.id === scriptId);
      if (!target) return;
      const result = executeSandboxedScript(target.code, {
        context: {
          task: focusedTaskForInternals
            ? {
                id: focusedTaskForInternals.id,
                readableKey: focusedTaskForInternals.readableKey,
                title: focusedTaskForInternals.title,
                status: focusedTaskForInternals.status,
              }
            : undefined,
        },
      });
      const nowIso = new Date().toISOString();
      setScriptNodes((prev) => {
        const next = prev.map((sn) =>
          sn.id === scriptId
            ? {
                ...sn,
                runCount: (sn.runCount || 0) + 1,
                lastRunAt: nowIso,
                lastOutput: result.output,
                lastLogs: result.logs,
                lastError: result.error,
                lastDurationMs: result.durationMs,
              }
            : sn
        );
        saveScriptNodes(next);
        return next;
      });
    },
    [focusedTaskForInternals]
  );

  const handleAddChecklistStep = useCallback(
    (input: {
      title: string;
      capabilitySlugs?: string[];
      scriptNodeIds?: string[];
      links?: Array<{ label: string; url: string }>;
    }) => {
      if (navScope.level !== 'task') return;
      const taskId = navScope.taskId;
      const taskScope = `visions:task:${taskId}`;
      setTaskSteps((prev) => {
        const existingInTask = prev.filter((s) => s.scopeKey === taskScope && s.taskId === taskId);
        const step = createTaskStep(taskScope, taskId, input.title, existingInTask.length, {
          capabilitySlugs: input.capabilitySlugs,
          scriptNodeIds: input.scriptNodeIds,
          links: (input.links || []).map((l, idx) => ({
            id: `lnk-${Date.now()}-${idx}`,
            label: l.label,
            url: l.url,
          })),
        });
        const next = [...prev, step];
        saveTaskSteps(next);
        return next;
      });
    },
    [navScope]
  );

  const handleUpdateChecklistStep = useCallback(
    (stepId: string, patch: Partial<TaskChecklistStepItem>) => {
      setTaskSteps((prev) => {
        const next = prev.map((s) => (s.id === stepId ? { ...s, ...patch } : s));
        saveTaskSteps(next);
        return next;
      });
    },
    []
  );

  const handleToggleChecklistStep = useCallback(
    (stepId: string) => {
      const actor =
        focusedTaskForInternals?.occupancy?.agentDisplayLabel ||
        (focusedTaskForInternals?.executionActorType === 'human' ? 'human' : 'user');
      setTaskSteps((prev) => {
        const next = prev.map((s) => {
          if (s.id !== stepId) return s;
          const nextCompleted = !s.completed;
          return {
            ...s,
            completed: nextCompleted,
            completedAt: nextCompleted ? new Date().toISOString() : null,
            completedBy: nextCompleted ? actor : null,
          };
        });
        saveTaskSteps(next);
        return next;
      });
    },
    [focusedTaskForInternals]
  );

  const handleDeleteChecklistStep = useCallback((stepId: string) => {
    setTaskSteps((prev) => {
      const next = prev.filter((s) => s.id !== stepId);
      saveTaskSteps(next);
      return next;
    });
  }, []);

  const handleCreateScriptForChecklistStep = useCallback(
    (stepId: string, stepTitle: string) => {
      const existingCount = scriptNodesRef.current.filter((sn) => sn.scopeKey === scopeKey).length;
      const cl = taskInternalProjection?.checklistNode;
      const baseX = cl ? cl.x + 160 + (existingCount % 2) * (SCRIPT_NODE_SIZE.width + 32) : 420;
      const baseY = cl
        ? cl.y + cl.height + 160 + Math.floor(existingCount / 2) * (SCRIPT_NODE_SIZE.height + 28)
        : 520;
      const cleanLabel = stepTitle.trim().slice(0, 28) || `Script ${existingCount + 1}`;
      const scriptId = handleAddScriptNodeAt(baseX, baseY, `Step: ${cleanLabel}`);
      setTaskSteps((prev) => {
        const next = prev.map((s) =>
          s.id === stepId && !s.scriptNodeIds.includes(scriptId)
            ? { ...s, scriptNodeIds: [...s.scriptNodeIds, scriptId] }
            : s
        );
        saveTaskSteps(next);
        return next;
      });
      if (cl) {
        const execEdge = createCustomEdge(
          scopeKey,
          cl.id,
          scriptId,
          `exec-step:${stepId}`,
          'exec-in',
          'exec'
        );
        if (execEdge) {
          setCustomEdges((prev) => {
            const next = appendUniqueCustomEdge(prev, execEdge);
            saveCustomEdges(next);
            return next;
          });
        }
      }
    },
    [handleAddScriptNodeAt, scopeKey, taskInternalProjection]
  );

  const handleRunTaskWorkflow = useCallback(
    async (onlyStepId?: string) => {
      if (navScope.level !== 'task' || !focusedTaskForInternals || !taskInternalProjection) return;
      if (runningTaskWorkflow) return;
      setRunningTaskWorkflow(true);
      const taskId = focusedTaskForInternals.id;
      const taskScopeKey = `visions:task:${taskId}`;
      try {
        const stepsForTask = taskSteps
          .filter((s) => s.scopeKey === taskScopeKey && s.taskId === taskId)
          .sort((a, b) => a.order - b.order);
        const scopedScripts = scriptNodesRef.current.filter((sn) => sn.scopeKey === taskScopeKey);
        const allCapsForTask = [
          ...taskInternalProjection.attachedCapabilities,
          ...attachedCapabilities.filter((ac) => ac.scopeKey === taskScopeKey),
        ];
        const allVarsForTask = [
          ...taskInternalProjection.objectVariables,
          ...objectVariables.filter((ov) => ov.scopeKey === taskScopeKey && ov.operation !== 'definition'),
        ];
        const allEvalsForTask = [
          ...taskInternalProjection.evalNodes,
          ...evalNodes.filter((en) => en.scopeKey === taskScopeKey),
        ];
        const scopedFieldBreaks = fieldBreakNodes.filter((fb) => fb.scopeKey === taskScopeKey);
        const scopedBranches = branchingNodes.filter((bn) => bn.scopeKey === taskScopeKey);

        const runResult = await executeTaskWorkflow({
          task: focusedTaskForInternals,
          scopeKey: taskScopeKey,
          checklistNodeId: taskInternalProjection.checklistNode.id,
          steps: stepsForTask,
          scriptNodes: scopedScripts,
          attachedCapabilities: allCapsForTask,
          objectVariables: allVarsForTask,
          fieldBreakNodes: scopedFieldBreaks,
          evalNodes: allEvalsForTask,
          branchingNodes: scopedBranches,
          edges: customEdges,
          onlyStepId: onlyStepId ?? null,
        });

        setTaskWorkflowRuns((prev) => ({ ...prev, [taskId]: runResult }));

        // Persist node execution results back to ScriptNodes
        setScriptNodes((prev) => {
          let changed = false;
          const next = prev.map((sn) => {
            const trace = runResult.nodeTraces[sn.id];
            if (!trace) return sn;
            changed = true;
            return {
              ...sn,
              runCount: (sn.runCount || 0) + 1,
              lastRunAt: trace.executedAt,
              lastOutput: trace.serializedOutput ?? null,
              lastLogs: trace.logs,
              lastError: trace.error ?? null,
              lastDurationMs: trace.durationMs,
            };
          });
          if (changed) saveScriptNodes(next);
          return changed ? next : prev;
        });

        // Persist intra-task & task-level Eval Gate verdicts
        setEvalNodes((prev) => {
          let changed = false;
          const next = prev.map((en) => {
            const trace = runResult.nodeTraces[en.id];
            if (!trace) return en;
            changed = true;
            return {
              ...en,
              lastStatus: trace.status === 'success' ? ('pass' as const) : ('fail' as const),
              lastEvaluatedAt: trace.executedAt,
              lastReason: trace.error || trace.logs[0] || null,
            };
          });
          if (changed) saveEvalNodes(next);
          return changed ? next : prev;
        });

        // Persist per-step execution status & output on TaskChecklistSteps
        setTaskSteps((prev) => {
          const byStepId = new Map(runResult.stepResults.map((sr) => [sr.stepId, sr]));
          let changed = false;
          const next = prev.map((st) => {
            const sr = byStepId.get(st.id);
            if (!sr) return st;
            changed = true;
            const passed = sr.status === 'passed';
            return {
              ...st,
              completed: passed ? true : st.completed,
              completedAt: passed ? st.completedAt || runResult.completedAt : st.completedAt,
              completedBy: passed ? st.completedBy || 'workflow-runner' : st.completedBy,
              lastRunStatus: sr.status === 'skipped' ? 'idle' : sr.status,
              lastOutput: sr.serializedOutput ?? null,
              lastError: sr.error ?? null,
              lastRunAt: runResult.completedAt,
            };
          });
          if (changed) saveTaskSteps(next);
          return changed ? next : prev;
        });

        // Persist wire last-passed payload on CustomEdges for click-to-inspect debugging
        setCustomEdges((prev) => {
          let changed = false;
          const next = prev.map((ce) => {
            const wt = runResult.wireTraces[ce.id];
            if (!wt) return ce;
            changed = true;
            return {
              ...ce,
              lastPayload: wt.serializedValue,
              lastPassedAt: wt.passedAt,
              lastStatus: wt.status,
            };
          });
          if (changed) saveCustomEdges(next);
          return changed ? next : prev;
        });
      } finally {
        setRunningTaskWorkflow(false);
      }
    },
    [
      attachedCapabilities,
      branchingNodes,
      customEdges,
      evalNodes,
      fieldBreakNodes,
      focusedTaskForInternals,
      navScope.level,
      objectVariables,
      runningTaskWorkflow,
      taskInternalProjection,
      taskSteps,
    ]
  );

  const handleOpenCompiledTaskCode = useCallback(() => {
    if (navScope.level !== 'task' || !focusedTaskForInternals || !taskInternalProjection) return;
    const taskId = focusedTaskForInternals.id;
    const taskScopeKey = `visions:task:${taskId}`;
    const existingRun = taskWorkflowRuns[taskId] || null;
    const code =
      existingRun?.compiledJs ||
      compileTaskWorkflowToJS({
        task: focusedTaskForInternals,
        scopeKey: taskScopeKey,
        checklistNodeId: taskInternalProjection.checklistNode.id,
        steps: taskSteps.filter((s) => s.scopeKey === taskScopeKey && s.taskId === taskId),
        scriptNodes: scriptNodesRef.current.filter((sn) => sn.scopeKey === taskScopeKey),
        attachedCapabilities: [
          ...taskInternalProjection.attachedCapabilities,
          ...attachedCapabilities.filter((ac) => ac.scopeKey === taskScopeKey),
        ],
        objectVariables: [
          ...taskInternalProjection.objectVariables,
          ...objectVariables.filter((ov) => ov.scopeKey === taskScopeKey && ov.operation !== 'definition'),
        ],
        fieldBreakNodes: fieldBreakNodes.filter((fb) => fb.scopeKey === taskScopeKey),
        evalNodes: [
          ...taskInternalProjection.evalNodes,
          ...evalNodes.filter((en) => en.scopeKey === taskScopeKey),
        ],
        branchingNodes: branchingNodes.filter((bn) => bn.scopeKey === taskScopeKey),
        edges: customEdges,
      });
    setCompiledCodeModal({
      title: `${focusedTaskForInternals.readableKey} — Compiled JS Workflow`,
      code,
      run: existingRun,
    });
  }, [
    attachedCapabilities,
    branchingNodes,
    customEdges,
    evalNodes,
    fieldBreakNodes,
    focusedTaskForInternals,
    navScope.level,
    objectVariables,
    taskInternalProjection,
    taskSteps,
    taskWorkflowRuns,
  ]);

  const decorateNodeData = useCallback(
    (nodeType: NodeTypeKey, nodeId: string, baseData: Record<string, unknown>) => ({
      ...baseData,
      customBodyColor: resolveNodeBodyColor(colorPrefs, nodeType, nodeId),
      customIconId: resolveNodeSpriteIconId(iconPrefs, nodeType, nodeId),
      deadlineOverride: deadlineOverrides[nodeId],
      animationSeed: nodeSeeds[nodeId],
    }),
    [colorPrefs, iconPrefs, deadlineOverrides, nodeSeeds]
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      if (navScope.level === 'task' && isProjectedTaskInternalNodeId(nodeId, navScope.taskId)) {
        return;
      }
      setStickyNotes((prev) => {
        const next = prev.filter((n) => n.id !== nodeId);
        if (next.length !== prev.length) saveStickyNotes(next);
        return next;
      });
      setGroupBoxes((prev) => {
        const next = prev.filter((g) => g.id !== nodeId);
        if (next.length !== prev.length) saveGroupingBoxes(next);
        return next;
      });
      setBranchingNodes((prev) => {
        const next = prev.filter((b) => b.id !== nodeId);
        if (next.length !== prev.length) saveBranchingNodes(next);
        return next;
      });
      setCustomDomainNodes((prev) => {
        const next = prev.filter((c) => c.id !== nodeId);
        if (next.length !== prev.length) saveCustomDomainNodes(next);
        return next;
      });
      setObjectVariables((prev) => {
        const next = prev.filter((v) => v.id !== nodeId);
        if (next.length !== prev.length) saveObjectVariables(next);
        return next;
      });
      setEvalNodes((prev) => {
        const next = prev.filter((e) => e.id !== nodeId);
        if (next.length !== prev.length) saveEvalNodes(next);
        return next;
      });
      setScriptNodes((prev) => {
        const next = prev.filter((sn) => sn.id !== nodeId);
        if (next.length !== prev.length) saveScriptNodes(next);
        return next;
      });
      setFieldBreakNodes((prev) => {
        const next = prev.filter((f) => f.id !== nodeId);
        if (next.length !== prev.length) saveFieldBreakNodes(next);
        return next;
      });
      setAttachedCapabilities((prev) => {
        const deletedItem = prev.find((ac) => ac.id === nodeId);
        const next = prev.filter((ac) => ac.id !== nodeId);
        if (next.length !== prev.length) saveAttachedCapabilities(next);
        if (deletedItem && deletedItem.id.startsWith('auto-cap:')) {
          const parts = deletedItem.id.split(':');
          const targetId = parts[1];
          const slug = deletedItem.targetSlug || deletedItem.targetId;
          if (targetId && slug) {
            setDismissedAutoCaps((dPrev) => {
              const nextKeys = Array.from(new Set([...dPrev, `${targetId}::${slug}`]));
              saveDismissedAutoCapKeys(nextKeys);
              return nextKeys;
            });
          }
        }
        return next;
      });
      setCustomEdges((prev) => {
        const next = prev.filter((e) => e.source !== nodeId && e.target !== nodeId);
        if (next.length !== prev.length) saveCustomEdges(next);
        return next;
      });
      setSavedPositions((prev) => {
        const scopeMap = prev[scopeKey];
        if (!scopeMap || !(nodeId in scopeMap)) return prev;
        const nextScope = { ...scopeMap };
        delete nextScope[nodeId];
        const next = { ...prev, [scopeKey]: nextScope };
        saveSavedNodePositions(next);
        return next;
      });
      setDeadlineOverrides((prev) => {
        if (!(nodeId in prev)) return prev;
        const next = { ...prev };
        delete next[nodeId];
        saveDeadlineOverrides(next);
        return next;
      });
      setIconPrefs((prev) => {
        if (!(nodeId in prev.byNodeId)) return prev;
        const nextByNode = { ...prev.byNodeId };
        delete nextByNode[nodeId];
        const next: NodeIconPreferences = { ...prev, byNodeId: nextByNode };
        saveNodeIconPreferences(next);
        return next;
      });
      setSelectedItem((prev) => {
        if (!prev) return null;
        if (prev.kind === 'edge') return prev;
        return prev.data.id === nodeId ? null : prev;
      });
    },
    [navScope, scopeKey]
  );

  // Build full scoped nodes (group boxes + substrate + custom domain + branching + sticky notes)
  const buildAllScopedNodes = useCallback(
    (targetScopeKey: string): Node[] => {
      const scopedSavedPos = savedPositions[targetScopeKey] || {};

      const isTaskInternalScope =
        navScope.level === 'task' && targetScopeKey === `visions:task:${navScope.taskId}`;

      const projectedGroups: Node[] =
        isTaskInternalScope && taskInternalProjection
          ? taskInternalProjection.groupBoxes.map((g) => {
              const saved = scopedSavedPos[g.id];
              const pos = saved ? { x: saved.x, y: saved.y } : { x: g.x, y: g.y };
              return {
                id: g.id,
                type: 'groupBoxNode',
                position: pos,
                width: g.width,
                height: g.height,
                zIndex: -10,
                style: { width: g.width, height: g.height, zIndex: -10 },
                data: {
                  id: g.id,
                  title: g.title,
                  color: g.color,
                  readOnly: true,
                  disableFloat: true,
                  onUpdateTitle: () => {},
                  onUpdateColor: () => {},
                  onDelete: () => {},
                  onResizeFinish: () => {},
                } satisfies GroupBoxNodeData,
              };
            })
          : [];

      const scopedGroups: Node[] = [
        ...projectedGroups,
        ...groupBoxes
          .filter((g) => g.scopeKey === targetScopeKey)
          .map((g) => ({
            id: g.id,
            type: 'groupBoxNode',
            position: { x: g.x, y: g.y },
            width: g.width,
            height: g.height,
            zIndex: -10,
            style: { width: g.width, height: g.height, zIndex: -10 },
            data: {
              id: g.id,
              title: g.title,
              color: g.color,
              disableFloat: true,
              onUpdateTitle: handleUpdateGroupTitle,
              onUpdateColor: handleUpdateGroupColor,
              onDelete: handleDeleteGroup,
              onResizeFinish: handleResizeGroup,
            } satisfies GroupBoxNodeData,
          })),
      ];

      const computeNodeTagAngles = (
        nodeId: string,
        tags: ReadonlyArray<string> | undefined,
      ): Record<string, number> | undefined => {
        if (!semanticLayoutState || !Array.isArray(tags) || tags.length === 0) return undefined;
        const nodePos = semanticLayoutState.positionsById[nodeId];
        if (!nodePos) return undefined;
        const cx = nodePos.cx;
        const cy = nodePos.cy;
        const out: Record<string, number> = {};
        let hasAngle = false;
        for (const rawTag of tags) {
          const slug = String(rawTag || '').trim().toLowerCase();
          if (!slug) continue;
          const tp = semanticLayoutState.tagPositions2D[slug];
          if (tp && Math.hypot(tp.x - cx, tp.y - cy) > 1.5) {
            out[slug] = Math.atan2(tp.y - cy, tp.x - cx);
            hasAngle = true;
          }
        }
        return hasAngle ? out : undefined;
      };

      const substrateNodes: Node[] = isTaskInternalScope
        ? []
        : baseSubstrateGraph.nodes
            .filter(
              (node) =>
                !(
                  targetScopeKey === 'visions:root' &&
                  node.type === 'visionNode' &&
                  convertedVisionIds.has(node.id)
                )
            )
            .map((node) => {
            const rawData = node.data as Record<string, unknown>;
            const actor = (rawData as { executionActorType?: string })?.executionActorType;
            const nodeType: NodeTypeKey =
              node.type === 'visionNode'
                ? 'vision'
                : node.type === 'goalNode'
                  ? 'goal'
                  : actor === 'human'
                    ? 'human_task'
                    : 'agent_task';
            const isSemanticLockedNode =
              isSemanticLayoutScope && (node.type === 'visionNode' || node.type === 'goalNode');
            const semanticPos = isSemanticLockedNode
              ? semanticLayoutState?.positionsById[node.id]
              : undefined;
            const saved = isSemanticLockedNode ? undefined : scopedSavedPos[node.id];
            const rawTags = Array.isArray(rawData.domainTags) ? (rawData.domainTags as string[]) : [];
            const tagAnglesRad = isSemanticLockedNode
              ? computeNodeTagAngles(node.id, rawTags)
              : undefined;
            const schemaOverride = nodePortSchemas[node.id];
            const mergedData: Record<string, unknown> = {
              ...rawData,
              ...(tagAnglesRad ? { tagAnglesRad } : {}),
              ...(schemaOverride?.inputType ? { inputType: schemaOverride.inputType } : {}),
              ...(schemaOverride?.outputType ? { outputType: schemaOverride.outputType } : {}),
              ...(schemaOverride?.inputFields ? { inputFields: schemaOverride.inputFields } : {}),
              ...(schemaOverride?.outputFields ? { outputFields: schemaOverride.outputFields } : {}),
            };
            return {
              ...node,
              draggable: isSemanticLockedNode ? false : node.draggable,
              position: semanticPos
                ? { x: semanticPos.x, y: semanticPos.y }
                : saved
                  ? { x: saved.x, y: saved.y }
                  : node.position,
              data: decorateNodeData(nodeType, node.id, mergedData),
            };
          });

      const scopedCustomDomain: Node[] = customDomainNodes
        .filter(
          (cn) =>
            cn.scopeKey === targetScopeKey &&
            !(isTaskInternalScope && cn.domainKind === 'task') &&
            !(
              targetScopeKey === 'visions:root' &&
              cn.domainKind === 'vision' &&
              convertedVisionIds.has(cn.id)
            )
        )
        .map((cn) => {
          const isSemanticLocked =
            isSemanticLayoutScope && (cn.domainKind === 'vision' || cn.domainKind === 'goal');
          const semanticPos = isSemanticLocked
            ? semanticLayoutState?.positionsById[cn.id]
            : undefined;
          const saved = isSemanticLocked ? undefined : scopedSavedPos[cn.id];
          const pos = semanticPos
            ? { x: semanticPos.x, y: semanticPos.y }
            : saved
              ? { x: saved.x, y: saved.y }
              : { x: cn.x, y: cn.y };
          const schemaOverride = nodePortSchemas[cn.id];
          const resolvedInputType = schemaOverride?.inputType ?? cn.inputType ?? 'string';
          const resolvedOutputType = schemaOverride?.outputType ?? cn.outputType ?? 'string';
          const resolvedInputFields = schemaOverride?.inputFields ?? cn.inputFields ?? [];
          const resolvedOutputFields = schemaOverride?.outputFields ?? cn.outputFields ?? [];
          const cnTags = Array.isArray(cn.domainTags) ? cn.domainTags : [];
          if (cn.domainKind === 'system' || cn.domainKind === 'subsystem') {
            const isSystem = cn.domainKind === 'system';
            const size = isSystem ? SYSTEM_NODE_SIZE : SUBSYSTEM_NODE_SIZE;
            const sysData: CustomDomainNodeItem = {
              ...cn,
              inputType: resolvedInputType,
              outputType: resolvedOutputType,
              inputFields: resolvedInputFields,
              outputFields: resolvedOutputFields,
            };
            return {
              id: cn.id,
              type: isSystem ? 'systemNode' : 'subsystemNode',
              position: pos,
              width: size.width,
              height: size.height,
              style: { width: size.width, height: size.height },
              data: decorateNodeData(
                isSystem ? 'system' : 'subsystem',
                cn.id,
                sysData as unknown as Record<string, unknown>
              ),
            };
          }
          if (cn.domainKind === 'vision') {
            const tagAnglesRad = isSemanticLocked ? computeNodeTagAngles(cn.id, cnTags) : undefined;
            const vData: VisionGraphNodeData = {
              id: cn.id,
              readableKey: cn.readableKey,
              title: cn.title,
              description: cn.description,
              targetType: 'custom',
              targetLabel: cn.subtitle || 'flow',
              status: cn.status,
              inputType: resolvedInputType,
              outputType: resolvedOutputType,
              inputFields: resolvedInputFields,
              outputFields: resolvedOutputFields,
              domainTags: cnTags,
              domainCoordinate: cnTags.length > 0 ? projectDomainTagsTo3D(cnTags) : null,
              tagAnglesRad,
              goalsCount: customDomainNodes.filter(
                (g) => g.domainKind === 'goal' && g.parentId === cn.id
              ).length,
              position: pos,
            };
            return {
              id: cn.id,
              type: 'visionNode',
              draggable: isSemanticLocked ? false : undefined,
              position: pos,
              width: VISION_NODE_SIZE.width,
              height: VISION_NODE_SIZE.height,
              style: { width: VISION_NODE_SIZE.width, height: VISION_NODE_SIZE.height },
              data: decorateNodeData('vision', cn.id, vData as unknown as Record<string, unknown>),
            };
          }
          if (cn.domainKind === 'goal') {
            const tagAnglesRad = isSemanticLocked ? computeNodeTagAngles(cn.id, cnTags) : undefined;
            const gData: GoalGraphNodeData = {
              id: cn.id,
              readableKey: cn.readableKey,
              visionId: cn.parentId || null,
              title: cn.title,
              description: cn.description,
              goalType: cn.subtitle || 'flow',
              priority: 0.75,
              status: cn.status,
              inputType: resolvedInputType,
              outputType: resolvedOutputType,
              inputFields: resolvedInputFields,
              outputFields: resolvedOutputFields,
              domainTags: cnTags,
              tagAnglesRad,
              blockerNotoriety: 0,
              progress: 0,
              maxIterations: 0,
              currentIteration: 0,
              tasksCount: customDomainNodes.filter(
                (t) => t.domainKind === 'task' && t.parentId === cn.id
              ).length,
              position: pos,
            };
            return {
              id: cn.id,
              type: 'goalNode',
              draggable: isSemanticLocked ? false : undefined,
              position: pos,
              width: GOAL_NODE_SIZE.width,
              height: GOAL_NODE_SIZE.height,
              style: { width: GOAL_NODE_SIZE.width, height: GOAL_NODE_SIZE.height },
              data: decorateNodeData('goal', cn.id, gData as unknown as Record<string, unknown>),
            };
          }
          const actorType: TaskExecutionActorType = cn.executionActorType || 'agent';
          const tData: TaskGraphNodeData = {
            id: cn.id,
            readableKey: cn.readableKey,
            goalId: cn.parentId || null,
            title: cn.title,
            description: cn.description,
            taskType: cn.subtitle || 'flow',
            status: cn.status,
            verificationStatus: 'not_started',
            executionActorType: actorType,
            inputType: resolvedInputType,
            outputType: resolvedOutputType,
            inputFields: resolvedInputFields,
            outputFields: resolvedOutputFields,
            humanWorkspace: null,
            evalScript: '',
            inputs: resolvedInputType ? [`typed:${resolvedInputType}`] : [],
            outputs: resolvedOutputType ? [`typed:${resolvedOutputType}`] : [],
            toolsAvailable: [],
            contextLimit: null,
            checkpoints: [],
            occupancy: {
              agentDisplayLabel: null,
              claimedAt: null,
              heartbeatAt: null,
              claimExpiresAt: null,
              leaseState: 'no_claim',
              currentStep: null,
              blocker: null,
            },
            blockerNotoriety: 0,
            position: pos,
          };
          return {
            id: cn.id,
            type: 'taskNode',
            position: pos,
            width: TASK_NODE_SIZE.width,
            height: TASK_NODE_SIZE.height,
            style: { width: TASK_NODE_SIZE.width, height: TASK_NODE_SIZE.height },
            data: decorateNodeData(
              actorType === 'human' ? 'human_task' : 'agent_task',
              cn.id,
              tData as unknown as Record<string, unknown>
            ),
          };
        });

      const activeTaskRun =
        isTaskInternalScope && focusedTaskForInternals
          ? taskWorkflowRuns[focusedTaskForInternals.id] || null
          : null;

      const projectedAttachedCaps: Node[] =
        isTaskInternalScope && taskInternalProjection
          ? taskInternalProjection.attachedCapabilities.map((ac) => {
              const saved = scopedSavedPos[ac.id];
              const pos = saved ? { x: saved.x, y: saved.y } : { x: ac.x, y: ac.y };
              const nodeTrace = activeTaskRun?.nodeTraces[ac.id];
              return {
                id: ac.id,
                type: 'attachedCapabilityNode',
                position: pos,
                width: ATTACHED_CAPABILITY_NODE_SIZE.width,
                height: ATTACHED_CAPABILITY_NODE_SIZE.height,
                style: {
                  width: ATTACHED_CAPABILITY_NODE_SIZE.width,
                  height: ATTACHED_CAPABILITY_NODE_SIZE.height,
                },
                data: decorateNodeData('attached_capability', ac.id, {
                  ...ac,
                  hideHandles: false,
                  workflowStatus: nodeTrace?.status,
                  lastOutputPreview: nodeTrace?.serializedOutput ?? null,
                  lastError: nodeTrace?.error ?? null,
                }),
              };
            })
          : [];

      const activeAmbientCapsSource =
        navScope.level === 'vision'
          ? parentVisionScopedContext.connectedCapabilities
          : capabilities;
      const ambientSemanticCapNodes: Node[] =
        (navScope.level === 'root' || navScope.level === 'vision') &&
        isSemanticLayoutScope &&
        activeAmbientCapsSource.length > 0
          ? buildAmbientSemanticCapabilityNodes(activeAmbientCapsSource, {
              width: ATTACHED_CAPABILITY_NODE_SIZE.width,
              height: ATTACHED_CAPABILITY_NODE_SIZE.height,
            }).map((capNode) => {
              const semanticPos = semanticLayoutState?.positionsById[capNode.id];
              const pos = semanticPos ? { x: semanticPos.x, y: semanticPos.y } : { x: 0, y: 0 };
              const tagAnglesRad = computeNodeTagAngles(capNode.id, capNode.domainTags);
              return {
                id: capNode.id,
                type: 'attachedCapabilityNode',
                draggable: false,
                position: pos,
                width: ATTACHED_CAPABILITY_NODE_SIZE.width,
                height: ATTACHED_CAPABILITY_NODE_SIZE.height,
                style: {
                  width: ATTACHED_CAPABILITY_NODE_SIZE.width,
                  height: ATTACHED_CAPABILITY_NODE_SIZE.height,
                },
                data: decorateNodeData('attached_capability', capNode.id, {
                  id: capNode.id,
                  scopeKey: targetScopeKey,
                  kind: 'capability',
                  targetId: capNode.capabilityId,
                  targetSlug: capNode.slug,
                  title: capNode.title,
                  description: capNode.description,
                  domainTags: capNode.domainTags,
                  tagAnglesRad,
                  animationSeed: nodeSeeds[capNode.id],
                  isAmbientSemantic: true,
                  hideHandles: false,
                }),
              };
            })
          : [];

      const inheritedGoalCapNodes: Node[] =
        navScope.level === 'goal'
          ? parentGoalInheritedContext.inheritedCapabilities.map((ac) => {
              const saved = scopedSavedPos[ac.id];
              const pos = saved ? { x: saved.x, y: saved.y } : { x: ac.x, y: ac.y };
              return {
                id: ac.id,
                type: 'attachedCapabilityNode',
                position: pos,
                width: ATTACHED_CAPABILITY_NODE_SIZE.width,
                height: ATTACHED_CAPABILITY_NODE_SIZE.height,
                style: {
                  width: ATTACHED_CAPABILITY_NODE_SIZE.width,
                  height: ATTACHED_CAPABILITY_NODE_SIZE.height,
                },
                data: decorateNodeData('attached_capability', ac.id, {
                  ...ac,
                  hideHandles: false,
                }),
              };
            })
          : [];

      const scopedAttachedCaps: Node[] = [
        ...ambientSemanticCapNodes,
        ...inheritedGoalCapNodes,
        ...projectedAttachedCaps,
        ...attachedCapabilities
          .filter(
            (ac) =>
              ac.scopeKey === targetScopeKey &&
              !(isSemanticLayoutScope && ac.id.startsWith('auto-cap:'))
          )
          .map((ac) => {
            const saved = scopedSavedPos[ac.id];
            const pos = saved ? { x: saved.x, y: saved.y } : { x: ac.x, y: ac.y };
            const tel =
              isTaskInternalScope && focusedTaskForInternals
                ? resolveCapabilityTelemetry(focusedTaskForInternals, ac)
                : null;
            const nodeTrace = activeTaskRun?.nodeTraces[ac.id];
            return {
              id: ac.id,
              type: 'attachedCapabilityNode',
              position: pos,
              width: ATTACHED_CAPABILITY_NODE_SIZE.width,
              height: ATTACHED_CAPABILITY_NODE_SIZE.height,
              style: {
                width: ATTACHED_CAPABILITY_NODE_SIZE.width,
                height: ATTACHED_CAPABILITY_NODE_SIZE.height,
              },
              data: decorateNodeData('attached_capability', ac.id, {
                ...ac,
                hideHandles: false,
                usageCount: Math.max(ac.usageCount ?? 0, tel?.usageCount ?? 0),
                isActive: Boolean(ac.isActive || tel?.isActive),
                workflowStatus: nodeTrace?.status,
                lastOutputPreview: nodeTrace?.serializedOutput ?? null,
                lastError: nodeTrace?.error ?? null,
                onDelete: handleDeleteNode,
              }),
            };
          }),
      ];

      const scopedBranching: Node[] = branchingNodes
        .filter((bn) => bn.scopeKey === targetScopeKey)
        .map((bn) => {
          const saved = scopedSavedPos[bn.id];
          const pos = saved ? { x: saved.x, y: saved.y } : { x: bn.x, y: bn.y };
          return {
            id: bn.id,
            type: branchingNodeTypeFromKind(bn.kind),
            position: pos,
            width: BRANCHING_NODE_SIZE.width,
            height: BRANCHING_NODE_SIZE.height,
            style: { width: BRANCHING_NODE_SIZE.width, height: BRANCHING_NODE_SIZE.height },
            data: decorateNodeData(bn.kind, bn.id, {
              ...(bn as unknown as Record<string, unknown>),
              hideHandles: false,
            }),
          };
        });

      const scopedNotes: Node[] = (() => {
        const parentScopes: string[] = [];
        if (navScope.level === 'task') {
          const taskObj = substrateData?.tasks.find((t) => t.id === navScope.taskId);
          if (taskObj?.goalId) {
            parentScopes.push(`visions:goal:${taskObj.goalId}`);
            const goalObj = substrateData?.goals.find((g) => g.id === taskObj.goalId);
            if (goalObj?.visionId) parentScopes.push(`visions:vision:${goalObj.visionId}`);
          }
        }
        const resolved = resolveScopedContextNotes(stickyNotes, targetScopeKey, parentScopes);
        if (navScope.level === 'vision') {
          resolved.push(...parentVisionScopedContext.inheritedStickyNotes);
        } else if (navScope.level === 'goal') {
          resolved.push(...parentGoalInheritedContext.inheritedStickyNotes);
        }

        // Include projected task brief/context/resources/execution feed & unified Agent/Human Heartbeat
        if (isTaskInternalScope && taskInternalProjection) {
          resolved.push(...taskInternalProjection.stickyNotes);
        }

        const activeContextIds = new Set(
          (substrateData?.tasks || [])
            .map((t) => t.execution?.activeContextNodeId)
            .filter((id): id is string => Boolean(id))
        );

        return resolved.map((n) => {
          const isSemanticLockedNote = isSemanticLayoutScope;
          const semanticPos = isSemanticLockedNote
            ? semanticLayoutState?.positionsById[n.id]
            : undefined;
          const saved = isSemanticLockedNote ? undefined : scopedSavedPos[n.id];
          const semanticMemoryPos =
            !semanticPos &&
            !saved &&
            targetScopeKey === 'visions:root' &&
            n.noteType === 'memory' &&
            Array.isArray(n.domainTags) &&
            n.domainTags.length > 0
              ? projectSemanticMemoryTo2D(n.domainTags, { x: n.x, y: n.y })
              : null;
          const pos = semanticPos
            ? { x: semanticPos.x, y: semanticPos.y }
            : saved
              ? { x: saved.x, y: saved.y }
              : semanticMemoryPos ?? { x: n.x, y: n.y };
          const tagAnglesRad = isSemanticLockedNote
            ? computeNodeTagAngles(n.id, n.domainTags)
            : undefined;
          const stableId = n.sourceNoteId || n.id;
          const tel =
            isTaskInternalScope && focusedTaskForInternals
              ? resolveContextNoteTelemetry(focusedTaskForInternals, n)
              : null;
          const isActive =
            activeContextIds.has(n.id) ||
            activeContextIds.has(stableId) ||
            Boolean(tel?.isActive);
          const usageCount = n.usageCount ?? tel?.usageCount;
          return {
            id: n.id,
            type: 'stickyNoteNode',
            draggable: isSemanticLockedNote ? false : undefined,
            position: pos,
            width: n.width,
            height: n.height,
            zIndex: 15,
            style: { width: n.width, height: n.height, zIndex: 15 },
            data: {
              id: n.id,
              noteType: n.noteType || 'context',
              name: n.name,
              text: n.text,
              rules: n.rules,
              color: n.color,
              sourceNoteId: n.sourceNoteId,
              isProxy: n.isProxy,
              readOnly: n.readOnly,
              isHeartbeat: n.isHeartbeat,
              heartbeatAt: n.heartbeatAt,
              activeContext: isActive,
              usageCount,
              domainTags: n.domainTags,
              tagAnglesRad,
              animationSeed: n.animationSeed ?? nodeSeeds[n.id],
              hideHandles: false,
              disableFloat: true,
              onUpdateNoteType: handleUpdateNoteType,
              onUpdateRules: handleUpdateNoteRules,
              onUpdateName: handleUpdateNoteName,
              onUpdateText: handleUpdateNoteText,
              onUpdateColor: handleUpdateNoteColor,
              onDelete: handleDeleteNote,
              onResizeFinish: handleResizeNote,
            } satisfies StickyNoteNodeData,
          };
        });
      })();

      const resolveLiveVariableType = (ov: ObjectVariableItem): PortDataType => {
        if (!ov.portBinding || !substrateData) return ov.valueType;
        const parent =
          ov.ownerScope === 'vision'
            ? substrateData.visions.find((x) => x.id === ov.ownerId)
            : ov.ownerScope === 'goal'
              ? substrateData.goals.find((x) => x.id === ov.ownerId)
              : substrateData.tasks.find((x) => x.id === ov.ownerId);
        const explicitType = ov.portBinding === 'input' ? parent?.inputType : parent?.outputType;
        const fields = ov.portBinding === 'input' ? parent?.inputFields : parent?.outputFields;
        if (explicitType && explicitType !== 'any') return explicitType;
        if (fields && fields.length > 0) return 'json';
        return explicitType || ov.valueType;
      };

      const resolveLiveVariableSchema = (ov: ObjectVariableItem): FieldPieceSpec[] => {
        if (ov.portBinding && substrateData) {
          const parent =
            ov.ownerScope === 'vision'
              ? substrateData.visions.find((x) => x.id === ov.ownerId)
              : ov.ownerScope === 'goal'
                ? substrateData.goals.find((x) => x.id === ov.ownerId)
                : substrateData.tasks.find((x) => x.id === ov.ownerId);
          return (ov.portBinding === 'input' ? parent?.inputFields : parent?.outputFields) || [];
        }
        if (ov.variableKey) {
          const def = objectVariables.find(
            (v) => v.operation === 'definition' && v.variableKey === ov.variableKey
          );
          if (def?.schemaFields) return def.schemaFields;
        }
        return ov.schemaFields || [];
      };

      const resolveUpstreamValue = (
        sourceId: string,
        sourceHandle?: string | null,
        visited = new Set<string>()
      ): string | undefined => {
        const visitKey = `${sourceId}:${sourceHandle || ''}`;
        if (visited.has(visitKey)) return undefined;
        visited.add(visitKey);
        const ov = objectVariables.find((v) => v.id === sourceId);
        if (ov) {
          if (ov.value) return ov.value;
          if (ov.operation === 'set') {
            const incoming = customEdges.find(
              (ce) =>
                ce.scopeKey === targetScopeKey &&
                ce.target === ov.id &&
                (ce.targetHandle || '').startsWith('set')
            );
            return incoming ? resolveUpstreamValue(incoming.source, incoming.sourceHandle, visited) : undefined;
          }
          return ov.value;
        }
        const fb = fieldBreakNodes.find((f) => f.id === sourceId);
        if (fb) {
          if (fb.direction === 'break_output') {
            const incoming = customEdges.find(
              (ce) =>
                ce.scopeKey === targetScopeKey &&
                ce.target === fb.id &&
                (ce.targetHandle || '').startsWith('in-whole')
            );
            const rawWhole = incoming
              ? resolveUpstreamValue(incoming.source, incoming.sourceHandle, visited)
              : undefined;
            const role = parseTypedHandle(sourceHandle).role;
            const fieldMeta = parseFieldHandleRole(role);
            if (fieldMeta) {
              const targetField = fb.fields.find((f) => f.id === fieldMeta.fieldId);
              if (targetField) {
                return extractFieldPreviewValue(rawWhole, targetField.name);
              }
            }
            return rawWhole;
          }
          const fieldVals: Record<string, string | undefined> = {};
          for (const field of fb.fields) {
            const edge = customEdges.find((ce) => {
              if (ce.scopeKey !== targetScopeKey || ce.target !== fb.id) return false;
              const parsedRole = parseFieldHandleRole(parseTypedHandle(ce.targetHandle).role);
              return parsedRole?.fieldId === field.id;
            });
            if (edge) {
              fieldVals[field.id] = resolveUpstreamValue(edge.source, edge.sourceHandle, visited);
            }
          }
          return assembleFieldsToJson(fb.fields, fieldVals);
        }
        const t = substrateData?.tasks.find((x) => x.id === sourceId);
        if (t) return t.occupancy.currentStep || t.status;
        const g = substrateData?.goals.find((x) => x.id === sourceId);
        if (g) return g.status;
        const v = substrateData?.visions.find((x) => x.id === sourceId);
        if (v) return v.status;
        const upstreamEval = evalNodes.find((e) => e.id === sourceId);
        if (upstreamEval) {
          const edge = customEdges.find(
            (ce) =>
              ce.scopeKey === targetScopeKey &&
              ce.target === upstreamEval.id &&
              (ce.targetHandle || '').startsWith('source-in')
          );
          const val = edge ? resolveUpstreamValue(edge.source, edge.sourceHandle, visited) : undefined;
          const res = evaluateEvalNode({
            sourceValue: val ?? null,
            expectedValue: upstreamEval.expectedValue,
            evaluatorScript: upstreamEval.evaluatorScript,
          });
          return res.outputReleased && res.outputValue !== null ? res.outputValue : undefined;
        }
        return undefined;
      };

      const scopedObjectVars: Node[] = objectVariables
        .filter((ov) => ov.scopeKey === targetScopeKey && ov.operation !== 'definition')
        .map((ov) => {
          const saved = scopedSavedPos[ov.id];
          const pos = saved ? { x: saved.x, y: saved.y } : { x: ov.x, y: ov.y };
          const liveType = resolveLiveVariableType(ov);
          const incomingSetEdge =
            ov.operation === 'set'
              ? customEdges.find(
                  (ce) =>
                    ce.scopeKey === targetScopeKey &&
                    ce.target === ov.id &&
                    (ce.targetHandle || '').startsWith('set')
                )
              : undefined;
          const upstreamPreviewValue = incomingSetEdge
            ? resolveUpstreamValue(incomingSetEdge.source, incomingSetEdge.sourceHandle)
            : undefined;
          return {
            id: ov.id,
            type: 'objectVariableNode',
            position: pos,
            width: OBJECT_VARIABLE_NODE_SIZE.width,
            height: OBJECT_VARIABLE_NODE_SIZE.height,
            style: {
              width: OBJECT_VARIABLE_NODE_SIZE.width,
              height: OBJECT_VARIABLE_NODE_SIZE.height,
            },
            data: decorateNodeData('object_variable', ov.id, {
              ...ov,
              valueType: liveType,
              schemaFields: resolveLiveVariableSchema(ov),
              upstreamPreviewValue,
              hideHandles: false,
              onUpdateValue: handleUpdateObjectValue,
            }),
          };
        });

      const scopedFieldBreaks: Node[] = fieldBreakNodes
        .filter((fb) => fb.scopeKey === targetScopeKey)
        .map((fb) => {
          const saved = scopedSavedPos[fb.id];
          const pos = saved ? { x: saved.x, y: saved.y } : { x: fb.x, y: fb.y };
          const size = getFieldBreakNodeSize(fb.fields.length);

          if (fb.direction === 'break_output') {
            const incomingWhole = customEdges.find(
              (ce) =>
                ce.scopeKey === targetScopeKey &&
                ce.target === fb.id &&
                (ce.targetHandle || '').startsWith('in-whole')
            );
            const upstreamWholeValue = incomingWhole
              ? resolveUpstreamValue(incomingWhole.source, incomingWhole.sourceHandle)
              : undefined;
            const extractedValues: Record<string, string | undefined> = {};
            for (const f of fb.fields) {
              extractedValues[f.id] = extractFieldPreviewValue(upstreamWholeValue, f.name);
            }
            return {
              id: fb.id,
              type: 'fieldBreakNode',
              position: pos,
              width: size.width,
              height: size.height,
              style: { width: size.width, height: size.height },
              data: decorateNodeData('field_break', fb.id, {
                ...fb,
                upstreamWholeValue,
                extractedValues,
                hideHandles: false,
              }),
            };
          }

          const fieldValues: Record<string, string | undefined> = {};
          for (const f of fb.fields) {
            const edge = customEdges.find((ce) => {
              if (ce.scopeKey !== targetScopeKey || ce.target !== fb.id) return false;
              const parsedRole = parseFieldHandleRole(parseTypedHandle(ce.targetHandle).role);
              return parsedRole?.fieldId === f.id;
            });
            if (edge) {
              fieldValues[f.id] = resolveUpstreamValue(edge.source, edge.sourceHandle);
            }
          }
          const assembledValue = assembleFieldsToJson(fb.fields, fieldValues);
          return {
            id: fb.id,
            type: 'fieldBreakNode',
            position: pos,
            width: size.width,
            height: size.height,
            style: { width: size.width, height: size.height },
            data: decorateNodeData('field_break', fb.id, {
              ...fb,
              fieldValues,
              assembledValue,
              hideHandles: false,
            }),
          };
        });

      const scopedEvalNodes: Node[] = evalNodes
        .filter((en) => en.scopeKey === targetScopeKey)
        .map((en) => {
          const saved = scopedSavedPos[en.id];
          const pos = saved ? { x: saved.x, y: saved.y } : { x: en.x, y: en.y };
          const incomingSourceEdge = customEdges.find(
            (ce) =>
              ce.scopeKey === targetScopeKey &&
              ce.target === en.id &&
              (ce.targetHandle || '').startsWith('source-in')
          );
          const incomingExpectedEdge = customEdges.find(
            (ce) =>
              ce.scopeKey === targetScopeKey &&
              ce.target === en.id &&
              (ce.targetHandle || '').startsWith('expected-in')
          );
          const upstreamValue = incomingSourceEdge
            ? resolveUpstreamValue(incomingSourceEdge.source, incomingSourceEdge.sourceHandle)
            : undefined;
          const upstreamExpected = incomingExpectedEdge
            ? resolveUpstreamValue(incomingExpectedEdge.source, incomingExpectedEdge.sourceHandle)
            : undefined;

          return {
            id: en.id,
            type: 'evalFlowNode',
            position: pos,
            width: EVAL_NODE_SIZE.width,
            height: EVAL_NODE_SIZE.height,
            style: { width: EVAL_NODE_SIZE.width, height: EVAL_NODE_SIZE.height },
            data: decorateNodeData('eval_node', en.id, {
              ...en,
              upstreamValue,
              hideHandles: false,
              ...(upstreamExpected !== undefined ? { upstreamExpected } : {}),
            }),
          };
        });

      const projectedVars: Node[] =
        isTaskInternalScope && taskInternalProjection
          ? taskInternalProjection.objectVariables.map((ov) => {
              const saved = scopedSavedPos[ov.id];
              const pos = saved ? { x: saved.x, y: saved.y } : { x: ov.x, y: ov.y };
              const liveType = resolveLiveVariableType(ov);
              const incomingSetEdge =
                ov.operation === 'set'
                  ? customEdges.find(
                      (ce) =>
                        ce.scopeKey === targetScopeKey &&
                        ce.target === ov.id &&
                        (ce.targetHandle || '').startsWith('set')
                    )
                  : undefined;
              const upstreamPreviewValue = incomingSetEdge
                ? resolveUpstreamValue(incomingSetEdge.source, incomingSetEdge.sourceHandle)
                : undefined;
              return {
                id: ov.id,
                type: 'objectVariableNode',
                position: pos,
                width: OBJECT_VARIABLE_NODE_SIZE.width,
                height: OBJECT_VARIABLE_NODE_SIZE.height,
                style: {
                  width: OBJECT_VARIABLE_NODE_SIZE.width,
                  height: OBJECT_VARIABLE_NODE_SIZE.height,
                },
                data: decorateNodeData('object_variable', ov.id, {
                  ...ov,
                  valueType: liveType,
                  schemaFields: resolveLiveVariableSchema(ov),
                  upstreamPreviewValue,
                  hideHandles: false,
                  onUpdateValue: () => {},
                }),
              };
            })
          : [];

      const projectedEvals: Node[] =
        isTaskInternalScope && taskInternalProjection
          ? taskInternalProjection.evalNodes.map((en) => {
              const saved = scopedSavedPos[en.id];
              const pos = saved ? { x: saved.x, y: saved.y } : { x: en.x, y: en.y };
              const incomingSourceEdge = customEdges.find(
                (ce) =>
                  ce.scopeKey === targetScopeKey &&
                  ce.target === en.id &&
                  (ce.targetHandle || '').startsWith('source-in')
              );
              const incomingExpectedEdge = customEdges.find(
                (ce) =>
                  ce.scopeKey === targetScopeKey &&
                  ce.target === en.id &&
                  (ce.targetHandle || '').startsWith('expected-in')
              );
              const upstreamValue = incomingSourceEdge
                ? resolveUpstreamValue(incomingSourceEdge.source, incomingSourceEdge.sourceHandle)
                : undefined;
              const upstreamExpected = incomingExpectedEdge
                ? resolveUpstreamValue(incomingExpectedEdge.source, incomingExpectedEdge.sourceHandle)
                : undefined;
              const evalTrace = activeTaskRun?.nodeTraces[en.id];
              return {
                id: en.id,
                type: 'evalFlowNode',
                position: pos,
                width: EVAL_NODE_SIZE.width,
                height: EVAL_NODE_SIZE.height,
                style: { width: EVAL_NODE_SIZE.width, height: EVAL_NODE_SIZE.height },
                data: decorateNodeData('eval_node', en.id, {
                  ...en,
                  lastStatus: evalTrace
                    ? evalTrace.status === 'success'
                      ? 'pass'
                      : 'fail'
                    : en.lastStatus,
                  lastReason: evalTrace?.error || evalTrace?.logs[0] || en.lastReason,
                  upstreamValue,
                  hideHandles: false,
                  ...(upstreamExpected !== undefined ? { upstreamExpected } : {}),
                }),
              };
            })
          : [];

      const scopedScriptItems = scriptNodes.filter((sn) => sn.scopeKey === targetScopeKey);
      const scopedScriptFlowNodes: Node[] = scopedScriptItems.map((sn) => {
        const saved = scopedSavedPos[sn.id];
        const pos = saved ? { x: saved.x, y: saved.y } : { x: sn.x, y: sn.y };
        const w = sn.width || SCRIPT_NODE_SIZE.width;
        const h = sn.height || SCRIPT_NODE_SIZE.height;
        return {
          id: sn.id,
          type: 'scriptNode',
          position: pos,
          width: w,
          height: h,
          style: { width: w, height: h },
          data: decorateNodeData('script_node', sn.id, {
            ...sn,
            hideHandles: false,
            onUpdateTitle: handleUpdateScriptTitle,
            onUpdateCode: handleUpdateScriptCode,
            onRunScript: handleRunScriptNode,
            onDelete: handleDeleteNode,
          }),
        };
      });

      const checklistNodes: Node[] =
        isTaskInternalScope && taskInternalProjection
          ? (() => {
              const cl = taskInternalProjection.checklistNode;
              const saved = scopedSavedPos[cl.id];
              const pos = saved ? { x: saved.x, y: saved.y } : { x: cl.x, y: cl.y };
              const stepsForTask = taskSteps
                .filter((s) => s.scopeKey === targetScopeKey && s.taskId === cl.task.id)
                .sort((a, b) => a.order - b.order);
              const capMap = new Map<string, { slug: string; name: string }>();
              for (const ac of [
                ...taskInternalProjection.attachedCapabilities,
                ...attachedCapabilities.filter((x) => x.scopeKey === targetScopeKey),
              ]) {
                const slug = ac.targetSlug || ac.targetId || ac.title;
                if (!capMap.has(slug)) {
                  capMap.set(slug, { slug, name: ac.title });
                }
              }
              for (const cap of capabilities) {
                const slug = cap.slug || cap.id || cap.name;
                if (!capMap.has(slug)) {
                  capMap.set(slug, { slug, name: cap.name });
                }
              }
              return [
                {
                  id: cl.id,
                  type: 'taskChecklistNode',
                  position: pos,
                  width: cl.width,
                  height: cl.height,
                  style: { width: cl.width, height: cl.height },
                  data: decorateNodeData('task_checklist', cl.id, {
                    id: cl.id,
                    task: cl.task,
                    humanWorkspace: cl.humanWorkspace,
                    steps: stepsForTask,
                    availableCapabilities: Array.from(capMap.values()),
                    availableScripts: scopedScriptItems,
                    loadingWorkspace: loadingTaskWorkspace,
                    workspaceError: taskWorkspaceError,
                    onRefreshWorkspace: () => {
                      void loadTaskInternalsWorkspace(cl.task.id, cl.task.executionActorType);
                      void fetchData();
                    },
                    onTaskMutated: () => {
                      void loadTaskInternalsWorkspace(cl.task.id, cl.task.executionActorType);
                      void fetchData();
                    },
                    onAddStep: handleAddChecklistStep,
                    onUpdateStep: handleUpdateChecklistStep,
                    onToggleStep: handleToggleChecklistStep,
                    onDeleteStep: handleDeleteChecklistStep,
                    onRunScript: handleRunScriptNode,
                    onCreateScriptForStep: handleCreateScriptForChecklistStep,
                    onRunTaskWorkflow:
                      cl.task.executionActorType === 'human'
                        ? () => void handleRunTaskWorkflow()
                        : undefined,
                    onRunStepWorkflow:
                      cl.task.executionActorType === 'human'
                        ? (stepId: string) => void handleRunTaskWorkflow(stepId)
                        : undefined,
                    onToggleCompiledCode: handleOpenCompiledTaskCode,
                    isWorkflowRunning: runningTaskWorkflow,
                    lastWorkflowRun: activeTaskRun,
                  }),
                },
              ];
            })()
          : [];

      const baseNodes = [
        ...scopedGroups,
        ...substrateNodes,
        ...checklistNodes,
        ...scopedCustomDomain,
        ...scopedAttachedCaps,
        ...scopedBranching,
        ...projectedVars,
        ...scopedObjectVars,
        ...scopedFieldBreaks,
        ...projectedEvals,
        ...scopedEvalNodes,
        ...scopedScriptFlowNodes,
        ...scopedNotes,
      ];

      const roamTargets = [...substrateNodes, ...scopedCustomDomain];
      const agentOverlayNodes: Node[] = activeAgents.map((agent, idx) => {
        const isBound = agent.status === 'bound' || agent.status === 'attached' || agent.status === 'running';
        const boundTarget = isBound && agent.socketId
          ? roamTargets.find((n) => n.id === agent.socketId)
          : undefined;
        let pos: { x: number; y: number };
        if (boundTarget) {
          const w = Number(boundTarget.width || 300);
          pos = {
            x: Math.round(boundTarget.position.x + w - 42),
            y: Math.round(boundTarget.position.y - 26),
          };
        } else if (roamTargets.length > 0) {
          const target = roamTargets[(roamTick + idx) % roamTargets.length];
          const w = Number(target.width || 300);
          pos = {
            x: Math.round(target.position.x + w * 0.5 - 32),
            y: Math.round(target.position.y - 54),
          };
        } else {
          pos = { x: 180 + idx * 96, y: 120 };
        }
        const shortModel = (agent.modelId.split('/').pop() || agent.modelId).slice(0, 18);
        return {
          id: `agent-sprite:${agent.agentId}`,
          type: 'agentRoamNode',
          position: pos,
          draggable: false,
          selectable: false,
          zIndex: 60,
          className: 'atax-agent-roam-node',
          data: {
            ...agent,
            shortModel,
          },
        };
      });

      return [...baseNodes, ...agentOverlayNodes];
    },
    [
      activeAgents,
      roamTick,
      savedPositions,
      groupBoxes,
      baseSubstrateGraph.nodes,
      convertedVisionIds,
      nodePortSchemas,
      customDomainNodes,
      attachedCapabilities,
      capabilities,
      branchingNodes,
      objectVariables,
      fieldBreakNodes,
      evalNodes,
      scriptNodes,
      taskSteps,
      customEdges,
      navScope,
      substrateData,
      focusedTaskForInternals,
      stickyNotes,
      taskInternalProjection,
      loadingTaskWorkspace,
      taskWorkspaceError,
      loadTaskInternalsWorkspace,
      fetchData,
      decorateNodeData,
      handleDeleteNode,
      handleUpdateGroupTitle,
      handleUpdateGroupColor,
      handleDeleteGroup,
      handleResizeGroup,
      handleUpdateNoteName,
      handleUpdateNoteText,
      handleUpdateNoteType,
      handleUpdateNoteRules,
      handleUpdateNoteColor,
      handleDeleteNote,
      handleResizeNote,
      handleUpdateObjectValue,
      handleUpdateScriptTitle,
      handleUpdateScriptCode,
      handleRunScriptNode,
      handleAddChecklistStep,
      handleUpdateChecklistStep,
      handleToggleChecklistStep,
      handleDeleteChecklistStep,
      handleCreateScriptForChecklistStep,
      handleRunTaskWorkflow,
      handleOpenCompiledTaskCode,
      runningTaskWorkflow,
      taskWorkflowRuns,
      isSemanticLayoutScope,
      semanticLayoutState,
      nodeSeeds,
    ]
  );

  const handleDeleteCustomEdge = useCallback((edgeId: string) => {
    setCustomEdges((prev) => {
      const targetEdge = prev.find((e) => e.id === edgeId);
      if (targetEdge && targetEdge.id.startsWith('auto-cap-edge:')) {
        const parts = targetEdge.id.split(':');
        const targetNodeId = parts[1];
        const capSlug = parts.slice(2).join(':');
        if (targetNodeId && capSlug) {
          setDismissedAutoCaps((dPrev) => {
            const nextKeys = Array.from(new Set([...dPrev, `${targetNodeId}::${capSlug}`]));
            saveDismissedAutoCapKeys(nextKeys);
            return nextKeys;
          });
        }
      }
      if (
        targetEdge &&
        (targetEdge.id.startsWith('auto-prox:') || targetEdge.id.startsWith('auto-prox-cap:'))
      ) {
        const isCap = targetEdge.id.startsWith('auto-prox-cap:');
        setBrokenProximityEdges((bPrev) => {
          const filtered = bPrev.filter(
            (b) =>
              !(
                b.id === edgeId ||
                (b.scopeKey === targetEdge.scopeKey &&
                  b.source === targetEdge.source &&
                  b.target === targetEdge.target)
              )
          );
          const nextBroken: BrokenProximityEdgeRecord[] = [
            ...filtered,
            {
              id: edgeId,
              scopeKey: targetEdge.scopeKey,
              source: targetEdge.source,
              target: targetEdge.target,
              kind: isCap ? 'capability' : 'sticky_note',
              brokenBy: 'ui',
              brokenAt: new Date().toISOString(),
            },
          ];
          saveBrokenProximityEdges(nextBroken);
          return nextBroken;
        });
        setDismissedEdgeIds((dPrev) => {
          if (dPrev.includes(edgeId)) return dPrev;
          const dNext = [...dPrev, edgeId];
          saveDismissedEdgeIds(dNext);
          return dNext;
        });
      }
      if (targetEdge) {
        const next = prev.filter((e) => e.id !== edgeId);
        saveCustomEdges(next);
        return next;
      }
      setDismissedEdgeIds((dPrev) => {
        if (dPrev.includes(edgeId)) return dPrev;
        const dNext = [...dPrev, edgeId];
        saveDismissedEdgeIds(dNext);
        return dNext;
      });
      return prev;
    });
    setSelectedItem((prev) => (prev?.kind === 'edge' && prev.data.id === edgeId ? null : prev));
  }, []);

  const buildAllScopedEdges = useCallback(
    (targetScopeKey: string): Edge[] => {
      const isTaskInternalScope =
        navScope.level === 'task' && targetScopeKey === `visions:task:${navScope.taskId}`;
      const activeRun =
        isTaskInternalScope && focusedTaskForInternals
          ? taskWorkflowRuns[focusedTaskForInternals.id] || null
          : null;
      const dismissedSet = new Set(dismissedEdgeIds);
      const visibleSubstrate = isTaskInternalScope
        ? []
        : baseSubstrateGraph.edges
            .filter((e) => !dismissedSet.has(e.id))
            .map((e) => ({
              ...e,
              data: { ...(e.data || {}), onDeleteEdge: handleDeleteCustomEdge },
            }));
      const scopedCustom = customEdges
        .filter((ce) => ce.scopeKey === targetScopeKey)
        .map((ce) => {
          const edge = toCustomFlowEdge(ce);
          const wireTrace = activeRun?.wireTraces[ce.id] || null;
          return {
            ...edge,
            animated: isExecutionEdge(ce) && runningTaskWorkflow,
            data: {
              ...(edge.data || {}),
              onDeleteEdge: handleDeleteCustomEdge,
              wireTrace,
              lastPayload: ce.lastPayload ?? null,
              lastPassedAt: ce.lastPassedAt ?? null,
              lastStatus: ce.lastStatus ?? null,
              isExecWire: isExecutionEdge(ce),
            },
          };
        });
      return [...visibleSubstrate, ...scopedCustom];
    },
    [
      baseSubstrateGraph.edges,
      customEdges,
      dismissedEdgeIds,
      focusedTaskForInternals,
      handleDeleteCustomEdge,
      navScope,
      runningTaskWorkflow,
      taskWorkflowRuns,
    ]
  );

  const handleAttachCapabilityAt = useCallback(
    (cap: CapabilityRecord, flowX: number, flowY: number) => {
      const created = createAttachedCapability(
        scopeKey,
        'capability',
        cap.id || cap.slug,
        cap.name,
        flowX - ATTACHED_CAPABILITY_NODE_SIZE.width * 0.5,
        flowY - ATTACHED_CAPABILITY_NODE_SIZE.height * 0.5,
        cap.slug,
        cap.description
      );
      setAttachedCapabilities((prev) => {
        const next = [...prev, created];
        saveAttachedCapabilities(next);
        return next;
      });
      setDockCapabilityMenuOpen(false);
    },
    [scopeKey]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const getViewportCenterFlowPosition = useCallback(
    (nodeSize: { width: number; height: number } = { width: 220, height: 164 }) => {
      const rect = canvasWrapperRef.current?.getBoundingClientRect();
      const stagger = (nodes.length % 5) * 20;
      const base = !rect
        ? { x: 680 + stagger, y: 260 + stagger }
        : (() => {
            const center = screenToFlowPosition({
              x: rect.left + rect.width * 0.5,
              y: rect.top + rect.height * 0.5,
            });
            return { x: Math.round(center.x) + stagger, y: Math.round(center.y) + stagger };
          })();

      if (navScope.level === 'task' && taskInternalProjection) {
        const cl = taskInternalProjection.checklistNode;
        const clSaved = savedPositions[scopeKey]?.[cl.id];
        const clX = clSaved ? clSaved.x : cl.x;
        const clY = clSaved ? clSaved.y : cl.y;
        const pad = 28;
        const halfW = nodeSize.width * 0.5;
        const halfH = nodeSize.height * 0.5;
        const overlapsChecklist =
          base.x + halfW > clX - pad &&
          base.x - halfW < clX + cl.width + pad &&
          base.y + halfH > clY - pad &&
          base.y - halfH < clY + cl.height + pad;
        const hbX = cl.x + 90;
        const hbY = 24;
        const overlapsHeartbeat =
          base.x + halfW > hbX - pad &&
          base.x - halfW < hbX + 320 + pad &&
          base.y + halfH > hbY - pad &&
          base.y - halfH < hbY + 156 + pad;
        if (overlapsChecklist || overlapsHeartbeat) {
          const slot = nodes.length % 4;
          return {
            x: Math.round(clX + 110 + (slot % 2) * (nodeSize.width * 0.6 + 150)),
            y: Math.round(clY + cl.height + halfH + 44 + Math.floor(slot / 2) * 185),
          };
        }
      }
      return base;
    },
    [navScope.level, nodes.length, savedPositions, scopeKey, screenToFlowPosition, taskInternalProjection]
  );

  const handleAnnotationDragStop = useCallback(
    (node: Node) => {
      if (node.type === 'stickyNoteNode') {
        if (isSemanticLayoutScope || node.draggable === false) return;
        setStickyNotes((prev) => {
          const next = prev.map((n) =>
            n.id === node.id
              ? { ...n, x: Math.round(node.position.x), y: Math.round(node.position.y) }
              : n
          );
          saveStickyNotes(next);
          return next;
        });
      } else if (node.type === 'groupBoxNode') {
        setGroupBoxes((prev) => {
          const next = prev.map((g) =>
            g.id === node.id
              ? { ...g, x: Math.round(node.position.x), y: Math.round(node.position.y) }
              : g
          );
          saveGroupingBoxes(next);
          return next;
        });
      }
    },
    [isSemanticLayoutScope]
  );

  const handlePositionsCommit = useCallback(
    (updates: Array<{ id: string; x: number; y: number; nodeType?: string }>) => {
      const filtered = updates.filter(
        (u) =>
          !(
            isSemanticLayoutScope &&
            (u.nodeType === 'visionNode' ||
              u.nodeType === 'goalNode' ||
              u.nodeType === 'stickyNoteNode')
          )
      );
      if (filtered.length === 0) return;

      setSavedPositions((prev) => {
        const scopeMap = { ...(prev[scopeKey] || {}) };
        for (const u of filtered) {
          scopeMap[u.id] = { x: u.x, y: u.y };
        }
        const next = { ...prev, [scopeKey]: scopeMap };
        saveSavedNodePositions(next);
        return next;
      });

      const updateMap = new Map(filtered.map((u) => [u.id, u]));
      setCustomDomainNodes((prev) => {
        let changed = false;
        const next = prev.map((n) => {
          const u = updateMap.get(n.id);
          if (!u) return n;
          changed = true;
          return { ...n, x: u.x, y: u.y };
        });
        if (changed) saveCustomDomainNodes(next);
        return changed ? next : prev;
      });

      setBranchingNodes((prev) => {
        let changed = false;
        const next = prev.map((n) => {
          const u = updateMap.get(n.id);
          if (!u) return n;
          changed = true;
          return { ...n, x: u.x, y: u.y };
        });
        if (changed) saveBranchingNodes(next);
        return changed ? next : prev;
      });

      setObjectVariables((prev) => {
        let changed = false;
        const next = prev.map((n) => {
          const u = updateMap.get(n.id);
          if (!u) return n;
          changed = true;
          return { ...n, x: u.x, y: u.y };
        });
        if (changed) saveObjectVariables(next);
        return changed ? next : prev;
      });

      setEvalNodes((prev) => {
        let changed = false;
        const next = prev.map((n) => {
          const u = updateMap.get(n.id);
          if (!u) return n;
          changed = true;
          return { ...n, x: u.x, y: u.y };
        });
        if (changed) saveEvalNodes(next);
        return changed ? next : prev;
      });

      setFieldBreakNodes((prev) => {
        let changed = false;
        const next = prev.map((n) => {
          const u = updateMap.get(n.id);
          if (!u) return n;
          changed = true;
          return { ...n, x: u.x, y: u.y };
        });
        if (changed) saveFieldBreakNodes(next);
        return changed ? next : prev;
      });

      setAttachedCapabilities((prev) => {
        let changed = false;
        const next = prev.map((n) => {
          const u = updateMap.get(n.id);
          if (!u) return n;
          changed = true;
          return { ...n, x: u.x, y: u.y };
        });
        if (changed) saveAttachedCapabilities(next);
        return changed ? next : prev;
      });

      setScriptNodes((prev) => {
        let changed = false;
        const next = prev.map((n) => {
          const u = updateMap.get(n.id);
          if (!u) return n;
          changed = true;
          return { ...n, x: u.x, y: u.y };
        });
        if (changed) saveScriptNodes(next);
        return changed ? next : prev;
      });
    },
    [scopeKey]
  );

  const { onNodeDragStart, onNodeDrag, onNodeDragStop } = useGraphInteraction({
    setNodes,
    onAnnotationDragStop: handleAnnotationDragStop,
    onPositionsCommit: handlePositionsCommit,
  });

  // Restore remembered viewport per scope, or fit on first visit when no viewport was saved yet
  const prevFittedScopeRef = useRef<string | null>(null);
  useEffect(() => {
    const freshNodes = buildAllScopedNodes(scopeKey);
    const freshEdges = buildAllScopedEdges(scopeKey);
    setNodes(freshNodes);
    setEdges(freshEdges);

    const fitKey = `${scopeKey}:${rawSubstrate ? 'loaded' : 'empty'}`;
    if (rawSubstrate && prevFittedScopeRef.current !== fitKey) {
      prevFittedScopeRef.current = fitKey;
      const action = resolveInitialViewportAction(scopeKey, loadSavedViewports());
      const timer = window.setTimeout(() => {
        if (action.mode === 'restore') {
          setViewport(action.viewport, { duration: 0 });
        } else {
          fitView({ padding: 0.22, duration: 180, maxZoom: 1.15 });
        }
      }, 60);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [baseSubstrateGraph, scopeKey, rawSubstrate]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pan to canvas origin (0, 0) when pressing 'o'
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key !== 'o' && event.key !== 'O') return;
      if (shouldIgnoreViewportShortcut(event.target as HTMLElement | null)) return;
      event.preventDefault();
      const originViewport = computeOriginViewport(getViewport().zoom);
      setViewport(originViewport, { duration: 180 });
      saveSavedViewport(scopeKey, originViewport, syncVisualStateToServer);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [getViewport, scopeKey, setViewport]);

  // Reconcile custom nodes, branching nodes, annotations, colors, deadlines, and semantic positions without resetting camera
  useEffect(() => {
    const targetNodes = buildAllScopedNodes(scopeKey);
    const targetMap = new Map(targetNodes.map((n) => [n.id, n]));

    setNodes((prev) => {
      const existingById = new Map(prev.map((n) => [n.id, n]));
      const merged: Node[] = [];
      for (const fresh of targetNodes) {
        const existing = existingById.get(fresh.id);
        merged.push(
          existing
            ? {
                ...fresh,
                position: fresh.draggable === false ? fresh.position : existing.position,
                selected: existing.selected,
              }
            : fresh
        );
      }
      // Also preserve if any item removed (filter handled by iterating targetNodes)
      void targetMap;
      return merged;
    });

    setEdges(buildAllScopedEdges(scopeKey));
  }, [
    buildAllScopedNodes,
    buildAllScopedEdges,
    scopeKey,
    setNodes,
    setEdges,
  ]);

  // Connect nodes by dragging from any handle to any handle, enforcing structured port rules
  const handleConnect = useCallback(
    (connection: Connection) => {
      const scopedExistingEdges = customEdges.filter((ce) => ce.scopeKey === scopeKey);
      const sourceNode = nodes.find((n) => n.id === connection.source);
      const targetNode = nodes.find((n) => n.id === connection.target);
      const validation = validateVisionsGraphConnection(
        {
          ...connection,
          sourceNodeType: sourceNode?.type ?? null,
          targetNodeType: targetNode?.type ?? null,
        },
        scopedExistingEdges
      );
      if (!validation.valid) {
        if (validation.reason) setConnectionWarning(validation.reason);
        return;
      }
      setConnectionWarning(null);
      const created = createCustomEdge(
        scopeKey,
        connection.source!,
        connection.target!,
        connection.sourceHandle,
        connection.targetHandle,
        validation.label,
        validation.sourceType,
        validation.targetType
      );
      if (!created) return;
      setCustomEdges((prev) => {
        const next = appendUniqueCustomEdge(prev, created);
        saveCustomEdges(next);
        return next;
      });
      // If user explicitly reconnects a previously broken proximity pair, clear its suppression
      setBrokenProximityEdges((bPrev) => {
        const next = bPrev.filter(
          (b) =>
            !(
              b.scopeKey === scopeKey &&
              ((b.source === connection.source && b.target === connection.target) ||
                (b.source === connection.target && b.target === connection.source))
            )
        );
        if (next.length !== bPrev.length) {
          saveBrokenProximityEdges(next);
        }
        return next;
      });
    },
    [customEdges, nodes, scopeKey]
  );

  const handleEdgesDelete = useCallback((deleted: Edge[]) => {
    if (deleted.length === 0) return;
    const deletedIds = new Set(deleted.map((e) => e.id));
    setCustomEdges((prev) => {
      const removedProx = prev.filter(
        (e) =>
          deletedIds.has(e.id) &&
          (e.id.startsWith('auto-prox:') || e.id.startsWith('auto-prox-cap:'))
      );
      if (removedProx.length > 0) {
        setBrokenProximityEdges((bPrev) => {
          const nextMap = new Map<string, BrokenProximityEdgeRecord>();
          for (const b of bPrev) nextMap.set(b.id, b);
          for (const rp of removedProx) {
            nextMap.set(rp.id, {
              id: rp.id,
              scopeKey: rp.scopeKey,
              source: rp.source,
              target: rp.target,
              kind: rp.id.startsWith('auto-prox-cap:') ? 'capability' : 'sticky_note',
              brokenBy: 'ui',
              brokenAt: new Date().toISOString(),
            });
          }
          const next = Array.from(nextMap.values());
          saveBrokenProximityEdges(next);
          return next;
        });
      }
      const remaining = prev.filter((e) => !deletedIds.has(e.id));
      if (remaining.length !== prev.length) {
        saveCustomEdges(remaining);
      }
      const customIdSet = new Set(prev.map((e) => e.id));
      const nonCustomDeleted = deleted
        .map((e) => e.id)
        .filter((id) => !customIdSet.has(id));
      if (nonCustomDeleted.length > 0) {
        setDismissedEdgeIds((dPrev) => {
          const merged = Array.from(new Set([...dPrev, ...nonCustomDeleted]));
          saveDismissedEdgeIds(merged);
          return merged;
        });
      }
      return remaining;
    });
  }, []);

  // Context Menu Creation Handlers
  const domainAddConfig = useMemo(() => {
    if (navScope.level === 'vision') {
      return {
        label: 'Add Goal',
        kind: 'goal' as const,
        mode: 'single' as const,
        parentId: navScope.visionId,
        width: GOAL_NODE_SIZE.width,
        height: GOAL_NODE_SIZE.height,
      };
    }
    if (navScope.level === 'goal') {
      return {
        label: 'Add Task',
        kind: 'task' as const,
        mode: 'task_split' as const,
        parentId: navScope.goalId,
        width: TASK_NODE_SIZE.width,
        height: TASK_NODE_SIZE.height,
      };
    }
    if (navScope.level === 'task') {
      return {
        label: '',
        kind: 'task' as const,
        mode: 'none' as const,
        parentId: navScope.taskId,
        width: TASK_NODE_SIZE.width,
        height: TASK_NODE_SIZE.height,
      };
    }
    if (navScope.level === 'system') {
      return {
        label: 'Add Subsystem',
        kind: 'subsystem' as const,
        mode: 'single' as const,
        parentId: navScope.systemId,
        width: SUBSYSTEM_NODE_SIZE.width,
        height: SUBSYSTEM_NODE_SIZE.height,
      };
    }
    if (navScope.level === 'subsystem') {
      return {
        label: 'Add Internal Subsystem',
        kind: 'subsystem' as const,
        mode: 'single' as const,
        parentId: navScope.subsystemId,
        width: SUBSYSTEM_NODE_SIZE.width,
        height: SUBSYSTEM_NODE_SIZE.height,
      };
    }
    return {
      label: 'Add Vision',
      kind: 'vision' as const,
      mode: 'single' as const,
      parentId: null,
      width: VISION_NODE_SIZE.width,
      height: VISION_NODE_SIZE.height,
    };
  }, [navScope]);

  const openDomainCreateDialog = useCallback(
    (
      domainKind: 'vision' | 'goal' | 'task' | 'system' | 'subsystem',
      flowX: number,
      flowY: number,
      opts?: {
        actorType?: TaskExecutionActorType;
        inputType?: PortDataType;
        outputType?: PortDataType;
        connectFrom?: { origin: HandleDragOrigin; option: CompatibleSpawnOption };
      }
    ) => {
      const count =
        customDomainNodes.filter(
          (n) =>
            n.scopeKey === scopeKey &&
            n.domainKind === domainKind &&
            (!opts?.actorType || (n.executionActorType || 'agent') === opts.actorType)
        ).length + 1;
      const defaultTitle =
        domainKind === 'vision'
          ? `Custom Vision ${count}`
          : domainKind === 'goal'
            ? `Custom Goal ${count}`
            : domainKind === 'system'
              ? `Custom System ${count}`
              : domainKind === 'subsystem'
                ? `Custom Subsystem ${count}`
                : opts?.actorType === 'human'
                  ? `Human Task ${count}`
                  : `Agent Task ${count}`;
      setDomainCreateDialog({
        domainKind,
        actorType: opts?.actorType,
        flowX,
        flowY,
        title: defaultTitle,
        description: '',
        domainTagsText: '',
        inputType: opts?.inputType && opts.inputType !== 'any' ? opts.inputType : 'string',
        outputType: opts?.outputType && opts.outputType !== 'any' ? opts.outputType : 'string',
        connectFrom: opts?.connectFrom,
      });
    },
    [customDomainNodes, scopeKey]
  );

  const commitDomainCreateDialog = useCallback(() => {
    if (!domainCreateDialog) return;
    const {
      domainKind,
      actorType,
      flowX,
      flowY,
      title,
      description,
      domainTagsText,
      inputType,
      outputType,
      connectFrom,
    } = domainCreateDialog;
    const width =
      domainKind === 'vision'
        ? VISION_NODE_SIZE.width
        : domainKind === 'goal'
          ? GOAL_NODE_SIZE.width
          : domainKind === 'system'
            ? SYSTEM_NODE_SIZE.width
            : domainKind === 'subsystem'
              ? SUBSYSTEM_NODE_SIZE.width
              : TASK_NODE_SIZE.width;
    const height =
      domainKind === 'vision'
        ? VISION_NODE_SIZE.height
        : domainKind === 'goal'
          ? GOAL_NODE_SIZE.height
          : domainKind === 'system'
            ? SYSTEM_NODE_SIZE.height
            : domainKind === 'subsystem'
              ? SUBSYSTEM_NODE_SIZE.height
              : TASK_NODE_SIZE.height;
    const parentId =
      domainKind === 'goal' && navScope.level === 'vision'
        ? navScope.visionId
        : domainKind === 'task' && navScope.level === 'goal'
          ? navScope.goalId
          : domainKind === 'task' && navScope.level === 'task'
            ? navScope.taskId
            : domainKind === 'subsystem' && navScope.level === 'system'
              ? navScope.systemId
              : domainKind === 'subsystem' && navScope.level === 'subsystem'
                ? navScope.subsystemId
                : domainAddConfig.parentId;

    const parsedTags = String(domainTagsText || '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);

    const count =
      customDomainNodes.filter((n) => n.scopeKey === scopeKey && n.domainKind === domainKind).length + 1;
    const item = createCustomDomainNode(
      scopeKey,
      domainKind,
      flowX - width * 0.5,
      flowY - height * 0.5,
      parentId,
      count,
      {
        executionActorType: actorType,
        inputType,
        outputType,
        title,
        description: description || undefined,
        domainTags: parsedTags,
      }
    );
    setCustomDomainNodes((prev) => {
      const next = [...prev, item];
      saveCustomDomainNodes(next);
      return next;
    });

    if (connectFrom) {
      const { origin, option } = connectFrom;
      const fixedPort =
        option.newNodeHandleId === 'in-ctx:context' ||
        option.newNodeHandleId === 'in-cap:capabilities';
      const resolvedHandle = fixedPort
        ? option.newNodeHandleId
        : origin.handleType === 'source'
          ? `in-typed:${inputType}`
          : `out-typed:${outputType}`;
      const edgeParams = buildSpawnEdgeParams(origin, item.id, {
        ...option,
        newNodeHandleId: resolvedHandle,
      });
      const edge = createCustomEdge(
        scopeKey,
        edgeParams.source,
        edgeParams.target,
        edgeParams.sourceHandle,
        edgeParams.targetHandle,
        edgeParams.label,
        edgeParams.sourceType,
        edgeParams.targetType
      );
      if (edge) {
        setCustomEdges((prev) => {
          const next = appendUniqueCustomEdge(prev, edge);
          saveCustomEdges(next);
          return next;
        });
      }
    }

    setDomainCreateDialog(null);
  }, [customDomainNodes, domainAddConfig.parentId, domainCreateDialog, navScope, scopeKey]);

  const handleAddDomainNodeAt = useCallback(
    (flowX: number, flowY: number) => {
      openDomainCreateDialog(domainAddConfig.kind, flowX, flowY, {
        actorType: domainAddConfig.kind === 'task' ? 'agent' : undefined,
      });
    },
    [domainAddConfig.kind, openDomainCreateDialog]
  );

  const handleAddAgentTaskAt = useCallback(
    (flowX: number, flowY: number) => {
      openDomainCreateDialog('task', flowX, flowY, { actorType: 'agent' });
    },
    [openDomainCreateDialog]
  );

  const handleAddHumanTaskAt = useCallback(
    (flowX: number, flowY: number) => {
      openDomainCreateDialog('task', flowX, flowY, { actorType: 'human' });
    },
    [openDomainCreateDialog]
  );

  const handleAddBranchingNodeAt = useCallback(
    (kind: BranchingNodeKind, flowX: number, flowY: number): string => {
      const item = createBranchingNode(
        scopeKey,
        kind,
        flowX - BRANCHING_NODE_SIZE.width * 0.5,
        flowY - BRANCHING_NODE_SIZE.height * 0.5
      );
      setBranchingNodes((prev) => {
        const next = [...prev, item];
        saveBranchingNodes(next);
        return next;
      });
      return item.id;
    },
    [scopeKey]
  );

  const handleAddStickyNoteAt = useCallback(
    (flowX: number, flowY: number): string => {
      const note = createStickyNote(
        scopeKey,
        flowX - 110,
        flowY - 82,
        undefined,
        undefined,
        stickyNotes
      );
      setStickyNotes((prev) => {
        const next = [...prev, note];
        saveStickyNotes(next);
        return next;
      });
      return note.id;
    },
    [scopeKey, stickyNotes]
  );

  const handleSpawnScopedVariableAt = useCallback(
    (
      definition: ObjectVariableItem,
      operation: 'get' | 'set',
      flowX: number,
      flowY: number
    ): string => {
      const item = createObjectVariable(
        scopeKey,
        definition.ownerScope,
        definition.ownerId,
        definition.name,
        definition.valueType,
        definition.value,
        flowX - OBJECT_VARIABLE_NODE_SIZE.width * 0.5,
        flowY - OBJECT_VARIABLE_NODE_SIZE.height * 0.5,
        {
          operation,
          variableKey: definition.variableKey,
          portBinding: definition.portBinding ?? null,
          schemaFields: definition.schemaFields,
        }
      );
      setObjectVariables((prev) => {
        const next = [...prev, item];
        saveObjectVariables(next);
        return next;
      });
      return item.id;
    },
    [scopeKey]
  );

  const handleAddEvalNodeAt = useCallback(
    (flowX: number, flowY: number, sourceType: PortDataType = 'string'): string => {
      const count = evalNodes.filter((e) => e.scopeKey === scopeKey).length + 1;
      const item = createEvalNode(
        scopeKey,
        `Eval Gate ${count}`,
        sourceType,
        '',
        'nonempty',
        flowX - EVAL_NODE_SIZE.width * 0.5,
        flowY - EVAL_NODE_SIZE.height * 0.5
      );
      setEvalNodes((prev) => {
        const next = [...prev, item];
        saveEvalNodes(next);
        return next;
      });
      return item.id;
    },
    [evalNodes, scopeKey]
  );

  const handleAddGroupingBoxAt = useCallback(
    (flowX: number, flowY: number) => {
      setGroupBoxes((prev) => {
        const count = prev.filter((g) => g.scopeKey === scopeKey).length + 1;
        const box = createGroupingBox(scopeKey, flowX - 240, flowY - 150, `Group ${count}`);
        const next = [...prev, box];
        saveGroupingBoxes(next);
        return next;
      });
    },
    [scopeKey]
  );



  const handleNodesDelete = useCallback(
    (deleted: Node[]) => {
      for (const n of deleted) {
        handleDeleteNode(n.id);
      }
    },
    [handleDeleteNode]
  );

  const handleResetSingleNodePosition = useCallback(
    (nodeId: string) => {
      setSavedPositions((prev) => {
        const scopeMap = { ...(prev[scopeKey] || {}) };
        delete scopeMap[nodeId];
        const next = { ...prev, [scopeKey]: scopeMap };
        saveSavedNodePositions(next);
        return next;
      });
      const baseNode = baseSubstrateGraph.nodes.find((n) => n.id === nodeId);
      if (baseNode) {
        setNodes((prev) =>
          prev.map((n) => (n.id === nodeId ? { ...n, position: { ...baseNode.position } } : n))
        );
      }
    },
    [baseSubstrateGraph.nodes, scopeKey, setNodes]
  );

  const handleChangeNodeColor = useCallback((nodeId: string, color: string | null) => {
    setColorPrefs((prev) => {
      const nextByNode = { ...prev.byNodeId };
      if (color) {
        nextByNode[nodeId] = color;
      } else {
        delete nextByNode[nodeId];
      }
      const next: NodeColorPreferences = {
        ...prev,
        byNodeId: nextByNode,
      };
      saveNodeColorPreferences(next);
      return next;
    });
  }, []);

  const handleChangeNodeIcon = useCallback((nodeId: string, iconId: string | null) => {
    setIconPrefs((prev) => {
      const nextByNode = { ...prev.byNodeId };
      if (iconId) {
        nextByNode[nodeId] = iconId;
      } else {
        delete nextByNode[nodeId];
      }
      const next: NodeIconPreferences = {
        ...prev,
        byNodeId: nextByNode,
      };
      saveNodeIconPreferences(next);
      return next;
    });
  }, []);

  const handleSetDeadlineOverride = useCallback(
    (nodeId: string, override: NodeDeadlineOverride | null) => {
      setDeadlineOverrides((prev) => {
        const next = { ...prev };
        if (override) {
          next[nodeId] = override;
        } else {
          delete next[nodeId];
        }
        saveDeadlineOverrides(next);
        return next;
      });
    },
    []
  );

  const handleUpdateNoteDomainTags = useCallback((noteId: string, nextTags: string[]) => {
    const normalized = Array.from(
      new Set(
        nextTags
          .map((t) => String(t || '').trim().toLowerCase())
          .filter(Boolean)
      )
    );
    setStickyNotes((prev) => {
      const next = prev.map((n) =>
        n.id === noteId
          ? {
              ...n,
              domainTags: normalized,
              domainCoordinate: normalized.length > 0 ? projectDomainTagsTo3D(normalized) : null,
            }
          : n
      );
      saveStickyNotes(next);
      return next;
    });
    syncVisualStateToServer();
  }, []);

  const handleSaveWorkSocketDomainTags = useCallback(
    async (
      socketType: 'vision' | 'goal' | 'task',
      socketId: string,
      nextTags: string[],
      parentSocketType?: 'vision' | 'goal' | null,
      parentSocketId?: string | null
    ) => {
      const normalized = [
        ...new Set(
          nextTags
            .map((t) => String(t).trim().toLowerCase())
            .filter(Boolean)
        ),
      ];
      setDomainTagError(null);
      if (customDomainIds.has(socketId)) {
        setCustomDomainNodes((prev) => {
          const next = prev.map((cn) =>
            cn.id === socketId ? { ...cn, domainTags: normalized } : cn
          );
          saveCustomDomainNodes(next);
          return next;
        });
        syncVisualStateToServer();
        return;
      }

      setDomainTagSaving(true);
      setRawSubstrate((prev) => {
        if (!prev) return prev;
        if (socketType === 'vision') {
          const nextCoord = projectDomainTagsTo3D(normalized);
          return {
            ...prev,
            visions: prev.visions.map((v) =>
              v.id === socketId
                ? { ...v, domainTags: normalized, domainCoordinate: nextCoord }
                : v
            ),
          };
        }
        if (socketType === 'goal') {
          return {
            ...prev,
            goals: prev.goals.map((g) =>
              g.id === socketId ? { ...g, domainTags: normalized } : g
            ),
          };
        }
        return {
          ...prev,
          tasks: prev.tasks.map((t) =>
            t.id === socketId ? { ...t, domainTags: normalized } : t
          ),
        };
      });
      try {
        const res = await fetch('/api/substrate/worksockets/domain-tags', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            socketType,
            socketId,
            domainTags: normalized,
            parentSocketType: parentSocketType ?? null,
            parentSocketId: parentSocketId ?? null,
          }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok && res.status !== 503) {
          throw new Error(body?.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        setDomainTagError(
          err instanceof Error ? err.message : 'Unable to persist WorkSocket domain tags.'
        );
      } finally {
        setDomainTagSaving(false);
      }
    },
    [customDomainIds]
  );

  const semanticAutocompleteCandidates = useMemo<AutocompleteNodeCandidate[]>(() => {
    if (!substrateData) return [];
    const list: AutocompleteNodeCandidate[] = [];
    for (const v of substrateData.visions) {
      const entries = resolveVisionTagEntries(v);
      const coord =
        v.domainCoordinate && v.domainCoordinate.tagCount > 0
          ? v.domainCoordinate
          : projectDomainTagsTo3D(entries);
      list.push({
        id: v.id,
        level: 'vision',
        readableKey: v.readableKey,
        title: v.title,
        description: v.description,
        status: v.status,
        domainTags: entries.map((e) => e.slug),
        coordinate: coord,
      });
    }
    if (navScope.level === 'vision') {
      for (const g of substrateData.goals.filter((item) => item.visionId === navScope.visionId)) {
        const tags = Array.isArray(g.domainTags) ? g.domainTags : [];
        list.push({
          id: g.id,
          level: 'goal',
          readableKey: g.readableKey,
          title: g.title,
          description: g.description,
          status: g.status,
          domainTags: tags,
          coordinate: projectDomainTagsTo3D(tags),
        });
      }
    }
    if (navScope.level === 'goal') {
      for (const t of substrateData.tasks.filter((item) => item.goalId === navScope.goalId)) {
        const tags = Array.isArray(t.domainTags) ? t.domainTags : [];
        list.push({
          id: t.id,
          level: 'task',
          readableKey: t.readableKey,
          title: t.title,
          description: t.description,
          status: t.status,
          domainTags: tags,
          coordinate: projectDomainTagsTo3D(tags),
        });
      }
    }
    return list;
  }, [substrateData, navScope]);

  const semanticAutocomplete = useMemo(
    () =>
      autocompleteDomainSpace(semanticSearchQuery, semanticAutocompleteCandidates, [], {
        maxTags: 5,
        maxNodes: 6,
      }),
    [semanticSearchQuery, semanticAutocompleteCandidates]
  );

  const handleArrangeBySemanticSpace = useCallback(() => {
    const currentScopeKey = getScopeKey(navScope);
    setSavedPositions((prev) => {
      const scopedSaved = { ...(prev[currentScopeKey] || {}) };
      if (navScope.level === 'root') {
        for (const v of substrateData?.visions || []) {
          delete scopedSaved[v.id];
        }
        for (const note of stickyNotes) {
          if (note.scopeKey === 'visions:root' && note.noteType === 'memory') {
            delete scopedSaved[note.id];
          }
        }
      } else if (navScope.level === 'vision') {
        for (const g of substrateData?.goals || []) {
          if (g.visionId === navScope.visionId) delete scopedSaved[g.id];
        }
      } else if (navScope.level === 'goal') {
        for (const t of substrateData?.tasks || []) {
          if (t.goalId === navScope.goalId) delete scopedSaved[t.id];
        }
      }
      const next = { ...prev, [currentScopeKey]: scopedSaved };
      saveSavedNodePositions(next);
      return next;
    });
    setSemanticActionNotice(
      navScope.level === 'root'
        ? 'Arranged Visions by semantic vector space + edge warp'
        : navScope.level === 'vision'
          ? 'Arranged Goals in parent-anchored nested semantic space'
          : 'Arranged Tasks in parent-anchored nested semantic space'
    );
    window.setTimeout(() => {
      fitView({ padding: 0.18, duration: 280, maxZoom: 1.05 });
    }, 60);
    window.setTimeout(() => setSemanticActionNotice(null), 2600);
  }, [navScope, substrateData, stickyNotes, fitView]);

  const handleAutoGroupVisions = useCallback(() => {
    const visions = substrateData?.visions || [];
    if (visions.length < 2) {
      setSemanticActionNotice('Need at least 2 Visions to auto-group');
      window.setTimeout(() => setSemanticActionNotice(null), 2400);
      return;
    }
    const posById = new Map(nodes.map((n) => [n.id, n.position]));
    const visionsWithPos: VisionGraphNodeData[] = visions.map((v) => ({
      ...v,
      position: posById.get(v.id) ?? v.position,
    }));
    const result = computeAutoVisionGroups(visionsWithPos, {
      scopeKey: 'visions:root',
      existingGroupBoxes: groupBoxes,
    });
    setGroupBoxes(result.groupBoxes);
    saveGroupingBoxes(result.groupBoxes);
    setSemanticActionNotice(
      result.autoGroups.length > 0
        ? `Auto-grouped ${result.autoGroups.length} semantic cluster${result.autoGroups.length === 1 ? '' : 's'}`
        : 'No Vision pairs exceeded similarity threshold'
    );
    window.setTimeout(() => setSemanticActionNotice(null), 2800);
  }, [substrateData, nodes, groupBoxes]);

  const handleAttachSuggestedCapabilityToVision = useCallback(
    (
      targetNodeId: string,
      suggestion: CapabilitySuggestionItem | FabricSuggestionItem
    ) => {
      const capId = 'capabilityId' in suggestion ? suggestion.capabilityId : suggestion.targetId;
      const capSlug = 'capabilitySlug' in suggestion ? suggestion.capabilitySlug : suggestion.slug;
      const capName = 'capabilityName' in suggestion ? suggestion.capabilityName : suggestion.name;
      const existingInScope = attachedCapabilities.filter((a) => a.scopeKey === scopeKey);
      let attachment = existingInScope.find(
        (a) => a.targetId === capId || a.targetSlug === capSlug
      );
      if (!attachment) {
        const targetNodePos =
          semanticLayoutState?.positionsById[targetNodeId] ||
          nodes.find((n) => n.id === targetNodeId)?.position ||
          { x: 320, y: 240 };
        attachment = createAttachedCapability(
          scopeKey,
          'capability',
          capId,
          capName,
          targetNodePos.x - 250,
          targetNodePos.y + existingInScope.length * 104,
          capSlug,
          suggestion.description
        );
        setAttachedCapabilities((prev) => {
          const next = [...prev, attachment!];
          saveAttachedCapabilities(next);
          return next;
        });
      }
      const createdEdge = createCustomEdge(
        scopeKey,
        attachment.id,
        targetNodeId,
        'out-cap:capabilities',
        'in-cap:capabilities',
        'semantic'
      );
      if (createdEdge) {
        setCustomEdges((prev) => {
          const next = appendUniqueCustomEdge(prev, createdEdge);
          if (next !== prev) saveCustomEdges(next);
          return next;
        });
      }
      setSemanticActionNotice(`Connected ${capName}`);
      window.setTimeout(() => setSemanticActionNotice(null), 2200);
    },
    [attachedCapabilities, nodes, scopeKey, semanticLayoutState]
  );

  const updateCustomDomainField = useCallback(
    (nodeId: string, patch: Partial<CustomDomainNodeItem>) => {
      setCustomDomainNodes((prev) => {
        const next = prev.map((n) => (n.id === nodeId ? { ...n, ...patch } : n));
        saveCustomDomainNodes(next);
        return next;
      });
      if (patch.inputType || patch.outputType) {
        setCustomEdges((prev) => {
          let changed = false;
          const next = prev.map((ce) => {
            if (patch.inputType && ce.target === nodeId && (ce.targetHandle || '').startsWith('in-typed:')) {
              changed = true;
              return { ...ce, targetHandle: `in-typed:${patch.inputType}`, targetType: patch.inputType };
            }
            if (patch.outputType && ce.source === nodeId && (ce.sourceHandle || '').startsWith('out-typed:')) {
              changed = true;
              return { ...ce, sourceHandle: `out-typed:${patch.outputType}`, sourceType: patch.outputType };
            }
            return ce;
          });
          if (changed) saveCustomEdges(next);
          return changed ? next : prev;
        });
      }
    },
    []
  );

  const updateBranchingNodeField = useCallback(
    (nodeId: string, patch: Partial<BranchingNodeItem>) => {
      setBranchingNodes((prev) => {
        const next = prev.map((b) => (b.id === nodeId ? { ...b, ...patch } : b));
        saveBranchingNodes(next);
        return next;
      });
    },
    []
  );

  const updateFieldBreakNode = useCallback(
    (nodeId: string, patch: Partial<FieldBreakNodeItem>) => {
      setFieldBreakNodes((prev) => {
        const next = prev.map((fb) => (fb.id === nodeId ? { ...fb, ...patch } : fb));
        saveFieldBreakNodes(next);
        return next;
      });
      if (patch.fields) {
        const fieldTypeMap = new Map(patch.fields.map((f) => [f.id, f.valueType]));
        setCustomEdges((prev) => {
          let changed = false;
          const next = prev.map((ce) => {
            if (ce.source === nodeId && ce.sourceHandle) {
              const parsed = parseTypedHandle(ce.sourceHandle);
              const meta = parseFieldHandleRole(parsed.role);
              if (meta) {
                const updatedType = fieldTypeMap.get(meta.fieldId);
                if (updatedType && updatedType !== parsed.dataType) {
                  changed = true;
                  return {
                    ...ce,
                    sourceHandle: `field-out.${meta.fieldId}:${updatedType}`,
                    sourceType: updatedType,
                  };
                }
              }
            }
            if (ce.target === nodeId && ce.targetHandle) {
              const parsed = parseTypedHandle(ce.targetHandle);
              const meta = parseFieldHandleRole(parsed.role);
              if (meta) {
                const updatedType = fieldTypeMap.get(meta.fieldId);
                if (updatedType && updatedType !== parsed.dataType) {
                  changed = true;
                  return {
                    ...ce,
                    targetHandle: `field-in.${meta.fieldId}:${updatedType}`,
                    targetType: updatedType,
                  };
                }
              }
            }
            return ce;
          });
          if (changed) saveCustomEdges(next);
          return changed ? next : prev;
        });
      }
    },
    []
  );

  const updateNodePortType = useCallback(
    (nodeId: string, portDirection: 'input' | 'output', nextType: PortDataType) => {
      setNodePortSchemas((prev) => {
        const currentOverride = prev[nodeId] || {};
        const nextMap: NodePortSchemasMap = {
          ...prev,
          [nodeId]: {
            ...currentOverride,
            [portDirection === 'input' ? 'inputType' : 'outputType']: nextType,
          },
        };
        saveNodePortSchemas(nextMap);
        return nextMap;
      });
      if (customDomainIds.has(nodeId)) {
        updateCustomDomainField(
          nodeId,
          portDirection === 'input' ? { inputType: nextType } : { outputType: nextType }
        );
      } else {
        setCustomEdges((prev) => {
          let changed = false;
          const next = prev.map((ce) => {
            if (
              portDirection === 'input' &&
              ce.target === nodeId &&
              (ce.targetHandle || '').startsWith('in-typed:')
            ) {
              changed = true;
              return { ...ce, targetHandle: `in-typed:${nextType}`, targetType: nextType };
            }
            if (
              portDirection === 'output' &&
              ce.source === nodeId &&
              (ce.sourceHandle || '').startsWith('out-typed:')
            ) {
              changed = true;
              return { ...ce, sourceHandle: `out-typed:${nextType}`, sourceType: nextType };
            }
            return ce;
          });
          if (changed) saveCustomEdges(next);
          return changed ? next : prev;
        });
      }
      setObjectVariables((prev) => {
        let changed = false;
        const next = prev.map((ov) => {
          if (ov.ownerId === nodeId && ov.portBinding === portDirection && ov.valueType !== nextType) {
            changed = true;
            return { ...ov, valueType: nextType };
          }
          return ov;
        });
        if (changed) saveObjectVariables(next);
        return changed ? next : prev;
      });
    },
    [customDomainIds, updateCustomDomainField]
  );

  const updateNodePortSchema = useCallback(
    (
      nodeId: string,
      portDirection: 'input' | 'output',
      baseFields: FieldPieceSpec[],
      currentPortType: PortDataType,
      updater: (prevFields: FieldPieceSpec[]) => FieldPieceSpec[]
    ): FieldPieceSpec[] => {
      const currentOverride = nodePortSchemas[nodeId] || {};
      const existingFields =
        portDirection === 'input'
          ? currentOverride.inputFields ?? baseFields
          : currentOverride.outputFields ?? baseFields;
      const updatedFields = updater(existingFields);
      const shouldPromoteToJson =
        updatedFields.length > 0 && (!currentPortType || currentPortType === 'any');
      const nextPortType: PortDataType | undefined = shouldPromoteToJson ? 'json' : undefined;

      setNodePortSchemas((prev) => {
        const override = prev[nodeId] || {};
        const nextEntry = {
          ...override,
          [portDirection === 'input' ? 'inputFields' : 'outputFields']: updatedFields,
          ...(nextPortType
            ? { [portDirection === 'input' ? 'inputType' : 'outputType']: nextPortType }
            : {}),
        };
        const nextMap: NodePortSchemasMap = {
          ...prev,
          [nodeId]: nextEntry,
        };
        saveNodePortSchemas(nextMap);
        return nextMap;
      });

      if (nextPortType && customDomainIds.has(nodeId)) {
        updateCustomDomainField(
          nodeId,
          portDirection === 'input' ? { inputType: nextPortType } : { outputType: nextPortType }
        );
      }

      const matchingVarIds = new Set<string>();
      for (const ov of objectVariables) {
        if (ov.ownerId === nodeId && ov.portBinding === portDirection) {
          matchingVarIds.add(ov.id);
        }
      }
      for (const scopeKind of ['vision', 'goal', 'task'] as const) {
        matchingVarIds.add(`port-def:${scopeKind}:${nodeId}:${portDirection}`);
      }

      setObjectVariables((prev) => {
        let changed = false;
        const next = prev.map((ov) => {
          if (ov.ownerId === nodeId && ov.portBinding === portDirection) {
            changed = true;
            return {
              ...ov,
              schemaFields: updatedFields,
              valueType: nextPortType ?? ov.valueType,
            };
          }
          return ov;
        });
        if (changed) saveObjectVariables(next);
        return changed ? next : prev;
      });

      const updatedFbIds = new Map<string, FieldPieceSpec[]>();
      setFieldBreakNodes((prev) => {
        let changed = false;
        const next = prev.map((fb) => {
          if (fb.sourceVariableId && matchingVarIds.has(fb.sourceVariableId)) {
            const synced = syncFieldBreakFieldsWithSchema(fb.fields, updatedFields);
            if (synced.length > 0) {
              changed = true;
              updatedFbIds.set(fb.id, synced);
              return { ...fb, fields: synced };
            }
          }
          return fb;
        });
        if (changed) saveFieldBreakNodes(next);
        return changed ? next : prev;
      });

      if (updatedFbIds.size > 0) {
        setCustomEdges((prev) => {
          let changed = false;
          const next = prev.map((ce) => {
            const srcFields = updatedFbIds.get(ce.source);
            if (srcFields && ce.sourceHandle) {
              const parsed = parseTypedHandle(ce.sourceHandle);
              const meta = parseFieldHandleRole(parsed.role);
              const found = meta ? srcFields.find((f) => f.id === meta.fieldId) : undefined;
              if (found && found.valueType !== parsed.dataType) {
                changed = true;
                return {
                  ...ce,
                  sourceHandle: `field-out.${found.id}:${found.valueType}`,
                  sourceType: found.valueType,
                };
              }
            }
            const tgtFields = updatedFbIds.get(ce.target);
            if (tgtFields && ce.targetHandle) {
              const parsed = parseTypedHandle(ce.targetHandle);
              const meta = parseFieldHandleRole(parsed.role);
              const found = meta ? tgtFields.find((f) => f.id === meta.fieldId) : undefined;
              if (found && found.valueType !== parsed.dataType) {
                changed = true;
                return {
                  ...ce,
                  targetHandle: `field-in.${found.id}:${found.valueType}`,
                  targetType: found.valueType,
                };
              }
            }
            return ce;
          });
          if (changed) saveCustomEdges(next);
          return changed ? next : prev;
        });
      }

      return updatedFields;
    },
    [customDomainIds, nodePortSchemas, objectVariables, updateCustomDomainField]
  );

  const enterVision = useCallback((visionId: string) => {
    setSelectedItem(null);
    setContextMenu(null);
    setNavScope({ level: 'vision', visionId });
  }, []);

  const enterGoal = useCallback((goalId: string) => {
    setSelectedItem(null);
    setContextMenu(null);
    setNavScope({ level: 'goal', goalId });
  }, []);

  const enterTask = useCallback((taskId: string) => {
    setSelectedItem(null);
    setContextMenu(null);
    setNavScope({ level: 'task', taskId });
  }, []);

  const enterSystem = useCallback((systemId: string) => {
    setSelectedItem(null);
    setContextMenu(null);
    setNavScope({ level: 'system', systemId });
  }, []);

  const enterSubsystem = useCallback(
    (subsystemId: string, systemId: string, trail?: string[]) => {
      setSelectedItem(null);
      setContextMenu(null);
      setNavScope({ level: 'subsystem', subsystemId, systemId, trail });
    },
    []
  );

  useEffect(() => {
    let active = true;
    fetch('/api/domain-space/atax-github-account')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data?.account) return;
        setAtaxGitHubAccount({
          configured: Boolean(data.account.configured && data.account.alias && data.account.owner),
          alias: data.account.alias ?? null,
          owner: data.account.owner ?? null,
          skillsOnlyRepo: data.account.skillsOnlyRepo || 'atax-skills-capabilities',
          capabilitiesRepo: data.account.capabilitiesRepo || 'atax-capabilities',
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const handleSaveTaskAsCapabilityWorkflow = useCallback(
    async (taskData: TaskGraphNodeData) => {
      setSavingTaskWorkflow(true);
      setTaskWorkflowNotice(null);
      try {
        const res = await fetch('/api/domain-space/tasks/save-as-workflow', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskId: taskData.id,
            goalId: taskData.goalId || undefined,
            name: taskData.title,
            description: taskData.description || undefined,
            domainTags: taskData.domainTags || [],
            task: {
              id: taskData.id,
              title: taskData.title,
              description: taskData.description,
              parentId: taskData.goalId || null,
              domainKind: 'task',
              inputType: taskData.inputType || 'string',
              outputType: taskData.outputType || 'string',
              inputFields: taskData.inputFields || [],
              outputFields: taskData.outputFields || [],
              domainTags: taskData.domainTags || [],
            },
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || 'Unable to save Task as Capability Workflow.');
        }
        const wfName = data?.workflow?.name || taskData.title;
        const capsCount = data?.copiedCounts?.capabilityNodes ?? 0;
        const stepsCount = data?.copiedCounts?.taskSteps ?? 0;
        setTaskWorkflowNotice(
          `Saved "${wfName}" as Capability Workflow (${capsCount} capabilities, ${stepsCount} steps).`
        );
      } catch (err) {
        setTaskWorkflowNotice(
          err instanceof Error ? err.message : 'Unable to save Task as Capability Workflow.'
        );
      } finally {
        setSavingTaskWorkflow(false);
      }
    },
    []
  );

  const handleConfirmConvertVisionToSystem = useCallback(async () => {
    if (!convertVisionDialog) return;
    const isAtaxAccountMode = convertVisionDialog.storageMode === 'atax_account';
    const trimmedRepo = convertVisionDialog.repository.trim();
    if (!isAtaxAccountMode && !trimmedRepo) {
      setConvertVisionDialog((prev) =>
        prev ? { ...prev, error: 'A base repository (e.g. owner/repo) is required for an external app.' } : null
      );
      return;
    }
    if (isAtaxAccountMode && !ataxGitHubAccount.configured) {
      setConvertVisionDialog((prev) =>
        prev
          ? {
              ...prev,
              error: 'No ATAX Storage GitHub Account is configured yet. Designate your dedicated GitHub account in Settings first.',
            }
          : null
      );
      return;
    }

    try {
      setConvertVisionDialog((prev) => (prev ? { ...prev, submitting: true, error: null } : null));
      const vision = convertVisionDialog.vision;
      const customVisionNode = customDomainNodes.find((n) => n.id === vision.id && n.domainKind === 'vision');
      const sourceScopeKey = customVisionNode?.scopeKey || scopeKey || 'visions:root';

      // Merge both Supabase-backed and custom-created Goals & Tasks so nothing is missed
      const goalById = new Map<string, any>();
      for (const g of substrateData?.goals || []) goalById.set(g.id, g);
      for (const n of customDomainNodes) {
        if (n.domainKind === 'goal' && !goalById.has(n.id)) {
          goalById.set(n.id, { ...n, visionId: n.parentId });
        }
      }
      const taskById = new Map<string, any>();
      for (const t of substrateData?.tasks || []) taskById.set(t.id, t);
      for (const n of customDomainNodes) {
        if (n.domainKind === 'task' && !taskById.has(n.id)) {
          taskById.set(n.id, { ...n, goalId: n.parentId });
        }
      }
      const mergedGoals = Array.from(goalById.values());
      const mergedTasks = Array.from(taskById.values());

      let result: any;
      if (isAtaxAccountMode) {
        const res = await fetch('/api/domain-space/visions/convert-to-system', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            visionId: vision.id,
            vision: { ...vision, scopeKey: sourceScopeKey },
            goals: mergedGoals,
            tasks: mergedTasks,
            sourceScopeKey,
            targetScopeKey: sourceScopeKey,
            autoCreateInAtaxAccount: true,
            syncToCapabilityLedger: true,
            linkedRepo: {
              branch: convertVisionDialog.branch.trim() || 'main',
              topology: convertVisionDialog.topology,
              path: convertVisionDialog.path.trim() || undefined,
            },
            subsystemRepoOverrides:
              convertVisionDialog.topology === 'polyrepo'
                ? convertVisionDialog.subsystemRepoOverrides
                : {},
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || 'Unable to convert Vision into ATAX-managed System.');
        }
        result = data;
      } else {
        result = convertVisionHierarchyToSystem({
          vision: { ...vision, scopeKey: sourceScopeKey },
          goals: mergedGoals,
          tasks: mergedTasks,
          attachedCapabilities,
          customEdges,
          capabilitiesCatalog: capabilities,
          sourceScopeKey,
          targetScopeKey: sourceScopeKey,
          linkedRepo: {
            repository: trimmedRepo,
            branch: convertVisionDialog.branch.trim() || 'main',
            topology: convertVisionDialog.topology,
            path: convertVisionDialog.path.trim() || undefined,
          },
          subsystemRepoOverrides:
            convertVisionDialog.topology === 'polyrepo'
              ? convertVisionDialog.subsystemRepoOverrides
              : {},
        });
      }

      const convertedIds = new Set(Object.keys(result.idMap || {}));
      const removedEdgeIds = new Set(result.removedEdgeIds || []);
      const removedAttachedIds = new Set(result.removedAttachedCapabilityIds || []);

      setCustomDomainNodes((prev) => {
        const next = [
          ...prev.filter(
            (n) => !convertedIds.has(n.id) && n.convertedFromVisionId !== vision.id
          ),
          ...result.allNodes,
        ];
        saveCustomDomainNodes(next);
        return next;
      });
      setCustomEdges((prev) => {
        const next = [
          ...prev.filter((e) => !removedEdgeIds.has(e.id)),
          ...result.remappedEdges,
        ];
        saveCustomEdges(next);
        return next;
      });
      setAttachedCapabilities((prev) => {
        const next = prev.filter((ac) => !removedAttachedIds.has(ac.id));
        saveAttachedCapabilities(next);
        return next;
      });

      if (!isAtaxAccountMode) {
        syncVisualStateToServer();
      }
      setConvertVisionDialog(null);
      setNavScope({ level: 'root' });
      setSelectedItem({ kind: 'system', data: result.systemNode });
    } catch (err) {
      setConvertVisionDialog((prev) =>
        prev
          ? {
              ...prev,
              submitting: false,
              error: err instanceof Error ? err.message : 'Unable to convert Vision into System.',
            }
          : null
      );
    }
  }, [
    ataxGitHubAccount,
    attachedCapabilities,
    capabilities,
    convertVisionDialog,
    customDomainNodes,
    customEdges,
    scopeKey,
    substrateData,
  ]);

  const selectNodeById = useCallback(
    (nodeId: string, nodeType?: string) => {
      if (
        nodeType === 'groupBoxNode' ||
        nodeType === 'scriptNode' ||
        nodeType === 'taskChecklistNode'
      ) {
        return;
      }
      const noteHit = stickyNotes.find((sn) => sn.id === nodeId);
      if (noteHit || nodeType === 'stickyNoteNode') {
        if (noteHit) {
          setSelectedItem({ kind: 'sticky_note', data: noteHit });
        }
        return;
      }
      if (navScope.level === 'task' && nodeId === getTaskChecklistNodeId(navScope.taskId)) {
        const target =
          focusedTaskForInternals ||
          substrateData?.tasks.find((x) => x.id === (navScope.level === 'task' ? navScope.taskId : ''));
        if (target) {
          setSelectedItem({ kind: 'task', data: target, isCustom: customDomainIds.has(target.id) });
        }
        return;
      }
      const branching = branchingNodes.find((b) => b.id === nodeId);
      if (branching) {
        setSelectedItem({ kind: 'branching', data: branching });
        return;
      }
      const objVar =
        objectVariables.find((v) => v.id === nodeId) ||
        taskInternalProjection?.objectVariables.find((v) => v.id === nodeId);
      if (objVar) {
        setSelectedItem({ kind: 'object_variable', data: objVar });
        return;
      }
      const fieldBreak = fieldBreakNodes.find((f) => f.id === nodeId);
      if (fieldBreak) {
        setSelectedItem({ kind: 'field_break', data: fieldBreak });
        return;
      }
      const evalNode =
        evalNodes.find((e) => e.id === nodeId) ||
        taskInternalProjection?.evalNodes.find((e) => e.id === nodeId);
      if (evalNode) {
        setSelectedItem({ kind: 'eval_node', data: evalNode });
        return;
      }
      const sysDomain = customDomainNodes.find(
        (n) => n.id === nodeId && (n.domainKind === 'system' || n.domainKind === 'subsystem')
      );
      if (sysDomain) {
        setSelectedItem({
          kind: sysDomain.domainKind === 'system' ? 'system' : 'subsystem',
          data: sysDomain,
        });
        return;
      }
      if (!substrateData) return;
      const v = substrateData.visions.find((x) => x.id === nodeId);
      if (v) {
        setSelectedItem({ kind: 'vision', data: v, isCustom: customDomainIds.has(v.id) });
        return;
      }
      const g = substrateData.goals.find((x) => x.id === nodeId);
      if (g) {
        setSelectedItem({ kind: 'goal', data: g, isCustom: customDomainIds.has(g.id) });
        return;
      }
      const t = substrateData.tasks.find((x) => x.id === nodeId);
      if (t) {
        setSelectedItem({ kind: 'task', data: t, isCustom: customDomainIds.has(t.id) });
      }
    },
    [
      navScope,
      stickyNotes,
      focusedTaskForInternals,
      branchingNodes,
      objectVariables,
      fieldBreakNodes,
      evalNodes,
      taskInternalProjection,
      customDomainNodes,
      substrateData,
      customDomainIds,
    ]
  );

  const handleJumpToSemantic2D = useCallback(
    (target: { x: number; y: number; nodeId?: string }) => {
      setSemanticSearchOpen(false);
      if (target.nodeId) {
        const existingNode = nodes.find((n) => n.id === target.nodeId);
        if (existingNode) {
          const w = Number(existingNode.width ?? existingNode.style?.width ?? VISION_NODE_SIZE.width);
          const h = Number(existingNode.height ?? existingNode.style?.height ?? VISION_NODE_SIZE.height);
          setCenter(existingNode.position.x + w / 2, existingNode.position.y + h / 2, {
            zoom: 0.92,
            duration: 320,
          });
          selectNodeById(target.nodeId);
          return;
        }
      }
      setCenter(target.x + VISION_NODE_SIZE.width / 2, target.y + VISION_NODE_SIZE.height / 2, {
        zoom: 0.88,
        duration: 320,
      });
    },
    [nodes, setCenter, selectNodeById]
  );

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      setContextMenu(null);
      if (pendingNodeClickTimerRef.current !== null) {
        window.clearTimeout(pendingNodeClickTimerRef.current);
        pendingNodeClickTimerRef.current = null;
      }
      if (
        node.type === 'visionNode' ||
        node.type === 'goalNode' ||
        node.type === 'taskNode' ||
        node.type === 'systemNode' ||
        node.type === 'subsystemNode'
      ) {
        pendingNodeClickTimerRef.current = window.setTimeout(() => {
          pendingNodeClickTimerRef.current = null;
          selectNodeById(node.id, node.type);
        }, 160);
        return;
      }
      selectNodeById(node.id, node.type);
    },
    [selectNodeById]
  );

  const handleNodeDoubleClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      if (pendingNodeClickTimerRef.current !== null) {
        window.clearTimeout(pendingNodeClickTimerRef.current);
        pendingNodeClickTimerRef.current = null;
      }
      if (
        node.type === 'stickyNoteNode' ||
        node.type === 'groupBoxNode' ||
        node.type === 'taskChecklistNode' ||
        node.type === 'scriptNode'
      ) {
        return;
      }
      if (node.type === 'visionNode') {
        enterVision(node.id);
      } else if (node.type === 'goalNode') {
        enterGoal(node.id);
      } else if (node.type === 'taskNode') {
        enterTask(node.id);
      } else if (node.type === 'systemNode') {
        enterSystem(node.id);
      } else if (node.type === 'subsystemNode') {
        const sub = customDomainNodes.find((n) => n.id === node.id);
        let rootSystemId =
          navScope.level === 'system'
            ? navScope.systemId
            : navScope.level === 'subsystem'
              ? navScope.systemId
              : '';
        if (!rootSystemId && sub) {
          let cursor: CustomDomainNodeItem | undefined = sub;
          let guard = 0;
          while (cursor?.parentId && guard < 12) {
            const parent = customDomainNodes.find((n) => n.id === cursor?.parentId);
            if (!parent) break;
            if (parent.domainKind === 'system') {
              rootSystemId = parent.id;
              break;
            }
            cursor = parent;
            guard += 1;
          }
        }
        const nextTrail =
          navScope.level === 'subsystem'
            ? [...(navScope.trail || []), navScope.subsystemId]
            : [];
        enterSubsystem(node.id, rootSystemId || sub?.parentId || node.id, nextTrail);
      }
    },
    [customDomainNodes, enterGoal, enterSubsystem, enterSystem, enterTask, enterVision, navScope]
  );

  const handleEdgeClick = useCallback(
    (_: React.MouseEvent, edge: Edge) => {
      setContextMenu(null);
      const found = customEdges.find((ce) => ce.id === edge.id);
      if (found) {
        setSelectedItem({ kind: 'edge', data: found });
      }
    },
    [customEdges]
  );

  // Keep selected item live in sync with edits
  const activeSelectedItem = useMemo((): SelectedGraphItem | null => {
    if (!selectedItem) return null;
    if (selectedItem.kind === 'sticky_note') {
      const latest = stickyNotes.find((n) => n.id === selectedItem.data.id);
      return latest ? { kind: 'sticky_note', data: latest } : null;
    }
    if (selectedItem.kind === 'branching') {
      const latest = branchingNodes.find((b) => b.id === selectedItem.data.id);
      return latest ? { kind: 'branching', data: latest } : null;
    }
    if (selectedItem.kind === 'object_variable') {
      const latest =
        objectVariables.find((v) => v.id === selectedItem.data.id) ||
        taskInternalProjection?.objectVariables.find((v) => v.id === selectedItem.data.id);
      return latest ? { kind: 'object_variable', data: latest } : null;
    }
    if (selectedItem.kind === 'field_break') {
      const latest = fieldBreakNodes.find((f) => f.id === selectedItem.data.id);
      return latest ? { kind: 'field_break', data: latest } : null;
    }
    if (selectedItem.kind === 'eval_node') {
      const latest =
        evalNodes.find((e) => e.id === selectedItem.data.id) ||
        taskInternalProjection?.evalNodes.find((e) => e.id === selectedItem.data.id);
      return latest ? { kind: 'eval_node', data: latest } : null;
    }
    if (selectedItem.kind === 'edge') {
      const latest = customEdges.find((e) => e.id === selectedItem.data.id);
      return latest ? { kind: 'edge', data: latest } : null;
    }
    if (selectedItem.kind === 'system' || selectedItem.kind === 'subsystem') {
      const latest = customDomainNodes.find((n) => n.id === selectedItem.data.id);
      if (!latest) return null;
      const override = nodePortSchemas[latest.id];
      return {
        kind: selectedItem.kind,
        data: {
          ...latest,
          inputType: override?.inputType ?? latest.inputType ?? 'string',
          outputType: override?.outputType ?? latest.outputType ?? 'string',
          inputFields: override?.inputFields ?? latest.inputFields ?? [],
          outputFields: override?.outputFields ?? latest.outputFields ?? [],
        },
      };
    }
    if (!substrateData) return selectedItem;
    if (selectedItem.kind === 'vision') {
      const latest = substrateData.visions.find((v) => v.id === selectedItem.data.id);
      return latest ? { kind: 'vision', data: latest, isCustom: selectedItem.isCustom } : null;
    }
    if (selectedItem.kind === 'goal') {
      const latest = substrateData.goals.find((g) => g.id === selectedItem.data.id);
      return latest ? { kind: 'goal', data: latest, isCustom: selectedItem.isCustom } : null;
    }
    const latest =
      (focusedTaskForInternals?.id === selectedItem.data.id ? focusedTaskForInternals : null) ||
      substrateData.tasks.find((t) => t.id === selectedItem.data.id);
    return latest ? { kind: 'task', data: latest, isCustom: selectedItem.isCustom } : null;
  }, [
    selectedItem,
    stickyNotes,
    branchingNodes,
    objectVariables,
    fieldBreakNodes,
    evalNodes,
    taskInternalProjection,
    customDomainNodes,
    nodePortSchemas,
    customEdges,
    substrateData,
    focusedTaskForInternals,
  ]);

  // 4-level hierarchy breadcrumbs
  const scopedTask = useMemo(() => {
    if (!substrateData) return null;
    if (navScope.level === 'task') {
      return substrateData.tasks.find((t) => t.id === navScope.taskId) || null;
    }
    if (navScope.level === 'goal' && activeSelectedItem?.kind === 'task') {
      return activeSelectedItem.data;
    }
    return null;
  }, [navScope, activeSelectedItem, substrateData]);

  const scopedGoal = useMemo(() => {
    if (!substrateData) return null;
    if (navScope.level === 'goal') {
      return substrateData.goals.find((g) => g.id === navScope.goalId) || null;
    }
    if (navScope.level === 'task' && scopedTask?.goalId) {
      return substrateData.goals.find((g) => g.id === scopedTask.goalId) || null;
    }
    return null;
  }, [navScope, scopedTask, substrateData]);

  const scopedVision = useMemo(() => {
    if (!substrateData) return null;
    if (navScope.level === 'vision') {
      return substrateData.visions.find((v) => v.id === navScope.visionId) || null;
    }
    if (scopedGoal?.visionId) {
      return substrateData.visions.find((v) => v.id === scopedGoal.visionId) || null;
    }
    return null;
  }, [navScope, scopedGoal, substrateData]);

  const scopedSystem = useMemo(() => {
    if (navScope.level === 'system') {
      return customDomainNodes.find((n) => n.id === navScope.systemId && n.domainKind === 'system') || null;
    }
    if (navScope.level === 'subsystem') {
      return customDomainNodes.find((n) => n.id === navScope.systemId && n.domainKind === 'system') || null;
    }
    return null;
  }, [navScope, customDomainNodes]);

  const scopedSubsystem = useMemo(() => {
    if (navScope.level === 'subsystem') {
      return customDomainNodes.find((n) => n.id === navScope.subsystemId && n.domainKind === 'subsystem') || null;
    }
    return null;
  }, [navScope, customDomainNodes]);

  const parentPortVars = useMemo(() => {
    if (navScope.level === 'system' || navScope.level === 'subsystem') {
      return [];
    }
    const parentNode =
      navScope.level === 'vision'
        ? scopedVision
        : navScope.level === 'goal'
          ? scopedGoal
          : navScope.level === 'task'
            ? scopedTask
            : null;
    return buildParentPortVariables({
      navLevel: navScope.level,
      parentNode,
      existingVariables: objectVariables,
    });
  }, [navScope.level, objectVariables, scopedGoal, scopedTask, scopedVision]);

  const availableScopedVars = useMemo(() => {
    if (navScope.level === 'root') return [];
    const availableKeys = [scopeKey];
    if (navScope.level === 'goal' && scopedGoal?.visionId) {
      availableKeys.push(`visions:vision:${scopedGoal.visionId}`);
    } else if (navScope.level === 'task') {
      if (scopedTask?.goalId) {
        availableKeys.push(`visions:goal:${scopedTask.goalId}`);
      }
      if (scopedGoal?.visionId) {
        availableKeys.push(`visions:vision:${scopedGoal.visionId}`);
      }
    }
    return getVariableDefinitionsForScopes(objectVariables, availableKeys);
  }, [navScope, objectVariables, scopeKey, scopedGoal?.visionId, scopedTask?.goalId]);

  const allAvailableSpawnVars = useMemo(
    () => [...parentPortVars, ...availableScopedVars],
    [parentPortVars, availableScopedVars]
  );

  const handleConnectStart: OnConnectStart = useCallback(
    (_, params) => {
      if (!params.nodeId) {
        connectOriginRef.current = null;
        return;
      }
      const node = nodes.find((n) => n.id === params.nodeId);
      connectOriginRef.current = {
        graphKind: 'visions',
        nodeId: params.nodeId,
        nodeType: node?.type || 'node',
        handleId: params.handleId ?? null,
        handleType: params.handleType === 'target' ? 'target' : 'source',
      };
    },
    [nodes]
  );

  const handleConnectEnd: OnConnectEnd = useCallback(
    (event) => {
      const origin = connectOriginRef.current;
      connectOriginRef.current = null;
      if (!origin) return;

      const targetEl = event.target as HTMLElement | null;
      if (targetEl && targetEl.closest('.react-flow__handle')) {
        return;
      }

      const mouseEvent = event as MouseEvent;
      const touchEvent = event as TouchEvent;
      const clientX =
        typeof mouseEvent.clientX === 'number'
          ? mouseEvent.clientX
          : touchEvent.changedTouches?.[0]?.clientX ?? 420;
      const clientY =
        typeof mouseEvent.clientY === 'number'
          ? mouseEvent.clientY
          : touchEvent.changedTouches?.[0]?.clientY ?? 300;
      const flowPos = screenToFlowPosition({ x: clientX, y: clientY });
      const options = getCompatibleSpawnOptions({
        origin,
        navLevel:
          navScope.level === 'system' || navScope.level === 'subsystem'
            ? 'root'
            : navScope.level,
        availableVariables: allAvailableSpawnVars,
        allVariables: objectVariables,
        capabilities,
        workflows,
      });
      if (options.length === 0) return;

      setContextMenu({
        kind: 'handle_spawn',
        clientX,
        clientY,
        flowX: Math.round(flowPos.x),
        flowY: Math.round(flowPos.y),
        origin,
        options,
      });
    },
    [allAvailableSpawnVars, capabilities, navScope.level, objectVariables, screenToFlowPosition, workflows]
  );

  const commitFieldBreakDialog = useCallback(() => {
    if (!fieldBreakDialog) return;
    const selectedFields = fieldBreakDialog.availableFields.filter((f) =>
      fieldBreakDialog.selectedFieldIds.includes(f.id)
    );
    if (selectedFields.length === 0) return;

    const size = getFieldBreakNodeSize(selectedFields.length);
    const created = createFieldBreakNode(
      scopeKey,
      fieldBreakDialog.direction,
      fieldBreakDialog.title,
      fieldBreakDialog.parentType,
      selectedFields,
      fieldBreakDialog.flowX - FIELD_BREAK_NODE_WIDTH * 0.5,
      fieldBreakDialog.flowY - size.height * 0.5,
      fieldBreakDialog.sourceVariableId
    );
    setFieldBreakNodes((prev) => {
      const next = [...prev, created];
      saveFieldBreakNodes(next);
      return next;
    });

    const edgeParams = buildSpawnEdgeParams(
      fieldBreakDialog.origin,
      created.id,
      fieldBreakDialog.option
    );
    const edge = createCustomEdge(
      scopeKey,
      edgeParams.source,
      edgeParams.target,
      edgeParams.sourceHandle,
      edgeParams.targetHandle,
      edgeParams.label,
      edgeParams.sourceType,
      edgeParams.targetType
    );
    if (edge) {
      setCustomEdges((prev) => {
        const next = appendUniqueCustomEdge(prev, edge);
        saveCustomEdges(next);
        return next;
      });
    }
    setFieldBreakDialog(null);
  }, [fieldBreakDialog, scopeKey]);

  const handleSelectSpawnOption = useCallback(
    (
      origin: HandleDragOrigin,
      option: CompatibleSpawnOption,
      flowX: number,
      flowY: number
    ) => {
      if (
        option.actionType === 'break_var_output' ||
        option.actionType === 'break_var_input'
      ) {
        const resolved = resolveLiveSchemaFieldsForVariable({
          nodeId: origin.nodeId,
          allVariables: objectVariables,
          availableVariables: allAvailableSpawnVars,
        });
        const sourceVar = resolved.originVar;
        const direction: FieldBreakDirection =
          option.actionType === 'break_var_output' ? 'break_output' : 'break_input';
        const parentType: PortDataType =
          option.parentType || resolved.valueType || sourceVar?.valueType || 'json';

        const isConfigOption = option.id.includes('-config-');
        if (option.presetFields && option.presetFields.length > 0 && !isConfigOption) {
          const fields = option.presetFields;
          const size = getFieldBreakNodeSize(fields.length);
          const title =
            direction === 'break_output'
              ? fields.length === 1
                ? `Extract ${fields[0].name}`
                : `Break ${sourceVar?.name || 'Input'}`
              : fields.length === 1
                ? `Assemble ${fields[0].name}`
                : `Assemble ${sourceVar?.name || 'Output'}`;

          const created = createFieldBreakNode(
            scopeKey,
            direction,
            title,
            parentType,
            fields,
            flowX - FIELD_BREAK_NODE_WIDTH * 0.5,
            flowY - size.height * 0.5,
            sourceVar?.id || origin.nodeId
          );
          setFieldBreakNodes((prev) => {
            const next = [...prev, created];
            saveFieldBreakNodes(next);
            return next;
          });

          const edgeParams = buildSpawnEdgeParams(origin, created.id, option);
          const edge = createCustomEdge(
            scopeKey,
            edgeParams.source,
            edgeParams.target,
            edgeParams.sourceHandle,
            edgeParams.targetHandle,
            edgeParams.label,
            edgeParams.sourceType,
            edgeParams.targetType
          );
          if (edge) {
            setCustomEdges((prev) => {
              const next = appendUniqueCustomEdge(prev, edge);
              saveCustomEdges(next);
              return next;
            });
          }
          return;
        }

        const definedFields =
          option.presetFields && option.presetFields.length > 0
            ? option.presetFields
            : resolved.schemaFields;

        const portBinding = resolved.liveDef?.portBinding || sourceVar?.portBinding;
        const ownerId = resolved.liveDef?.ownerId || sourceVar?.ownerId;
        const ownerScope = resolved.liveDef?.ownerScope || sourceVar?.ownerScope;
        let ownerTitle = sourceVar?.name || 'Node';
        if (ownerId && substrateData) {
          if (ownerScope === 'vision') {
            ownerTitle = substrateData.visions.find((v) => v.id === ownerId)?.title || ownerTitle;
          } else if (ownerScope === 'goal') {
            ownerTitle = substrateData.goals.find((g) => g.id === ownerId)?.title || ownerTitle;
          } else if (ownerScope === 'task') {
            ownerTitle = substrateData.tasks.find((t) => t.id === ownerId)?.title || ownerTitle;
          }
        }

        setFieldBreakDialog({
          direction,
          title:
            direction === 'break_output'
              ? `Break ${sourceVar?.name || 'Getter'}`
              : `Assemble ${sourceVar?.name || 'Setter'}`,
          parentType,
          sourceVariableId: sourceVar?.id || origin.nodeId,
          sourceOwner:
            ownerId && (portBinding === 'input' || portBinding === 'output')
              ? {
                  nodeId: ownerId,
                  nodeTitle: ownerTitle,
                  portDirection: portBinding,
                }
              : null,
          flowX,
          flowY,
          availableFields: definedFields,
          selectedFieldIds: definedFields.map((f) => f.id),
          origin,
          option,
        });
        return;
      }

      if (
        option.actionType === 'spawn_vision' ||
        option.actionType === 'spawn_goal' ||
        option.actionType === 'spawn_agent_task' ||
        option.actionType === 'spawn_human_task'
      ) {
        const domainKind =
          option.actionType === 'spawn_vision'
            ? 'vision'
            : option.actionType === 'spawn_goal'
              ? 'goal'
              : 'task';
        const actorType: TaskExecutionActorType | undefined =
          option.actionType === 'spawn_human_task'
            ? 'human'
            : option.actionType === 'spawn_agent_task'
              ? 'agent'
              : undefined;
        openDomainCreateDialog(domainKind, flowX, flowY, {
          actorType,
          inputType: option.suggestedInputType || 'any',
          outputType: option.suggestedOutputType || 'any',
          connectFrom: { origin, option },
        });
        return;
      }

      let spawnedId = '';
      if (option.actionType === 'spawn_branching' && option.branchKind) {
        spawnedId = handleAddBranchingNodeAt(option.branchKind, flowX, flowY);
      } else if (option.actionType === 'spawn_sticky') {
        spawnedId = handleAddStickyNoteAt(flowX, flowY);
      } else if (option.actionType === 'spawn_eval') {
        spawnedId = handleAddEvalNodeAt(flowX, flowY, option.variableType || 'string');
      } else if (option.actionType === 'spawn_script') {
        spawnedId = handleAddScriptNodeAt(flowX, flowY);
      } else if (option.actionType === 'spawn_attached_capability') {
        const created = createAttachedCapability(
          scopeKey,
          'capability',
          option.capabilityId || option.capabilitySlug || 'capability',
          option.label,
          flowX - ATTACHED_CAPABILITY_NODE_SIZE.width * 0.5,
          flowY - ATTACHED_CAPABILITY_NODE_SIZE.height * 0.5,
          option.capabilitySlug,
          option.subtitle
        );
        setAttachedCapabilities((prev) => {
          const next = [...prev, created];
          saveAttachedCapabilities(next);
          return next;
        });
        spawnedId = created.id;
      } else if (option.actionType === 'spawn_attached_workflow') {
        const created = createAttachedCapability(
          scopeKey,
          'workflow',
          option.targetWorkflowId || 'workflow',
          option.label,
          flowX - ATTACHED_CAPABILITY_NODE_SIZE.width * 0.5,
          flowY - ATTACHED_CAPABILITY_NODE_SIZE.height * 0.5,
          undefined,
          option.subtitle
        );
        setAttachedCapabilities((prev) => {
          const next = [...prev, created];
          saveAttachedCapabilities(next);
          return next;
        });
        spawnedId = created.id;
      } else if (
        (option.actionType === 'spawn_var_get' || option.actionType === 'spawn_var_set') &&
        option.variableId
      ) {
        const def = allAvailableSpawnVars.find((v) => v.id === option.variableId);
        if (def) {
          spawnedId = handleSpawnScopedVariableAt(
            def,
            option.actionType === 'spawn_var_get' ? 'get' : 'set',
            flowX,
            flowY
          );
        }
      }

      if (!spawnedId) return;
      const edgeParams = buildSpawnEdgeParams(origin, spawnedId, option);
      const created = createCustomEdge(
        scopeKey,
        edgeParams.source,
        edgeParams.target,
        edgeParams.sourceHandle,
        edgeParams.targetHandle,
        edgeParams.label,
        edgeParams.sourceType,
        edgeParams.targetType
      );
      if (created) {
        setCustomEdges((prev) => {
          const next = appendUniqueCustomEdge(prev, created);
          saveCustomEdges(next);
          return next;
        });
      }
    },
    [
      allAvailableSpawnVars,
      handleAddBranchingNodeAt,
      handleAddEvalNodeAt,
      handleAddScriptNodeAt,
      handleAddStickyNoteAt,
      handleSpawnScopedVariableAt,
      objectVariables,
      openDomainCreateDialog,
      scopeKey,
      substrateData,
    ]
  );

  const breadcrumbs = useMemo(() => {
    const crumbs: Array<{
      id: string;
      label: string;
      icon?: React.ComponentType<{ className?: string }>;
      onClick?: () => void;
    }> = [
      {
        id: 'root',
        label: 'Visions',
        icon: Target,
        onClick: () => {
          setSelectedItem(null);
          setContextMenu(null);
          setNavScope({ level: 'root' });
        },
      },
    ];

    if (scopedVision) {
      crumbs.push({
        id: scopedVision.id,
        label: scopedVision.title,
        icon: Compass,
        onClick: () => {
          setSelectedItem(null);
          setContextMenu(null);
          setNavScope({ level: 'vision', visionId: scopedVision.id });
        },
      });
    }

    if (scopedGoal) {
      crumbs.push({
        id: scopedGoal.id,
        label: scopedGoal.title,
        icon: Flag,
        onClick: () => {
          setSelectedItem(null);
          setContextMenu(null);
          setNavScope({ level: 'goal', goalId: scopedGoal.id });
        },
      });
    }

    if (scopedTask) {
      crumbs.push({
        id: scopedTask.id,
        label: scopedTask.title,
        icon: scopedTask.executionActorType === 'human' ? UserCheck : Bot,
      });
    }

    if (scopedSystem) {
      crumbs.push({
        id: scopedSystem.id,
        label: scopedSystem.title,
        icon: Cpu,
        onClick: () => {
          setSelectedItem(null);
          setContextMenu(null);
          setNavScope({ level: 'system', systemId: scopedSystem.id });
        },
      });
    }

    if (navScope.level === 'subsystem' && Array.isArray(navScope.trail)) {
      navScope.trail.forEach((trailSubId, idx) => {
        const trailNode = customDomainNodes.find((n) => n.id === trailSubId);
        if (!trailNode) return;
        const prefixTrail = navScope.trail!.slice(0, idx);
        crumbs.push({
          id: trailNode.id,
          label: trailNode.title,
          icon: Box,
          onClick: () => {
            setSelectedItem(null);
            setContextMenu(null);
            setNavScope({
              level: 'subsystem',
              subsystemId: trailNode.id,
              systemId: navScope.systemId,
              trail: prefixTrail,
            });
          },
        });
      });
    }

    if (scopedSubsystem) {
      crumbs.push({
        id: scopedSubsystem.id,
        label: scopedSubsystem.title,
        icon: Box,
      });
    }

    return crumbs;
  }, [customDomainNodes, navScope, scopedVision, scopedGoal, scopedTask, scopedSystem, scopedSubsystem]);

  const handleBack = useCallback(() => {
    setSelectedItem(null);
    setContextMenu(null);
    if (navScope.level === 'subsystem') {
      const trail = navScope.trail || [];
      if (trail.length > 0) {
        const prevSubId = trail[trail.length - 1];
        setNavScope({
          level: 'subsystem',
          subsystemId: prevSubId,
          systemId: navScope.systemId,
          trail: trail.slice(0, -1),
        });
      } else if (navScope.systemId) {
        setNavScope({ level: 'system', systemId: navScope.systemId });
      } else {
        setNavScope({ level: 'root' });
      }
      return;
    }
    if (navScope.level === 'system') {
      setNavScope({ level: 'root' });
      return;
    }
    if (navScope.level === 'task') {
      if (scopedGoal) {
        setNavScope({ level: 'goal', goalId: scopedGoal.id });
      } else if (scopedVision) {
        setNavScope({ level: 'vision', visionId: scopedVision.id });
      } else {
        setNavScope({ level: 'root' });
      }
    } else if (navScope.level === 'goal') {
      if (scopedVision) {
        setNavScope({ level: 'vision', visionId: scopedVision.id });
      } else {
        setNavScope({ level: 'root' });
      }
    } else if (navScope.level === 'vision') {
      setNavScope({ level: 'root' });
    }
  }, [navScope, scopedGoal, scopedVision]);

  const handleInspectCurrentScope = useCallback(() => {
    if (navScope.level === 'subsystem' && scopedSubsystem) {
      setSelectedItem({ kind: 'subsystem', data: scopedSubsystem });
    } else if (navScope.level === 'system' && scopedSystem) {
      setSelectedItem({ kind: 'system', data: scopedSystem });
    } else if (navScope.level === 'task' && scopedTask) {
      setSelectedItem({
        kind: 'task',
        data: scopedTask,
        isCustom: customDomainIds.has(scopedTask.id),
      });
    } else if (navScope.level === 'goal' && scopedGoal) {
      setSelectedItem({
        kind: 'goal',
        data: scopedGoal,
        isCustom: customDomainIds.has(scopedGoal.id),
      });
    } else if (navScope.level === 'vision' && scopedVision) {
      setSelectedItem({
        kind: 'vision',
        data: scopedVision,
        isCustom: customDomainIds.has(scopedVision.id),
      });
    }
  }, [navScope.level, scopedSubsystem, scopedSystem, scopedTask, scopedGoal, scopedVision, customDomainIds]);

  const nestedParentTags = useMemo(() => {
    if (!substrateData) return [];
    if (navScope.level === 'vision') {
      const parentVision = substrateData.visions.find((v) => v.id === navScope.visionId);
      return parentVision ? resolveVisionTagEntries(parentVision).map((t) => t.slug) : [];
    }
    if (navScope.level === 'goal') {
      const parentGoal = substrateData.goals.find((g) => g.id === navScope.goalId);
      const parentVision = parentGoal?.visionId
        ? substrateData.visions.find((v) => v.id === parentGoal.visionId)
        : undefined;
      return Array.from(
        new Set([
          ...(parentVision ? resolveVisionTagEntries(parentVision).map((t) => t.slug) : []),
          ...(Array.isArray(parentGoal?.domainTags) ? parentGoal.domainTags : []),
        ])
      );
    }
    return [];
  }, [navScope, substrateData]);

  const semanticDistortion = useMemo(() => {
    if (!substrateData || navScope.level === 'task') {
      return { evaluatedNodes: 0, portalCount: 0, faultZoneCount: 0, portals: [], faultZones: [] };
    }
    const posById = new Map(nodes.map((n) => [n.id, n.position]));
    let scopeItems: Array<{ id: string; title: string; x: number; y: number; domainTags: string[] }> = [];

    if (navScope.level === 'root') {
      scopeItems = substrateData.visions.map((v) => {
        const p = posById.get(v.id) ?? v.position ?? { x: 0, y: 0 };
        return {
          id: v.id,
          title: v.title,
          x: p.x + VISION_NODE_SIZE.width / 2,
          y: p.y + VISION_NODE_SIZE.height / 2,
          domainTags: resolveVisionTagEntries(v).map((t) => t.slug),
        };
      });
    } else if (navScope.level === 'vision') {
      scopeItems = substrateData.goals
        .filter((g) => g.visionId === navScope.visionId)
        .map((g) => {
          const p = posById.get(g.id) ?? g.position ?? { x: 0, y: 0 };
          return {
            id: g.id,
            title: g.title,
            x: p.x + GOAL_NODE_SIZE.width / 2,
            y: p.y + GOAL_NODE_SIZE.height / 2,
            domainTags: Array.isArray(g.domainTags) && g.domainTags.length > 0 ? g.domainTags : nestedParentTags,
          };
        });
    } else if (navScope.level === 'goal') {
      scopeItems = substrateData.tasks
        .filter((t) => t.goalId === navScope.goalId)
        .map((t) => {
          const p = posById.get(t.id) ?? t.position ?? { x: 0, y: 0 };
          return {
            id: t.id,
            title: t.title,
            x: p.x + TASK_NODE_SIZE.width / 2,
            y: p.y + TASK_NODE_SIZE.height / 2,
            domainTags: Array.isArray(t.domainTags) && t.domainTags.length > 0 ? t.domainTags : nestedParentTags,
          };
        });
    }

    return analyzeSemanticDistortion(scopeItems, {
      portalMinSim: 0.55,
      portalMinDistance2D: 620,
      faultMaxDistance2D: 740,
      faultMaxSim: 0.25,
      maxPortals: 18,
      maxFaultZones: 18,
    });
  }, [navScope, substrateData, nodes, nestedParentTags]);

  const selectedSemanticNodeId =
    activeSelectedItem &&
    (activeSelectedItem.kind === 'vision' ||
      activeSelectedItem.kind === 'goal' ||
      activeSelectedItem.kind === 'task')
      ? activeSelectedItem.data.id
      : null;

  const activePortals = useMemo(() => {
    if (navScope.level === 'task') return [];
    if (showWarpOverlay) return semanticDistortion.portals;
    if (!selectedSemanticNodeId) return [];
    return semanticDistortion.portals.filter(
      (p) => p.sourceId === selectedSemanticNodeId || p.targetId === selectedSemanticNodeId
    );
  }, [navScope.level, showWarpOverlay, selectedSemanticNodeId, semanticDistortion.portals]);

  const activeFaultZones = useMemo(() => {
    if (navScope.level === 'task') return [];
    if (showWarpOverlay) return semanticDistortion.faultZones;
    if (!selectedSemanticNodeId) return [];
    return semanticDistortion.faultZones.filter(
      (f) => f.sourceId === selectedSemanticNodeId || f.targetId === selectedSemanticNodeId
    );
  }, [navScope.level, showWarpOverlay, selectedSemanticNodeId, semanticDistortion.faultZones]);

  const renderedNodes = useMemo(() => {
    if (activeFaultZones.length === 0) return nodes;
    const faultNodes: Node[] = activeFaultZones.map((fz) => ({
      id: fz.id,
      type: 'faultZoneNode',
      position: { x: fz.midX - 70, y: fz.midY - 24 },
      draggable: false,
      selectable: false,
      connectable: false,
      zIndex: 6,
      style: { width: 140, height: 48, pointerEvents: 'none' },
      data: { ...fz, disableFloat: true },
    }));
    return [...nodes, ...faultNodes];
  }, [nodes, activeFaultZones]);

  const renderedEdges = useMemo(() => {
    if (activePortals.length === 0) return edges;
    const portalEdges: Edge[] = activePortals.map((p) => ({
      id: p.id,
      source: p.sourceId,
      target: p.targetId,
      type: 'default',
      animated: true,
      selectable: false,
      focusable: false,
      zIndex: 18,
      label: `◉ ${Math.round(p.highDimSimilarity * 100)}% portal`,
      style: {
        stroke: '#06B6D4',
        strokeWidth: 2,
        strokeDasharray: '6 4',
        opacity: 0.85,
      },
      labelStyle: {
        fill: '#67E8F9',
        fontSize: 10,
        fontFamily: 'JetBrains Mono, ui-monospace, monospace',
        fontWeight: 600,
      },
      labelBgStyle: {
        fill: '#0F172A',
        fillOpacity: 0.92,
      },
      labelBgPadding: [6, 3] as [number, number],
    }));
    return [...edges, ...portalEdges];
  }, [edges, activePortals]);

  useEffect(() => {
    const ids = renderedNodes.map((n) => n.id).filter((id) => !nodeSeeds[id]);
    if (ids.length === 0) return;
    let cancelled = false;
    fetch('/api/domain-space/node-seeds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeIds: ids }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.seeds && typeof data.seeds === 'object') {
          setNodeSeeds((prev) => ({ ...prev, ...data.seeds }));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setNodeSeeds((prev) => {
            const next = { ...prev };
            for (const id of ids) {
              if (!next[id]) {
                let h = 2166136261;
                for (let i = 0; i < id.length; i += 1) {
                  h ^= id.charCodeAt(i);
                  h = Math.imul(h, 16777619) >>> 0;
                }
                next[id] = (h % 999983) + 1;
              }
            }
            return next;
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [renderedNodes, nodeSeeds]);

  const fabricNodesInput = useMemo(() => {
    return renderedNodes
      .filter((n) => n.type === 'visionNode' || n.type === 'goalNode' || n.type === 'taskNode' || n.type === 'stickyNoteNode')
      .map((n) => {
        const d = (n.data || {}) as Record<string, unknown>;
        const kind =
          n.type === 'stickyNoteNode'
            ? 'sticky_note'
            : n.type === 'visionNode'
              ? 'vision'
              : n.type === 'goalNode'
                ? 'goal'
                : 'task';
        const tags = Array.isArray(d.domainTags) ? (d.domainTags as string[]) : [];
        return {
          id: n.id,
          kind,
          noteType: typeof d.noteType === 'string' ? d.noteType : undefined,
          title: String(d.title || d.name || n.id),
          x: n.position.x,
          y: n.position.y,
          width: typeof n.width === 'number' ? n.width : 240,
          height: typeof n.height === 'number' ? n.height : 140,
          domainTags: tags,
        };
      });
  }, [renderedNodes]);

  const activeScopeEdges = useMemo(
    () => customEdges.filter((e) => e.scopeKey === scopeKey),
    [customEdges, scopeKey],
  );

  const isFabricScope = navScope.level === 'root' || navScope.level === 'vision';

  const activeSemanticFabric = useMemo(() => {
    if (semanticLayoutState?.fabric) return semanticLayoutState.fabric;
    if (!isFabricScope || fabricNodesInput.length === 0) return null;
    const local = computeSemanticFabricDistortion(fabricNodesInput, activeScopeEdges, {
      extraCandidateTags: capabilityCandidateTags,
      parentContextTags:
        navScope.level === 'vision' ? parentVisionScopedContext.parentVisionTags : undefined,
    });
    return composeBrainFabricFn ? composeBrainFabricFn(local) || local : local;
  }, [
    semanticLayoutState,
    isFabricScope,
    fabricNodesInput,
    activeScopeEdges,
    capabilityCandidateTags,
    composeBrainFabricFn,
  ]);

  // Synchronize proximity-driven connections (making AND breaking) for Sticky Notes & Ambient Capabilities.
  // Vision-to-Vision, Goal-to-Goal, and Flow Control nodes remain strictly voluntary.
  useEffect(() => {
    if (!semanticLayoutState || !isSemanticLayoutScope) return;

    const scopedEdges = customEdges.filter((e) => e.scopeKey === scopeKey);
    const isProxEdge = (e: CustomEdgeItem) =>
      e.id.startsWith('auto-prox:') || e.id.startsWith('auto-prox-cap:');

    const desiredProx: CustomEdgeItem[] = autoConnectProximity
      ? computeProximityAutoEdges(
          semanticLayoutState.semanticNodes.map((sn) => {
            const pos = semanticLayoutState.positionsById[sn.id] || { x: 0, y: 0 };
            return {
              id: sn.id,
              kind: sn.kind,
              noteType: sn.noteType,
              isHeartbeat: sn.isHeartbeat,
              isProxy: sn.isProxy,
              allowProximity: sn.allowProximity,
              x: pos.x,
              y: pos.y,
              width: sn.width,
              height: sn.height,
              domainTags: sn.domainTags,
            };
          }),
          scopedEdges,
          dismissedEdgeIds,
          {
            scopeKey,
            brokenEdges: brokenProximityEdges,
            fabric: semanticLayoutState.fabric,
          }
        )
      : [];

    // Reconcile both sticky-note (auto-prox:) and ambient capability (auto-prox-cap:) proximity edges:
    // newly in-proximity pairs connect; out-of-proximity pairs break automatically; voluntary edges untouched.
    const currentProxSig = scopedEdges
      .filter(isProxEdge)
      .map((e) => `${e.id}:${e.label || ''}`)
      .sort()
      .join('|');
    const desiredProxSig = desiredProx
      .map((e) => `${e.id}:${e.label || ''}`)
      .sort()
      .join('|');

    const hasLegacyAutoCapEdges = scopedEdges.some((e) => e.id.startsWith('auto-cap-edge:'));

    if (currentProxSig !== desiredProxSig || hasLegacyAutoCapEdges) {
      setCustomEdges((prev) => {
        const kept = prev.filter(
          (e) =>
            !(
              e.scopeKey === scopeKey &&
              (isProxEdge(e) || e.id.startsWith('auto-cap-edge:'))
            )
        );
        const nextMap = new Map<string, CustomEdgeItem>();
        for (const e of kept) nextMap.set(e.id, e);
        for (const p of desiredProx) nextMap.set(p.id, p);
        const next = Array.from(nextMap.values());
        saveCustomEdges(next);
        return next;
      });
    }
  }, [
    semanticLayoutState,
    isSemanticLayoutScope,
    autoConnectProximity,
    scopeKey,
    customEdges,
    dismissedEdgeIds,
    brokenProximityEdges,
  ]);

  const proximityGhostWires = useMemo(() => {
    if (fabricNodesInput.length < 2) return [];
    return computeProximityGhostWires(fabricNodesInput, activeScopeEdges, {
      magneticRadius: 340,
      maxWires: 8,
    });
  }, [fabricNodesInput, activeScopeEdges]);

  const selectedNodeAnchor = useMemo(() => {
    if (!selectedItem || (selectedItem.kind !== 'vision' && selectedItem.kind !== 'goal')) {
      return null;
    }
    const found = renderedNodes.find((n) => n.id === selectedItem.data.id);
    if (!found) return null;
    return {
      id: found.id,
      title: selectedItem.data.title,
      kind: selectedItem.kind,
      x: found.position.x,
      y: found.position.y,
      width: typeof found.width === 'number' ? found.width : 260,
      height: typeof found.height === 'number' ? found.height : 140,
    };
  }, [selectedItem, renderedNodes]);

  useEffect(() => {
    if (!selectedNodeAnchor && predictiveActive) {
      setPredictiveActive(false);
      setPredictiveScenarioIndex(0);
    }
  }, [selectedNodeAnchor, predictiveActive]);

  const predictiveSuggestions = useMemo<PredictiveCapabilitySuggestion[]>(() => {
    if (!selectedItem || (selectedItem.kind !== 'vision' && selectedItem.kind !== 'goal')) {
      return [];
    }
    const attachedIds = attachedCapabilities
      .filter((a) => a.scopeKey === scopeKey)
      .map((a) => a.targetId);
    const workflowTargets = workflows.map((wf) => ({
      id: wf.id,
      name: wf.name,
      description: wf.description || '',
      tags: [],
      capabilitySlugs: [],
    }));
    const raw = suggestCapabilitiesAndWorkflowsInFabric(
      {
        id: selectedItem.data.id,
        title: selectedItem.data.title,
        description: selectedItem.data.description,
        domainTags: selectedItem.data.domainTags || [],
      },
      navScope.level === 'vision' ? parentVisionScopedContext.connectedCapabilities : capabilities,
      workflowTargets,
      activeSemanticFabric,
      { attachedIds, limit: 12, minScore: 0.06, includeWorkflows: true },
    );
    return raw.map((item) => ({
      id: item.id,
      kind: item.kind,
      targetId: item.targetId,
      slug: item.slug,
      name: item.name,
      description: item.description,
      score: item.score,
      baseScore: item.baseScore,
      fabricBoost: item.fabricBoost,
      matchedTags: item.matchedTags,
      fabricMatchedTags: item.fabricMatchedTags,
      reason: item.reason,
    }));
  }, [selectedItem, capabilities, workflows, attachedCapabilities, scopeKey, activeSemanticFabric]);

  const handleSolidifyGhostWire = useCallback(
    (wire: { source: string; target: string; sourceHandle: string; targetHandle: string; label: string }) => {
      const edgeId = `edge-ghost-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const nextEdge: CustomEdgeItem = {
        id: edgeId,
        scopeKey,
        source: wire.source,
        target: wire.target,
        sourceHandle: wire.sourceHandle,
        targetHandle: wire.targetHandle,
        label: wire.label,
      };
      setCustomEdges((prev) => {
        if (prev.some((e) => e.scopeKey === scopeKey && e.source === wire.source && e.target === wire.target)) {
          return prev;
        }
        const next = [...prev, nextEdge];
        saveCustomEdges(next);
        return next;
      });
    },
    [scopeKey],
  );

  const handleSolidifySuggestion = useCallback(
    (suggestion: PredictiveCapabilitySuggestion) => {
      if (!selectedNodeAnchor) return;
      const attachId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const x = Math.round(selectedNodeAnchor.x + (selectedNodeAnchor.width ?? 260) + 120);
      const y = Math.round(selectedNodeAnchor.y + (Math.random() * 80 - 40));
      const newAttachment: AttachedCapabilityItem = {
        id: attachId,
        scopeKey,
        kind: suggestion.kind,
        targetId: suggestion.targetId,
        targetSlug: suggestion.slug,
        title: suggestion.name,
        description: suggestion.description || '',
        x,
        y,
      };
      setAttachedCapabilities((prev) => {
        const next = [...prev, newAttachment];
        saveAttachedCapabilities(next);
        return next;
      });
      const newEdge: CustomEdgeItem = {
        id: `edge-cap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        scopeKey,
        source: attachId,
        target: selectedNodeAnchor.id,
        sourceHandle: 'out-cap:capabilities',
        targetHandle: 'in-cap:capabilities',
        label: suggestion.kind === 'workflow' ? 'workflow' : 'capability',
      };
      setCustomEdges((prev) => {
        const next = [...prev, newEdge];
        saveCustomEdges(next);
        return next;
      });
    },
    [selectedNodeAnchor, scopeKey],
  );

  const handleSolidifyAllSuggestions = useCallback(
    (visible: PredictiveCapabilitySuggestion[]) => {
      for (const s of visible) handleSolidifySuggestion(s);
      setPredictiveActive(false);
    },
    [handleSolidifySuggestion],
  );

  if (loading && !substrateData) {
    return (
      <div className="flex flex-col items-center justify-center w-full h-[calc(100vh-112px)] min-h-[680px] bg-[#140D0B] text-[#D8CFC2]">
        <Loader2 className="w-8 h-8 text-[#DF6B3B] animate-spin mb-3" />
        <p className="font-mono text-xs tracking-wider">Loading Brain Substrate...</p>
      </div>
    );
  }

  if (error && !substrateData) {
    return (
      <div className="flex flex-col items-center justify-center w-full h-[calc(100vh-112px)] min-h-[680px] bg-[#140D0B] text-[#F7F3EC] p-6 text-center">
        <AlertTriangle className="w-10 h-10 text-[#E04819] mb-3" />
        <h2 className="font-display text-lg font-bold mb-1">Failed to Connect Substrate</h2>
        <p className="font-mono text-xs text-[#B9AA9D] max-w-md mb-4">{error}</p>
        <IconButton
          label="Retry connection"
          size="iconLg"
          variant="primary"
          themeSurface={false}
          onClick={fetchData}
          className="bg-[#DF6B3B] hover:bg-[#C83214] border-transparent text-[#F7F3EC]"
        >
          <RefreshCw className="w-4 h-4" />
        </IconButton>
      </div>
    );
  }

  const renderWorkSocketDomainTagsSection = (
    socketType: 'vision' | 'goal' | 'task',
    socketId: string,
    currentTags: string[] = [],
    parentSocketType?: 'vision' | 'goal' | null,
    parentSocketId?: string | null
  ) => {
    const tags = Array.isArray(currentTags) ? currentTags : [];
    const addTag = () => {
      const additions = domainTagInput
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter((t) => Boolean(t) && !tags.includes(t));
      setDomainTagInput('');
      if (additions.length === 0) return;
      void handleSaveWorkSocketDomainTags(
        socketType,
        socketId,
        [...tags, ...additions],
        parentSocketType,
        parentSocketId
      );
    };
    return (
      <div
        className="pt-2 border-t border-[var(--atax-theme-node-border)] space-y-2"
        data-testid={`worksocket-domain-tags-${socketType}-${socketId}`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
            Domain
          </span>
          {domainTagSaving && (
            <span className="font-mono text-[9px] text-[var(--atax-theme-accent)]">Saving…</span>
          )}
        </div>
        {domainTagError && (
          <div className="font-mono text-[10px] text-rose-400">{domainTagError}</div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() =>
                void handleSaveWorkSocketDomainTags(
                  socketType,
                  socketId,
                  tags.filter((t) => t !== tag),
                  parentSocketType,
                  parentSocketId
                )
              }
              title={`Remove domain tag ${tag}`}
              className="rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] px-2 py-0.5 font-mono text-[10px] text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)]"
            >
              {tag} ×
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <TextInput
            type="text"
            aria-label={`${socketType} domain tag`}
            placeholder="supabase, coding, audio-dsp…"
            value={domainTagInput}
            onChange={(e) => setDomainTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addTag();
              }
            }}
            className="min-w-0 flex-1 px-2 py-1 rounded-xs font-mono text-[11px]"
          />
          <Button
            variant="secondary"
            size="xs"
            themeSurface={false}
            onClick={addTag}
            disabled={domainTagSaving}
            className="px-2 py-1 font-mono text-[10px] shrink-0"
          >
            + Add
          </Button>
        </div>
      </div>
    );
  };

  const renderScopedVarsTileSection = (
    ownerScope: 'vision' | 'goal' | 'task',
    ownerId: string,
    onEnterGraph: () => void
  ) => {
    const targetScope = getEncompassedScopeKey(ownerScope, ownerId);
    const ownerVars = getVariableDefinitionsForScopes(objectVariables, [targetScope]);
    const isInsideOwnerGraph = scopeKey === targetScope;
    return (
      <div className="pt-2 border-t border-[var(--atax-theme-node-border)] space-y-2" data-testid="scoped-vars-tile-section">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
            <Box className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" aria-hidden="true" />
            <span>Vars</span>
          </span>
          <span className="font-mono text-[10px] text-[var(--atax-theme-accent)] tabular-nums">
            {ownerVars.length}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {ownerVars.map((v) => (
            <div
              key={v.variableKey || v.id}
              className="flex flex-col justify-between gap-1 p-2 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)]"
            >
              <div className="flex items-center justify-between gap-1">
                <Box className="w-5 h-5 text-[var(--atax-theme-accent)] shrink-0" aria-hidden="true" />
                <span className="px-1 py-px rounded-xs bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-accent)] border border-[var(--atax-theme-node-border)] font-mono text-[8px] uppercase shrink-0">
                  {v.valueType}
                </span>
              </div>
              <div className="font-mono text-[11px] font-bold truncate text-[var(--atax-theme-text)]" title={v.name}>
                {v.name}
              </div>
              <div className="flex items-center justify-between gap-1 pt-1 border-t border-[var(--atax-theme-node-border)]">
                {isInsideOwnerGraph ? (
                  <div className="flex items-center gap-1">
                    <IconButton
                      label={`Get ${v.name}`}
                      title={`Spawn Get ${v.name}`}
                      size="icon2xs"
                      variant="primary"
                      themeSurface={false}
                      onClick={() => handleSpawnScopedVariableAt(v, 'get', 220, 220)}
                      className="w-auto h-auto p-1 bg-[var(--atax-theme-accent)] border-transparent text-[var(--atax-theme-text)] hover:opacity-90"
                    >
                      <ArrowUpFromLine className="w-3 h-3" />
                    </IconButton>
                    <IconButton
                      label={`Set ${v.name}`}
                      title={`Spawn Set ${v.name}`}
                      size="icon2xs"
                      variant="secondary"
                      themeSurface={false}
                      onClick={() => handleSpawnScopedVariableAt(v, 'set', 260, 220)}
                      className="w-auto h-auto p-1 bg-[var(--atax-theme-canvas)]"
                    >
                      <ArrowDownToLine className="w-3 h-3" />
                    </IconButton>
                  </div>
                ) : (
                  <IconButton
                    label={`Open ${ownerScope} graph for ${v.name}`}
                    title={`Open inner graph for ${v.name}`}
                    size="icon2xs"
                    variant="secondary"
                    themeSurface={false}
                    onClick={onEnterGraph}
                    className="w-auto h-auto p-1 bg-[var(--atax-theme-canvas)]"
                  >
                    <FolderOpen className="w-3 h-3" />
                  </IconButton>
                )}
                <IconButton
                  label={`Delete variable ${v.name}`}
                  title={`Delete ${v.name}`}
                  size="icon2xs"
                  variant="ghost"
                  onClick={() => {
                    setObjectVariables((prev) => {
                      const next = prev.filter(
                        (item) =>
                          item.id !== v.id &&
                          (!v.variableKey || item.variableKey !== v.variableKey)
                      );
                      saveObjectVariables(next);
                      return next;
                    });
                  }}
                  className="w-auto h-auto p-1 hover:text-[#D17B7B]"
                >
                  <Trash2 className="w-3 h-3" />
                </IconButton>
              </div>
            </div>
          ))}
          <Button
            variant="tile"
            size="none"
            themeSurface={false}
            data-testid={`add-var-tile-${ownerScope}-${ownerId}`}
            aria-label={`Add ${ownerScope} variable`}
            title={`Add ${ownerScope} variable`}
            onClick={() =>
              setVarCreateDialog({
                ownerScope,
                ownerId,
                name: `${ownerScope}_var_${ownerVars.length + 1}`,
                valueType: 'string',
                initialValue: '',
              })
            }
            className="min-h-[72px] items-center justify-center p-2 rounded-xs border-dashed bg-[var(--atax-theme-canvas)] hover:bg-[var(--atax-theme-canvas-panel-strong)] hover:border-[var(--atax-theme-accent)] text-[var(--atax-theme-accent)]"
          >
            <Plus className="w-6 h-6" />
          </Button>
        </div>
      </div>
    );
  };

  const renderSidebarAppearanceAndDeadline = (
    nodeId: string,
    nodeType: NodeTypeKey,
    options?: {
      showDeadline?: boolean;
      defaultStart?: string | null;
      defaultDeadline?: string | null;
      status?: string | null;
    }
  ) => {
    const typeDefault = colorPrefs.byType[nodeType] || DEFAULT_NODE_BODY_COLORS[nodeType];
    const currentColor = resolveNodeBodyColor(colorPrefs, nodeType, nodeId);
    const hasCustomNodeColor = Boolean(colorPrefs.byNodeId[nodeId]);
    const showDeadline = options?.showDeadline ?? true;

    const override = deadlineOverrides[nodeId];
    const effectiveStart = override?.startAt || options?.defaultStart || '';
    const effectiveDeadline = override?.deadlineAt || options?.defaultDeadline || '';
    const highlight = computeDeadlineHighlight({
      startAt: effectiveStart || null,
      deadlineAt: effectiveDeadline || null,
      status: options?.status,
      defaultStroke: '#8C7263',
    });

    const applyPresetWindow = (totalHours: number, remainingHours: number) => {
      const now = Date.now();
      const startIso = new Date(now - (totalHours - remainingHours) * 3_600_000).toISOString();
      const deadlineIso = new Date(now + remainingHours * 3_600_000).toISOString();
      handleSetDeadlineOverride(nodeId, { startAt: startIso, deadlineAt: deadlineIso });
    };

    return (
      <div className="pt-3 border-t border-[var(--atax-theme-node-border)] space-y-3">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center text-[var(--atax-theme-text-muted)]" title="Body color">
              <Palette className="w-3.5 h-3.5" aria-label="Body color" />
            </span>
            {hasCustomNodeColor && (
              <IconButton
                label={`Use type default (${typeDefault})`}
                size="icon2xs"
                variant="ghost"
                onClick={() => handleChangeNodeColor(nodeId, null)}
                className="text-[var(--atax-theme-accent)]"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </IconButton>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {NODE_COLOR_PRESETS.map((preset) => (
              <Button
                key={`node-color-${preset.color}`}
                variant="swatch"
                size="none"
                themeSurface={false}
                aria-label={`Set selected node color to ${preset.label}`}
                title={preset.label}
                onClick={() => handleChangeNodeColor(nodeId, preset.color)}
                className={`w-5 h-5 rounded-xs ${
                  currentColor.toLowerCase() === preset.color.toLowerCase()
                    ? 'border-[var(--atax-theme-text)] ring-2 ring-[var(--atax-theme-accent)] scale-110'
                    : 'border-[var(--atax-theme-node-border)] hover:scale-105'
                }`}
                style={{ backgroundColor: preset.color }}
              />
            ))}
            <input
              type="color"
              aria-label="Selected node custom body color"
              title="Custom body color"
              value={currentColor}
              onChange={(e) => handleChangeNodeColor(nodeId, e.target.value)}
              className="ml-auto w-6 h-5 border border-[var(--atax-theme-node-border)] rounded-xs cursor-pointer p-0 bg-transparent"
            />
          </div>
        </div>

        {(() => {
          const defaultTypeIcon = resolveNodeSpriteIconId({ ...iconPrefs, byNodeId: {} }, nodeType);
          const currentIcon = resolveNodeSpriteIconId(iconPrefs, nodeType, nodeId);
          const hasCustomNodeIcon = Boolean(iconPrefs.byNodeId[nodeId]);
          return (
            <div className="pt-3 border-t border-[var(--atax-theme-node-border)]">
              <SpriteIconPicker
                selectedIconId={currentIcon}
                defaultIconId={defaultTypeIcon}
                fallbackRole={nodeType}
                hasOverride={hasCustomNodeIcon}
                onSelect={(iconId) => handleChangeNodeIcon(nodeId, iconId)}
                onReset={() => handleChangeNodeIcon(nodeId, null)}
                tone={theme.mode === 'light' ? 'light' : 'dark'}
                title="Sprite Icon"
                compact
              />
            </div>
          );
        })()}

        {showDeadline && (
          <div className="space-y-2 pt-3 border-t border-[var(--atax-theme-node-border)]">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center text-[var(--atax-theme-text-muted)]" title="Deadline window">
                <CalendarClock className="w-3.5 h-3.5" aria-label="Deadline window" />
              </span>
              {highlight.level !== 'none' && (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[var(--atax-theme-text)]">
                  <span
                    aria-hidden="true"
                    className="w-2.5 h-2.5 rounded-full border border-[var(--atax-theme-node-border)]"
                    style={{ backgroundColor: highlight.strokeColor }}
                  />
                  <span>{highlight.statusText}</span>
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-1.5 font-mono text-[11px]">
              <label className="flex items-center gap-2">
                <span className="w-10 text-[10px] text-[var(--atax-theme-text-muted)] uppercase shrink-0">Start</span>
                <TextInput
                  type="datetime-local"
                  aria-label="Node deadline start time"
                  value={toDatetimeLocalValue(effectiveStart)}
                  onChange={(e) => {
                    const val = e.target.value ? new Date(e.target.value).toISOString() : '';
                    handleSetDeadlineOverride(nodeId, {
                      startAt: val,
                      deadlineAt: effectiveDeadline,
                    });
                  }}
                  className="flex-1 min-w-0 px-2 py-1 rounded-xs text-xs"
                />
              </label>
              <label className="flex items-center gap-2">
                <span className="w-10 text-[10px] text-[var(--atax-theme-text-muted)] uppercase shrink-0">Due</span>
                <TextInput
                  type="datetime-local"
                  aria-label="Node deadline target time"
                  value={toDatetimeLocalValue(effectiveDeadline)}
                  onChange={(e) => {
                    const val = e.target.value ? new Date(e.target.value).toISOString() : '';
                    if (!val && !effectiveStart) {
                      handleSetDeadlineOverride(nodeId, null);
                    } else {
                      handleSetDeadlineOverride(nodeId, {
                        startAt: effectiveStart || new Date().toISOString(),
                        deadlineAt: val,
                      });
                    }
                  }}
                  className="flex-1 min-w-0 px-2 py-1 rounded-xs text-xs"
                />
              </label>
            </div>

            <div className="flex items-center gap-1.5 pt-1">
              <Button
                variant="swatch"
                size="none"
                themeSurface={false}
                aria-label="Safe (80% remaining)"
                title="Safe (80%)"
                onClick={() => applyPresetWindow(100, 80)}
                className="w-6 h-6 border-2 border-[#22C55E] bg-[#DCFCE7] hover:scale-105"
              >
                <span className="w-2.5 h-2.5 rounded-full bg-[#22C55E]" />
              </Button>
              <Button
                variant="swatch"
                size="none"
                themeSurface={false}
                aria-label="Half (40% remaining)"
                title="Half (40%)"
                onClick={() => applyPresetWindow(100, 40)}
                className="w-6 h-6 border-2 border-[#EAB308] bg-[#FEF9C3] hover:scale-105"
              >
                <span className="w-2.5 h-2.5 rounded-full bg-[#EAB308]" />
              </Button>
              <Button
                variant="swatch"
                size="none"
                themeSurface={false}
                aria-label="Urgent (15% remaining)"
                title="Urgent (15%)"
                onClick={() => applyPresetWindow(100, 15)}
                className="w-6 h-6 border-2 border-[#F97316] bg-[#FFEDD5] hover:scale-105"
              >
                <span className="w-2.5 h-2.5 rounded-full bg-[#F97316]" />
              </Button>
              <Button
                variant="swatch"
                size="none"
                themeSurface={false}
                aria-label="Critical (<=5% remaining)"
                title="Critical (<=5%)"
                onClick={() => applyPresetWindow(100, 3)}
                className="w-6 h-6 border-2 border-[#EF4444] bg-[#FEE2E2] hover:scale-105"
              >
                <span className="w-2.5 h-2.5 rounded-full bg-[#EF4444]" />
              </Button>
              {override && (
                <IconButton
                  label="Clear deadline override"
                  title="Clear deadline"
                  size="icon2xs"
                  variant="secondary"
                  themeSurface={false}
                  onClick={() => handleSetDeadlineOverride(nodeId, null)}
                  className="ml-auto w-auto h-auto p-1 bg-transparent text-[var(--atax-theme-text)]"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </IconButton>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  const hasVisibleNodes = nodes.some(
    (n) => n.type !== 'stickyNoteNode' && n.type !== 'groupBoxNode'
  );

  return (
    <div className="flex flex-col w-full h-[calc(100vh-112px)] min-h-[680px] border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] overflow-hidden">
      <div
        ref={canvasWrapperRef}
        className="relative flex-1 hayate-contour-bg"
        data-graph-bg="visions"
      >
        {/* Semantic Vector-Space Search & Controls (2D React Flow Canvas) */}
        <div
          data-testid="semantic-vector-space-bar"
          data-theme-surface="panel"
          className="absolute top-3 right-3 z-20 flex items-center gap-1.5 px-2 py-1.5 rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]/95 shadow-lg"
        >
          <div className="relative">
            <div className="flex items-center gap-1.5 px-2 py-1 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)]">
              <Search className="w-3.5 h-3.5 text-[var(--atax-theme-text-muted)] shrink-0" />
              <input
                type="text"
                aria-label="Search semantic vector space"
                placeholder="Jump to domain or vision…"
                value={semanticSearchQuery}
                onFocus={() => setSemanticSearchOpen(true)}
                onBlur={() => window.setTimeout(() => setSemanticSearchOpen(false), 160)}
                onChange={(e) => {
                  setSemanticSearchQuery(e.target.value);
                  setSemanticSearchOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSemanticSearchOpen(false);
                  } else if (e.key === 'Enter') {
                    const firstNode = semanticAutocomplete.nodes[0];
                    const firstTag = semanticAutocomplete.tags[0];
                    if (firstNode) {
                      const p = projectSemanticCoordinateTo2D(firstNode.coordinate);
                      handleJumpToSemantic2D({ x: p.x, y: p.y, nodeId: firstNode.id });
                    } else if (firstTag) {
                      const p = projectSemanticCoordinateTo2D(firstTag.coordinate);
                      handleJumpToSemantic2D({ x: p.x, y: p.y });
                    }
                  }
                }}
                className="w-40 sm:w-48 bg-transparent font-mono text-[11px] text-[var(--atax-theme-text)] placeholder:text-[var(--atax-theme-text-muted)] focus:outline-none"
              />
              {semanticSearchQuery && (
                <button
                  type="button"
                  aria-label="Clear semantic search"
                  onClick={() => setSemanticSearchQuery('')}
                  className="text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            {semanticSearchOpen &&
              (semanticAutocomplete.tags.length > 0 || semanticAutocomplete.nodes.length > 0) && (
                <div
                  role="listbox"
                  aria-label="Semantic vector space suggestions"
                  className="absolute right-0 mt-1.5 w-72 max-h-72 overflow-y-auto rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] shadow-2xl p-1.5 space-y-1 z-30"
                >
                  {semanticAutocomplete.tags.length > 0 && (
                    <div className="space-y-0.5">
                      <div className="px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                        Domain Regions
                      </div>
                      {semanticAutocomplete.tags.map((tag) => {
                        const p = projectSemanticCoordinateTo2D(tag.coordinate);
                        return (
                          <button
                            key={tag.slug}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => handleJumpToSemantic2D({ x: p.x, y: p.y })}
                            className="w-full flex items-center justify-between gap-2 px-2 py-1 rounded-xs text-left font-mono text-[11px] text-[var(--atax-theme-text)] hover:bg-white/10"
                          >
                            <span className="truncate">#{tag.slug}</span>
                            <span className="text-[9px] text-[var(--atax-theme-text-muted)] shrink-0">
                              {tag.matchingNodeCount} · ({Math.round(tag.coordinate.x)},{Math.round(tag.coordinate.z)})
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {semanticAutocomplete.nodes.length > 0 && (
                    <div className="space-y-0.5 pt-1 border-t border-[var(--atax-theme-node-border)]">
                      <div className="px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                        Nodes
                      </div>
                      {semanticAutocomplete.nodes.map((hit) => {
                        const p = projectSemanticCoordinateTo2D(hit.coordinate);
                        return (
                          <button
                            key={hit.id}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() =>
                              handleJumpToSemantic2D({ x: p.x, y: p.y, nodeId: hit.id })
                            }
                            className="w-full flex items-center justify-between gap-2 px-2 py-1 rounded-xs text-left font-mono text-[11px] text-[var(--atax-theme-text)] hover:bg-white/10"
                          >
                            <span className="truncate">
                              <span className="text-[var(--atax-theme-accent)] mr-1">
                                {hit.readableKey}
                              </span>
                              {hit.title}
                            </span>
                            <span className="text-[9px] text-[var(--atax-theme-text-muted)] shrink-0">
                              {Math.round(hit.score * 100)}%
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
          </div>

          {navScope.level !== 'task' && (
            <>
              {nestedParentTags.length > 0 && (
                <span
                  data-testid="nested-parent-anchor-badge"
                  title={`Nested semantic space anchored on parent tags: ${nestedParentTags.join(', ')}`}
                  className="hidden lg:inline-flex items-center px-2 py-0.5 rounded-xs border border-cyan-500/40 bg-cyan-950/30 font-mono text-[10px] text-cyan-200 max-w-[180px] truncate"
                >
                  ⚓ #{nestedParentTags.slice(0, 2).join(' #')}
                </span>
              )}
              <Button
                variant="ghost"
                size="xs"
                themeSurface={false}
                data-testid="semantic-arrange-btn"
                title="Arrange by Semantic Vector Space (with edge warp & parent anchor)"
                aria-label="Arrange by Semantic Vector Space"
                onClick={handleArrangeBySemanticSpace}
                className="gap-1 px-2 py-1 text-[11px] font-mono text-[var(--atax-theme-text)] hover:bg-white/10 shrink-0"
              >
                <Compass className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                <span className="hidden md:inline">Semantic Layout</span>
              </Button>
              {navScope.level === 'root' && (
                <Button
                  variant="ghost"
                  size="xs"
                  themeSurface={false}
                  data-testid="semantic-autogroup-btn"
                  title="Auto-Group Similar Visions"
                  aria-label="Auto-Group Similar Visions"
                  onClick={handleAutoGroupVisions}
                  className="gap-1 px-2 py-1 text-[11px] font-mono text-[var(--atax-theme-text)] hover:bg-white/10 shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                  <span className="hidden md:inline">Auto-Group</span>
                </Button>
              )}
              <Button
                variant="ghost"
                size="xs"
                active={showWarpOverlay}
                themeSurface={false}
                data-testid="semantic-warp-toggle-btn"
                title="Toggle 2D Distortion Overlay (Wormhole Portals & ×N Distance-Warp Fault Zones)"
                aria-label="Toggle 2D distortion warp and portals overlay"
                onClick={() => setShowWarpOverlay((prev) => !prev)}
                className={`gap-1 px-2 py-1 text-[11px] font-mono shrink-0 ${
                  showWarpOverlay
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/50'
                    : 'text-[var(--atax-theme-text)] hover:bg-white/10'
                }`}
              >
                <GitMerge className="w-3.5 h-3.5 text-cyan-400" />
                <span className="hidden md:inline">
                  Warp{semanticDistortion.portalCount + semanticDistortion.faultZoneCount > 0 ? ` (${semanticDistortion.portalCount}P/${semanticDistortion.faultZoneCount}×)` : ''}
                </span>
              </Button>
            </>
          )}
        </div>

        {semanticActionNotice && (
          <div
            role="status"
            className="absolute top-14 right-3 z-20 px-2.5 py-1 rounded-xs border border-[var(--atax-theme-accent)]/60 bg-[var(--atax-theme-canvas-panel-strong)]/95 font-mono text-[10px] text-[var(--atax-theme-text)] shadow-lg"
          >
            {semanticActionNotice}
          </div>
        )}

        {navScope.level === 'root' && (onBackToBrains || brainName) && (
          <div
            data-theme-surface="panel"
            className="absolute top-3 left-3 z-20 inline-flex items-center gap-2 px-2.5 py-1.5 rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]/95 shadow-lg"
          >
            {onBackToBrains && (
              <Button
                variant="ghost"
                size="xs"
                onClick={onBackToBrains}
                className="font-mono text-[11px] uppercase tracking-wider gap-1 px-1.5 py-0.5"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Brains
              </Button>
            )}
            {brainName && (
              <span className="font-display text-xs font-bold text-[var(--atax-theme-node-text)] px-1.5 border-l border-[var(--atax-theme-node-border)]">
                {brainName}
              </span>
            )}
            {activeSemanticFabric && activeSemanticFabric.distortedTagCount > 0 && (
              <span
                title="64D semantic fabric distorted by node proximity & connections"
                className="px-1.5 py-0.5 rounded-xs bg-amber-500/15 border border-amber-400/35 font-mono text-[9px] font-bold uppercase text-amber-200"
              >
                64D Fabric · {activeSemanticFabric.distortedTagCount} pins warped
              </span>
            )}
            <button
              type="button"
              data-testid="auto-connect-proximity-toggle"
              aria-pressed={autoConnectProximity}
              title="Proximity Auto-Connect (Sticky Notes & Capabilities connect/break automatically by proximity; Vision-Vision, Goal-Goal & Flow Control are voluntary)"
              onClick={() => {
                setAutoConnectProximity((prev) => {
                  const next = !prev;
                  saveAutoConnectProximity(next);
                  return next;
                });
              }}
              className={`px-1.5 py-0.5 rounded-xs border font-mono text-[9px] font-bold uppercase transition-colors cursor-pointer ${
                autoConnectProximity
                  ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200 hover:bg-emerald-500/25'
                  : 'bg-zinc-500/15 border-zinc-400/30 text-zinc-300 hover:bg-zinc-500/25'
              }`}
            >
              Auto-Connect: {autoConnectProximity ? 'ON' : 'OFF'}
            </button>
            {brokenProximityEdges.some((b) => b.scopeKey === scopeKey) && (
              <button
                type="button"
                data-testid="restore-broken-proximity-btn"
                title="Restore all manually broken proximity connections in this Brain"
                onClick={() => {
                  setBrokenProximityEdges((prev) => {
                    const next = prev.filter((b) => b.scopeKey !== scopeKey);
                    saveBrokenProximityEdges(next);
                    return next;
                  });
                  setDismissedEdgeIds((prev) => {
                    const next = prev.filter(
                      (id) => !(id.startsWith('auto-prox:') || id.startsWith('auto-prox-cap:'))
                    );
                    saveDismissedEdgeIds(next);
                    return next;
                  });
                }}
                className="px-1.5 py-0.5 rounded-xs bg-rose-500/15 border border-rose-400/35 font-mono text-[9px] font-bold uppercase text-rose-200 hover:bg-rose-500/25 cursor-pointer"
              >
                {brokenProximityEdges.filter((b) => b.scopeKey === scopeKey).length} broken · Restore
              </button>
            )}
            {selectedNodeAnchor && (
              <span className="hidden sm:inline px-1.5 py-0.5 rounded-xs bg-sky-500/15 border border-sky-400/30 font-mono text-[9px] uppercase text-sky-200">
                Press Tab for AI suggestions
              </span>
            )}
          </div>
        )}

        {navScope.level !== 'root' && (
          <nav
            aria-label="Visions nesting hierarchy"
            data-theme-surface="panel"
            className="absolute top-3 left-3 z-20 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]/95 shadow-lg max-w-[calc(100%-24px)] overflow-x-auto"
          >
            <IconButton
              label="Go back one nesting level"
              size="iconSm"
              onClick={handleBack}
              className="shrink-0"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </IconButton>

            <ol className="flex items-center gap-1.5 font-mono text-[11px] font-light text-[var(--atax-theme-text-muted)] list-none p-0 m-0">
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                const Icon = crumb.icon;
                return (
                  <li key={crumb.id} className="inline-flex items-center gap-1.5 shrink-0">
                    {idx > 0 && (
                      <ChevronRight
                        className="w-3 h-3 text-[var(--atax-theme-text-muted)] shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    {isLast || !crumb.onClick ? (
                      <span
                        aria-current="location"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text)] border border-[var(--atax-theme-node-border)] font-normal truncate max-w-[240px]"
                      >
                        {Icon && <Icon className="w-3 h-3 text-[var(--atax-theme-accent)] shrink-0" />}
                        <span className="truncate">{crumb.label}</span>
                      </span>
                    ) : (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={crumb.onClick}
                        className="font-mono text-[11px] font-light px-2 py-1 max-w-[200px]"
                      >
                        {Icon && <Icon className="w-3 h-3 text-[var(--atax-theme-accent)] shrink-0" />}
                        <span className="truncate">{crumb.label}</span>
                      </Button>
                    )}
                  </li>
                );
              })}
            </ol>

            <IconButton
              label={
                navScope.level === 'task'
                  ? 'View current Task details'
                  : navScope.level === 'goal'
                  ? 'View current Goal details'
                  : navScope.level === 'system'
                  ? 'View current System details'
                  : navScope.level === 'subsystem'
                  ? 'View current Subsystem details'
                  : 'View current Vision details'
              }
              size="iconSm"
              onClick={handleInspectCurrentScope}
              className="ml-0.5 shrink-0"
            >
              <Info className="w-3.5 h-3.5" />
            </IconButton>
          </nav>
        )}
        <div className="absolute inset-0 w-full h-full" data-testid="visions-goals-react-flow">
          <ReactFlow
            nodes={renderedNodes}
            edges={renderedEdges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={handleConnect}
            onConnectStart={handleConnectStart}
            onConnectEnd={handleConnectEnd}
            onNodesDelete={handleNodesDelete}
            onEdgesDelete={handleEdgesDelete}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onlyRenderVisibleElements
            connectionMode={ConnectionMode.Loose}
            nodesDraggable
            nodesConnectable
            edgesFocusable
            selectionOnDrag={interactionTool === 'select'}
            panOnDrag={interactionTool === 'pan' ? true : [1, 2]}
            selectionMode={SelectionMode.Partial}
            deleteKeyCode={['Backspace', 'Delete']}
            connectionLineStyle={{ stroke: 'var(--atax-theme-edge)', strokeWidth: 2 }}
            defaultEdgeOptions={{
              type: 'smoothstep',
              markerEnd: {
                type: MarkerType.ArrowClosed,
                color: 'var(--atax-theme-edge)',
                width: 15,
                height: 15,
              },
            }}
            zoomOnDoubleClick={false}
            onNodeDoubleClick={handleNodeDoubleClick}
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            onNodeClick={handleNodeClick}
            onEdgeClick={handleEdgeClick}
            onMoveEnd={(_, viewport) => {
              saveSavedViewport(scopeKey, viewport, syncVisualStateToServer);
            }}
            onPaneClick={() => {
              setSelectedItem(null);
              setContextMenu(null);
              setDockCapabilityMenuOpen(false);
            }}
            onPaneContextMenu={(event) => {
              event.preventDefault();
              const flow = screenToFlowPosition({ x: event.clientX, y: event.clientY });
              setContextMenu({
                kind: 'pane',
                clientX: event.clientX,
                clientY: event.clientY,
                flowX: flow.x,
                flowY: flow.y,
              });
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault();
              const flow = screenToFlowPosition({ x: event.clientX, y: event.clientY });
              const isProjected =
                navScope.level === 'task' && isProjectedTaskInternalNodeId(node.id, navScope.taskId);
              const isDeletable =
                !isProjected &&
                (node.type === 'stickyNoteNode' ||
                  node.type === 'groupBoxNode' ||
                  node.type === 'multiInSingleOutNode' ||
                  node.type === 'singleInMultiOutNode' ||
                  node.type === 'fanOutNode' ||
                  node.type === 'objectVariableNode' ||
                  node.type === 'fieldBreakNode' ||
                  node.type === 'evalFlowNode' ||
                  node.type === 'scriptNode' ||
                  node.type === 'attachedCapabilityNode' ||
                  customDomainIds.has(node.id));
              const label =
                String(node.data?.title || node.data?.name || node.data?.readableKey || node.id);
              setContextMenu({
                kind: 'node',
                clientX: event.clientX,
                clientY: event.clientY,
                nodeId: node.id,
                nodeType: node.type || 'node',
                nodeLabel: label,
                isDeletable,
                flowX: flow.x,
                flowY: flow.y,
              });
            }}
            onEdgeContextMenu={(event, edge) => {
              event.preventDefault();
              const isCustomEdge = customEdges.some((ce) => ce.id === edge.id);
              setContextMenu({
                kind: 'edge',
                clientX: event.clientX,
                clientY: event.clientY,
                edgeId: edge.id,
                edgeLabel: typeof edge.label === 'string' ? edge.label : undefined,
                isCustomEdge,
              });
            }}
            minZoom={0.16}
            maxZoom={1.6}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={24}
              size={1.2}
              color="var(--atax-theme-grid)"
            />
            <MiniMap
              style={{ width: 136, height: 84 }}
              nodeColor={(n) => {
                if (n.type === 'stickyNoteNode') return 'var(--atax-theme-node-annotation)';
                if (n.type === 'groupBoxNode') return 'var(--atax-theme-accent-soft)';
                if (n.type === 'taskChecklistNode') {
                  const taskObj = n.data?.task as TaskGraphNodeData | undefined;
                  return taskObj?.executionActorType === 'human'
                    ? 'var(--atax-theme-node-annotation)'
                    : 'var(--atax-theme-node-capability)';
                }
                if (n.type === 'scriptNode') return 'var(--atax-theme-node-script)';
                if (n.type === 'evalFlowNode') return 'var(--atax-theme-node-eval)';
                if (n.type === 'objectVariableNode') return 'var(--atax-theme-node-object)';
                if (n.type === 'attachedCapabilityNode') return 'var(--atax-theme-node-capability)';
                if (n.type === 'multiInSingleOutNode') return HANDLE_ROLE_COLORS.branchMiso;
                if (n.type === 'singleInMultiOutNode') return HANDLE_ROLE_COLORS.branchSimo;
                if (n.type === 'fanOutNode') return HANDLE_ROLE_COLORS.branchFanOut;
                if (n.type === 'fieldBreakNode') return HANDLE_ROLE_COLORS.fieldBreakOutWhole;
                if (n.type === 'systemNode') return 'var(--atax-theme-node-system)';
                if (n.type === 'subsystemNode') return 'var(--atax-theme-node-subsystem)';
                return n.type === 'visionNode'
                  ? 'var(--atax-theme-node-system)'
                  : n.type === 'goalNode'
                  ? 'var(--atax-theme-node-subsystem)'
                  : 'var(--atax-theme-node-capability)';
              }}
              maskColor="var(--atax-theme-minimap-mask)"
            />
            <PredictiveGhostLayer
              selectedNodeAnchor={selectedNodeAnchor}
              predictiveActive={predictiveActive}
              scenarioIndex={predictiveScenarioIndex}
              suggestions={predictiveSuggestions}
              fabricDistortedTags={activeSemanticFabric?.distortedTagCount ?? 0}
              ghostWires={proximityGhostWires}
              onTogglePredictive={setPredictiveActive}
              onCycleScenario={(delta) => setPredictiveScenarioIndex((i) => i + delta)}
              onSolidifySuggestion={handleSolidifySuggestion}
              onSolidifyAllSuggestions={handleSolidifyAllSuggestions}
              onSolidifyGhostWire={handleSolidifyGhostWire}
            />
          </ReactFlow>
        </div>

        {/* Floating Manual Agent Spawn Trigger Button on the Visions Graph */}
        <div className="absolute bottom-4 left-4 z-20 flex items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            data-testid="spawn-agents-button"
            aria-label="Spawn UnboundAgents to roam and execute ready WorkSockets"
            title="Manually trigger UnboundAgent spawn & roam cycle"
            onClick={() => void handleTriggerAgentSpawn()}
            disabled={spawningAgents}
            className="gap-1.5 px-3 py-2 font-mono text-[11px] shadow-xl"
          >
            {spawningAgents ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>{spawningAgents ? 'Spawning Agents…' : 'Spawn Agents'}</span>
          </Button>
          {spawnNotice && (
            <div
              role="status"
              className="px-2.5 py-1.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]/95 font-mono text-[10px] text-[var(--atax-theme-text)] shadow-lg flex items-center gap-1.5"
            >
              <span>{spawnNotice}</span>
              <button
                type="button"
                aria-label="Dismiss agent spawn notice"
                onClick={() => setSpawnNotice(null)}
                className="text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        {/* Tldraw-inspired Floating Canvas Dock inside Task Node Internals */}
        {navScope.level === 'task' && (
          <div
            role="toolbar"
            aria-label="Task canvas creation dock"
            data-testid="task-canvas-dock"
            className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 px-2 py-1.5 rounded-sm border border-[#594238] bg-[#1D1411]/95 shadow-2xl whitespace-nowrap"
          >
            <Button
              variant={interactionTool === 'select' ? 'primary' : 'ghost'}
              size="xs"
              active={interactionTool === 'select'}
              themeSurface={false}
              aria-label="Select tool"
              title="Select & Marquee (S)"
              aria-pressed={interactionTool === 'select'}
              onClick={() => setInteractionTool('select')}
              className={`px-2 py-1.5 text-[11px] shrink-0 ${
                interactionTool === 'select'
                  ? 'bg-[#DF6B3B] border-transparent text-[#140D0B] font-semibold'
                  : 'text-[#D8CFC2] hover:bg-[#2C1E19] hover:text-[#F7F3EC]'
              }`}
            >
              <MousePointer2 className="w-3.5 h-3.5" />
            </Button>
            <Button
              variant={interactionTool === 'pan' ? 'primary' : 'ghost'}
              size="xs"
              active={interactionTool === 'pan'}
              themeSurface={false}
              aria-label="Hand pan tool"
              title="Pan Canvas (H)"
              aria-pressed={interactionTool === 'pan'}
              onClick={() => setInteractionTool('pan')}
              className={`px-2 py-1.5 text-[11px] shrink-0 ${
                interactionTool === 'pan'
                  ? 'bg-[#DF6B3B] border-transparent text-[#140D0B] font-semibold'
                  : 'text-[#D8CFC2] hover:bg-[#2C1E19] hover:text-[#F7F3EC]'
              }`}
            >
              <Hand className="w-3.5 h-3.5" />
            </Button>

            <span aria-hidden="true" className="w-px h-5 bg-[#433129] mx-0.5 shrink-0" />

            <Button
              variant="ghost"
              size="xs"
              themeSurface={false}
              aria-label="Add sticky note"
              title="Sticky Note"
              data-testid="dock-add-sticky-note"
              onClick={() => {
                const p = getViewportCenterFlowPosition({ width: 220, height: 164 });
                handleAddStickyNoteAt(p.x, p.y);
              }}
              className="gap-1.5 px-2 py-1.5 text-[11px] font-normal text-[var(--atax-theme-text)] shrink-0 whitespace-nowrap"
            >
              <StickyNote className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              <span>Note</span>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              themeSurface={false}
              aria-label="Add frame box"
              title="Context Frame"
              data-testid="dock-add-frame"
              onClick={() => {
                const p = getViewportCenterFlowPosition({ width: 480, height: 300 });
                handleAddGroupingBoxAt(p.x, p.y);
              }}
              className="gap-1.5 px-2 py-1.5 text-[11px] font-normal text-[var(--atax-theme-text)] shrink-0 whitespace-nowrap"
            >
              <Square className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              <span>Frame</span>
            </Button>
            {focusedTaskForInternals && (
              <Button
                variant="ghost"
                size="xs"
                themeSurface={false}
                aria-label="Add task variable"
                title="Task Variable"
                data-testid="dock-add-variable"
                onClick={() => {
                  const taskScope = `visions:task:${focusedTaskForInternals.id}`;
                  const existingCount = getVariableDefinitionsForScopes(objectVariables, [
                    taskScope,
                  ]).length;
                  setVarCreateDialog({
                    ownerScope: 'task',
                    ownerId: focusedTaskForInternals.id,
                    name: `task_var_${existingCount + 1}`,
                    valueType: 'string',
                    initialValue: '',
                  });
                }}
                className="gap-1.5 px-2 py-1.5 text-[11px] font-normal text-[var(--atax-theme-text)] shrink-0 whitespace-nowrap"
              >
                <Box className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                <span>Var</span>
              </Button>
            )}
            <Button
              variant="ghost"
              size="xs"
              themeSurface={false}
              aria-label="Add eval gate"
              title="Eval Gate"
              data-testid="dock-add-eval"
              onClick={() => {
                const p = getViewportCenterFlowPosition(EVAL_NODE_SIZE);
                handleAddEvalNodeAt(p.x, p.y);
              }}
              className="gap-1.5 px-2 py-1.5 text-[11px] font-normal text-[var(--atax-theme-text)] shrink-0 whitespace-nowrap"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              <span>Eval</span>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              themeSurface={false}
              aria-label="Add script node"
              title="JavaScript Script Node"
              data-testid="dock-add-script"
              onClick={() => {
                const p = getViewportCenterFlowPosition(SCRIPT_NODE_SIZE);
                handleAddScriptNodeAt(p.x, p.y);
              }}
              className="gap-1.5 px-2 py-1.5 text-[11px] font-normal text-[var(--atax-theme-text)] shrink-0 whitespace-nowrap"
            >
              <Code2 className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              <span>Script</span>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              themeSurface={false}
              aria-label="Add branch router"
              title="Branch Node"
              data-testid="dock-add-branch"
              onClick={() => {
                const p = getViewportCenterFlowPosition(BRANCHING_NODE_SIZE);
                handleAddBranchingNodeAt('single_in_multi_out', p.x, p.y);
              }}
              className="gap-1.5 px-2 py-1.5 text-[11px] font-normal text-[var(--atax-theme-text)] shrink-0 whitespace-nowrap"
            >
              <GitBranch className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              <span>Branch</span>
            </Button>

            <div className="relative shrink-0">
              <Button
                variant="ghost"
                size="xs"
                active={dockCapabilityMenuOpen}
                themeSurface={false}
                aria-label="Attach capability"
                title="Attach Capability"
                aria-expanded={dockCapabilityMenuOpen}
                data-testid="dock-add-capability"
                onClick={() => setDockCapabilityMenuOpen((prev) => !prev)}
                className="gap-1.5 px-2 py-1.5 text-[11px] font-normal text-[var(--atax-theme-text)] shrink-0 whitespace-nowrap"
              >
                <Cpu className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                <span>Capability</span>
              </Button>
              {dockCapabilityMenuOpen && (
                <div
                  role="menu"
                  aria-label="Attach capability to task"
                  className="absolute bottom-full right-0 mb-2 w-64 max-h-60 overflow-y-auto bg-[#1B120F] border border-[#594238] rounded-sm shadow-2xl p-1.5 space-y-0.5 text-left"
                >
                  {capabilities.length === 0 ? (
                    <div className="px-2 py-2 font-mono text-[11px] text-[#B9AA9D]">
                      No capabilities loaded
                    </div>
                  ) : (
                    capabilities.map((cap) => (
                      <Button
                        key={cap.id}
                        variant="menuItem"
                        size="none"
                        fullWidth
                        role="menuitem"
                        onClick={() => {
                          const p = getViewportCenterFlowPosition(ATTACHED_CAPABILITY_NODE_SIZE);
                          handleAttachCapabilityAt(cap, p.x, p.y);
                        }}
                        className="px-2 py-1.5 rounded-xs hover:bg-[#2C1E19] text-[#F7F3EC] font-mono text-[11px] truncate font-normal"
                        title={cap.description || cap.name}
                      >
                        {cap.name}
                      </Button>
                    ))
                  )}
                </div>
              )}
            </div>

            <span aria-hidden="true" className="w-px h-5 bg-[#433129] mx-0.5 shrink-0" />

            {focusedTaskForInternals?.executionActorType === 'human' && (
              <Button
                variant="success"
                size="xs"
                themeSurface={false}
                data-testid="dock-run-task-workflow"
                aria-label="Run task node workflow"
                title="Run Human Task Node Workflow (Code Mode)"
                disabled={runningTaskWorkflow}
                onClick={() => void handleRunTaskWorkflow()}
                className="gap-1.5 px-2.5 py-1.5 text-[11px] font-mono font-bold uppercase shrink-0 whitespace-nowrap"
              >
                <Play className="w-3 h-3 fill-current" />
                <span>{runningTaskWorkflow ? 'Running…' : 'Run Flow'}</span>
              </Button>
            )}
            <Button
              variant="ghost"
              size="xs"
              themeSurface={false}
              data-testid="dock-view-compiled-js"
              aria-label="View compiled JS workflow"
              title="Inspect Compiled Code Mode JavaScript"
              onClick={handleOpenCompiledTaskCode}
              className="gap-1.5 px-2 py-1.5 text-[11px] font-normal text-[var(--atax-theme-text)] shrink-0 whitespace-nowrap"
            >
              <FileCode2 className="w-3.5 h-3.5 text-[#34D399]" />
              <span>JS</span>
            </Button>

            <span aria-hidden="true" className="w-px h-5 bg-[#433129] mx-0.5 shrink-0" />

            <IconButton
              label="Fit task workspace to screen"
              title="Fit View"
              size="iconSm"
              variant="ghost"
              themeSurface={false}
              onClick={() => fitView({ padding: 0.22, duration: 200, maxZoom: 1.1 })}
              className="text-[#D8CFC2] hover:bg-[#2C1E19] hover:text-[#F7F3EC] shrink-0"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </IconButton>
          </div>
        )}

        <GraphContextMenu
          menu={contextMenu}
          domainAddLabel={domainAddConfig.label}
          domainAddMode={domainAddConfig.mode}
          scopedVariablesInScope={availableScopedVars}
          parentPortVariables={parentPortVars}
          capabilities={capabilities}
          workflows={workflows}
          onClose={() => setContextMenu(null)}
          onAddDomainNode={handleAddDomainNodeAt}
          onAddAgentTask={handleAddAgentTaskAt}
          onAddHumanTask={handleAddHumanTaskAt}
          onAddBranchingNode={handleAddBranchingNodeAt}
          onAddStickyNote={handleAddStickyNoteAt}
          onAddGroupingBox={handleAddGroupingBoxAt}
          onAddEvalNode={handleAddEvalNodeAt}
          onAddScriptNode={navScope.level === 'task' ? handleAddScriptNodeAt : undefined}
          onSpawnScopedVariable={handleSpawnScopedVariableAt}
          onSelectSpawnOption={handleSelectSpawnOption}
          onInspectNode={(nodeId) => selectNodeById(nodeId)}
          onDeleteNode={handleDeleteNode}
          onResetNodePosition={handleResetSingleNodePosition}
          onDeleteEdge={handleDeleteCustomEdge}
        />

        {connectionWarning && (
          <div
            role="alert"
            className="absolute top-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 bg-[#7F1D1D] border border-[#F87171] text-[#FEE2E2] px-3 py-1.5 rounded-xs font-mono text-xs shadow-lg"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{connectionWarning}</span>
            <IconButton
              label="Dismiss connection warning"
              size="icon2xs"
              variant="ghost"
              onClick={() => setConnectionWarning(null)}
              className="ml-1 w-auto h-auto p-0 text-[#FEE2E2] hover:text-white hover:bg-transparent"
            >
              <X className="w-3.5 h-3.5" />
            </IconButton>
          </div>
        )}

        {/* Empty Nested Level State */}
        {!loading && !hasVisibleNodes && (
          <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
            <div className="pointer-events-auto border border-[#433129] bg-[#1D1411] px-6 py-5 rounded-sm text-center space-y-3 max-w-md shadow-2xl">
              <div className="font-display text-base font-semibold text-[#F7F3EC]">
                {navScope.level === 'vision'
                  ? 'No Goals Inside This Vision'
                  : navScope.level === 'goal'
                  ? 'No Tasks Inside This Goal'
                  : navScope.level === 'task'
                  ? 'Task Workspace Empty'
                  : navScope.level === 'system'
                  ? 'No Subsystems Inside This System'
                  : navScope.level === 'subsystem'
                  ? 'No Internal Subsystems Inside This Subsystem'
                  : 'No Visions Recorded'}
              </div>
              {navScope.level !== 'root' && (
                <div className="flex items-center justify-center gap-2 pt-1">
                  <IconButton
                    label="Go Back"
                    size="icon"
                    variant="secondary"
                    themeSurface={false}
                    onClick={handleBack}
                    className="bg-[#2A1D18] hover:bg-[#3A2821] border-[#594238] text-[#F7F3EC]"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </IconButton>
                  <IconButton
                    label="View Details"
                    size="icon"
                    variant="primary"
                    themeSurface={false}
                    onClick={handleInspectCurrentScope}
                    className="bg-[#C83214] hover:bg-[#E04819] border-transparent text-[#F7F3EC]"
                  >
                    <Info className="w-4 h-4" />
                  </IconButton>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Sidebar Detail & Editor Panel */}
        {activeSelectedItem && (
          <aside
            data-theme-surface="panel"
            aria-label="Vision, Goal, Task or Branching node details"
            className="absolute top-4 right-4 bottom-4 w-full max-w-sm z-30 bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text)] border border-[var(--atax-theme-node-border)] shadow-2xl flex flex-col overflow-hidden rounded-sm"
          >
            <div className="px-5 py-4 border-b border-[var(--atax-theme-node-border)] flex items-center justify-between gap-3 bg-[var(--atax-theme-canvas-panel-strong)]">
              <div className="min-w-0 flex items-center gap-2.5">
                {(activeSelectedItem.kind === 'vision' ||
                  activeSelectedItem.kind === 'goal' ||
                  activeSelectedItem.kind === 'task' ||
                  activeSelectedItem.kind === 'system' ||
                  activeSelectedItem.kind === 'subsystem') && (
                  <StatusLed
                    status={activeSelectedItem.data.status}
                    leaseState={
                      activeSelectedItem.kind === 'task'
                        ? activeSelectedItem.data.occupancy.leaseState
                        : undefined
                    }
                  />
                )}
                <h2 className="atax-text-h2 text-lg tracking-tight text-[var(--atax-theme-text)] truncate">
                  {activeSelectedItem.kind === 'edge'
                    ? activeSelectedItem.data.label || 'Flow Edge'
                    : activeSelectedItem.kind === 'sticky_note'
                      ? activeSelectedItem.data.name || 'Sticky Note'
                      : activeSelectedItem.kind === 'object_variable'
                        ? activeSelectedItem.data.name
                        : activeSelectedItem.data.title}
                </h2>
              </div>
              <IconButton
                label="Close Details"
                tooltipSide="left"
                onClick={() => setSelectedItem(null)}
              >
                <X className="w-4 h-4" />
              </IconButton>
            </div>

            {activeSelectedItem.kind === 'sticky_note' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs font-mono text-[var(--atax-theme-text)]">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                    Note Name
                  </span>
                  <TextInput
                    type="text"
                    aria-label="Sticky note inspector name"
                    value={activeSelectedItem.data.name || ''}
                    disabled={Boolean(activeSelectedItem.data.readOnly || activeSelectedItem.data.isProxy || activeSelectedItem.data.isHeartbeat)}
                    onChange={(e) => handleUpdateNoteName(activeSelectedItem.data.id, e.target.value)}
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  />
                </label>

                <div
                  className="pt-2 border-t border-[var(--atax-theme-node-border)] space-y-2"
                  data-testid={`sticky-domain-tags-${activeSelectedItem.data.id}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                      Domain Tags (Positions &amp; Distorts 64D Fabric)
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(activeSelectedItem.data.domainTags || []).map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() =>
                          handleUpdateNoteDomainTags(
                            activeSelectedItem.data.id,
                            (activeSelectedItem.data.domainTags || []).filter((t) => t !== tag)
                          )
                        }
                        title={`Remove domain tag ${tag}`}
                        className="rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] px-2 py-0.5 font-mono text-[10px] text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)]"
                      >
                        {tag} ×
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <TextInput
                      type="text"
                      aria-label="sticky domain tag"
                      placeholder="dog, cat, security…"
                      value={domainTagInput}
                      onChange={(e) => setDomainTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          const existing = activeSelectedItem.data.domainTags || [];
                          const additions = domainTagInput
                            .split(',')
                            .map((t) => t.trim().toLowerCase())
                            .filter((t) => Boolean(t) && !existing.includes(t));
                          setDomainTagInput('');
                          if (additions.length > 0) {
                            handleUpdateNoteDomainTags(activeSelectedItem.data.id, [...existing, ...additions]);
                          }
                        }
                      }}
                      className="min-w-0 flex-1 px-2 py-1 rounded-xs font-mono text-[11px]"
                    />
                    <Button
                      variant="secondary"
                      size="xs"
                      themeSurface={false}
                      onClick={() => {
                        const existing = activeSelectedItem.data.domainTags || [];
                        const additions = domainTagInput
                          .split(',')
                          .map((t) => t.trim().toLowerCase())
                          .filter((t) => Boolean(t) && !existing.includes(t));
                        setDomainTagInput('');
                        if (additions.length > 0) {
                          handleUpdateNoteDomainTags(activeSelectedItem.data.id, [...existing, ...additions]);
                        }
                      }}
                      className="px-2 py-1 font-mono text-[10px] shrink-0"
                    >
                      + Add
                    </Button>
                  </div>
                </div>

                {!activeSelectedItem.data.readOnly && !activeSelectedItem.data.isProxy && !activeSelectedItem.data.isHeartbeat && (
                  <Button
                    variant="danger"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label="Delete selected sticky note"
                    title="Delete sticky note"
                    onClick={() => handleDeleteNote(activeSelectedItem.data.id)}
                    className="p-2 bg-[#B91C1C] hover:bg-[#991B1B] border-transparent text-[#FEF2F2]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </div>
            )}

            {activeSelectedItem.kind === 'edge' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
                <div className="bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] px-2.5 py-2 rounded-xs font-mono text-[11px] truncate text-[var(--atax-theme-text)]">
                  {activeSelectedItem.data.source} → {activeSelectedItem.data.target}
                </div>
                <TextInput
                  type="text"
                  aria-label="Edge label"
                  placeholder="Edge label"
                  value={activeSelectedItem.data.label || ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomEdges((prev) => {
                      const next = prev.map((ce) =>
                        ce.id === activeSelectedItem.data.id ? { ...ce, label: val } : ce
                      );
                      saveCustomEdges(next);
                      return next;
                    });
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xs font-mono text-xs"
                />
                {(() => {
                  const liveTrace =
                    focusedTaskForInternals
                      ? taskWorkflowRuns[focusedTaskForInternals.id]?.wireTraces[activeSelectedItem.data.id]
                      : null;
                  const payload = liveTrace?.serializedValue ?? activeSelectedItem.data.lastPayload ?? null;
                  const status = liveTrace?.status ?? activeSelectedItem.data.lastStatus ?? null;
                  const passedAt = liveTrace?.passedAt ?? activeSelectedItem.data.lastPassedAt ?? null;
                  return (
                    <div
                      data-testid="edge-inspector-wire-data"
                      className="space-y-1.5 pt-2 border-t border-[var(--atax-theme-node-border)] font-mono"
                    >
                      <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                        <span>Last Passed Wire Data</span>
                        {status && (
                          <span
                            className={`px-1.5 py-px rounded-xs text-[9px] font-bold ${
                              status === 'ok'
                                ? 'bg-[#064E3B] text-[#6EE7B7]'
                                : 'bg-[#7F1D1D] text-[#FECACA]'
                            }`}
                          >
                            {status}
                          </span>
                        )}
                      </div>
                      {passedAt && (
                        <div className="text-[10px] text-[var(--atax-theme-text-muted)]">
                          Captured: {new Date(passedAt).toLocaleString()}
                        </div>
                      )}
                      {liveTrace?.error ? (
                        <div className="p-2 rounded-xs bg-[#2A0E0E] border border-[#F87171]/40 text-[#FCA5A5] text-[10px] break-words">
                          {liveTrace.error}
                        </div>
                      ) : payload !== null ? (
                        <pre className="p-2.5 rounded-xs bg-[#090F0D] border border-white/10 text-[#6EE7B7] text-[10px] max-h-48 overflow-auto whitespace-pre-wrap break-all select-text">
                          {payload}
                        </pre>
                      ) : (
                        <div className="p-2 rounded-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[10px] text-[var(--atax-theme-text-muted)] italic">
                          No data passed on this wire yet. Run the task workflow to inspect live payloads.
                        </div>
                      )}
                    </div>
                  );
                })()}
                <Button
                  variant="danger"
                  size="sm"
                  fullWidth
                  themeSurface={false}
                  aria-label="Delete connection"
                  title="Delete connection"
                  onClick={() => handleDeleteCustomEdge(activeSelectedItem.data.id)}
                  className="p-2 bg-[#B91C1C] hover:bg-[#991B1B] border-transparent text-[#FEF2F2]"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            )}

            {activeSelectedItem.kind === 'branching' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs text-[var(--atax-theme-text)]">
                <div className="flex items-center gap-2 border-b border-[var(--atax-theme-node-border)] pb-2">
                  {activeSelectedItem.data.kind === 'multi_in_single_out' ? (
                    <GitMerge className="w-4 h-4 text-[var(--atax-theme-accent)]" />
                  ) : activeSelectedItem.data.kind === 'single_in_multi_out' ? (
                    <GitBranch className="w-4 h-4 text-[var(--atax-theme-accent)]" />
                  ) : (
                    <Split className="w-4 h-4 text-[var(--atax-theme-accent)]" />
                  )}
                </div>

                <label className="flex flex-col gap-1 font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Title</span>
                  <TextInput
                    type="text"
                    aria-label="Branching node title"
                    value={activeSelectedItem.data.title}
                    onChange={(e) =>
                      updateBranchingNodeField(activeSelectedItem.data.id, { title: e.target.value })
                    }
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  />
                </label>

                <label className="flex flex-col gap-1 font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Rule</span>
                  <TextInput
                    type="text"
                    aria-label="Branching node rule"
                    value={activeSelectedItem.data.rule}
                    onChange={(e) =>
                      updateBranchingNodeField(activeSelectedItem.data.id, { rule: e.target.value })
                    }
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  />
                </label>

                <label className="flex flex-col gap-1 font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                    Ports
                  </span>
                  <SelectInput
                    aria-label="Branching port count"
                    value={activeSelectedItem.data.portCount}
                    onChange={(e) => {
                      const nextCount = Number(e.target.value);
                      const defaults = defaultPortLabelsForBranching(
                        activeSelectedItem.data.kind,
                        nextCount
                      );
                      const mergedLabels = defaults.map(
                        (def, i) => activeSelectedItem.data.portLabels[i] || def
                      );
                      updateBranchingNodeField(activeSelectedItem.data.id, {
                        portCount: nextCount,
                        portLabels: mergedLabels,
                      });
                    }}
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  >
                    <option value={2}>2</option>
                    <option value={3}>3</option>
                    <option value={4}>4</option>
                  </SelectInput>
                </label>

                <div className="grid grid-cols-2 gap-1.5 font-mono">
                  {activeSelectedItem.data.portLabels
                    .slice(0, activeSelectedItem.data.portCount)
                    .map((lbl, idx) => (
                      <TextInput
                        key={`port-lbl-${idx}`}
                        type="text"
                        aria-label={`Port ${idx + 1} label`}
                        value={lbl}
                        onChange={(e) => {
                          const updated = [...activeSelectedItem.data.portLabels];
                          updated[idx] = e.target.value;
                          updateBranchingNodeField(activeSelectedItem.data.id, {
                            portLabels: updated,
                          });
                        }}
                        className="px-2 py-1 rounded-xs text-[11px]"
                      />
                    ))}
                </div>

                {renderSidebarAppearanceAndDeadline(
                  activeSelectedItem.data.id,
                  activeSelectedItem.data.kind,
                  { showDeadline: false }
                )}

                <div className="pt-2 border-t border-[var(--atax-theme-node-border)]">
                  <Button
                    variant="danger"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label="Delete branching node"
                    title="Delete branching node"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="p-2 bg-[#B91C1C] hover:bg-[#991B1B] border-transparent text-[#FEF2F2]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            )}

            {activeSelectedItem.kind === 'object_variable' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs font-mono text-[var(--atax-theme-text)]">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Name</span>
                  <TextInput
                    type="text"
                    aria-label="Variable name"
                    value={activeSelectedItem.data.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setObjectVariables((prev) => {
                        const next = prev.map((v) =>
                          v.id === activeSelectedItem.data.id ? { ...v, name: val } : v
                        );
                        saveObjectVariables(next);
                        return next;
                      });
                    }}
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Type</span>
                  <SelectInput
                    aria-label="Variable type"
                    value={activeSelectedItem.data.valueType}
                    onChange={(e) => {
                      const val = e.target.value as PortDataType;
                      setObjectVariables((prev) => {
                        const next = prev.map((v) =>
                          v.id === activeSelectedItem.data.id ? { ...v, valueType: val } : v
                        );
                        saveObjectVariables(next);
                        return next;
                      });
                    }}
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  >
                    <option value="string">string</option>
                    <option value="number">number</option>
                    <option value="boolean">boolean</option>
                    <option value="json">json</option>
                    <option value="artifact">artifact</option>
                    <option value="list">list</option>
                  </SelectInput>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Value</span>
                  <TextAreaInput
                    rows={3}
                    aria-label="Variable value"
                    value={activeSelectedItem.data.value}
                    onChange={(e) =>
                      handleUpdateObjectValue(activeSelectedItem.data.id, e.target.value)
                    }
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  />
                </label>
                {renderSidebarAppearanceAndDeadline(
                  activeSelectedItem.data.id,
                  'object_variable',
                  { showDeadline: false }
                )}
                {!(
                  navScope.level === 'task' &&
                  isProjectedTaskInternalNodeId(activeSelectedItem.data.id, navScope.taskId)
                ) && (
                  <Button
                    variant="danger"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label="Delete variable"
                    title="Delete variable"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="p-2 bg-[#B91C1C] hover:bg-[#991B1B] border-transparent text-[#FEF2F2]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </div>
            )}

            {activeSelectedItem.kind === 'field_break' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs font-mono text-[var(--atax-theme-text)]">
                <div className="flex items-center justify-between gap-2 border-b border-[var(--atax-theme-node-border)] pb-2">
                  {activeSelectedItem.data.direction === 'break_output' ? (
                    <Split className="w-4 h-4 text-[var(--atax-theme-accent)]" aria-label="Break Getter" />
                  ) : (
                    <GitMerge className="w-4 h-4 text-[var(--atax-theme-accent)]" aria-label="Assemble Setter" />
                  )}
                  <span className="px-1.5 py-0.5 rounded-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-accent)] text-[10px] uppercase">
                    {activeSelectedItem.data.parentType}
                  </span>
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Title</span>
                  <TextInput
                    type="text"
                    aria-label="Field break node title"
                    value={activeSelectedItem.data.title}
                    onChange={(e) =>
                      updateFieldBreakNode(activeSelectedItem.data.id, { title: e.target.value })
                    }
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  />
                </label>

                {(() => {
                  const linkedSchema = activeSelectedItem.data.sourceVariableId
                    ? resolveLiveSchemaFieldsForVariable({
                        nodeId: activeSelectedItem.data.sourceVariableId,
                        allVariables: objectVariables,
                        availableVariables: allAvailableSpawnVars,
                      })
                    : null;
                  const definedFields = linkedSchema?.schemaFields || [];
                  const activeIds = new Set(activeSelectedItem.data.fields.map((f) => f.id));

                  if (definedFields.length > 0) {
                    return (
                      <div className="space-y-2" data-testid="field-break-defined-selector">
                        <div className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                          {activeSelectedItem.data.fields.length}/{definedFields.length}
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {definedFields.map((field) => {
                            const included = activeIds.has(field.id);
                            const isLastSelected =
                              included && activeSelectedItem.data.fields.length <= 1;
                            return (
                              <Button
                                key={field.id}
                                variant={included ? 'secondary' : 'default'}
                                size="none"
                                themeSurface={false}
                                role="checkbox"
                                aria-checked={included}
                                disabled={isLastSelected}
                                data-testid={`inspector-toggle-defined-field-${field.id}`}
                                onClick={() => {
                                  if (isLastSelected) return;
                                  const nextFields = included
                                    ? activeSelectedItem.data.fields.filter(
                                        (item) => item.id !== field.id
                                      )
                                    : definedFields.filter(
                                        (df) => df.id === field.id || activeIds.has(df.id)
                                      );
                                  updateFieldBreakNode(activeSelectedItem.data.id, {
                                    fields: nextFields,
                                  });
                                }}
                                className={`justify-between gap-1.5 p-2 rounded-xs text-left disabled:cursor-not-allowed ${
                                  included
                                    ? 'bg-[var(--atax-theme-canvas-panel-strong)] border-[var(--atax-theme-accent)] text-[var(--atax-theme-text)]'
                                    : 'bg-[var(--atax-theme-canvas)] border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)] opacity-75 hover:opacity-100'
                                }`}
                              >
                                <span className="font-mono text-[11px] font-bold truncate">
                                  {field.name}
                                </span>
                                <span className="px-1 py-px rounded-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-accent)] font-mono text-[8px] uppercase shrink-0">
                                  {field.valueType}
                                </span>
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div className="space-y-1.5">
                      {activeSelectedItem.data.fields.map((field) => (
                        <div
                          key={field.id}
                          className="flex items-center justify-between gap-1.5 bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] px-2 py-1.5 rounded-xs"
                        >
                          <span className="font-bold text-[var(--atax-theme-text)] truncate">{field.name}</span>
                          <span className="px-1 py-px rounded-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-accent)] text-[8px] uppercase shrink-0">
                            {field.valueType}
                          </span>
                        </div>
                      ))}
                    </div>
                  );
                })()}

                {renderSidebarAppearanceAndDeadline(
                  activeSelectedItem.data.id,
                  'field_break',
                  { showDeadline: false }
                )}

                <Button
                  variant="danger"
                  size="sm"
                  fullWidth
                  themeSurface={false}
                  aria-label="Delete field break node"
                  title="Delete field break node"
                  onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                  className="p-2 bg-[#B91C1C] hover:bg-[#991B1B] border-transparent text-[#FEF2F2]"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            )}

            {activeSelectedItem.kind === 'eval_node' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs font-mono text-[var(--atax-theme-text)]">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Title</span>
                  <TextInput
                    type="text"
                    aria-label="Eval title"
                    value={activeSelectedItem.data.title}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEvalNodes((prev) => {
                        const next = prev.map((en) =>
                          en.id === activeSelectedItem.data.id ? { ...en, title: val } : en
                        );
                        saveEvalNodes(next);
                        return next;
                      });
                    }}
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Type</span>
                  <SelectInput
                    aria-label="Eval source type"
                    value={activeSelectedItem.data.sourceType}
                    onChange={(e) => {
                      const val = e.target.value as PortDataType;
                      setEvalNodes((prev) => {
                        const next = prev.map((en) =>
                          en.id === activeSelectedItem.data.id ? { ...en, sourceType: val } : en
                        );
                        saveEvalNodes(next);
                        return next;
                      });
                    }}
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  >
                    <option value="string">string</option>
                    <option value="number">number</option>
                    <option value="boolean">boolean</option>
                    <option value="json">json</option>
                    <option value="artifact">artifact</option>
                    <option value="list">list</option>
                    <option value="any">any</option>
                  </SelectInput>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Target</span>
                  <TextInput
                    type="text"
                    aria-label="Expected target value"
                    value={activeSelectedItem.data.expectedValue}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEvalNodes((prev) => {
                        const next = prev.map((en) =>
                          en.id === activeSelectedItem.data.id ? { ...en, expectedValue: val } : en
                        );
                        saveEvalNodes(next);
                        return next;
                      });
                    }}
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Predicate</span>
                  <TextInput
                    type="text"
                    aria-label="Evaluator predicate"
                    value={activeSelectedItem.data.evaluatorScript}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEvalNodes((prev) => {
                        const next = prev.map((en) =>
                          en.id === activeSelectedItem.data.id ? { ...en, evaluatorScript: val } : en
                        );
                        saveEvalNodes(next);
                        return next;
                      });
                    }}
                    placeholder="equals | nonempty | contains:text | regex:pattern | gt:0"
                    className="px-2.5 py-1.5 rounded-xs text-xs"
                  />
                </label>
                {renderSidebarAppearanceAndDeadline(
                  activeSelectedItem.data.id,
                  'eval_node',
                  { showDeadline: false }
                )}
                {!(
                  navScope.level === 'task' &&
                  isProjectedTaskInternalNodeId(activeSelectedItem.data.id, navScope.taskId)
                ) && (
                  <Button
                    variant="danger"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label="Delete eval gate"
                    title="Delete eval gate"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="p-2 bg-[#B91C1C] hover:bg-[#991B1B] border-transparent text-[#FEF2F2]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </div>
            )}

            {activeSelectedItem.kind === 'vision' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs text-[var(--atax-theme-text)]">
                {activeSelectedItem.isCustom && (
                  <div className="space-y-2 bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2.5 rounded-xs font-mono">
                    <TextInput
                      type="text"
                      aria-label="Vision title"
                      value={activeSelectedItem.data.title}
                      onChange={(e) =>
                        updateCustomDomainField(activeSelectedItem.data.id, {
                          title: e.target.value,
                        })
                      }
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                    <TextAreaInput
                      rows={2}
                      aria-label="Vision description"
                      value={activeSelectedItem.data.description}
                      onChange={(e) =>
                        updateCustomDomainField(activeSelectedItem.data.id, {
                          description: e.target.value,
                        })
                      }
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                  </div>
                )}
                <NodePortFieldsSection
                  nodeId={activeSelectedItem.data.id}
                  nodeTitle={activeSelectedItem.data.title}
                  scopeLevel="vision"
                  inputType={activeSelectedItem.data.inputType || 'string'}
                  outputType={activeSelectedItem.data.outputType || 'string'}
                  inputFields={activeSelectedItem.data.inputFields || []}
                  outputFields={activeSelectedItem.data.outputFields || []}
                  isInsideOwnerGraph={
                    scopeKey === getEncompassedScopeKey('vision', activeSelectedItem.data.id)
                  }
                  onChangePortType={(dir, nextType) =>
                    updateNodePortType(activeSelectedItem.data.id, dir, nextType)
                  }
                  onOpenFieldDialog={(dlg) => setNodeFieldDialog(dlg)}
                  onDeleteField={(dir, fieldId) => {
                    const baseFields =
                      dir === 'input'
                        ? activeSelectedItem.data.inputFields || []
                        : activeSelectedItem.data.outputFields || [];
                    const portType =
                      dir === 'input'
                        ? activeSelectedItem.data.inputType || 'string'
                        : activeSelectedItem.data.outputType || 'string';
                    updateNodePortSchema(activeSelectedItem.data.id, dir, baseFields, portType, (prev) =>
                      removePortField(prev, fieldId)
                    );
                  }}
                  onSpawnPortNode={(dir) => {
                    const portVar = buildParentPortVariables({
                      navLevel: 'vision',
                      parentNode: activeSelectedItem.data,
                      existingVariables: objectVariables,
                    }).find((pv) => pv.portBinding === dir);
                    if (portVar) {
                      handleSpawnScopedVariableAt(
                        portVar,
                        dir === 'input' ? 'get' : 'set',
                        dir === 'input' ? 220 : 280,
                        220
                      );
                    }
                  }}
                />
                {!activeSelectedItem.isCustom && activeSelectedItem.data.description && (
                  <p className="text-xs text-[var(--atax-theme-text)] leading-snug">
                    {activeSelectedItem.data.description}
                  </p>
                )}
                {!(
                  navScope.level === 'vision' && navScope.visionId === activeSelectedItem.data.id
                ) && (
                  <Button
                    variant="success"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label="Open goals inside vision"
                    title="Open goals inside vision"
                    onClick={() => enterVision(activeSelectedItem.data.id)}
                    className="p-2 bg-[#0F5132] hover:bg-[#146C43] border-transparent text-[#ECFDF5] font-medium"
                  >
                    <FolderOpen className="w-4 h-4" />
                  </Button>
                )}
                <Button
                  variant="primary"
                  size="sm"
                  fullWidth
                  themeSurface={false}
                  data-testid="convert-vision-to-system-btn"
                  aria-label="Convert to System"
                  title="Convert this Vision hierarchy into a System backed by a repository"
                  onClick={() =>
                    setConvertVisionDialog({
                      vision: activeSelectedItem.data,
                      storageMode: 'external_app',
                      repository: '',
                      branch: 'main',
                      topology: 'monorepo',
                      path: '',
                      subsystemRepoOverrides: {},
                      submitting: false,
                      error: null,
                    })
                  }
                  className="gap-1.5 p-2 bg-[#C83214] hover:bg-[#E04819] border-transparent text-[#F7F3EC] font-mono text-xs"
                >
                  <Cpu className="w-4 h-4" />
                  <span>Convert to System</span>
                </Button>
                {renderScopedVarsTileSection('vision', activeSelectedItem.data.id, () =>
                  enterVision(activeSelectedItem.data.id)
                )}
                {renderWorkSocketDomainTagsSection(
                  'vision',
                  activeSelectedItem.data.id,
                  activeSelectedItem.data.domainTags
                )}
                {(() => {
                  const currentVision = activeSelectedItem.data;
                  const coord = projectDomainTagsTo3D(resolveVisionTagEntries(currentVision));
                  const pos2d = projectSemanticCoordinateTo2D(coord);
                  const peers = (substrateData?.visions || [])
                    .filter((v) => v.id !== currentVision.id)
                    .map((peer) => ({
                      peer,
                      sim: computeVisionSimilarity(currentVision, peer),
                    }))
                    .filter((entry) => entry.sim.aggregate > 0.05)
                    .sort((a, b) => b.sim.aggregate - a.sim.aggregate)
                    .slice(0, 4);
                  const attachedIds = [
                    ...attachedCapabilities
                      .filter((a) => a.scopeKey === scopeKey)
                      .filter((a) =>
                        customEdges.some(
                          (ce) => ce.scopeKey === scopeKey && ce.source === a.id && ce.target === currentVision.id
                        )
                      )
                      .map((a) => a.targetId),
                  ];
                  const fabricSuggestions = suggestCapabilitiesAndWorkflowsInFabric(
                    currentVision,
                    capabilities,
                    [],
                    activeSemanticFabric,
                    { attachedIds, includeWorkflows: false, minScore: 0.08, limit: 5 }
                  );
                  const capSuggestions = fabricSuggestions.map((item) => ({
                    capabilityId: item.targetId,
                    capabilitySlug: item.slug,
                    capabilityName: item.name,
                    description: item.description,
                    score: item.score,
                    domainSimilarity: item.baseScore,
                    sharedTags: item.matchedTags,
                    matchedTerms: item.fabricMatchedTags,
                    capabilityTags: item.candidateTags,
                    explanation: item.reason,
                    autoAttach: false as const,
                  }));
                  const visionPortals = semanticDistortion.portals.filter(
                    (p) => p.sourceId === currentVision.id || p.targetId === currentVision.id
                  );
                  const visionFaults = semanticDistortion.faultZones.filter(
                    (f) => f.sourceId === currentVision.id || f.targetId === currentVision.id
                  );
                  return (
                    <div
                      className="pt-2 border-t border-[var(--atax-theme-node-border)] space-y-3 font-mono"
                      data-testid="vision-semantic-vector-panel"
                    >
                      {visionPortals.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-cyan-400">
                            Wormhole Portals (Close in High-D, Far in 2D)
                          </div>
                          <div className="space-y-1">
                            {visionPortals.slice(0, 4).map((portal) => {
                              const peerId =
                                portal.sourceId === currentVision.id
                                  ? portal.targetId
                                  : portal.sourceId;
                              const peerTitle =
                                portal.sourceId === currentVision.id
                                  ? portal.targetTitle
                                  : portal.sourceTitle;
                              return (
                                <button
                                  key={portal.id}
                                  type="button"
                                  onClick={() =>
                                    handleJumpToSemantic2D({ x: 0, y: 0, nodeId: peerId })
                                  }
                                  className="w-full text-left px-2 py-1.5 rounded-xs border border-cyan-500/50 bg-cyan-950/30 hover:border-cyan-300 transition-colors"
                                >
                                  <div className="flex items-center justify-between gap-2 text-[11px] text-cyan-200">
                                    <span className="truncate">◉ {peerTitle}</span>
                                    <span className="shrink-0">
                                      {Math.round(portal.highDimSimilarity * 100)}%
                                    </span>
                                  </div>
                                  <div className="text-[9px] text-cyan-300/75">
                                    Teleport across {portal.distance2D}px · {portal.compressionRatio}× shortcut
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {visionFaults.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-amber-400">
                            Distance-Warp Faults (Close in 2D, Far in High-D)
                          </div>
                          <div className="space-y-1">
                            {visionFaults.slice(0, 4).map((fz) => {
                              const peerTitle =
                                fz.sourceId === currentVision.id
                                  ? fz.targetTitle
                                  : fz.sourceTitle;
                              return (
                                <div
                                  key={fz.id}
                                  className="px-2 py-1 rounded-xs border border-amber-500/40 bg-amber-950/25 text-[10px]"
                                >
                                  <div className="flex items-center justify-between gap-2 text-amber-200">
                                    <span className="truncate">{peerTitle}</span>
                                    <span className="font-semibold text-amber-300 shrink-0">
                                      ×{fz.distanceMultiplier} farther
                                    </span>
                                  </div>
                                  <div className="text-[9px] text-amber-300/75">
                                    2D {fz.distance2D}px · True high-D sim {Math.round(fz.highDimSimilarity * 100)}%
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                          <span>Vector Coordinates</span>
                          <span className="text-[9px]">{coord.projectionVersion}</span>
                        </div>
                        <div className="grid grid-cols-3 gap-1 text-[10px]">
                          <div className="px-1.5 py-1 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)]">
                            X {coord.x.toFixed(1)}
                          </div>
                          <div className="px-1.5 py-1 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)]">
                            Y {coord.y.toFixed(1)}
                          </div>
                          <div className="px-1.5 py-1 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)]">
                            Z {coord.z.toFixed(1)}
                          </div>
                        </div>
                        <div className="text-[9px] text-[var(--atax-theme-text-muted)]">
                          2D Projection: ({pos2d.x}, {pos2d.y})
                        </div>
                      </div>

                      {peers.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                            Nearest Visions (3D Similarity)
                          </div>
                          <div className="space-y-1">
                            {peers.map(({ peer, sim }) => (
                              <button
                                key={peer.id}
                                type="button"
                                onClick={() => {
                                  const p = projectSemanticCoordinateTo2D(
                                    projectDomainTagsTo3D(resolveVisionTagEntries(peer))
                                  );
                                  handleJumpToSemantic2D({ x: p.x, y: p.y, nodeId: peer.id });
                                }}
                                className="w-full text-left px-2 py-1.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] hover:border-[var(--atax-theme-accent)] transition-colors"
                              >
                                <div className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="truncate font-medium text-[var(--atax-theme-text)]">
                                    {peer.title}
                                  </span>
                                  <span className="text-[var(--atax-theme-accent)] shrink-0">
                                    {Math.round(sim.aggregate * 100)}%
                                  </span>
                                </div>
                                <div className="text-[9px] text-[var(--atax-theme-text-muted)]">
                                  In {sim.inputSimilarity !== null ? `${Math.round(sim.inputSimilarity * 100)}%` : '—'} · Out{' '}
                                  {sim.outputSimilarity !== null ? `${Math.round(sim.outputSimilarity * 100)}%` : '—'} · Dom{' '}
                                  {sim.domainSimilarity !== null ? `${Math.round(sim.domainSimilarity * 100)}%` : '—'}
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {capSuggestions.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                            Suggested Capabilities
                          </div>
                          <div className="space-y-1">
                            {capSuggestions.map((sug) => (
                              <div
                                key={sug.capabilityId}
                                className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)]"
                              >
                                <div className="min-w-0">
                                  <div className="text-[11px] truncate text-[var(--atax-theme-text)]">
                                    {sug.capabilityName}
                                  </div>
                                  <div className="text-[9px] truncate text-[var(--atax-theme-text-muted)]">
                                    {Math.round(sug.score * 100)}% · {sug.explanation}
                                  </div>
                                </div>
                                <Button
                                  variant="secondary"
                                  size="xs"
                                  themeSurface={false}
                                  onClick={() =>
                                    handleAttachSuggestedCapabilityToVision(currentVision.id, sug)
                                  }
                                  className="px-2 py-0.5 text-[10px] shrink-0"
                                >
                                  Attach
                                </Button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
                {renderSidebarAppearanceAndDeadline(activeSelectedItem.data.id, 'vision', {
                  defaultStart: activeSelectedItem.data.createdAt,
                  defaultDeadline: activeSelectedItem.data.deadlineAt,
                  status: activeSelectedItem.data.status,
                })}
                {activeSelectedItem.isCustom && (
                  <Button
                    variant="danger"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label="Delete custom vision"
                    title="Delete custom vision"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="p-2 bg-[#B91C1C] hover:bg-[#991B1B] border-transparent text-[#FEF2F2]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </div>
            )}

            {activeSelectedItem.kind === 'goal' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs text-[var(--atax-theme-text)]">
                {activeSelectedItem.isCustom && (
                  <div className="space-y-2 bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2.5 rounded-xs font-mono">
                    <TextInput
                      type="text"
                      aria-label="Goal title"
                      value={activeSelectedItem.data.title}
                      onChange={(e) =>
                        updateCustomDomainField(activeSelectedItem.data.id, {
                          title: e.target.value,
                        })
                      }
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                    <TextAreaInput
                      rows={2}
                      aria-label="Goal directive"
                      value={activeSelectedItem.data.description || ''}
                      onChange={(e) =>
                        updateCustomDomainField(activeSelectedItem.data.id, {
                          description: e.target.value,
                        })
                      }
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                  </div>
                )}
                <NodePortFieldsSection
                  nodeId={activeSelectedItem.data.id}
                  nodeTitle={activeSelectedItem.data.title}
                  scopeLevel="goal"
                  inputType={activeSelectedItem.data.inputType || 'string'}
                  outputType={activeSelectedItem.data.outputType || 'string'}
                  inputFields={activeSelectedItem.data.inputFields || []}
                  outputFields={activeSelectedItem.data.outputFields || []}
                  isInsideOwnerGraph={
                    scopeKey === getEncompassedScopeKey('goal', activeSelectedItem.data.id)
                  }
                  onChangePortType={(dir, nextType) =>
                    updateNodePortType(activeSelectedItem.data.id, dir, nextType)
                  }
                  onOpenFieldDialog={(dlg) => setNodeFieldDialog(dlg)}
                  onDeleteField={(dir, fieldId) => {
                    const baseFields =
                      dir === 'input'
                        ? activeSelectedItem.data.inputFields || []
                        : activeSelectedItem.data.outputFields || [];
                    const portType =
                      dir === 'input'
                        ? activeSelectedItem.data.inputType || 'string'
                        : activeSelectedItem.data.outputType || 'string';
                    updateNodePortSchema(activeSelectedItem.data.id, dir, baseFields, portType, (prev) =>
                      removePortField(prev, fieldId)
                    );
                  }}
                  onSpawnPortNode={(dir) => {
                    const portVar = buildParentPortVariables({
                      navLevel: 'goal',
                      parentNode: activeSelectedItem.data,
                      existingVariables: objectVariables,
                    }).find((pv) => pv.portBinding === dir);
                    if (portVar) {
                      handleSpawnScopedVariableAt(
                        portVar,
                        dir === 'input' ? 'get' : 'set',
                        dir === 'input' ? 220 : 280,
                        220
                      );
                    }
                  }}
                />
                {!activeSelectedItem.isCustom &&
                  activeSelectedItem.data.description &&
                  activeSelectedItem.data.description !== activeSelectedItem.data.title && (
                    <p className="text-xs text-[var(--atax-theme-text)] leading-snug">
                      {activeSelectedItem.data.description}
                    </p>
                  )}
                <div className="w-full h-1.5 bg-[var(--atax-theme-canvas)] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[var(--atax-theme-accent)]"
                    style={{ width: `${activeSelectedItem.data.progress}%` }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2 rounded-xs tabular-nums text-[var(--atax-theme-text)]">
                  <div className="truncate">
                    <span className="text-[var(--atax-theme-text-muted)]">P:</span>{' '}
                    <strong>{activeSelectedItem.data.priority.toFixed(2)}</strong>
                  </div>
                  <div className="truncate">
                    <span className="text-[var(--atax-theme-text-muted)]">N:</span>{' '}
                    <strong>{activeSelectedItem.data.blockerNotoriety}</strong>
                  </div>
                  {activeSelectedItem.data.systemKey && (
                    <div className="truncate col-span-2">
                      <strong>{activeSelectedItem.data.systemKey}</strong>
                    </div>
                  )}
                </div>
                {!(navScope.level === 'goal' && navScope.goalId === activeSelectedItem.data.id) && (
                  <Button
                    variant="warning"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label="Open tasks inside goal"
                    title="Open tasks inside goal"
                    onClick={() => enterGoal(activeSelectedItem.data.id)}
                    className="p-2 bg-[#B45309] hover:bg-[#92400E] border-transparent text-[#FEF3C7] font-medium"
                  >
                    <FolderOpen className="w-4 h-4" />
                  </Button>
                )}
                {renderScopedVarsTileSection('goal', activeSelectedItem.data.id, () =>
                  enterGoal(activeSelectedItem.data.id)
                )}
                {renderWorkSocketDomainTagsSection(
                  'goal',
                  activeSelectedItem.data.id,
                  activeSelectedItem.data.domainTags,
                  activeSelectedItem.data.visionId ? 'vision' : null,
                  activeSelectedItem.data.visionId ?? null
                )}
                {(() => {
                  const currentGoal = activeSelectedItem.data;
                  const nestedCoord = projectNestedSemanticTagsTo3D(
                    currentGoal.domainTags || [],
                    nestedParentTags,
                    { nodeSeed: currentGoal.id }
                  );
                  const pos2d = projectSemanticCoordinateTo2D(nestedCoord);
                  const goalPortals = semanticDistortion.portals.filter(
                    (p) => p.sourceId === currentGoal.id || p.targetId === currentGoal.id
                  );
                  const goalFaults = semanticDistortion.faultZones.filter(
                    (f) => f.sourceId === currentGoal.id || f.targetId === currentGoal.id
                  );
                  return (
                    <div
                      className="pt-2 border-t border-[var(--atax-theme-node-border)] space-y-2.5 font-mono"
                      data-testid="goal-nested-semantic-panel"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                          <span>Nested Semantic Space</span>
                          <span className="text-cyan-300">
                            {Math.round(nestedCoord.parentAlignment * 100)}% parent align
                          </span>
                        </div>
                        {nestedParentTags.length > 0 && (
                          <div className="text-[9px] text-cyan-300/80 truncate">
                            Anchor: #{nestedParentTags.join(' #')}
                          </div>
                        )}
                        <div className="grid grid-cols-3 gap-1 text-[10px]">
                          <div className="px-1.5 py-1 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)]">
                            X {nestedCoord.x.toFixed(1)}
                          </div>
                          <div className="px-1.5 py-1 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)]">
                            Y {nestedCoord.y.toFixed(1)}
                          </div>
                          <div className="px-1.5 py-1 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)]">
                            Z {nestedCoord.z.toFixed(1)}
                          </div>
                        </div>
                        <div className="text-[9px] text-[var(--atax-theme-text-muted)]">
                          Nested 2D Projection: ({pos2d.x}, {pos2d.y})
                        </div>
                      </div>

                      {goalPortals.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-cyan-400">
                            Nested Wormhole Portals
                          </div>
                          {goalPortals.slice(0, 3).map((portal) => {
                            const peerId =
                              portal.sourceId === currentGoal.id
                                ? portal.targetId
                                : portal.sourceId;
                            const peerTitle =
                              portal.sourceId === currentGoal.id
                                ? portal.targetTitle
                                : portal.sourceTitle;
                            return (
                              <button
                                key={portal.id}
                                type="button"
                                onClick={() =>
                                  handleJumpToSemantic2D({ x: 0, y: 0, nodeId: peerId })
                                }
                                className="w-full text-left px-2 py-1 rounded-xs border border-cyan-500/50 bg-cyan-950/30 hover:border-cyan-300 text-[10px] text-cyan-200 flex items-center justify-between gap-2"
                              >
                                <span className="truncate">◉ {peerTitle}</span>
                                <span className="shrink-0">
                                  {Math.round(portal.highDimSimilarity * 100)}%
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {goalFaults.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-amber-400">
                            Nested Distance-Warp Faults
                          </div>
                          {goalFaults.slice(0, 3).map((fz) => {
                            const peerTitle =
                              fz.sourceId === currentGoal.id ? fz.targetTitle : fz.sourceTitle;
                            return (
                              <div
                                key={fz.id}
                                className="px-2 py-1 rounded-xs border border-amber-500/40 bg-amber-950/25 text-[10px] flex items-center justify-between gap-2 text-amber-200"
                              >
                                <span className="truncate">{peerTitle}</span>
                                <span className="font-semibold text-amber-300 shrink-0">
                                  ×{fz.distanceMultiplier}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {(() => {
                        const attachedGoalIds = attachedCapabilities
                          .filter((a) => a.scopeKey === scopeKey)
                          .filter((a) =>
                            customEdges.some(
                              (ce) => ce.scopeKey === scopeKey && ce.source === a.id && ce.target === currentGoal.id
                            )
                          )
                          .map((a) => a.targetId);
                        const goalCapSuggestions = suggestCapabilitiesAndWorkflowsInFabric(
                          currentGoal,
                          capabilities,
                          [],
                          activeSemanticFabric,
                          { attachedIds: attachedGoalIds, includeWorkflows: false, minScore: 0.08, limit: 5 }
                        );
                        if (goalCapSuggestions.length === 0) return null;
                        return (
                          <div className="space-y-1">
                            <div className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                              Suggested Capabilities (64D Fabric)
                            </div>
                            <div className="space-y-1">
                              {goalCapSuggestions.map((sug) => (
                                <div
                                  key={sug.targetId}
                                  className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)]"
                                >
                                  <div className="min-w-0">
                                    <div className="text-[11px] truncate text-[var(--atax-theme-text)]">
                                      {sug.name}
                                    </div>
                                    <div className="text-[9px] truncate text-[var(--atax-theme-text-muted)]">
                                      {Math.round(sug.score * 100)}% · {sug.reason}
                                    </div>
                                  </div>
                                  <Button
                                    variant="secondary"
                                    size="xs"
                                    themeSurface={false}
                                    onClick={() =>
                                      handleAttachSuggestedCapabilityToVision(currentGoal.id, sug)
                                    }
                                    className="px-2 py-0.5 text-[10px] shrink-0"
                                  >
                                    Attach
                                  </Button>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  );
                })()}
                {renderSidebarAppearanceAndDeadline(activeSelectedItem.data.id, 'goal', {
                  defaultStart: activeSelectedItem.data.createdAt,
                  defaultDeadline: activeSelectedItem.data.deadlineAt,
                  status: activeSelectedItem.data.status,
                })}
                {activeSelectedItem.isCustom && (
                  <Button
                    variant="danger"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label="Delete custom goal"
                    title="Delete custom goal"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="p-2 bg-[#B91C1C] hover:bg-[#991B1B] border-transparent text-[#FEF2F2]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </div>
            )}

            {activeSelectedItem.kind === 'task' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs text-[var(--atax-theme-text)]">

                {activeSelectedItem.isCustom && (
                  <div className="space-y-2 bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2.5 rounded-xs font-mono">
                    <TextInput
                      type="text"
                      aria-label="Task title"
                      value={activeSelectedItem.data.title}
                      onChange={(e) =>
                        updateCustomDomainField(activeSelectedItem.data.id, {
                          title: e.target.value,
                        })
                      }
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                    <TextAreaInput
                      rows={2}
                      aria-label="Task specification"
                      value={activeSelectedItem.data.description || ''}
                      onChange={(e) =>
                        updateCustomDomainField(activeSelectedItem.data.id, {
                          description: e.target.value,
                        })
                      }
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <Button
                    variant="primary"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    disabled={savingTaskWorkflow}
                    data-testid="save-task-as-workflow-btn"
                    aria-label="Save as Capability Workflow"
                    title="Save this Task's steps, scripts, capabilities, and edges as a reusable Capability Workflow"
                    onClick={() => void handleSaveTaskAsCapabilityWorkflow(activeSelectedItem.data)}
                    className="gap-1.5 p-2 bg-[#1D4ED8] hover:bg-[#2563EB] border-transparent text-[#EFF6FF] font-mono text-xs"
                  >
                    <GitBranch className="w-4 h-4" />
                    <span>{savingTaskWorkflow ? 'Saving Workflow…' : 'Save as Capability Workflow'}</span>
                  </Button>
                  {taskWorkflowNotice && (
                    <div className="p-2 rounded-xs bg-[#102238] border border-[#2563EB]/60 text-[#BFDBFE] font-mono text-[10px]">
                      {taskWorkflowNotice}
                    </div>
                  )}
                </div>

                <NodePortFieldsSection
                  nodeId={activeSelectedItem.data.id}
                  nodeTitle={activeSelectedItem.data.title}
                  scopeLevel="task"
                  inputType={activeSelectedItem.data.inputType || 'string'}
                  outputType={activeSelectedItem.data.outputType || 'string'}
                  inputFields={activeSelectedItem.data.inputFields || []}
                  outputFields={activeSelectedItem.data.outputFields || []}
                  isInsideOwnerGraph={
                    scopeKey === getEncompassedScopeKey('task', activeSelectedItem.data.id)
                  }
                  onChangePortType={(dir, nextType) =>
                    updateNodePortType(activeSelectedItem.data.id, dir, nextType)
                  }
                  onOpenFieldDialog={(dlg) => setNodeFieldDialog(dlg)}
                  onDeleteField={(dir, fieldId) => {
                    const baseFields =
                      dir === 'input'
                        ? activeSelectedItem.data.inputFields || []
                        : activeSelectedItem.data.outputFields || [];
                    const portType =
                      dir === 'input'
                        ? activeSelectedItem.data.inputType || 'string'
                        : activeSelectedItem.data.outputType || 'string';
                    updateNodePortSchema(activeSelectedItem.data.id, dir, baseFields, portType, (prev) =>
                      removePortField(prev, fieldId)
                    );
                  }}
                  onSpawnPortNode={(dir) => {
                    const portVar = buildParentPortVariables({
                      navLevel: 'task',
                      parentNode: activeSelectedItem.data,
                      existingVariables: objectVariables,
                    }).find((pv) => pv.portBinding === dir);
                    if (portVar) {
                      handleSpawnScopedVariableAt(
                        portVar,
                        dir === 'input' ? 'get' : 'set',
                        dir === 'input' ? 220 : 280,
                        220
                      );
                    }
                  }}
                />

                {activeSelectedItem.data.taskType &&
                  activeSelectedItem.data.taskType !== 'flow' && (
                    <div className="flex items-center justify-between font-mono text-[11px] text-[var(--atax-theme-text-muted)]">
                      <strong className="text-[var(--atax-theme-text)]">{activeSelectedItem.data.taskType}</strong>
                      <StatusLed status={activeSelectedItem.data.verificationStatus} size="sm" />
                    </div>
                  )}

                {activeSelectedItem.data.occupancy.agentDisplayLabel && (
                  <div className="bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] px-2.5 py-1.5 rounded-xs font-mono text-[11px] text-[var(--atax-theme-text)] truncate">
                    {activeSelectedItem.data.occupancy.agentDisplayLabel}
                  </div>
                )}

                {!activeSelectedItem.isCustom &&
                  activeSelectedItem.data.description &&
                  activeSelectedItem.data.description !== activeSelectedItem.data.title && (
                    <p className="text-xs text-[var(--atax-theme-text)] leading-snug">
                      {activeSelectedItem.data.description}
                    </p>
                  )}

                {!(navScope.level === 'task' && navScope.taskId === activeSelectedItem.data.id) && (
                  <Button
                    variant="info"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label="Open Task Workspace"
                    title="Open Task Workspace"
                    onClick={() => enterTask(activeSelectedItem.data.id)}
                    className="p-2 font-mono text-xs font-normal"
                  >
                    <FolderOpen className="w-4 h-4" />
                    <span>Open Task Workspace</span>
                  </Button>
                )}

                {renderScopedVarsTileSection('task', activeSelectedItem.data.id, () =>
                  enterTask(activeSelectedItem.data.id)
                )}
                {renderWorkSocketDomainTagsSection(
                  'task',
                  activeSelectedItem.data.id,
                  activeSelectedItem.data.domainTags,
                  activeSelectedItem.data.goalId ? 'goal' : null,
                  activeSelectedItem.data.goalId ?? null
                )}

                {activeSelectedItem.data.evalScript && (
                  <pre className="bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] p-2.5 font-mono text-[11px] rounded-xs whitespace-pre-wrap break-all">
                    {activeSelectedItem.data.evalScript}
                  </pre>
                )}

                {activeSelectedItem.data.contextLimit && (
                  <div className="pt-2 border-t border-[var(--atax-theme-node-border)] space-y-1">
                    {(() => {
                      const ctx = formatContextUsage(activeSelectedItem.data.contextLimit);
                      return (
                        <>
                          <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[var(--atax-theme-text)]">
                            <span>{ctx.usedLabel} / {ctx.maxLabel}</span>
                            <span>{ctx.percent}%</span>
                          </div>
                          <div className="w-full h-1.5 bg-[var(--atax-theme-canvas)] rounded-full overflow-hidden">
                            <div
                              className={`h-full ${
                                ctx.percent >= 75 ? 'bg-[#C83214]' : 'bg-[#0369A1]'
                              }`}
                              style={{ width: `${ctx.percent}%` }}
                            />
                          </div>
                        </>
                      );
                    })()}
                  </div>
                )}

                {activeSelectedItem.data.checkpoints.length > 0 && (
                  <div className="pt-2 border-t border-[var(--atax-theme-node-border)] space-y-1.5">
                    {activeSelectedItem.data.checkpoints.map((cp) => (
                      <div
                        key={cp.parameterId}
                        className="bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2 rounded-xs font-mono text-[11px]"
                      >
                        <div className="flex items-center justify-between text-[10px] text-[var(--atax-theme-text-muted)]">
                          <span>{cp.predicateKey || cp.parameterId}</span>
                          <StatusLed status={cp.status} size="sm" />
                        </div>
                        <div className="text-[var(--atax-theme-text)] mt-0.5">{cp.objective}</div>
                      </div>
                    ))}
                  </div>
                )}

                {renderSidebarAppearanceAndDeadline(
                  activeSelectedItem.data.id,
                  activeSelectedItem.data.executionActorType === 'human'
                    ? 'human_task'
                    : 'agent_task',
                  {
                    defaultStart: activeSelectedItem.data.startedAt,
                    defaultDeadline: activeSelectedItem.data.dueAt,
                    status: activeSelectedItem.data.status,
                  }
                )}

                {activeSelectedItem.isCustom && (
                  <Button
                    variant="danger"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label="Delete custom task"
                    title="Delete custom task"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="p-2 bg-[#B91C1C] hover:bg-[#991B1B] border-transparent text-[#FEF2F2]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </div>
            )}

            {(activeSelectedItem.kind === 'system' || activeSelectedItem.kind === 'subsystem') && (() => {
              const node = activeSelectedItem.data;
              const isSystem = activeSelectedItem.kind === 'system';
              const childSubsystems = customDomainNodes.filter(
                (n) => n.domainKind === 'subsystem' && n.parentId === node.id
              );
              const linkedRepo: LinkedRepoSpec = node.linkedRepo || {
                repository: '',
                branch: 'main',
                topology: 'monorepo',
              };
              const updateRepoPatch = (repoPatch: Partial<LinkedRepoSpec>) => {
                const merged: LinkedRepoSpec = {
                  ...linkedRepo,
                  ...repoPatch,
                };
                updateCustomDomainField(node.id, {
                  linkedRepo: merged,
                  ...(isSystem
                    ? { subtitle: merged.topology === 'polyrepo' ? 'polyrepo-app' : 'monorepo-app' }
                    : {}),
                });
              };
              const isAlreadyInside =
                (isSystem && navScope.level === 'system' && navScope.systemId === node.id) ||
                (!isSystem && navScope.level === 'subsystem' && navScope.subsystemId === node.id);

              return (
                <div
                  className="flex-1 overflow-y-auto p-4 space-y-3 text-xs text-[var(--atax-theme-text)]"
                  data-testid={isSystem ? 'system-detail-panel' : 'subsystem-detail-panel'}
                >
                  <div className="space-y-2 bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2.5 rounded-xs font-mono">
                    <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                      <span>{isSystem ? 'System Application' : node.subsystemRole === 'internal_subsystem' ? 'Internal Subsystem' : 'Subsystem / Service'}</span>
                      <span className="text-[var(--atax-theme-accent)]">{node.readableKey}</span>
                    </div>
                    <TextInput
                      type="text"
                      aria-label={isSystem ? 'System name' : 'Subsystem name'}
                      value={node.title}
                      onChange={(e) =>
                        updateCustomDomainField(node.id, { title: e.target.value })
                      }
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                    <TextAreaInput
                      rows={3}
                      aria-label={isSystem ? 'System functional description' : 'Subsystem functional description'}
                      placeholder="Functional description..."
                      value={node.description}
                      onChange={(e) =>
                        updateCustomDomainField(node.id, { description: e.target.value })
                      }
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                  </div>

                  {/* Linked Repository & Topology Editor */}
                  <div
                    className="space-y-2 bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2.5 rounded-xs font-mono"
                    data-testid="system-linked-repo-editor"
                  >
                    <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                      <span className="inline-flex items-center gap-1">
                        <GitBranch className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                        <span>Linked Repository</span>
                      </span>
                      <span className="px-1.5 py-px rounded-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[9px] text-[var(--atax-theme-accent)]">
                        {linkedRepo.topology}
                      </span>
                    </div>
                    <label className="flex flex-col gap-1">
                      <span className="text-[9px] uppercase text-[var(--atax-theme-text-muted)]">
                        Repository (owner/repo)
                      </span>
                      <TextInput
                        type="text"
                        aria-label="Linked repository"
                        placeholder="owner/repo"
                        value={linkedRepo.repository}
                        onChange={(e) => updateRepoPatch({ repository: e.target.value })}
                        className="w-full px-2 py-1 rounded-xs text-xs"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-[9px] uppercase text-[var(--atax-theme-text-muted)]">
                          Branch
                        </span>
                        <TextInput
                          type="text"
                          aria-label="Linked repository branch"
                          placeholder="main"
                          value={linkedRepo.branch || 'main'}
                          onChange={(e) => updateRepoPatch({ branch: e.target.value })}
                          className="w-full px-2 py-1 rounded-xs text-xs"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[9px] uppercase text-[var(--atax-theme-text-muted)]">
                          Topology
                        </span>
                        <SelectInput
                          aria-label="Repository topology"
                          value={linkedRepo.topology}
                          onChange={(e) =>
                            updateRepoPatch({ topology: e.target.value as RepoTopology })
                          }
                          className="w-full px-2 py-1 rounded-xs text-xs"
                        >
                          <option value="monorepo">monorepo</option>
                          <option value="polyrepo">polyrepo</option>
                        </SelectInput>
                      </label>
                    </div>
                    <label className="flex flex-col gap-1">
                      <span className="text-[9px] uppercase text-[var(--atax-theme-text-muted)]">
                        Path in Repository
                      </span>
                      <TextInput
                        type="text"
                        aria-label="Linked repository path"
                        placeholder={isSystem ? '(repo root)' : 'services/my-service'}
                        value={linkedRepo.path || ''}
                        onChange={(e) =>
                          updateRepoPatch({ path: e.target.value.trim() || undefined })
                        }
                        className="w-full px-2 py-1 rounded-xs text-xs"
                      />
                    </label>
                  </div>

                  <NodePortFieldsSection
                    nodeId={node.id}
                    nodeTitle={node.title}
                    scopeLevel={isSystem ? 'system' : 'subsystem'}
                    inputType={node.inputType || 'string'}
                    outputType={node.outputType || 'string'}
                    inputFields={node.inputFields || []}
                    outputFields={node.outputFields || []}
                    isInsideOwnerGraph={false}
                    onChangePortType={(dir, nextType) =>
                      updateNodePortType(node.id, dir, nextType)
                    }
                    onOpenFieldDialog={(dlg) => setNodeFieldDialog(dlg)}
                    onDeleteField={(dir, fieldId) => {
                      const baseFields =
                        dir === 'input' ? node.inputFields || [] : node.outputFields || [];
                      const portType =
                        dir === 'input'
                          ? node.inputType || 'string'
                          : node.outputType || 'string';
                      updateNodePortSchema(node.id, dir, baseFields, portType, (prev) =>
                        removePortField(prev, fieldId)
                      );
                    }}
                  />

                  {!isAlreadyInside && (
                    <Button
                      variant="primary"
                      size="sm"
                      fullWidth
                      themeSurface={false}
                      aria-label={isSystem ? 'Open subsystems inside system' : 'Open internal subsystems'}
                      title={isSystem ? 'Open subsystems inside system' : 'Open internal subsystems'}
                      onClick={() => {
                        if (isSystem) {
                          enterSystem(node.id);
                        } else {
                          const rootSysId =
                            navScope.level === 'system'
                              ? navScope.systemId
                              : navScope.level === 'subsystem'
                                ? navScope.systemId
                                : node.parentId || node.id;
                          const nextTrail =
                            navScope.level === 'subsystem'
                              ? [...(navScope.trail || []), navScope.subsystemId]
                              : [];
                          enterSubsystem(node.id, rootSysId, nextTrail);
                        }
                      }}
                      className="gap-1.5 p-2 bg-[#4C1D95] hover:bg-[#5B21B6] border-transparent text-[#F5F3FF] font-mono text-xs"
                    >
                      <FolderOpen className="w-4 h-4" />
                      <span>
                        {isSystem
                          ? `Open Subsystems (${childSubsystems.length})`
                          : `Open Internal Subsystems (${childSubsystems.length})`}
                      </span>
                    </Button>
                  )}

                  {/* Transferred Native Capabilities Manifest */}
                  <div
                    className="pt-2 border-t border-[var(--atax-theme-node-border)] space-y-2 font-mono"
                    data-testid="transferred-capabilities-list"
                  >
                    <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                      <span className="inline-flex items-center gap-1">
                        <Code2 className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                        <span>Native Capabilities</span>
                      </span>
                      <span className="text-[var(--atax-theme-accent)] tabular-nums">
                        {(node.transferredCapabilities || []).length}
                      </span>
                    </div>
                    {(!node.transferredCapabilities || node.transferredCapabilities.length === 0) ? (
                      <div className="text-[10px] text-[var(--atax-theme-text-muted)]">
                        No transferred native capability assets on this node.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {node.transferredCapabilities.map((cap) => (
                          <div
                            key={cap.id}
                            className="p-2 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-[11px] truncate text-[var(--atax-theme-text)]">
                                {cap.title}
                              </span>
                              <span className="px-1 py-px rounded-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[8px] uppercase text-[var(--atax-theme-accent)] shrink-0">
                                {cap.kind}
                              </span>
                            </div>
                            <div className="text-[9px] text-[var(--atax-theme-text-muted)] truncate" title={`${cap.targetRepo}/${cap.targetPath}`}>
                              {cap.targetRepo}/{cap.targetPath}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {renderSidebarAppearanceAndDeadline(
                    node.id,
                    isSystem ? 'system' : 'subsystem',
                    { showDeadline: false }
                  )}

                  <Button
                    variant="danger"
                    size="sm"
                    fullWidth
                    themeSurface={false}
                    aria-label={isSystem ? 'Delete system' : 'Delete subsystem'}
                    title={isSystem ? 'Delete system' : 'Delete subsystem'}
                    onClick={() => handleDeleteNode(node.id)}
                    className="p-2 bg-[#B91C1C] hover:bg-[#991B1B] border-transparent text-[#FEF2F2]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              );
            })()}
          </aside>
        )}

        {domainCreateDialog && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B0705]/80 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Create node"
            data-testid="domain-node-create-dialog"
          >
            <div className="w-full max-w-md bg-[#1B120F] border border-[#594238] rounded-sm shadow-2xl p-5 space-y-4 text-[#F7F3EC] font-mono text-xs">
              <div className="flex items-center justify-between border-b border-[#382821] pb-2">
                <span className="text-xs font-bold uppercase tracking-wider text-[#DF6B3B]">
                  {domainCreateDialog.domainKind === 'vision'
                    ? 'Create Vision Node'
                    : domainCreateDialog.domainKind === 'goal'
                      ? 'Create Goal Node'
                      : domainCreateDialog.domainKind === 'system'
                        ? 'Create System Node'
                        : domainCreateDialog.domainKind === 'subsystem'
                          ? 'Create Subsystem Node'
                          : domainCreateDialog.actorType === 'human'
                            ? 'Create Human Task Node'
                            : 'Create Agent Task Node'}
                </span>
                <IconButton
                  label="Cancel node creation"
                  size="icon2xs"
                  variant="ghost"
                  onClick={() => setDomainCreateDialog(null)}
                  className="text-[#B9AA9D] hover:text-white hover:bg-transparent"
                >
                  <X className="w-4 h-4" />
                </IconButton>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">Node Title</span>
                <TextInput
                  type="text"
                  autoFocus
                  aria-label="New node title"
                  value={domainCreateDialog.title}
                  onChange={(e) =>
                    setDomainCreateDialog((prev) =>
                      prev ? { ...prev, title: e.target.value } : null
                    )
                  }
                  className="bg-[#120C0A] border-[#433129] px-2.5 py-1.5 rounded-xs text-xs text-[#F7F3EC] focus:border-[#DF6B3B]"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#B9AA9D]">
                    Typed Input (Single-In)
                  </span>
                  <SelectInput
                    aria-label="Typed input port type"
                    value={domainCreateDialog.inputType}
                    onChange={(e) =>
                      setDomainCreateDialog((prev) =>
                        prev ? { ...prev, inputType: e.target.value as PortDataType } : null
                      )
                    }
                    className="bg-[#120C0A] border-[#433129] px-2 py-1.5 rounded-xs text-xs text-[#F7F3EC]"
                  >
                    {PORT_DATA_TYPES.map((pt) => (
                      <option key={`in-${pt}`} value={pt}>
                        {pt}
                      </option>
                    ))}
                  </SelectInput>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#B9AA9D]">
                    Typed Output (Single-Out)
                  </span>
                  <SelectInput
                    aria-label="Typed output port type"
                    value={domainCreateDialog.outputType}
                    onChange={(e) =>
                      setDomainCreateDialog((prev) =>
                        prev ? { ...prev, outputType: e.target.value as PortDataType } : null
                      )
                    }
                    className="bg-[#120C0A] border-[#433129] px-2 py-1.5 rounded-xs text-xs text-[#F7F3EC]"
                  >
                    {PORT_DATA_TYPES.map((pt) => (
                      <option key={`out-${pt}`} value={pt}>
                        {pt}
                      </option>
                    ))}
                  </SelectInput>
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">
                  Domain Tags (Comma-Separated — Positions Node in 64D Space)
                </span>
                <TextInput
                  type="text"
                  aria-label="New node domain tags"
                  placeholder="dog, cat"
                  value={domainCreateDialog.domainTagsText}
                  onChange={(e) =>
                    setDomainCreateDialog((prev) =>
                      prev ? { ...prev, domainTagsText: e.target.value } : null
                    )
                  }
                  className="bg-[#120C0A] border-[#433129] px-2.5 py-1.5 rounded-xs text-xs text-[#F7F3EC] focus:border-[#DF6B3B]"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">
                  Description (Optional)
                </span>
                <TextAreaInput
                  rows={2}
                  aria-label="New node description"
                  value={domainCreateDialog.description}
                  onChange={(e) =>
                    setDomainCreateDialog((prev) =>
                      prev ? { ...prev, description: e.target.value } : null
                    )
                  }
                  placeholder="Optional node specification..."
                  className="bg-[#120C0A] border-[#433129] px-2.5 py-1.5 rounded-xs text-xs text-[#F7F3EC] focus:border-[#DF6B3B]"
                />
              </label>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#382821]">
                <IconButton
                  label="Cancel"
                  size="icon"
                  variant="ghost"
                  themeSurface={false}
                  onClick={() => setDomainCreateDialog(null)}
                  className="border-[#433129] text-[#B9AA9D] hover:text-white hover:bg-transparent"
                >
                  <X className="w-4 h-4" />
                </IconButton>
                <IconButton
                  label="Create Node"
                  size="icon"
                  variant="primary"
                  themeSurface={false}
                  data-testid="confirm-create-domain-node"
                  onClick={commitDomainCreateDialog}
                  className="bg-[#C83214] hover:bg-[#E04819] border-transparent text-[#F7F3EC]"
                >
                  <Check className="w-4 h-4" />
                </IconButton>
              </div>
            </div>
          </div>
        )}

        {varCreateDialog && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B0705]/80 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Create scoped variable"
            data-testid="scoped-var-create-dialog"
          >
            <div className="w-full max-w-sm bg-[#1B120F] border border-[#14B8A6] rounded-sm shadow-2xl p-5 space-y-4 text-[#F7F3EC] font-mono text-xs">
              <div className="flex items-center justify-between border-b border-[#382821] pb-2">
                <span className="text-xs font-bold uppercase tracking-wider text-[#5EEAD4]">
                  New Scoped Variable ({varCreateDialog.ownerScope})
                </span>
                <IconButton
                  label="Cancel variable creation"
                  size="icon2xs"
                  variant="ghost"
                  onClick={() => setVarCreateDialog(null)}
                  className="text-[#B9AA9D] hover:text-white hover:bg-transparent"
                >
                  <X className="w-4 h-4" />
                </IconButton>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">Variable Name</span>
                <TextInput
                  type="text"
                  autoFocus
                  aria-label="Variable name"
                  value={varCreateDialog.name}
                  onChange={(e) =>
                    setVarCreateDialog((prev) => (prev ? { ...prev, name: e.target.value } : null))
                  }
                  className="bg-[#120C0A] border-[#433129] px-2.5 py-1.5 rounded-xs text-xs text-[#F7F3EC] focus:border-[#14B8A6]"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">Variable Type</span>
                <SelectInput
                  aria-label="Variable type"
                  value={varCreateDialog.valueType}
                  onChange={(e) =>
                    setVarCreateDialog((prev) =>
                      prev ? { ...prev, valueType: e.target.value as PortDataType } : null
                    )
                  }
                  className="bg-[#120C0A] border-[#433129] px-2 py-1.5 rounded-xs text-xs text-[#F7F3EC]"
                >
                  <option value="string">string</option>
                  <option value="number">number</option>
                  <option value="boolean">boolean</option>
                  <option value="json">json</option>
                  <option value="artifact">artifact</option>
                  <option value="list">list</option>
                  <option value="any">any</option>
                </SelectInput>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">Initial Value</span>
                <TextInput
                  type="text"
                  aria-label="Variable initial value"
                  value={varCreateDialog.initialValue}
                  onChange={(e) =>
                    setVarCreateDialog((prev) =>
                      prev ? { ...prev, initialValue: e.target.value } : null
                    )
                  }
                  placeholder={`Initial ${varCreateDialog.valueType} value...`}
                  className="bg-[#120C0A] border-[#433129] px-2.5 py-1.5 rounded-xs text-xs text-[#F7F3EC] focus:border-[#14B8A6]"
                />
              </label>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#382821]">
                <IconButton
                  label="Cancel"
                  size="icon"
                  variant="ghost"
                  themeSurface={false}
                  onClick={() => setVarCreateDialog(null)}
                  className="border-[#433129] text-[#B9AA9D] hover:text-white hover:bg-transparent"
                >
                  <X className="w-4 h-4" />
                </IconButton>
                <IconButton
                  label="Save Variable"
                  size="icon"
                  variant="teal"
                  themeSurface={false}
                  data-testid="confirm-create-scoped-var"
                  onClick={() => {
                    const innerScope = getEncompassedScopeKey(
                      varCreateDialog.ownerScope,
                      varCreateDialog.ownerId
                    );
                    const def = createObjectVariable(
                      innerScope,
                      varCreateDialog.ownerScope,
                      varCreateDialog.ownerId,
                      varCreateDialog.name,
                      varCreateDialog.valueType,
                      varCreateDialog.initialValue,
                      200,
                      200,
                      { operation: 'definition' }
                    );
                    setObjectVariables((prev) => {
                      const next = [...prev, def];
                      saveObjectVariables(next);
                      return next;
                    });
                    setVarCreateDialog(null);
                  }}
                  className="bg-[#0F766E] hover:bg-[#14B8A6]"
                >
                  <Check className="w-4 h-4" />
                </IconButton>
              </div>
            </div>
          </div>
        )}

        {fieldBreakDialog && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B0705]/80 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Configure field break node"
            data-testid="field-break-create-dialog"
          >
            <div className="w-full max-w-md bg-[#1B120F] border border-[#38BDF8] rounded-sm shadow-2xl p-5 space-y-4 text-[#F7F3EC] font-mono text-xs">
              <div className="flex items-center justify-between border-b border-[#382821] pb-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#7DD3FC]">
                  {fieldBreakDialog.direction === 'break_output' ? (
                    <Split className="w-4 h-4" />
                  ) : (
                    <GitMerge className="w-4 h-4 text-[#FCD34D]" />
                  )}
                  <span>
                    {fieldBreakDialog.direction === 'break_output'
                      ? 'Break Output Into Fields'
                      : 'Break Input Into Fields'}
                  </span>
                  <span className="px-1.5 py-px rounded-xs bg-[#082F49] text-[#BAE6FD] text-[9px]">
                    {fieldBreakDialog.parentType}
                  </span>
                </span>
                <IconButton
                  label="Cancel field break creation"
                  size="icon2xs"
                  variant="ghost"
                  onClick={() => setFieldBreakDialog(null)}
                  className="text-[#B9AA9D] hover:text-white hover:bg-transparent"
                >
                  <X className="w-4 h-4" />
                </IconButton>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">Node Title</span>
                <TextInput
                  type="text"
                  autoFocus
                  aria-label="Field break title"
                  value={fieldBreakDialog.title}
                  onChange={(e) =>
                    setFieldBreakDialog((prev) =>
                      prev ? { ...prev, title: e.target.value } : null
                    )
                  }
                  className="bg-[#120C0A] border-[#433129] px-2.5 py-1.5 rounded-xs text-xs text-[#F7F3EC] focus:border-[#38BDF8]"
                />
              </label>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase text-[#B9AA9D]">
                    Defined Fields ({fieldBreakDialog.selectedFieldIds.length}/
                    {fieldBreakDialog.availableFields.length} selected)
                  </span>
                  {fieldBreakDialog.availableFields.length > 0 && (
                    <div className="flex items-center gap-1.5">
                      <IconButton
                        label="Select All"
                        size="icon2xs"
                        variant="ghost"
                        onClick={() =>
                          setFieldBreakDialog((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  selectedFieldIds: prev.availableFields.map((f) => f.id),
                                }
                              : null
                          )
                        }
                        className="w-auto h-auto p-1 bg-[#120C0A] border-[#433129] text-[#7DD3FC] hover:border-[#38BDF8] hover:bg-[#120C0A]"
                      >
                        <CheckSquare className="w-3.5 h-3.5" />
                      </IconButton>
                      <IconButton
                        label="Clear selection"
                        size="icon2xs"
                        variant="ghost"
                        onClick={() =>
                          setFieldBreakDialog((prev) =>
                            prev ? { ...prev, selectedFieldIds: [] } : null
                          )
                        }
                        className="w-auto h-auto p-1 bg-[#120C0A] border-[#433129] text-[#B9AA9D] hover:text-white hover:bg-[#120C0A]"
                      >
                        <Square className="w-3.5 h-3.5" />
                      </IconButton>
                    </div>
                  )}
                </div>

                {fieldBreakDialog.availableFields.length === 0 ? (
                  <div
                    data-testid="field-break-empty-schema"
                    className="bg-[#120C0A] border border-[#433129] p-3 rounded-xs flex items-center justify-center"
                  >
                    {fieldBreakDialog.sourceOwner && (
                      <IconButton
                        label={`Define field on ${fieldBreakDialog.sourceOwner.portDirection} handle`}
                        size="icon"
                        variant="teal"
                        themeSurface={false}
                        data-testid="define-field-from-break-btn"
                        onClick={() => {
                          const owner = fieldBreakDialog.sourceOwner!;
                          setNodeFieldDialog({
                            nodeId: owner.nodeId,
                            nodeTitle: owner.nodeTitle,
                            portDirection: owner.portDirection,
                            name: '',
                            valueType: 'string',
                          });
                        }}
                        className="bg-[#0F766E] hover:bg-[#14B8A6]"
                      >
                        <Plus className="w-4 h-4" />
                      </IconButton>
                    )}
                  </div>
                ) : (
                  <div className="max-h-52 overflow-y-auto grid grid-cols-2 gap-1.5 pr-1">
                    {fieldBreakDialog.availableFields.map((field) => {
                      const isSelected = fieldBreakDialog.selectedFieldIds.includes(field.id);
                      return (
                        <Button
                          key={field.id}
                          variant={isSelected ? 'info' : 'default'}
                          size="none"
                          themeSurface={false}
                          role="checkbox"
                          aria-checked={isSelected}
                          data-testid={`break-field-option-${field.id}`}
                          onClick={() =>
                            setFieldBreakDialog((prev) => {
                              if (!prev) return null;
                              const nextIds = prev.selectedFieldIds.includes(field.id)
                                ? prev.selectedFieldIds.filter((id) => id !== field.id)
                                : [...prev.selectedFieldIds, field.id];
                              return { ...prev, selectedFieldIds: nextIds };
                            })
                          }
                          className={`justify-between gap-1.5 p-2 rounded-xs text-left ${
                            isSelected
                              ? 'bg-[#082F49] border-[#38BDF8] text-[#F7F3EC]'
                              : 'bg-[#120C0A] border-[#382821] text-[#B9AA9D] hover:border-[#594238] hover:bg-[#120C0A]'
                          }`}
                        >
                          <span className="font-semibold truncate">{field.name}</span>
                          <span className="px-1 py-px rounded-xs bg-black/40 text-[#BAE6FD] text-[8px] uppercase shrink-0">
                            {field.valueType}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#382821]">
                <IconButton
                  label="Cancel"
                  size="icon"
                  variant="ghost"
                  themeSurface={false}
                  onClick={() => setFieldBreakDialog(null)}
                  className="border-[#433129] text-[#B9AA9D] hover:text-white hover:bg-transparent"
                >
                  <X className="w-4 h-4" />
                </IconButton>
                <IconButton
                  label="Spawn Field Break"
                  size="icon"
                  variant="info"
                  themeSurface={false}
                  disabled={fieldBreakDialog.selectedFieldIds.length === 0}
                  data-testid="confirm-create-field-break"
                  onClick={commitFieldBreakDialog}
                  className="hover:bg-[#0284C7] disabled:opacity-40"
                >
                  <Check className="w-4 h-4" />
                </IconButton>
              </div>
            </div>
          </div>
        )}

        {convertVisionDialog && (() => {
          const v = convertVisionDialog.vision;
          const visionGoals = (substrateData?.goals || []).filter((g) => g.visionId === v.id);
          const goalIds = new Set(visionGoals.map((g) => g.id));
          const visionTasks = (substrateData?.tasks || []).filter(
            (t) => t.goalId && goalIds.has(t.goalId)
          );
          const relatedScopes = new Set<string>([
            'visions:root',
            `visions:vision:${v.id}`,
            ...visionGoals.map((g) => `visions:goal:${g.id}`),
            ...visionTasks.map((t) => `visions:task:${t.id}`),
          ]);
          const relatedNodeIds = new Set<string>([
            v.id,
            ...visionGoals.map((g) => g.id),
            ...visionTasks.map((t) => t.id),
          ]);
          const wiredCapSourceIds = new Set(
            customEdges
              .filter(
                (e) =>
                  relatedNodeIds.has(e.target) &&
                  typeof e.targetHandle === 'string' &&
                  e.targetHandle.startsWith('in-cap')
              )
              .map((e) => e.source)
          );
          const matchedCaps = attachedCapabilities.filter(
            (ac) =>
              wiredCapSourceIds.has(ac.id) ||
              (ac.scopeKey !== 'visions:root' && relatedScopes.has(ac.scopeKey))
          );

          return (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B0705]/80 p-4"
              role="dialog"
              aria-modal="true"
              aria-label="Convert Vision to System"
              data-testid="convert-vision-to-system-dialog"
            >
              <div className="w-full max-w-lg max-h-[88vh] overflow-y-auto bg-[#1B120F] border border-[#DF6B3B] rounded-sm shadow-2xl p-5 space-y-4 text-[#F7F3EC] font-mono text-xs">
                <div className="flex items-center justify-between border-b border-[#382821] pb-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#DF6B3B]">
                    <Cpu className="w-4 h-4" />
                    <span>Convert Vision to System</span>
                  </span>
                  <IconButton
                    label="Cancel conversion"
                    size="icon2xs"
                    variant="ghost"
                    onClick={() => setConvertVisionDialog(null)}
                    className="text-[#B9AA9D] hover:text-white hover:bg-transparent"
                  >
                    <X className="w-4 h-4" />
                  </IconButton>
                </div>

                <div className="p-2.5 rounded-xs bg-[#120C0A] border border-[#433129] space-y-1">
                  <div className="font-bold text-[#F7F3EC] truncate">{v.title}</div>
                  {v.description && (
                    <div className="text-[11px] text-[#B9AA9D] line-clamp-2">{v.description}</div>
                  )}
                  <div className="text-[10px] text-[#DF6B3B]">
                    Retains typed I/O ({v.inputType || 'string'} → {v.outputType || 'string'}); removes runtime Capabilities &amp; Context ports.
                  </div>
                </div>

                {convertVisionDialog.error && (
                  <div
                    role="alert"
                    className="p-2 rounded-xs bg-[#3A1713] border border-[#B91C1C] text-[#FCA5A5] text-[11px]"
                  >
                    {convertVisionDialog.error}
                  </div>
                )}

                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <span className="text-[10px] uppercase text-[#B9AA9D]">
                      Destination Repository Mode
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        data-testid="convert-mode-external-app"
                        onClick={() =>
                          setConvertVisionDialog((prev) =>
                            prev ? { ...prev, storageMode: 'external_app', error: null } : null
                          )
                        }
                        className={`p-2 rounded-xs border text-left transition-colors ${
                          convertVisionDialog.storageMode === 'external_app'
                            ? 'bg-[#2C1812] border-[#DF6B3B] text-[#F7F3EC]'
                            : 'bg-[#120C0A] border-[#433129] text-[#B9AA9D] hover:border-[#6B4E42]'
                        }`}
                      >
                        <div className="font-bold text-[11px]">External App Repo</div>
                        <div className="text-[10px] opacity-80">Link an established app repo (no ATAX capability repo created)</div>
                      </button>
                      <button
                        type="button"
                        data-testid="convert-mode-atax-account"
                        onClick={() =>
                          setConvertVisionDialog((prev) =>
                            prev ? { ...prev, storageMode: 'atax_account', error: null } : null
                          )
                        }
                        className={`p-2 rounded-xs border text-left transition-colors ${
                          convertVisionDialog.storageMode === 'atax_account'
                            ? 'bg-[#14261E] border-[#34D399] text-[#ECFDF5]'
                            : 'bg-[#120C0A] border-[#433129] text-[#B9AA9D] hover:border-[#6B4E42]'
                        }`}
                      >
                        <div className="font-bold text-[11px]">ATAX Capability Repo</div>
                        <div className="text-[10px] opacity-80">Store in ATAX GitHub Account &amp; sync to Capability Ledger</div>
                      </button>
                    </div>
                  </div>

                  {convertVisionDialog.storageMode === 'external_app' ? (
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] uppercase text-[#B9AA9D]">
                        Base Repository (Required · owner/repo)
                      </span>
                      <TextInput
                        type="text"
                        autoFocus
                        aria-label="Base repository"
                        data-testid="convert-base-repo-input"
                        placeholder="owner/my-system-app"
                        value={convertVisionDialog.repository}
                        onChange={(e) =>
                          setConvertVisionDialog((prev) =>
                            prev ? { ...prev, repository: e.target.value, error: null } : null
                          )
                        }
                        className="bg-[#120C0A] border-[#433129] px-2.5 py-1.5 rounded-xs text-xs text-[#F7F3EC] focus:border-[#DF6B3B]"
                      />
                    </label>
                  ) : (
                    <div className="p-2.5 rounded-xs bg-[#0E1E17] border border-[#2F6F54] text-[11px] text-[#A7F3D0] space-y-1">
                      {ataxGitHubAccount.configured ? (
                        <>
                          <div>
                            Account: <strong>{ataxGitHubAccount.alias}</strong> ({ataxGitHubAccount.owner})
                          </div>
                          <div>
                            Auto-assigned repo: <code>{ataxGitHubAccount.owner}/atax-sys-{slugifySegment(v.title || v.id, 'system')}</code>
                          </div>
                          <div className="text-[10px] opacity-85">
                            Converted System &amp; Subsystems will automatically sync back into ATAX&apos;s global Capability Ledger with tags.
                          </div>
                        </>
                      ) : (
                        <div className="text-[#FDE68A]">
                          No ATAX Storage GitHub Account is designated yet. Add your dedicated GitHub account in Settings → ATAX Storage GitHub Account first.
                        </div>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] uppercase text-[#B9AA9D]">Branch</span>
                      <TextInput
                        type="text"
                        aria-label="Base repository branch"
                        value={convertVisionDialog.branch}
                        onChange={(e) =>
                          setConvertVisionDialog((prev) =>
                            prev ? { ...prev, branch: e.target.value } : null
                          )
                        }
                        className="bg-[#120C0A] border-[#433129] px-2 py-1.5 rounded-xs text-xs text-[#F7F3EC]"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] uppercase text-[#B9AA9D]">Topology</span>
                      <SelectInput
                        aria-label="Repository topology"
                        data-testid="convert-topology-select"
                        value={convertVisionDialog.topology}
                        onChange={(e) =>
                          setConvertVisionDialog((prev) =>
                            prev ? { ...prev, topology: e.target.value as RepoTopology } : null
                          )
                        }
                        className="bg-[#120C0A] border-[#433129] px-2 py-1.5 rounded-xs text-xs text-[#F7F3EC]"
                      >
                        <option value="monorepo">monorepo</option>
                        <option value="polyrepo">polyrepo</option>
                      </SelectInput>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] uppercase text-[#B9AA9D]">Base Path</span>
                      <TextInput
                        type="text"
                        aria-label="Base repository path"
                        placeholder="optional"
                        value={convertVisionDialog.path}
                        onChange={(e) =>
                          setConvertVisionDialog((prev) =>
                            prev ? { ...prev, path: e.target.value } : null
                          )
                        }
                        className="bg-[#120C0A] border-[#433129] px-2 py-1.5 rounded-xs text-xs text-[#F7F3EC]"
                      />
                    </label>
                  </div>
                </div>

                {convertVisionDialog.topology === 'polyrepo' && visionGoals.length > 0 && (
                  <div className="space-y-2 pt-2 border-t border-[#382821]">
                    <div className="text-[10px] uppercase text-[#B9AA9D]">
                      Per-Subsystem Repository Overrides (Optional)
                    </div>
                    <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                      {visionGoals.map((goal) => (
                        <label key={goal.id} className="flex items-center gap-2">
                          <span className="w-36 truncate text-[11px] text-[#F7F3EC]" title={goal.title}>
                            {goal.title}
                          </span>
                          <TextInput
                            type="text"
                            aria-label={`Repository override for ${goal.title}`}
                            placeholder={convertVisionDialog.repository || 'owner/service-repo'}
                            value={convertVisionDialog.subsystemRepoOverrides[goal.id] || ''}
                            onChange={(e) =>
                              setConvertVisionDialog((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      subsystemRepoOverrides: {
                                        ...prev.subsystemRepoOverrides,
                                        [goal.id]: e.target.value,
                                      },
                                    }
                                  : null
                              )
                            }
                            className="flex-1 min-w-0 bg-[#120C0A] border-[#433129] px-2 py-1 rounded-xs text-[11px] text-[#F7F3EC]"
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-2 pt-2 border-t border-[#382821]" data-testid="conversion-preview">
                  <div className="text-[10px] uppercase text-[#B9AA9D]">Conversion Preview</div>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="p-2 rounded-xs bg-[#120C0A] border border-[#433129]">
                      <div className="text-sm font-bold text-[#DF6B3B]">{visionGoals.length}</div>
                      <div className="text-[9px] text-[#B9AA9D]">Goals → Subsystems</div>
                    </div>
                    <div className="p-2 rounded-xs bg-[#120C0A] border border-[#433129]">
                      <div className="text-sm font-bold text-[#A78BFA]">{visionTasks.length}</div>
                      <div className="text-[9px] text-[#B9AA9D]">Tasks → Internal</div>
                    </div>
                    <div className="p-2 rounded-xs bg-[#120C0A] border border-[#433129]">
                      <div className="text-sm font-bold text-[#5EEAD4]">{matchedCaps.length}</div>
                      <div className="text-[9px] text-[#B9AA9D]">Native Capabilities</div>
                    </div>
                  </div>
                  {visionGoals.length > 0 && (
                    <div className="space-y-1 max-h-28 overflow-y-auto">
                      {visionGoals.slice(0, 6).map((goal) => {
                        const slug = slugifySegment(goal.title || goal.id, 'service');
                        const override = convertVisionDialog.subsystemRepoOverrides[goal.id]?.trim();
                        const target =
                          convertVisionDialog.topology === 'polyrepo' && override
                            ? override
                            : `${convertVisionDialog.repository || '<base-repo>'}/${convertVisionDialog.path ? `${convertVisionDialog.path.replace(/^\/+|\/+$/g, '')}/` : ''}services/${slug}`;
                        return (
                          <div
                            key={goal.id}
                            className="flex items-center justify-between gap-2 px-2 py-1 rounded-xs bg-[#120C0A] border border-[#382821] text-[10px]"
                          >
                            <span className="truncate text-[#F7F3EC]">{goal.title}</span>
                            <span className="truncate text-[#B9AA9D]">{target}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#382821]">
                  <Button
                    variant="ghost"
                    size="sm"
                    themeSurface={false}
                    onClick={() => setConvertVisionDialog(null)}
                    className="px-3 py-1.5 border border-[#433129] text-[#B9AA9D] hover:text-white"
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    themeSurface={false}
                    data-testid="confirm-convert-vision-to-system"
                    onClick={() => void handleConfirmConvertVisionToSystem()}
                    className="gap-1.5 px-3 py-1.5 bg-[#C83214] hover:bg-[#E04819] border-transparent text-[#F7F3EC]"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Convert to System</span>
                  </Button>
                </div>
              </div>
            </div>
          );
        })()}

        {nodeFieldDialog && (() => {
          const targetNode =
            substrateData?.visions.find((v) => v.id === nodeFieldDialog.nodeId) ||
            substrateData?.goals.find((g) => g.id === nodeFieldDialog.nodeId) ||
            substrateData?.tasks.find((t) => t.id === nodeFieldDialog.nodeId) ||
            customDomainNodes.find((n) => n.id === nodeFieldDialog.nodeId);
          const baseFields =
            nodeFieldDialog.portDirection === 'input'
              ? targetNode?.inputFields || []
              : targetNode?.outputFields || [];
          const currentPortType: PortDataType =
            (nodeFieldDialog.portDirection === 'input'
              ? targetNode?.inputType
              : targetNode?.outputType) || 'any';
          return (
            <NodeFieldEditDialog
              dialog={nodeFieldDialog}
              existingFields={baseFields}
              onClose={() => setNodeFieldDialog(null)}
              onSave={(spec) => {
                const updatedFields = updateNodePortSchema(
                  nodeFieldDialog.nodeId,
                  nodeFieldDialog.portDirection,
                  baseFields,
                  currentPortType,
                  (prev) => upsertPortField(prev, spec)
                );
                if (
                  fieldBreakDialog &&
                  fieldBreakDialog.sourceOwner?.nodeId === nodeFieldDialog.nodeId &&
                  fieldBreakDialog.sourceOwner?.portDirection === nodeFieldDialog.portDirection
                ) {
                  setFieldBreakDialog((prev) => {
                    if (!prev) return null;
                    const newField = updatedFields[updatedFields.length - 1];
                    const nextSelected = newField && !spec.fieldId
                      ? Array.from(new Set([...prev.selectedFieldIds, newField.id]))
                      : prev.selectedFieldIds.filter((id) =>
                          updatedFields.some((f) => f.id === id)
                        );
                    return {
                      ...prev,
                      parentType:
                        prev.parentType === 'any' && updatedFields.length > 0
                          ? 'json'
                          : prev.parentType,
                      availableFields: updatedFields,
                      selectedFieldIds: nextSelected,
                    };
                  });
                }
                setNodeFieldDialog(null);
              }}
            />
          );
        })()}

        {compiledCodeModal && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B0705]/85 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Compiled Task Workflow JavaScript"
            data-testid="compiled-task-js-modal"
          >
            <div className="w-full max-w-3xl max-h-[85vh] flex flex-col bg-[#140E0C] border border-[#34D399]/60 rounded-sm shadow-2xl text-[#F7F3EC] font-mono text-xs overflow-hidden">
              <div className="px-4 py-3 border-b border-[#382821] bg-[#1B120F] flex items-center justify-between gap-3">
                <div className="min-w-0 flex items-center gap-2">
                  <FileCode2 className="w-4 h-4 text-[#34D399] shrink-0" />
                  <span className="font-bold text-xs text-[#A7F3D0] truncate">
                    {compiledCodeModal.title}
                  </span>
                  {compiledCodeModal.run && (
                    <span
                      className={`px-1.5 py-0.5 rounded-xs text-[9px] font-bold uppercase shrink-0 ${
                        compiledCodeModal.run.status === 'passed'
                          ? 'bg-[#064E3B] text-[#6EE7B7]'
                          : 'bg-[#7F1D1D] text-[#FECACA]'
                      }`}
                    >
                      {compiledCodeModal.run.status} · {compiledCodeModal.run.durationMs}ms
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {focusedTaskForInternals?.executionActorType === 'human' && (
                    <Button
                      variant="success"
                      size="xs"
                      themeSurface={false}
                      disabled={runningTaskWorkflow}
                      onClick={() => {
                        void handleRunTaskWorkflow().then(() => {
                          setCompiledCodeModal(null);
                        });
                      }}
                      className="gap-1 px-2 py-1 text-[10px] font-bold uppercase"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      <span>{runningTaskWorkflow ? 'Running…' : 'Run Flow'}</span>
                    </Button>
                  )}
                  <IconButton
                    label="Close compiled workflow modal"
                    size="icon2xs"
                    variant="ghost"
                    onClick={() => setCompiledCodeModal(null)}
                    className="text-[#B9AA9D] hover:text-white hover:bg-transparent"
                  >
                    <X className="w-4 h-4" />
                  </IconButton>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {compiledCodeModal.run && (
                  <div className="space-y-2.5 p-3 rounded-xs bg-[#1B120F] border border-[#382821]">
                    <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-[#B9AA9D]">
                      <span>Execution Trace &amp; Evaluators</span>
                      <span>
                        {Object.keys(compiledCodeModal.run.wireTraces).length} wire trace(s)
                      </span>
                    </div>

                    {compiledCodeModal.run.stepResults.length > 0 && (
                      <div className="space-y-1">
                        {compiledCodeModal.run.stepResults.map((sr) => (
                          <div
                            key={sr.stepId}
                            className="flex items-start justify-between gap-2 px-2 py-1.5 rounded-xs bg-[#120C0A] border border-white/5 text-[10px]"
                          >
                            <div className="min-w-0">
                              <span className="text-[#FACC15] mr-1.5">#{sr.stepIndex + 1}</span>
                              <span className="text-[#F7F3EC]">{sr.title}</span>
                              {sr.error && (
                                <div className="text-[#FCA5A5] mt-0.5 break-words">
                                  {sr.failedNodeId ? `[${sr.failedNodeId}] ` : ''}
                                  {sr.error}
                                </div>
                              )}
                              {!sr.error && sr.serializedOutput && (
                                <div className="text-[#6EE7B7] mt-0.5 truncate">
                                  → {sr.serializedOutput}
                                </div>
                              )}
                            </div>
                            <span
                              className={`px-1.5 py-px rounded-xs text-[9px] font-bold uppercase shrink-0 ${
                                sr.status === 'passed'
                                  ? 'bg-[#064E3B] text-[#6EE7B7]'
                                  : sr.status === 'failed'
                                    ? 'bg-[#7F1D1D] text-[#FECACA]'
                                    : 'bg-white/10 text-[#B9AA9D]'
                              }`}
                            >
                              {sr.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {compiledCodeModal.run.taskEvalResult && (
                      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xs bg-[#120C0A] border border-white/10 text-[10px]">
                        <span className="text-[#B9AA9D]">
                          Core Task Evaluator:{' '}
                          <strong className="text-[#F7F3EC]">
                            {compiledCodeModal.run.taskEvalResult.reason}
                          </strong>
                        </span>
                        <span
                          className={`px-1.5 py-px rounded-xs text-[9px] font-bold uppercase shrink-0 ${
                            compiledCodeModal.run.taskEvalResult.status === 'pass'
                              ? 'bg-[#064E3B] text-[#6EE7B7]'
                              : 'bg-[#7F1D1D] text-[#FECACA]'
                          }`}
                        >
                          {compiledCodeModal.run.taskEvalResult.status}
                        </span>
                      </div>
                    )}

                    {compiledCodeModal.run.serializedFinalOutput !== null && (
                      <div className="space-y-1">
                        <div className="text-[10px] uppercase tracking-wider text-[#B9AA9D]">
                          Task Output
                        </div>
                        <pre className="p-2 rounded-xs bg-[#090F0D] border border-[#34D399]/30 text-[#6EE7B7] text-[10px] max-h-32 overflow-auto whitespace-pre-wrap break-all select-text">
                          {compiledCodeModal.run.serializedFinalOutput}
                        </pre>
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-[#B9AA9D]">
                    Generated Code Mode JavaScript (Cloudflare AST-Sandboxed)
                  </div>
                  <pre className="p-3 rounded-xs bg-[#0A0807] border border-white/10 text-[#E2E8F0] text-[11px] leading-relaxed overflow-x-auto whitespace-pre select-text">
                    {compiledCodeModal.code}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}

export function VisionsGoalsGraphView(props: VisionsGoalsGraphViewProps) {
  return (
    <ReactFlowProvider>
      <VisionsGoalsGraphCanvas {...props} />
    </ReactFlowProvider>
  );
}
