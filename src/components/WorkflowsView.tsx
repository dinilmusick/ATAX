import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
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
  ArrowUpRight,
  BookOpen,
  Box,
  Brain,
  Flame,
  Check,
  ChevronRight,
  Cpu,
  FolderGit2,
  GitBranch,
  GitMerge,
  HardDrive,
  Globe,
  Plus,
  Search,
  Server,
  Split,
  StickyNote,
  Terminal,
  Trash2,
  GitFork,
  Layers,
  Workflow,
  X,
} from 'lucide-react';
import { TemporaryWorkflowsSection } from './TemporaryWorkflowsSection';
import { StatusLed } from './StatusLed';
import type {
  BranchingNodeItem,
  BranchingNodeKind,
  CapabilitiesSubstrateResponse,
  CapabilityRecord,
  CustomEdgeItem,
  GroupingBoxItem,
  NodeColorPreferences,
  NodeIconPreferences,
  NodeTypeKey,
  SavedNodePositionsMap,
  StickyNoteItem,
  WorkflowAspectKind,
  WorkflowAspectNodeItem,
  WorkflowAspectSelectedItem,
  WorkflowCapabilityNodeItem,
  WorkflowDefinition,
  WorkflowSubWorkflowNodeItem,
} from '../types/substrate';
import {
  BRANCHING_NODE_SIZE,
  FanOutNode,
  MultiInSingleOutNode,
  SingleInMultiOutNode,
} from './BranchingLogicNodes';
import { GroupBoxNode, StickyNoteNode } from './GraphAnnotationNodes';
import { GraphContextMenu, type ContextMenuState } from './GraphContextMenu';
import { ConstellationTile, ConstellationTileGrid } from './ConstellationTileGrid';
import { IconButton } from './IconButton';
import { Button } from './ui/Button';
import { SelectInput, Surface, TextInput } from './ui/Surface';
import {
  CAPABILITY_ASPECT_NODE_SIZE,
  CAPABILITY_WORKFLOW_NODE_SIZE,
  SUB_WORKFLOW_NODE_SIZE,
  CapabilityAspectNode,
  CapabilityWorkflowNode,
  SubWorkflowCallNode,
  BrainContextWorkflowNode,
  FernaFurnaceWorkflowNode,
  HydraDriveWorkflowNode,
  RemoteWorkflowNode,
  StorageVolumeWorkflowNode,
  TerraBurrowWorkflowNode,
  type BrainContextWorkflowNodeData,
  type FernaFurnaceWorkflowNodeData,
  type HydraDriveWorkflowNodeData,
  type RemoteWorkflowNodeData,
  type TerraBurrowWorkflowNodeData,
} from './WorkflowNodes';
import { useGraphInteraction } from '../hooks/useGraphInteraction';
import {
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
  loadNodeIconPreferences,
  loadSavedNodePositions,
  loadStickyNotes,
  loadWorkflowAspectNodes,
  loadWorkflowCapabilityNodes,
  loadWorkflowSubWorkflowNodes,
  loadWorkflows,
  pullVisualStateFromServer,
  saveBranchingNodes,
  saveCustomEdges,
  saveGroupingBoxes,
  saveNodeIconPreferences,
  saveSavedNodePositions,
  saveStickyNotes,
  saveWorkflowAspectNodes,
  saveWorkflowCapabilityNodes,
  saveWorkflowSubWorkflowNodes,
  saveWorkflows,
  syncVisualStateToServer,
} from '../utils/graphAnnotations';
import { SpriteIconPicker } from './SpriteIconPicker';
import { resolveNodeSpriteIconId } from '../utils/spriteIcons';
import {
  computeOriginViewport,
  loadSavedViewports,
  resolveInitialViewportAction,
  saveSavedViewport,
  shouldIgnoreViewportShortcut,
} from '../utils/graphViewport';
import {
  cascadeDeleteWorkflowSubNodes,
  deriveSubWorkflowPorts,
  getCallableWorkflowOptions,
} from '../utils/workflowComposition';
import {
  buildSpawnEdgeParams,
  getCompatibleSpawnOptions,
  parseWorkflowAspectHandle,
  type CompatibleSpawnOption,
  type HandleDragOrigin,
} from '../utils/graphSpawn';
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../utils/nodeTypography';
import { DeletableEdge } from './DeletableEdge';
import { useATAXTheme } from '../theme/ATAXTheme';
import {
  discoverWorkflowModuleCatalog,
  type DiscoveredRemoteWorker,
  type DiscoveredWorkflowOperation,
} from '../utils/workflowModuleCatalog';
import {
  evaluateWorkflowGraphValidation,
  type ValidatableWorkflowNode,
} from '../utils/workflowValidationUx';
import {
  instantiateWorkflowForGoal,
  isGoalWorkflowInstance,
  isReusableWorkflow,
  markGoalInstanceModified,
  promoteGoalInstanceToNewReusableWorkflow,
  saveGoalInstanceBackToPreset,
  type WorkflowGraphSnapshot,
} from '../utils/workflowInstanceModel';
import { WorkflowModulePalette } from './WorkflowModulePalette';
import { WorkflowValidationBar } from './WorkflowValidationBar';

interface WorkflowsViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

const WORKFLOW_NODE_TYPES: NodeTypes = {
  capabilityNode: CapabilityWorkflowNode,
  capabilityAspectNode: CapabilityAspectNode,
  subWorkflowNode: SubWorkflowCallNode,
  hydraDriveNode: HydraDriveWorkflowNode,
  fernaFurnaceNode: FernaFurnaceWorkflowNode,
  terraBurrowNode: TerraBurrowWorkflowNode,
  brainContextNode: BrainContextWorkflowNode,
  remoteWorkflowNode: RemoteWorkflowNode,
  storageVolumeNode: StorageVolumeWorkflowNode,
  multiInSingleOutNode: MultiInSingleOutNode,
  singleInMultiOutNode: SingleInMultiOutNode,
  fanOutNode: FanOutNode,
  stickyNoteNode: StickyNoteNode,
  groupBoxNode: GroupBoxNode,
};

const WORKFLOW_EDGE_TYPES = {
  smoothstep: DeletableEdge,
  deletable: DeletableEdge,
};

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
  allWorkflows: WorkflowDefinition[];
  capabilities: CapabilityRecord[];
  remoteWorkers: DiscoveredRemoteWorker[];
  workflowTrail: WorkflowDefinition[];
  onBackToGrid: () => void;
  onNavigateToTrailIndex: (index: number) => void;
  onOpenSubWorkflow: (targetWorkflowId: string) => void;
  onUpdateWorkflow: (updated: WorkflowDefinition) => void;
  onSaveBackToPreset?: (instanceSnapshot: WorkflowGraphSnapshot) => void;
  onPromoteToNewReusable?: (instanceSnapshot: WorkflowGraphSnapshot) => void;
}

