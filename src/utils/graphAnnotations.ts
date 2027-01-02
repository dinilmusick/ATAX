import type {
  AttachedCapabilityItem,
  BranchingNodeItem,
  BranchingNodeKind,
  CustomDomainNodeItem,
  BrokenProximityEdgeRecord,
  CustomEdgeItem,
  EvalNodeItem,
  FieldBreakDirection,
  FieldBreakNodeItem,
  FieldPieceSpec,
  GoalGraphNodeData,
  GroupingBoxItem,
  NodeColorPreferences,
  NodeDeadlineOverride,
  NodeIconPreferences,
  NodeTypeKey,
  ObjectVariableItem,
  ObjectVariableOperation,
  PortDataType,
  SavedNodePositionsMap,
  ScriptNodeItem,
  StickyNoteItem,
  StickyNoteType,
  TaskChecklistStepItem,
  TaskChecklistStepLink,
  TaskExecutionActorType,
  VariableScopeLevel,
  WorkflowAspectNodeItem,
  WorkflowCapabilityNodeItem,
  WorkflowDefinition,
  WorkflowSubWorkflowNodeItem,
} from '../types/substrate';
import {
  loadSavedViewports,
  saveSavedViewportsMap,
} from './graphViewport';
import { createDefaultPortFields } from './graphFields';
import { DEFAULT_NODE_SPRITE_ICONS } from './spriteIcons';

import { clampPastelColor, hslToHex, MAX_THEME_SATURATION } from '../theme/themeColors';
import { mergeStickyNotesForSync } from './stickyNoteSync';
import { unwrapVisualStatePayload } from './constellationData';

export const DEFAULT_NODE_BODY_COLORS: Record<NodeTypeKey, string> = {
  vision: hslToHex(162, 24, 15),
  goal: hslToHex(34, 24, 15),
  task: hslToHex(214, 24, 15),
  agent_task: hslToHex(228, 24, 16),
  human_task: hslToHex(24, 24, 16),
  system: hslToHex(12, 22, 15),
  subsystem: hslToHex(256, 22, 16),
  capability: hslToHex(274, 20, 15),
  attached_capability: hslToHex(292, 22, 16),
  capability_aspect: hslToHex(196, 22, 15),
  sub_workflow: hslToHex(242, 22, 17),
  object_variable: hslToHex(178, 24, 15),
  field_break: hslToHex(206, 24, 17),
  eval_node: hslToHex(314, 22, 16),
  multi_in_single_out: hslToHex(142, 22, 16),
  single_in_multi_out: hslToHex(348, 24, 15),
  fan_out: hslToHex(96, 22, 15),
  script_node: hslToHex(156, 20, 13),
  task_checklist: hslToHex(266, 22, 14),
};

export const NODE_COLOR_PRESETS: Array<{ label: string; color: string }> = [
  { label: 'Sage Mist', color: clampPastelColor('#0A2920', MAX_THEME_SATURATION) },
  { label: 'Muted Oat', color: clampPastelColor('#2E1A05', MAX_THEME_SATURATION) },
  { label: 'Slate Cobalt', color: clampPastelColor('#0D1E36', MAX_THEME_SATURATION) },
  { label: 'Dusty Clay', color: clampPastelColor('#24130E', MAX_THEME_SATURATION) },
  { label: 'Soft Plum', color: clampPastelColor('#1E1233', MAX_THEME_SATURATION) },
  { label: 'Muted Rose', color: clampPastelColor('#331016', MAX_THEME_SATURATION) },
  { label: 'Seafoam Slate', color: clampPastelColor('#0B2A30', MAX_THEME_SATURATION) },
  { label: 'Moss Mist', color: clampPastelColor('#162712', MAX_THEME_SATURATION) },
  { label: 'Pastel Sage', color: hslToHex(94, 18, 86) },
  { label: 'Pastel Linen', color: hslToHex(36, 22, 84) },
];

export const STICKY_NOTE_COLORS: Array<{ label: string; hex: string }> = [
  { label: 'Butter', hex: hslToHex(52, 32, 84) },
  { label: 'Mint', hex: hslToHex(144, 30, 84) },
  { label: 'Sky', hex: hslToHex(202, 32, 85) },
  { label: 'Peach', hex: hslToHex(28, 32, 85) },
  { label: 'Blush', hex: hslToHex(350, 32, 86) },
];

export const GROUP_BOX_COLORS: Array<{ label: string; hex: string }> = [
  { label: 'Terracotta', hex: hslToHex(16, 34, 62) },
  { label: 'Sage', hex: hslToHex(156, 32, 60) },
  { label: 'Ochre', hex: hslToHex(38, 34, 62) },
  { label: 'Periwinkle', hex: hslToHex(204, 34, 64) },
  { label: 'Lavender', hex: hslToHex(262, 32, 66) },
];

const STORAGE_KEYS = {
  colors: 'atax.nodeColors.v1',
  icons: 'atax.nodeIcons.v1',
  stickyNotes: 'atax.stickyNotes.v1',
  customAccountGroups: 'atax.customAccountGroups.v1',
  groupBoxes: 'atax.groupBoxes.v1',
  deadlines: 'atax.nodeDeadlines.v1',
  branchingNodes: 'atax.branchingNodes.v1',
  customDomainNodes: 'atax.customDomainNodes.v1',
  objectVariables: 'atax.objectVariables.v1',
  fieldBreakNodes: 'atax.fieldBreakNodes.v1',
  evalNodes: 'atax.evalNodes.v1',
  customEdges: 'atax.customEdges.v1',
  dismissedEdges: 'atax.dismissedEdges.v1',
  dismissedAutoCaps: 'atax.dismissedAutoCaps.v1',
  brokenProximityEdges: 'atax.brokenProximityEdges.v1',
  autoConnectProximity: 'atax.autoConnectProximity.v1',
  savedPositions: 'atax.nodePositions.v1',
  workflows: 'atax.workflows.v1',
  workflowCapabilityNodes: 'atax.workflowCapabilityNodes.v1',
  workflowAspectNodes: 'atax.workflowAspectNodes.v1',
  workflowSubWorkflowNodes: 'atax.workflowSubWorkflowNodes.v1',
  nodePortSchemas: 'atax.nodePortSchemas.v1',
  attachedCapabilities: 'atax.attachedCapabilities.v1',
  scriptNodes: 'atax.scriptNodes.v1',
  taskSteps: 'atax.taskSteps.v1',
};

function canUseStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function readJsonFromStorage<T>(key: string, fallback: T): T {
  if (!canUseStorage()) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncDirtyVersion = 0;
let syncAckedVersion = 0;
let syncLifecycleInstalled = false;
const pendingDeletedStickyIds = new Set<string>();

function buildVisualStatePayload(): Record<string, unknown> {
  return {
    stickyNotes: loadStickyNotes(),
    customAccountGroups: readJsonFromStorage<unknown[]>(STORAGE_KEYS.customAccountGroups, []),
    groupBoxes: loadGroupingBoxes(),
    branchingNodes: loadBranchingNodes(),
    customDomainNodes: loadCustomDomainNodes(),
    objectVariables: loadObjectVariables(),
    fieldBreakNodes: loadFieldBreakNodes(),
    evalNodes: loadEvalNodes(),
    customEdges: loadCustomEdges(),
    brokenProximityEdges: loadBrokenProximityEdges(),
    autoConnectProximity: loadAutoConnectProximity(),
    workflows: loadWorkflows(),
    workflowCapabilityNodes: loadWorkflowCapabilityNodes(),
    workflowAspectNodes: loadWorkflowAspectNodes(),
    workflowSubWorkflowNodes: loadWorkflowSubWorkflowNodes(),
    attachedCapabilities: loadAttachedCapabilities(),
    savedPositions: loadSavedNodePositions(),
    savedViewports: loadSavedViewports(),
    nodeColors: loadNodeColorPreferences(),
    nodeIcons: loadNodeIconPreferences(),
    deadlineOverrides: loadDeadlineOverrides(),
    nodePortSchemas: loadNodePortSchemas(),
    scriptNodes: loadScriptNodes(),
    taskSteps: loadTaskSteps(),
  };
}

function emitVisualStateSyncEvent(detail: { ok: boolean; persisted?: boolean; error?: string }): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('atax:visual-state-sync', { detail }));
  } catch {
    // ignore environments without CustomEvent
  }
}

export async function flushVisualStateSync(options?: { keepalive?: boolean }): Promise<boolean> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return false;
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  const versionToSend = syncDirtyVersion;
  try {
    const body = JSON.stringify(buildVisualStatePayload());
    const useKeepalive = Boolean(options?.keepalive && body.length < 60_000);
    const res = await fetch('/api/substrate/visual-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      ...(useKeepalive ? { keepalive: true } : {}),
    });
    if (!res.ok) {
      emitVisualStateSyncEvent({ ok: false, error: `HTTP ${res.status}` });
      return false;
    }
    const data = (await res.json().catch(() => ({}))) as { _persistence?: { supabasePersisted?: boolean; warning?: string } };
    if (versionToSend >= syncAckedVersion) {
      syncAckedVersion = versionToSend;
    }
    if (syncAckedVersion >= syncDirtyVersion) {
      pendingDeletedStickyIds.clear();
    }
    emitVisualStateSyncEvent({
      ok: true,
      persisted: data?._persistence?.supabasePersisted,
      ...(data?._persistence?.warning ? { error: data._persistence.warning } : {}),
    });
    return true;
  } catch (err) {
    emitVisualStateSyncEvent({
      ok: false,
      error: err instanceof Error ? err.message : 'Network error',
    });
    return false;
  }
}

function ensureSyncLifecycleListeners(): void {
  if (syncLifecycleInstalled || typeof window === 'undefined') return;
  syncLifecycleInstalled = true;
  const flushIfDirty = () => {
    if (syncDirtyVersion > syncAckedVersion) {
      void flushVisualStateSync({ keepalive: true });
    }
  };
  window.addEventListener('pagehide', flushIfDirty);
  window.addEventListener('beforeunload', flushIfDirty);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushIfDirty();
      }
    });
  }
}

export function syncVisualStateToServer(options?: { immediate?: boolean }): void {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return;
  ensureSyncLifecycleListeners();
  syncDirtyVersion += 1;
  if (options?.immediate) {
    void flushVisualStateSync();
    return;
  }
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    void flushVisualStateSync();
  }, 250);
}

