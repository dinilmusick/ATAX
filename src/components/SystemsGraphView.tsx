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
  ChevronLeft,
  ChevronRight,
  Cpu,
  FolderOpen,
  GitBranch,
  GitMerge,
  Info,
  Loader2,
  Palette,
  RefreshCw,
  RotateCcw,
  Split,
  Trash2,
  X,
} from 'lucide-react';
import { StatusLed } from './StatusLed';
import type {
  BranchingNodeItem,
  BranchingNodeKind,
  CustomDomainNodeItem,
  CustomEdgeItem,
  GroupingBoxItem,
  NodeColorPreferences,
  NodeIconPreferences,
  NodeTypeKey,
  SavedNodePositionsMap,
  StickyNoteItem,
  SubstrateSubsystem,
  SubstrateSystem,
  SubstrateSystemEdge,
  SubstrateUniverse,
  SystemsSubstrateResponse,
} from '../types/substrate';
import {
  buildSystemsGraph,
  SUBSYSTEM_NODE_SIZE,
  SYSTEM_NODE_SIZE,
} from '../utils/graphData';
import { getContrastTextPalette } from '../utils/deadlineHighlight';
import {
  appendUniqueCustomEdge,
  createBranchingNode,
  createCustomDomainNode,
  createCustomEdge,
  createGroupingBox,
  createStickyNote,
  DEFAULT_NODE_BODY_COLORS,
  defaultPortLabelsForBranching,
  loadBranchingNodes,
  loadCustomDomainNodes,
  loadCustomEdges,
  loadDismissedEdgeIds,
  loadGroupingBoxes,
  loadNodeColorPreferences,
  loadNodeIconPreferences,
  loadSavedNodePositions,
  loadStickyNotes,
  NODE_COLOR_PRESETS,
  pullVisualStateFromServer,
  resolveNodeBodyColor,
  saveBranchingNodes,
  saveCustomDomainNodes,
  saveCustomEdges,
  saveDismissedEdgeIds,
  saveGroupingBoxes,
  saveNodeColorPreferences,
  saveNodeIconPreferences,
  saveSavedNodePositions,
  saveStickyNotes,
  syncVisualStateToServer,
} from '../utils/graphAnnotations';
import {
  DEFAULT_NODE_SPRITE_ICONS,
  resolveNodeSpriteIconId,
  resolveNodeSpriteState,
} from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { SpriteIconPicker } from './SpriteIconPicker';
import { DeletableEdge } from './DeletableEdge';
import { getHandleColor, HANDLE_ROLE_COLORS } from '../utils/handleColors';
import { GraphAppearancePopover } from './GraphAppearancePopover';
import {
  computeOriginViewport,
  getStoredViewport,
  isValidViewport,
  loadSavedViewports,
  resolveInitialViewportAction,
  saveSavedViewport,
  shouldIgnoreViewportShortcut,
} from '../utils/graphViewport';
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
import { GraphContextMenu, type ContextMenuState } from './GraphContextMenu';
import {
  buildSpawnEdgeParams,
  getCompatibleSpawnOptions,
  type CompatibleSpawnOption,
  type HandleDragOrigin,
} from '../utils/graphSpawn';
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../utils/nodeTypography';
import { useATAXTheme } from '../theme/ATAXTheme';

interface SystemsGraphViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

type SubsystemNodeData = SubstrateSubsystem & {
  systemName: string;
  customBodyColor?: string;
  customIconId?: string;
};

type EnrichedSystemNodeData = SubstrateSystem & {
  customBodyColor?: string;
  customIconId?: string;
};

type SelectedSystemItem =
  | { kind: 'system'; data: SubstrateSystem; isCustom?: boolean }
  | { kind: 'subsystem'; data: SubsystemNodeData; isCustom?: boolean }
  | { kind: 'branching'; data: BranchingNodeItem }
  | { kind: 'edge'; data: CustomEdgeItem };