function WorkflowCanvas({
  workflow,
  allWorkflows,
  capabilities,
  remoteWorkers,
  workflowTrail,
  onBackToGrid,
  onNavigateToTrailIndex,
  onOpenSubWorkflow,
  onUpdateWorkflow,
  onSaveBackToPreset,
  onPromoteToNewReusable,
}: WorkflowCanvasProps) {
  const scopeKey = `workflow:${workflow.id}`;
  const { screenToFlowPosition, fitView, setViewport, getViewport } = useReactFlow();

  const [capNodes, setCapNodes] = useState<WorkflowCapabilityNodeItem[]>(() =>
    loadWorkflowCapabilityNodes().filter((n) => n.workflowId === workflow.id)
  );
  const [aspectNodes, setAspectNodes] = useState<WorkflowAspectNodeItem[]>(() =>
    loadWorkflowAspectNodes().filter((n) => n.workflowId === workflow.id)
  );
  const [subWorkflowNodes, setSubWorkflowNodes] = useState<WorkflowSubWorkflowNodeItem[]>(() =>
    loadWorkflowSubWorkflowNodes().filter((n) => n.workflowId === workflow.id)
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
  const [colorPrefs] = useState<NodeColorPreferences>(() => loadNodeColorPreferences());
  const [iconPrefs, setIconPrefs] = useState<NodeIconPreferences>(() => loadNodeIconPreferences());
  const [savedPositions, setSavedPositions] = useState<SavedNodePositionsMap>(() =>
    loadSavedNodePositions()
  );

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

  const [paneMenu, setPaneMenu] = useState<PaneMenuState | null>(null);
  const [handleSpawnMenu, setHandleSpawnMenu] = useState<ContextMenuState>(null);
  const [pendingCapConnect, setPendingCapConnect] = useState<{
    origin: HandleDragOrigin;
    option: CompatibleSpawnOption;
    flowX: number;
    flowY: number;
  } | null>(null);
  const [pendingSubWorkflowConnect, setPendingSubWorkflowConnect] = useState<{
    origin: HandleDragOrigin;
    option: CompatibleSpawnOption;
    flowX: number;
    flowY: number;
  } | null>(null);
  const [capSearch, setCapSearch] = useState('');
  const [subWorkflowSearch, setSubWorkflowSearch] = useState('');
  const [hydraDriveNodes, setHydraDriveNodes] = useState<Array<HydraDriveWorkflowNodeData & { x: number; y: number }>>(() => {
    try {
      const raw = localStorage.getItem(`atax_wf_hydra_nodes_${workflow.id}`);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(`atax_wf_hydra_nodes_${workflow.id}`, JSON.stringify(hydraDriveNodes));
    } catch {
      // ignore storage quota errors
    }
  }, [hydraDriveNodes, workflow.id]);

  const handleAddHydraDriveNode = useCallback(() => {
    const idx = hydraDriveNodes.length;
    const newNode: HydraDriveWorkflowNodeData & { x: number; y: number } = {
      id: `hydra_${Date.now().toString(36)}`,
      label: idx === 0 ? 'Hydrive Storage' : `Hydrive Storage #${idx + 1}`,
      driveId: 'default',
      operation: 'write',
      shardCategory: 'auto',
      logicalPath: '',
      sensitivity: 'standard',
      x: 240 + (idx % 3) * 340,
      y: 220 + Math.floor(idx / 3) * 220,
    };
    setHydraDriveNodes((prev) => [...prev, newNode]);
  }, [hydraDriveNodes.length]);

  const [fernaFurnaceNodes, setFernaFurnaceNodes] = useState<Array<FernaFurnaceWorkflowNodeData & { x: number; y: number }>>(() => {
    try {
      const raw = localStorage.getItem(`atax_wf_ferna_nodes_${workflow.id}`);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(`atax_wf_ferna_nodes_${workflow.id}`, JSON.stringify(fernaFurnaceNodes));
    } catch {
      // ignore storage quota errors
    }
  }, [fernaFurnaceNodes, workflow.id]);
  const handleAddFernaFurnaceNode = useCallback(() => {
    const idx = fernaFurnaceNodes.length;
    setFernaFurnaceNodes((prev) => [
      ...prev,
      {
        id: `ferna_${Date.now().toString(36)}`,
        label: idx === 0 ? 'Ferna Furnace' : `Ferna Furnace #${idx + 1}`,
        furnaceName: '',
        operation: 'run',
        command: '',
        x: 580 + (idx % 3) * 340,
        y: 220 + Math.floor(idx / 3) * 220,
      },
    ]);
  }, [fernaFurnaceNodes.length]);

  const [terraBurrowNodes, setTerraBurrowNodes] = useState<Array<TerraBurrowWorkflowNodeData & { x: number; y: number }>>(() => {
    try {
      const raw = localStorage.getItem(`atax_wf_terra_nodes_${workflow.id}`);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(`atax_wf_terra_nodes_${workflow.id}`, JSON.stringify(terraBurrowNodes));
    } catch {
      // ignore storage quota errors
    }
  }, [terraBurrowNodes, workflow.id]);
  const handleAddTerraBurrowNode = useCallback(() => {
    const idx = terraBurrowNodes.length;
    setTerraBurrowNodes((prev) => [
      ...prev,
      {
        id: `terra_${Date.now().toString(36)}`,
        label: idx === 0 ? 'Terra Burrow' : `Terra Burrow #${idx + 1}`,
        burrowName: '',
        operation: 'deploy',
        x: 920 + (idx % 3) * 340,
        y: 220 + Math.floor(idx / 3) * 220,
      },
    ]);
  }, [terraBurrowNodes.length]);

  const [brainContextNodes, setBrainContextNodes] = useState<Array<BrainContextWorkflowNodeData & { x: number; y: number }>>(() => {
    try {
      const raw = localStorage.getItem(`atax_wf_brain_nodes_${workflow.id}`);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(`atax_wf_brain_nodes_${workflow.id}`, JSON.stringify(brainContextNodes));
    } catch {
      // ignore storage quota errors
    }
  }, [brainContextNodes, workflow.id]);

  const [remoteWorkflowNodes, setRemoteWorkflowNodes] = useState<Array<RemoteWorkflowNodeData & { x: number; y: number }>>(() => {
    try {
      const raw = localStorage.getItem(`atax_wf_remote_nodes_${workflow.id}`);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(`atax_wf_remote_nodes_${workflow.id}`, JSON.stringify(remoteWorkflowNodes));
    } catch {
      // ignore storage quota errors
    }
  }, [remoteWorkflowNodes, workflow.id]);

  const executeRemoteWorkflowNode = useCallback(async (nodeItem: RemoteWorkflowNodeData) => {
    setRemoteWorkflowNodes((prev) =>
      prev.map((n) => (n.id === nodeItem.id ? { ...n, lastStatus: 'running', lastResultSummary: 'Dispatching to remote worker...' } : n))
    );
    try {
      let parsedInputs: Record<string, unknown> = {};
      if (nodeItem.inputsJson && nodeItem.inputsJson.trim()) {
        parsedInputs = JSON.parse(nodeItem.inputsJson) as Record<string, unknown>;
      }
      const res = await fetch('/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `rwf_${Date.now()}`,
          method: 'tools/call',
          params: {
            name: 'atax_workflow',
            arguments: {
              operation: 'execute',
              input: {
                definition: {
                  name: `UI Remote Node: ${nodeItem.workflowName || nodeItem.workerId}`,
                  nodes: [
                    {
                      id: nodeItem.id,
                      kind: 'remote_workflow',
                      operation: nodeItem.operation || 'execute_workflow',
                      workerId: nodeItem.workerId,
                      workflowName: nodeItem.workflowName,
                      input: { inputs: parsedInputs },
                    },
                  ],
                  edges: [],
                  outputNodeId: nodeItem.id,
                },
              },
            },
          },
        }),
      });
      const payload = (await res.json()) as { result?: { structuredContent?: Record<string, unknown> }; error?: { message?: string } };
      const sc = payload?.result?.structuredContent;
      const failed = Boolean(payload?.error || sc?.status === 'failed');
      const summary = failed
        ? String(payload?.error?.message || (sc?.failure as { message?: string } | undefined)?.message || 'Remote execution failed')
        : JSON.stringify(sc?.finalOutputSummary ?? sc ?? { ok: true }).slice(0, 140);
      setRemoteWorkflowNodes((prev) =>
        prev.map((n) => (n.id === nodeItem.id ? { ...n, lastStatus: failed ? 'failed' : 'completed', lastResultSummary: summary } : n))
      );
    } catch (err) {
      setRemoteWorkflowNodes((prev) =>
        prev.map((n) => (n.id === nodeItem.id ? { ...n, lastStatus: 'failed', lastResultSummary: err instanceof Error ? err.message : String(err) } : n))
      );
    }
  }, []);
  const handleAddBrainContextNode = useCallback(() => {
    const idx = brainContextNodes.length;
    setBrainContextNodes((prev) => [
      ...prev,
      {
        id: `brain_${Date.now().toString(36)}`,
        label: idx === 0 ? 'Brain Context' : `Brain Context #${idx + 1}`,
        brainId: '',
        operation: 'get_context',
        query: '',
        x: 240 + (idx % 3) * 340,
        y: 440 + Math.floor(idx / 3) * 220,
      },
    ]);
  }, [brainContextNodes.length]);
  const [splitDialog, setSplitDialog] = useState<PendingSplitDialog | null>(null);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [addCapOpen, setAddCapOpen] = useState(false);
  const [addWorkflowOpen, setAddWorkflowOpen] = useState(false);
  const [modulePaletteOpen, setModulePaletteOpen] = useState(false);

  const connectOriginRef = useRef<HandleDragOrigin | null>(null);
  const initializedViewportScopeRef = useRef<string | null>(null);

  const capabilitiesBySlug = useMemo(() => {
    const map = new Map<string, CapabilityRecord>();
    for (const cap of capabilities) {
      map.set(cap.slug, cap);
    }
    return map;
  }, [capabilities]);

  const workflowsById = useMemo(() => {
    const map = new Map<string, WorkflowDefinition>();
    for (const wf of allWorkflows) {
      map.set(wf.id, wf);
    }
    return map;
  }, [allWorkflows]);

  const allSubWorkflowNodesLive = useMemo(() => {
    const others = loadWorkflowSubWorkflowNodes().filter((n) => n.workflowId !== workflow.id);
    return [...others, ...subWorkflowNodes];
  }, [subWorkflowNodes, workflow.id]);

  const callableWorkflowOptions = useMemo(
    () => getCallableWorkflowOptions(workflow.id, allWorkflows, allSubWorkflowNodesLive),
    [allSubWorkflowNodesLive, allWorkflows, workflow.id]
  );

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

  const persistSubWorkflowNodes = useCallback(
    (
      updater:
        | WorkflowSubWorkflowNodeItem[]
        | ((prev: WorkflowSubWorkflowNodeItem[]) => WorkflowSubWorkflowNodeItem[])
    ) => {
      setSubWorkflowNodes((prev) => {
        const nextForWorkflow = typeof updater === 'function' ? updater(prev) : updater;
        const others = loadWorkflowSubWorkflowNodes().filter((n) => n.workflowId !== workflow.id);
        saveWorkflowSubWorkflowNodes([...others, ...nextForWorkflow]);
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

      persistSubWorkflowNodes((prev) => {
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
    [persistAspectNodes, persistBranchingNodes, persistCapNodes, persistSubWorkflowNodes, scopeKey]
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
    const allCapsSnapshot = [
      ...loadWorkflowCapabilityNodes().filter((n) => n.workflowId !== workflow.id),
      ...capNodes,
    ];
    const allAspectsSnapshot = [
      ...loadWorkflowAspectNodes().filter((n) => n.workflowId !== workflow.id),
      ...aspectNodes,
    ];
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
          customIconId: resolveNodeSpriteIconId(iconPrefs, 'capability', cn.id),
        },
      });
    }

    for (const an of aspectNodes) {
      const pos = scopePos[an.id] || { x: an.x, y: an.y };
      const aspectDefaultIcon =
        an.aspectKind === 'mcp'
          ? 'system-core'
          : an.aspectKind === 'api'
            ? 'vision-beacon'
            : an.aspectKind === 'scripts'
              ? 'flame-forge'
              : an.aspectKind === 'repo'
                ? 'gear-engine'
                : 'magic-orb';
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
          customIconId: iconPrefs.byNodeId[an.id] || iconPrefs.byType.capability_aspect || aspectDefaultIcon,
        },
      });
    }

    for (const hn of hydraDriveNodes) {
      list.push({
        id: hn.id,
        type: 'hydraDriveNode',
        position: { x: hn.x, y: hn.y },
        data: {
          ...hn,
          onUpdateNode: (patch: Partial<HydraDriveWorkflowNodeData>) => {
            setHydraDriveNodes((prev) =>
              prev.map((item) => (item.id === hn.id ? { ...item, ...patch } : item))
            );
          },
        },
      });
    }
    for (const fn of fernaFurnaceNodes) {
      list.push({
        id: fn.id,
        type: 'fernaFurnaceNode',
        position: { x: fn.x, y: fn.y },
        data: {
          ...fn,
          onUpdateNode: (patch: Partial<FernaFurnaceWorkflowNodeData>) => {
            setFernaFurnaceNodes((prev) =>
              prev.map((item) => (item.id === fn.id ? { ...item, ...patch } : item))
            );
          },
        },
      });
    }
    for (const tn of terraBurrowNodes) {
      list.push({
        id: tn.id,
        type: 'terraBurrowNode',
        position: { x: tn.x, y: tn.y },
        data: {
          ...tn,
          onUpdateNode: (patch: Partial<TerraBurrowWorkflowNodeData>) => {
            setTerraBurrowNodes((prev) =>
              prev.map((item) => (item.id === tn.id ? { ...item, ...patch } : item))
            );
          },
        },
      });
    }
    for (const bn of brainContextNodes) {
      list.push({
        id: bn.id,
        type: 'brainContextNode',
        position: { x: bn.x, y: bn.y },
        data: {
          ...bn,
          onUpdateNode: (patch: Partial<BrainContextWorkflowNodeData>) => {
            setBrainContextNodes((prev) =>
              prev.map((item) => (item.id === bn.id ? { ...item, ...patch } : item))
            );
          },
        },
      });
    }
    for (const rn of remoteWorkflowNodes) {
      list.push({
        id: rn.id,
        type: 'remoteWorkflowNode',
        position: { x: rn.x, y: rn.y },
        data: {
          ...rn,
          onUpdateNode: (patch: Partial<RemoteWorkflowNodeData>) => {
            setRemoteWorkflowNodes((prev) =>
              prev.map((item) => (item.id === rn.id ? { ...item, ...patch } : item))
            );
          },
          onExecuteNode: () => {
            void executeRemoteWorkflowNode(rn);
          },
        },
      });
    }
    for (const sw of subWorkflowNodes) {
      const pos = scopePos[sw.id] || { x: sw.x, y: sw.y };
      const targetWorkflow = workflowsById.get(sw.targetWorkflowId);
      const summary = deriveSubWorkflowPorts({
        targetWorkflowId: sw.targetWorkflowId,
        capNodes: allCapsSnapshot,
        aspectNodes: allAspectsSnapshot,
        subWorkflowNodes: allSubWorkflowNodesLive,
        capabilitiesBySlug,
      });
      list.push({
        id: sw.id,
        type: 'subWorkflowNode',
        position: pos,
        style: {
          width: SUB_WORKFLOW_NODE_SIZE.width,
          height: SUB_WORKFLOW_NODE_SIZE.height,
        },
        zIndex: 20,
        data: {
          ...sw,
          targetWorkflow,
          ...summary,
          customIconId: resolveNodeSpriteIconId(iconPrefs, 'sub_workflow', sw.id),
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
          customIconId: resolveNodeSpriteIconId(iconPrefs, br.kind, br.id),
          spriteState: workflow.status === 'active' ? 'active' : workflow.status === 'archived' ? 'blocked' : 'idle',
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
    allSubWorkflowNodesLive,
    aspectNodes,
    branchingNodes,
    capNodes,
    capabilities,
    capabilitiesBySlug,
    colorPrefs,
    groupBoxes,
    iconPrefs,
    persistGroupBoxes,
    persistStickyNotes,
    savedPositions,
    scopeKey,
    stickyNotes,
    subWorkflowNodes,
    hydraDriveNodes,
    fernaFurnaceNodes,
    terraBurrowNodes,
    brainContextNodes,
    workflow.id,
    workflow.status,
    workflowsById,
  ]);

  const handleDeleteEdgeById = useCallback(
    (edgeId: string) => {
      persistCustomEdges((prev) => prev.filter((e) => e.id !== edgeId));
      setSelectedEdgeId((prev) => (prev === edgeId ? null : prev));
    },
    [persistCustomEdges]
  );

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
      data: { onDeleteEdge: handleDeleteEdgeById },
      markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--atax-theme-edge)' },
      style: {
        stroke: selectedEdgeId === ce.id ? 'var(--atax-theme-edge-selected)' : 'var(--atax-theme-edge)',
        strokeWidth: selectedEdgeId === ce.id ? 2.5 : 1.75,
      },
      labelStyle: { fill: 'var(--atax-theme-node-text)', fontSize: 10, fontFamily: 'monospace' },
      labelBgStyle: { fill: 'var(--atax-theme-canvas-panel-strong)', fillOpacity: 0.9 },
    }));
  }, [customEdges, handleDeleteEdgeById, selectedEdgeId]);

  const [nodes, setNodes, onNodesChange] = useNodesState(rfNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(rfEdges);

  useEffect(() => {
    setNodes(rfNodes);
  }, [rfNodes, setNodes]);

  useEffect(() => {
    setEdges(rfEdges);
  }, [rfEdges, setEdges]);

  // Restore saved viewport (zoom + pan) for this workflow, or fit only if unvisited
  useEffect(() => {
    if (initializedViewportScopeRef.current === scopeKey) return;
    initializedViewportScopeRef.current = scopeKey;
    const action = resolveInitialViewportAction(scopeKey, loadSavedViewports());
    const timer = window.setTimeout(() => {
      if (action.mode === 'restore') {
        setViewport(action.viewport, { duration: 0 });
      } else {
        fitView({ padding: 0.2, duration: 180, maxZoom: 1.15 });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [fitView, scopeKey, setViewport]);

  // Press 'o' to pan to origin (0, 0) while preserving zoom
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

  const handleAddSubWorkflowNode = useCallback(
    (targetWf: WorkflowDefinition, x: number, y: number): string => {
      const id = `wf-sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const item: WorkflowSubWorkflowNodeItem = {
        id,
        workflowId: workflow.id,
        targetWorkflowId: targetWf.id,
        label: targetWf.name,
        x: Math.round(x),
        y: Math.round(y),
      };
      persistSubWorkflowNodes((prev) => [...prev, item]);
      setPaneMenu(null);
      setAddWorkflowOpen(false);
      setSelectedNodeId(id);

      if (pendingSubWorkflowConnect) {
        const resolvedNewHandle =
          pendingSubWorkflowConnect.origin.handleType === 'source'
            ? 'wf-in:input'
            : 'wf-out:output';
        const edgeParams = buildSpawnEdgeParams(pendingSubWorkflowConnect.origin, id, {
          ...pendingSubWorkflowConnect.option,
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
        setPendingSubWorkflowConnect(null);
      }

      return id;
    },
    [pendingSubWorkflowConnect, persistCustomEdges, persistSubWorkflowNodes, scopeKey, workflow.id]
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
        setAddWorkflowOpen(false);
        setAddCapOpen(true);
        return;
      }

      if (option.actionType === 'spawn_workflow_subworkflow') {
        setPendingSubWorkflowConnect({ origin, option, flowX, flowY });
        setAddCapOpen(false);
        setAddWorkflowOpen(true);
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
      persistSubWorkflowNodes((prev) => prev.filter((n) => n.id !== nodeId));
      persistBranchingNodes((prev) => prev.filter((b) => b.id !== nodeId));
      persistStickyNotes((prev) => prev.filter((s) => s.id !== nodeId));
      persistGroupBoxes((prev) => prev.filter((g) => g.id !== nodeId));
      persistCustomEdges((prev) =>
        prev.filter((e) => e.source !== nodeId && e.target !== nodeId)
      );
      setRemoteWorkflowNodes((prev) => prev.filter((n) => n.id !== nodeId));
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
      setSelectedNodeId((prev) => (prev === nodeId ? null : prev));
    },
    [
      persistAspectNodes,
      persistBranchingNodes,
      persistCapNodes,
      persistCustomEdges,
      persistGroupBoxes,
      persistStickyNotes,
      persistSubWorkflowNodes,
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

  const filteredCallableWorkflowChoices = useMemo(() => {
    const q = subWorkflowSearch.trim().toLowerCase();
    if (!q) return callableWorkflowOptions;
    return callableWorkflowOptions.filter(
      (w) =>
        w.name.toLowerCase().includes(q) ||
        w.description.toLowerCase().includes(q)
    );
  }, [callableWorkflowOptions, subWorkflowSearch]);

  const selectedCapNode = capNodes.find((n) => n.id === selectedNodeId) || null;
  const selectedAspectNode = aspectNodes.find((n) => n.id === selectedNodeId) || null;
  const selectedSubWorkflowNode = subWorkflowNodes.find((n) => n.id === selectedNodeId) || null;
  const selectedBranchNode = branchingNodes.find((b) => b.id === selectedNodeId) || null;
  const selectedEdge = customEdges.find((e) => e.id === selectedEdgeId) || null;

  const { theme } = useATAXTheme();

  const renderWorkflowNodeIconPicker = (nodeId: string, nodeType: NodeTypeKey, defaultOverrideId?: string) => {
    const typeDefault = defaultOverrideId || resolveNodeSpriteIconId({ ...iconPrefs, byNodeId: {} }, nodeType);
    const currentIcon = iconPrefs.byNodeId[nodeId] || typeDefault;
    return (
      <div className="pt-3 border-t border-[var(--atax-theme-node-border)]">
        <SpriteIconPicker
          selectedIconId={currentIcon}
          defaultIconId={typeDefault}
          fallbackRole={nodeType}
          hasOverride={Boolean(iconPrefs.byNodeId[nodeId])}
          onSelect={(iconId) => handleChangeNodeIcon(nodeId, iconId)}
          onReset={() => handleChangeNodeIcon(nodeId, null)}
          tone={theme.mode === 'light' ? 'light' : 'dark'}
          title="Node Sprite Icon"
          compact
        />
      </div>
    );
  };

  const discoveredModuleCatalog = useMemo(
    () =>
      discoverWorkflowModuleCatalog({
        capabilities,
        workflows: allWorkflows,
        currentWorkflowId: workflow.id,
        allSubWorkflowNodes: allSubWorkflowNodesLive,
        remoteWorkers,
      }),
    [allSubWorkflowNodesLive, allWorkflows, capabilities, remoteWorkers, workflow.id]
  );

  const validatableNodes = useMemo<ValidatableWorkflowNode[]>(() => {
    const list: ValidatableWorkflowNode[] = [];
    for (const cn of capNodes) {
      const cap = capabilitiesBySlug.get(cn.capabilitySlug);
      list.push({
        id: cn.id,
        kind: 'capability_endpoint',
        moduleId: 'techne',
        operation: cn.capabilitySlug,
        label: cn.label || cap?.name || cn.capabilitySlug,
      });
    }
    for (const sw of subWorkflowNodes) {
      list.push({
        id: sw.id,
        kind: 'sub_workflow',
        moduleId: 'techne',
        operation: 'invoke_workflow',
        targetWorkflowId: sw.targetWorkflowId,
        label: sw.label,
      });
    }
    for (const hn of hydraDriveNodes) {
      list.push({
        id: hn.id,
        kind: 'hydra_drive',
        moduleId: 'hydra',
        operation: hn.operation,
        tags: hn.tags,
        label: hn.label || 'Hydrive Storage',
      });
    }
    for (const fn of fernaFurnaceNodes) {
      list.push({
        id: fn.id,
        kind: 'ferna_furnace',
        moduleId: 'ferna',
        operation: fn.operation,
        label: fn.label || fn.furnaceName || 'Ferna Furnace',
      });
    }
    for (const tn of terraBurrowNodes) {
      list.push({
        id: tn.id,
        kind: 'terra_burrow',
        moduleId: 'terra',
        operation: tn.operation,
        label: tn.label || tn.burrowName || 'Terra Burrow',
      });
    }
    for (const bn of brainContextNodes) {
      list.push({
        id: bn.id,
        kind: 'brain_context',
        moduleId: 'neura',
        operation: bn.operation,
        label: bn.label || 'Brain Context',
      });
    }
    for (const rn of remoteWorkflowNodes) {
      list.push({
        id: rn.id,
        kind: 'remote_workflow',
        moduleId: 'techne',
        operation: rn.operation,
        label: rn.label || rn.workflowName || rn.workerId,
      });
    }
    for (const br of branchingNodes) {
      list.push({
        id: br.id,
        kind: 'branch',
        moduleId: 'techne',
        operation: br.kind,
        label: br.title,
      });
    }
    return list;
  }, [
    brainContextNodes,
    branchingNodes,
    capNodes,
    capabilitiesBySlug,
    fernaFurnaceNodes,
    hydraDriveNodes,
    subWorkflowNodes,
    terraBurrowNodes,
  ]);

  const validationSummary = useMemo(
    () =>
      evaluateWorkflowGraphValidation({
        workflowId: workflow.id,
        nodes: validatableNodes,
        edges: customEdges,
        allSubWorkflowNodes: allSubWorkflowNodesLive,
        allWorkflows,
      }),
    [allSubWorkflowNodesLive, allWorkflows, customEdges, validatableNodes, workflow.id]
  );

  const currentGraphSnapshot = useMemo<WorkflowGraphSnapshot>(
    () => ({
      capNodes,
      aspectNodes,
      subWorkflowNodes,
      hydraNodes: hydraDriveNodes,
      fernaNodes: fernaFurnaceNodes,
      terraNodes: terraBurrowNodes,
      brainNodes: brainContextNodes,
      branchingNodes,
      stickyNotes,
      groupBoxes,
      customEdges,
    }),
    [
      aspectNodes,
      brainContextNodes,
      branchingNodes,
      capNodes,
      customEdges,
      fernaFurnaceNodes,
      groupBoxes,
      hydraDriveNodes,
      stickyNotes,
      subWorkflowNodes,
      terraBurrowNodes,
    ]
  );

  const markInstanceEditedIfNeeded = useCallback(() => {
    if (isGoalWorkflowInstance(workflow) && !workflow.provenance?.locallyModified) {
      onUpdateWorkflow(markGoalInstanceModified(workflow));
    }
  }, [onUpdateWorkflow, workflow]);

  const handleAddDiscoveredOperation = useCallback(
    (op: DiscoveredWorkflowOperation) => {
      if (op.nodeKind === 'capability_endpoint' && op.capabilitySlug) {
        const cap = capabilitiesBySlug.get(op.capabilitySlug);
        if (cap) {
          handleAddCapabilityNode(
            cap,
            160 + (capNodes.length % 4) * 360,
            120 + Math.floor(capNodes.length / 4) * 240
          );
          markInstanceEditedIfNeeded();
        }
        return;
      }
      if (op.nodeKind === 'sub_workflow' && op.targetWorkflowId) {
        const targetWf = workflowsById.get(op.targetWorkflowId);
        if (targetWf) {
          handleAddSubWorkflowNode(
            targetWf,
            180 + (subWorkflowNodes.length % 4) * 340,
            180 + Math.floor(subWorkflowNodes.length / 4) * 220
          );
          markInstanceEditedIfNeeded();
        }
        return;
      }
      if (op.nodeKind === 'branch' && op.branchKind) {
        handleAddBranching(op.branchKind, 240 + branchingNodes.length * 40, 240);
        markInstanceEditedIfNeeded();
        return;
      }
      if (op.nodeKind === 'hydra_drive') {
        const idx = hydraDriveNodes.length;
        setHydraDriveNodes((prev) => [
          ...prev,
          {
            id: `hydra_${Date.now().toString(36)}`,
            label: op.label,
            driveId: 'default',
            operation: op.operation as HydraDriveWorkflowNodeData['operation'],
            shardCategory: 'auto',
            logicalPath: '',
            sensitivity: 'standard',
            x: 240 + (idx % 3) * 340,
            y: 220 + Math.floor(idx / 3) * 220,
          },
        ]);
        markInstanceEditedIfNeeded();
        return;
      }
      if (op.nodeKind === 'ferna_furnace') {
        const idx = fernaFurnaceNodes.length;
        setFernaFurnaceNodes((prev) => [
          ...prev,
          {
            id: `ferna_${Date.now().toString(36)}`,
            label: op.label,
            furnaceName: '',
            operation: op.operation as FernaFurnaceWorkflowNodeData['operation'],
            command: '',
            x: 580 + (idx % 3) * 340,
            y: 220 + Math.floor(idx / 3) * 220,
          },
        ]);
        markInstanceEditedIfNeeded();
        return;
      }
      if (op.nodeKind === 'terra_burrow') {
        const idx = terraBurrowNodes.length;
        setTerraBurrowNodes((prev) => [
          ...prev,
          {
            id: `terra_${Date.now().toString(36)}`,
            label: op.label,
            burrowName: '',
            operation: op.operation as TerraBurrowWorkflowNodeData['operation'],
            x: 920 + (idx % 3) * 340,
            y: 220 + Math.floor(idx / 3) * 220,
          },
        ]);
        markInstanceEditedIfNeeded();
        return;
      }
      if (op.nodeKind === 'remote_workflow' && op.remoteWorkerId) {
        const idx = remoteWorkflowNodes.length;
        setRemoteWorkflowNodes((prev) => [
          ...prev,
          {
            id: `remote_${Date.now().toString(36)}`,
            label: op.label,
            workerId: op.remoteWorkerId!,
            os: op.remoteOs || 'unknown',
            availability: op.remoteAvailability || 'available',
            operation: (op.operation as RemoteWorkflowNodeData['operation']) || 'execute_workflow',
            workflowName: op.remoteWorkflowName || '',
            capabilities: op.remoteCapabilities || [],
            inputSchema: op.inputSchema || null,
            outputSchema: op.outputSchema || null,
            inputsJson: '{}',
            lastStatus: 'idle',
            lastResultSummary: null,
            x: 240 + (idx % 3) * 360,
            y: 440 + Math.floor(idx / 3) * 240,
          },
        ]);
        markInstanceEditedIfNeeded();
        return;
      }
      if (op.nodeKind === 'brain_context') {
        const idx = brainContextNodes.length;
        setBrainContextNodes((prev) => [
          ...prev,
          {
            id: `brain_${Date.now().toString(36)}`,
            label: op.label,
            brainId: '',
            operation: op.operation as BrainContextWorkflowNodeData['operation'],
            query: '',
            x: 240 + (idx % 3) * 340,
            y: 440 + Math.floor(idx / 3) * 220,
          },
        ]);
        markInstanceEditedIfNeeded();
      }
    },
    [
      brainContextNodes.length,
      branchingNodes.length,
      capNodes.length,
      capabilitiesBySlug,
      fernaFurnaceNodes.length,
      handleAddBranching,
      handleAddCapabilityNode,
      handleAddSubWorkflowNode,
      hydraDriveNodes.length,
      markInstanceEditedIfNeeded,
      subWorkflowNodes.length,
      terraBurrowNodes.length,
      workflowsById,
    ]
  );

  const sourcePresetExists = Boolean(
    workflow.provenance?.sourceWorkflowId &&
      workflowsById.has(workflow.provenance.sourceWorkflowId)
  );

  return (
    <div className="flex flex-col h-[calc(100vh-7.5rem)] border border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas)] rounded-sm overflow-hidden relative">
      {/* Top Breadcrumb Bar (Full-Width) */}
      <div className="h-12 shrink-0 px-4 border-b border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel)] flex items-center gap-3 z-30">
        <nav
          aria-label="Workflow hierarchy"
          className="flex items-center gap-1.5 min-w-0 flex-1 w-full overflow-x-auto py-1"
        >
          <IconButton
            label={
              workflowTrail.length > 1
                ? 'Back to parent workflow'
                : 'Back to workflows list'
            }
            title="Back"
            size="iconSm"
            variant="secondary"
            themeSurface={false}
            onClick={
              workflowTrail.length > 1
                ? () => onNavigateToTrailIndex(workflowTrail.length - 2)
                : onBackToGrid
            }
            className="mr-1 shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </IconButton>

          <ol className="flex items-center gap-1.5 font-mono text-[11px] font-light text-[var(--atax-theme-text-muted)] list-none p-0 m-0">
            <li className="inline-flex items-center gap-1.5 shrink-0">
              <IconButton
                label="All workflows"
                title="Workflows"
                size="iconSm"
                variant="ghost"
                onClick={onBackToGrid}
              >
                <Workflow className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
              </IconButton>
            </li>
            {workflowTrail.map((crumbWf, idx) => {
              const isLast = idx === workflowTrail.length - 1;
              return (
                <li key={`${crumbWf.id}-${idx}`} className="inline-flex items-center gap-1.5 shrink-0">
                  <ChevronRight className="w-3 h-3 text-[var(--atax-theme-text-muted)] shrink-0" aria-hidden="true" />
                  {isLast ? (
                    <span
                      aria-current="location"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text)] border border-[var(--atax-theme-node-border)] font-normal truncate max-w-[260px]"
                    >
                      <span className="truncate">{crumbWf.name}</span>
                    </span>
                  ) : (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => onNavigateToTrailIndex(idx)}
                      className="font-mono text-[11px] font-light px-2 py-1 max-w-[220px]"
                    >
                      <span className="truncate">{crumbWf.name}</span>
                    </Button>
                  )}
                </li>
              );
            })}
          </ol>

          <div className="ml-2 inline-flex items-center gap-1.5 shrink-0">
            <StatusLed status={workflow.status} size="sm" />
            <SelectInput
              aria-label="Workflow status"
              value={workflow.status}
              onChange={(e) =>
                onUpdateWorkflow({
                  ...workflow,
                  status: e.target.value as WorkflowDefinition['status'],
                  updatedAt: new Date().toISOString(),
                })
              }
              className="text-[10px] font-mono font-light uppercase text-[var(--atax-theme-accent)] px-1.5 py-0.5 rounded-xs cursor-pointer"
            >
              <option value="draft">draft</option>
              <option value="active">active</option>
              <option value="archived">archived</option>
            </SelectInput>
          </div>
        </nav>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            type="button"
            variant="softAccent"
            size="xs"
            data-testid="open-module-palette-btn"
            onClick={() => {
              setAddCapOpen(false);
              setAddWorkflowOpen(false);
              setModulePaletteOpen((v) => !v);
            }}
            className="text-[11px] font-mono uppercase px-2.5 py-1 gap-1.5"
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Module Nodes</span>
          </Button>
          <div className="relative">
            <IconButton
              label="Add Capability"
              variant="accent"
              onClick={() => {
                setPendingCapConnect(null);
                setAddWorkflowOpen(false);
                setAddCapOpen((v) => !v);
              }}
            >
              <Cpu className="w-4 h-4" />
            </IconButton>

            {addCapOpen && (
              <Surface variant="panel" className="absolute right-0 mt-1.5 w-80 p-2.5 z-50 space-y-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[var(--atax-theme-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <TextInput
                    type="text"
                    value={capSearch}
                    onChange={(e) => setCapSearch(e.target.value)}
                    placeholder="Filter capabilities..."
                    className="w-full text-xs pl-8 pr-2 py-1.5 rounded-xs"
                  />
                </div>
                <div className="max-h-60 overflow-y-auto space-y-1">
                  {filteredCapChoices.map((cap) => (
                    <Button
                      key={cap.id}
                      variant="menuItem"
                      size="none"
                      fullWidth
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
                      className="flex-col items-stretch px-2.5 py-1.5 rounded-xs hover:border-[var(--atax-theme-node-border)] space-y-0.5"
                    >
                      <div className="text-xs font-medium text-[var(--atax-theme-text)] truncate">{cap.name}</div>
                      <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)] truncate">
                        {cap.slug} · {cap.skills.length}sk / {cap.scripts.length}sc /{' '}
                        {cap.endpoints.length}api / {cap.mcpServers.length}mcp
                      </div>
                    </Button>
                  ))}
                  {filteredCapChoices.length === 0 && (
                    <div className="text-xs font-mono text-[var(--atax-theme-text-muted)] p-2 text-center">
                      No matching capabilities
                    </div>
                  )}
                </div>
              </Surface>
            )}
          </div>

          <div className="relative">
            <IconButton
              label="Call Workflow"
              onClick={() => {
                setPendingSubWorkflowConnect(null);
                setAddCapOpen(false);
                setAddWorkflowOpen((v) => !v);
              }}
            >
              <Workflow className="w-4 h-4 text-[#A78BFA]" />
            </IconButton>

            {addWorkflowOpen && (
              <Surface variant="panel" className="absolute right-0 mt-1.5 w-80 p-2.5 z-50 space-y-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[var(--atax-theme-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <TextInput
                    type="text"
                    value={subWorkflowSearch}
                    onChange={(e) => setSubWorkflowSearch(e.target.value)}
                    placeholder="Filter workflows..."
                    className="w-full text-xs pl-8 pr-2 py-1.5 rounded-xs"
                  />
                </div>
                <div className="max-h-60 overflow-y-auto space-y-1">
                  {filteredCallableWorkflowChoices.map((wfChoice) => (
                    <Button
                      key={wfChoice.id}
                      variant="menuItem"
                      size="none"
                      fullWidth
                      onClick={() =>
                        handleAddSubWorkflowNode(
                          wfChoice,
                          pendingSubWorkflowConnect
                            ? pendingSubWorkflowConnect.flowX - SUB_WORKFLOW_NODE_SIZE.width * 0.5
                            : 180 + (subWorkflowNodes.length % 4) * 340,
                          pendingSubWorkflowConnect
                            ? pendingSubWorkflowConnect.flowY - SUB_WORKFLOW_NODE_SIZE.height * 0.5
                            : 180 + Math.floor(subWorkflowNodes.length / 4) * 220
                        )
                      }
                      className="flex-col items-stretch px-2.5 py-1.5 rounded-xs hover:border-[var(--atax-theme-node-border)] space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[var(--atax-theme-text)] truncate">
                          {wfChoice.name}
                        </span>
                        <StatusLed status={wfChoice.status} size="sm" />
                      </div>
                      {wfChoice.description && (
                        <div className="text-[10px] text-[var(--atax-theme-text-muted)] truncate">
                          {wfChoice.description}
                        </div>
                      )}
                    </Button>
                  ))}
                  {filteredCallableWorkflowChoices.length === 0 && (
                    <div className="text-xs font-mono text-[var(--atax-theme-text-muted)] p-2 text-center">
                      No other cycle-free workflows available
                    </div>
                  )}
                </div>
              </Surface>
            )}
          </div>

          <IconButton
            label="Add Hydrive Node"
            onClick={handleAddHydraDriveNode}
          >
            <HardDrive className="w-4 h-4 text-[#F59E0B]" />
          </IconButton>
          <IconButton
            label="Add Ferna Furnace Node"
            onClick={handleAddFernaFurnaceNode}
          >
            <Flame className="w-4 h-4 text-[#FB923C]" />
          </IconButton>
          <IconButton
            label="Add Terra Burrow Node"
            onClick={handleAddTerraBurrowNode}
          >
            <Globe className="w-4 h-4 text-[#10B981]" />
          </IconButton>
          <IconButton
            label="Add Brain Context Node"
            onClick={handleAddBrainContextNode}
          >
            <Brain className="w-4 h-4 text-[#A855F7]" />
          </IconButton>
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
            <StickyNote className="w-4 h-4 text-[var(--atax-theme-accent)]" />
          </IconButton>
        </div>
      </div>

      {modulePaletteOpen && (
        <WorkflowModulePalette
          categories={discoveredModuleCatalog}
          onSelectOperation={handleAddDiscoveredOperation}
          onClose={() => setModulePaletteOpen(false)}
        />
      )}

      <WorkflowValidationBar
        workflow={workflow}
        graphNodeCount={validatableNodes.length}
        validation={validationSummary}
        sourcePresetExists={sourcePresetExists}
        onSaveBackToPreset={
          onSaveBackToPreset ? () => onSaveBackToPreset(currentGraphSnapshot) : undefined
        }
        onPromoteToNewReusable={
          onPromoteToNewReusable
            ? () => onPromoteToNewReusable(currentGraphSnapshot)
            : undefined
        }
      />

      {/* Canvas + Inspector */}
      <div className="flex-1 flex min-h-0 relative">
        <div
          className="flex-1 h-full relative hayate-contour-bg"
          data-graph-bg="workflows"
          data-testid="workflows-react-flow"
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={WORKFLOW_NODE_TYPES}
            edgeTypes={WORKFLOW_EDGE_TYPES}
            connectionMode={ConnectionMode.Loose}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodesDelete={handleNodesDelete}
            onEdgesDelete={handleEdgesDelete}
            deleteKeyCode={['Backspace', 'Delete']}
            selectionOnDrag={true}
            panOnDrag={[1, 2]}
            selectionMode={SelectionMode.Partial}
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
            onConnect={handleConnect}
            onConnectStart={handleConnectStart}
            onConnectEnd={handleConnectEnd}
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            zoomOnDoubleClick={false}
            onNodeDoubleClick={(_, node) => {
              if (node.type === 'subWorkflowNode') {
                const targetWorkflowId = (node.data as { targetWorkflowId?: string })
                  ?.targetWorkflowId;
                if (targetWorkflowId && workflowsById.has(targetWorkflowId)) {
                  onOpenSubWorkflow(targetWorkflowId);
                }
              }
            }}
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
            onMoveEnd={(_, viewport) => {
              saveSavedViewport(scopeKey, viewport, syncVisualStateToServer);
            }}
            onPaneClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
              setPaneMenu(null);
              setHandleSpawnMenu(null);
              setSplitDialog(null);
              setAddCapOpen(false);
              setAddWorkflowOpen(false);
              setPendingCapConnect(null);
              setPendingSubWorkflowConnect(null);
            }}
            onPaneContextMenu={(e) => {
              e.preventDefault();
              const flowPos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
              setSplitDialog(null);
              setHandleSpawnMenu(null);
              setAddCapOpen(false);
              setAddWorkflowOpen(false);
              setPaneMenu({
                screenX: e.clientX,
                screenY: e.clientY,
                flowX: Math.round(flowPos.x),
                flowY: Math.round(flowPos.y),
              });
            }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={20}
              size={1}
              color="var(--atax-theme-grid)"
            />
            <MiniMap
              className="!bg-[var(--atax-theme-canvas-panel)] !border-[var(--atax-theme-node-border)]"
              nodeColor="var(--atax-theme-accent)"
              maskColor="var(--atax-theme-minimap-mask)"
            />
          </ReactFlow>

          {/* Right-Click Pane Context Menu */}
          {paneMenu && (
            <Surface
              variant="panel"
              role="menu"
              style={{
                left: Math.min(paneMenu.screenX, window.innerWidth - 310),
                top: Math.min(paneMenu.screenY, window.innerHeight - 380),
              }}
              className="fixed z-50 w-72 p-2.5 space-y-2"
            >
              <div className="flex items-center justify-between border-b border-[var(--atax-theme-grid)] pb-1.5">
                <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--atax-theme-accent)]">
                  Add to Workflow
                </span>
                <IconButton
                  label="Close add menu"
                  size="icon2xs"
                  variant="ghost"
                  onClick={() => setPaneMenu(null)}
                >
                  <X className="w-3.5 h-3.5" />
                </IconButton>
              </div>

              <div className="space-y-1">
                <div className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)]">
                  Add Capability
                </div>
                <TextInput
                  type="text"
                  value={capSearch}
                  onChange={(e) => setCapSearch(e.target.value)}
                  placeholder="Search capability..."
                  className="w-full text-xs px-2 py-1 rounded-xs"
                />
                <div className="max-h-28 overflow-y-auto space-y-0.5">
                  {filteredCapChoices.map((cap) => (
                    <Button
                      key={cap.id}
                      variant="menuItem"
                      size="none"
                      fullWidth
                      onClick={() =>
                        handleAddCapabilityNode(cap, paneMenu.flowX, paneMenu.flowY)
                      }
                      className="px-2 py-1 text-xs text-[var(--atax-theme-text)] rounded-xs justify-between gap-2"
                    >
                      <span className="truncate">{cap.name}</span>
                      <span className="font-mono text-[9px] text-[var(--atax-theme-text-muted)] shrink-0">
                        {cap.slug}
                      </span>
                    </Button>
                  ))}
                </div>
              </div>

              <div className="pt-1.5 border-t border-[var(--atax-theme-grid)] space-y-1">
                <div className="font-mono text-[10px] uppercase text-[#A78BFA]">
                  Call Sub-Workflow
                </div>
                <div className="max-h-24 overflow-y-auto space-y-0.5">
                  {callableWorkflowOptions.map((wfChoice) => (
                    <Button
                      key={wfChoice.id}
                      variant="menuItem"
                      size="none"
                      fullWidth
                      onClick={() =>
                        handleAddSubWorkflowNode(wfChoice, paneMenu.flowX, paneMenu.flowY)
                      }
                      className="px-2 py-1 text-xs text-[var(--atax-theme-text)] rounded-xs justify-between gap-2"
                    >
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <Workflow className="w-3 h-3 text-[#A78BFA] shrink-0" />
                        <span className="truncate">{wfChoice.name}</span>
                      </span>
                      <StatusLed status={wfChoice.status} size="sm" />
                    </Button>
                  ))}
                  {callableWorkflowOptions.length === 0 && (
                    <div className="px-2 py-1 text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                      No cycle-free workflows to call
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-1.5 border-t border-[var(--atax-theme-grid)] space-y-1">
                <div className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)]">
                  Branching Logic
                </div>
                <div className="grid grid-cols-1 gap-1">
                  <Button
                    variant="menuItem"
                    size="none"
                    fullWidth
                    onClick={() =>
                      handleAddBranching('multi_in_single_out', paneMenu.flowX, paneMenu.flowY)
                    }
                    className="px-2 py-1 text-xs text-[var(--atax-theme-text)] rounded-xs gap-2"
                  >
                    <GitMerge className="w-3.5 h-3.5 text-[#06B6D4]" />
                    Multi-In Selector (Funnel)
                  </Button>
                  <Button
                    variant="menuItem"
                    size="none"
                    fullWidth
                    onClick={() =>
                      handleAddBranching('single_in_multi_out', paneMenu.flowX, paneMenu.flowY)
                    }
                    className="px-2 py-1 text-xs text-[var(--atax-theme-text)] rounded-xs gap-2"
                  >
                    <GitBranch className="w-3.5 h-3.5 text-[#F43F5E]" />
                    Single-In Router (Prism)
                  </Button>
                  <Button
                    variant="menuItem"
                    size="none"
                    fullWidth
                    onClick={() =>
                      handleAddBranching('fan_out', paneMenu.flowX, paneMenu.flowY)
                    }
                    className="px-2 py-1 text-xs text-[var(--atax-theme-text)] rounded-xs gap-2"
                  >
                    <Split className="w-3.5 h-3.5 text-[#84CC16]" />
                    Fan-Out Fork (Parallel)
                  </Button>
                </div>
              </div>

              <div className="pt-1.5 border-t border-[var(--atax-theme-grid)] flex gap-1.5">
                <Button
                  variant="secondary"
                  size="sm"
                  themeSurface={false}
                  aria-label="Add Sticky Note"
                  title="Add Sticky Note"
                  onClick={() => handleAddSticky(paneMenu.flowX, paneMenu.flowY)}
                  className="flex-1 p-1.5"
                >
                  <StickyNote className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  themeSurface={false}
                  aria-label="Add Group Box"
                  title="Add Group Box"
                  onClick={() => handleAddGroupBox(paneMenu.flowX, paneMenu.flowY)}
                  className="flex-1 p-1.5"
                >
                  <Box className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                </Button>
              </div>
            </Surface>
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
            <Surface
              variant="panel"
              role="dialog"
              aria-label={`Select ${splitDialog.aspectKind} items`}
              style={{
                left: Math.min(splitDialog.screenX, window.innerWidth - 350),
                top: Math.min(splitDialog.screenY, window.innerHeight - 360),
              }}
              className="fixed z-50 w-80 border-[var(--atax-theme-accent)] p-3 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2 border-b border-[var(--atax-theme-grid)] pb-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">
                    {splitDialog.capability.name}
                  </div>
                </div>
                <IconButton
                  label="Close selector"
                  title="Close"
                  size="icon2xs"
                  variant="ghost"
                  onClick={() => setSplitDialog(null)}
                >
                  <X className="w-3.5 h-3.5" />
                </IconButton>
              </div>

              <div className="max-h-52 overflow-y-auto space-y-1">
                {splitDialog.candidates.map((cand) => {
                  const checked = selectedCandidateIds.includes(cand.id);
                  return (
                    <Button
                      key={cand.id}
                      variant={checked ? 'softAccent' : 'default'}
                      size="none"
                      fullWidth
                      themeSurface={false}
                      onClick={() => {
                        setSelectedCandidateIds((prev) =>
                          prev.includes(cand.id)
                            ? prev.filter((id) => id !== cand.id)
                            : [...prev, cand.id]
                        );
                      }}
                      className={`text-left justify-start px-2.5 py-2 rounded-xs flex items-start gap-2 font-normal ${
                        checked
                          ? ''
                          : 'bg-[var(--atax-theme-canvas)] border-[var(--atax-theme-grid)] hover:border-[var(--atax-theme-node-border)]'
                      }`}
                    >
                      <span
                        className={`mt-0.5 w-3.5 h-3.5 rounded-xs border flex items-center justify-center shrink-0 ${
                          checked
                            ? 'bg-[var(--atax-theme-accent)] border-[var(--atax-theme-accent)] text-[var(--atax-theme-canvas)]'
                            : 'border-[var(--atax-theme-node-border)]'
                        }`}
                      >
                        {checked && <Check className="w-2.5 h-2.5" />}
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="text-xs font-medium text-[var(--atax-theme-text)] truncate">
                          {cand.label}
                        </div>
                        {cand.detail && (
                          <div className="font-mono text-[10px] text-[var(--atax-theme-text-muted)] truncate">
                            {cand.detail}
                          </div>
                        )}
                        {(cand.inputs.length > 0 || cand.outputs.length > 0) && (
                          <div className="font-mono text-[9px] text-[var(--atax-theme-text-muted)] truncate">
                            {cand.inputs.length > 0 ? `in: ${cand.inputs.join(', ')}` : ''}{' '}
                            {cand.outputs.length > 0 ? `out: ${cand.outputs.join(', ')}` : ''}
                          </div>
                        )}
                      </div>
                    </Button>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--atax-theme-grid)]">
                <IconButton
                  label="Cancel"
                  size="iconSm"
                  variant="ghost"
                  themeSurface={false}
                  onClick={() => setSplitDialog(null)}
                  className="border-[var(--atax-theme-node-border)]"
                >
                  <X className="w-3.5 h-3.5" />
                </IconButton>
                <IconButton
                  label={`Add ${selectedCandidateIds.length} node(s)`}
                  size="iconSm"
                  variant="softAccent"
                  themeSurface={false}
                  disabled={selectedCandidateIds.length === 0}
                  onClick={() => spawnAspectFromDialog(selectedCandidateIds)}
                >
                  <Check className="w-3.5 h-3.5" />
                </IconButton>
              </div>
            </Surface>
          )}
        </div>

        {/* Right Inspector Panel */}
        {(selectedCapNode ||
          selectedAspectNode ||
          selectedSubWorkflowNode ||
          selectedBranchNode ||
          selectedEdge) && (
          <aside data-theme-surface="panel" className="w-80 border-l border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text)] p-4 overflow-y-auto space-y-3">
            {selectedCapNode && (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-[var(--atax-theme-grid)] pb-2">
                  <Cpu className="w-4 h-4 text-[var(--atax-theme-accent)]" aria-hidden="true" />
                  <IconButton
                    label="Remove capability node"
                    title="Remove node"
                    size="icon2xs"
                    variant="ghost"
                    onClick={() => handleDeleteNode(selectedCapNode.id)}
                    className="hover:text-[#F87171]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </IconButton>
                </div>
                <div className="space-y-0.5">
                  <div className="font-display text-sm font-bold text-[var(--atax-theme-text)]">
                    {selectedCapNode.label}
                  </div>
                  <div className="font-mono text-[11px] text-[var(--atax-theme-text-muted)]">
                    {selectedCapNode.capabilitySlug}
                  </div>
                </div>
                {(() => {
                  const cap = capabilitiesBySlug.get(selectedCapNode.capabilitySlug);
                  if (!cap) return null;
                  const defEp =
                    cap.definitionEndpoint ||
                    (cap.endpoints || []).find(
                      (ep) => ep.endpointRole === 'definition' || ep.slug === 'definition'
                    );
                  const actionEps = (cap.endpoints || []).filter(
                    (ep) => ep.endpointRole !== 'definition' && ep.slug !== 'definition'
                  );
                  return (
                    <div className="space-y-2.5 text-xs text-[var(--atax-theme-text-muted)]">
                      {(defEp?.skillMd || cap.description) && (
                        <p className="leading-snug font-mono text-[11px] whitespace-pre-wrap">
                          {defEp?.skillMd || cap.description}
                        </p>
                      )}
                      <div className="pt-2 border-t border-[var(--atax-theme-grid)] space-y-1.5">
                        <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                          Endpoints ({actionEps.length})
                        </div>
                        {actionEps.length === 0 ? (
                          <div className="font-mono text-[11px] opacity-75">
                            Definition only
                          </div>
                        ) : (
                          <div className="space-y-1">
                            {actionEps.map((ep) => {
                              const kind = ep.executionKind || (ep.urlTemplate ? 'api' : 'none');
                              return (
                                <div
                                  key={ep.id || ep.slug}
                                  className="flex items-center justify-between gap-2 px-2 py-1 rounded-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)]"
                                >
                                  <span className="truncate text-[11px] text-[var(--atax-theme-text)]">
                                    {ep.name}
                                  </span>
                                  <span className="font-mono text-[9px] uppercase text-[var(--atax-theme-accent)] shrink-0">
                                    {kind === 'none' ? 'skill' : kind}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}
                {renderWorkflowNodeIconPicker(selectedCapNode.id, 'capability')}
              </>
            )}

            {selectedAspectNode && (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-[var(--atax-theme-grid)] pb-2">
                  {selectedAspectNode.aspectKind === 'skills' ? (
                    <BookOpen className="w-4 h-4 text-[#C084FC]" aria-hidden="true" />
                  ) : selectedAspectNode.aspectKind === 'scripts' ? (
                    <Terminal className="w-4 h-4 text-[#38BDF8]" aria-hidden="true" />
                  ) : selectedAspectNode.aspectKind === 'repo' ? (
                    <FolderGit2 className="w-4 h-4 text-[#F59E0B]" aria-hidden="true" />
                  ) : selectedAspectNode.aspectKind === 'api' ? (
                    <Globe className="w-4 h-4 text-[#DF6B3B]" aria-hidden="true" />
                  ) : (
                    <Server className="w-4 h-4 text-[#10B981]" aria-hidden="true" />
                  )}
                  <IconButton
                    label="Remove aspect node"
                    title="Remove node"
                    size="icon2xs"
                    variant="ghost"
                    onClick={() => handleDeleteNode(selectedAspectNode.id)}
                    className="hover:text-[#F87171]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </IconButton>
                </div>
                <div className="space-y-0.5">
                  <div className="font-display text-sm font-bold text-[var(--atax-theme-text)]">
                    {selectedAspectNode.title}
                  </div>
                  <div className="font-mono text-[11px] text-[var(--atax-theme-text-muted)]">
                    {selectedAspectNode.capabilitySlug}
                  </div>
                </div>
                {selectedAspectNode.inputs.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {selectedAspectNode.inputs.map((inp) => (
                      <span
                        key={inp}
                        className="font-mono text-[10px] px-1.5 py-0.5 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] rounded-xs"
                      >
                        {inp}
                      </span>
                    ))}
                  </div>
                )}
                {selectedAspectNode.outputs.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {selectedAspectNode.outputs.map((out) => (
                      <span
                        key={out}
                        className="font-mono text-[10px] px-1.5 py-0.5 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] rounded-xs"
                      >
                        {out}
                      </span>
                    ))}
                  </div>
                )}
                <div className="space-y-2 pt-2 border-t border-[var(--atax-theme-grid)]">
                  {selectedAspectNode.selectedItems.map((item) => (
                    <div
                      key={item.id}
                      className="bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-grid)] p-2 rounded-xs space-y-1"
                    >
                      <div className="text-xs font-semibold text-[var(--atax-theme-text)]">{item.label}</div>
                      {item.detail && (
                        <div className="font-mono text-[10px] text-[var(--atax-theme-text-muted)] break-all">
                          {item.detail}
                        </div>
                      )}
                      {item.text && (
                        <pre className="whitespace-pre-wrap font-mono text-[10px] text-[var(--atax-theme-text-muted)] max-h-60 overflow-y-auto pt-1">
                          {item.text}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
                {renderWorkflowNodeIconPicker(
                  selectedAspectNode.id,
                  'capability_aspect',
                  selectedAspectNode.aspectKind === 'mcp'
                    ? 'system-core'
                    : selectedAspectNode.aspectKind === 'api'
                      ? 'vision-beacon'
                      : selectedAspectNode.aspectKind === 'scripts'
                        ? 'flame-forge'
                        : selectedAspectNode.aspectKind === 'repo'
                          ? 'gear-engine'
                          : 'magic-orb'
                )}
              </>
            )}

            {selectedSubWorkflowNode && (() => {
              const targetWf = workflowsById.get(selectedSubWorkflowNode.targetWorkflowId);
              const allCapsSnapshot = [
                ...loadWorkflowCapabilityNodes().filter((n) => n.workflowId !== workflow.id),
                ...capNodes,
              ];
              const allAspectsSnapshot = [
                ...loadWorkflowAspectNodes().filter((n) => n.workflowId !== workflow.id),
                ...aspectNodes,
              ];
              const summary = deriveSubWorkflowPorts({
                targetWorkflowId: selectedSubWorkflowNode.targetWorkflowId,
                capNodes: allCapsSnapshot,
                aspectNodes: allAspectsSnapshot,
                subWorkflowNodes: allSubWorkflowNodesLive,
                capabilitiesBySlug,
              });
              return (
                <>
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--atax-theme-grid)] pb-2">
                    <Workflow className="w-4 h-4 text-[#A78BFA]" aria-hidden="true" />
                    <IconButton
                      label="Remove sub-workflow node"
                      title="Remove node"
                      size="icon2xs"
                      variant="ghost"
                      onClick={() => handleDeleteNode(selectedSubWorkflowNode.id)}
                      className="hover:text-[#F87171]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </IconButton>
                  </div>
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <StatusLed status={targetWf?.status} size="sm" />
                      <div className="font-display text-sm font-bold text-[var(--atax-theme-text)] truncate">
                        {targetWf?.name || selectedSubWorkflowNode.label}
                      </div>
                    </div>
                    {targetWf?.description && (
                      <p className="text-xs text-[var(--atax-theme-text-muted)] leading-snug">{targetWf.description}</p>
                    )}
                  </div>
                  {summary.stepLabels.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {summary.stepLabels.map((step, i) => (
                        <span
                          key={`${step}-${i}`}
                          className="font-mono text-[10px] px-1.5 py-0.5 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] rounded-xs"
                        >
                          {step}
                        </span>
                      ))}
                    </div>
                  )}
                  {targetWf && (
                    <Button
                      variant="softAccent"
                      size="sm"
                      fullWidth
                      themeSurface={false}
                      aria-label={`Open sub-workflow ${targetWf.name}`}
                      title={`Open ${targetWf.name}`}
                      onClick={() => onOpenSubWorkflow(targetWf.id)}
                      className="p-2"
                    >
                      <ArrowUpRight className="w-4 h-4" />
                    </Button>
                  )}
                  {renderWorkflowNodeIconPicker(selectedSubWorkflowNode.id, 'sub_workflow')}
                </>
              );
            })()}

            {selectedBranchNode && (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-[var(--atax-theme-grid)] pb-2">
                  <GitBranch className="w-4 h-4 text-[var(--atax-theme-accent)]" aria-hidden="true" />
                  <IconButton
                    label="Remove node"
                    size="icon2xs"
                    variant="ghost"
                    onClick={() => handleDeleteNode(selectedBranchNode.id)}
                    className="hover:text-[#F87171]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </IconButton>
                </div>
                <div className="space-y-2.5 text-xs">
                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Title</span>
                    <TextInput
                      type="text"
                      value={selectedBranchNode.title}
                      onChange={(e) =>
                        persistBranchingNodes((prev) =>
                          prev.map((b) =>
                            b.id === selectedBranchNode.id ? { ...b, title: e.target.value } : b
                          )
                        )
                      }
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Rule</span>
                    <TextInput
                      type="text"
                      value={selectedBranchNode.rule}
                      onChange={(e) =>
                        persistBranchingNodes((prev) =>
                          prev.map((b) =>
                            b.id === selectedBranchNode.id ? { ...b, rule: e.target.value } : b
                          )
                        )
                      }
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)]">Ports</span>
                    <TextInput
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
                      className="w-full px-2 py-1 rounded-xs text-xs"
                    />
                  </label>
                  {renderWorkflowNodeIconPicker(selectedBranchNode.id, selectedBranchNode.kind)}
                </div>
              </>
            )}

            {selectedEdge && (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-[var(--atax-theme-grid)] pb-2">
                  <ChevronRight className="w-4 h-4 text-[var(--atax-theme-accent)]" aria-hidden="true" />
                  <IconButton
                    label="Remove edge"
                    size="icon2xs"
                    variant="ghost"
                    onClick={() => {
                      persistCustomEdges((prev) => prev.filter((e) => e.id !== selectedEdge.id));
                      setSelectedEdgeId(null);
                    }}
                    className="hover:text-[#F87171]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </IconButton>
                </div>
                <TextInput
                  type="text"
                  aria-label="Edge label"
                  placeholder="Edge label"
                  value={selectedEdge.label || ''}
                  onChange={(e) =>
                    persistCustomEdges((prev) =>
                      prev.map((ce) =>
                        ce.id === selectedEdge.id ? { ...ce, label: e.target.value } : ce
                      )
                    )
                  }
                  className="w-full px-2 py-1 rounded-xs text-xs"
                />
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
  const [remoteWorkers, setRemoteWorkers] = useState<DiscoveredRemoteWorker[]>([]);
  const [workflowStack, setWorkflowStack] = useState<string[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null);
  const [detailWorkflow, setDetailWorkflow] = useState<WorkflowDefinition | null>(null);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [instantiatingSource, setInstantiatingSource] = useState<WorkflowDefinition | null>(null);
  const [instanceGoalTitle, setInstanceGoalTitle] = useState('');
  const [instanceNotice, setInstanceNotice] = useState<string | null>(null);

  const readWorkflowGraphSnapshot = useCallback((workflowId: string): WorkflowGraphSnapshot => {
    const scopeKey = `workflow:${workflowId}`;
    const readLocal = <T,>(key: string): T[] => {
      try {
        const raw = localStorage.getItem(key);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? (parsed as T[]) : [];
      } catch {
        return [];
      }
    };
    return {
      capNodes: loadWorkflowCapabilityNodes().filter((n) => n.workflowId === workflowId),
      aspectNodes: loadWorkflowAspectNodes().filter((n) => n.workflowId === workflowId),
      subWorkflowNodes: loadWorkflowSubWorkflowNodes().filter((n) => n.workflowId === workflowId),
      hydraNodes: readLocal(`atax_wf_hydra_nodes_${workflowId}`),
      fernaNodes: readLocal(`atax_wf_ferna_nodes_${workflowId}`),
      terraNodes: readLocal(`atax_wf_terra_nodes_${workflowId}`),
      brainNodes: readLocal(`atax_wf_brain_nodes_${workflowId}`),
      branchingNodes: loadBranchingNodes().filter((b) => b.scopeKey === scopeKey),
      stickyNotes: loadStickyNotes().filter((s) => s.scopeKey === scopeKey),
      groupBoxes: loadGroupingBoxes().filter((g) => g.scopeKey === scopeKey),
      customEdges: loadCustomEdges().filter((e) => e.scopeKey === scopeKey),
    };
  }, []);

  const persistWorkflowGraphSnapshot = useCallback((workflowId: string, snap: WorkflowGraphSnapshot) => {
    const scopeKey = `workflow:${workflowId}`;
    saveWorkflowCapabilityNodes([
      ...loadWorkflowCapabilityNodes().filter((n) => n.workflowId !== workflowId),
      ...snap.capNodes,
    ]);
    saveWorkflowAspectNodes([
      ...loadWorkflowAspectNodes().filter((n) => n.workflowId !== workflowId),
      ...snap.aspectNodes,
    ]);
    saveWorkflowSubWorkflowNodes([
      ...loadWorkflowSubWorkflowNodes().filter((n) => n.workflowId !== workflowId),
      ...snap.subWorkflowNodes,
    ]);
    saveBranchingNodes([
      ...loadBranchingNodes().filter((b) => b.scopeKey !== scopeKey),
      ...snap.branchingNodes,
    ]);
    saveStickyNotes([
      ...loadStickyNotes().filter((s) => s.scopeKey !== scopeKey),
      ...snap.stickyNotes,
    ]);
    saveGroupingBoxes([
      ...loadGroupingBoxes().filter((g) => g.scopeKey !== scopeKey),
      ...snap.groupBoxes,
    ]);
    saveCustomEdges([
      ...loadCustomEdges().filter((e) => e.scopeKey !== scopeKey),
      ...snap.customEdges,
    ]);
    try {
      localStorage.setItem(`atax_wf_hydra_nodes_${workflowId}`, JSON.stringify(snap.hydraNodes));
      localStorage.setItem(`atax_wf_ferna_nodes_${workflowId}`, JSON.stringify(snap.fernaNodes));
      localStorage.setItem(`atax_wf_terra_nodes_${workflowId}`, JSON.stringify(snap.terraNodes));
      localStorage.setItem(`atax_wf_brain_nodes_${workflowId}`, JSON.stringify(snap.brainNodes));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const fetchCapabilitiesAndState = useCallback(
    async (signal?: AbortSignal) => {
      onLoadingChange?.(true);
      try {
        const [capRes, remoteRes] = await Promise.all([
          fetch('/api/substrate/capabilities', { signal }),
          fetch('/api/remote', { signal }).catch(() => null),
          pullVisualStateFromServer(),
        ]);
        if (capRes.ok) {
          const payload = (await capRes.json()) as Partial<CapabilitiesSubstrateResponse>;
          setCapabilities(Array.isArray(payload.capabilities) ? payload.capabilities : []);
        }
        if (remoteRes && remoteRes.ok) {
          const remotePayload = (await remoteRes.json()) as { remoteWorkers?: DiscoveredRemoteWorker[] };
          setRemoteWorkers(Array.isArray(remotePayload.remoteWorkers) ? remotePayload.remoteWorkers : []);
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

  const workflowTrail = useMemo(
    () =>
      workflowStack
        .map((id) => workflows.find((w) => w.id === id))
        .filter((w): w is WorkflowDefinition => Boolean(w)),
    [workflowStack, workflows]
  );

  const activeWorkflow =
    workflowTrail.length > 0 ? workflowTrail[workflowTrail.length - 1] : null;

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
    setWorkflowStack([created.id]);
  };

  const handleDeleteWorkflow = (id: string, event: React.MouseEvent) => {
    event.stopPropagation();
    const next = workflows.filter((w) => w.id !== id);
    setWorkflows(next);
    saveWorkflows(next);
    saveWorkflowCapabilityNodes(loadWorkflowCapabilityNodes().filter((n) => n.workflowId !== id));
    saveWorkflowAspectNodes(loadWorkflowAspectNodes().filter((n) => n.workflowId !== id));

    const cascaded = cascadeDeleteWorkflowSubNodes({
      deletedWorkflowId: id,
      subWorkflowNodes: loadWorkflowSubWorkflowNodes(),
      customEdges: loadCustomEdges(),
    });
    saveWorkflowSubWorkflowNodes(cascaded.subWorkflowNodes);
    saveCustomEdges(cascaded.customEdges);

    const scopeKey = `workflow:${id}`;
    saveBranchingNodes(loadBranchingNodes().filter((b) => b.scopeKey !== scopeKey));
    saveStickyNotes(loadStickyNotes().filter((s) => s.scopeKey !== scopeKey));
    saveGroupingBoxes(loadGroupingBoxes().filter((g) => g.scopeKey !== scopeKey));
    setWorkflowStack((prev) => prev.filter((wfId) => wfId !== id));
  };

  if (activeWorkflow) {
    return (
      <ReactFlowProvider>
        <WorkflowCanvas
          key={activeWorkflow.id}
          workflow={activeWorkflow}
          allWorkflows={workflows}
          capabilities={capabilities}
          remoteWorkers={remoteWorkers}
          workflowTrail={workflowTrail}
          onBackToGrid={() => setWorkflowStack([])}
          onNavigateToTrailIndex={(idx) =>
            setWorkflowStack((prev) => prev.slice(0, idx + 1))
          }
          onOpenSubWorkflow={(targetWorkflowId) =>
            setWorkflowStack((prev) =>
              prev[prev.length - 1] === targetWorkflowId
                ? prev
                : [...prev, targetWorkflowId]
            )
          }
          onUpdateWorkflow={(updated) => {
            const next = workflows.map((w) => (w.id === updated.id ? updated : w));
            setWorkflows(next);
            saveWorkflows(next);
          }}
          onSaveBackToPreset={(instanceSnapshot) => {
            const sourceId = activeWorkflow.provenance?.sourceWorkflowId;
            const sourceWf = sourceId ? workflows.find((w) => w.id === sourceId) : null;
            if (!sourceWf) return;
            const res = saveGoalInstanceBackToPreset({
              instanceWorkflow: activeWorkflow,
              sourceWorkflow: sourceWf,
              instanceSnapshot,
            });
            persistWorkflowGraphSnapshot(sourceWf.id, res.updatedSourceSnapshot);
            const next = workflows.map((w) => {
              if (w.id === res.updatedSourceWorkflow.id) return res.updatedSourceWorkflow;
              if (w.id === res.updatedInstanceWorkflow.id) return res.updatedInstanceWorkflow;
              return w;
            });
            setWorkflows(next);
            saveWorkflows(next);
            setInstanceNotice(
              `Saved "${activeWorkflow.name}" back to reusable preset "${res.updatedSourceWorkflow.name}" (rev ${res.updatedSourceWorkflow.revision}).`
            );
          }}
          onPromoteToNewReusable={(instanceSnapshot) => {
            const res = promoteGoalInstanceToNewReusableWorkflow({
              instanceWorkflow: activeWorkflow,
              newName: `${activeWorkflow.name} (Preset)`,
              instanceSnapshot,
            });
            persistWorkflowGraphSnapshot(res.newReusableWorkflow.id, res.newReusableSnapshot);
            const next = [...workflows, res.newReusableWorkflow];
            setWorkflows(next);
            saveWorkflows(next);
            setInstanceNotice(
              `Created reusable Techne Workflow "${res.newReusableWorkflow.name}" from Goal instance.`
            );
          }}
        />
      </ReactFlowProvider>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4 border-b border-[var(--atax-theme-grid)] pb-4">
        <div>
          <h2 className="atax-text-h1 tracking-tight text-[var(--atax-theme-text)]">
            Techne · Workflows
          </h2>
          <p className="text-xs font-mono text-[var(--atax-theme-text-muted)] mt-0.5">
            Goal → Workflow Nodes → Workflow Node Graph → Graph Nodes
          </p>
        </div>

        <IconButton
          label="Create workflow"
          size="icon"
          variant="softAccent"
          themeSurface="button"
          onClick={() => setCreating((v) => !v)}
        >
          <Plus className="w-4 h-4" />
        </IconButton>
      </div>

      {creating && (
        <form
          onSubmit={handleCreateWorkflow}
          data-theme-surface="panel"
          className="bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-accent)] p-4 rounded-sm space-y-3 max-w-xl"
        >
          <div className="atax-text-label font-bold text-[var(--atax-theme-accent)]">
            Create Workflow
          </div>
          <TextInput
            type="text"
            required
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Workflow name (e.g. PR Release Pipeline)"
            className="w-full text-sm px-3 py-2 rounded-xs"
          />
          <TextInput
            type="text"
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
            placeholder="Short description (optional)"
            className="w-full text-xs px-3 py-2 rounded-xs"
          />
          <div className="flex items-center justify-end gap-2">
            <IconButton
              label="Cancel"
              size="icon"
              variant="ghost"
              themeSurface={false}
              onClick={() => setCreating(false)}
              className="border-[var(--atax-theme-node-border)]"
            >
              <X className="w-4 h-4" />
            </IconButton>
            <Button
              type="submit"
              variant="softAccent"
              size="icon"
              themeSurface={false}
              aria-label="Create and open workflow"
              title="Create & Open"
            >
              <Check className="w-4 h-4" />
            </Button>
          </div>
        </form>
      )}

      <TemporaryWorkflowsSection
        refreshTick={refreshTick}
        onPromoteWorkflow={(twf) => {
          const promoted = createWorkflowDefinition(
            twf.name || twf.id,
            twf.description || `Promoted from temporary workflow ${twf.id}`
          );
          const next = [...workflows, promoted];
          setWorkflows(next);
          saveWorkflows(next);
          setWorkflowStack([promoted.id]);
        }}
      />

      {instanceNotice && (
        <div
          data-testid="workflow-instance-notice"
          className="flex items-center justify-between gap-2 rounded-xs border border-violet-600/60 bg-violet-950/40 px-3 py-2 text-xs font-mono text-violet-200"
        >
          <span>{instanceNotice}</span>
          <button
            type="button"
            onClick={() => setInstanceNotice(null)}
            className="text-violet-300 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {instantiatingSource && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const goalLabel = instanceGoalTitle.trim() || 'Active Goal';
            const goalId = `goal-${goalLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'default'}`;
            const sourceSnap = readWorkflowGraphSnapshot(instantiatingSource.id);
            const { instanceWorkflow, instanceSnapshot } = instantiateWorkflowForGoal({
              sourceWorkflow: instantiatingSource,
              goalId,
              goalTitle: goalLabel,
              sourceSnapshot: sourceSnap,
            });
            persistWorkflowGraphSnapshot(instanceWorkflow.id, instanceSnapshot);
            const next = [...workflows, instanceWorkflow];
            setWorkflows(next);
            saveWorkflows(next);
            setInstantiatingSource(null);
            setInstanceGoalTitle('');
            setInstanceNotice(
              `Instantiated Goal Workflow Node "${instanceWorkflow.name}" from "${instantiatingSource.name}" (rev ${instantiatingSource.revision ?? 1}). Edits remain isolated from the source preset.`
            );
            setWorkflowStack([instanceWorkflow.id]);
          }}
          data-testid="instantiate-goal-workflow-form"
          className="bg-[var(--atax-theme-canvas-panel)] border border-violet-500/70 p-4 rounded-sm space-y-3 max-w-xl"
        >
          <div className="text-xs font-mono font-bold uppercase text-violet-300">
            Instantiate Reusable Workflow for Goal
          </div>
          <div className="text-xs text-[var(--atax-theme-text-muted)]">
            Source preset: <span className="text-[var(--atax-theme-text)] font-semibold">{instantiatingSource.name}</span> (rev {instantiatingSource.revision ?? 1}). Editing the Goal instance will not mutate the reusable preset unless explicitly saved back.
          </div>
          <TextInput
            type="text"
            required
            value={instanceGoalTitle}
            onChange={(e) => setInstanceGoalTitle(e.target.value)}
            placeholder="Target Goal name or ID (e.g. Q4 Release Goal)"
            className="w-full text-xs px-3 py-2 rounded-xs"
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                setInstantiatingSource(null);
                setInstanceGoalTitle('');
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="softAccent" size="xs">
              <GitFork className="w-3.5 h-3.5 mr-1" />
              Create Goal Instance
            </Button>
          </div>
        </form>
      )}

      {workflows.some(isGoalWorkflowInstance) && (
        <section aria-label="Goal Workflow Instances" data-testid="goal-workflow-instances-section" className="space-y-3">
          <div className="flex items-center gap-2">
            <GitFork className="w-4 h-4 text-violet-400" aria-hidden="true" />
            <h3 className="atax-text-label font-semibold uppercase tracking-wider text-[var(--atax-theme-text)]">
              Goal Workflow Instances
            </h3>
            <span className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
              independently editable · {workflows.filter(isGoalWorkflowInstance).length}
            </span>
          </div>
          <Surface variant="section" className="border-[var(--atax-theme-grid)] p-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {workflows.filter(isGoalWorkflowInstance).map((inst) => (
                <div
                  key={inst.id}
                  onClick={() => setWorkflowStack([inst.id])}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setWorkflowStack([inst.id]);
                  }}
                  className="rounded-xs border border-violet-700/50 bg-[var(--atax-theme-canvas-panel-strong)] hover:border-violet-400 p-3 space-y-1.5 cursor-pointer transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-xs bg-violet-950/70 text-violet-200 border border-violet-700/60">
                      Goal: {inst.goalTitle || inst.goalId}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <StatusLed status={inst.status} size="sm" />
                      <button
                        type="button"
                        aria-label={`Delete workflow instance ${inst.name}`}
                        onClick={(e) => handleDeleteWorkflow(inst.id, e)}
                        className="p-0.5 text-[var(--atax-theme-text-muted)] hover:text-[#B91C1C] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <div className="text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
                    {inst.name}
                  </div>
                  {inst.provenance && (
                    <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)] truncate">
                      From {inst.provenance.sourceWorkflowName} (rev {inst.provenance.sourceWorkflowRevision})
                      {inst.provenance.locallyModified ? ' · Modified locally' : ''}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Surface>
        </section>
      )}

      <section aria-label="Saved Workflows" className="space-y-3">
        <div className="flex items-center gap-2">
          <Workflow className="w-4 h-4 text-[var(--atax-theme-accent)]" aria-hidden="true" />
          <h3 className="atax-text-label font-semibold uppercase tracking-wider text-[var(--atax-theme-text)]">
            Reusable Workflows
          </h3>
          <span className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
            Techne presets · {workflows.filter(isReusableWorkflow).length}
          </span>
        </div>

      {workflows.filter(isReusableWorkflow).length === 0 ? (
        <Surface variant="section" themeSurface={false} className="p-12 flex flex-col items-center justify-center gap-3">
          <Workflow className="w-10 h-10 text-[var(--atax-theme-accent)]" aria-hidden="true" />
          <div className="font-display text-base font-semibold text-[var(--atax-theme-text)]">
            No Workflows Yet
          </div>
          <IconButton
            label="Create first workflow"
            title="Create workflow"
            size="iconLg"
            variant="softAccent"
            themeSurface={false}
            onClick={() => setCreating(true)}
          >
            <Plus className="w-5 h-5" />
          </IconButton>
        </Surface>
      ) : (
        <ConstellationTileGrid
          ariaLabel="Workflows Constellation Menu"
          canvasTitle="Reusable Workflows"
          canvasSubtitle="Hover any node for details & quick actions · Double-click to inspect & edit"
          canvasTestId="workflows-constellation-canvas"
          selectedItemId={selectedWorkflowId}
          onReorder={(reorderedIds) => {
            const byId = new Map(workflows.map((w) => [w.id, w]));
            const next = reorderedIds
              .map((id) => byId.get(id))
              .filter((w): w is WorkflowDefinition => Boolean(w));
            setWorkflows(next);
            saveWorkflows(next);
          }}
          groups={(() => {
            const map = new Map<string, {
              id: string;
              label: string;
              subtitle?: string;
              motif: 'flow';
              tone: 'primary' | 'secondary' | 'accent';
              items: Array<{
                id: string;
                title: string;
                shortLabel: string;
                subtitle?: string;
                description?: string;
                statusLabel?: string;
                meta?: string;
                icon: React.ReactNode;
                selected: boolean;
                ariaLabel: string;
                detailBody: React.ReactNode;
                onClick: () => void;
                onDoubleClick: () => void;
              }>;
              onAdd?: () => void;
              addLabel?: string;
            }>();
            for (const wf of workflows.filter(isReusableWorkflow)) {
              const modKey = wf.ownerModule || 'general';
              let group = map.get(modKey);
              if (!group) {
                group = {
                  id: modKey,
                  label: wf.ownerModule || 'General workflows',
                  subtitle: 'Workflow Constellation',
                  motif: 'flow',
                  tone: map.size % 3 === 1 ? 'secondary' : map.size % 3 === 2 ? 'accent' : 'primary',
                  items: [],
                };
                map.set(modKey, group);
              }
              const shortLabel = wf.name.length > 15 ? `${wf.name.slice(0, 14).trim()}…` : wf.name;
              group.items.push({
                id: wf.id,
                title: wf.name,
                shortLabel,
                subtitle: wf.ownerModule || 'Workflow',
                description: wf.description || `Reusable ${wf.ownerModule || 'Techne'} workflow.`,
                statusLabel: wf.status,
                meta: wf.revision ? `rev ${wf.revision}${wf.scope ? ` · ${wf.scope}` : ''}` : (wf.scope || 'Reusable workflow'),
                icon: <Workflow className="w-5 h-5" aria-hidden="true" />,
                selected: selectedWorkflowId === wf.id,
                ariaLabel: `Workflow ${wf.name}`,
                detailBody: (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInstantiatingSource(wf);
                        setInstanceGoalTitle('');
                      }}
                      className="inline-flex items-center gap-1 rounded border border-violet-400/40 bg-violet-500/15 px-2 py-0.5 font-mono text-[10px] text-violet-100 hover:bg-violet-500/25 cursor-pointer"
                    >
                      <GitFork className="w-2.5 h-2.5" aria-hidden="true" />
                      Instantiate
                    </button>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteWorkflow(wf.id, e)}
                      className="inline-flex items-center gap-1 rounded border border-red-400/40 bg-red-500/15 px-2 py-0.5 font-mono text-[10px] text-red-100 hover:bg-red-500/25 cursor-pointer"
                    >
                      <Trash2 className="w-2.5 h-2.5" aria-hidden="true" />
                      Delete
                    </button>
                  </div>
                ),
                onClick: () => setSelectedWorkflowId(wf.id),
                onDoubleClick: () => setDetailWorkflow(wf),
              });
            }
            const result = [...map.values()];
            if (result.length > 0) {
              result[0].onAdd = () => setCreating(true);
              result[0].addLabel = 'New workflow';
            }
            return result;
          })()}
        />
      )}
      {detailWorkflow && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
          onClick={() => setDetailWorkflow(null)}
        >
          <Surface
            variant="panel"
            role="dialog"
            aria-modal="true"
            aria-label={`Workflow details for ${detailWorkflow.name}`}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-xl max-h-[90vh] overflow-y-auto border border-[var(--atax-theme-node-border)]"
          >
            <div className="flex items-start justify-between gap-4 border-b border-[var(--atax-theme-node-border)] px-5 py-4">
              <div className="min-w-0">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Reusable workflow</div>
                <h2 className="atax-text-h2 mt-1 text-[var(--atax-theme-text)]">{detailWorkflow.name}</h2>
                <p className="mt-2 text-xs leading-relaxed text-[var(--atax-theme-text-muted)]">{detailWorkflow.description || 'No description provided.'}</p>
              </div>
              <Button variant="secondary" size="iconSm" aria-label="Close workflow details" onClick={() => setDetailWorkflow(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <dl className="grid grid-cols-1 gap-3 px-5 py-4 sm:grid-cols-2">
              {[
                ['Status', detailWorkflow.status],
                ['Revision', String(detailWorkflow.revision ?? 1)],
                ['Scope', detailWorkflow.scope || 'workspace'],
                ['Owner module', detailWorkflow.ownerModule || '—'],
                ['Kind', detailWorkflow.kind || 'saved'],
                ['Goal', detailWorkflow.goalTitle || detailWorkflow.goalId || '—'],
                ['Last run', detailWorkflow.lastRunId || '—'],
                ['Created', detailWorkflow.createdAt],
                ['Updated', detailWorkflow.updatedAt],
                ['Expires', detailWorkflow.expiresAt || '—'],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] px-3 py-2">
                  <dt className="text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)]">{label}</dt>
                  <dd className="mt-1 break-words text-xs text-[var(--atax-theme-text)]">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--atax-theme-node-border)] px-5 py-4">
              <Button variant="secondary" onClick={() => {
                setInstantiatingSource(detailWorkflow);
                setInstanceGoalTitle('');
                setDetailWorkflow(null);
              }}>
                <GitFork className="mr-2 h-4 w-4" /> Instantiate for Goal
              </Button>
              <Button variant="secondary" onClick={() => {
                const workflowId = detailWorkflow.id;
                setDetailWorkflow(null);
                setWorkflowStack([workflowId]);
              }}>
                <Workflow className="mr-2 h-4 w-4" /> Open workflow
              </Button>
              <Button variant="ghost" onClick={() => {
                handleDeleteWorkflow(detailWorkflow.id, { stopPropagation() {} } as React.MouseEvent);
                setDetailWorkflow(null);
              }} className="text-rose-400 hover:text-rose-300">
                <Trash2 className="mr-2 h-4 w-4" /> Delete
              </Button>
            </div>
          </Surface>
        </div>
      )}
      </section>
    </div>
  );
}
