import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeTypes,
  type OnConnectEnd,
  type OnConnectStart,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  ArrowLeft,
  BookOpen,
  Check,
  Cpu,
  FolderGit2,
  GitBranch,
  GitMerge,
  Globe,
  Palette,
  Plus,
  Search,
  Server,
  Split,
  StickyNote,
  Terminal,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import type {
  BranchingNodeItem,
  BranchingNodeKind,
  CapabilitiesSubstrateResponse,
  CapabilityRecord,
  CustomEdgeItem,
  GroupingBoxItem,
  NodeColorPreferences,
  NodeTypeKey,
  SavedNodePositionsMap,
  StickyNoteItem,
  WorkflowAspectKind,
  WorkflowAspectNodeItem,
  WorkflowAspectSelectedItem,
  WorkflowCapabilityNodeItem,
  WorkflowDefinition,
} from '../types/substrate';
import {
  BRANCHING_NODE_SIZE,
  FanOutNode,
  MultiInSingleOutNode,
  SingleInMultiOutNode,
} from './BranchingLogicNodes';
import { GroupBoxNode, StickyNoteNode } from './GraphAnnotationNodes';
import { GraphAppearancePopover } from './GraphAppearancePopover';
import { GraphContextMenu, type ContextMenuState } from './GraphContextMenu';
import { DndTileGrid, SortableTile } from './DndTileGrid';
import { IconButton } from './IconButton';
import {
  CAPABILITY_ASPECT_NODE_SIZE,
  CAPABILITY_WORKFLOW_NODE_SIZE,
  CapabilityAspectNode,
  CapabilityWorkflowNode,
} from './WorkflowNodes';
import { useGraphInteraction } from '../hooks/useGraphInteraction';
import {
  DEFAULT_NODE_BODY_COLORS,
  appendUniqueCustomEdge,
  createBranchingNode,
  createCustomEdge,
  createGroupingBox,
  createStickyNote,
  createWorkflowDefinition,
  defaultPortLabelsForBranching,
  loadBranchingNodes,
  loadCustomEdges,
  loadGroupingBoxes,
  loadNodeColorPreferences,
  loadSavedNodePositions,
  loadStickyNotes,
  loadWorkflowAspectNodes,
  loadWorkflowCapabilityNodes,
  loadWorkflows,
  pullVisualStateFromServer,
  resolveNodeBodyColor,
  saveBranchingNodes,
  saveCustomEdges,
  saveGroupingBoxes,
  saveNodeColorPreferences,
  saveSavedNodePositions,
  saveStickyNotes,
  saveWorkflowAspectNodes,
  saveWorkflowCapabilityNodes,
  saveWorkflows,
} from '../utils/graphAnnotations';
import {
  buildSpawnEdgeParams,
  getCompatibleSpawnOptions,
  parseWorkflowAspectHandle,
  type CompatibleSpawnOption,
  type HandleDragOrigin,
} from '../utils/graphSpawn';

interface WorkflowsViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

const WORKFLOW_NODE_TYPES: NodeTypes = {
  capabilityNode: CapabilityWorkflowNode,
  capabilityAspectNode: CapabilityAspectNode,
  multiInSingleOutNode: MultiInSingleOutNode,
  singleInMultiOutNode: SingleInMultiOutNode,
  fanOutNode: FanOutNode,
  stickyNoteNode: StickyNoteNode,
  groupBoxNode: GroupBoxNode,
};

const WORKFLOW_APPEARANCE_TYPES: Array<{ key: NodeTypeKey; label: string }> = [
  { key: 'capability', label: 'Capability' },
  { key: 'capability_aspect', label: 'Aspect Node' },
  { key: 'multi_in_single_out', label: 'Multi-In Selector' },
  { key: 'single_in_multi_out', label: 'Branch Router' },
  { key: 'fan_out', label: 'Fan-Out Fork' },
];

interface AspectCandidate {
  id: string;
  label: string;
  detail?: string;
  text?: string;
  inputs: string[];
  outputs: string[];
}

interface PendingSplitDialog {
  sourceNodeId: string;
  sourceHandleId: string;
  capability: CapabilityRecord;
  aspectKind: WorkflowAspectKind;
  direction: 'input' | 'output';
  screenX: number;
  screenY: number;
  flowX: number;
  flowY: number;
  candidates: AspectCandidate[];
}

interface PaneMenuState {
  screenX: number;
  screenY: number;
  flowX: number;
  flowY: number;
}

function extractSchemaKeys(schema?: Record<string, unknown>): string[] {
  if (!schema || typeof schema !== 'object') return [];
  const props = schema.properties;
  if (props && typeof props === 'object' && !Array.isArray(props)) {
    return Object.keys(props as Record<string, unknown>);
  }
  return [];
}

function extractUrlParams(urlTemplate: string): string[] {
  const matches = new Set<string>();
  const curly = urlTemplate.match(/\{([a-zA-Z0-9_.-]+)\}/g) || [];
  for (const m of curly) {
    matches.add(m.slice(1, -1));
  }
  const colon = urlTemplate.match(/:([a-zA-Z0-9_]+)/g) || [];
  for (const m of colon) {
    matches.add(m.slice(1));
  }
  return Array.from(matches);
}

function buildCandidatesForAspect(
  cap: CapabilityRecord,
  kind: WorkflowAspectKind
): AspectCandidate[] {
  if (kind === 'api') {
    return cap.endpoints.map((ep) => {
      const schemaInputs = extractSchemaKeys(ep.inputSchema);
      const urlParams = extractUrlParams(ep.urlTemplate);
      const inputs = Array.from(new Set([...urlParams, ...schemaInputs]));
      const outputs = extractSchemaKeys(ep.outputSchema);
      return {
        id: `api:${ep.id}`,
        label: `${ep.method} ${ep.name}`,
        detail: ep.urlTemplate,
        inputs: inputs.length > 0 ? inputs : ['payload'],
        outputs: outputs.length > 0 ? outputs : ['response'],
      };
    });
  }
  if (kind === 'scripts') {
    return cap.scripts.map((sc) => ({
      id: `script:${sc.id}`,
      label: sc.name,
      detail: sc.path,
      inputs: sc.inputs.length > 0 ? sc.inputs : ['args'],
      outputs: sc.outputs.length > 0 ? sc.outputs : ['stdout'],
    }));
  }
  if (kind === 'mcp') {
    const candidates: AspectCandidate[] = [];
    for (const srv of cap.mcpServers) {
      if (srv.tools.length > 0) {
        for (const t of srv.tools) {
          const inputs = extractSchemaKeys(t.inputSchema);
          candidates.push({
            id: `mcp:${srv.id}:${t.toolName}`,
            label: t.toolName,
            detail: `${srv.name} (${srv.transport})`,
            text: t.description,
            inputs: inputs.length > 0 ? inputs : ['arguments'],
            outputs: ['result'],
          });
        }
      } else {
        candidates.push({
          id: `mcp:${srv.id}`,
          label: srv.name,
          detail: srv.serverUri,
          inputs: ['request'],
          outputs: ['result'],
        });
      }
    }
    return candidates;
  }
  if (kind === 'repo') {
    return cap.repos.map((r, idx) => ({
      id: `repo:${idx}:${r.repository}`,
      label: r.repository,
      detail: r.branch ? `branch: ${r.branch}` : 'default branch',
      inputs: ['ref'],
      outputs: ['tree'],
    }));
  }
  return cap.skills.map((s) => ({
    id: `skill:${s.skillId}`,
    label: s.name || s.slug,
    detail: s.role,
    text: s.instructions || s.description || `Skill: ${s.name || s.slug}`,
    inputs: [],
    outputs: ['skill_text'],
  }));
}

function parseCapabilityHandle(
  handleId: string | null | undefined
): { direction: 'input' | 'output'; aspectKind: WorkflowAspectKind } | null {
  if (!handleId) return null;
  const [dirPrefix, kindRaw] = handleId.split(':');
  if (
    (dirPrefix !== 'in' && dirPrefix !== 'out') ||
    (kindRaw !== 'mcp' &&
      kindRaw !== 'api' &&
      kindRaw !== 'scripts' &&
      kindRaw !== 'repo' &&
      kindRaw !== 'skills')
  ) {
    return null;
  }
  return {
    direction: dirPrefix === 'in' ? 'input' : 'output',
    aspectKind: kindRaw,
  };
}

