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
  ArrowRight,
  Bot,
  Box,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Compass,
  Flag,
  GitBranch,
  GitMerge,
  Info,
  Loader2,
  Maximize2,
  Palette,
  Plus,
  RotateCcw,
  Split,
  Target,
  Trash2,
  UserCheck,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  BranchingNodeItem,
  BranchingNodeKind,
  CustomDomainNodeItem,
  CustomEdgeItem,
  EvalNodeItem,
  FieldBreakDirection,
  FieldBreakNodeItem,
  FieldPieceSpec,
  GoalGraphNodeData,
  GroupingBoxItem,
  NodeColorPreferences,
  NodeDeadlineOverride,
  NodeTypeKey,
  ObjectVariableItem,
  PortDataType,
  SavedNodePositionsMap,
  StickyNoteItem,
  TaskExecutionActorType,
  TaskGraphNodeData,
  TaskOccupancyInfo,
  VariableScopeLevel,
  VisionGraphNodeData,
  VisionsGoalsSubstrateResponse,
  WorkflowDefinition,
} from '../types/substrate';
import { HumanTaskWorkspace } from './HumanTaskWorkspace';
import { TaskWorkspace } from './TaskWorkspace';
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
  GOAL_NODE_SIZE,
  normalizeVisionsHierarchy,
  TASK_NODE_SIZE,
  VISION_NODE_SIZE,
  type VisionsGoalsScope,
} from '../utils/graphData';
import {
  computeDeadlineHighlight,
  getContrastTextPalette,
} from '../utils/deadlineHighlight';
import {
  appendUniqueCustomEdge,
  createBranchingNode,
  createCustomDomainNode,
  createCustomEdge,
  createEvalNode,
  createFieldBreakNode,
  createGroupingBox,
  createObjectVariable,
  createStickyNote,
  DEFAULT_NODE_BODY_COLORS,
  defaultPortLabelsForBranching,
  ensureUniqueStickyNoteName,
  getEncompassedScopeKey,
  getVariableDefinitionsForScopes,
  loadBranchingNodes,
  loadCustomDomainNodes,
  loadCustomEdges,
  loadDeadlineOverrides,
  loadEvalNodes,
  loadFieldBreakNodes,
  loadGroupingBoxes,
  loadNodeColorPreferences,
  loadNodePortSchemas,
  loadObjectVariables,
  loadSavedNodePositions,
  loadStickyNotes,
  loadWorkflows,
  NODE_COLOR_PRESETS,
  type NodePortSchemasMap,
  pullVisualStateFromServer,
  resolveNodeBodyColor,
  resolveScopedContextNotes,
  saveBranchingNodes,
  saveCustomDomainNodes,
  saveCustomEdges,
  saveDeadlineOverrides,
  saveEvalNodes,
  saveFieldBreakNodes,
  saveGroupingBoxes,
  saveNodeColorPreferences,
  saveNodePortSchemas,
  saveObjectVariables,
  saveSavedNodePositions,
  saveStickyNotes,
} from '../utils/graphAnnotations';
import {
  assembleFieldsToJson,
  buildParentPortVariables,
  extractFieldPreviewValue,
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
import { useGraphInteraction } from '../hooks/useGraphInteraction';
import { IconButton } from './IconButton';
import {
  GroupBoxNode,
  StickyNoteNode,
  type GroupBoxNodeData,
  type StickyNoteNodeData,
} from './GraphAnnotationNodes';
import {
  BRANCHING_NODE_SIZE,
  FanOutNode,
  MultiInSingleOutNode,
  SingleInMultiOutNode,
} from './BranchingLogicNodes';
import { GraphAppearancePopover } from './GraphAppearancePopover';
import { GraphContextMenu, type ContextMenuState } from './GraphContextMenu';
import {
  NodeFieldEditDialog,
  NodePortFieldsSection,
  type NodeFieldDialogState,
} from './NodePortFieldsSection';

interface VisionsGoalsGraphViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

type SelectedGraphItem =
  | { kind: 'vision'; data: VisionGraphNodeData; isCustom?: boolean }
  | { kind: 'goal'; data: GoalGraphNodeData; isCustom?: boolean }
  | { kind: 'task'; data: TaskGraphNodeData; isCustom?: boolean }
  | { kind: 'branching'; data: BranchingNodeItem }
  | { kind: 'object_variable'; data: ObjectVariableItem }
  | { kind: 'field_break'; data: FieldBreakNodeItem }
  | { kind: 'eval_node'; data: EvalNodeItem }
  | { kind: 'edge'; data: CustomEdgeItem };

type EnrichedVisionNodeData = VisionGraphNodeData & {
  customBodyColor?: string;
  deadlineOverride?: NodeDeadlineOverride;
};

type EnrichedGoalNodeData = GoalGraphNodeData & {
  customBodyColor?: string;
  deadlineOverride?: NodeDeadlineOverride;
};

type EnrichedTaskNodeData = TaskGraphNodeData & {
  customBodyColor?: string;
  deadlineOverride?: NodeDeadlineOverride;
};

function leaseBadgeClass(state: TaskOccupancyInfo['leaseState']): string {
  switch (state) {
    case 'lease_valid':
      return 'text-[#6EE7B7] border-[#22C58B]/60 bg-[#0A231A]';
    case 'lease_expired':
      return 'text-[#FCA5A5] border-[#EF4444]/60 bg-[#2A1010]';
    case 'unknown':
      return 'text-[#FCD34D] border-[#F59E0B]/60 bg-[#261705]';
    default:
      return 'text-[#94A3B8] border-[#334155] bg-[#0F172A]';
  }
}

function leaseLabel(state: TaskOccupancyInfo['leaseState']): string {
  switch (state) {
    case 'lease_valid':
      return 'Lease Valid';
    case 'lease_expired':
      return 'Lease Expired';
    case 'unknown':
      return 'Lease Unknown';
    default:
      return 'Unclaimed';
  }
}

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
      color: '#DF6B3B',
      width: 15,
      height: 15,
    },
    style: {
      stroke: '#DF6B3B',
      strokeWidth: 2,
    },
    labelStyle: {
      fill: '#F7F3EC',
      fontSize: 10,
      fontFamily: 'JetBrains Mono, ui-monospace, monospace',
    },
    labelBgStyle: {
      fill: '#241814',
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

function shortPortType(t?: PortDataType | string | null): string {
  const val = (t || 'any').toLowerCase();
  switch (val) {
    case 'string':
      return 'STR';
    case 'number':
      return 'NUM';
    case 'boolean':
      return 'BOOL';
    case 'json':
      return 'JSON';
    case 'artifact':
      return 'ART';
    case 'list':
      return 'LIST';
    default:
      return 'ANY';
  }
}

/**
 * VISION NODE — Crowned Observatory Archway / Stepped Citadel Crest (356 x 162)
 * Structured 3-In (Capabilities, Context, Typed Input) + 1-Out (Typed Output).
 */
const VisionNode = React.memo(function VisionNode({ data, selected }: NodeProps) {
  const vision = data as unknown as EnrichedVisionNodeData;
  const fill = vision.customBodyColor || DEFAULT_NODE_BODY_COLORS.vision;
  const palette = getContrastTextPalette(fill);
  const highlight = computeDeadlineHighlight({
    startAt: vision.deadlineOverride?.startAt || vision.createdAt,
    deadlineAt: vision.deadlineOverride?.deadlineAt || vision.deadlineAt,
    status: vision.status,
    defaultStroke: '#34D399',
  });
  const activity = getActivityToken(vision.activityState);
  const stroke = selected ? highlight.selectedStrokeColor : highlight.strokeColor;
  const inputType = vision.inputType || 'any';
  const outputType = vision.outputType || 'any';

  return (
    <div
      data-node-id={vision.id}
      data-node-shape="vision-arch"
      data-deadline-level={highlight.level}
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >
      <svg
        viewBox="0 0 356 162"
        className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {selected && (
          <path
            d="M 18 160 L 4 146 L 4 64 C 4 22 76 6 178 4 C 280 6 352 22 352 64 L 352 146 L 338 160 Z"
            fill="none"
            stroke={stroke}
            strokeOpacity={0.32}
            strokeWidth={7}
          />
        )}
        <path
          d="M 18 160 L 4 146 L 4 64 C 4 22 76 6 178 4 C 280 6 352 22 352 64 L 352 146 L 338 160 Z"
          fill={fill}
          stroke={stroke}
          strokeWidth={selected ? 2.75 : 2}
          strokeLinejoin="miter"
        />
        <path
          d="M 22 153 L 11 142 L 11 66 C 11 30 78 13 178 11 C 278 13 345 30 345 66 L 345 142 L 334 153 Z"
          fill="none"
          stroke={stroke}
          strokeOpacity={0.25}
          strokeWidth={1}
        />
        <polygon points="178,0 185,7 178,14 171,7" fill={stroke} />
      </svg>

      {/* Structured Left Inputs: Capabilities (multi), Context (multi), Typed Input (single) */}
      <Handle
        id="in-cap:capabilities"
        type="target"
        position={Position.Left}
        title="Capabilities (multi-in)"
        style={{ top: '28%', backgroundColor: '#2DD4BF', borderColor: fill }}
        className="!w-3 !h-3 !border-2 !rounded-full"
      />
      <span
        className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#5EEAD4]"
        style={{ top: '28%' }}
      >
        Cap
      </span>

      <Handle
        id="in-ctx:context"
        type="target"
        position={Position.Left}
        title="Context (multi-in)"
        style={{ top: '53%', backgroundColor: '#FBBF24', borderColor: fill }}
        className="!w-3 !h-3 !border-2 !rounded-full"
      />
      <span
        className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#FCD34D]"
        style={{ top: '53%' }}
      >
        Ctx
      </span>

      <Handle
        id={`in-typed:${inputType}`}
        type="target"
        position={Position.Left}
        title={`Typed Input (${inputType}, single-in)`}
        style={{ top: '78%', backgroundColor: stroke, borderColor: fill }}
        className="!w-3 !h-3 !border-2 !rounded-none"
      />
      <span
        className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#A7F3D0]"
        style={{ top: '78%' }}
      >
        {shortPortType(inputType)}
      </span>
      <Handle
        id="in"
        type="target"
        position={Position.Left}
        style={{ top: '78%', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
      />

      <div className="relative z-10 w-full h-full flex flex-col justify-between pl-10 pr-10 pt-5 pb-3.5">
        <div
          className="flex items-center justify-between gap-2 text-[10px] font-mono"
          style={{ color: palette.mutedColor }}
        >
          <span className="inline-flex items-center gap-1.5 font-semibold tracking-wider uppercase truncate">
            <Compass className="w-3.5 h-3.5 shrink-0" style={{ color: stroke }} />
            <span>Vision · {vision.readableKey}</span>
          </span>
          <span
            className="inline-flex items-center gap-1.5 font-semibold shrink-0"
            style={{ color: highlight.level === 'none' ? palette.mutedColor : stroke }}
          >
            <span
              aria-hidden="true"
              title={`Activity: ${activity.label}`}
              className={`w-2 h-2 rounded-full shrink-0 ${activity.animate ? 'atax-activity-pulse' : ''}`}
              style={{ backgroundColor: activity.color }}
            />
            <span>{highlight.remainingLabel}</span>
          </span>
        </div>

        <div className="my-auto py-1">
          <h3
            className="font-display text-sm font-bold leading-snug line-clamp-2"
            style={{ color: palette.titleColor }}
          >
            {vision.title}
          </h3>
          {vision.description && (
            <p className="text-[11px] truncate mt-0.5" style={{ color: palette.mutedColor }}>
              {vision.description}
            </p>
          )}
        </div>

        <div
          className="pt-1.5 flex items-center justify-between gap-2 text-[11px] font-mono"
          style={{ borderTop: `1px solid ${palette.dividerColor}`, color: palette.bodyColor }}
        >
          <span className="truncate uppercase text-[10px]" style={{ color: palette.mutedColor }}>
            {vision.targetLabel ? `${vision.targetType}: ${vision.targetLabel}` : vision.targetType}
          </span>
          <span
            className="inline-flex items-center gap-1 font-semibold shrink-0 tabular-nums"
            style={{ color: palette.titleColor }}
          >
            <span>{vision.goalsCount} goals</span>
            <ArrowRight className="w-3 h-3 opacity-80 group-hover:translate-x-0.5 transition-transform" />
          </span>
        </div>
      </div>

      <span
        className="pointer-events-none absolute right-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#A7F3D0]"
        style={{ top: '50%' }}
      >
        {shortPortType(outputType)}
      </span>
      <Handle
        id={`out-typed:${outputType}`}
        type="source"
        position={Position.Right}
        title={`Typed Output (${outputType})`}
        style={{ top: '50%', backgroundColor: stroke, borderColor: fill }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full"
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
  const goal = data as unknown as EnrichedGoalNodeData;
  const fill = goal.customBodyColor || DEFAULT_NODE_BODY_COLORS.goal;
  const palette = getContrastTextPalette(fill);
  const highlight = computeDeadlineHighlight({
    startAt: goal.deadlineOverride?.startAt || goal.createdAt,
    deadlineAt: goal.deadlineOverride?.deadlineAt || goal.deadlineAt,
    status: goal.status,
    defaultStroke: '#F59E0B',
  });
  const activity = getActivityToken(goal.activityState);
  const stroke = selected ? highlight.selectedStrokeColor : highlight.strokeColor;
  const isDone = goal.status === 'verified' || goal.status === 'completed';
  const inputType = goal.inputType || 'any';
  const outputType = goal.outputType || 'any';

  return (
    <div
      data-node-id={goal.id}
      data-node-shape="goal-hexagon"
      data-deadline-level={highlight.level}
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >
      <svg
        viewBox="0 0 316 132"
        className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {selected && (
          <polygon
            points="24,2 292,2 314,66 292,130 24,130 2,66"
            fill="none"
            stroke={stroke}
            strokeOpacity={0.32}
            strokeWidth={7}
          />
        )}
        <polygon
          points="24,2 292,2 314,66 292,130 24,130 2,66"
          fill={fill}
          stroke={stroke}
          strokeWidth={selected ? 2.75 : 2}
          strokeLinejoin="miter"
        />
        <polygon
          points="27,7 289,7 308,66 289,125 27,125 8,66"
          fill="none"
          stroke={stroke}
          strokeOpacity={0.24}
          strokeWidth={1}
        />
      </svg>

      <Handle
        id="in-cap:capabilities"
        type="target"
        position={Position.Left}
        title="Capabilities (multi-in)"
        style={{ top: '26%', backgroundColor: '#2DD4BF', borderColor: fill }}
        className="!w-3 !h-3 !border-2 !rounded-full"
      />
      <span
        className="pointer-events-none absolute left-3 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#5EEAD4]"
        style={{ top: '26%' }}
      >
        Cap
      </span>

      <Handle
        id="in-ctx:context"
        type="target"
        position={Position.Left}
        title="Context (multi-in)"
        style={{ top: '52%', backgroundColor: '#FBBF24', borderColor: fill }}
        className="!w-3 !h-3 !border-2 !rounded-full"
      />
      <span
        className="pointer-events-none absolute left-3 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#FCD34D]"
        style={{ top: '52%' }}
      >
        Ctx
      </span>

      <Handle
        id={`in-typed:${inputType}`}
        type="target"
        position={Position.Left}
        title={`Typed Input (${inputType}, single-in)`}
        style={{ top: '78%', backgroundColor: stroke, borderColor: fill }}
        className="!w-3 !h-3 !border-2 !rounded-none"
      />
      <span
        className="pointer-events-none absolute left-3 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#FDE68A]"
        style={{ top: '78%' }}
      >
        {shortPortType(inputType)}
      </span>
      <Handle
        id="in"
        type="target"
        position={Position.Left}
        style={{ top: '78%', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
      />

      <div className="relative z-10 w-full h-full flex flex-col justify-between pl-11 pr-10 py-3">
        <div
          className="flex items-center justify-between gap-2 text-[10px] font-mono"
          style={{ color: palette.mutedColor }}
        >
          <span className="inline-flex items-center gap-1.5 font-semibold tracking-wider uppercase truncate">
            <Flag className="w-3.5 h-3.5 shrink-0" style={{ color: stroke }} />
            <span>Goal · {goal.readableKey}</span>
          </span>
          <span
            className="inline-flex items-center gap-1 font-semibold shrink-0"
            style={{ color: highlight.level === 'none' ? palette.mutedColor : stroke }}
          >
            <span
              aria-hidden="true"
              title={`Activity: ${activity.label}`}
              className={`w-2 h-2 rounded-full shrink-0 ${activity.animate ? 'atax-activity-pulse' : ''}`}
              style={{ backgroundColor: activity.color }}
            />
            <span>{highlight.remainingLabel}</span>
          </span>
        </div>

        <h3
          className="font-display text-sm font-bold leading-snug line-clamp-2 my-auto"
          style={{ color: palette.titleColor }}
        >
          {goal.title}
        </h3>

        <div className="space-y-1">
          <div
            className="w-full h-1.5 rounded-full overflow-hidden"
            style={{ backgroundColor: palette.trackBg, border: `1px solid ${palette.dividerColor}` }}
          >
            <div
              className="h-full"
              style={{
                width: `${goal.progress}%`,
                backgroundColor: isDone ? '#22C55E' : stroke,
              }}
            />
          </div>
          <div
            className="flex items-center justify-between text-[10px] font-mono tabular-nums"
            style={{ color: palette.mutedColor }}
          >
            <span>
              {goal.maxIterations > 0
                ? `Loop ${goal.currentIteration}/${goal.maxIterations} · ${goal.progress}%`
                : `Iter ${goal.currentIteration} · ${goal.progress}%`}
            </span>
            <span
              className="inline-flex items-center gap-1 font-semibold"
              style={{ color: palette.titleColor }}
            >
              <span>{goal.tasksCount} tasks</span>
              <ArrowRight className="w-3 h-3 opacity-75 group-hover:translate-x-0.5 transition-transform" />
            </span>
          </div>
        </div>
      </div>

      <span
        className="pointer-events-none absolute right-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#FDE68A]"
        style={{ top: '50%' }}
      >
        {shortPortType(outputType)}
      </span>
      <Handle
        id={`out-typed:${outputType}`}
        type="source"
        position={Position.Right}
        title={`Typed Output (${outputType})`}
        style={{ top: '50%', backgroundColor: stroke, borderColor: fill }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full"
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
  const task = data as unknown as EnrichedTaskNodeData;
  const isHuman = task.executionActorType === 'human';
  const fill =
    task.customBodyColor ||
    DEFAULT_NODE_BODY_COLORS[isHuman ? 'human_task' : 'agent_task'];
  const palette = getContrastTextPalette(fill);
  const highlight = computeDeadlineHighlight({
    startAt: task.deadlineOverride?.startAt || task.startedAt,
    deadlineAt: task.deadlineOverride?.deadlineAt || task.dueAt,
    status: task.status,
    defaultStroke: isHuman ? '#F59E0B' : '#38BDF8',
  });
  const activity = getActivityToken(task.execution?.activityState || 'idle');
  const stroke = selected ? highlight.selectedStrokeColor : highlight.strokeColor;
  const ctx = task.contextLimit ? formatContextUsage(task.contextLimit) : null;
  const inputType = task.inputType || 'any';
  const outputType = task.outputType || 'any';

  return (
    <div
      data-node-id={task.id}
      data-actor-type={isHuman ? 'human' : 'agent'}
      data-node-shape={isHuman ? 'human-task-workbench' : 'agent-task-chassis'}
      data-deadline-level={highlight.level}
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >
      <svg
        viewBox="0 0 296 124"
        className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {isHuman ? (
          <>
            {selected && (
              <polygon
                points="12,2 284,2 294,12 294,112 284,122 12,122 2,112 2,12"
                fill="none"
                stroke={stroke}
                strokeOpacity={0.32}
                strokeWidth={6}
              />
            )}
            <polygon
              points="12,2 284,2 294,12 294,112 284,122 12,122 2,112 2,12"
              fill={fill}
              stroke={stroke}
              strokeWidth={selected ? 2.5 : 1.75}
              strokeLinejoin="miter"
            />
            <polygon
              points="16,7 280,7 289,16 289,108 280,117 16,117 7,108 7,16"
              fill="none"
              stroke={stroke}
              strokeOpacity={0.25}
              strokeWidth={1}
            />
            <rect x="2" y="18" width="5" height="88" fill={stroke} fillOpacity={0.65} />
          </>
        ) : (
          <>
            {selected && (
              <polygon
                points="2,2 272,2 294,24 294,122 2,122"
                fill="none"
                stroke={stroke}
                strokeOpacity={0.32}
                strokeWidth={6}
              />
            )}
            <polygon
              points="2,2 272,2 294,24 294,122 2,122"
              fill={fill}
              stroke={stroke}
              strokeWidth={selected ? 2.5 : 1.75}
              strokeLinejoin="miter"
            />
            <polygon
              points="272,2 272,24 294,24"
              fill={palette.isLight ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.12)'}
              stroke={stroke}
              strokeWidth={1.25}
              strokeLinejoin="miter"
            />
          </>
        )}
      </svg>

      {/* Structured Left Inputs: Capabilities (multi), Context (multi), Typed Input (single) */}
      <Handle
        id="in-cap:capabilities"
        type="target"
        position={Position.Left}
        title="Capabilities (multi-in)"
        style={{ top: '26%', backgroundColor: '#2DD4BF', borderColor: fill }}
        className="!w-3 !h-3 !border-2 !rounded-full"
      />
      <span
        className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#5EEAD4]"
        style={{ top: '26%' }}
      >
        Cap
      </span>

      <Handle
        id="in-ctx:context"
        type="target"
        position={Position.Left}
        title="Context (multi-in)"
        style={{ top: '52%', backgroundColor: '#FBBF24', borderColor: fill }}
        className="!w-3 !h-3 !border-2 !rounded-full"
      />
      <span
        className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#FCD34D]"
        style={{ top: '52%' }}
      >
        Ctx
      </span>

      <Handle
        id={`in-typed:${inputType}`}
        type="target"
        position={Position.Left}
        title={`Typed Input (${inputType}, single-in)`}
        style={{ top: '78%', backgroundColor: stroke, borderColor: fill }}
        className="!w-3 !h-3 !border-2 !rounded-none"
      />
      <span
        className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase"
        style={{ top: '78%', color: isHuman ? '#FDE68A' : '#BAE6FD' }}
      >
        {shortPortType(inputType)}
      </span>
      <Handle
        id="in"
        type="target"
        position={Position.Left}
        style={{ top: '78%', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
      />

      <div className="relative z-10 w-full h-full flex flex-col justify-between pl-10 pr-9 py-2.5">
        <div
          className="flex items-center justify-between gap-2 text-[10px] font-mono min-w-0"
          style={{ color: palette.mutedColor }}
        >
          <span className="inline-flex items-center gap-1.5 font-semibold tracking-wider uppercase truncate min-w-0">
            {isHuman ? (
              <UserCheck className="w-3.5 h-3.5 shrink-0" style={{ color: stroke }} />
            ) : (
              <Bot className="w-3.5 h-3.5 shrink-0" style={{ color: stroke }} />
            )}
            <span className="truncate">
              {isHuman ? 'Human' : 'Agent'} · {task.readableKey}
            </span>
          </span>
          <span
            className="inline-flex items-center gap-1 font-semibold shrink-0"
            style={{ color: highlight.level === 'none' ? palette.mutedColor : stroke }}
          >
            <span
              aria-hidden="true"
              title={`Activity: ${activity.label}`}
              className={`w-2 h-2 rounded-full shrink-0 ${activity.animate ? 'atax-activity-pulse' : ''}`}
              style={{ backgroundColor: activity.color }}
            />
            <span>{highlight.remainingLabel}</span>
          </span>
        </div>

        <h3
          className="font-display text-xs font-semibold leading-snug line-clamp-2 my-auto"
          style={{ color: palette.titleColor }}
        >
          {task.title}
        </h3>

        <div
          className="pt-1 flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums"
          style={{ borderTop: `1px solid ${palette.dividerColor}`, color: palette.mutedColor }}
        >
          <span className="truncate">
            {isHuman ? (
              <span
                className="mr-1.5 px-1 py-px rounded-xs bg-[#B45309] text-[#FFFBEB] text-[9px] font-semibold"
                data-human-task="true"
              >
                HUMAN
              </span>
            ) : (
              <span
                className="mr-1.5 px-1 py-px rounded-xs bg-[#0369A1]/40 border border-[#38BDF8]/40 text-[#BAE6FD] text-[9px] font-semibold"
                data-agent-task="true"
              >
                AGENT
              </span>
            )}
            {leaseLabel(task.occupancy.leaseState)}
          </span>
          {ctx ? (
            <span className="font-semibold shrink-0" style={{ color: palette.titleColor }}>
              {ctx.percent}% ctx
            </span>
          ) : (
            <span className="truncate shrink-0">{task.taskType}</span>
          )}
        </div>
      </div>

      <span
        className="pointer-events-none absolute right-2 -translate-y-1/2 font-mono text-[8px] font-bold uppercase"
        style={{ top: '50%', color: isHuman ? '#FDE68A' : '#BAE6FD' }}
      >
        {shortPortType(outputType)}
      </span>
      <Handle
        id={`out-typed:${outputType}`}
        type="source"
        position={Position.Right}
        title={`Typed Output (${outputType})`}
        style={{ top: '50%', backgroundColor: stroke, borderColor: fill }}
        className="!w-3 !h-3 !border-2 !rounded-full"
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

const nodeTypes = {
  visionNode: VisionNode,
  goalNode: GoalNode,
  taskNode: TaskNode,
  multiInSingleOutNode: MultiInSingleOutNode,
  singleInMultiOutNode: SingleInMultiOutNode,
  fanOutNode: FanOutNode,
  objectVariableNode: ObjectVariableNode,
  fieldBreakNode: FieldBreakFlowNode,
  evalFlowNode: EvalFlowNode,
  stickyNoteNode: StickyNoteNode,
  groupBoxNode: GroupBoxNode,
};

function getScopeKey(scope: VisionsGoalsScope): string {
  switch (scope.level) {
    case 'vision':
      return `visions:vision:${scope.visionId}`;
    case 'goal':
      return `visions:goal:${scope.goalId}`;
    case 'task':
      return `visions:task:${scope.taskId}`;
    default:
      return 'visions:root';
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

function VisionsGoalsGraphCanvas({ refreshTick = 0, onLoadingChange }: VisionsGoalsGraphViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rawSubstrate, setRawSubstrate] = useState<VisionsGoalsSubstrateResponse | null>(null);

  const [navScope, setNavScope] = useState<VisionsGoalsScope>({ level: 'root' });
  const [selectedItem, setSelectedItem] = useState<SelectedGraphItem | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);

  const [colorPrefs, setColorPrefs] = useState<NodeColorPreferences>(() => loadNodeColorPreferences());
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
  const [customEdges, setCustomEdges] = useState<CustomEdgeItem[]>(() => loadCustomEdges());
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>(() => loadWorkflows());
  const [connectionWarning, setConnectionWarning] = useState<string | null>(null);
  const [savedPositions, setSavedPositions] = useState<SavedNodePositionsMap>(() =>
    loadSavedNodePositions()
  );
  const [deadlineOverrides, setDeadlineOverrides] = useState<Record<string, NodeDeadlineOverride>>(
    () => loadDeadlineOverrides()
  );
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [workspaceTask, setWorkspaceTask] = useState<TaskGraphNodeData | null>(null);
  const [domainCreateDialog, setDomainCreateDialog] = useState<{
    domainKind: 'vision' | 'goal' | 'task';
    actorType?: TaskExecutionActorType;
    flowX: number;
    flowY: number;
    title: string;
    description: string;
    inputType: PortDataType;
    outputType: PortDataType;
    connectFrom?: { origin: HandleDragOrigin; option: CompatibleSpawnOption };
  } | null>(null);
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

  const connectOriginRef = useRef<HandleDragOrigin | null>(null);
  const { zoomIn, zoomOut, fitView, screenToFlowPosition } = useReactFlow();
  const canvasWrapperRef = useRef<HTMLDivElement | null>(null);

  const scopeKey = useMemo(() => getScopeKey(navScope), [navScope]);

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
      setCustomEdges(loadCustomEdges());
      setWorkflows(loadWorkflows());
      setSavedPositions(loadSavedNodePositions());
      setColorPrefs(loadNodeColorPreferences());
      setDeadlineOverrides(loadDeadlineOverrides());
      setNodePortSchemas(loadNodePortSchemas());

      const res = await fetch('/api/substrate/visions-goals');
      if (!res.ok) {
        throw new Error(`Failed to load Visions substrate (${res.status} ${res.statusText})`);
      }
      const json: VisionsGoalsSubstrateResponse = await res.json();
      setRawSubstrate(json);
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

  const customDomainIds = useMemo(
    () => new Set(customDomainNodes.map((n) => n.id)),
    [customDomainNodes]
  );

  // Merge custom user-created Visions/Goals/Tasks cleanly into substrateData
  const substrateData = useMemo(() => {
    if (!rawSubstrate) return null;

    const customVisions: VisionGraphNodeData[] = customDomainNodes
      .filter((n) => n.domainKind === 'vision')
      .map((n) => ({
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
        position: { x: n.x, y: n.y },
      }));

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

  // Base layout computed ONLY from rawSubstrate + navScope so adding custom nodes never shifts existing ones
  const baseSubstrateGraph = useMemo(() => {
    if (!rawSubstrate) return { nodes: [], edges: [] };
    const normalized = normalizeVisionsHierarchy(rawSubstrate.visions, rawSubstrate.goals);
    return buildVisionsGoalsGraph({
      visions: normalized.visions,
      goals: normalized.goals,
      tasks: rawSubstrate.tasks,
      edges: rawSubstrate.edges,
      scope: navScope,
    });
  }, [rawSubstrate, navScope]);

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

  const decorateNodeData = useCallback(
    (nodeType: NodeTypeKey, nodeId: string, baseData: Record<string, unknown>) => ({
      ...baseData,
      customBodyColor: resolveNodeBodyColor(colorPrefs, nodeType, nodeId),
      deadlineOverride: deadlineOverrides[nodeId],
    }),
    [colorPrefs, deadlineOverrides]
  );

  // Build full scoped nodes (group boxes + substrate + custom domain + branching + sticky notes)
  const buildAllScopedNodes = useCallback(
    (targetScopeKey: string): Node[] => {
      const scopedSavedPos = savedPositions[targetScopeKey] || {};

      const scopedGroups: Node[] = groupBoxes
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
        }));

      const substrateNodes: Node[] = baseSubstrateGraph.nodes.map((node) => {
        const actor = (node.data as { executionActorType?: string })?.executionActorType;
        const nodeType: NodeTypeKey =
          node.type === 'visionNode'
            ? 'vision'
            : node.type === 'goalNode'
              ? 'goal'
              : actor === 'human'
                ? 'human_task'
                : 'agent_task';
        const saved = scopedSavedPos[node.id];
        return {
          ...node,
          position: saved ? { x: saved.x, y: saved.y } : node.position,
          data: decorateNodeData(nodeType, node.id, node.data as Record<string, unknown>),
        };
      });

      const scopedCustomDomain: Node[] = customDomainNodes
        .filter((cn) => cn.scopeKey === targetScopeKey)
        .map((cn) => {
          const saved = scopedSavedPos[cn.id];
          const pos = saved ? { x: saved.x, y: saved.y } : { x: cn.x, y: cn.y };
          if (cn.domainKind === 'vision') {
            const vData: VisionGraphNodeData = {
              id: cn.id,
              readableKey: cn.readableKey,
              title: cn.title,
              description: cn.description,
              targetType: 'custom',
              targetLabel: cn.subtitle || 'flow',
              status: cn.status,
              inputType: cn.inputType || 'any',
              outputType: cn.outputType || 'any',
              goalsCount: customDomainNodes.filter(
                (g) => g.domainKind === 'goal' && g.parentId === cn.id
              ).length,
              position: pos,
            };
            return {
              id: cn.id,
              type: 'visionNode',
              position: pos,
              width: VISION_NODE_SIZE.width,
              height: VISION_NODE_SIZE.height,
              style: { width: VISION_NODE_SIZE.width, height: VISION_NODE_SIZE.height },
              data: decorateNodeData('vision', cn.id, vData as unknown as Record<string, unknown>),
            };
          }
          if (cn.domainKind === 'goal') {
            const gData: GoalGraphNodeData = {
              id: cn.id,
              readableKey: cn.readableKey,
              visionId: cn.parentId || null,
              title: cn.title,
              description: cn.description,
              goalType: cn.subtitle || 'flow',
              priority: 0.75,
              status: cn.status,
              inputType: cn.inputType || 'any',
              outputType: cn.outputType || 'any',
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
            inputType: cn.inputType || 'any',
            outputType: cn.outputType || 'any',
            humanWorkspace: null,
            evalScript: '',
            inputs: cn.inputType ? [`typed:${cn.inputType}`] : [],
            outputs: cn.outputType ? [`typed:${cn.outputType}`] : [],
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
            data: decorateNodeData(bn.kind, bn.id, bn as unknown as Record<string, unknown>),
          };
        });

      const scopedNotes: Node[] = (() => {
        const parentScopes: string[] = [];
        if (navScope.level === 'goal') {
          const goalObj = substrateData?.goals.find((g) => g.id === navScope.goalId);
          if (goalObj?.visionId) parentScopes.push(`visions:vision:${goalObj.visionId}`);
        } else if (navScope.level === 'task') {
          const taskObj = substrateData?.tasks.find((t) => t.id === navScope.taskId);
          if (taskObj?.goalId) {
            parentScopes.push(`visions:goal:${taskObj.goalId}`);
            const goalObj = substrateData?.goals.find((g) => g.id === taskObj.goalId);
            if (goalObj?.visionId) parentScopes.push(`visions:vision:${goalObj.visionId}`);
          }
        }
        const resolved = resolveScopedContextNotes(stickyNotes, targetScopeKey, parentScopes);

        // Include canonical Agent Heartbeat Sticky Note when focused on an Agent Task
        if (navScope.level === 'task') {
          const taskObj = substrateData?.tasks.find((t) => t.id === navScope.taskId);
          if (taskObj && taskObj.executionActorType === 'agent' && taskObj.execution?.heartbeat) {
            const hb = taskObj.execution.heartbeat;
            resolved.push({
              id: hb.noteId,
              scopeKey: targetScopeKey,
              name: 'Agent Heartbeat',
              text: hb.text || '',
              color: '#BBF7D0',
              x: 24,
              y: -195,
              width: 240,
              height: 150,
              isHeartbeat: true,
              readOnly: true,
              heartbeatAt: hb.heartbeatAt,
              taskId: taskObj.id,
            });
          }
        }

        const activeContextIds = new Set(
          (substrateData?.tasks || [])
            .map((t) => t.execution?.activeContextNodeId)
            .filter((id): id is string => Boolean(id))
        );

        return resolved.map((n) => {
          const saved = scopedSavedPos[n.id];
          const pos = saved ? { x: saved.x, y: saved.y } : { x: n.x, y: n.y };
          const stableId = n.sourceNoteId || n.id;
          const isActive = activeContextIds.has(n.id) || activeContextIds.has(stableId);
          return {
            id: n.id,
            type: 'stickyNoteNode',
            position: pos,
            width: n.width,
            height: n.height,
            zIndex: 15,
            style: { width: n.width, height: n.height, zIndex: 15 },
            data: {
              id: n.id,
              name: n.name,
              text: n.text,
              color: n.color,
              sourceNoteId: n.sourceNoteId,
              isProxy: n.isProxy,
              readOnly: n.readOnly,
              isHeartbeat: n.isHeartbeat,
              heartbeatAt: n.heartbeatAt,
              activeContext: isActive,
              disableFloat: true,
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
              ...(upstreamExpected !== undefined ? { upstreamExpected } : {}),
            }),
          };
        });

      return [
        ...scopedGroups,
        ...substrateNodes,
        ...scopedCustomDomain,
        ...scopedBranching,
        ...scopedObjectVars,
        ...scopedFieldBreaks,
        ...scopedEvalNodes,
        ...scopedNotes,
      ];
    },
    [
      savedPositions,
      groupBoxes,
      baseSubstrateGraph.nodes,
      customDomainNodes,
      branchingNodes,
      objectVariables,
      fieldBreakNodes,
      evalNodes,
      customEdges,
      navScope,
      substrateData,
      stickyNotes,
      decorateNodeData,
      handleUpdateGroupTitle,
      handleUpdateGroupColor,
      handleDeleteGroup,
      handleResizeGroup,
      handleUpdateNoteName,
      handleUpdateNoteText,
      handleUpdateNoteColor,
      handleDeleteNote,
      handleResizeNote,
      handleUpdateObjectValue,
    ]
  );

  const buildAllScopedEdges = useCallback(
    (targetScopeKey: string): Edge[] => {
      const scopedCustom = customEdges
        .filter((ce) => ce.scopeKey === targetScopeKey)
        .map(toCustomFlowEdge);
      return [...baseSubstrateGraph.edges, ...scopedCustom];
    },
    [baseSubstrateGraph.edges, customEdges]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const handleAnnotationDragStop = useCallback((node: Node) => {
    if (node.type === 'stickyNoteNode') {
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
  }, []);

  const handlePositionsCommit = useCallback(
    (updates: Array<{ id: string; x: number; y: number; nodeType?: string }>) => {
      if (updates.length === 0) return;

      setSavedPositions((prev) => {
        const scopeMap = { ...(prev[scopeKey] || {}) };
        for (const u of updates) {
          scopeMap[u.id] = { x: u.x, y: u.y };
        }
        const next = { ...prev, [scopeKey]: scopeMap };
        saveSavedNodePositions(next);
        return next;
      });

      const updateMap = new Map(updates.map((u) => [u.id, u]));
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
    },
    [scopeKey]
  );

  const { onNodeDragStart, onNodeDrag, onNodeDragStop } = useGraphInteraction({
    setNodes,
    onAnnotationDragStop: handleAnnotationDragStop,
    onPositionsCommit: handlePositionsCommit,
  });

  // Fit viewport only when navigating to a new scope or loading fresh substrate
  const prevFittedScopeRef = useRef<string | null>(null);
  useEffect(() => {
    const freshNodes = buildAllScopedNodes(scopeKey);
    const freshEdges = buildAllScopedEdges(scopeKey);
    setNodes(freshNodes);
    setEdges(freshEdges);

    const fitKey = `${scopeKey}:${rawSubstrate ? 'loaded' : 'empty'}`;
    if (rawSubstrate && prevFittedScopeRef.current !== fitKey) {
      prevFittedScopeRef.current = fitKey;
      const timer = window.setTimeout(() => {
        fitView({ padding: 0.2, duration: 180, maxZoom: 1.15 });
      }, 80);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [baseSubstrateGraph, scopeKey, rawSubstrate]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reconcile custom nodes, branching nodes, annotations, colors, deadlines, and custom edges without resetting dragged positions or camera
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
                position: existing.position,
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
      const validation = validateVisionsGraphConnection(connection, scopedExistingEdges);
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
    },
    [customEdges, scopeKey]
  );

  const handleDeleteCustomEdge = useCallback((edgeId: string) => {
    setCustomEdges((prev) => {
      const next = prev.filter((e) => e.id !== edgeId);
      saveCustomEdges(next);
      return next;
    });
    setSelectedItem((prev) => (prev?.kind === 'edge' && prev.data.id === edgeId ? null : prev));
  }, []);

  const handleEdgesDelete = useCallback((deleted: Edge[]) => {
    if (deleted.length === 0) return;
    const deletedIds = new Set(deleted.map((e) => e.id));
    setCustomEdges((prev) => {
      const next = prev.filter((e) => !deletedIds.has(e.id));
      saveCustomEdges(next);
      return next;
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
        label: 'Add Subtask',
        kind: 'task' as const,
        mode: 'task_split' as const,
        parentId: navScope.taskId,
        width: TASK_NODE_SIZE.width,
        height: TASK_NODE_SIZE.height,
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
      domainKind: 'vision' | 'goal' | 'task',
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
        inputType: opts?.inputType || 'any',
        outputType: opts?.outputType || 'any',
        connectFrom: opts?.connectFrom,
      });
    },
    [customDomainNodes, scopeKey]
  );

  const commitDomainCreateDialog = useCallback(() => {
    if (!domainCreateDialog) return;
    const { domainKind, actorType, flowX, flowY, title, description, inputType, outputType, connectFrom } =
      domainCreateDialog;
    const width =
      domainKind === 'vision'
        ? VISION_NODE_SIZE.width
        : domainKind === 'goal'
          ? GOAL_NODE_SIZE.width
          : TASK_NODE_SIZE.width;
    const height =
      domainKind === 'vision'
        ? VISION_NODE_SIZE.height
        : domainKind === 'goal'
          ? GOAL_NODE_SIZE.height
          : TASK_NODE_SIZE.height;
    const parentId =
      domainKind === 'goal' && navScope.level === 'vision'
        ? navScope.visionId
        : domainKind === 'task' && navScope.level === 'goal'
          ? navScope.goalId
          : domainKind === 'task' && navScope.level === 'task'
            ? navScope.taskId
            : domainAddConfig.parentId;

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

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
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
      setFieldBreakNodes((prev) => {
        const next = prev.filter((f) => f.id !== nodeId);
        if (next.length !== prev.length) saveFieldBreakNodes(next);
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
      setSelectedItem((prev) => {
        if (!prev) return null;
        if (prev.kind === 'edge') return prev;
        return prev.data.id === nodeId ? null : prev;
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

  const handleChangeTypeColor = useCallback((nodeType: NodeTypeKey, color: string) => {
    setColorPrefs((prev) => {
      const next: NodeColorPreferences = {
        ...prev,
        byType: { ...prev.byType, [nodeType]: color },
      };
      saveNodeColorPreferences(next);
      return next;
    });
  }, []);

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

  const handleResetAllColors = useCallback(() => {
    const next: NodeColorPreferences = {
      byType: { ...DEFAULT_NODE_BODY_COLORS },
      byNodeId: {},
    };
    setColorPrefs(next);
    saveNodeColorPreferences(next);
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

  const enterTask = useCallback(
    (taskId: string) => {
      setContextMenu(null);
      if (substrateData) {
        const found = substrateData.tasks.find((t) => t.id === taskId);
        if (found) {
          setSelectedItem({ kind: 'task', data: found, isCustom: customDomainIds.has(found.id) });
        }
      }
      setNavScope({ level: 'task', taskId });
    },
    [substrateData, customDomainIds]
  );

  const selectNodeById = useCallback(
    (nodeId: string, nodeType?: string) => {
      if (nodeType === 'stickyNoteNode' || nodeType === 'groupBoxNode') {
        return;
      }
      const branching = branchingNodes.find((b) => b.id === nodeId);
      if (branching) {
        setSelectedItem({ kind: 'branching', data: branching });
        return;
      }
      const objVar = objectVariables.find((v) => v.id === nodeId);
      if (objVar) {
        setSelectedItem({ kind: 'object_variable', data: objVar });
        return;
      }
      const fieldBreak = fieldBreakNodes.find((f) => f.id === nodeId);
      if (fieldBreak) {
        setSelectedItem({ kind: 'field_break', data: fieldBreak });
        return;
      }
      const evalNode = evalNodes.find((e) => e.id === nodeId);
      if (evalNode) {
        setSelectedItem({ kind: 'eval_node', data: evalNode });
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
    [branchingNodes, objectVariables, fieldBreakNodes, evalNodes, substrateData, customDomainIds]
  );

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      setContextMenu(null);
      selectNodeById(node.id, node.type);
    },
    [selectNodeById]
  );

  const handleNodeDoubleClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      if (node.type === 'stickyNoteNode' || node.type === 'groupBoxNode') {
        return;
      }
      if (node.type === 'visionNode') {
        enterVision(node.id);
      } else if (node.type === 'goalNode') {
        enterGoal(node.id);
      } else if (node.type === 'taskNode') {
        const foundTask = substrateData?.tasks.find((t) => t.id === node.id);
        if (foundTask) {
          setContextMenu(null);
          setWorkspaceTask(foundTask);
          return;
        }
        enterTask(node.id);
      }
    },
    [enterVision, enterGoal, enterTask, substrateData]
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
    if (selectedItem.kind === 'branching') {
      const latest = branchingNodes.find((b) => b.id === selectedItem.data.id);
      return latest ? { kind: 'branching', data: latest } : null;
    }
    if (selectedItem.kind === 'object_variable') {
      const latest = objectVariables.find((v) => v.id === selectedItem.data.id);
      return latest ? { kind: 'object_variable', data: latest } : null;
    }
    if (selectedItem.kind === 'field_break') {
      const latest = fieldBreakNodes.find((f) => f.id === selectedItem.data.id);
      return latest ? { kind: 'field_break', data: latest } : null;
    }
    if (selectedItem.kind === 'eval_node') {
      const latest = evalNodes.find((e) => e.id === selectedItem.data.id);
      return latest ? { kind: 'eval_node', data: latest } : null;
    }
    if (selectedItem.kind === 'edge') {
      const latest = customEdges.find((e) => e.id === selectedItem.data.id);
      return latest ? { kind: 'edge', data: latest } : null;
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
    const latest = substrateData.tasks.find((t) => t.id === selectedItem.data.id);
    return latest ? { kind: 'task', data: latest, isCustom: selectedItem.isCustom } : null;
  }, [selectedItem, branchingNodes, objectVariables, fieldBreakNodes, evalNodes, customEdges, substrateData]);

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

  const parentPortVars = useMemo(() => {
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
        navLevel: navScope.level,
        availableVariables: allAvailableSpawnVars,
        allVariables: objectVariables,
      });
      if (options.length === 0) return;

      setAppearanceOpen(false);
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
    [allAvailableSpawnVars, navScope.level, objectVariables, screenToFlowPosition]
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

    return crumbs;
  }, [scopedVision, scopedGoal, scopedTask]);

  const handleBack = useCallback(() => {
    setSelectedItem(null);
    setContextMenu(null);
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
  }, [navScope.level, scopedGoal, scopedVision]);

  const handleInspectCurrentScope = useCallback(() => {
    if (navScope.level === 'task' && scopedTask) {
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
  }, [navScope.level, scopedTask, scopedGoal, scopedVision, customDomainIds]);

  const handleReset = useCallback(() => {
    setSelectedItem(null);
    setContextMenu(null);
    setSavedPositions((prev) => {
      const next = { ...prev };
      delete next[scopeKey];
      saveSavedNodePositions(next);
      return next;
    });
    const freshNodes = buildAllScopedNodes(scopeKey).map((n) => {
      const base = baseSubstrateGraph.nodes.find((bn) => bn.id === n.id);
      return base ? { ...n, position: { ...base.position } } : n;
    });
    setNodes(freshNodes);
    setEdges(buildAllScopedEdges(scopeKey));
    window.setTimeout(() => fitView({ padding: 0.2, duration: 180, maxZoom: 1.15 }), 60);
  }, [
    scopeKey,
    buildAllScopedNodes,
    buildAllScopedEdges,
    baseSubstrateGraph.nodes,
    setNodes,
    setEdges,
    fitView,
  ]);

  if (loading && !substrateData) {
    return (
      <div className="flex flex-col items-center justify-center w-full h-[calc(100vh-112px)] min-h-[680px] bg-[#140D0B] text-[#D8CFC2]">
        <Loader2 className="w-8 h-8 text-[#DF6B3B] animate-spin mb-3" />
        <p className="font-mono text-xs tracking-wider">Loading Visions Substrate...</p>
      </div>
    );
  }

  if (error && !substrateData) {
    return (
      <div className="flex flex-col items-center justify-center w-full h-[calc(100vh-112px)] min-h-[680px] bg-[#140D0B] text-[#F7F3EC] p-6 text-center">
        <AlertTriangle className="w-10 h-10 text-[#E04819] mb-3" />
        <h2 className="font-display text-lg font-bold mb-1">Failed to Connect Substrate</h2>
        <p className="font-mono text-xs text-[#B9AA9D] max-w-md mb-4">{error}</p>
        <button
          type="button"
          onClick={fetchData}
          className="px-4 py-2 bg-[#DF6B3B] hover:bg-[#C83214] text-[#F7F3EC] font-mono text-xs font-bold rounded-xs transition-colors cursor-pointer"
        >
          Retry Connection
        </button>
      </div>
    );
  }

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
      <div className="pt-3 border-t border-[#C5CBBF] space-y-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E]">
              Body Color
            </h3>
            {hasCustomNodeColor && (
              <button
                type="button"
                onClick={() => handleChangeNodeColor(nodeId, null)}
                className="font-mono text-[10px] text-[#C83214] hover:underline cursor-pointer"
              >
                Use Type Default ({typeDefault})
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {NODE_COLOR_PRESETS.map((preset) => (
              <button
                key={`node-color-${preset.color}`}
                type="button"
                aria-label={`Set selected node color to ${preset.label}`}
                title={preset.label}
                onClick={() => handleChangeNodeColor(nodeId, preset.color)}
                className={`w-5 h-5 rounded-xs border transition-transform cursor-pointer ${
                  currentColor.toLowerCase() === preset.color.toLowerCase()
                    ? 'border-[#18120F] ring-2 ring-[#C83214] scale-110'
                    : 'border-[#8C7263] hover:scale-105'
                }`}
                style={{ backgroundColor: preset.color }}
              />
            ))}
            <label className="inline-flex items-center gap-1.5 ml-auto font-mono text-[10px] text-[#5D5046] cursor-pointer">
              <span>Custom</span>
              <input
                type="color"
                aria-label="Selected node custom body color"
                value={currentColor}
                onChange={(e) => handleChangeNodeColor(nodeId, e.target.value)}
                className="w-6 h-5 border border-[#8C7263] rounded-xs cursor-pointer p-0 bg-transparent"
              />
            </label>
          </div>
        </div>

        {showDeadline && (
          <div className="space-y-2 pt-3 border-t border-[#C5CBBF]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] inline-flex items-center gap-1.5">
                <CalendarClock className="w-3.5 h-3.5" />
                <span>Deadline Window</span>
              </h3>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[#18120F]">
                <span
                  aria-hidden="true"
                  className="w-2.5 h-2.5 rounded-full border border-black/20"
                  style={{ backgroundColor: highlight.strokeColor }}
                />
                <span>{highlight.statusText}</span>
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 font-mono text-[11px]">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] text-[#6B5A4E] uppercase">Start Time</span>
                <input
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
                  className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-[#18120F] text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[10px] text-[#6B5A4E] uppercase">Deadline</span>
                <input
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
                  className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-[#18120F] text-xs"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-1 font-mono text-[10px]">
              <button
                type="button"
                onClick={() => applyPresetWindow(100, 80)}
                className="px-2 py-1 rounded-xs border border-[#22C55E] bg-[#DCFCE7] text-[#14532D] font-semibold cursor-pointer"
              >
                Safe (80%)
              </button>
              <button
                type="button"
                onClick={() => applyPresetWindow(100, 40)}
                className="px-2 py-1 rounded-xs border border-[#EAB308] bg-[#FEF9C3] text-[#713F12] font-semibold cursor-pointer"
              >
                Half (40%)
              </button>
              <button
                type="button"
                onClick={() => applyPresetWindow(100, 15)}
                className="px-2 py-1 rounded-xs border border-[#F97316] bg-[#FFEDD5] text-[#7C2D12] font-semibold cursor-pointer"
              >
                Urgent (15%)
              </button>
              <button
                type="button"
                onClick={() => applyPresetWindow(100, 3)}
                className="px-2 py-1 rounded-xs border border-[#EF4444] bg-[#FEE2E2] text-[#7F1D1D] font-semibold cursor-pointer"
              >
                Critical (&le;5%)
              </button>
              {override && (
                <button
                  type="button"
                  onClick={() => handleSetDeadlineOverride(nodeId, null)}
                  className="ml-auto px-2 py-1 rounded-xs border border-[#8C7263] text-[#3B2A23] hover:bg-[#D2D8CA] cursor-pointer"
                >
                  Clear
                </button>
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
    <div className="flex flex-col w-full h-[calc(100vh-112px)] min-h-[680px] border border-[#3B2A23] bg-[#140D0B] overflow-hidden">
      {/* Top Canvas Bar: 4-Level Nested Breadcrumbs on Left, Appearance & Viewport Controls on Right */}
      <div className="h-14 shrink-0 px-4 border-b border-[#382821] bg-[#18100D] flex items-center justify-between gap-4 z-20">
        <nav
          aria-label="Visions nesting hierarchy"
          className="flex items-center gap-1.5 min-w-0 max-w-[65%] overflow-x-auto py-1"
        >
          {navScope.level !== 'root' && (
            <button
              type="button"
              onClick={handleBack}
              aria-label="Go back one nesting level"
              title="Back"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-xs border border-[#3F2E27] bg-[#1F1512] text-[#D8CFC2] hover:text-[#F7F3EC] hover:border-[#DF6B3B] transition-colors cursor-pointer mr-1 shrink-0 font-mono text-xs"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
          )}

          <ol className="flex items-center gap-1.5 font-mono text-xs text-[#B9AA9D] list-none p-0 m-0">
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              const Icon = crumb.icon;
              return (
                <li key={crumb.id} className="inline-flex items-center gap-1.5 shrink-0">
                  {idx > 0 && (
                    <ChevronRight className="w-3 h-3 text-[#6E584B] shrink-0" aria-hidden="true" />
                  )}
                  {isLast || !crumb.onClick ? (
                    <span
                      aria-current="location"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xs bg-[#241814] text-[#F7F3EC] border border-[#594238] font-semibold truncate max-w-[220px]"
                    >
                      {Icon && <Icon className="w-3.5 h-3.5 text-[#DF6B3B] shrink-0" />}
                      <span className="truncate">{crumb.label}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={crumb.onClick}
                      className="inline-flex items-center gap-1.5 px-2 py-1 rounded-xs hover:bg-[#2C1E19] hover:text-[#F7F3EC] text-[#D8CFC2] transition-colors cursor-pointer truncate max-w-[180px]"
                    >
                      {Icon && <Icon className="w-3.5 h-3.5 text-[#DF6B3B] shrink-0" />}
                      <span className="truncate">{crumb.label}</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ol>

          {navScope.level !== 'root' && (
            <IconButton
              label={
                navScope.level === 'task'
                  ? 'View current Task details'
                  : navScope.level === 'goal'
                  ? 'View current Goal details'
                  : 'View current Vision details'
              }
              onClick={handleInspectCurrentScope}
              className="ml-1 shrink-0"
            >
              <Info className="w-3.5 h-3.5" />
            </IconButton>
          )}
        </nav>

        {/* Right: Appearance & Viewport Controls (Sticky Notes & Grouping Boxes live in right-click menu) */}
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="hidden xl:inline-block font-mono text-[11px] text-[#8C7263] mr-1.5 whitespace-nowrap">
            Drag: move · Handles: connect · Right-click: add
          </span>
          <IconButton
            label="Node Colors & Deadlines"
            active={appearanceOpen}
            variant="accent"
            onClick={() => setAppearanceOpen((v) => !v)}
          >
            <Palette className="w-4 h-4" />
          </IconButton>
          <div className="w-px h-6 bg-[#3D2B24] mx-1" />
          <IconButton label="Zoom In" onClick={() => zoomIn({ duration: 150 })}>
            <ZoomIn className="w-4 h-4" />
          </IconButton>
          <IconButton label="Zoom Out" onClick={() => zoomOut({ duration: 150 })}>
            <ZoomOut className="w-4 h-4" />
          </IconButton>
          <IconButton
            label="Fit View"
            onClick={() => fitView({ padding: 0.2, duration: 200, maxZoom: 1.15 })}
          >
            <Maximize2 className="w-4 h-4" />
          </IconButton>
          <div className="w-px h-6 bg-[#3D2B24] mx-1" />
          <IconButton label="Reset Node Positions" onClick={handleReset}>
            <RotateCcw className="w-4 h-4" />
          </IconButton>
        </div>
      </div>

      <div ref={canvasWrapperRef} className="relative flex-1 hayate-contour-bg">
        <GraphAppearancePopover
          open={appearanceOpen}
          onClose={() => setAppearanceOpen(false)}
          nodeTypes={[
            { key: 'vision', label: 'Vision (Archway)' },
            { key: 'goal', label: 'Goal (Hexagon)' },
            { key: 'agent_task', label: 'Agent Task (Ticket)' },
            { key: 'human_task', label: 'Human Task (Workbench)' },
            { key: 'multi_in_single_out', label: 'Multi-In Selector' },
            { key: 'single_in_multi_out', label: 'Single-In Router' },
            { key: 'fan_out', label: 'Fan-Out Node' },
            { key: 'field_break', label: 'Field Break (Split/Assemble)' },
          ]}
          colorPrefs={colorPrefs}
          onChangeTypeColor={handleChangeTypeColor}
          onResetColors={handleResetAllColors}
          showDeadlineLegend
        />

        <div className="absolute inset-0 w-full h-full" data-testid="visions-goals-react-flow">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={handleConnect}
            onConnectStart={handleConnectStart}
            onConnectEnd={handleConnectEnd}
            onNodesDelete={handleNodesDelete}
            onEdgesDelete={handleEdgesDelete}
            nodeTypes={nodeTypes}
            onlyRenderVisibleElements
            connectionMode={ConnectionMode.Loose}
            nodesDraggable
            nodesConnectable
            edgesFocusable
            deleteKeyCode={['Backspace', 'Delete']}
            connectionLineStyle={{ stroke: '#DF6B3B', strokeWidth: 2 }}
            defaultEdgeOptions={{
              type: 'smoothstep',
              markerEnd: {
                type: MarkerType.ArrowClosed,
                color: '#DF6B3B',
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
            onPaneClick={() => {
              setSelectedItem(null);
              setAppearanceOpen(false);
              setContextMenu(null);
            }}
            onPaneContextMenu={(event) => {
              event.preventDefault();
              setAppearanceOpen(false);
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
              setAppearanceOpen(false);
              const flow = screenToFlowPosition({ x: event.clientX, y: event.clientY });
              const isDeletable =
                node.type === 'stickyNoteNode' ||
                node.type === 'groupBoxNode' ||
                node.type === 'multiInSingleOutNode' ||
                node.type === 'singleInMultiOutNode' ||
                node.type === 'fanOutNode' ||
                node.type === 'objectVariableNode' ||
                node.type === 'fieldBreakNode' ||
                node.type === 'evalFlowNode' ||
                customDomainIds.has(node.id);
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
              setAppearanceOpen(false);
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
            fitView
            fitViewOptions={{ padding: 0.2 }}
            minZoom={0.16}
            maxZoom={1.6}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={24}
              size={1.2}
              color="#3D2B24"
            />
            <MiniMap
              style={{ width: 136, height: 84 }}
              nodeColor={(n) => {
                if (n.type === 'stickyNoteNode') return String(n.data?.color || '#FEF08A');
                if (n.type === 'groupBoxNode') return 'rgba(224, 72, 25, 0.35)';
                if (n.data?.customBodyColor) return String(n.data.customBodyColor);
                if (n.type === 'multiInSingleOutNode') return '#06B6D4';
                if (n.type === 'singleInMultiOutNode') return '#F43F5E';
                if (n.type === 'fanOutNode') return '#84CC16';
                if (n.type === 'fieldBreakNode') return '#38BDF8';
                return n.type === 'visionNode'
                  ? '#10B981'
                  : n.type === 'goalNode'
                  ? '#F59E0B'
                  : '#38BDF8';
              }}
              maskColor="rgba(20, 13, 11, 0.72)"
            />
          </ReactFlow>
        </div>

        <GraphContextMenu
          menu={contextMenu}
          domainAddLabel={domainAddConfig.label}
          domainAddMode={domainAddConfig.mode}
          scopedVariablesInScope={availableScopedVars}
          parentPortVariables={parentPortVars}
          onClose={() => setContextMenu(null)}
          onAddDomainNode={handleAddDomainNodeAt}
          onAddAgentTask={handleAddAgentTaskAt}
          onAddHumanTask={handleAddHumanTaskAt}
          onAddBranchingNode={handleAddBranchingNodeAt}
          onAddStickyNote={handleAddStickyNoteAt}
          onAddGroupingBox={handleAddGroupingBoxAt}
          onAddEvalNode={handleAddEvalNodeAt}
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
            <button
              type="button"
              onClick={() => setConnectionWarning(null)}
              className="ml-1 hover:text-white cursor-pointer"
              aria-label="Dismiss connection warning"
            >
              <X className="w-3.5 h-3.5" />
            </button>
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
                  ? 'No Subtasks Recorded'
                  : 'No Visions Recorded'}
              </div>
              <p className="text-xs text-[#B9AA9D]">
                Right-click anywhere on the canvas to add nodes, branching selectors, sticky notes,
                or grouping boxes.
              </p>
              {navScope.level !== 'root' && (
                <div className="flex items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleBack}
                    className="px-3 py-1.5 bg-[#2A1D18] hover:bg-[#3A2821] border border-[#594238] text-[#F7F3EC] font-mono text-xs rounded-xs cursor-pointer"
                  >
                    Go Back
                  </button>
                  <button
                    type="button"
                    onClick={handleInspectCurrentScope}
                    className="px-3 py-1.5 bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] font-mono text-xs rounded-xs cursor-pointer"
                  >
                    View Details
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Sidebar Detail & Editor Panel */}
        {activeSelectedItem && (
          <aside
            aria-label="Vision, Goal, Task or Branching node details"
            className="absolute top-4 right-4 bottom-4 w-full max-w-sm z-30 bg-[#DFE4D8] text-[#18120F] border border-[#8C7263] shadow-2xl flex flex-col overflow-hidden rounded-sm"
          >
            <div className="px-5 py-4 border-b border-[#C5CBBF] flex items-start justify-between gap-3 bg-[#E5EAE0]">
              <div className="min-w-0">
                <div className="font-mono text-[11px] text-[#5D5046] truncate uppercase tracking-wider">
                  {activeSelectedItem.kind === 'vision'
                    ? `Vision · ${activeSelectedItem.data.readableKey}`
                    : activeSelectedItem.kind === 'goal'
                    ? `Goal · ${activeSelectedItem.data.readableKey}`
                    : activeSelectedItem.kind === 'task'
                    ? `Task · ${activeSelectedItem.data.readableKey}`
                    : activeSelectedItem.kind === 'branching'
                    ? `Branching · ${activeSelectedItem.data.kind.replace(/_/g, ' ')}`
                    : activeSelectedItem.kind === 'object_variable'
                    ? `Scoped Variable · ${activeSelectedItem.data.ownerScope}`
                    : activeSelectedItem.kind === 'field_break'
                    ? activeSelectedItem.data.direction === 'break_output'
                      ? 'Field Break · Break Getter'
                      : 'Field Break · Assemble Setter'
                    : activeSelectedItem.kind === 'eval_node'
                    ? `Eval Gate · ${activeSelectedItem.data.sourceType}`
                    : 'Flow Connection'}
                </div>
                <h2 className="font-display text-lg font-bold tracking-tight text-[#18120F] mt-0.5 truncate">
                  {activeSelectedItem.kind === 'edge'
                    ? activeSelectedItem.data.label || 'Flow Edge'
                    : activeSelectedItem.kind === 'object_variable'
                    ? activeSelectedItem.data.name
                    : activeSelectedItem.data.title}
                </h2>
              </div>
              <IconButton
                label="Close Details"
                tooltipSide="left"
                className="!bg-[#18120F] !text-[#DFE4D8] !border-[#18120F] hover:!bg-[#C83214] hover:!border-[#C83214]"
                onClick={() => setSelectedItem(null)}
              >
                <X className="w-4 h-4" />
              </IconButton>
            </div>

            {activeSelectedItem.kind === 'edge' && (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                <div className="bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs font-mono space-y-1">
                  <div>
                    <span className="text-[#6B5A4E]">From:</span> {activeSelectedItem.data.source}
                  </div>
                  <div>
                    <span className="text-[#6B5A4E]">To:</span> {activeSelectedItem.data.target}
                  </div>
                </div>
                <label className="flex flex-col gap-1 font-mono">
                  <span className="text-[11px] uppercase tracking-wider text-[#6B5A4E]">
                    Edge Label
                  </span>
                  <input
                    type="text"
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
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => handleDeleteCustomEdge(activeSelectedItem.data.id)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] font-mono text-xs font-semibold rounded-xs transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Connection</span>
                </button>
              </div>
            )}

            {activeSelectedItem.kind === 'branching' && (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                <div className="flex items-center gap-2 font-mono text-[11px] text-[#5D5046] border-b border-[#C5CBBF] pb-2">
                  {activeSelectedItem.data.kind === 'multi_in_single_out' ? (
                    <GitMerge className="w-4 h-4 text-[#0E7490]" />
                  ) : activeSelectedItem.data.kind === 'single_in_multi_out' ? (
                    <GitBranch className="w-4 h-4 text-[#BE123C]" />
                  ) : (
                    <Split className="w-4 h-4 text-[#4D7C0F]" />
                  )}
                  <span className="uppercase font-semibold">
                    {activeSelectedItem.data.kind === 'multi_in_single_out'
                      ? 'Multi-In / Single-Out Selector'
                      : activeSelectedItem.data.kind === 'single_in_multi_out'
                      ? 'Single-In / Multi-Out Selector'
                      : 'Fan-Out Parallel Node'}
                  </span>
                </div>

                <label className="flex flex-col gap-1 font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-[#6B5A4E]">Title</span>
                  <input
                    type="text"
                    aria-label="Branching node title"
                    value={activeSelectedItem.data.title}
                    onChange={(e) =>
                      updateBranchingNodeField(activeSelectedItem.data.id, { title: e.target.value })
                    }
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  />
                </label>

                <label className="flex flex-col gap-1 font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-[#6B5A4E]">
                    Selection / Routing Rule
                  </span>
                  <input
                    type="text"
                    aria-label="Branching node rule"
                    value={activeSelectedItem.data.rule}
                    onChange={(e) =>
                      updateBranchingNodeField(activeSelectedItem.data.id, { rule: e.target.value })
                    }
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  />
                </label>

                <label className="flex flex-col gap-1 font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-[#6B5A4E]">
                    {activeSelectedItem.data.kind === 'multi_in_single_out'
                      ? 'Input Ports (2–4)'
                      : 'Output Ports (2–4)'}
                  </span>
                  <select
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
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  >
                    <option value={2}>2 Ports</option>
                    <option value={3}>3 Ports</option>
                    <option value={4}>4 Ports</option>
                  </select>
                </label>

                <div className="space-y-1.5 font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-[#6B5A4E]">
                    Port Labels
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {activeSelectedItem.data.portLabels
                      .slice(0, activeSelectedItem.data.portCount)
                      .map((lbl, idx) => (
                        <input
                          key={`port-lbl-${idx}`}
                          type="text"
                          value={lbl}
                          onChange={(e) => {
                            const updated = [...activeSelectedItem.data.portLabels];
                            updated[idx] = e.target.value;
                            updateBranchingNodeField(activeSelectedItem.data.id, {
                              portLabels: updated,
                            });
                          }}
                          className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-[11px] text-[#18120F]"
                        />
                      ))}
                  </div>
                </div>

                {renderSidebarAppearanceAndDeadline(
                  activeSelectedItem.data.id,
                  activeSelectedItem.data.kind,
                  { showDeadline: false }
                )}

                <div className="pt-2 border-t border-[#C5CBBF]">
                  <button
                    type="button"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] font-mono text-xs font-semibold rounded-xs transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Branching Node</span>
                  </button>
                </div>
              </div>
            )}

            {activeSelectedItem.kind === 'object_variable' && (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs font-mono">
                <div className="bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs space-y-1">
                  <div>
                    <span className="text-[#6B5A4E]">Scope:</span>{' '}
                    <strong className="uppercase">{activeSelectedItem.data.ownerScope}</strong>
                  </div>
                  <div>
                    <span className="text-[#6B5A4E]">Operations:</span>{' '}
                    <strong>Get ({activeSelectedItem.data.valueType})</strong> /{' '}
                    <strong>Set ({activeSelectedItem.data.valueType})</strong>
                  </div>
                </div>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#6B5A4E]">Variable Name</span>
                  <input
                    type="text"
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
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#6B5A4E]">Declared Type</span>
                  <select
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
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  >
                    <option value="string">string</option>
                    <option value="number">number</option>
                    <option value="boolean">boolean</option>
                    <option value="json">json</option>
                    <option value="artifact">artifact</option>
                    <option value="list">list</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#6B5A4E]">Current Value</span>
                  <textarea
                    rows={3}
                    value={activeSelectedItem.data.value}
                    onChange={(e) =>
                      handleUpdateObjectValue(activeSelectedItem.data.id, e.target.value)
                    }
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] text-xs font-semibold rounded-xs cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Variable</span>
                </button>
              </div>
            )}

            {activeSelectedItem.kind === 'field_break' && (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs font-mono">
                <div className="bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs space-y-1">
                  <div className="flex items-center gap-1.5 font-semibold text-[#18120F]">
                    {activeSelectedItem.data.direction === 'break_output' ? (
                      <Split className="w-4 h-4 text-[#0369A1]" />
                    ) : (
                      <GitMerge className="w-4 h-4 text-[#B45309]" />
                    )}
                    <span>
                      {activeSelectedItem.data.direction === 'break_output'
                        ? 'Break Getter Output Into Fields'
                        : 'Assemble Child Outputs Into Setter Input'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#6B5A4E]">Parent Port Type:</span>{' '}
                    <strong className="uppercase">{activeSelectedItem.data.parentType}</strong>
                  </div>
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#6B5A4E]">Node Title</span>
                  <input
                    type="text"
                    aria-label="Field break node title"
                    value={activeSelectedItem.data.title}
                    onChange={(e) =>
                      updateFieldBreakNode(activeSelectedItem.data.id, { title: e.target.value })
                    }
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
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
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] uppercase tracking-wider text-[#6B5A4E]">
                            Defined Fields ({activeSelectedItem.data.fields.length}/{definedFields.length})
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {definedFields.map((field) => {
                            const included = activeIds.has(field.id);
                            const isLastSelected =
                              included && activeSelectedItem.data.fields.length <= 1;
                            return (
                              <button
                                key={field.id}
                                type="button"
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
                                className={`flex items-center justify-between gap-1.5 p-2 rounded-xs border text-left transition-colors cursor-pointer disabled:cursor-not-allowed ${
                                  included
                                    ? 'bg-[#D2D8CA] border-[#0F766E] text-[#18120F]'
                                    : 'bg-[#E5EAE0] border-[#B6BEAE] text-[#6B5A4E] opacity-75 hover:opacity-100'
                                }`}
                              >
                                <span className="font-mono text-[11px] font-bold truncate">
                                  {field.name}
                                </span>
                                <span className="px-1 py-px rounded-xs bg-[#0F2428] text-[#99F6E4] font-mono text-[8px] uppercase shrink-0">
                                  {field.valueType}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div className="space-y-2">
                      <div className="text-[10px] uppercase tracking-wider text-[#6B5A4E]">
                        Fields ({activeSelectedItem.data.fields.length})
                      </div>
                      <div className="bg-[#D2D8CA] border border-[#B6BEAE] p-2.5 rounded-xs text-[11px] text-[#5D5046]">
                        No fields are currently defined on the linked Input/Output handle. Define
                        fields in the parent node Details Pane to select from them here.
                      </div>
                      {activeSelectedItem.data.fields.map((field) => (
                        <div
                          key={field.id}
                          className="flex items-center justify-between gap-1.5 bg-[#D2D8CA] border border-[#B6BEAE] px-2 py-1.5 rounded-xs"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-bold text-[#18120F] truncate">{field.name}</span>
                            <span className="px-1 py-px rounded-xs bg-[#0F2428] text-[#99F6E4] text-[8px] uppercase shrink-0">
                              {field.valueType}
                            </span>
                          </div>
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

                <button
                  type="button"
                  onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] text-xs font-semibold rounded-xs cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Field Break Node</span>
                </button>
              </div>
            )}

            {activeSelectedItem.kind === 'eval_node' && (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs font-mono">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#6B5A4E]">Eval Title</span>
                  <input
                    type="text"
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
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#6B5A4E]">Source Type</span>
                  <select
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
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  >
                    <option value="string">string</option>
                    <option value="number">number</option>
                    <option value="boolean">boolean</option>
                    <option value="json">json</option>
                    <option value="artifact">artifact</option>
                    <option value="list">list</option>
                    <option value="any">any</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#6B5A4E]">Expected Target</span>
                  <input
                    type="text"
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
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#6B5A4E]">Evaluator Logic / Predicate</span>
                  <input
                    type="text"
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
                    className="bg-[#EEF1EA] border border-[#9DA594] px-2.5 py-1.5 rounded-xs text-[#18120F]"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] text-xs font-semibold rounded-xs cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Eval Gate</span>
                </button>
              </div>
            )}

            {activeSelectedItem.kind === 'vision' && (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                <div className="font-mono text-[11px] text-[#5D5046] border-b border-[#C5CBBF] pb-2 flex items-center justify-between tabular-nums">
                  <span>
                    Status:{' '}
                    <strong className="uppercase text-[#0F5132]">
                      {activeSelectedItem.data.status.replace('_', ' ')}
                    </strong>
                  </span>
                  <span>{activeSelectedItem.data.goalsCount} Goals</span>
                </div>
                {activeSelectedItem.isCustom && (
                  <div className="space-y-2 bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs font-mono">
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] uppercase text-[#5D5046]">Title</span>
                      <input
                        type="text"
                        value={activeSelectedItem.data.title}
                        onChange={(e) =>
                          updateCustomDomainField(activeSelectedItem.data.id, {
                            title: e.target.value,
                          })
                        }
                        className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-xs text-[#18120F]"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] uppercase text-[#5D5046]">Description</span>
                      <textarea
                        rows={2}
                        value={activeSelectedItem.data.description}
                        onChange={(e) =>
                          updateCustomDomainField(activeSelectedItem.data.id, {
                            description: e.target.value,
                          })
                        }
                        className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-xs text-[#18120F]"
                      />
                    </label>
                  </div>
                )}
                <NodePortFieldsSection
                  nodeId={activeSelectedItem.data.id}
                  nodeTitle={activeSelectedItem.data.title}
                  scopeLevel="vision"
                  inputType={activeSelectedItem.data.inputType || 'any'}
                  outputType={activeSelectedItem.data.outputType || 'any'}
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
                        ? activeSelectedItem.data.inputType || 'any'
                        : activeSelectedItem.data.outputType || 'any';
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
                <div>
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] mb-1.5">
                    Vision Description
                  </h3>
                  <p className="text-sm text-[#2C221D] leading-relaxed">
                    {activeSelectedItem.data.description || 'No description recorded.'}
                  </p>
                </div>
                <div>
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] mb-1.5">
                    Target Alignment
                  </h3>
                  <div className="bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs font-mono text-xs text-[#18120F]">
                    <div>
                      Type:{' '}
                      <strong className="text-[#0F5132]">
                        {activeSelectedItem.data.targetType}
                      </strong>
                    </div>
                    {activeSelectedItem.data.targetLabel && (
                      <div className="mt-1">Label: {activeSelectedItem.data.targetLabel}</div>
                    )}
                  </div>
                </div>
                {!(
                  navScope.level === 'vision' && navScope.visionId === activeSelectedItem.data.id
                ) && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => enterVision(activeSelectedItem.data.id)}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#0F5132] hover:bg-[#146C43] text-[#ECFDF5] font-mono text-xs font-semibold rounded-xs transition-colors cursor-pointer"
                    >
                      <span>Open Goals Inside Vision</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {(() => {
                  const ownerId = activeSelectedItem.data.id;
                  const targetScope = getEncompassedScopeKey('vision', ownerId);
                  const ownerVars = getVariableDefinitionsForScopes(objectVariables, [targetScope]);
                  const isInsideOwnerGraph = scopeKey === targetScope;
                  return (
                    <div className="pt-2 border-t border-[#C5CBBF] space-y-2" data-testid="scoped-vars-tile-section">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] uppercase tracking-wider text-[#6B5A4E]">
                          Scoped Variables (Vision Inner Graph)
                        </span>
                        <span className="font-mono text-[10px] text-[#0F766E]">
                          {ownerVars.length} defined
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {ownerVars.map((v) => (
                          <div
                            key={v.variableKey || v.id}
                            className="flex flex-col justify-between gap-1.5 p-2 rounded-xs bg-[#D2D8CA] border border-[#9DA594] text-[#18120F]"
                          >
                            <div className="flex items-center justify-between gap-1 min-w-0">
                              <span className="font-mono text-[11px] font-bold truncate">
                                {v.name}
                              </span>
                              <span className="px-1 py-px rounded-xs bg-[#0F2428] text-[#99F6E4] font-mono text-[8px] uppercase shrink-0">
                                {v.valueType}
                              </span>
                            </div>
                            <div className="font-mono text-[10px] text-[#5D5046] truncate">
                              init: {v.value || '""'}
                            </div>
                            <div className="flex items-center justify-between gap-1 pt-1 border-t border-[#B6BEAE]">
                              {isInsideOwnerGraph ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleSpawnScopedVariableAt(v, 'get', 220, 220)}
                                    className="px-1.5 py-0.5 rounded-xs bg-[#0F766E] text-[#ECFDF5] font-mono text-[9px] font-semibold cursor-pointer"
                                  >
                                    + Get
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleSpawnScopedVariableAt(v, 'set', 260, 220)}
                                    className="px-1.5 py-0.5 rounded-xs bg-[#B45309] text-[#FFFBEB] font-mono text-[9px] font-semibold cursor-pointer"
                                  >
                                    + Set
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => enterVision(ownerId)}
                                  className="font-mono text-[9px] text-[#0F5132] hover:underline cursor-pointer"
                                >
                                  Use inside graph →
                                </button>
                              )}
                              <button
                                type="button"
                                aria-label={`Delete variable ${v.name}`}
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
                                className="p-0.5 text-[#6B5A4E] hover:text-[#B91C1C] cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        ))}
                        <button
                          type="button"
                          data-testid={`add-var-tile-vision-${ownerId}`}
                          onClick={() =>
                            setVarCreateDialog({
                              ownerScope: 'vision',
                              ownerId,
                              name: `vision_var_${ownerVars.length + 1}`,
                              valueType: 'string',
                              initialValue: '',
                            })
                          }
                          className="min-h-[76px] flex flex-col items-center justify-center gap-1 p-2 rounded-xs border border-dashed border-[#0F766E] bg-[#E5EAE0] hover:bg-[#D2D8CA] text-[#0F766E] font-mono text-[10px] font-semibold cursor-pointer transition-colors"
                        >
                          <Plus className="w-4 h-4" />
                          <span>Add Variable</span>
                        </button>
                      </div>
                    </div>
                  );
                })()}
                {renderSidebarAppearanceAndDeadline(activeSelectedItem.data.id, 'vision', {
                  defaultStart: activeSelectedItem.data.createdAt,
                  defaultDeadline: activeSelectedItem.data.deadlineAt,
                  status: activeSelectedItem.data.status,
                })}
                {activeSelectedItem.isCustom && (
                  <button
                    type="button"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] font-mono text-xs font-semibold rounded-xs transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Custom Vision</span>
                  </button>
                )}
              </div>
            )}

            {activeSelectedItem.kind === 'goal' && (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                <div className="font-mono text-[11px] text-[#5D5046] border-b border-[#C5CBBF] pb-2 flex items-center justify-between tabular-nums">
                  <span>
                    Status:{' '}
                    <strong className="uppercase text-[#B45309]">
                      {activeSelectedItem.data.status}
                    </strong>
                  </span>
                  <span>Progress: {activeSelectedItem.data.progress}%</span>
                </div>
                {activeSelectedItem.isCustom && (
                  <div className="space-y-2 bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs font-mono">
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] uppercase text-[#5D5046]">Title</span>
                      <input
                        type="text"
                        value={activeSelectedItem.data.title}
                        onChange={(e) =>
                          updateCustomDomainField(activeSelectedItem.data.id, {
                            title: e.target.value,
                          })
                        }
                        className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-xs text-[#18120F]"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] uppercase text-[#5D5046]">Directive</span>
                      <textarea
                        rows={2}
                        value={activeSelectedItem.data.description || ''}
                        onChange={(e) =>
                          updateCustomDomainField(activeSelectedItem.data.id, {
                            description: e.target.value,
                          })
                        }
                        className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-xs text-[#18120F]"
                      />
                    </label>
                  </div>
                )}
                <NodePortFieldsSection
                  nodeId={activeSelectedItem.data.id}
                  nodeTitle={activeSelectedItem.data.title}
                  scopeLevel="goal"
                  inputType={activeSelectedItem.data.inputType || 'any'}
                  outputType={activeSelectedItem.data.outputType || 'any'}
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
                        ? activeSelectedItem.data.inputType || 'any'
                        : activeSelectedItem.data.outputType || 'any';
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
                <div>
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] mb-1.5">
                    Goal Directive
                  </h3>
                  <p className="text-sm text-[#2C221D] leading-relaxed">
                    {activeSelectedItem.data.description || activeSelectedItem.data.title}
                  </p>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between font-mono text-[11px] text-[#5D5046] tabular-nums">
                    <span>
                      {activeSelectedItem.data.maxIterations > 0
                        ? `Loop ${activeSelectedItem.data.currentIteration} / ${activeSelectedItem.data.maxIterations}`
                        : `Iteration ${activeSelectedItem.data.currentIteration}`}
                    </span>
                    <span>{activeSelectedItem.data.tasksCount} Tasks</span>
                  </div>
                  <div className="w-full h-2 bg-[#C5CBBF] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#B45309]"
                      style={{ width: `${activeSelectedItem.data.progress}%` }}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono text-xs bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs tabular-nums">
                  <div>
                    <span className="text-[#6B5A4E]">Priority:</span>{' '}
                    <strong className="text-[#18120F]">
                      {activeSelectedItem.data.priority.toFixed(2)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[#6B5A4E]">Notoriety:</span>{' '}
                    <strong className="text-[#18120F]">
                      {activeSelectedItem.data.blockerNotoriety}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[#6B5A4E]">Type:</span>{' '}
                    <strong className="text-[#18120F]">{activeSelectedItem.data.goalType}</strong>
                  </div>
                  {activeSelectedItem.data.systemKey && (
                    <div className="truncate">
                      <span className="text-[#6B5A4E]">System:</span>{' '}
                      <strong className="text-[#18120F]">{activeSelectedItem.data.systemKey}</strong>
                    </div>
                  )}
                </div>
                {!(navScope.level === 'goal' && navScope.goalId === activeSelectedItem.data.id) && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => enterGoal(activeSelectedItem.data.id)}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#B45309] hover:bg-[#92400E] text-[#FEF3C7] font-mono text-xs font-semibold rounded-xs transition-colors cursor-pointer"
                    >
                      <span>Open Tasks Inside Goal</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {(() => {
                  const ownerId = activeSelectedItem.data.id;
                  const targetScope = getEncompassedScopeKey('goal', ownerId);
                  const ownerVars = getVariableDefinitionsForScopes(objectVariables, [targetScope]);
                  const isInsideOwnerGraph = scopeKey === targetScope;
                  return (
                    <div className="pt-2 border-t border-[#C5CBBF] space-y-2" data-testid="scoped-vars-tile-section">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] uppercase tracking-wider text-[#6B5A4E]">
                          Scoped Variables (Goal Inner Graph)
                        </span>
                        <span className="font-mono text-[10px] text-[#0F766E]">
                          {ownerVars.length} defined
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {ownerVars.map((v) => (
                          <div
                            key={v.variableKey || v.id}
                            className="flex flex-col justify-between gap-1.5 p-2 rounded-xs bg-[#D2D8CA] border border-[#9DA594] text-[#18120F]"
                          >
                            <div className="flex items-center justify-between gap-1 min-w-0">
                              <span className="font-mono text-[11px] font-bold truncate">
                                {v.name}
                              </span>
                              <span className="px-1 py-px rounded-xs bg-[#0F2428] text-[#99F6E4] font-mono text-[8px] uppercase shrink-0">
                                {v.valueType}
                              </span>
                            </div>
                            <div className="font-mono text-[10px] text-[#5D5046] truncate">
                              init: {v.value || '""'}
                            </div>
                            <div className="flex items-center justify-between gap-1 pt-1 border-t border-[#B6BEAE]">
                              {isInsideOwnerGraph ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleSpawnScopedVariableAt(v, 'get', 220, 220)}
                                    className="px-1.5 py-0.5 rounded-xs bg-[#0F766E] text-[#ECFDF5] font-mono text-[9px] font-semibold cursor-pointer"
                                  >
                                    + Get
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleSpawnScopedVariableAt(v, 'set', 260, 220)}
                                    className="px-1.5 py-0.5 rounded-xs bg-[#B45309] text-[#FFFBEB] font-mono text-[9px] font-semibold cursor-pointer"
                                  >
                                    + Set
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => enterGoal(ownerId)}
                                  className="font-mono text-[9px] text-[#B45309] hover:underline cursor-pointer"
                                >
                                  Use inside graph →
                                </button>
                              )}
                              <button
                                type="button"
                                aria-label={`Delete variable ${v.name}`}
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
                                className="p-0.5 text-[#6B5A4E] hover:text-[#B91C1C] cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        ))}
                        <button
                          type="button"
                          data-testid={`add-var-tile-goal-${ownerId}`}
                          onClick={() =>
                            setVarCreateDialog({
                              ownerScope: 'goal',
                              ownerId,
                              name: `goal_var_${ownerVars.length + 1}`,
                              valueType: 'string',
                              initialValue: '',
                            })
                          }
                          className="min-h-[76px] flex flex-col items-center justify-center gap-1 p-2 rounded-xs border border-dashed border-[#0F766E] bg-[#E5EAE0] hover:bg-[#D2D8CA] text-[#0F766E] font-mono text-[10px] font-semibold cursor-pointer transition-colors"
                        >
                          <Plus className="w-4 h-4" />
                          <span>Add Variable</span>
                        </button>
                      </div>
                    </div>
                  );
                })()}
                {renderSidebarAppearanceAndDeadline(activeSelectedItem.data.id, 'goal', {
                  defaultStart: activeSelectedItem.data.createdAt,
                  defaultDeadline: activeSelectedItem.data.deadlineAt,
                  status: activeSelectedItem.data.status,
                })}
                {activeSelectedItem.isCustom && (
                  <button
                    type="button"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] font-mono text-xs font-semibold rounded-xs transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Custom Goal</span>
                  </button>
                )}
              </div>
            )}

            {activeSelectedItem.kind === 'task' && (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                <div className="font-mono text-[11px] text-[#5D5046] border-b border-[#C5CBBF] pb-2 flex items-center justify-between gap-2">
                  <span>
                    Status:{' '}
                    <strong className="uppercase text-[#0369A1]">
                      {activeSelectedItem.data.status}
                    </strong>
                  </span>
                  <span
                    className={`px-2 py-0.5 border rounded-xs font-mono text-[10px] ${leaseBadgeClass(
                      activeSelectedItem.data.occupancy.leaseState
                    )}`}
                  >
                    {leaseLabel(activeSelectedItem.data.occupancy.leaseState)}
                  </span>
                </div>

                {activeSelectedItem.isCustom && (
                  <div className="space-y-2 bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs font-mono">
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] uppercase text-[#5D5046]">Title</span>
                      <input
                        type="text"
                        value={activeSelectedItem.data.title}
                        onChange={(e) =>
                          updateCustomDomainField(activeSelectedItem.data.id, {
                            title: e.target.value,
                          })
                        }
                        className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-xs text-[#18120F]"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] uppercase text-[#5D5046]">Specification</span>
                      <textarea
                        rows={2}
                        value={activeSelectedItem.data.description || ''}
                        onChange={(e) =>
                          updateCustomDomainField(activeSelectedItem.data.id, {
                            description: e.target.value,
                          })
                        }
                        className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-xs text-[#18120F]"
                      />
                    </label>
                  </div>
                )}

                <NodePortFieldsSection
                  nodeId={activeSelectedItem.data.id}
                  nodeTitle={activeSelectedItem.data.title}
                  scopeLevel="task"
                  inputType={activeSelectedItem.data.inputType || 'any'}
                  outputType={activeSelectedItem.data.outputType || 'any'}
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
                        ? activeSelectedItem.data.inputType || 'any'
                        : activeSelectedItem.data.outputType || 'any';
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

                <div className="flex items-center justify-between font-mono text-[11px] text-[#5D5046]">
                  <span>
                    Type:{' '}
                    <strong className="text-[#18120F]">{activeSelectedItem.data.taskType}</strong>
                  </span>
                  <span>
                    Verification:{' '}
                    <strong className="text-[#18120F]">
                      {activeSelectedItem.data.verificationStatus}
                    </strong>
                  </span>
                </div>

                {activeSelectedItem.data.occupancy.agentDisplayLabel && (
                  <div className="bg-[#D2D8CA] border border-[#B6BEAE] px-3 py-2 rounded-xs font-mono text-[11px] text-[#18120F] truncate">
                    Holder: {activeSelectedItem.data.occupancy.agentDisplayLabel}
                  </div>
                )}

                <div>
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] mb-1.5">
                    Task Specification
                  </h3>
                  <p className="text-sm text-[#2C221D] leading-relaxed">
                    {activeSelectedItem.data.description || activeSelectedItem.data.title}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setWorkspaceTask(activeSelectedItem.data)
                  }
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#0F5132] hover:bg-[#146C43] text-[#ECFDF5] font-mono text-xs font-semibold rounded-xs transition-colors cursor-pointer"
                >
                  <span>
                    {activeSelectedItem.data.executionActorType === 'human'
                      ? 'Open Human Task Workspace'
                      : 'Open Agent Task Workspace'}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>

                {(() => {
                  const ownerId = activeSelectedItem.data.id;
                  const targetScope = getEncompassedScopeKey('task', ownerId);
                  const ownerVars = getVariableDefinitionsForScopes(objectVariables, [targetScope]);
                  const isInsideOwnerGraph = scopeKey === targetScope;
                  return (
                    <div className="pt-2 border-t border-[#C5CBBF] space-y-2" data-testid="scoped-vars-tile-section">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] uppercase tracking-wider text-[#6B5A4E]">
                          Scoped Variables (Task Inner Graph)
                        </span>
                        <span className="font-mono text-[10px] text-[#0F766E]">
                          {ownerVars.length} defined
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {ownerVars.map((v) => (
                          <div
                            key={v.variableKey || v.id}
                            className="flex flex-col justify-between gap-1.5 p-2 rounded-xs bg-[#D2D8CA] border border-[#9DA594] text-[#18120F]"
                          >
                            <div className="flex items-center justify-between gap-1 min-w-0">
                              <span className="font-mono text-[11px] font-bold truncate">
                                {v.name}
                              </span>
                              <span className="px-1 py-px rounded-xs bg-[#0F2428] text-[#99F6E4] font-mono text-[8px] uppercase shrink-0">
                                {v.valueType}
                              </span>
                            </div>
                            <div className="font-mono text-[10px] text-[#5D5046] truncate">
                              init: {v.value || '""'}
                            </div>
                            <div className="flex items-center justify-between gap-1 pt-1 border-t border-[#B6BEAE]">
                              {isInsideOwnerGraph ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleSpawnScopedVariableAt(v, 'get', 220, 220)}
                                    className="px-1.5 py-0.5 rounded-xs bg-[#0F766E] text-[#ECFDF5] font-mono text-[9px] font-semibold cursor-pointer"
                                  >
                                    + Get
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleSpawnScopedVariableAt(v, 'set', 260, 220)}
                                    className="px-1.5 py-0.5 rounded-xs bg-[#B45309] text-[#FFFBEB] font-mono text-[9px] font-semibold cursor-pointer"
                                  >
                                    + Set
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => enterTask(ownerId)}
                                  className="font-mono text-[9px] text-[#0369A1] hover:underline cursor-pointer"
                                >
                                  Use inside graph →
                                </button>
                              )}
                              <button
                                type="button"
                                aria-label={`Delete variable ${v.name}`}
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
                                className="p-0.5 text-[#6B5A4E] hover:text-[#B91C1C] cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        ))}
                        <button
                          type="button"
                          data-testid={`add-var-tile-task-${ownerId}`}
                          onClick={() =>
                            setVarCreateDialog({
                              ownerScope: 'task',
                              ownerId,
                              name: `task_var_${ownerVars.length + 1}`,
                              valueType: 'string',
                              initialValue: '',
                            })
                          }
                          className="min-h-[76px] flex flex-col items-center justify-center gap-1 p-2 rounded-xs border border-dashed border-[#0F766E] bg-[#E5EAE0] hover:bg-[#D2D8CA] text-[#0F766E] font-mono text-[10px] font-semibold cursor-pointer transition-colors"
                        >
                          <Plus className="w-4 h-4" />
                          <span>Add Variable</span>
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {!(navScope.level === 'task' && navScope.taskId === activeSelectedItem.data.id) && (
                  <div>
                    <button
                      type="button"
                      onClick={() => enterTask(activeSelectedItem.data.id)}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#0369A1] hover:bg-[#075985] text-[#F0F9FF] font-mono text-xs font-semibold rounded-xs transition-colors cursor-pointer"
                    >
                      <span>Focus Task Scope</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <div>
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] mb-1.5">
                    Evaluation Script
                  </h3>
                  <pre className="bg-[#18120F] text-[#7DD3FC] p-3 font-mono text-[11px] rounded-xs whitespace-pre-wrap break-all">
                    {activeSelectedItem.data.evalScript || 'No evaluation script recorded.'}
                  </pre>
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px] font-mono bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs">
                  <div className="min-w-0">
                    <div className="uppercase tracking-wider text-[#6B5A4E] text-[10px] mb-1">
                      Inputs
                    </div>
                    {activeSelectedItem.data.inputs.length === 0 ? (
                      <span className="text-[#6B5A4E]">None</span>
                    ) : (
                      <ul className="space-y-0.5 text-[#18120F]">
                        {activeSelectedItem.data.inputs.map((inp) => (
                          <li key={inp} className="truncate">
                            {inp}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="min-w-0 border-l border-[#B6BEAE] pl-2">
                    <div className="uppercase tracking-wider text-[#6B5A4E] text-[10px] mb-1">
                      Outputs
                    </div>
                    {activeSelectedItem.data.outputs.length === 0 ? (
                      <span className="text-[#6B5A4E]">None</span>
                    ) : (
                      <ul className="space-y-0.5 text-[#18120F]">
                        {activeSelectedItem.data.outputs.map((out) => (
                          <li key={out} className="truncate">
                            {out}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                {activeSelectedItem.data.contextLimit && (
                  <div className="pt-2 border-t border-[#C5CBBF] space-y-1.5">
                    {(() => {
                      const ctx = formatContextUsage(activeSelectedItem.data.contextLimit);
                      return (
                        <>
                          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                            <span className="uppercase tracking-wider text-[#6B5A4E]">
                              Context Budget
                            </span>
                            <span className="text-[#18120F] font-semibold">
                              {ctx.usedLabel} / {ctx.maxLabel} ({ctx.percent}%)
                            </span>
                          </div>
                          <div className="w-full h-2 bg-[#C5CBBF] rounded-full overflow-hidden">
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
                  <div className="pt-2 border-t border-[#C5CBBF] space-y-2">
                    <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E]">
                      Checkpoints ({activeSelectedItem.data.checkpoints.length})
                    </h3>
                    <div className="space-y-1.5">
                      {activeSelectedItem.data.checkpoints.map((cp) => (
                        <div
                          key={cp.parameterId}
                          className="bg-[#D2D8CA] border border-[#B6BEAE] p-2 rounded-xs font-mono text-[11px]"
                        >
                          <div className="flex items-center justify-between text-[10px] text-[#5D5046]">
                            <span>{cp.predicateKey || cp.parameterId}</span>
                            <span className="uppercase font-semibold">{cp.status}</span>
                          </div>
                          <div className="text-[#18120F] mt-0.5">{cp.objective}</div>
                        </div>
                      ))}
                    </div>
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
                  <button
                    type="button"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] font-mono text-xs font-semibold rounded-xs transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Custom Task</span>
                  </button>
                )}
              </div>
            )}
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
                      : domainCreateDialog.actorType === 'human'
                        ? 'Create Human Task Node'
                        : 'Create Agent Task Node'}
                </span>
                <button
                  type="button"
                  aria-label="Cancel node creation"
                  onClick={() => setDomainCreateDialog(null)}
                  className="text-[#B9AA9D] hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">Node Title</span>
                <input
                  type="text"
                  autoFocus
                  aria-label="New node title"
                  value={domainCreateDialog.title}
                  onChange={(e) =>
                    setDomainCreateDialog((prev) =>
                      prev ? { ...prev, title: e.target.value } : null
                    )
                  }
                  className="bg-[#120C0A] border border-[#433129] px-2.5 py-1.5 rounded-xs text-[#F7F3EC] focus:outline-none focus:border-[#DF6B3B]"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#B9AA9D]">
                    Typed Input (Single-In)
                  </span>
                  <select
                    aria-label="Typed input port type"
                    value={domainCreateDialog.inputType}
                    onChange={(e) =>
                      setDomainCreateDialog((prev) =>
                        prev ? { ...prev, inputType: e.target.value as PortDataType } : null
                      )
                    }
                    className="bg-[#120C0A] border border-[#433129] px-2 py-1.5 rounded-xs text-[#F7F3EC]"
                  >
                    {PORT_DATA_TYPES.map((pt) => (
                      <option key={`in-${pt}`} value={pt}>
                        {pt}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-[#B9AA9D]">
                    Typed Output (Single-Out)
                  </span>
                  <select
                    aria-label="Typed output port type"
                    value={domainCreateDialog.outputType}
                    onChange={(e) =>
                      setDomainCreateDialog((prev) =>
                        prev ? { ...prev, outputType: e.target.value as PortDataType } : null
                      )
                    }
                    className="bg-[#120C0A] border border-[#433129] px-2 py-1.5 rounded-xs text-[#F7F3EC]"
                  >
                    {PORT_DATA_TYPES.map((pt) => (
                      <option key={`out-${pt}`} value={pt}>
                        {pt}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">
                  Description (Optional)
                </span>
                <textarea
                  rows={2}
                  aria-label="New node description"
                  value={domainCreateDialog.description}
                  onChange={(e) =>
                    setDomainCreateDialog((prev) =>
                      prev ? { ...prev, description: e.target.value } : null
                    )
                  }
                  placeholder="Optional node specification..."
                  className="bg-[#120C0A] border border-[#433129] px-2.5 py-1.5 rounded-xs text-[#F7F3EC] focus:outline-none focus:border-[#DF6B3B]"
                />
              </label>

              <div className="text-[10px] text-[#B9AA9D] bg-[#120C0A] border border-[#382821] px-2.5 py-2 rounded-xs">
                Always includes <strong className="text-[#5EEAD4]">Capabilities (multi-in)</strong>,{' '}
                <strong className="text-[#FCD34D]">Context (multi-in)</strong>,{' '}
                <strong className="text-[#F7F3EC]">Typed In ({domainCreateDialog.inputType})</strong>, and{' '}
                <strong className="text-[#F7F3EC]">Typed Out ({domainCreateDialog.outputType})</strong>.
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#382821]">
                <button
                  type="button"
                  onClick={() => setDomainCreateDialog(null)}
                  className="px-3 py-1.5 border border-[#433129] text-[#B9AA9D] hover:text-white rounded-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="confirm-create-domain-node"
                  onClick={commitDomainCreateDialog}
                  className="px-4 py-1.5 bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] font-semibold rounded-xs cursor-pointer"
                >
                  Create Node
                </button>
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
                <button
                  type="button"
                  aria-label="Cancel variable creation"
                  onClick={() => setVarCreateDialog(null)}
                  className="text-[#B9AA9D] hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">Variable Name</span>
                <input
                  type="text"
                  autoFocus
                  aria-label="Variable name"
                  value={varCreateDialog.name}
                  onChange={(e) =>
                    setVarCreateDialog((prev) => (prev ? { ...prev, name: e.target.value } : null))
                  }
                  className="bg-[#120C0A] border border-[#433129] px-2.5 py-1.5 rounded-xs text-[#F7F3EC] focus:outline-none focus:border-[#14B8A6]"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">Variable Type</span>
                <select
                  aria-label="Variable type"
                  value={varCreateDialog.valueType}
                  onChange={(e) =>
                    setVarCreateDialog((prev) =>
                      prev ? { ...prev, valueType: e.target.value as PortDataType } : null
                    )
                  }
                  className="bg-[#120C0A] border border-[#433129] px-2 py-1.5 rounded-xs text-[#F7F3EC]"
                >
                  <option value="string">string</option>
                  <option value="number">number</option>
                  <option value="boolean">boolean</option>
                  <option value="json">json</option>
                  <option value="artifact">artifact</option>
                  <option value="list">list</option>
                  <option value="any">any</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">Initial Value</span>
                <input
                  type="text"
                  aria-label="Variable initial value"
                  value={varCreateDialog.initialValue}
                  onChange={(e) =>
                    setVarCreateDialog((prev) =>
                      prev ? { ...prev, initialValue: e.target.value } : null
                    )
                  }
                  placeholder={`Initial ${varCreateDialog.valueType} value...`}
                  className="bg-[#120C0A] border border-[#433129] px-2.5 py-1.5 rounded-xs text-[#F7F3EC] focus:outline-none focus:border-[#14B8A6]"
                />
              </label>

              <div className="text-[10px] text-[#B9AA9D] bg-[#120C0A] border border-[#382821] px-2.5 py-2 rounded-xs">
                Available as <strong className="text-[#5EEAD4]">Get</strong> /{' '}
                <strong className="text-[#FCD34D]">Set</strong> nodes inside the graph encompassed by this{' '}
                {varCreateDialog.ownerScope}.
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#382821]">
                <button
                  type="button"
                  onClick={() => setVarCreateDialog(null)}
                  className="px-3 py-1.5 border border-[#433129] text-[#B9AA9D] hover:text-white rounded-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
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
                  className="px-4 py-1.5 bg-[#0F766E] hover:bg-[#14B8A6] text-[#F7F3EC] font-semibold rounded-xs cursor-pointer"
                >
                  Save Variable
                </button>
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
                <button
                  type="button"
                  aria-label="Cancel field break creation"
                  onClick={() => setFieldBreakDialog(null)}
                  className="text-[#B9AA9D] hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase text-[#B9AA9D]">Node Title</span>
                <input
                  type="text"
                  autoFocus
                  aria-label="Field break title"
                  value={fieldBreakDialog.title}
                  onChange={(e) =>
                    setFieldBreakDialog((prev) =>
                      prev ? { ...prev, title: e.target.value } : null
                    )
                  }
                  className="bg-[#120C0A] border border-[#433129] px-2.5 py-1.5 rounded-xs text-[#F7F3EC] focus:outline-none focus:border-[#38BDF8]"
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
                      <button
                        type="button"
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
                        className="px-2 py-0.5 rounded-xs bg-[#120C0A] border border-[#433129] text-[#7DD3FC] hover:border-[#38BDF8] text-[10px] cursor-pointer"
                      >
                        Select All
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setFieldBreakDialog((prev) =>
                            prev ? { ...prev, selectedFieldIds: [] } : null
                          )
                        }
                        className="px-2 py-0.5 rounded-xs bg-[#120C0A] border border-[#433129] text-[#B9AA9D] hover:text-white text-[10px] cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  )}
                </div>

                {fieldBreakDialog.availableFields.length === 0 ? (
                  <div
                    data-testid="field-break-empty-schema"
                    className="bg-[#120C0A] border border-[#433129] p-3 rounded-xs space-y-2.5 text-[11px] text-[#B9AA9D]"
                  >
                    <p>
                      No fields are defined on this Input/Output handle yet. Define fields in the
                      node&apos;s Details Pane first so you can break or assemble them here.
                    </p>
                    {fieldBreakDialog.sourceOwner && (
                      <button
                        type="button"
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
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xs bg-[#0F766E] hover:bg-[#14B8A6] text-[#F7F3EC] text-[10px] font-semibold cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        <span>
                          Define Field on{' '}
                          {fieldBreakDialog.sourceOwner.portDirection === 'input'
                            ? 'Input'
                            : 'Output'}{' '}
                          Handle
                        </span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="max-h-52 overflow-y-auto grid grid-cols-2 gap-1.5 pr-1">
                    {fieldBreakDialog.availableFields.map((field) => {
                      const isSelected = fieldBreakDialog.selectedFieldIds.includes(field.id);
                      return (
                        <button
                          key={field.id}
                          type="button"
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
                          className={`flex items-center justify-between gap-1.5 p-2 rounded-xs border text-left transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-[#082F49] border-[#38BDF8] text-[#F7F3EC]'
                              : 'bg-[#120C0A] border-[#382821] text-[#B9AA9D] hover:border-[#594238]'
                          }`}
                        >
                          <span className="font-semibold truncate">{field.name}</span>
                          <span className="px-1 py-px rounded-xs bg-black/40 text-[#BAE6FD] text-[8px] uppercase shrink-0">
                            {field.valueType}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="text-[10px] text-[#B9AA9D] bg-[#120C0A] border border-[#382821] px-2.5 py-2 rounded-xs">
                {fieldBreakDialog.direction === 'break_output'
                  ? 'Extracts selected defined fields from the Getter output so separate child nodes can consume individual pieces.'
                  : 'Collects selected defined fields from child nodes and assembles them into the Setter input.'}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#382821]">
                <button
                  type="button"
                  onClick={() => setFieldBreakDialog(null)}
                  className="px-3 py-1.5 border border-[#433129] text-[#B9AA9D] hover:text-white rounded-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={fieldBreakDialog.selectedFieldIds.length === 0}
                  data-testid="confirm-create-field-break"
                  onClick={commitFieldBreakDialog}
                  className="px-4 py-1.5 bg-[#0369A1] hover:bg-[#0284C7] disabled:opacity-40 disabled:cursor-not-allowed text-[#F7F3EC] font-semibold rounded-xs cursor-pointer"
                >
                  Spawn Field Break
                </button>
              </div>
            </div>
          </div>
        )}

        {nodeFieldDialog && (() => {
          const targetNode =
            substrateData?.visions.find((v) => v.id === nodeFieldDialog.nodeId) ||
            substrateData?.goals.find((g) => g.id === nodeFieldDialog.nodeId) ||
            substrateData?.tasks.find((t) => t.id === nodeFieldDialog.nodeId);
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

        {workspaceTask && (() => {
          const taskScopeKey = `visions:task:${workspaceTask.id}`;
          const taskGoal = workspaceTask.goalId
            ? substrateData?.goals.find((g) => g.id === workspaceTask.goalId)
            : undefined;
          const parentScopes: string[] = [];
          if (taskGoal) {
            parentScopes.push(`visions:goal:${taskGoal.id}`);
            if (taskGoal.visionId) {
              parentScopes.push(`visions:vision:${taskGoal.visionId}`);
            }
          }
          const propagatedNotes = resolveScopedContextNotes(
            stickyNotes,
            taskScopeKey,
            parentScopes
          );
          const wiredNoteIds = new Set(
            customEdges
              .filter((ce) => ce.target === workspaceTask.id || ce.source === workspaceTask.id)
              .flatMap((ce) => [ce.source, ce.target])
          );
          const seenNoteIds = new Set(propagatedNotes.map((n) => n.sourceNoteId || n.id));
          const wiredNotes = stickyNotes.filter(
            (n) => wiredNoteIds.has(n.id) && !seenNoteIds.has(n.sourceNoteId || n.id)
          );
          const taskContextNotes = [...propagatedNotes, ...wiredNotes];
          const taskScopedVariables = getVariableDefinitionsForScopes(objectVariables, [
            taskScopeKey,
            scopeKey,
            ...parentScopes,
          ]);

          if (workspaceTask.executionActorType === 'human') {
            return (
              <HumanTaskWorkspace
                taskId={workspaceTask.id}
                taskTitle={workspaceTask.title}
                fallbackTask={workspaceTask}
                contextNotes={taskContextNotes}
                scopedVariables={taskScopedVariables}
                onClose={() => setWorkspaceTask(null)}
                onCompleted={fetchData}
              />
            );
          }

          return (
            <TaskWorkspace
              task={workspaceTask}
              contextNotes={taskContextNotes}
              scopedVariables={taskScopedVariables}
              capabilityWorkflows={workflows}
              onClose={() => setWorkspaceTask(null)}
              onCompleted={fetchData}
              onRefresh={fetchData}
            />
          );
        })()}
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