export async function pullVisualStateFromServer(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return false;
  ensureSyncLifecycleListeners();
  const versionAtStart = syncDirtyVersion;
  try {
    const res = await fetch('/api/substrate/visual-state', { cache: 'no-store' });
    if (!res.ok) return false;
    const rawData = await res.json();
    const data = unwrapVisualStatePayload(rawData);
    if (!data) return false;

    const localIsDirty = syncDirtyVersion > syncAckedVersion || syncDirtyVersion !== versionAtStart;

    if (Array.isArray(data.stickyNotes)) {
      const mergedStickyNotes = mergeStickyNotesForSync(
        loadStickyNotes(),
        data.stickyNotes as StickyNoteItem[],
        {
          localIsDirty,
          deletedIds: pendingDeletedStickyIds,
        },
      );
      writeJsonToStorage(STORAGE_KEYS.stickyNotes, mergedStickyNotes, false);
    }
    if (localIsDirty) {
      // Preserve other unsynced local canvas edits; caller will flush shortly
      return true;
    }
    if (Array.isArray(data.customAccountGroups)) {
      writeJsonToStorage(STORAGE_KEYS.customAccountGroups, data.customAccountGroups, false);
    }
    if (Array.isArray(data.groupBoxes)) {
      writeJsonToStorage(STORAGE_KEYS.groupBoxes, data.groupBoxes, false);
    }
    if (Array.isArray(data.branchingNodes)) {
      writeJsonToStorage(STORAGE_KEYS.branchingNodes, data.branchingNodes, false);
    }
    if (Array.isArray(data.customDomainNodes)) {
      writeJsonToStorage(STORAGE_KEYS.customDomainNodes, data.customDomainNodes, false);
    }
    if (Array.isArray(data.objectVariables)) {
      writeJsonToStorage(
        STORAGE_KEYS.objectVariables,
        normalizeScopedVariables(data.objectVariables as ObjectVariableItem[]),
        false
      );
    }
    if (Array.isArray(data.fieldBreakNodes)) {
      writeJsonToStorage(STORAGE_KEYS.fieldBreakNodes, data.fieldBreakNodes, false);
    }
    if (Array.isArray(data.evalNodes)) {
      writeJsonToStorage(STORAGE_KEYS.evalNodes, data.evalNodes, false);
    }
    if (Array.isArray(data.customEdges)) {
      writeJsonToStorage(STORAGE_KEYS.customEdges, data.customEdges, false);
    }
    if (Array.isArray(data.brokenProximityEdges)) {
      writeJsonToStorage(STORAGE_KEYS.brokenProximityEdges, data.brokenProximityEdges, false);
    }
    if (typeof data.autoConnectProximity === 'boolean') {
      writeJsonToStorage(STORAGE_KEYS.autoConnectProximity, data.autoConnectProximity, false);
    }
    if (Array.isArray(data.workflows)) {
      writeJsonToStorage(STORAGE_KEYS.workflows, data.workflows, false);
    }
    if (Array.isArray(data.workflowCapabilityNodes)) {
      writeJsonToStorage(STORAGE_KEYS.workflowCapabilityNodes, data.workflowCapabilityNodes, false);
    }
    if (Array.isArray(data.workflowAspectNodes)) {
      writeJsonToStorage(STORAGE_KEYS.workflowAspectNodes, data.workflowAspectNodes, false);
    }
    if (Array.isArray(data.workflowSubWorkflowNodes)) {
      writeJsonToStorage(STORAGE_KEYS.workflowSubWorkflowNodes, data.workflowSubWorkflowNodes, false);
    }
    if (Array.isArray(data.attachedCapabilities)) {
      writeJsonToStorage(STORAGE_KEYS.attachedCapabilities, data.attachedCapabilities, false);
    }
    if (Array.isArray(data.scriptNodes)) {
      writeJsonToStorage(STORAGE_KEYS.scriptNodes, data.scriptNodes, false);
    }
    if (Array.isArray(data.taskSteps)) {
      writeJsonToStorage(STORAGE_KEYS.taskSteps, data.taskSteps, false);
    }
    if (data.savedPositions && typeof data.savedPositions === 'object') {
      writeJsonToStorage(STORAGE_KEYS.savedPositions, data.savedPositions, false);
    }
    if (data.savedViewports && typeof data.savedViewports === 'object' && !Array.isArray(data.savedViewports)) {
      saveSavedViewportsMap(
        data.savedViewports as Record<string, { x: number; y: number; zoom: number }>
      );
    }
    if (data.nodeColors && typeof data.nodeColors === 'object') {
      writeJsonToStorage(STORAGE_KEYS.colors, data.nodeColors, false);
    }
    if (data.nodeIcons && typeof data.nodeIcons === 'object') {
      writeJsonToStorage(STORAGE_KEYS.icons, data.nodeIcons, false);
    }
    if (data.deadlineOverrides && typeof data.deadlineOverrides === 'object') {
      writeJsonToStorage(STORAGE_KEYS.deadlines, data.deadlineOverrides, false);
    }
    if (data.nodePortSchemas && typeof data.nodePortSchemas === 'object' && !Array.isArray(data.nodePortSchemas)) {
      writeJsonToStorage(STORAGE_KEYS.nodePortSchemas, data.nodePortSchemas, false);
    }
    return true;
  } catch {
    return false;
  }
}

export function loadAttachedCapabilities(): AttachedCapabilityItem[] {
  return readJsonFromStorage<AttachedCapabilityItem[]>(STORAGE_KEYS.attachedCapabilities, []);
}

export function saveAttachedCapabilities(items: AttachedCapabilityItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.attachedCapabilities, items);
}