function BidirectionalHandles() {
  return (
    <>
      {/* Silent fallback anchor IDs for pre-existing substrate directional edges */}
      <Handle
        id="s-top"
        type="source"
        position={Position.Top}
        style={{ zIndex: 0 }}
        className="!w-2 !h-2 !opacity-0 !pointer-events-none"
      />
      <Handle
        id="s-left"
        type="source"
        position={Position.Left}
        style={{ zIndex: 0 }}
        className="!w-2 !h-2 !opacity-0 !pointer-events-none"
      />
      <Handle
        id="t-bottom"
        type="target"
        position={Position.Bottom}
        style={{ zIndex: 0 }}
        className="!w-2 !h-2 !opacity-0 !pointer-events-none"
      />
      <Handle
        id="t-right"
        type="target"
        position={Position.Right}
        style={{ zIndex: 0 }}
        className="!w-2 !h-2 !opacity-0 !pointer-events-none"
      />

      {/* Primary interactive handles on all 4 sides with distinct pastel colors */}
      <Handle
        id="t-top"
        type="target"
        position={Position.Top}
        style={{
          backgroundColor: getHandleColor({ handleId: 't-top' }),
          borderColor: 'var(--atax-theme-handle-border)',
          zIndex: 10,
        }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full"
      />
      <Handle
        id="t-left"
        type="target"
        position={Position.Left}
        style={{
          backgroundColor: getHandleColor({ handleId: 't-left' }),
          borderColor: 'var(--atax-theme-handle-border)',
          zIndex: 10,
        }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full"
      />
      <Handle
        id="s-bottom"
        type="source"
        position={Position.Bottom}
        style={{
          backgroundColor: getHandleColor({ handleId: 's-bottom' }),
          borderColor: 'var(--atax-theme-handle-border)',
          zIndex: 10,
        }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full"
      />
      <Handle
        id="s-right"
        type="source"
        position={Position.Right}
        style={{
          backgroundColor: getHandleColor({ handleId: 's-right' }),
          borderColor: 'var(--atax-theme-handle-border)',
          zIndex: 10,
        }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full"
      />
    </>
  );
}

/**
 * SYSTEM NODE — Chamfered Octagonal Hardware Chassis (300 x 124)
 */
const SystemNode = React.memo(function SystemNode({ data, selected }: NodeProps) {
  const { theme } = useATAXTheme();
  const sys = data as unknown as EnrichedSystemNodeData;
  const titleColor = theme.tokens.nodeText;
  const selectedBorder = 'var(--atax-theme-node-border-selected)';
  const titleLayout = computeNodeTitleLayout({
    title: sys.name,
    widthPx: Math.floor((SYSTEM_NODE_SIZE.width - 40) * 0.5),
    heightPx: SYSTEM_NODE_SIZE.height - 16,
    compact: true,
  });

  return (
    <div
      data-node-id={sys.id}
      data-node-shape="system-octagon"
      style={
        selected
          ? { boxShadow: `0 0 0 2.5px ${selectedBorder}, var(--atax-theme-shadow)` }
          : undefined
      }
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >
      <BidirectionalHandles />

      {/* Node Body: 50% Left Icon (full height) + 50% Right Wrapped Centered Title */}
      <div className="relative z-10 w-full h-full flex flex-row items-center px-5 py-2 gap-2">
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden">
          <SpriteIcon
            packId={sys.customIconId}
            fallbackRole="system"
            state={resolveNodeSpriteState({ status: sys.status })}
            size={100}
          />
        </div>
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden px-1">
          <h3
            className="atax-text-node-title w-full text-center m-0"
            style={getNodeTitleWrapStyle(titleColor, titleLayout)}
            title={sys.name}
          >
            {sys.name}
          </h3>
        </div>
      </div>
    </div>
  );
});

/**
 * SUBSYSTEM NODE — D-Shaped Pill-Left Blade (268 x 90)
 */
const SubsystemNode = React.memo(function SubsystemNode({ data, selected }: NodeProps) {
  const { theme } = useATAXTheme();
  const sub = data as unknown as SubsystemNodeData;
  const titleColor = theme.tokens.nodeText;
  const selectedBorder = 'var(--atax-theme-node-border-selected)';
  const titleLayout = computeNodeTitleLayout({
    title: sub.name,
    widthPx: Math.floor((SUBSYSTEM_NODE_SIZE.width - 44) * 0.5),
    heightPx: SUBSYSTEM_NODE_SIZE.height - 12,
    compact: true,
  });

  return (
    <div
      data-node-id={sub.id}
      data-node-shape="subsystem-d-blade"
      style={
        selected
          ? { boxShadow: `0 0 0 2.5px ${selectedBorder}, var(--atax-theme-shadow)` }
          : undefined
      }
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >
      <BidirectionalHandles />

      {/* Node Body: 50% Left Icon (full height) + 50% Right Wrapped Centered Title */}
      <div className="relative z-10 w-full h-full flex flex-row items-center px-6 py-1.5 gap-2">
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden">
          <SpriteIcon
            packId={sub.customIconId}
            fallbackRole="subsystem"
            state={resolveNodeSpriteState({ status: sub.status })}
            size={68}
          />
        </div>
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 min-h-0 overflow-hidden px-1">
          <h3
            className="atax-text-node-title w-full text-center m-0"
            style={getNodeTitleWrapStyle(titleColor, titleLayout)}
            title={sub.name}
          >
            {sub.name}
          </h3>
        </div>
      </div>
    </div>
  );
});

const nodeTypes = {
  systemNode: SystemNode,
  subsystemNode: SubsystemNode,
  multiInSingleOutNode: MultiInSingleOutNode,
  singleInMultiOutNode: SingleInMultiOutNode,
  fanOutNode: FanOutNode,
  stickyNoteNode: StickyNoteNode,
  groupBoxNode: GroupBoxNode,
};

const edgeTypes = {
  smoothstep: DeletableEdge,
  deletable: DeletableEdge,
};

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

function SystemsGraphCanvas({ refreshTick = 0, onLoadingChange }: SystemsGraphViewProps) {
  const { theme } = useATAXTheme();
  const [, setUniverses] = useState<SubstrateUniverse[]>([]);
  const [rawSystems, setRawSystems] = useState<SubstrateSystem[]>([]);
  const [rawEdges, setRawEdges] = useState<SubstrateSystemEdge[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showWormholes] = useState(true);
  const [focusedSystemId, setFocusedSystemId] = useState<string | null>(null);
  const [selectedItem, setSelectedItem] = useState<SelectedSystemItem | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);

  const [colorPrefs, setColorPrefs] = useState<NodeColorPreferences>(() => loadNodeColorPreferences());
  const [iconPrefs, setIconPrefs] = useState<NodeIconPreferences>(() => loadNodeIconPreferences());
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [stickyNotes, setStickyNotes] = useState<StickyNoteItem[]>(() => loadStickyNotes());
  const [groupBoxes, setGroupBoxes] = useState<GroupingBoxItem[]>(() => loadGroupingBoxes());
  const [branchingNodes, setBranchingNodes] = useState<BranchingNodeItem[]>(() =>
    loadBranchingNodes()
  );
  const [customDomainNodes, setCustomDomainNodes] = useState<CustomDomainNodeItem[]>(() =>
    loadCustomDomainNodes()
  );
  const [customEdges, setCustomEdges] = useState<CustomEdgeItem[]>(() => loadCustomEdges());
  const [dismissedEdgeIds, setDismissedEdgeIds] = useState<string[]>(() => loadDismissedEdgeIds());
  const [savedPositions, setSavedPositions] = useState<SavedNodePositionsMap>(() =>
    loadSavedNodePositions()
  );

  const { fitView, getViewport, setViewport, screenToFlowPosition } = useReactFlow();
  const canvasWrapperRef = useRef<HTMLDivElement | null>(null);
  const connectOriginRef = useRef<HandleDragOrigin | null>(null);

  const scopeKey = useMemo(
    () => (focusedSystemId ? `systems:system:${focusedSystemId}` : 'systems:root'),
    [focusedSystemId]
  );

  const fetchSystems = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      onLoadingChange?.(true);
      setError(null);
      try {
        await pullVisualStateFromServer();
        setStickyNotes(loadStickyNotes());
        setGroupBoxes(loadGroupingBoxes());
        setBranchingNodes(loadBranchingNodes());
        setCustomDomainNodes(loadCustomDomainNodes());
        setCustomEdges(loadCustomEdges());
        setDismissedEdgeIds(loadDismissedEdgeIds());
        setSavedPositions(loadSavedNodePositions());
        setColorPrefs(loadNodeColorPreferences());
        setIconPrefs(loadNodeIconPreferences());

        const res = await fetch('/api/substrate/systems', { signal });
        const payload = (await res.json()) as Partial<SystemsSubstrateResponse> & { error?: string };
        if (!res.ok) {
          throw new Error(payload.error || `Failed to load systems (HTTP ${res.status})`);
        }
        setUniverses(Array.isArray(payload.universes) ? payload.universes : []);
        setRawSystems(Array.isArray(payload.systems) ? payload.systems : []);
        setRawEdges(Array.isArray(payload.edges) ? payload.edges : []);
        setHasLoaded(true);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to load systems from Supabase.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          onLoadingChange?.(false);
        }
      }
    },
    [onLoadingChange]
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchSystems(controller.signal);
    return () => controller.abort();
  }, [fetchSystems, refreshTick]);

  const customDomainIds = useMemo(
    () => new Set(customDomainNodes.map((n) => n.id)),
    [customDomainNodes]
  );

  const systems = useMemo((): SubstrateSystem[] => {
    const customSubsBySys = new Map<string, SubstrateSubsystem[]>();
    for (const cn of customDomainNodes) {
      if (cn.domainKind === 'subsystem' && cn.parentId) {
        const list = customSubsBySys.get(cn.parentId) || [];
        list.push({
          id: cn.id,
          systemId: cn.parentId,
          readableKey: cn.readableKey,
          name: cn.title,
          subsystemType: cn.subtitle || 'service',
          status: cn.status || 'active',
          contract: 'custom_flow()',
          description: cn.description,
        });
        customSubsBySys.set(cn.parentId, list);
      }
    }

    const baseEnriched = rawSystems.map((sys) => ({
      ...sys,
      subsystems: [...sys.subsystems, ...(customSubsBySys.get(sys.id) || [])],
    }));

    const customSys: SubstrateSystem[] = customDomainNodes
      .filter((cn) => cn.domainKind === 'system')
      .map((cn) => ({
        id: cn.id,
        universeId: null,
        universeName: 'Custom',
        systemKey: cn.readableKey,
        name: cn.title,
        systemType: cn.subtitle || 'service',
        status: cn.status || 'active',
        description: cn.description,
        contextVersion: 1,
        parameters: {},
        functions: [],
        memoriesCount: 0,
        constraintsCount: 0,
        subsystems: customSubsBySys.get(cn.id) || [],
        position: { x: cn.x, y: cn.y },
      }));

    return [...baseEnriched, ...customSys];
  }, [rawSystems, customDomainNodes]);

  const baseSubstrateGraph = useMemo(
    () =>
      buildSystemsGraph({
        systems: rawSystems,
        edges: rawEdges,
        showWormholes,
        focusedSystemId,
      }),
    [rawSystems, rawEdges, showWormholes, focusedSystemId]
  );

  // Annotation callbacks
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

  const decorateNodeData = useCallback(
    (nodeType: NodeTypeKey, nodeId: string, baseData: Record<string, unknown>) => ({
      ...baseData,
      customBodyColor: resolveNodeBodyColor(colorPrefs, nodeType, nodeId),
      customIconId: resolveNodeSpriteIconId(iconPrefs, nodeType, nodeId),
    }),
    [colorPrefs, iconPrefs]
  );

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
        const nodeType: NodeTypeKey = node.type === 'subsystemNode' ? 'subsystem' : 'system';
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
          if (cn.domainKind === 'system') {
            const sysObj = systems.find((s) => s.id === cn.id) || {
              id: cn.id,
              universeId: null,
              universeName: 'Custom',
              systemKey: cn.readableKey,
              name: cn.title,
              systemType: cn.subtitle || 'service',
              status: cn.status,
              description: cn.description,
              contextVersion: 1,
              parameters: {},
              functions: [],
              memoriesCount: 0,
              constraintsCount: 0,
              subsystems: [],
              position: pos,
            };
            return {
              id: cn.id,
              type: 'systemNode',
              position: pos,
              width: SYSTEM_NODE_SIZE.width,
              height: SYSTEM_NODE_SIZE.height,
              style: { width: SYSTEM_NODE_SIZE.width, height: SYSTEM_NODE_SIZE.height },
              data: decorateNodeData('system', cn.id, sysObj as unknown as Record<string, unknown>),
            };
          }
          const parentSys = systems.find((s) => s.id === cn.parentId);
          const subData: SubsystemNodeData = {
            id: cn.id,
            systemId: cn.parentId || '',
            readableKey: cn.readableKey,
            name: cn.title,
            subsystemType: cn.subtitle || 'service',
            status: cn.status,
            contract: 'custom_flow()',
            description: cn.description,
            systemName: parentSys?.name || 'System',
          };
          return {
            id: cn.id,
            type: 'subsystemNode',
            position: pos,
            width: SUBSYSTEM_NODE_SIZE.width,
            height: SUBSYSTEM_NODE_SIZE.height,
            style: { width: SUBSYSTEM_NODE_SIZE.width, height: SUBSYSTEM_NODE_SIZE.height },
            data: decorateNodeData(
              'subsystem',
              cn.id,
              subData as unknown as Record<string, unknown>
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

      const scopedNotes: Node[] = stickyNotes
        .filter((n) => n.scopeKey === targetScopeKey)
        .map((n) => ({
          id: n.id,
          type: 'stickyNoteNode',
          position: { x: n.x, y: n.y },
          width: n.width,
          height: n.height,
          zIndex: 15,
          style: { width: n.width, height: n.height, zIndex: 15 },
          data: {
            id: n.id,
            text: n.text,
            color: n.color,
            disableFloat: true,
            onUpdateText: handleUpdateNoteText,
            onUpdateColor: handleUpdateNoteColor,
            onDelete: handleDeleteNote,
            onResizeFinish: handleResizeNote,
          } satisfies StickyNoteNodeData,
        }));

      return [
        ...scopedGroups,
        ...substrateNodes,
        ...scopedCustomDomain,
        ...scopedBranching,
        ...scopedNotes,
      ];
    },
    [
      savedPositions,
      groupBoxes,
      baseSubstrateGraph.nodes,
      customDomainNodes,
      systems,
      branchingNodes,
      stickyNotes,
      decorateNodeData,
      handleUpdateGroupTitle,
      handleUpdateGroupColor,
      handleDeleteGroup,
      handleResizeGroup,
      handleUpdateNoteText,
      handleUpdateNoteColor,
      handleDeleteNote,
      handleResizeNote,
    ]
  );

  const handleDeleteCustomEdge = useCallback((edgeId: string) => {
    setCustomEdges((prev) => {
      if (prev.some((e) => e.id === edgeId)) {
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
      const dismissedSet = new Set(dismissedEdgeIds);
      const visibleSubstrate = baseSubstrateGraph.edges
        .filter((e) => !dismissedSet.has(e.id))
        .map((e) => ({
          ...e,
          data: { ...(e.data || {}), onDeleteEdge: handleDeleteCustomEdge },
        }));
      const scopedCustom = customEdges
        .filter((ce) => ce.scopeKey === targetScopeKey)
        .map((ce) => {
          const edge = toCustomFlowEdge(ce);
          return {
            ...edge,
            data: { ...(edge.data || {}), onDeleteEdge: handleDeleteCustomEdge },
          };
        });
      return [...visibleSubstrate, ...scopedCustom];
    },
    [baseSubstrateGraph.edges, customEdges, dismissedEdgeIds, handleDeleteCustomEdge]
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
    },
    [scopeKey]
  );

  const { onNodeDragStart, onNodeDrag, onNodeDragStop } = useGraphInteraction({
    setNodes,
    onAnnotationDragStop: handleAnnotationDragStop,
    onPositionsCommit: handlePositionsCommit,
  });

  const persistCurrentViewport = useCallback(() => {
    if (!hasLoaded) return;
    try {
      const vp = getViewport();
      if (vp && isValidViewport(vp)) {
        saveSavedViewport(scopeKey, vp, syncVisualStateToServer);
      }
    } catch {
      // ignore
    }
  }, [getViewport, hasLoaded, scopeKey]);

  useEffect(() => {
    return () => {
      persistCurrentViewport();
    };
  }, [persistCurrentViewport]);

  const appliedScopeRef = useRef<string | null>(null);
  useEffect(() => {
    const freshNodes = buildAllScopedNodes(scopeKey);
    const freshEdges = buildAllScopedEdges(scopeKey);
    setNodes(freshNodes);
    setEdges(freshEdges);

    const fitKey = `${scopeKey}:${hasLoaded ? 'loaded' : 'empty'}`;
    if (!hasLoaded || appliedScopeRef.current === fitKey) return;

    let canceled = false;
    const stored = getStoredViewport(scopeKey);
    requestAnimationFrame(() => {
      if (canceled) return;
      appliedScopeRef.current = fitKey;
      if (stored && isValidViewport(stored)) {
        setViewport(stored, { duration: 0 });
      } else {
        fitView({ padding: 0.2, duration: 0, maxZoom: 1.15 });
      }
    });

    return () => {
      canceled = true;
    };
  }, [baseSubstrateGraph, scopeKey, hasLoaded, rawSystems.length, fitView, setViewport]);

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

  useEffect(() => {
    const targetNodes = buildAllScopedNodes(scopeKey);
    setNodes((prev) => {
      const existingById = new Map(prev.map((n) => [n.id, n]));
      return targetNodes.map((fresh) => {
        const existing = existingById.get(fresh.id);
        return existing
          ? {
              ...fresh,
              position: existing.position,
              selected: existing.selected,
            }
          : fresh;
      });
    });
    setEdges(buildAllScopedEdges(scopeKey));
  }, [buildAllScopedNodes, buildAllScopedEdges, scopeKey, setNodes, setEdges]);

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target || connection.source === connection.target) {
        return;
      }
      const created = createCustomEdge(
        scopeKey,
        connection.source,
        connection.target,
        connection.sourceHandle,
        connection.targetHandle,
        'flow'
      );
      if (!created) return;
      setCustomEdges((prev) => {
        const next = appendUniqueCustomEdge(prev, created);
        saveCustomEdges(next);
        return next;
      });
    },
    [scopeKey]
  );

  const handleEdgesDelete = useCallback((deleted: Edge[]) => {
    if (deleted.length === 0) return;
    const deletedIds = new Set(deleted.map((e) => e.id));
    setCustomEdges((prev) => {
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

  const domainAddConfig = useMemo(() => {
    if (focusedSystemId) {
      return {
        label: 'Add Subsystem',
        kind: 'subsystem' as const,
        parentId: focusedSystemId,
        width: SUBSYSTEM_NODE_SIZE.width,
        height: SUBSYSTEM_NODE_SIZE.height,
      };
    }
    return {
      label: 'Add System',
      kind: 'system' as const,
      parentId: null,
      width: SYSTEM_NODE_SIZE.width,
      height: SYSTEM_NODE_SIZE.height,
    };
  }, [focusedSystemId]);

  const handleAddDomainNodeAt = useCallback(
    (flowX: number, flowY: number): string => {
      const count =
        customDomainNodes.filter(
          (n) => n.scopeKey === scopeKey && n.domainKind === domainAddConfig.kind
        ).length + 1;
      const item = createCustomDomainNode(
        scopeKey,
        domainAddConfig.kind,
        flowX - domainAddConfig.width * 0.5,
        flowY - domainAddConfig.height * 0.5,
        domainAddConfig.parentId,
        count
      );
      setCustomDomainNodes((prev) => {
        const next = [...prev, item];
        saveCustomDomainNodes(next);
        return next;
      });
      return item.id;
    },
    [customDomainNodes, domainAddConfig, scopeKey]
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

  const handleAddGroupingBoxAt = useCallback(
    (flowX: number, flowY: number) => {
      const count = groupBoxes.filter((g) => g.scopeKey === scopeKey).length + 1;
      const box = createGroupingBox(scopeKey, flowX - 240, flowY - 150, `Group ${count}`);
      setGroupBoxes((prev) => {
        const next = [...prev, box];
        saveGroupingBoxes(next);
        return next;
      });
    },
    [groupBoxes, scopeKey]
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

  const handleConnectStart: OnConnectStart = useCallback(
    (_, params) => {
      if (!params.nodeId) {
        connectOriginRef.current = null;
        return;
      }
      const node = nodes.find((n) => n.id === params.nodeId);
      connectOriginRef.current = {
        graphKind: 'systems',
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
        focusedSystemId,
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
    [focusedSystemId, screenToFlowPosition]
  );

  const handleSelectSpawnOption = useCallback(
    (
      origin: HandleDragOrigin,
      option: CompatibleSpawnOption,
      flowX: number,
      flowY: number
    ) => {
      let spawnedId = '';
      if (option.actionType === 'spawn_system' || option.actionType === 'spawn_subsystem') {
        spawnedId = handleAddDomainNodeAt(flowX, flowY);
      } else if (option.actionType === 'spawn_branching' && option.branchKind) {
        spawnedId = handleAddBranchingNodeAt(option.branchKind, flowX, flowY);
      } else if (option.actionType === 'spawn_sticky') {
        spawnedId = handleAddStickyNoteAt(flowX, flowY);
      }
      if (!spawnedId) return;

      const edgeParams = buildSpawnEdgeParams(origin, spawnedId, option);
      const created = createCustomEdge(
        scopeKey,
        edgeParams.source,
        edgeParams.target,
        edgeParams.sourceHandle,
        edgeParams.targetHandle,
        edgeParams.label
      );
      if (created) {
        setCustomEdges((prev) => {
          const next = appendUniqueCustomEdge(prev, created);
          saveCustomEdges(next);
          return next;
        });
      }
    },
    [handleAddBranchingNodeAt, handleAddDomainNodeAt, handleAddStickyNoteAt, scopeKey]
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

  const handleResetColors = useCallback(() => {
    const next: NodeColorPreferences = {
      byType: { ...DEFAULT_NODE_BODY_COLORS },
      byNodeId: {},
    };
    setColorPrefs(next);
    saveNodeColorPreferences(next);
  }, []);

  const handleChangeTypeIcon = useCallback((nodeType: NodeTypeKey, iconId: string) => {
    setIconPrefs((prev) => {
      const next: NodeIconPreferences = {
        ...prev,
        byType: { ...prev.byType, [nodeType]: iconId },
      };
      saveNodeIconPreferences(next);
      return next;
    });
  }, []);

  const handleResetIcons = useCallback(() => {
    const next: NodeIconPreferences = {
      byType: { ...DEFAULT_NODE_SPRITE_ICONS },
      byNodeId: {},
    };
    setIconPrefs(next);
    saveNodeIconPreferences(next);
  }, []);

  const updateCustomDomainField = useCallback(
    (nodeId: string, patch: Partial<CustomDomainNodeItem>) => {
      setCustomDomainNodes((prev) => {
        const next = prev.map((n) => (n.id === nodeId ? { ...n, ...patch } : n));
        saveCustomDomainNodes(next);
        return next;
      });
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

  const enterSystem = useCallback((systemId: string) => {
    persistCurrentViewport();
    setSelectedItem(null);
    setContextMenu(null);
    setFocusedSystemId(systemId);
  }, [persistCurrentViewport]);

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
      const sys = systems.find((s) => s.id === nodeId);
      if (sys) {
        setSelectedItem({ kind: 'system', data: sys, isCustom: customDomainIds.has(sys.id) });
        return;
      }
      for (const s of systems) {
        const sub = s.subsystems.find((x) => x.id === nodeId);
        if (sub) {
          setSelectedItem({
            kind: 'subsystem',
            data: { ...sub, systemName: s.name },
            isCustom: customDomainIds.has(sub.id),
          });
          return;
        }
      }
    },
    [branchingNodes, systems, customDomainIds]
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
      if (node.type === 'systemNode') {
        enterSystem(node.id);
      } else if (node.type === 'subsystemNode') {
        selectNodeById(node.id, node.type);
      }
    },
    [enterSystem, selectNodeById]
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

  const activeSelectedItem = useMemo((): SelectedSystemItem | null => {
    if (!selectedItem) return null;
    if (selectedItem.kind === 'branching') {
      const latest = branchingNodes.find((b) => b.id === selectedItem.data.id);
      return latest ? { kind: 'branching', data: latest } : null;
    }
    if (selectedItem.kind === 'edge') {
      const latest = customEdges.find((e) => e.id === selectedItem.data.id);
      return latest ? { kind: 'edge', data: latest } : null;
    }
    if (selectedItem.kind === 'system') {
      const latest = systems.find((s) => s.id === selectedItem.data.id);
      return latest ? { kind: 'system', data: latest, isCustom: selectedItem.isCustom } : null;
    }
    for (const s of systems) {
      const sub = s.subsystems.find((x) => x.id === selectedItem.data.id);
      if (sub) {
        return {
          kind: 'subsystem',
          data: { ...sub, systemName: s.name },
          isCustom: selectedItem.isCustom,
        };
      }
    }
    return selectedItem;
  }, [selectedItem, branchingNodes, customEdges, systems]);

  const focusedSystem = useMemo(() => {
    if (!focusedSystemId) return null;
    return systems.find((s) => s.id === focusedSystemId) || null;
  }, [focusedSystemId, systems]);

  useEffect(() => {
    if (hasLoaded && !loading && !error && focusedSystemId && !focusedSystem) {
      setFocusedSystemId(null);
      setSelectedItem(null);
    }
  }, [hasLoaded, loading, error, focusedSystemId, focusedSystem]);

  const breadcrumbs = useMemo(() => {
    const crumbs: Array<{
      id: string;
      label: string;
      icon?: React.ComponentType<{ className?: string }>;
      onClick?: () => void;
    }> = [
      {
        id: 'root',
        label: 'Systems',
        icon: Cpu,
        onClick: () => {
          persistCurrentViewport();
          setSelectedItem(null);
          setContextMenu(null);
          setFocusedSystemId(null);
        },
      },
    ];

    if (focusedSystem) {
      crumbs.push({
        id: focusedSystem.id,
        label: focusedSystem.name,
      });
    }

    return crumbs;
  }, [focusedSystem, persistCurrentViewport]);

  const handleBack = useCallback(() => {
    persistCurrentViewport();
    setSelectedItem(null);
    setContextMenu(null);
    setFocusedSystemId(null);
  }, [persistCurrentViewport]);

  const handleInspectCurrentSystem = useCallback(() => {
    if (focusedSystem) {
      setSelectedItem({
        kind: 'system',
        data: focusedSystem,
        isCustom: customDomainIds.has(focusedSystem.id),
      });
    }
  }, [focusedSystem, customDomainIds]);

  const renderDrawerColorCustomizer = (nodeId: string, nodeType: NodeTypeKey) => {
    const typeDefault = colorPrefs.byType[nodeType] || DEFAULT_NODE_BODY_COLORS[nodeType];
    const currentColor = resolveNodeBodyColor(colorPrefs, nodeType, nodeId);
    const hasCustomNodeColor = Boolean(colorPrefs.byNodeId[nodeId]);
    const defaultTypeIcon = resolveNodeSpriteIconId({ ...iconPrefs, byNodeId: {} }, nodeType);
    const currentIcon = resolveNodeSpriteIconId(iconPrefs, nodeType, nodeId);
    const hasCustomNodeIcon = Boolean(iconPrefs.byNodeId[nodeId]);

    return (
      <div className="pt-3 border-t border-[var(--atax-theme-node-border)] space-y-3">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center text-[var(--atax-theme-text-muted)]" title="Body color">
              <Palette className="w-3.5 h-3.5" aria-label="Body color" />
            </span>
            {hasCustomNodeColor && (
              <button
                type="button"
                aria-label={`Use type default (${typeDefault})`}
                title={`Use type default (${typeDefault})`}
                onClick={() => handleChangeNodeColor(nodeId, null)}
                className="p-1 text-[var(--atax-theme-accent)] hover:bg-[var(--atax-theme-canvas-panel-strong)] rounded-xs cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {NODE_COLOR_PRESETS.map((preset) => (
              <button
                key={`sys-node-color-${preset.color}`}
                type="button"
                aria-label={`Set selected node color to ${preset.label}`}
                title={preset.label}
                onClick={() => handleChangeNodeColor(nodeId, preset.color)}
                className={`w-5 h-5 rounded-xs border transition-transform cursor-pointer ${
                  currentColor.toLowerCase() === preset.color.toLowerCase()
                    ? 'border-[var(--atax-theme-text)] ring-2 ring-[var(--atax-theme-accent)] scale-110'
                    : 'border-[var(--atax-theme-node-border)] hover:scale-105'
                }`}
                style={{ backgroundColor: preset.color }}
              />
            ))}
            <input
              type="color"
              aria-label="Selected system node custom body color"
              title="Custom body color"
              value={currentColor}
              onChange={(e) => handleChangeNodeColor(nodeId, e.target.value)}
              className="ml-auto w-6 h-5 border border-[var(--atax-theme-node-border)] rounded-xs cursor-pointer p-0 bg-transparent"
            />
          </div>
        </div>

        <div className="pt-2 border-t border-[var(--atax-theme-node-border)]">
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
      </div>
    );
  };

  const hasVisibleNodes = nodes.some(
    (n) => n.type !== 'stickyNoteNode' && n.type !== 'groupBoxNode'
  );

  return (
    <div className="flex flex-col w-full h-[calc(100vh-112px)] min-h-[680px] border border-[#3B2A23] bg-[#140D0B] overflow-hidden">
      {/* Top Canvas Bar: Full-Width Nested Breadcrumbs */}
      <div className="h-12 shrink-0 px-4 border-b border-[#382821] bg-[#18100D] flex items-center z-20">
        <nav
          aria-label="Systems nesting hierarchy"
          className="flex items-center gap-1.5 min-w-0 flex-1 w-full overflow-x-auto py-1"
        >
          {focusedSystem && (
            <button
              type="button"
              onClick={handleBack}
              aria-label="Go back to Systems"
              title="Back"
              className="inline-flex items-center justify-center p-1.5 rounded-xs border border-[#3F2E27] bg-[#1F1512] text-[#D8CFC2] hover:text-[#F7F3EC] hover:border-[#E04819] transition-colors cursor-pointer mr-1 shrink-0"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
          )}

          <ol className="flex items-center gap-1.5 font-mono text-[11px] font-light text-[#B9AA9D] list-none p-0 m-0">
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              const Icon = crumb.icon;
              return (
                <li key={crumb.id} className="inline-flex items-center gap-1.5 shrink-0">
                  {idx > 0 && (
                    <ChevronRight className="w-3 h-3 text-[#6E584B] shrink-0" aria-hidden="true" />
                  )}
                  {isLast ? (
                    <span
                      aria-current="location"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xs bg-[#241814] text-[#F7F3EC] border border-[#594238] font-normal truncate max-w-[260px]"
                    >
                      {Icon && <Icon className="w-3 h-3 text-[#E04819] shrink-0" />}
                      <span className="truncate">{crumb.label}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={crumb.onClick}
                      className="inline-flex items-center gap-1.5 px-2 py-1 rounded-xs hover:bg-[#2C1E19] hover:text-[#F7F3EC] text-[#D8CFC2] font-light transition-colors cursor-pointer truncate max-w-[220px]"
                    >
                      {Icon && <Icon className="w-3 h-3 text-[#DF6B3B] shrink-0" />}
                      <span className="truncate">{crumb.label}</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ol>

          {focusedSystem && (
            <IconButton
              label="View current System details"
              onClick={handleInspectCurrentSystem}
              className="ml-1 shrink-0 !w-7 !h-7"
            >
              <Info className="w-3.5 h-3.5" />
            </IconButton>
          )}
        </nav>

        <IconButton
          label="Node appearance and icons"
          tooltipSide="left"
          active={appearanceOpen}
          onClick={() => setAppearanceOpen((prev) => !prev)}
          className="ml-2 shrink-0 !w-8 !h-8"
        >
          <Palette className="w-4 h-4" />
        </IconButton>
      </div>

      <div ref={canvasWrapperRef} className="relative flex-1 hayate-contour-bg">
        <GraphAppearancePopover
          open={appearanceOpen}
          onClose={() => setAppearanceOpen(false)}
          nodeTypes={[
            { key: 'system', label: 'Systems' },
            { key: 'subsystem', label: 'Subsystems' },
            { key: 'multi_in_single_out', label: 'Merge Nodes' },
            { key: 'single_in_multi_out', label: 'Branch Nodes' },
            { key: 'fan_out', label: 'Fan-Out Nodes' },
          ]}
          colorPrefs={colorPrefs}
          onChangeTypeColor={handleChangeTypeColor}
          onResetColors={handleResetColors}
          iconPrefs={iconPrefs}
          onChangeTypeIcon={handleChangeTypeIcon}
          onResetIcons={handleResetIcons}
          showDeadlineLegend={false}
        />
        <div className="absolute inset-0 w-full h-full" data-testid="systems-react-flow">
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
            edgeTypes={edgeTypes}
            onlyRenderVisibleElements
            connectionMode={ConnectionMode.Loose}
            nodesDraggable
            nodesConnectable
            edgesFocusable
            selectionOnDrag={true}
            panOnDrag={[1, 2]}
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
              setAppearanceOpen(false);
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
              const isDeletable =
                node.type === 'stickyNoteNode' ||
                node.type === 'groupBoxNode' ||
                node.type === 'multiInSingleOutNode' ||
                node.type === 'singleInMultiOutNode' ||
                node.type === 'fanOutNode' ||
                customDomainIds.has(node.id);
              const label =
                String(node.data?.name || node.data?.title || node.data?.readableKey || node.id);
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
            minZoom={0.18}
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
                if (n.type === 'multiInSingleOutNode') return HANDLE_ROLE_COLORS.branchMiso;
                if (n.type === 'singleInMultiOutNode') return HANDLE_ROLE_COLORS.branchSimo;
                if (n.type === 'fanOutNode') return HANDLE_ROLE_COLORS.branchFanOut;
                return n.type === 'subsystemNode'
                  ? 'var(--atax-theme-node-subsystem)'
                  : 'var(--atax-theme-node-system)';
              }}
              maskColor="var(--atax-theme-minimap-mask)"
            />
          </ReactFlow>
        </div>

        <GraphContextMenu
          menu={contextMenu}
          domainAddLabel={domainAddConfig.label}
          onClose={() => setContextMenu(null)}
          onAddDomainNode={handleAddDomainNodeAt}
          onAddBranchingNode={handleAddBranchingNodeAt}
          onAddStickyNote={handleAddStickyNoteAt}
          onAddGroupingBox={handleAddGroupingBoxAt}
          onSelectSpawnOption={handleSelectSpawnOption}
          onInspectNode={(nodeId) => selectNodeById(nodeId)}
          onDeleteNode={handleDeleteNode}
          onResetNodePosition={handleResetSingleNodePosition}
          onDeleteEdge={handleDeleteCustomEdge}
        />

        {loading && systems.length === 0 && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#140D0B]/75">
            <div className="border border-[#433129] bg-[#1D1411] px-6 py-4 rounded-sm flex items-center gap-3 text-xs font-mono text-[#DFE4D8]">
              <Loader2 className="w-4 h-4 animate-spin text-[#E04819]" />
              <span>Loading systems from Supabase ledger...</span>
            </div>
          </div>
        )}

        {error && (
          <div className="absolute top-4 left-4 right-4 z-30 flex justify-center pointer-events-none">
            <div
              role="alert"
              className="pointer-events-auto max-w-lg w-full border border-[#C83214] bg-[#241310] px-4 py-3 rounded-sm flex items-center justify-between gap-3 text-xs text-[#F7F3EC] shadow-xl"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle className="w-4 h-4 text-[#E04819] shrink-0 mt-0.5" />
                <span className="font-mono break-words">{error}</span>
              </div>
              <button
                type="button"
                onClick={() => void fetchSystems()}
                aria-label="Retry loading systems"
                title="Retry"
                className="p-1.5 bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] rounded-xs shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {!loading && !error && focusedSystem && !hasVisibleNodes && (
          <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
            <div className="pointer-events-auto border border-[#433129] bg-[#1D1411] px-6 py-5 rounded-sm text-center space-y-3 max-w-md shadow-2xl">
              <div className="font-display text-base font-semibold text-[#F7F3EC]">
                {focusedSystem.name}
              </div>
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleBack}
                  aria-label="Back to Systems"
                  title="Back to Systems"
                  className="p-2 bg-[#2A1D18] hover:bg-[#3A2821] border border-[#594238] text-[#F7F3EC] rounded-xs cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleInspectCurrentSystem}
                  aria-label="View System Details"
                  title="View System Details"
                  className="p-2 bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] rounded-xs cursor-pointer"
                >
                  <Info className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {!loading && !error && !focusedSystem && systems.length === 0 && (
          <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
            <div className="pointer-events-auto border border-[#433129] bg-[#1D1411] px-6 py-5 rounded-sm text-center max-w-md">
              <div className="font-display text-base font-semibold text-[#F7F3EC]">
                No Active Systems
              </div>
            </div>
          </div>
        )}

        {/* Slide-over Detail Drawer */}
        {activeSelectedItem && (
          <aside
            data-theme-surface="panel"
            aria-label="System details"
            className="absolute top-4 right-4 bottom-4 w-full max-w-sm z-30 bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text)] border border-[var(--atax-theme-node-border)] shadow-2xl flex flex-col overflow-hidden rounded-sm"
          >
            <div className="px-5 py-4 border-b border-[var(--atax-theme-node-border)] flex items-start justify-between gap-3">
              <div className="min-w-0 flex items-center gap-2">
                {(activeSelectedItem.kind === 'system' || activeSelectedItem.kind === 'subsystem') && (
                  <StatusLed status={activeSelectedItem.data.status} />
                )}
                <h2 className="atax-text-h2 text-lg tracking-tight text-[var(--atax-theme-text)] truncate">
                  {activeSelectedItem.kind === 'edge'
                    ? activeSelectedItem.data.label || 'Flow Edge'
                    : activeSelectedItem.kind === 'branching'
                    ? activeSelectedItem.data.title
                    : activeSelectedItem.data.name}
                </h2>
              </div>
              <IconButton
                label="Close System Details"
                tooltipSide="left"
                onClick={() => setSelectedItem(null)}
              >
                <X className="w-4 h-4" />
              </IconButton>
            </div>

            {activeSelectedItem.kind === 'edge' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
                <div className="bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] px-2.5 py-2 rounded-xs font-mono text-[11px] truncate text-[var(--atax-theme-text)]">
                  {activeSelectedItem.data.source} → {activeSelectedItem.data.target}
                </div>
                <input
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
                  className="w-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] px-2.5 py-1.5 rounded-xs text-[var(--atax-theme-text)] font-mono"
                />
                <button
                  type="button"
                  aria-label="Delete connection"
                  title="Delete connection"
                  onClick={() => handleDeleteCustomEdge(activeSelectedItem.data.id)}
                  className="w-full inline-flex items-center justify-center p-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] rounded-xs transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            )}

            {activeSelectedItem.kind === 'branching' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
                <div className="flex items-center gap-2 border-b border-[var(--atax-theme-node-border)] pb-2">
                  {activeSelectedItem.data.kind === 'multi_in_single_out' ? (
                    <GitMerge className="w-4 h-4" style={{ color: HANDLE_ROLE_COLORS.branchMiso }} />
                  ) : activeSelectedItem.data.kind === 'single_in_multi_out' ? (
                    <GitBranch className="w-4 h-4" style={{ color: HANDLE_ROLE_COLORS.branchSimo }} />
                  ) : (
                    <Split className="w-4 h-4" style={{ color: HANDLE_ROLE_COLORS.branchFanOut }} />
                  )}
                </div>

                <label className="flex flex-col gap-1 font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Title</span>
                  <input
                    type="text"
                    aria-label="Branching node title"
                    value={activeSelectedItem.data.title}
                    onChange={(e) =>
                      updateBranchingNodeField(activeSelectedItem.data.id, { title: e.target.value })
                    }
                    className="bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] px-2.5 py-1.5 rounded-xs text-[var(--atax-theme-text)]"
                  />
                </label>

                <label className="flex flex-col gap-1 font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Rule</span>
                  <input
                    type="text"
                    aria-label="Branching node rule"
                    value={activeSelectedItem.data.rule}
                    onChange={(e) =>
                      updateBranchingNodeField(activeSelectedItem.data.id, { rule: e.target.value })
                    }
                    className="bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] px-2.5 py-1.5 rounded-xs text-[var(--atax-theme-text)]"
                  />
                </label>

                <label className="flex flex-col gap-1 font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Ports</span>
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
                    className="bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] px-2.5 py-1.5 rounded-xs text-[var(--atax-theme-text)]"
                  >
                    <option value={2}>2</option>
                    <option value={3}>3</option>
                    <option value={4}>4</option>
                  </select>
                </label>

                {renderDrawerColorCustomizer(
                  activeSelectedItem.data.id,
                  activeSelectedItem.data.kind
                )}

                <button
                  type="button"
                  aria-label="Delete branching node"
                  title="Delete branching node"
                  onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                  className="w-full inline-flex items-center justify-center p-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] rounded-xs transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            )}

            {activeSelectedItem.kind === 'system' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
                {activeSelectedItem.data.universeName && (
                  <div className="font-mono text-[11px] font-semibold text-[var(--atax-theme-text)] border-b border-[var(--atax-theme-node-border)] pb-2 truncate">
                    {activeSelectedItem.data.universeName}
                  </div>
                )}

                {activeSelectedItem.isCustom && (
                  <div className="space-y-2 bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2.5 rounded-xs font-mono">
                    <input
                      type="text"
                      aria-label="System name"
                      value={activeSelectedItem.data.name}
                      onChange={(e) =>
                        updateCustomDomainField(activeSelectedItem.data.id, {
                          title: e.target.value,
                        })
                      }
                      className="w-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] px-2 py-1 rounded-xs text-xs text-[var(--atax-theme-text)]"
                    />
                    <textarea
                      rows={2}
                      aria-label="System role description"
                      value={activeSelectedItem.data.description}
                      onChange={(e) =>
                        updateCustomDomainField(activeSelectedItem.data.id, {
                          description: e.target.value,
                        })
                      }
                      className="w-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] px-2 py-1 rounded-xs text-xs text-[var(--atax-theme-text)]"
                    />
                  </div>
                )}

                {focusedSystemId !== activeSelectedItem.data.id && (
                  <button
                    type="button"
                    aria-label="Open subsystems inside system"
                    title="Open subsystems inside system"
                    onClick={() => enterSystem(activeSelectedItem.data.id)}
                    className="w-full inline-flex items-center justify-center p-2 bg-[var(--atax-theme-accent)] text-[var(--atax-theme-canvas)] rounded-xs transition-opacity hover:opacity-90 cursor-pointer"
                  >
                    <FolderOpen className="w-4 h-4" />
                  </button>
                )}

                {!activeSelectedItem.isCustom && activeSelectedItem.data.description && (
                  <p className="text-xs text-[var(--atax-theme-text)] leading-snug">
                    {activeSelectedItem.data.description}
                  </p>
                )}

                <div className="grid grid-cols-4 gap-2 border-y border-[var(--atax-theme-node-border)] py-2 font-mono tabular-nums text-center">
                  <div>
                    <div className="text-[9px] uppercase text-[var(--atax-theme-text-muted)]">Ver</div>
                    <div className="text-xs font-semibold text-[var(--atax-theme-text)]">
                      v{activeSelectedItem.data.contextVersion}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9px] uppercase text-[var(--atax-theme-text-muted)]">Sub</div>
                    <div className="text-xs font-semibold text-[var(--atax-theme-text)]">
                      {activeSelectedItem.data.subsystems.length}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9px] uppercase text-[var(--atax-theme-text-muted)]">Mem</div>
                    <div className="text-xs font-semibold text-[var(--atax-theme-text)]">
                      {activeSelectedItem.data.memoriesCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9px] uppercase text-[var(--atax-theme-text-muted)]">Con</div>
                    <div className="text-xs font-semibold text-[var(--atax-theme-text)]">
                      {activeSelectedItem.data.constraintsCount}
                    </div>
                  </div>
                </div>

                {renderDrawerColorCustomizer(activeSelectedItem.data.id, 'system')}

                {Object.keys(activeSelectedItem.data.parameters || {}).length > 0 && (
                  <pre className="bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2.5 font-mono text-[11px] text-[var(--atax-theme-text)] rounded-xs overflow-x-auto whitespace-pre-wrap break-all">
                    {JSON.stringify(activeSelectedItem.data.parameters, null, 2)}
                  </pre>
                )}

                {activeSelectedItem.data.subsystems.length > 0 && (
                  <div className="space-y-1.5">
                    {activeSelectedItem.data.subsystems.map((sub) => (
                      <div
                        key={sub.id}
                        className="bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2 rounded-xs space-y-0.5"
                      >
                        <div className="flex items-center justify-between font-mono text-[10px]">
                          <span className="text-[var(--atax-theme-accent)] font-semibold">{sub.readableKey}</span>
                          <StatusLed status={sub.status} size="sm" />
                        </div>
                        <div className="font-semibold text-[var(--atax-theme-text)]">{sub.name}</div>
                        {sub.contract && (
                          <div className="font-mono text-[10px] text-[var(--atax-theme-text-muted)] break-all">
                            {sub.contract}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {activeSelectedItem.data.functions.length > 0 && (
                  <div className="space-y-1.5">
                    {activeSelectedItem.data.functions.map((fn) => (
                      <div
                        key={fn.key}
                        className="bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2.5 rounded-xs space-y-0.5"
                      >
                        <div className="font-semibold text-[var(--atax-theme-text)]">{fn.name}</div>
                        <div className="font-mono text-[10px] text-[var(--atax-theme-accent)]">{fn.key}</div>
                        <div className="font-mono text-[10px] text-[var(--atax-theme-text-muted)] pt-0.5">
                          {fn.inputContract} → {fn.outputContract}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {activeSelectedItem.isCustom && (
                  <button
                    type="button"
                    aria-label="Delete custom system"
                    title="Delete custom system"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="w-full inline-flex items-center justify-center p-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] rounded-xs transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}

            {activeSelectedItem.kind === 'subsystem' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
                <div className="font-mono text-[11px] font-semibold text-[var(--atax-theme-text)] border-b border-[var(--atax-theme-node-border)] pb-2 truncate">
                  {activeSelectedItem.data.systemName}
                </div>
                {activeSelectedItem.isCustom && (
                  <div className="space-y-2 bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] p-2.5 rounded-xs font-mono">
                    <input
                      type="text"
                      aria-label="Subsystem name"
                      value={activeSelectedItem.data.name}
                      onChange={(e) =>
                        updateCustomDomainField(activeSelectedItem.data.id, {
                          title: e.target.value,
                        })
                      }
                      className="w-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] px-2 py-1 rounded-xs text-xs text-[var(--atax-theme-text)]"
                    />
                    <textarea
                      rows={2}
                      aria-label="Subsystem responsibility"
                      value={activeSelectedItem.data.description}
                      onChange={(e) =>
                        updateCustomDomainField(activeSelectedItem.data.id, {
                          description: e.target.value,
                        })
                      }
                      className="w-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] px-2 py-1 rounded-xs text-xs text-[var(--atax-theme-text)]"
                    />
                  </div>
                )}
                {!activeSelectedItem.isCustom && activeSelectedItem.data.description && (
                  <p className="text-xs text-[var(--atax-theme-text)] leading-snug">
                    {activeSelectedItem.data.description}
                  </p>
                )}
                {activeSelectedItem.data.contract && activeSelectedItem.data.contract !== '{}' && (
                  <pre className="bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] p-2.5 font-mono text-[11px] rounded-xs whitespace-pre-wrap break-all">
                    {activeSelectedItem.data.contract}
                  </pre>
                )}
                {renderDrawerColorCustomizer(activeSelectedItem.data.id, 'subsystem')}
                {activeSelectedItem.isCustom && (
                  <button
                    type="button"
                    aria-label="Delete custom subsystem"
                    title="Delete custom subsystem"
                    onClick={() => handleDeleteNode(activeSelectedItem.data.id)}
                    className="w-full inline-flex items-center justify-center p-2 bg-[#B91C1C] hover:bg-[#991B1B] text-[#FEF2F2] rounded-xs transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

export function SystemsGraphView(props: SystemsGraphViewProps) {
  return (
    <ReactFlowProvider>
      <SystemsGraphCanvas {...props} />
    </ReactFlowProvider>
  );
}