interface WorkflowCanvasProps {
  workflow: WorkflowDefinition;
  capabilities: CapabilityRecord[];
  onBack: () => void;
  onUpdateWorkflow: (updated: WorkflowDefinition) => void;
}

function WorkflowCanvas({
  workflow,
  capabilities,
  onBack,
  onUpdateWorkflow,
}: WorkflowCanvasProps) {
  const scopeKey = `workflow:${workflow.id}`;
  const { screenToFlowPosition, fitView } = useReactFlow();

  const [capNodes, setCapNodes] = useState<WorkflowCapabilityNodeItem[]>(() =>
    loadWorkflowCapabilityNodes().filter((n) => n.workflowId === workflow.id)
  );
  const [aspectNodes, setAspectNodes] = useState<WorkflowAspectNodeItem[]>(() =>
    loadWorkflowAspectNodes().filter((n) => n.workflowId === workflow.id)
  );
  const [branchingNodes, setBranchingNodes] = useState<BranchingNodeItem[]>(() =>
    loadBranchingNodes().filter((b) => b.scopeKey === scopeKey)
  );
  const [stickyNotes, setStickyNotes] = useState<StickyNoteItem[]>(() =>
    loadStickyNotes().filter((s) => s.scopeKey === scopeKey)
  );
  const [groupBoxes, setGroupBoxes] = useState<GroupingBoxItem[]>(() =>
    loadGroupingBoxes().filter((g) => g.scopeKey === scopeKey)
  );
  const [customEdges, setCustomEdges] = useState<CustomEdgeItem[]>(() =>
    loadCustomEdges().filter((e) => e.scopeKey === scopeKey)
  );
  const [colorPrefs, setColorPrefs] = useState<NodeColorPreferences>(() =>
    loadNodeColorPreferences()
  );
  const [savedPositions, setSavedPositions] = useState<SavedNodePositionsMap>(() =>
    loadSavedNodePositions()
  );

  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [paneMenu, setPaneMenu] = useState<PaneMenuState | null>(null);
  const [handleSpawnMenu, setHandleSpawnMenu] = useState<ContextMenuState>(null);
  const [pendingCapConnect, setPendingCapConnect] = useState<{
    origin: HandleDragOrigin;
    option: CompatibleSpawnOption;
    flowX: number;
    flowY: number;
  } | null>(null);
  const [capSearch, setCapSearch] = useState('');
  const [splitDialog, setSplitDialog] = useState<PendingSplitDialog | null>(null);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [addCapOpen, setAddCapOpen] = useState(false);

  const connectOriginRef = useRef<HandleDragOrigin | null>(null);

  const capabilitiesBySlug = useMemo(() => {
    const map = new Map<string, CapabilityRecord>();
    for (const cap of capabilities) {
      map.set(cap.slug, cap);
    }
    return map;
  }, [capabilities]);

  const persistCapNodes = useCallback(
    (
      updater:
        | WorkflowCapabilityNodeItem[]
        | ((prev: WorkflowCapabilityNodeItem[]) => WorkflowCapabilityNodeItem[])
    ) => {
      setCapNodes((prev) => {
        const nextForWorkflow = typeof updater === 'function' ? updater(prev) : updater;
        const others = loadWorkflowCapabilityNodes().filter((n) => n.workflowId !== workflow.id);
        saveWorkflowCapabilityNodes([...others, ...nextForWorkflow]);
        return nextForWorkflow;
      });
    },
    [workflow.id]
  );

  const persistAspectNodes = useCallback(
    (
      updater:
        | WorkflowAspectNodeItem[]
        | ((prev: WorkflowAspectNodeItem[]) => WorkflowAspectNodeItem[])
    ) => {
      setAspectNodes((prev) => {
        const nextForWorkflow = typeof updater === 'function' ? updater(prev) : updater;
        const others = loadWorkflowAspectNodes().filter((n) => n.workflowId !== workflow.id);
        saveWorkflowAspectNodes([...others, ...nextForWorkflow]);
        return nextForWorkflow;
      });
    },
    [workflow.id]
  );

  const persistBranchingNodes = useCallback(
    (
      updater:
        | BranchingNodeItem[]
        | ((prev: BranchingNodeItem[]) => BranchingNodeItem[])
    ) => {
      setBranchingNodes((prev) => {
        const nextForScope = typeof updater === 'function' ? updater(prev) : updater;
        const others = loadBranchingNodes().filter((b) => b.scopeKey !== scopeKey);
        saveBranchingNodes([...others, ...nextForScope]);
        return nextForScope;
      });
    },
    [scopeKey]
  );

  const persistStickyNotes = useCallback(
    (
      updater:
        | StickyNoteItem[]
        | ((prev: StickyNoteItem[]) => StickyNoteItem[])
    ) => {
      setStickyNotes((prev) => {
        const nextForScope = typeof updater === 'function' ? updater(prev) : updater;
        const others = loadStickyNotes().filter((s) => s.scopeKey !== scopeKey);
        saveStickyNotes([...others, ...nextForScope]);
        return nextForScope;
      });
    },
    [scopeKey]
  );

  const persistGroupBoxes = useCallback(
    (
      updater:
        | GroupingBoxItem[]
        | ((prev: GroupingBoxItem[]) => GroupingBoxItem[])
    ) => {
      setGroupBoxes((prev) => {
        const nextForScope = typeof updater === 'function' ? updater(prev) : updater;
        const others = loadGroupingBoxes().filter((g) => g.scopeKey !== scopeKey);
        saveGroupingBoxes([...others, ...nextForScope]);
        return nextForScope;
      });
    },
    [scopeKey]
  );

  const persistCustomEdges = useCallback(
    (
      updater:
        | CustomEdgeItem[]
        | ((prev: CustomEdgeItem[]) => CustomEdgeItem[])
    ) => {
      setCustomEdges((prev) => {
        const nextForScope = typeof updater === 'function' ? updater(prev) : updater;
        const others = loadCustomEdges().filter((e) => e.scopeKey !== scopeKey);
        saveCustomEdges([...others, ...nextForScope]);
        return nextForScope;
      });
    },
    [scopeKey]
  );

  const updatePositions = useCallback(
    (updates: Array<{ id: string; x: number; y: number; nodeType?: string }>) => {
      if (updates.length === 0) return;
      const updateMap = new Map(updates.map((u) => [u.id, u]));

      persistCapNodes((prev) => {
        let changed = false;
        const next = prev.map((item) => {
          const u = updateMap.get(item.id);
          if (!u) return item;
          changed = true;
          return { ...item, x: u.x, y: u.y };
        });
        return changed ? next : prev;
      });

      persistAspectNodes((prev) => {
        let changed = false;
        const next = prev.map((item) => {
          const u = updateMap.get(item.id);
          if (!u) return item;
          changed = true;
          return { ...item, x: u.x, y: u.y };
        });
        return changed ? next : prev;
      });

      persistBranchingNodes((prev) => {
        let changed = false;
        const next = prev.map((item) => {
          const u = updateMap.get(item.id);
          if (!u) return item;
          changed = true;
          return { ...item, x: u.x, y: u.y };
        });
        return changed ? next : prev;
      });

      setSavedPositions((prev) => {
        const nextScope = { ...(prev[scopeKey] || {}) };
        for (const u of updates) {
          nextScope[u.id] = { x: u.x, y: u.y };
        }
        const next = { ...prev, [scopeKey]: nextScope };
        saveSavedNodePositions(next);
        return next;
      });
    },
    [persistAspectNodes, persistBranchingNodes, persistCapNodes, scopeKey]
  );

  const handleAnnotationDragStop = useCallback(
    (node: Node) => {
      if (node.type === 'stickyNoteNode') {
        persistStickyNotes((prev) =>
          prev.map((s) =>
            s.id === node.id
              ? { ...s, x: Math.round(node.position.x), y: Math.round(node.position.y) }
              : s
          )
        );
      } else if (node.type === 'groupBoxNode') {
        persistGroupBoxes((prev) =>
          prev.map((g) =>
            g.id === node.id
              ? { ...g, x: Math.round(node.position.x), y: Math.round(node.position.y) }
              : g
          )
        );
      }
    },
    [persistGroupBoxes, persistStickyNotes]
  );

  const rfNodes = useMemo<Node[]>(() => {
    const scopePos = savedPositions[scopeKey] || {};
    const list: Node[] = [];

    for (const box of groupBoxes) {
      list.push({
        id: box.id,
        type: 'groupBoxNode',
        position: { x: box.x, y: box.y },
        style: { width: box.width, height: box.height },
        zIndex: 0,
        data: {
          ...box,
          onUpdateTitle: (id: string, title: string) =>
            persistGroupBoxes((prev) => prev.map((g) => (g.id === id ? { ...g, title } : g))),
          onUpdateColor: (id: string, color: string) =>
            persistGroupBoxes((prev) => prev.map((g) => (g.id === id ? { ...g, color } : g))),
          onDelete: (id: string) =>
            persistGroupBoxes((prev) => prev.filter((g) => g.id !== id)),
          onResizeFinish: (id: string, width: number, height: number, x: number, y: number) =>
            persistGroupBoxes((prev) =>
              prev.map((g) =>
                g.id === id
                  ? {
                      ...g,
                      width: Math.round(width),
                      height: Math.round(height),
                      x: Math.round(x),
                      y: Math.round(y),
                    }
                  : g
              )
            ),
        },
      });
    }

    for (const cn of capNodes) {
      const cap =
        capabilitiesBySlug.get(cn.capabilitySlug) ||
        capabilities.find((c) => c.id === cn.capabilityId);
      const pos = scopePos[cn.id] || { x: cn.x, y: cn.y };
      list.push({
        id: cn.id,
        type: 'capabilityNode',
        position: pos,
        style: {
          width: CAPABILITY_WORKFLOW_NODE_SIZE.width,
          height: CAPABILITY_WORKFLOW_NODE_SIZE.height,
        },
        zIndex: 20,
        data: {
          ...cn,
          capability: cap,
          customBodyColor: resolveNodeBodyColor(colorPrefs, 'capability', cn.id),
        },
      });
    }

    for (const an of aspectNodes) {
      const pos = scopePos[an.id] || { x: an.x, y: an.y };
      list.push({
        id: an.id,
        type: 'capabilityAspectNode',
        position: pos,
        style: {
          width: CAPABILITY_ASPECT_NODE_SIZE.width,
          height: CAPABILITY_ASPECT_NODE_SIZE.height,
        },
        zIndex: 20,
        data: {
          ...an,
          customBodyColor: resolveNodeBodyColor(colorPrefs, 'capability_aspect', an.id),
        },
      });
    }

    for (const br of branchingNodes) {
      const pos = scopePos[br.id] || { x: br.x, y: br.y };
      const typeMap: Record<BranchingNodeKind, string> = {
        multi_in_single_out: 'multiInSingleOutNode',
        single_in_multi_out: 'singleInMultiOutNode',
        fan_out: 'fanOutNode',
      };
      list.push({
        id: br.id,
        type: typeMap[br.kind],
        position: pos,
        style: { width: BRANCHING_NODE_SIZE.width, height: BRANCHING_NODE_SIZE.height },
        zIndex: 20,
        data: {
          ...br,
          customBodyColor: resolveNodeBodyColor(colorPrefs, br.kind, br.id),
        },
      });
    }

    for (const note of stickyNotes) {
      list.push({
        id: note.id,
        type: 'stickyNoteNode',
        position: { x: note.x, y: note.y },
        style: { width: note.width, height: note.height },
        zIndex: 30,
        data: {
          ...note,
          onUpdateText: (id: string, text: string) =>
            persistStickyNotes((prev) => prev.map((s) => (s.id === id ? { ...s, text } : s))),
          onUpdateColor: (id: string, color: string) =>
            persistStickyNotes((prev) => prev.map((s) => (s.id === id ? { ...s, color } : s))),
          onDelete: (id: string) =>
            persistStickyNotes((prev) => prev.filter((s) => s.id !== id)),
          onResizeFinish: (id: string, width: number, height: number, x: number, y: number) =>
            persistStickyNotes((prev) =>
              prev.map((s) =>
                s.id === id
                  ? {
                      ...s,
                      width: Math.round(width),
                      height: Math.round(height),
                      x: Math.round(x),
                      y: Math.round(y),
                    }
                  : s
              )
            ),
        },
      });
    }

    return list;
  }, [
    aspectNodes,
    branchingNodes,
    capNodes,
    capabilities,
    capabilitiesBySlug,
    colorPrefs,
    groupBoxes,
    persistGroupBoxes,
    persistStickyNotes,
    savedPositions,
    scopeKey,
    stickyNotes,
  ]);

  const rfEdges = useMemo<Edge[]>(() => {
    return customEdges.map((ce) => ({
      id: ce.id,
      source: ce.source,
      target: ce.target,
      sourceHandle: ce.sourceHandle || undefined,
      targetHandle: ce.targetHandle || undefined,
      label: ce.label || undefined,
      type: 'smoothstep',
      animated: true,
      markerEnd: { type: MarkerType.ArrowClosed, color: '#DF6B3B' },
      style: {
        stroke: selectedEdgeId === ce.id ? '#F7F3EC' : '#DF6B3B',
        strokeWidth: selectedEdgeId === ce.id ? 2.5 : 1.75,
      },
      labelStyle: { fill: '#DFE4D8', fontSize: 10, fontFamily: 'monospace' },
      labelBgStyle: { fill: '#1A110E', fillOpacity: 0.9 },
    }));
  }, [customEdges, selectedEdgeId]);

  const [nodes, setNodes, onNodesChange] = useNodesState(rfNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(rfEdges);

  useEffect(() => {
    setNodes(rfNodes);
  }, [rfNodes, setNodes]);

  useEffect(() => {
    setEdges(rfEdges);
  }, [rfEdges, setEdges]);

  const { onNodeDragStart, onNodeDrag, onNodeDragStop } = useGraphInteraction({
    setNodes,
    onAnnotationDragStop: handleAnnotationDragStop,
    onPositionsCommit: updatePositions,
  });

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      const edge = createCustomEdge(
        scopeKey,
        connection.source,
        connection.target,
        connection.sourceHandle,
        connection.targetHandle,
        'chain'
      );
      if (edge) {
        persistCustomEdges((prev) => appendUniqueCustomEdge(prev, edge));
      }
    },
    [persistCustomEdges, scopeKey]
  );

  const handleConnectStart: OnConnectStart = useCallback(
    (_, params) => {
      if (!params.nodeId) {
        connectOriginRef.current = null;
        return;
      }
      const rfNode = nodes.find((n) => n.id === params.nodeId);
      connectOriginRef.current = {
        graphKind: 'workflows',
        nodeId: params.nodeId,
        nodeType: rfNode?.type || 'node',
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

      let options = getCompatibleSpawnOptions({ origin });
      const capNode = capNodes.find((n) => n.id === origin.nodeId);
      const parsedAspect = parseWorkflowAspectHandle(origin.handleId);
      if (capNode && parsedAspect) {
        const cap =
          capabilitiesBySlug.get(capNode.capabilitySlug) ||
          capabilities.find((c) => c.id === capNode.capabilityId);
        const candidates = cap ? buildCandidatesForAspect(cap, parsedAspect.aspectKind) : [];
        if (candidates.length === 0) {
          options = options.filter((o) => o.actionType !== 'split_workflow_aspect');
        }
      } else {
        options = options.filter((o) => o.actionType !== 'split_workflow_aspect');
      }

      if (options.length === 0) return;

      setPaneMenu(null);
      setSplitDialog(null);
      setHandleSpawnMenu({
        kind: 'handle_spawn',
        clientX,
        clientY,
        flowX: Math.round(flowPos.x),
        flowY: Math.round(flowPos.y),
        origin,
        options,
      });
    },
    [capNodes, capabilities, capabilitiesBySlug, screenToFlowPosition]
  );

  const spawnAspectFromDialog = useCallback(
    (chosenIds: string[]) => {
      if (!splitDialog || chosenIds.length === 0) return;
      const chosen = splitDialog.candidates.filter((c) => chosenIds.includes(c.id));
      if (chosen.length === 0) return;

      const selectedItems: WorkflowAspectSelectedItem[] = chosen.map((c) => ({
        id: c.id,
        label: c.label,
        detail: c.detail,
        text: c.text,
        inputs: c.inputs,
        outputs: c.outputs,
      }));

      const mergedInputs = Array.from(new Set(chosen.flatMap((c) => c.inputs)));
      const mergedOutputs = Array.from(new Set(chosen.flatMap((c) => c.outputs)));

      const newAspectNodeId = `wf-aspect-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const title =
        chosen.length === 1
          ? chosen[0].label
          : `${chosen[0].label} (+${chosen.length - 1})`;

      const newAspectNode: WorkflowAspectNodeItem = {
        id: newAspectNodeId,
        workflowId: workflow.id,
        parentCapabilityNodeId: splitDialog.sourceNodeId,
        capabilitySlug: splitDialog.capability.slug,
        aspectKind: splitDialog.aspectKind,
        direction: splitDialog.direction,
        title,
        subtitle: splitDialog.capability.name,
        selectedItems,
        inputs: mergedInputs,
        outputs: mergedOutputs,
        x: splitDialog.flowX,
        y: splitDialog.flowY,
      };

      persistAspectNodes((prev) => [...prev, newAspectNode]);

      const isSkill = splitDialog.aspectKind === 'skills';
      const firstInputHandle = isSkill
        ? 'in-0'
        : mergedInputs.length > 0
          ? `param-in:${mergedInputs[0]}`
          : 'in-0';
      const firstOutputHandle = isSkill
        ? 'out-0'
        : mergedOutputs.length > 0
          ? `param-out:${mergedOutputs[0]}`
          : 'out-0';

      const edge =
        splitDialog.direction === 'input'
          ? createCustomEdge(
              scopeKey,
              newAspectNodeId,
              splitDialog.sourceNodeId,
              firstOutputHandle,
              splitDialog.sourceHandleId,
              splitDialog.aspectKind
            )
          : createCustomEdge(
              scopeKey,
              splitDialog.sourceNodeId,
              newAspectNodeId,
              splitDialog.sourceHandleId,
              firstInputHandle,
              splitDialog.aspectKind
            );

      if (edge) {
        persistCustomEdges((prev) => appendUniqueCustomEdge(prev, edge));
      }

      setSplitDialog(null);
      setSelectedCandidateIds([]);
      setSelectedNodeId(newAspectNodeId);
    },
    [persistAspectNodes, persistCustomEdges, scopeKey, splitDialog, workflow.id]
  );

  const handleAddCapabilityNode = useCallback(
    (cap: CapabilityRecord, x: number, y: number): string => {
      const id = `wf-cap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const item: WorkflowCapabilityNodeItem = {
        id,
        workflowId: workflow.id,
        capabilityId: cap.id,
        capabilitySlug: cap.slug,
        label: cap.name,
        x: Math.round(x),
        y: Math.round(y),
      };
      persistCapNodes((prev) => [...prev, item]);
      setPaneMenu(null);
      setAddCapOpen(false);
      setSelectedNodeId(id);

      if (pendingCapConnect) {
        const aspectParsed = parseWorkflowAspectHandle(pendingCapConnect.origin.handleId);
        const resolvedNewHandle =
          pendingCapConnect.origin.handleType === 'source'
            ? aspectParsed
              ? `in:${aspectParsed.aspectKind}`
              : 'in:mcp'
            : aspectParsed
              ? `out:${aspectParsed.aspectKind}`
              : 'out:skills';
        const edgeParams = buildSpawnEdgeParams(pendingCapConnect.origin, id, {
          ...pendingCapConnect.option,
          newNodeHandleId: resolvedNewHandle,
        });
        const edge = createCustomEdge(
          scopeKey,
          edgeParams.source,
          edgeParams.target,
          edgeParams.sourceHandle,
          edgeParams.targetHandle,
          edgeParams.label
        );
        if (edge) {
          persistCustomEdges((prev) => appendUniqueCustomEdge(prev, edge));
        }
        setPendingCapConnect(null);
      }

      return id;
    },
    [pendingCapConnect, persistCapNodes, persistCustomEdges, scopeKey, workflow.id]
  );

  const handleAddBranching = useCallback(
    (kind: BranchingNodeKind, x: number, y: number): string => {
      const item = createBranchingNode(scopeKey, kind, x, y);
      persistBranchingNodes((prev) => [...prev, item]);
      setPaneMenu(null);
      setSelectedNodeId(item.id);
      return item.id;
    },
    [persistBranchingNodes, scopeKey]
  );

  const handleAddSticky = useCallback(
    (x: number, y: number): string => {
      const item = createStickyNote(scopeKey, x, y, undefined, undefined, stickyNotes);
      persistStickyNotes((prev) => [...prev, item]);
      setPaneMenu(null);
      return item.id;
    },
    [persistStickyNotes, scopeKey, stickyNotes]
  );

  const handleAddGroupBox = useCallback(
    (x: number, y: number) => {
      const item = createGroupingBox(scopeKey, x, y);
      persistGroupBoxes((prev) => [...prev, item]);
      setPaneMenu(null);
    },
    [persistGroupBoxes, scopeKey]
  );

  const handleSelectSpawnOption = useCallback(
    (
      origin: HandleDragOrigin,
      option: CompatibleSpawnOption,
      flowX: number,
      flowY: number
    ) => {
      if (option.actionType === 'split_workflow_aspect') {
        const capNode = capNodes.find((n) => n.id === origin.nodeId);
        const parsed = parseCapabilityHandle(origin.handleId);
        if (!capNode || !parsed) return;
        const cap =
          capabilitiesBySlug.get(capNode.capabilitySlug) ||
          capabilities.find((c) => c.id === capNode.capabilityId);
        if (!cap) return;
        const candidates = buildCandidatesForAspect(cap, parsed.aspectKind);
        if (candidates.length === 0) return;

        setSelectedCandidateIds(candidates.length === 1 ? [candidates[0].id] : []);
        setSplitDialog({
          sourceNodeId: capNode.id,
          sourceHandleId: origin.handleId!,
          capability: cap,
          aspectKind: parsed.aspectKind,
          direction: parsed.direction,
          screenX: handleSpawnMenu?.kind === 'handle_spawn' ? handleSpawnMenu.clientX : 420,
          screenY: handleSpawnMenu?.kind === 'handle_spawn' ? handleSpawnMenu.clientY : 300,
          flowX,
          flowY,
          candidates,
        });
        return;
      }

      if (option.actionType === 'spawn_workflow_capability') {
        setPendingCapConnect({ origin, option, flowX, flowY });
        setAddCapOpen(true);
        return;
      }

      let spawnedId = '';
      if (option.actionType === 'spawn_branching' && option.branchKind) {
        spawnedId = handleAddBranching(
          option.branchKind,
          flowX - BRANCHING_NODE_SIZE.width * 0.5,
          flowY - BRANCHING_NODE_SIZE.height * 0.5
        );
      } else if (option.actionType === 'spawn_sticky') {
        spawnedId = handleAddSticky(flowX - 110, flowY - 82);
      }

      if (!spawnedId) return;
      const edgeParams = buildSpawnEdgeParams(origin, spawnedId, option);
      const edge = createCustomEdge(
        scopeKey,
        edgeParams.source,
        edgeParams.target,
        edgeParams.sourceHandle,
        edgeParams.targetHandle,
        edgeParams.label
      );
      if (edge) {
        persistCustomEdges((prev) => appendUniqueCustomEdge(prev, edge));
      }
    },
    [
      capNodes,
      capabilities,
      capabilitiesBySlug,
      handleAddBranching,
      handleAddSticky,
      handleSpawnMenu,
      persistCustomEdges,
      scopeKey,
    ]
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      persistCapNodes((prev) => prev.filter((n) => n.id !== nodeId));
      persistAspectNodes((prev) => prev.filter((n) => n.id !== nodeId));
      persistBranchingNodes((prev) => prev.filter((b) => b.id !== nodeId));
      persistStickyNotes((prev) => prev.filter((s) => s.id !== nodeId));
      persistGroupBoxes((prev) => prev.filter((g) => g.id !== nodeId));
      persistCustomEdges((prev) =>
        prev.filter((e) => e.source !== nodeId && e.target !== nodeId)
      );
      setSavedPositions((prev) => {
        const scopeMap = prev[scopeKey];
        if (!scopeMap || !(nodeId in scopeMap)) return prev;
        const nextScope = { ...scopeMap };
        delete nextScope[nodeId];
        const next = { ...prev, [scopeKey]: nextScope };
        saveSavedNodePositions(next);
        return next;
      });
      setSelectedNodeId((prev) => (prev === nodeId ? null : prev));
    },
    [
      persistAspectNodes,
      persistBranchingNodes,
      persistCapNodes,
      persistCustomEdges,
      persistGroupBoxes,
      persistStickyNotes,
      scopeKey,
    ]
  );

  const handleNodesDelete = useCallback(
    (deleted: Node[]) => {
      for (const n of deleted) {
        handleDeleteNode(n.id);
      }
    },
    [handleDeleteNode]
  );

  const handleEdgesDelete = useCallback(
    (deleted: Edge[]) => {
      if (deleted.length === 0) return;
      const deletedIds = new Set(deleted.map((e) => e.id));
      persistCustomEdges((prev) => prev.filter((e) => !deletedIds.has(e.id)));
      setSelectedEdgeId((prev) => (prev && deletedIds.has(prev) ? null : prev));
    },
    [persistCustomEdges]
  );

  const filteredCapChoices = useMemo(() => {
    const q = capSearch.trim().toLowerCase();
    if (!q) return capabilities;
    return capabilities.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
    );
  }, [capabilities, capSearch]);

  const selectedCapNode = capNodes.find((n) => n.id === selectedNodeId) || null;
  const selectedAspectNode = aspectNodes.find((n) => n.id === selectedNodeId) || null;
  const selectedBranchNode = branchingNodes.find((b) => b.id === selectedNodeId) || null;
  const selectedEdge = customEdges.find((e) => e.id === selectedEdgeId) || null;

  return (
    <div className="flex flex-col h-[calc(100vh-7.5rem)] border border-[#382821] bg-[#160F0D] rounded-sm overflow-hidden relative">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-[#382821] bg-[#1A110E] z-20">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono bg-[#241814] hover:bg-[#33221C] border border-[#4A362D] text-[#F2EBE1] rounded-xs cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Workflows
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-bold text-[#F7F3EC] truncate">
                {workflow.name}
              </h2>
              <select
                aria-label="Workflow status"
                value={workflow.status}
                onChange={(e) =>
                  onUpdateWorkflow({
                    ...workflow,
                    status: e.target.value as WorkflowDefinition['status'],
                    updatedAt: new Date().toISOString(),
                  })
                }
                className="bg-[#140D0B] border border-[#4A362D] text-[10px] font-mono uppercase text-[#DF6B3B] px-1.5 py-0.5 rounded-xs cursor-pointer"
              >
                <option value="draft">draft</option>
                <option value="active">active</option>
                <option value="archived">archived</option>
              </select>
            </div>
            <p className="text-[11px] font-mono text-[#9C8A7C] truncate">
              Right-click canvas to add Capabilities or Branching Logic · Drag any handle onto empty
              canvas to split into specific endpoints, scripts, MCP tools, repos, or skills
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setPendingCapConnect(null);
                setAddCapOpen((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] rounded-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Capability
            </button>

            {addCapOpen && (
              <div className="absolute right-0 mt-1.5 w-80 bg-[#1B120F] border border-[#594238] shadow-2xl rounded-sm p-2.5 z-50 space-y-2">
                {pendingCapConnect && (
                  <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-xs bg-[#261611] border border-[#DF6B3B]/60 text-[10px] font-mono text-[#F7F3EC]">
                    <span>Pick capability to connect to dropped wire</span>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingCapConnect(null);
                        setAddCapOpen(false);
                      }}
                      className="text-[#A89688] hover:text-[#F7F3EC] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#8C7263] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={capSearch}
                    onChange={(e) => setCapSearch(e.target.value)}
                    placeholder="Filter capabilities..."
                    className="w-full bg-[#120C0A] border border-[#433129] text-xs text-[#F2EBE1] pl-8 pr-2 py-1.5 rounded-xs focus:outline-none focus:border-[#DF6B3B]"
                  />
                </div>
                <div className="max-h-60 overflow-y-auto space-y-1">
                  {filteredCapChoices.map((cap) => (
                    <button
                      key={cap.id}
                      type="button"
                      onClick={() =>
                        handleAddCapabilityNode(
                          cap,
                          pendingCapConnect
                            ? pendingCapConnect.flowX - CAPABILITY_WORKFLOW_NODE_SIZE.width * 0.5
                            : 160 + (capNodes.length % 4) * 360,
                          pendingCapConnect
                            ? pendingCapConnect.flowY - CAPABILITY_WORKFLOW_NODE_SIZE.height * 0.5
                            : 120 + Math.floor(capNodes.length / 4) * 240
                        )
                      }
                      className="w-full text-left px-2.5 py-1.5 rounded-xs hover:bg-[#2A1C17] border border-transparent hover:border-[#4A362D] space-y-0.5 cursor-pointer"
                    >
                      <div className="text-xs font-medium text-[#F7F3EC] truncate">{cap.name}</div>
                      <div className="text-[10px] font-mono text-[#A89688] truncate">
                        {cap.slug} · {cap.skills.length}sk / {cap.scripts.length}sc /{' '}
                        {cap.endpoints.length}api / {cap.mcpServers.length}mcp
                      </div>
                    </button>
                  ))}
                  {filteredCapChoices.length === 0 && (
                    <div className="text-xs font-mono text-[#7C695D] p-2 text-center">
                      No matching capabilities
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <IconButton
            label="Add Multi-In Selector"
            onClick={() => handleAddBranching('multi_in_single_out', 220, 220)}
          >
            <GitMerge className="w-4 h-4 text-[#06B6D4]" />
          </IconButton>
          <IconButton
            label="Add Branch Router"
            onClick={() => handleAddBranching('single_in_multi_out', 260, 260)}
          >
            <GitBranch className="w-4 h-4 text-[#F43F5E]" />
          </IconButton>
          <IconButton
            label="Add Fan-Out Fork"
            onClick={() => handleAddBranching('fan_out', 300, 300)}
          >
            <Split className="w-4 h-4 text-[#84CC16]" />
          </IconButton>
          <IconButton label="Add Sticky Note" onClick={() => handleAddSticky(240, 140)}>
            <StickyNote className="w-4 h-4 text-[#FEF08A]" />
          </IconButton>
          <IconButton
            label="Node Colors"
            active={appearanceOpen}
            onClick={() => setAppearanceOpen((v) => !v)}
          >
            <Palette className="w-4 h-4" />
          </IconButton>
          <button
            type="button"
            onClick={() => fitView({ padding: 0.2 })}
            className="px-2.5 py-1.5 text-xs font-mono bg-[#241814] hover:bg-[#33221C] border border-[#4A362D] text-[#DFE4D8] rounded-xs cursor-pointer"
          >
            Fit
          </button>
        </div>
      </div>

      <GraphAppearancePopover
        open={appearanceOpen}
        onClose={() => setAppearanceOpen(false)}
        nodeTypes={WORKFLOW_APPEARANCE_TYPES}
        colorPrefs={colorPrefs}
        showDeadlineLegend={false}
        onChangeTypeColor={(nodeType, color) => {
          const next = {
            ...colorPrefs,
            byType: { ...colorPrefs.byType, [nodeType]: color },
          };
          setColorPrefs(next);
          saveNodeColorPreferences(next);
        }}
        onResetColors={() => {
          const next = {
            byType: { ...DEFAULT_NODE_BODY_COLORS },
            byNodeId: {},
          };
          setColorPrefs(next);
          saveNodeColorPreferences(next);
        }}
      />

      {/* Canvas + Inspector */}
      <div className="flex-1 flex min-h-0 relative">
        <div className="flex-1 h-full relative">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={WORKFLOW_NODE_TYPES}
            connectionMode={ConnectionMode.Loose}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodesDelete={handleNodesDelete}
            onEdgesDelete={handleEdgesDelete}
            deleteKeyCode={['Backspace', 'Delete']}
            onConnect={handleConnect}
            onConnectStart={handleConnectStart}
            onConnectEnd={handleConnectEnd}
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            onNodeClick={(_, node) => {
              setSelectedNodeId(node.id);
              setSelectedEdgeId(null);
              setPaneMenu(null);
              setHandleSpawnMenu(null);
              setSplitDialog(null);
            }}
            onEdgeClick={(_, edge) => {
              setSelectedEdgeId(edge.id);
              setSelectedNodeId(null);
              setPaneMenu(null);
              setHandleSpawnMenu(null);
              setSplitDialog(null);
            }}
            onPaneClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
              setPaneMenu(null);
              setHandleSpawnMenu(null);
              setSplitDialog(null);
              setAddCapOpen(false);
              setPendingCapConnect(null);
            }}
            onPaneContextMenu={(e) => {
              e.preventDefault();
              const flowPos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
              setSplitDialog(null);
              setHandleSpawnMenu(null);
              setPaneMenu({
                screenX: e.clientX,
                screenY: e.clientY,
                flowX: Math.round(flowPos.x),
                flowY: Math.round(flowPos.y),
              });
            }}
            fitView
            className="bg-[#120C0A]"
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={20}
              size={1}
              color="#382821"
            />
            <Controls className="!bg-[#1B120F] !border-[#4A362D] !text-[#F2EBE1]" />
            <MiniMap
              className="!bg-[#1B120F] !border-[#4A362D]"
              nodeColor="#DF6B3B"
              maskColor="rgba(18, 12, 10, 0.72)"
            />
          </ReactFlow>

          {/* Right-Click Pane Context Menu */}
          {paneMenu && (
            <div
              role="menu"
              style={{
                left: Math.min(paneMenu.screenX, window.innerWidth - 310),
                top: Math.min(paneMenu.screenY, window.innerHeight - 380),
              }}
              className="fixed z-50 w-72 bg-[#1B120F] border border-[#594238] shadow-2xl rounded-sm p-2.5 space-y-2 text-[#F7F3EC]"
            >
              <div className="flex items-center justify-between border-b border-[#382821] pb-1.5">
                <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#DF6B3B]">
                  Add to Workflow
                </span>
                <button
                  type="button"
                  onClick={() => setPaneMenu(null)}
                  className="p-0.5 text-[#A89688] hover:text-[#F7F3EC] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="space-y-1">
                <div className="font-mono text-[10px] uppercase text-[#9C8A7C]">
                  Add Capability
                </div>
                <input
                  type="text"
                  value={capSearch}
                  onChange={(e) => setCapSearch(e.target.value)}
                  placeholder="Search capability..."
                  className="w-full bg-[#120C0A] border border-[#433129] text-xs text-[#F2EBE1] px-2 py-1 rounded-xs focus:outline-none focus:border-[#DF6B3B]"
                />
                <div className="max-h-36 overflow-y-auto space-y-0.5">
                  {filteredCapChoices.map((cap) => (
                    <button
                      key={cap.id}
                      type="button"
                      onClick={() =>
                        handleAddCapabilityNode(cap, paneMenu.flowX, paneMenu.flowY)
                      }
                      className="w-full text-left px-2 py-1 text-xs rounded-xs hover:bg-[#2A1C17] flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="truncate">{cap.name}</span>
                      <span className="font-mono text-[9px] text-[#A89688] shrink-0">
                        {cap.slug}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-1.5 border-t border-[#382821] space-y-1">
                <div className="font-mono text-[10px] uppercase text-[#9C8A7C]">
                  Branching Logic
                </div>
                <div className="grid grid-cols-1 gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      handleAddBranching('multi_in_single_out', paneMenu.flowX, paneMenu.flowY)
                    }
                    className="w-full text-left px-2 py-1 text-xs rounded-xs hover:bg-[#2A1C17] inline-flex items-center gap-2 cursor-pointer"
                  >
                    <GitMerge className="w-3.5 h-3.5 text-[#06B6D4]" />
                    Multi-In Selector (Funnel)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleAddBranching('single_in_multi_out', paneMenu.flowX, paneMenu.flowY)
                    }
                    className="w-full text-left px-2 py-1 text-xs rounded-xs hover:bg-[#2A1C17] inline-flex items-center gap-2 cursor-pointer"
                  >
                    <GitBranch className="w-3.5 h-3.5 text-[#F43F5E]" />
                    Single-In Router (Prism)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleAddBranching('fan_out', paneMenu.flowX, paneMenu.flowY)
                    }
                    className="w-full text-left px-2 py-1 text-xs rounded-xs hover:bg-[#2A1C17] inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Split className="w-3.5 h-3.5 text-[#84CC16]" />
                    Fan-Out Fork (Parallel)
                  </button>
                </div>
              </div>

              <div className="pt-1.5 border-t border-[#382821] flex gap-1">
                <button
                  type="button"
                  onClick={() => handleAddSticky(paneMenu.flowX, paneMenu.flowY)}
                  className="flex-1 px-2 py-1 text-xs rounded-xs bg-[#241814] hover:bg-[#33221C] border border-[#433129] cursor-pointer"
                >
                  + Sticky Note
                </button>
                <button
                  type="button"
                  onClick={() => handleAddGroupBox(paneMenu.flowX, paneMenu.flowY)}
                  className="flex-1 px-2 py-1 text-xs rounded-xs bg-[#241814] hover:bg-[#33221C] border border-[#433129] cursor-pointer"
                >
                  + Group Box
                </button>
              </div>
            </div>
          )}

          <GraphContextMenu
            menu={handleSpawnMenu}
            domainAddLabel="Add Capability"
            onClose={() => setHandleSpawnMenu(null)}
            onAddDomainNode={() => {}}
            onAddBranchingNode={(kind, fx, fy) => handleAddBranching(kind, fx, fy)}
            onAddStickyNote={(fx, fy) => handleAddSticky(fx, fy)}
            onAddGroupingBox={(fx, fy) => handleAddGroupBox(fx, fy)}
            onSelectSpawnOption={handleSelectSpawnOption}
          />

          {/* Wire-Drop Aspect Selection Dialogue */}
          {splitDialog && (
            <div
              role="dialog"
              aria-label={`Select ${splitDialog.aspectKind} items`}
              style={{
                left: Math.min(splitDialog.screenX, window.innerWidth - 350),
                top: Math.min(splitDialog.screenY, window.innerHeight - 360),
              }}
              className="fixed z-50 w-80 bg-[#1B120F] border border-[#DF6B3B] shadow-2xl rounded-sm p-3 space-y-2.5 text-[#F7F3EC]"
            >
              <div className="flex items-center justify-between gap-2 border-b border-[#382821] pb-2">
                <div className="min-w-0">
                  <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#DF6B3B]">
                    Select {splitDialog.aspectKind} ({splitDialog.direction})
                  </div>
                  <div className="text-xs font-semibold truncate">
                    {splitDialog.capability.name}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSplitDialog(null)}
                  className="p-1 text-[#A89688] hover:text-[#F7F3EC] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="text-[11px] text-[#B9AA9D]">
                {splitDialog.aspectKind === 'skills'
                  ? 'Select one or more skills to display and reference:'
                  : 'Select one or more items to spawn a connected sub-node:'}
              </div>

              <div className="max-h-52 overflow-y-auto space-y-1">
                {splitDialog.candidates.map((cand) => {
                  const checked = selectedCandidateIds.includes(cand.id);
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => {
                        setSelectedCandidateIds((prev) =>
                          prev.includes(cand.id)
                            ? prev.filter((id) => id !== cand.id)
                            : [...prev, cand.id]
                        );
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded-xs border transition-colors flex items-start gap-2 cursor-pointer ${
                        checked
                          ? 'bg-[#291711] border-[#DF6B3B]'
                          : 'bg-[#140D0B] border-[#382821] hover:border-[#594238]'
                      }`}
                    >
                      <span
                        className={`mt-0.5 w-3.5 h-3.5 rounded-xs border flex items-center justify-center shrink-0 ${
                          checked
                            ? 'bg-[#DF6B3B] border-[#DF6B3B] text-[#140D0B]'
                            : 'border-[#6D5549]'
                        }`}
                      >
                        {checked && <Check className="w-2.5 h-2.5" />}
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="text-xs font-medium text-[#F7F3EC] truncate">
                          {cand.label}
                        </div>
                        {cand.detail && (
                          <div className="font-mono text-[10px] text-[#A89688] truncate">
                            {cand.detail}
                          </div>
                        )}
                        {(cand.inputs.length > 0 || cand.outputs.length > 0) && (
                          <div className="font-mono text-[9px] text-[#93C5FD] truncate">
                            {cand.inputs.length > 0 ? `in: ${cand.inputs.join(', ')}` : ''}{' '}
                            {cand.outputs.length > 0 ? `out: ${cand.outputs.join(', ')}` : ''}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#382821]">
                <button
                  type="button"
                  onClick={() => setSplitDialog(null)}
                  className="px-2.5 py-1 text-xs font-mono text-[#B9AA9D] hover:text-[#F7F3EC] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={selectedCandidateIds.length === 0}
                  onClick={() => spawnAspectFromDialog(selectedCandidateIds)}
                  className="px-3 py-1 text-xs font-mono bg-[#C83214] hover:bg-[#E04819] disabled:opacity-40 text-[#F7F3EC] rounded-xs cursor-pointer"
                >
                  Add Node ({selectedCandidateIds.length})
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right Inspector Panel */}
        {(selectedCapNode || selectedAspectNode || selectedBranchNode || selectedEdge) && (
          <aside className="w-80 border-l border-[#382821] bg-[#1A110E] p-4 overflow-y-auto space-y-4">
            {selectedCapNode && (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-[#382821] pb-2">
                  <div className="inline-flex items-center gap-1.5 font-mono text-xs font-bold uppercase text-[#DF6B3B]">
                    <Cpu className="w-3.5 h-3.5" />
                    Capability Node
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteNode(selectedCapNode.id)}
                    className="p-1 text-[#A89688] hover:text-[#F87171] cursor-pointer"
                    title="Remove node"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="space-y-1">
                  <div className="font-display text-sm font-bold text-[#F7F3EC]">
                    {selectedCapNode.label}
                  </div>
                  <div className="font-mono text-[11px] text-[#A89688]">
                    {selectedCapNode.capabilitySlug}
                  </div>
                </div>
                {(() => {
                  const cap = capabilitiesBySlug.get(selectedCapNode.capabilitySlug);
                  if (!cap) return null;
                  return (
                    <div className="space-y-2 text-xs text-[#CBBFB2]">
                      {cap.description && <p>{cap.description}</p>}
                      <div className="font-mono text-[11px] space-y-1 pt-2 border-t border-[#382821]">
                        <div className="flex items-center gap-1.5 text-[#C084FC]">
                          <BookOpen className="w-3 h-3" /> Skills: {cap.skills.length}
                        </div>
                        <div className="flex items-center gap-1.5 text-[#38BDF8]">
                          <Terminal className="w-3 h-3" /> Scripts: {cap.scripts.length}
                        </div>
                        <div className="flex items-center gap-1.5 text-[#F59E0B]">
                          <FolderGit2 className="w-3 h-3" /> Repos: {cap.repos.length}
                        </div>
                        <div className="flex items-center gap-1.5 text-[#DF6B3B]">
                          <Globe className="w-3 h-3" /> API Endpoints: {cap.endpoints.length}
                        </div>
                        <div className="flex items-center gap-1.5 text-[#10B981]">
                          <Server className="w-3 h-3" /> MCP Servers: {cap.mcpServers.length}
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </>
            )}

            {selectedAspectNode && (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-[#382821] pb-2">
                  <div className="font-mono text-xs font-bold uppercase text-[#DF6B3B]">
                    {selectedAspectNode.aspectKind} · {selectedAspectNode.direction}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteNode(selectedAspectNode.id)}
                    className="p-1 text-[#A89688] hover:text-[#F87171] cursor-pointer"
                    title="Remove node"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="space-y-1">
                  <div className="font-display text-sm font-bold text-[#F7F3EC]">
                    {selectedAspectNode.title}
                  </div>
                  <div className="font-mono text-[11px] text-[#A89688]">
                    {selectedAspectNode.capabilitySlug}
                  </div>
                </div>
                {selectedAspectNode.inputs.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-mono text-[10px] uppercase text-[#9C8A7C]">Inputs</div>
                    <div className="flex flex-wrap gap-1">
                      {selectedAspectNode.inputs.map((inp) => (
                        <span
                          key={inp}
                          className="font-mono text-[10px] px-1.5 py-0.5 bg-[#120C0A] border border-[#382821] text-[#93C5FD] rounded-xs"
                        >
                          {inp}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {selectedAspectNode.outputs.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-mono text-[10px] uppercase text-[#9C8A7C]">Outputs</div>
                    <div className="flex flex-wrap gap-1">
                      {selectedAspectNode.outputs.map((out) => (
                        <span
                          key={out}
                          className="font-mono text-[10px] px-1.5 py-0.5 bg-[#120C0A] border border-[#382821] text-[#6EE7B7] rounded-xs"
                        >
                          {out}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                <div className="space-y-2 pt-2 border-t border-[#382821]">
                  {selectedAspectNode.selectedItems.map((item) => (
                    <div
                      key={item.id}
                      className="bg-[#120C0A] border border-[#382821] p-2 rounded-xs space-y-1"
                    >
                      <div className="text-xs font-semibold text-[#F7F3EC]">{item.label}</div>
                      {item.detail && (
                        <div className="font-mono text-[10px] text-[#A89688] break-all">
                          {item.detail}
                        </div>
                      )}
                      {item.text && (
                        <pre className="whitespace-pre-wrap font-mono text-[10px] text-[#CBBFB2] max-h-60 overflow-y-auto pt-1">
                          {item.text}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}

            {selectedBranchNode && (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-[#382821] pb-2">
                  <div className="font-mono text-xs font-bold uppercase text-[#DF6B3B]">
                    Branching Node
                  </div>
                  <button
                    type="button"
                    title="Remove node"
                    aria-label="Remove node"
                    onClick={() => handleDeleteNode(selectedBranchNode.id)}
                    className="p-1 text-[#A89688] hover:text-[#F87171] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="space-y-2.5 text-xs">
                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Title</span>
                    <input
                      type="text"
                      value={selectedBranchNode.title}
                      onChange={(e) =>
                        persistBranchingNodes((prev) =>
                          prev.map((b) =>
                            b.id === selectedBranchNode.id ? { ...b, title: e.target.value } : b
                          )
                        )
                      }
                      className="w-full bg-[#120C0A] border border-[#433129] px-2 py-1 rounded-xs text-[#F7F3EC]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Rule</span>
                    <input
                      type="text"
                      value={selectedBranchNode.rule}
                      onChange={(e) =>
                        persistBranchingNodes((prev) =>
                          prev.map((b) =>
                            b.id === selectedBranchNode.id ? { ...b, rule: e.target.value } : b
                          )
                        )
                      }
                      className="w-full bg-[#120C0A] border border-[#433129] px-2 py-1 rounded-xs text-[#F7F3EC]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">
                      Ports (2–4)
                    </span>
                    <input
                      type="number"
                      min={2}
                      max={4}
                      value={selectedBranchNode.portCount}
                      onChange={(e) => {
                        const count = Math.min(4, Math.max(2, Number(e.target.value) || 2));
                        persistBranchingNodes((prev) =>
                          prev.map((b) =>
                            b.id === selectedBranchNode.id
                              ? {
                                  ...b,
                                  portCount: count,
                                  portLabels: defaultPortLabelsForBranching(b.kind, count),
                                }
                              : b
                          )
                        );
                      }}
                      className="w-full bg-[#120C0A] border border-[#433129] px-2 py-1 rounded-xs text-[#F7F3EC]"
                    />
                  </label>
                </div>
              </>
            )}

            {selectedEdge && (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-[#382821] pb-2">
                  <div className="font-mono text-xs font-bold uppercase text-[#DF6B3B]">
                    Workflow Edge
                  </div>
                  <button
                    type="button"
                    title="Remove edge"
                    aria-label="Remove edge"
                    onClick={() => {
                      persistCustomEdges((prev) => prev.filter((e) => e.id !== selectedEdge.id));
                      setSelectedEdgeId(null);
                    }}
                    className="p-1 text-[#A89688] hover:text-[#F87171] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <label className="block space-y-1 text-xs">
                  <span className="font-mono text-[10px] uppercase text-[#9C8A7C]">Edge Label</span>
                  <input
                    type="text"
                    value={selectedEdge.label || ''}
                    onChange={(e) =>
                      persistCustomEdges((prev) =>
                        prev.map((ce) =>
                          ce.id === selectedEdge.id ? { ...ce, label: e.target.value } : ce
                        )
                      )
                    }
                    className="w-full bg-[#120C0A] border border-[#433129] px-2 py-1 rounded-xs text-[#F7F3EC]"
                  />
                </label>
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

export function WorkflowsView({ refreshTick = 0, onLoadingChange }: WorkflowsViewProps) {
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>(() => loadWorkflows());
  const [capabilities, setCapabilities] = useState<CapabilityRecord[]>([]);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [creating, setCreating] = useState(false);

  const fetchCapabilitiesAndState = useCallback(
    async (signal?: AbortSignal) => {
      onLoadingChange?.(true);
      try {
        const [capRes] = await Promise.all([
          fetch('/api/substrate/capabilities', { signal }),
          pullVisualStateFromServer(),
        ]);
        if (capRes.ok) {
          const payload = (await capRes.json()) as Partial<CapabilitiesSubstrateResponse>;
          setCapabilities(Array.isArray(payload.capabilities) ? payload.capabilities : []);
        }
        setWorkflows(loadWorkflows());
      } catch {
        // ignore abort/network error
      } finally {
        if (!signal?.aborted) {
          onLoadingChange?.(false);
        }
      }
    },
    [onLoadingChange]
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchCapabilitiesAndState(controller.signal);
    return () => controller.abort();
  }, [fetchCapabilitiesAndState, refreshTick]);

  const activeWorkflow = useMemo(
    () => workflows.find((w) => w.id === activeWorkflowId) || null,
    [activeWorkflowId, workflows]
  );

  const capNodesAll = loadWorkflowCapabilityNodes();
  const customEdgesAll = loadCustomEdges();

  const handleCreateWorkflow = (e: React.FormEvent) => {
    e.preventDefault();
    const created = createWorkflowDefinition(
      newName,
      newDescription || 'Chain capabilities across MCP servers, APIs, scripts, repos, and skills.'
    );
    const next = [...workflows, created];
    setWorkflows(next);
    saveWorkflows(next);
    setNewName('');
    setNewDescription('');
    setCreating(false);
    setActiveWorkflowId(created.id);
  };

  const handleDeleteWorkflow = (id: string, event: React.MouseEvent) => {
    event.stopPropagation();
    const next = workflows.filter((w) => w.id !== id);
    setWorkflows(next);
    saveWorkflows(next);
    saveWorkflowCapabilityNodes(loadWorkflowCapabilityNodes().filter((n) => n.workflowId !== id));
    saveWorkflowAspectNodes(loadWorkflowAspectNodes().filter((n) => n.workflowId !== id));
    const scopeKey = `workflow:${id}`;
    saveCustomEdges(loadCustomEdges().filter((e) => e.scopeKey !== scopeKey));
    saveBranchingNodes(loadBranchingNodes().filter((b) => b.scopeKey !== scopeKey));
    saveStickyNotes(loadStickyNotes().filter((s) => s.scopeKey !== scopeKey));
    saveGroupingBoxes(loadGroupingBoxes().filter((g) => g.scopeKey !== scopeKey));
    if (activeWorkflowId === id) setActiveWorkflowId(null);
  };

  if (activeWorkflow) {
    return (
      <ReactFlowProvider>
        <WorkflowCanvas
          workflow={activeWorkflow}
          capabilities={capabilities}
          onBack={() => setActiveWorkflowId(null)}
          onUpdateWorkflow={(updated) => {
            const next = workflows.map((w) => (w.id === updated.id ? updated : w));
            setWorkflows(next);
            saveWorkflows(next);
          }}
        />
      </ReactFlowProvider>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#382821] pb-5">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-[#F7F3EC]">
            Capability Workflows
          </h2>
          <p className="text-sm text-[#B9AA9D] mt-1">
            Drag tiles to reorder workflows, or open any workflow to chain capabilities, scripts,
            APIs, MCP servers, repos, skills, and branching logic.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setCreating((v) => !v)}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-mono uppercase tracking-wider bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] rounded-sm cursor-pointer self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          New Workflow
        </button>
      </div>

      {creating && (
        <form
          onSubmit={handleCreateWorkflow}
          className="bg-[#1B120F] border border-[#DF6B3B] p-4 rounded-sm space-y-3 max-w-xl"
        >
          <div className="font-mono text-xs font-bold uppercase tracking-wider text-[#DF6B3B]">
            Create Workflow
          </div>
          <input
            type="text"
            required
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Workflow name (e.g. PR Release Pipeline)"
            className="w-full bg-[#120C0A] border border-[#433129] text-sm text-[#F2EBE1] px-3 py-2 rounded-xs focus:outline-none focus:border-[#DF6B3B]"
          />
          <input
            type="text"
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
            placeholder="Short description (optional)"
            className="w-full bg-[#120C0A] border border-[#433129] text-xs text-[#F2EBE1] px-3 py-2 rounded-xs focus:outline-none focus:border-[#DF6B3B]"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="px-3 py-1.5 text-xs font-mono text-[#B9AA9D] hover:text-[#F7F3EC] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-3.5 py-1.5 text-xs font-mono bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] rounded-xs cursor-pointer"
            >
              Create &amp; Open
            </button>
          </div>
        </form>
      )}

      {workflows.length === 0 ? (
        <div className="border border-[#3B2A23] bg-[#1B120F] p-12 text-center space-y-3 rounded-sm">
          <Workflow className="w-8 h-8 text-[#DF6B3B] mx-auto" />
          <div className="font-display text-base font-semibold text-[#F7F3EC]">
            No Workflows Yet
          </div>
          <p className="text-xs text-[#B9AA9D] max-w-md mx-auto">
            Create your first workflow to chain capabilities together using their MCP, API, script,
            repository, and skill nodes.
          </p>
        </div>
      ) : (
        <div className="border border-[#382821] bg-[#160F0D] rounded-sm">
          <DndTileGrid
            items={workflows}
            ariaLabel="Workflow tiles"
            onReorder={(reorderedIds) => {
              const byId = new Map(workflows.map((w) => [w.id, w]));
              const next = reorderedIds
                .map((id) => byId.get(id))
                .filter((w): w is WorkflowDefinition => Boolean(w));
              setWorkflows(next);
              saveWorkflows(next);
            }}
            renderTile={(wf) => {
              const nodeCount = capNodesAll.filter((n) => n.workflowId === wf.id).length;
              const edgeCount = customEdgesAll.filter(
                (e) => e.scopeKey === `workflow:${wf.id}`
              ).length;
              return (
                <SortableTile
                  key={wf.id}
                  id={wf.id}
                  className="bg-[#211613] border-[#433129] hover:border-[#DF6B3B]"
                  ariaLabel={`Open workflow ${wf.name}`}
                  onClick={() => setActiveWorkflowId(wf.id)}
                  header={
                    <>
                      <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[#DF6B3B] truncate">
                        <Workflow className="w-3 h-3 shrink-0" />
                        <span>{wf.status}</span>
                      </span>
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={`Delete workflow ${wf.name}`}
                        onClick={(e) => handleDeleteWorkflow(wf.id, e)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            handleDeleteWorkflow(wf.id, e as unknown as React.MouseEvent);
                          }
                        }}
                        className="p-0.5 text-[#8C7263] hover:text-[#F87171] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </span>
                    </>
                  }
                  body={
                    <div className="space-y-0.5">
                      <div className="font-display text-sm font-semibold text-[#F7F3EC] truncate">
                        {wf.name}
                      </div>
                      <div className="text-[11px] text-[#A89688] truncate">{wf.description}</div>
                    </div>
                  }
                  footer={
                    <span className="font-mono text-[10px] text-[#9C8A7C]">
                      {nodeCount} cap · {edgeCount} edges
                    </span>
                  }
                />
              );
            }}
          />
        </div>
      )}
    </div>
  );
}