export function createAttachedCapability(
  scopeKey: string,
  kind: 'capability' | 'workflow',
  targetId: string,
  title: string,
  x: number,
  y: number,
  targetSlug?: string,
  description?: string
): AttachedCapabilityItem {
  return {
    id: `attcap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    kind,
    targetId,
    targetSlug,
    title,
    description,
    x: Math.round(x),
    y: Math.round(y),
  };
}

function writeJsonToStorage(
  key: string,
  value: unknown,
  shouldSync = true,
  syncOptions?: { immediate?: boolean },
): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    if (shouldSync) {
      syncVisualStateToServer(syncOptions);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function loadNodeColorPreferences(): NodeColorPreferences {
  const defaults: NodeColorPreferences = {
    byType: { ...DEFAULT_NODE_BODY_COLORS },
    byNodeId: {},
  };
  const parsed = readJsonFromStorage<Partial<NodeColorPreferences> | null>(
    STORAGE_KEYS.colors,
    null
  );
  if (!parsed || typeof parsed !== 'object') return defaults;
  return {
    byType: {
      ...DEFAULT_NODE_BODY_COLORS,
      ...(parsed.byType || {}),
    },
    byNodeId: parsed.byNodeId && typeof parsed.byNodeId === 'object' ? parsed.byNodeId : {},
  };
}

export function saveNodeColorPreferences(prefs: NodeColorPreferences): void {
  writeJsonToStorage(STORAGE_KEYS.colors, prefs);
}

export function resolveNodeBodyColor(
  prefs: NodeColorPreferences,
  nodeType: NodeTypeKey,
  nodeId?: string
): string {
  if (nodeId && prefs.byNodeId[nodeId]) {
    return prefs.byNodeId[nodeId];
  }
  return prefs.byType[nodeType] || DEFAULT_NODE_BODY_COLORS[nodeType];
}

export function loadNodeIconPreferences(): NodeIconPreferences {
  const defaults: NodeIconPreferences = {
    byType: { ...DEFAULT_NODE_SPRITE_ICONS },
    byNodeId: {},
  };
  const parsed = readJsonFromStorage<Partial<NodeIconPreferences> | null>(
    STORAGE_KEYS.icons,
    null
  );
  if (!parsed || typeof parsed !== 'object') return defaults;
  return {
    byType: {
      ...DEFAULT_NODE_SPRITE_ICONS,
      ...(parsed.byType && typeof parsed.byType === 'object' ? parsed.byType : {}),
    },
    byNodeId: parsed.byNodeId && typeof parsed.byNodeId === 'object' ? parsed.byNodeId : {},
  };
}

export function saveNodeIconPreferences(prefs: NodeIconPreferences): void {
  writeJsonToStorage(STORAGE_KEYS.icons, prefs);
}

export function loadStickyNotes(): StickyNoteItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.stickyNotes, []);
  return Array.isArray(parsed) ? (parsed as StickyNoteItem[]) : [];
}

export function markStickyNoteDeleted(id: string): void {
  if (id) pendingDeletedStickyIds.add(id);
}

export function saveStickyNotes(
  items: StickyNoteItem[],
  options?: { immediate?: boolean },
): void {
  writeJsonToStorage(STORAGE_KEYS.stickyNotes, items, true, options);
}

export function loadGroupingBoxes(): GroupingBoxItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.groupBoxes, []);
  return Array.isArray(parsed) ? (parsed as GroupingBoxItem[]) : [];
}

export function saveGroupingBoxes(items: GroupingBoxItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.groupBoxes, items);
}

export function loadDeadlineOverrides(): Record<string, NodeDeadlineOverride> {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.deadlines, {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, NodeDeadlineOverride>)
    : {};
}

export function saveDeadlineOverrides(map: Record<string, NodeDeadlineOverride>): void {
  writeJsonToStorage(STORAGE_KEYS.deadlines, map);
}

export function loadBranchingNodes(): BranchingNodeItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.branchingNodes, []);
  return Array.isArray(parsed) ? (parsed as BranchingNodeItem[]) : [];
}

export function saveBranchingNodes(items: BranchingNodeItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.branchingNodes, items);
}

export function loadCustomDomainNodes(): CustomDomainNodeItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.customDomainNodes, []);
  return Array.isArray(parsed) ? (parsed as CustomDomainNodeItem[]) : [];
}

export function saveCustomDomainNodes(items: CustomDomainNodeItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.customDomainNodes, items);
}

export interface NodePortSchemaOverride {
  inputType?: PortDataType;
  outputType?: PortDataType;
  inputFields?: FieldPieceSpec[];
  outputFields?: FieldPieceSpec[];
}

export type NodePortSchemasMap = Record<string, NodePortSchemaOverride>;

export function loadNodePortSchemas(): NodePortSchemasMap {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.nodePortSchemas, {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as NodePortSchemasMap)
    : {};
}

export function saveNodePortSchemas(schemas: NodePortSchemasMap): void {
  writeJsonToStorage(STORAGE_KEYS.nodePortSchemas, schemas);
}

export function getEncompassedScopeKey(
  ownerScope: VariableScopeLevel,
  ownerId: string
): string {
  if (ownerScope === 'vision') {
    return ownerId && ownerId !== 'root' ? `visions:vision:${ownerId}` : 'visions:root';
  }
  if (ownerScope === 'goal') {
    return `visions:goal:${ownerId}`;
  }
  return `visions:task:${ownerId}`;
}

export function normalizeScopedVariables(items: ObjectVariableItem[]): ObjectVariableItem[] {
  return items.map((item) => {
    const variableKey =
      item.variableKey ||
      `var:${item.ownerScope}:${item.ownerId}:${item.name.trim().toLowerCase() || item.id}`;
    // Fix legacy mis-scoped variables created at outer level instead of owner's encompassed graph
    if (
      !item.operation &&
      item.ownerScope === 'vision' &&
      item.ownerId &&
      item.ownerId !== 'root' &&
      item.scopeKey === 'visions:root'
    ) {
      return {
        ...item,
        variableKey,
        scopeKey: getEncompassedScopeKey('vision', item.ownerId),
      };
    }
    if (
      !item.operation &&
      item.ownerScope === 'goal' &&
      item.ownerId &&
      (item.scopeKey === 'visions:root' || item.scopeKey.startsWith('visions:vision:'))
    ) {
      return {
        ...item,
        variableKey,
        scopeKey: getEncompassedScopeKey('goal', item.ownerId),
      };
    }
    if (
      !item.operation &&
      item.ownerScope === 'task' &&
      item.ownerId &&
      !item.scopeKey.startsWith(`visions:task:${item.ownerId}`)
    ) {
      return {
        ...item,
        variableKey,
        scopeKey: getEncompassedScopeKey('task', item.ownerId),
      };
    }
    return item.variableKey ? item : { ...item, variableKey };
  });
}

export function getVariableDefinitionsForScopes(
  items: ObjectVariableItem[],
  availableScopeKeys: string[]
): ObjectVariableItem[] {
  const scopeSet = new Set(availableScopeKeys);
  const seen = new Map<string, ObjectVariableItem>();
  for (const item of items) {
    if (item.portBinding) continue;
    const ownerEncompassed = getEncompassedScopeKey(item.ownerScope, item.ownerId);
    if (!scopeSet.has(item.scopeKey) && !scopeSet.has(ownerEncompassed)) continue;
    const key =
      item.variableKey ||
      `var:${item.ownerScope}:${item.ownerId}:${item.name.trim().toLowerCase() || item.id}`;
    const existing = seen.get(key);
    if (!existing || item.operation === 'definition') {
      seen.set(key, { ...item, variableKey: key });
    }
  }
  return Array.from(seen.values());
}

export function loadObjectVariables(): ObjectVariableItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.objectVariables, []);
  return Array.isArray(parsed)
    ? normalizeScopedVariables(parsed as ObjectVariableItem[])
    : [];
}

export function saveObjectVariables(items: ObjectVariableItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.objectVariables, normalizeScopedVariables(items));
}

export function loadFieldBreakNodes(): FieldBreakNodeItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.fieldBreakNodes, []);
  return Array.isArray(parsed) ? (parsed as FieldBreakNodeItem[]) : [];
}

export function saveFieldBreakNodes(items: FieldBreakNodeItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.fieldBreakNodes, items);
}

export function loadEvalNodes(): EvalNodeItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.evalNodes, []);
  return Array.isArray(parsed) ? (parsed as EvalNodeItem[]) : [];
}

export function saveEvalNodes(items: EvalNodeItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.evalNodes, items);
}

export function loadCustomEdges(): CustomEdgeItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.customEdges, []);
  return Array.isArray(parsed) ? (parsed as CustomEdgeItem[]) : [];
}

export function saveCustomEdges(items: CustomEdgeItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.customEdges, items);
}

export function loadSavedNodePositions(): SavedNodePositionsMap {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.savedPositions, {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as SavedNodePositionsMap)
    : {};
}

export function saveSavedNodePositions(map: SavedNodePositionsMap): void {
  writeJsonToStorage(STORAGE_KEYS.savedPositions, map);
}

export function loadWorkflows(): WorkflowDefinition[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.workflows, []);
  return Array.isArray(parsed) ? (parsed as WorkflowDefinition[]) : [];
}

export function saveWorkflows(items: WorkflowDefinition[], shouldSync = true): void {
  writeJsonToStorage(STORAGE_KEYS.workflows, items, shouldSync);
}

export function loadWorkflowCapabilityNodes(): WorkflowCapabilityNodeItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.workflowCapabilityNodes, []);
  return Array.isArray(parsed) ? (parsed as WorkflowCapabilityNodeItem[]) : [];
}

export function saveWorkflowCapabilityNodes(items: WorkflowCapabilityNodeItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.workflowCapabilityNodes, items);
}

export function loadWorkflowAspectNodes(): WorkflowAspectNodeItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.workflowAspectNodes, []);
  return Array.isArray(parsed) ? (parsed as WorkflowAspectNodeItem[]) : [];
}

export function saveWorkflowAspectNodes(items: WorkflowAspectNodeItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.workflowAspectNodes, items);
}

export function loadWorkflowSubWorkflowNodes(): WorkflowSubWorkflowNodeItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.workflowSubWorkflowNodes, []);
  return Array.isArray(parsed) ? (parsed as WorkflowSubWorkflowNodeItem[]) : [];
}

export function saveWorkflowSubWorkflowNodes(items: WorkflowSubWorkflowNodeItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.workflowSubWorkflowNodes, items);
}

export function createWorkflowDefinition(
  name: string,
  description = 'Chain capabilities across MCP servers, APIs, scripts, repos, and skills.'
): WorkflowDefinition {
  const now = new Date().toISOString();
  return {
    id: `wf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim() || 'Untitled Workflow',
    description: description.trim(),
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  };
}

export function ensureUniqueStickyNoteName(
  notes: StickyNoteItem[],
  scopeKey: string,
  desiredName: string,
  excludeId?: string
): string {
  const base = desiredName.trim() || 'Context Note';
  const taken = new Set(
    notes
      .filter((n) => n.scopeKey === scopeKey && n.id !== excludeId)
      .map((n) => (n.name || '').trim().toLowerCase())
      .filter(Boolean)
  );
  if (!taken.has(base.toLowerCase())) return base;
  let counter = 2;
  while (taken.has(`${base} (${counter})`.toLowerCase())) {
    counter += 1;
  }
  return `${base} (${counter})`;
}

export function parseRuleSetText(text: string): string[] {
  if (typeof text !== 'string' || !text.trim()) return [];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^(?:\d+[.)]\s*|[-*]\s+)/, '').trim())
    .filter(Boolean);
}

export function formatRuleSetText(rules: string[]): string {
  const clean = rules.map((r) => String(r || '').trim()).filter(Boolean);
  return clean.map((rule, idx) => `${idx + 1}. ${rule}`).join('\n');
}

export function createStickyNote(
  scopeKey: string,
  x: number,
  y: number,
  color?: string,
  name?: string,
  existingNotes: StickyNoteItem[] = [],
  noteType: StickyNoteType = 'context',
  rules?: string[]
): StickyNoteItem {
  const resolvedType: StickyNoteType = noteType === 'rule_set' ? 'rule_set' : 'context';
  const resolvedColor =
    color || (resolvedType === 'rule_set' ? STICKY_NOTE_COLORS[3].hex : STICKY_NOTE_COLORS[0].hex);
  const countInScope = existingNotes.filter((n) => n.scopeKey === scopeKey).length + 1;
  const defaultLabel =
    resolvedType === 'rule_set' ? `Rule Set ${countInScope}` : `Context ${countInScope}`;
  const uniqueName = ensureUniqueStickyNoteName(
    existingNotes,
    scopeKey,
    name || defaultLabel
  );
  const normalizedRules =
    resolvedType === 'rule_set'
      ? (Array.isArray(rules) ? rules.map((r) => String(r || '').trim()).filter(Boolean) : [])
      : undefined;
  return {
    id: `sticky-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    noteType: resolvedType,
    name: uniqueName,
    text: normalizedRules ? formatRuleSetText(normalizedRules) : '',
    ...(normalizedRules ? { rules: normalizedRules } : {}),
    color: resolvedColor,
    x: Math.round(x),
    y: Math.round(y),
    width: resolvedType === 'rule_set' ? 260 : 220,
    height: resolvedType === 'rule_set' ? 200 : 164,
    sourceNoteId: null,
    isProxy: false,
    readOnly: false,
  };
}

/**
 * Vision context/rules -> Goal context/rules -> Task context/rules.
 * Downstream scopes expose lightweight read-only proxy nodes backed by the same stable ID.
 */
export function resolveScopedContextNotes(
  allNotes: StickyNoteItem[],
  targetScopeKey: string,
  parentScopeKeys: string[]
): StickyNoteItem[] {
  const localNotes = allNotes.filter((n) => n.scopeKey === targetScopeKey);
  const localSourceIds = new Set(
    localNotes.map((n) => n.sourceNoteId || n.id)
  );

  const proxies: StickyNoteItem[] = [];
  let proxyIdx = 0;
  for (const parentScope of parentScopeKeys) {
    if (!parentScope || parentScope === targetScopeKey) continue;
    for (const parentNote of allNotes) {
      if (parentNote.scopeKey !== parentScope || parentNote.isHeartbeat) continue;
      const stableId = parentNote.sourceNoteId || parentNote.id;
      if (localSourceIds.has(stableId)) continue;
      localSourceIds.add(stableId);
      const resolvedType: StickyNoteType =
        parentNote.noteType === 'rule_set'
          ? 'rule_set'
          : parentNote.noteType === 'memory'
            ? 'memory'
            : 'context';
      const resolvedRules =
        resolvedType === 'rule_set'
          ? parentNote.rules && parentNote.rules.length > 0
            ? [...parentNote.rules]
            : parseRuleSetText(parentNote.text)
          : undefined;
      const inheritedTags =
        Array.isArray(parentNote.domainTags) && parentNote.domainTags.length > 0
          ? [...parentNote.domainTags]
          : undefined;
      proxies.push({
        id: `proxy:${targetScopeKey}:${stableId}`,
        scopeKey: targetScopeKey,
        noteType: resolvedType,
        name:
          parentNote.name ||
          (resolvedType === 'rule_set'
            ? `Inherited Rules ${proxyIdx + 1}`
            : resolvedType === 'memory'
              ? `Inherited Memory ${proxyIdx + 1}`
              : `Inherited Context ${proxyIdx + 1}`),
        text: parentNote.text,
        ...(resolvedRules ? { rules: resolvedRules } : {}),
        ...(inheritedTags ? { domainTags: inheritedTags } : {}),
        color: parentNote.color,
        x: 24 + (proxyIdx % 3) * 240,
        y: -200 - Math.floor(proxyIdx / 3) * 180,
        width: resolvedType === 'rule_set' ? 240 : 210,
        height: resolvedType === 'rule_set' ? 180 : 140,
        sourceNoteId: stableId,
        isProxy: true,
        readOnly: true,
      });
      proxyIdx += 1;
    }
  }

  return [...localNotes, ...proxies];
}

export interface ResolvedConstraintEntry {
  index: number;
  statement: string;
  sourceNoteId: string;
  sourceNoteName: string;
  sourceScopeKey: string;
  inherited: boolean;
}

export interface ResolvedRuleSetSummary {
  id: string;
  name: string;
  scopeKey: string;
  inherited: boolean;
  rules: string[];
}

export function resolveApplicableConstraints(params: {
  allNotes: StickyNoteItem[];
  targetScopeKey: string;
  parentScopeKeys?: string[];
  customEdges?: CustomEdgeItem[];
  targetNodeId?: string;
}): {
  ruleSets: ResolvedRuleSetSummary[];
  constraints: ResolvedConstraintEntry[];
  statements: string[];
} {
  const {
    allNotes,
    targetScopeKey,
    parentScopeKeys = [],
    customEdges = [],
    targetNodeId,
  } = params;
  const seenNoteIds = new Set<string>();
  const ruleSets: ResolvedRuleSetSummary[] = [];

  const collectFromNote = (note: StickyNoteItem, inherited: boolean) => {
    if (note.isHeartbeat || note.noteType !== 'rule_set') return;
    const stableId = note.sourceNoteId || note.id;
    if (seenNoteIds.has(stableId)) return;
    const rules =
      Array.isArray(note.rules) && note.rules.length > 0
        ? note.rules.map((r) => String(r || '').trim()).filter(Boolean)
        : parseRuleSetText(note.text);
    if (rules.length === 0) return;
    seenNoteIds.add(stableId);
    ruleSets.push({
      id: stableId,
      name: note.name || 'Rule Set',
      scopeKey: note.scopeKey,
      inherited,
      rules,
    });
  };

  for (const parentScope of parentScopeKeys) {
    if (!parentScope || parentScope === targetScopeKey) continue;
    for (const note of allNotes) {
      if (note.scopeKey === parentScope) {
        collectFromNote(note, true);
      }
    }
  }

  for (const note of allNotes) {
    if (note.scopeKey === targetScopeKey) {
      collectFromNote(note, Boolean(note.isProxy));
    }
  }

  if (targetNodeId && customEdges.length > 0) {
    const connectedSourceIds = new Set(
      customEdges
        .filter((e) => e.target === targetNodeId)
        .map((e) => e.source)
    );
    for (const note of allNotes) {
      if (connectedSourceIds.has(note.id) || (note.sourceNoteId && connectedSourceIds.has(note.sourceNoteId))) {
        collectFromNote(note, note.scopeKey !== targetScopeKey || Boolean(note.isProxy));
      }
    }
  }

  const constraints: ResolvedConstraintEntry[] = [];
  const statements: string[] = [];
  for (const rs of ruleSets) {
    for (const statement of rs.rules) {
      constraints.push({
        index: constraints.length + 1,
        statement,
        sourceNoteId: rs.id,
        sourceNoteName: rs.name,
        sourceScopeKey: rs.scopeKey,
        inherited: rs.inherited,
      });
      statements.push(statement);
    }
  }

  return { ruleSets, constraints, statements };
}

export function createObjectVariable(
  scopeKey: string,
  ownerScope: VariableScopeLevel,
  ownerId: string,
  name: string,
  valueType: PortDataType,
  value: string,
  x: number,
  y: number,
  opts?: {
    operation?: ObjectVariableOperation;
    variableKey?: string;
    portBinding?: 'input' | 'output' | null;
    schemaFields?: FieldPieceSpec[];
  }
): ObjectVariableItem {
  const cleanName = name.trim() || 'variable';
  const variableKey =
    opts?.variableKey ||
    `var:${ownerScope}:${ownerId}:${cleanName.toLowerCase()}-${Date.now().toString(36)}`;
  return {
    id: `objvar-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    ownerScope,
    ownerId,
    variableKey,
    operation: opts?.operation ?? 'both',
    ...(opts?.portBinding ? { portBinding: opts.portBinding } : {}),
    ...(opts?.schemaFields && opts.schemaFields.length > 0 ? { schemaFields: opts.schemaFields } : {}),
    name: cleanName,
    valueType,
    value,
    x: Math.round(x),
    y: Math.round(y),
  };
}

export function createFieldBreakNode(
  scopeKey: string,
  direction: FieldBreakDirection,
  title: string,
  parentType: PortDataType,
  fields: FieldPieceSpec[],
  x: number,
  y: number,
  sourceVariableId?: string | null
): FieldBreakNodeItem {
  const cleanFields: FieldPieceSpec[] =
    fields.length > 0
      ? fields.map((f, idx) => ({
          id: f.id || `fld_${idx + 1}`,
          name: f.name.trim() || `field_${idx + 1}`,
          valueType: f.valueType || 'string',
        }))
      : [{ id: 'fld_1', name: 'field_1', valueType: 'string' }];
  return {
    id: `fbreak-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    direction,
    title:
      title.trim() ||
      (direction === 'break_output' ? 'Break Fields (Get)' : 'Assemble Fields (Set)'),
    parentType: parentType || 'any',
    sourceVariableId: sourceVariableId ?? null,
    fields: cleanFields,
    x: Math.round(x),
    y: Math.round(y),
  };
}

export function createEvalNode(
  scopeKey: string,
  title: string,
  sourceType: PortDataType,
  expectedValue: string,
  evaluatorScript: string,
  x: number,
  y: number
): EvalNodeItem {
  return {
    id: `eval-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    title: title.trim() || 'Eval Gate',
    sourceType,
    expectedValue,
    evaluatorScript: evaluatorScript.trim() || 'equals',
    lastStatus: 'pending',
    lastEvaluatedAt: null,
    x: Math.round(x),
    y: Math.round(y),
  };
}

export function createGroupingBox(
  scopeKey: string,
  x: number,
  y: number,
  title = 'Group',
  color = GROUP_BOX_COLORS[0].hex
): GroupingBoxItem {
  return {
    id: `group-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    title,
    color,
    x: Math.round(x),
    y: Math.round(y),
    width: 480,
    height: 300,
  };
}

export function defaultPortLabelsForBranching(kind: BranchingNodeKind, portCount: number): string[] {
  const count = Math.min(4, Math.max(2, Math.round(portCount)));
  if (kind === 'multi_in_single_out') {
    return Array.from({ length: count }, (_, idx) => `In ${idx + 1}`);
  }
  if (kind === 'single_in_multi_out') {
    const names = ['Route A', 'Route B', 'Fallback', 'Escalation'];
    return Array.from({ length: count }, (_, idx) => names[idx] || `Out ${idx + 1}`);
  }
  return Array.from({ length: count }, (_, idx) => `Lane ${idx + 1}`);
}

export function createBranchingNode(
  scopeKey: string,
  kind: BranchingNodeKind,
  x: number,
  y: number
): BranchingNodeItem {
  const portCount = 3;
  const meta: Record<BranchingNodeKind, { title: string; rule: string; description: string }> = {
    multi_in_single_out: {
      title: 'Multi-In Selector',
      rule: 'First Ready',
      description: 'Converges multiple upstream inputs and forwards the selected branch.',
    },
    single_in_multi_out: {
      title: 'Single-In Router',
      rule: 'Condition Match',
      description: 'Evaluates an incoming flow and routes execution to one output branch.',
    },
    fan_out: {
      title: 'Fan-Out Fork',
      rule: 'Parallel Broadcast',
      description: 'Dispatches an incoming signal concurrently across every connected output lane.',
    },
  };

  return {
    id: `branch-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    kind,
    title: meta[kind].title,
    rule: meta[kind].rule,
    description: meta[kind].description,
    portCount,
    portLabels: defaultPortLabelsForBranching(kind, portCount),
    x: Math.round(x),
    y: Math.round(y),
  };
}

export function createCustomDomainNode(
  scopeKey: string,
  domainKind: CustomDomainNodeItem['domainKind'],
  x: number,
  y: number,
  parentId?: string | null,
  indexHint = 1,
  opts?: {
    executionActorType?: TaskExecutionActorType;
    inputType?: PortDataType;
    outputType?: PortDataType;
    inputFields?: FieldPieceSpec[];
    outputFields?: FieldPieceSpec[];
    title?: string;
    description?: string;
    domainTags?: string[];
  }
): CustomDomainNodeItem {
  const actorType = domainKind === 'task' ? opts?.executionActorType || 'agent' : undefined;
  const prefixMap: Record<CustomDomainNodeItem['domainKind'], string> = {
    vision: 'VIS-NEW',
    goal: 'GOAL-NEW',
    task: actorType === 'human' ? 'HUMAN-NEW' : 'AGENT-NEW',
    system: 'SYS-NEW',
    subsystem: 'SUB-NEW',
  };
  const titleMap: Record<CustomDomainNodeItem['domainKind'], string> = {
    vision: `Custom Vision ${indexHint}`,
    goal: `Custom Goal ${indexHint}`,
    task: actorType === 'human' ? `Human Task ${indexHint}` : `Agent Task ${indexHint}`,
    system: `Custom System ${indexHint}`,
    subsystem: `Custom Subsystem ${indexHint}`,
  };
  const resolvedInputType: PortDataType =
    opts?.inputType && opts.inputType !== 'any' ? opts.inputType : 'string';
  const resolvedOutputType: PortDataType =
    opts?.outputType && opts.outputType !== 'any' ? opts.outputType : 'string';
  const resolvedInputFields =
    opts?.inputFields && opts.inputFields.length > 0
      ? opts.inputFields
      : createDefaultPortFields('input', resolvedInputType);
  const resolvedOutputFields =
    opts?.outputFields && opts.outputFields.length > 0
      ? opts.outputFields
      : createDefaultPortFields('output', resolvedOutputType);
  const normalizedTags = Array.isArray(opts?.domainTags)
    ? Array.from(
        new Set(
          opts.domainTags
            .map((t) => String(t || '').trim().toLowerCase())
            .filter(Boolean)
        )
      )
    : [];

  return {
    id: `custom-${domainKind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    domainKind,
    parentId: parentId ?? null,
    ...(actorType ? { executionActorType: actorType } : {}),
    inputType: resolvedInputType,
    outputType: resolvedOutputType,
    inputFields: resolvedInputFields,
    outputFields: resolvedOutputFields,
    readableKey: `${prefixMap[domainKind]}-${indexHint}`,
    title: opts?.title?.trim() || titleMap[domainKind],
    description:
      opts?.description?.trim() ||
      (actorType === 'human'
        ? 'Human-executed workbench task. Double-click to open the Human Task Workspace.'
        : 'User-created flow node. Click to edit details or connect edges.'),
    status: actorType === 'human' ? 'queued' : 'active',
    subtitle:
      domainKind === 'system' || domainKind === 'subsystem'
        ? 'service'
        : actorType === 'human'
          ? 'human_review'
          : 'flow',
    ...(normalizedTags.length > 0 ? { domainTags: normalizedTags } : {}),
    x: Math.round(x),
    y: Math.round(y),
  };
}

export function createCustomEdge(
  scopeKey: string,
  source: string,
  target: string,
  sourceHandle?: string | null,
  targetHandle?: string | null,
  label?: string,
  sourceType?: PortDataType,
  targetType?: PortDataType
): CustomEdgeItem | null {
  if (!source || !target || source === target) return null;
  return {
    id: `cedge-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    source,
    target,
    sourceHandle: sourceHandle ?? null,
    targetHandle: targetHandle ?? null,
    ...(sourceType ? { sourceType } : {}),
    ...(targetType ? { targetType } : {}),
    ...(sourceType || targetType ? { typed: true } : {}),
    label: label?.trim() || 'flow',
  };
}

export function appendUniqueCustomEdge(
  edges: CustomEdgeItem[],
  candidate: CustomEdgeItem | null
): CustomEdgeItem[] {
  if (!candidate) return edges;
  const duplicate = edges.some(
    (e) =>
      e.scopeKey === candidate.scopeKey &&
      e.source === candidate.source &&
      e.target === candidate.target &&
      (e.sourceHandle || '') === (candidate.sourceHandle || '') &&
      (e.targetHandle || '') === (candidate.targetHandle || '')
  );
  if (duplicate) return edges;
  return [...edges, candidate];
}

export function isPointInsideRect(
  px: number,
  py: number,
  rect: { x: number; y: number; width: number; height: number }
): boolean {
  return px >= rect.x && px <= rect.x + rect.width && py >= rect.y && py <= rect.y + rect.height;
}

export function sanitizeStepExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function loadScriptNodes(): ScriptNodeItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.scriptNodes, []);
  return Array.isArray(parsed) ? (parsed as ScriptNodeItem[]) : [];
}

export function saveScriptNodes(items: ScriptNodeItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.scriptNodes, items);
}

export function createScriptNode(
  scopeKey: string,
  x: number,
  y: number,
  title?: string,
  code?: string
): ScriptNodeItem {
  return {
    id: `script-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    title: title?.trim() || 'Script',
    code:
      code !== undefined
        ? code
        : "// Runs inside ATAX's sandboxed JS engine\nconst steps = ['parse', 'verify'];\nconsole.log('ready:', steps.join(' -> '));\nsteps.length;",
    x: Math.round(x),
    y: Math.round(y),
    width: 320,
    height: 256,
    runCount: 0,
    lastRunAt: null,
    lastOutput: null,
    lastLogs: [],
    lastError: null,
    lastDurationMs: null,
  };
}

export function loadTaskSteps(): TaskChecklistStepItem[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.taskSteps, []);
  return Array.isArray(parsed) ? (parsed as TaskChecklistStepItem[]) : [];
}

export function saveTaskSteps(items: TaskChecklistStepItem[]): void {
  writeJsonToStorage(STORAGE_KEYS.taskSteps, items);
}

export function createTaskStep(
  scopeKey: string,
  taskId: string,
  title: string,
  order = 0,
  opts?: {
    capabilitySlugs?: string[];
    scriptNodeIds?: string[];
    links?: TaskChecklistStepLink[];
  }
): TaskChecklistStepItem {
  const cleanLinks: TaskChecklistStepLink[] = (opts?.links || [])
    .map((l, idx) => {
      const safe = sanitizeStepExternalUrl(l.url);
      if (!safe) return null;
      return {
        id: l.id || `lnk-${Date.now()}-${idx}`,
        label: l.label?.trim() || safe,
        url: safe,
      };
    })
    .filter((item): item is TaskChecklistStepLink => item !== null);

  return {
    id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    scopeKey,
    taskId,
    title: title.trim() || 'Execution step',
    completed: false,
    completedAt: null,
    completedBy: null,
    capabilitySlugs: Array.isArray(opts?.capabilitySlugs)
      ? Array.from(new Set(opts.capabilitySlugs.map((s) => s.trim()).filter(Boolean)))
      : [],
    scriptNodeIds: Array.isArray(opts?.scriptNodeIds)
      ? Array.from(new Set(opts.scriptNodeIds.map((s) => s.trim()).filter(Boolean)))
      : [],
    links: cleanLinks,
    createdAt: new Date().toISOString(),
    order,
  };
}

export function loadDismissedEdgeIds(): string[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.dismissedEdges, []);
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
}

export function saveDismissedEdgeIds(ids: string[]): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(STORAGE_KEYS.dismissedEdges, JSON.stringify(Array.from(new Set(ids))));
  } catch {
    // ignore storage errors
  }
}

export function loadDismissedAutoCapKeys(): string[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.dismissedAutoCaps, []);
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
}

export function saveDismissedAutoCapKeys(keys: string[]): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(STORAGE_KEYS.dismissedAutoCaps, JSON.stringify(Array.from(new Set(keys))));
  } catch {
    // ignore storage errors
  }
}

export function loadBrokenProximityEdges(): BrokenProximityEdgeRecord[] {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.brokenProximityEdges, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is BrokenProximityEdgeRecord =>
      Boolean(
        item &&
          typeof item === 'object' &&
          typeof (item as BrokenProximityEdgeRecord).id === 'string' &&
          typeof (item as BrokenProximityEdgeRecord).source === 'string' &&
          typeof (item as BrokenProximityEdgeRecord).target === 'string'
      )
  );
}

export function saveBrokenProximityEdges(records: BrokenProximityEdgeRecord[]): void {
  writeJsonToStorage(STORAGE_KEYS.brokenProximityEdges, records);
}

export function loadAutoConnectProximity(): boolean {
  const parsed = readJsonFromStorage<unknown>(STORAGE_KEYS.autoConnectProximity, true);
  return typeof parsed === 'boolean' ? parsed : true;
}

export function saveAutoConnectProximity(enabled: boolean): void {
  writeJsonToStorage(STORAGE_KEYS.autoConnectProximity, Boolean(enabled));
}
