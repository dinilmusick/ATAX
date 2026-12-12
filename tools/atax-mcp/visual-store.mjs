/**
 * tools/atax-mcp/visual-store.mjs
 * Persistent in-memory and disk-backed store for visual substrate state:
 * - Annotations: Sticky Notes, Grouping Boxes
 * - Branching Logic: Multi-In Selector, Single-In Router, Fan-Out Fork
 * - Custom Flow Edges: handle-to-handle directed connections
 * - Custom Domain Nodes: Visions, Goals, Tasks, Systems, Subsystems
 * - Workflows: Workflow definitions, capability nodes, aspect split nodes
 * - Node Layout Coordinates & Body Color Preferences
 * - Deadline Urgency Overrides
 * Zero external npm runtime dependencies. Works in Node.js and Worker environments.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  convertVisionHierarchyToSystem,
  normalizeLinkedRepo,
  DEFAULT_ATAX_SKILLS_ONLY_REPO,
  DEFAULT_ATAX_CAPABILITIES_REPO,
  buildAtaxCapabilityRepoPlan,
  slugifySegment,
} from '../../shared/vision-to-system.mjs';
import {
  computeSemanticFabricDistortion,
  computeBrainResonance64,
  computeSemanticFabricLayout2D,
  computeProximityAutoEdgesInFabric,
  computeProximityGhostWires,
  normalizeSemanticSlug,
} from '../../shared/semantic-nlp-kernel.mjs';
import {
  EPISODIC_RETENTION_DAYS,
  EPISODIC_RETENTION_MS,
  WORKING_BRAIN_SCOPE_PREFIX,
  buildBrainDefinition,
  composeBrainDistortions,
  extractSparseDistortionDelta,
  normalizeBrainMount,
  normalizeBrainMask,
  pruneEpisodicHistory,
} from '../../shared/brain-definition.mjs';
import {
  normalizeCapabilityEndpoints,
  validateCapabilityEndpoint,
} from '../../shared/capability-endpoints.mjs';

export const DEFAULT_NODE_BODY_COLORS = Object.freeze({
  vision: '#0A2920',
  goal: '#2E1A05',
  task: '#0D1E36',
  system: '#24130E',
  subsystem: '#1E1233',
  capability: '#1C1427',
  capability_aspect: '#14242B',
  sub_workflow: '#1B1932',
  object_variable: '#132A2E',
  field_break: '#142233',
  eval_node: '#2A1B2E',
  attached_capability: '#1C1427',
  multi_in_single_out: '#0B2A30',
  single_in_multi_out: '#331016',
  fan_out: '#162712',
  script_node: '#111B18',
  task_checklist: '#16121E',
});

const BANNED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_PORT_TYPES = new Set(['string', 'number', 'boolean', 'json', 'artifact', 'list', 'any']);

function assertSafeKey(value, label = 'key') {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw new Error(`Invalid ${label}`);
  }
  const clean = value.trim();
  if (BANNED_KEYS.has(clean)) {
    throw new Error(`Forbidden ${label}: ${clean}`);
  }
  return clean;
}

function normalizePortType(type, fallback = 'string') {
  if (typeof type === 'string' && VALID_PORT_TYPES.has(type)) {
    return type;
  }
  return fallback;
}

function normalizeFieldSpecs(fields, direction = 'input', defaultType = 'string') {
  const prefix = direction === 'output' ? 'fld_out' : 'fld_in';
  const baseName = direction === 'output' ? 'output_1' : 'input_1';
  if (!Array.isArray(fields) || fields.length === 0) {
    return [
      {
        id: `${prefix}_1`,
        name: baseName,
        valueType: defaultType === 'any' ? 'string' : defaultType,
      },
    ];
  }
  return fields.slice(0, 32).map((field, idx) => ({
    id:
      typeof field?.id === 'string' && field.id.trim()
        ? assertSafeKey(field.id, 'field id')
        : `${prefix}_${idx + 1}`,
    name:
      typeof field?.name === 'string' && field.name.trim()
        ? field.name.trim().slice(0, 80)
        : `field_${idx + 1}`,
    valueType: normalizePortType(field?.valueType, 'string'),
  }));
}

function defaultState() {
  return {
    version: 1,
    updatedAt: '1970-01-01T00:00:00.000Z',
    stickyNotes: [],
    groupBoxes: [],
    branchingNodes: [],
    customDomainNodes: [],
    objectVariables: [],
    fieldBreakNodes: [],
    evalNodes: [],
    customEdges: [],
    brokenProximityEdges: [],
    autoConnectProximity: true,
    workflows: [],
    workflowCapabilityNodes: [],
    workflowAspectNodes: [],
    workflowSubWorkflowNodes: [],
    attachedCapabilities: [],
    scriptNodes: [],
    taskSteps: [],
    savedPositions: {},
    savedViewports: {},
    nodeColors: {
      byType: { ...DEFAULT_NODE_BODY_COLORS },
      byNodeId: {},
    },
    nodeIcons: {
      byType: {},
      byNodeId: {},
    },
    deadlineOverrides: {},
    nodePortSchemas: {},
    customCapabilities: [],
    capabilityOverrides: {},
    deletedCapabilityIds: [],
    agentAttention: null,
    coRecallEdges: [],
    brains: [],
    workingBrain: null,
    workingBrains: [],
    activeWorkingBrainId: null,
    workingBrainHistory: [],
    nodeSeeds: {},
    ataxGitHubAccount: {
      alias: null,
      owner: null,
      skillsOnlyRepo: DEFAULT_ATAX_SKILLS_ONLY_REPO,
      capabilitiesRepo: DEFAULT_ATAX_CAPABILITIES_REPO,
      updatedAt: null,
    },
  };
}

function normalizeAtaxGitHubAccount(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      alias: null,
      owner: null,
      skillsOnlyRepo: DEFAULT_ATAX_SKILLS_ONLY_REPO,
      capabilitiesRepo: DEFAULT_ATAX_CAPABILITIES_REPO,
      updatedAt: null,
    };
  }
  const alias = typeof input.alias === 'string' && input.alias.trim() ? input.alias.trim().slice(0, 120) : null;
  const owner = typeof input.owner === 'string' && input.owner.trim() ? input.owner.trim().slice(0, 120) : null;
  const skillsOnlyRepo =
    typeof input.skillsOnlyRepo === 'string' && input.skillsOnlyRepo.trim()
      ? input.skillsOnlyRepo.trim().slice(0, 120)
      : DEFAULT_ATAX_SKILLS_ONLY_REPO;
  const capabilitiesRepo =
    typeof input.capabilitiesRepo === 'string' && input.capabilitiesRepo.trim()
      ? input.capabilitiesRepo.trim().slice(0, 120)
      : DEFAULT_ATAX_CAPABILITIES_REPO;
  return {
    alias,
    owner,
    skillsOnlyRepo,
    capabilitiesRepo,
    updatedAt: typeof input.updatedAt === 'string' && input.updatedAt.trim() ? input.updatedAt.trim() : null,
  };
}

let storeState = defaultState();
let storeFilePath = null;

function resolveStorePath() {
  if (typeof process !== 'undefined') {
    if (process.env?.ATAX_VISUAL_STORE_PATH === ':memory:' || process.env?.NODE_TEST_CONTEXT) {
      return null;
    }
    if (process.env?.ATAX_VISUAL_STORE_PATH) {
      return resolve(process.env.ATAX_VISUAL_STORE_PATH);
    }
  }
  if (storeFilePath) return storeFilePath;
  try {
    const cwd = process.cwd ? process.cwd() : '.';
    storeFilePath = resolve(cwd, '.data', 'visual-substrate-store.json');
    return storeFilePath;
  } catch {
    return null;
  }
}

export function hasMeaningfulVisualState(candidate = storeState) {
  if (!candidate || typeof candidate !== 'object') return false;
  const arrayFields = [
    'stickyNotes',
    'groupBoxes',
    'branchingNodes',
    'customDomainNodes',
    'objectVariables',
    'fieldBreakNodes',
    'evalNodes',
    'customEdges',
    'brokenProximityEdges',
    'workflows',
    'workflowCapabilityNodes',
    'workflowAspectNodes',
    'workflowSubWorkflowNodes',
    'attachedCapabilities',
    'scriptNodes',
    'taskSteps',
    'customCapabilities',
    'deletedCapabilityIds',
    'brains',
    'workingBrains',
    'workingBrainHistory',
  ];
  for (const key of arrayFields) {
    if (Array.isArray(candidate[key]) && candidate[key].length > 0) return true;
  }
  const mapFields = [
    'savedPositions',
    'savedViewports',
    'deadlineOverrides',
    'nodePortSchemas',
    'capabilityOverrides',
    'nodeSeeds',
  ];
  for (const key of mapFields) {
    if (candidate[key] && typeof candidate[key] === 'object' && Object.keys(candidate[key]).length > 0) {
      return true;
    }
  }
  if (
    candidate.nodeColors &&
    typeof candidate.nodeColors === 'object' &&
    candidate.nodeColors.byNodeId &&
    Object.keys(candidate.nodeColors.byNodeId).length > 0
  ) {
    return true;
  }
  if (
    candidate.nodeIcons &&
    typeof candidate.nodeIcons === 'object' &&
    ((candidate.nodeIcons.byNodeId && Object.keys(candidate.nodeIcons.byNodeId).length > 0) ||
      (candidate.nodeIcons.byType && Object.keys(candidate.nodeIcons.byType).length > 0))
  ) {
    return true;
  }
  return false;
}

function normalizeFullState(parsed) {
  const base = defaultState();
  if (!parsed || typeof parsed !== 'object') return base;
  return {
    ...base,
    ...parsed,
    version: typeof parsed.version === 'number' ? parsed.version : base.version,
    updatedAt: typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim() ? parsed.updatedAt : base.updatedAt,
    stickyNotes: Array.isArray(parsed.stickyNotes) ? parsed.stickyNotes : base.stickyNotes,
    groupBoxes: Array.isArray(parsed.groupBoxes) ? parsed.groupBoxes : base.groupBoxes,
    branchingNodes: Array.isArray(parsed.branchingNodes) ? parsed.branchingNodes : base.branchingNodes,
    customDomainNodes: Array.isArray(parsed.customDomainNodes) ? parsed.customDomainNodes : base.customDomainNodes,
    objectVariables: Array.isArray(parsed.objectVariables) ? parsed.objectVariables : base.objectVariables,
    fieldBreakNodes: Array.isArray(parsed.fieldBreakNodes) ? parsed.fieldBreakNodes : base.fieldBreakNodes,
    evalNodes: Array.isArray(parsed.evalNodes) ? parsed.evalNodes : base.evalNodes,
    customEdges: Array.isArray(parsed.customEdges) ? parsed.customEdges : base.customEdges,
    brokenProximityEdges: Array.isArray(parsed.brokenProximityEdges) ? parsed.brokenProximityEdges : base.brokenProximityEdges,
    autoConnectProximity: typeof parsed.autoConnectProximity === 'boolean' ? parsed.autoConnectProximity : base.autoConnectProximity,
    workflows: Array.isArray(parsed.workflows) ? parsed.workflows : base.workflows,
    workflowCapabilityNodes: Array.isArray(parsed.workflowCapabilityNodes)
      ? parsed.workflowCapabilityNodes
      : base.workflowCapabilityNodes,
    workflowAspectNodes: Array.isArray(parsed.workflowAspectNodes)
      ? parsed.workflowAspectNodes
      : base.workflowAspectNodes,
    workflowSubWorkflowNodes: Array.isArray(parsed.workflowSubWorkflowNodes)
      ? parsed.workflowSubWorkflowNodes
      : base.workflowSubWorkflowNodes,
    attachedCapabilities: Array.isArray(parsed.attachedCapabilities)
      ? parsed.attachedCapabilities
      : base.attachedCapabilities,
    scriptNodes: Array.isArray(parsed.scriptNodes) ? parsed.scriptNodes : base.scriptNodes,
    taskSteps: Array.isArray(parsed.taskSteps) ? parsed.taskSteps : base.taskSteps,
    savedPositions:
      parsed.savedPositions && typeof parsed.savedPositions === 'object' && !Array.isArray(parsed.savedPositions)
        ? parsed.savedPositions
        : base.savedPositions,
    savedViewports:
      parsed.savedViewports && typeof parsed.savedViewports === 'object' && !Array.isArray(parsed.savedViewports)
        ? parsed.savedViewports
        : base.savedViewports,
    nodeColors: {
      byType: { ...DEFAULT_NODE_BODY_COLORS, ...(parsed.nodeColors?.byType || {}) },
      byNodeId: { ...(parsed.nodeColors?.byNodeId || {}) },
    },
    nodeIcons: {
      byType: { ...(parsed.nodeIcons?.byType || {}) },
      byNodeId: { ...(parsed.nodeIcons?.byNodeId || {}) },
    },
    deadlineOverrides:
      parsed.deadlineOverrides && typeof parsed.deadlineOverrides === 'object' && !Array.isArray(parsed.deadlineOverrides)
        ? parsed.deadlineOverrides
        : base.deadlineOverrides,
    nodePortSchemas:
      parsed.nodePortSchemas && typeof parsed.nodePortSchemas === 'object' && !Array.isArray(parsed.nodePortSchemas)
        ? parsed.nodePortSchemas
        : base.nodePortSchemas,
    customCapabilities: Array.isArray(parsed.customCapabilities) ? parsed.customCapabilities : base.customCapabilities,
    capabilityOverrides:
      parsed.capabilityOverrides &&
      typeof parsed.capabilityOverrides === 'object' &&
      !Array.isArray(parsed.capabilityOverrides)
        ? parsed.capabilityOverrides
        : base.capabilityOverrides,
    deletedCapabilityIds: Array.isArray(parsed.deletedCapabilityIds)
      ? parsed.deletedCapabilityIds
      : base.deletedCapabilityIds,
    agentAttention:
      parsed.agentAttention && typeof parsed.agentAttention === 'object' && !Array.isArray(parsed.agentAttention)
        ? parsed.agentAttention
        : null,
    coRecallEdges: Array.isArray(parsed.coRecallEdges) ? parsed.coRecallEdges : base.coRecallEdges,
    brains: Array.isArray(parsed.brains) ? parsed.brains : base.brains,
    ...(() => {
      const rawSingle = parsed.workingBrain && typeof parsed.workingBrain === 'object' && !Array.isArray(parsed.workingBrain) && parsed.workingBrain.id
        ? parsed.workingBrain
        : null;
      const rawList = Array.isArray(parsed.workingBrains)
        ? parsed.workingBrains.filter((w) => w && typeof w === 'object' && !Array.isArray(w) && w.id)
        : [];
      const workingBrains = rawList.length > 0 ? rawList : (rawSingle ? [rawSingle] : []);
      const activeId = typeof parsed.activeWorkingBrainId === 'string' && workingBrains.some((w) => w.id === parsed.activeWorkingBrainId)
        ? parsed.activeWorkingBrainId
        : (rawSingle && workingBrains.some((w) => w.id === rawSingle.id) ? rawSingle.id : (workingBrains[0]?.id || null));
      const workingBrain = workingBrains.find((w) => w.id === activeId) || rawSingle || null;
      return { workingBrain, workingBrains, activeWorkingBrainId: activeId };
    })(),
    workingBrainHistory: pruneEpisodicHistory(Array.isArray(parsed.workingBrainHistory) ? parsed.workingBrainHistory : []),
    nodeSeeds:
      parsed.nodeSeeds && typeof parsed.nodeSeeds === 'object' && !Array.isArray(parsed.nodeSeeds)
        ? { ...parsed.nodeSeeds }
        : base.nodeSeeds,
    ataxGitHubAccount: normalizeAtaxGitHubAccount(parsed.ataxGitHubAccount),
  };
}

function writeSnapshotToDisk() {
  const file = resolveStorePath();
  if (!file) return;
  try {
    const dir = dirname(file);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(file, JSON.stringify(storeState, null, 2), 'utf8');
  } catch {
    // In environments with read-only filesystem (e.g. Cloudflare Worker), ignore disk write
  }
}

export function loadStoreFromDisk() {
  const file = resolveStorePath();
  if (!file) return storeState;
  try {
    if (existsSync(file)) {
      const raw = readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        storeState = normalizeFullState(parsed);
      }
    }
  } catch (err) {
    console.warn('[visual-store] Error loading store from disk:', err?.message || err);
  }
  return storeState;
}

export function replaceVisualStateFromRemote(remoteState) {
  invalidateVisualStoreCaches();
  storeState = normalizeFullState(remoteState);
  writeSnapshotToDisk();
  return getVisualState();
}

let _cacheRevision = '';
const _fabricCache = new Map();
const _brainDefCache = new Map();
const _actionCortexIndexCache = new Map();
const MAX_VISUAL_CACHE_ENTRIES = 64;

function ensureVisualCacheRevision() {
  const rev = String(storeState?.updatedAt || '');
  if (rev !== _cacheRevision) {
    _fabricCache.clear();
    _brainDefCache.clear();
    _actionCortexIndexCache.clear();
    _cacheRevision = rev;
  }
}

export function invalidateVisualStoreCaches() {
  _fabricCache.clear();
  _brainDefCache.clear();
  _actionCortexIndexCache.clear();
  _cacheRevision = '';
}

export function getVisualStateUpdatedAt() {
  return storeState?.updatedAt || null;
}

export function saveStoreToDisk() {
  storeState.updatedAt = new Date().toISOString();
  invalidateVisualStoreCaches();
  writeSnapshotToDisk();
}

// Initialize on module load
loadStoreFromDisk();

export function getVisualState() {
  return JSON.parse(JSON.stringify(storeState));
}

export function setVisualState(incoming) {
  if (!incoming || typeof incoming !== 'object') return getVisualState();
  storeState = {
    ...storeState,
    stickyNotes: Array.isArray(incoming.stickyNotes) ? incoming.stickyNotes : storeState.stickyNotes,
    groupBoxes: Array.isArray(incoming.groupBoxes) ? incoming.groupBoxes : storeState.groupBoxes,
    branchingNodes: Array.isArray(incoming.branchingNodes) ? incoming.branchingNodes : storeState.branchingNodes,
    customDomainNodes: Array.isArray(incoming.customDomainNodes) ? incoming.customDomainNodes : storeState.customDomainNodes,
    objectVariables: Array.isArray(incoming.objectVariables) ? incoming.objectVariables : storeState.objectVariables,
    fieldBreakNodes: Array.isArray(incoming.fieldBreakNodes) ? incoming.fieldBreakNodes : storeState.fieldBreakNodes,
    evalNodes: Array.isArray(incoming.evalNodes) ? incoming.evalNodes : storeState.evalNodes,
    customEdges: Array.isArray(incoming.customEdges) ? incoming.customEdges : storeState.customEdges,
    brokenProximityEdges: Array.isArray(incoming.brokenProximityEdges) ? incoming.brokenProximityEdges : storeState.brokenProximityEdges,
    autoConnectProximity: typeof incoming.autoConnectProximity === 'boolean' ? incoming.autoConnectProximity : storeState.autoConnectProximity,
    workflows: Array.isArray(incoming.workflows) ? incoming.workflows : storeState.workflows,
    workflowCapabilityNodes: Array.isArray(incoming.workflowCapabilityNodes)
      ? incoming.workflowCapabilityNodes
      : storeState.workflowCapabilityNodes,
    workflowAspectNodes: Array.isArray(incoming.workflowAspectNodes)
      ? incoming.workflowAspectNodes
      : storeState.workflowAspectNodes,
    workflowSubWorkflowNodes: Array.isArray(incoming.workflowSubWorkflowNodes)
      ? incoming.workflowSubWorkflowNodes
      : storeState.workflowSubWorkflowNodes,
    attachedCapabilities: Array.isArray(incoming.attachedCapabilities)
      ? incoming.attachedCapabilities
      : storeState.attachedCapabilities,
    scriptNodes: Array.isArray(incoming.scriptNodes) ? incoming.scriptNodes : storeState.scriptNodes,
    taskSteps: Array.isArray(incoming.taskSteps) ? incoming.taskSteps : storeState.taskSteps,
    savedPositions: incoming.savedPositions && typeof incoming.savedPositions === 'object' ? incoming.savedPositions : storeState.savedPositions,
    savedViewports: incoming.savedViewports && typeof incoming.savedViewports === 'object' && !Array.isArray(incoming.savedViewports)
      ? incoming.savedViewports
      : storeState.savedViewports,
    nodeColors: incoming.nodeColors && typeof incoming.nodeColors === 'object' ? {
      byType: { ...DEFAULT_NODE_BODY_COLORS, ...(incoming.nodeColors.byType || {}) },
      byNodeId: { ...(incoming.nodeColors.byNodeId || {}) },
    } : storeState.nodeColors,
    nodeIcons: incoming.nodeIcons && typeof incoming.nodeIcons === 'object' ? {
      byType: { ...(incoming.nodeIcons.byType || {}) },
      byNodeId: { ...(incoming.nodeIcons.byNodeId || {}) },
    } : storeState.nodeIcons,
    deadlineOverrides: incoming.deadlineOverrides && typeof incoming.deadlineOverrides === 'object' ? incoming.deadlineOverrides : storeState.deadlineOverrides,
    nodePortSchemas: incoming.nodePortSchemas && typeof incoming.nodePortSchemas === 'object' && !Array.isArray(incoming.nodePortSchemas) ? incoming.nodePortSchemas : storeState.nodePortSchemas,
    agentAttention: incoming.agentAttention !== undefined ? incoming.agentAttention : storeState.agentAttention,
    coRecallEdges: Array.isArray(incoming.coRecallEdges) ? incoming.coRecallEdges : storeState.coRecallEdges,
    brains: Array.isArray(incoming.brains) ? incoming.brains : storeState.brains,
    ...(() => {
      const nextList = Array.isArray(incoming.workingBrains)
        ? incoming.workingBrains.filter((w) => w && typeof w === 'object' && !Array.isArray(w) && w.id)
        : (Array.isArray(storeState.workingBrains) ? storeState.workingBrains : []);
      const nextSingle = incoming.workingBrain !== undefined ? incoming.workingBrain : storeState.workingBrain;
      const mergedList = nextList.length > 0 ? nextList : (nextSingle && nextSingle.id ? [nextSingle] : []);
      const nextActiveId = typeof incoming.activeWorkingBrainId === 'string' && mergedList.some((w) => w.id === incoming.activeWorkingBrainId)
        ? incoming.activeWorkingBrainId
        : (nextSingle && mergedList.some((w) => w.id === nextSingle.id) ? nextSingle.id : (storeState.activeWorkingBrainId || mergedList[0]?.id || null));
      const activeRec = mergedList.find((w) => w.id === nextActiveId) || nextSingle || null;
      return { workingBrain: activeRec, workingBrains: mergedList, activeWorkingBrainId: nextActiveId };
    })(),
    workingBrainHistory: Array.isArray(incoming.workingBrainHistory)
      ? pruneEpisodicHistory(incoming.workingBrainHistory)
      : storeState.workingBrainHistory,
    nodeSeeds:
      incoming.nodeSeeds && typeof incoming.nodeSeeds === 'object' && !Array.isArray(incoming.nodeSeeds)
        ? { ...storeState.nodeSeeds, ...incoming.nodeSeeds }
        : storeState.nodeSeeds,
    ataxGitHubAccount:
      incoming.ataxGitHubAccount !== undefined
        ? normalizeAtaxGitHubAccount(incoming.ataxGitHubAccount)
        : normalizeAtaxGitHubAccount(storeState.ataxGitHubAccount),
    updatedAt: new Date().toISOString(),
  };
  saveStoreToDisk();
  return getVisualState();
}

// ---------------- CAPABILITY OVERLAY ----------------

function slugifyCap(input) {
  const cleaned = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || `capability-${Date.now().toString(36)}`;
}

function normalizeCapPayload(input, fallbackId) {
  const name = String(input?.name || input?.slug || 'Untitled Capability').trim();
  const slug = slugifyCap(input?.slug || name);
  const id = String(input?.id || fallbackId || `custom-cap-${slug}-${Date.now().toString(36)}`).trim();
  const description = typeof input?.description === 'string' ? input.description : '';
  const { definitionEndpoint, endpoints } = normalizeCapabilityEndpoints({
    id,
    slug,
    name,
    description,
    definitionEndpoint: input?.definitionEndpoint ?? input?.definition_endpoint,
    endpoints: Array.isArray(input?.endpoints) ? input.endpoints : [],
  });
  return {
    id,
    slug,
    name,
    description,
    status: typeof input?.status === 'string' && input.status.trim() ? input.status.trim() : 'active',
    isSkillBacked: Boolean(input?.isSkillBacked),
    definitionEndpoint,
    skills: Array.isArray(input?.skills) ? input.skills : [],
    services: Array.isArray(input?.services) ? input.services : [],
    scripts: Array.isArray(input?.scripts) ? input.scripts : [],
    repos: Array.isArray(input?.repos) ? input.repos : [],
    endpoints,
    mcpServers: Array.isArray(input?.mcpServers) ? input.mcpServers : [],
    mcpExports: Array.isArray(input?.mcpExports) ? input.mcpExports : [],
    ...(Array.isArray(input?.tags) && input.tags.length > 0 ? { tags: [...input.tags] } : {}),
    ...(input?.metadata && typeof input.metadata === 'object' && !Array.isArray(input.metadata)
      ? { metadata: { ...input.metadata } }
      : {}),
  };
}

export function getCapabilityOverlayState() {
  return {
    customCapabilities: Array.isArray(storeState.customCapabilities) ? storeState.customCapabilities : [],
    capabilityOverrides:
      storeState.capabilityOverrides && typeof storeState.capabilityOverrides === 'object'
        ? storeState.capabilityOverrides
        : {},
    deletedCapabilityIds: Array.isArray(storeState.deletedCapabilityIds)
      ? storeState.deletedCapabilityIds
      : [],
  };
}

export function mergeCapabilitiesWithStore(baseCapabilities = []) {
  const overlay = getCapabilityOverlayState();
  const deleted = new Set(overlay.deletedCapabilityIds);
  const overrides = overlay.capabilityOverrides;
  const resultMap = new Map();

  const applyOverride = (cap, override) => {
    const mergedRaw = !override
      ? cap
      : {
          ...cap,
          ...(override.name !== undefined ? { name: override.name } : {}),
          ...(override.slug !== undefined ? { slug: override.slug } : {}),
          ...(override.description !== undefined ? { description: override.description } : {}),
          ...(override.status !== undefined ? { status: override.status } : {}),
          ...(override.definitionEndpoint !== undefined ? { definitionEndpoint: override.definitionEndpoint } : {}),
          ...(override.skills !== undefined ? { skills: override.skills } : {}),
          ...(override.services !== undefined ? { services: override.services } : {}),
          ...(override.scripts !== undefined ? { scripts: override.scripts } : {}),
          ...(override.repos !== undefined ? { repos: override.repos } : {}),
          ...(override.endpoints !== undefined ? { endpoints: override.endpoints } : {}),
          ...(override.mcpServers !== undefined ? { mcpServers: override.mcpServers } : {}),
          ...(override.mcpExports !== undefined ? { mcpExports: override.mcpExports } : {}),
        };
    const { definitionEndpoint, endpoints } = normalizeCapabilityEndpoints(mergedRaw);
    return {
      ...mergedRaw,
      definitionEndpoint,
      endpoints,
    };
  };

  for (const base of baseCapabilities) {
    if (!base || deleted.has(base.id) || deleted.has(base.slug)) continue;
    const override = overrides[base.id] || overrides[base.slug];
    const merged = applyOverride(base, override);
    resultMap.set(merged.id, merged);
  }

  for (const custom of overlay.customCapabilities) {
    if (!custom || deleted.has(custom.id) || deleted.has(custom.slug)) continue;
    const normalized = normalizeCapPayload(custom, custom.id);
    const override = overrides[normalized.id] || overrides[normalized.slug];
    resultMap.set(normalized.id, applyOverride(normalized, override));
  }

  return Array.from(resultMap.values()).sort((a, b) =>
    String(a.name || '').localeCompare(String(b.name || ''))
  );
}

export function createCapabilityInStore(input) {
  const record = normalizeCapPayload(input);
  storeState.deletedCapabilityIds = (storeState.deletedCapabilityIds || []).filter(
    (d) => d !== record.id && d !== record.slug
  );
  storeState.customCapabilities = [
    ...(storeState.customCapabilities || []).filter((c) => c.id !== record.id),
    record,
  ];
  saveStoreToDisk();
  return record;
}

export function upsertCapabilityEndpointInStore(capabilityKey, endpointInput) {
  const normalized = validateCapabilityEndpoint(endpointInput);
  const key = String(capabilityKey || '').trim();
  const customIdx = (storeState.customCapabilities || []).findIndex(
    (c) => c.id === key || c.slug === key
  );
  if (customIdx >= 0) {
    const existing = storeState.customCapabilities[customIdx];
    const nextEndpoints = [
      ...(Array.isArray(existing.endpoints) ? existing.endpoints : []).filter(
        (e) => e.slug !== normalized.slug
      ),
      normalized,
    ];
    const updated = normalizeCapPayload(
      {
        ...existing,
        ...(normalized.endpointRole === 'definition' ? { definitionEndpoint: normalized } : {}),
        endpoints: nextEndpoints,
      },
      existing.id
    );
    storeState.customCapabilities[customIdx] = updated;
    saveStoreToDisk();
    return { capability: updated, endpoint: normalized };
  }

  const existingOverride = storeState.capabilityOverrides?.[key] || {};
  const nextEndpoints = [
    ...(Array.isArray(existingOverride.endpoints) ? existingOverride.endpoints : []).filter(
      (e) => e.slug !== normalized.slug
    ),
    normalized,
  ];
  storeState.capabilityOverrides = {
    ...(storeState.capabilityOverrides || {}),
    [key]: {
      ...existingOverride,
      ...(normalized.endpointRole === 'definition' ? { definitionEndpoint: normalized } : {}),
      endpoints: nextEndpoints,
    },
  };
  saveStoreToDisk();
  return { capabilityId: key, endpoint: normalized };
}

export function updateCapabilityInStore(idOrSlug, patch) {
  const customIdx = (storeState.customCapabilities || []).findIndex(
    (c) => c.id === idOrSlug || c.slug === idOrSlug
  );
  if (customIdx >= 0) {
    const existing = storeState.customCapabilities[customIdx];
    const updated = normalizeCapPayload({ ...existing, ...patch, id: existing.id }, existing.id);
    storeState.customCapabilities[customIdx] = updated;
    if (storeState.capabilityOverrides?.[existing.id]) {
      delete storeState.capabilityOverrides[existing.id];
    }
    saveStoreToDisk();
    return updated;
  }

  const key = String(idOrSlug);
  const existingOverride = storeState.capabilityOverrides?.[key] || {};
  const mergedOverride = {
    ...existingOverride,
    ...(patch.name !== undefined ? { name: String(patch.name).trim() } : {}),
    ...(patch.slug !== undefined ? { slug: slugifyCap(patch.slug) } : {}),
    ...(patch.description !== undefined ? { description: String(patch.description) } : {}),
    ...(patch.status !== undefined ? { status: String(patch.status) } : {}),
    ...(Array.isArray(patch.skills) ? { skills: patch.skills } : {}),
    ...(Array.isArray(patch.services) ? { services: patch.services } : {}),
    ...(Array.isArray(patch.scripts) ? { scripts: patch.scripts } : {}),
    ...(Array.isArray(patch.repos) ? { repos: patch.repos } : {}),
    ...(Array.isArray(patch.endpoints) ? { endpoints: patch.endpoints } : {}),
    ...(Array.isArray(patch.mcpServers) ? { mcpServers: patch.mcpServers } : {}),
    ...(Array.isArray(patch.mcpExports) ? { mcpExports: patch.mcpExports } : {}),
  };
  storeState.capabilityOverrides = {
    ...(storeState.capabilityOverrides || {}),
    [key]: mergedOverride,
  };
  saveStoreToDisk();
  return normalizeCapPayload({ id: key, ...patch, ...mergedOverride }, key);
}

export function deleteCapabilityFromStore(idOrSlug) {
  const key = String(idOrSlug);
  storeState.customCapabilities = (storeState.customCapabilities || []).filter(
    (c) => c.id !== key && c.slug !== key
  );
  if (storeState.capabilityOverrides && storeState.capabilityOverrides[key]) {
    const nextOverrides = { ...storeState.capabilityOverrides };
    delete nextOverrides[key];
    storeState.capabilityOverrides = nextOverrides;
  }
  const deleted = new Set(storeState.deletedCapabilityIds || []);
  deleted.add(key);
  storeState.deletedCapabilityIds = Array.from(deleted);
  saveStoreToDisk();
  return { success: true, id: key };
}

export function clearCapabilityOverlayForKey(...keys) {
  const cleanKeys = keys.map((k) => String(k || '').trim()).filter(Boolean);
  if (cleanKeys.length === 0) return;
  const keySet = new Set(cleanKeys);
  let changed = false;
  const nextDeleted = (storeState.deletedCapabilityIds || []).filter((d) => !keySet.has(d));
  if (nextDeleted.length !== (storeState.deletedCapabilityIds || []).length) {
    storeState.deletedCapabilityIds = nextDeleted;
    changed = true;
  }
  if (storeState.capabilityOverrides && typeof storeState.capabilityOverrides === 'object') {
    const nextOverrides = { ...storeState.capabilityOverrides };
    for (const k of cleanKeys) {
      if (k in nextOverrides) {
        delete nextOverrides[k];
        changed = true;
      }
    }
    storeState.capabilityOverrides = nextOverrides;
  }
  const nextCustom = (storeState.customCapabilities || []).filter(
    (c) => !keySet.has(c.id) && !keySet.has(c.slug)
  );
  if (nextCustom.length !== (storeState.customCapabilities || []).length) {
    storeState.customCapabilities = nextCustom;
    changed = true;
  }
  if (changed) {
    saveStoreToDisk();
  }
}

function findCapabilityBaseOrStore(idOrSlug, baseCapabilities = []) {
  const key = assertSafeKey(String(idOrSlug), 'capability id or slug');
  const slug = slugifyCap(key);
  const merged = mergeCapabilitiesWithStore(baseCapabilities);
  const hit = merged.find((c) => c.id === key || c.slug === key);
  if (hit) return hit;
  const existingOverride =
    storeState.capabilityOverrides?.[key] || storeState.capabilityOverrides?.[slug] || {};
  return {
    id: key,
    slug,
    name: existingOverride.name || key,
    description: existingOverride.description || '',
    status: existingOverride.status || 'active',
    skills: existingOverride.skills || [],
    services: existingOverride.services || [],
    scripts: existingOverride.scripts || [],
    repos: existingOverride.repos || [],
    endpoints: existingOverride.endpoints || [],
    mcpServers: existingOverride.mcpServers || [],
    mcpExports: existingOverride.mcpExports || [],
  };
}

export function registerCapabilityScriptInStore(capabilityIdOrSlug, scriptInput, baseCapabilities = []) {
  const cap = findCapabilityBaseOrStore(capabilityIdOrSlug, baseCapabilities);
  const name = String(scriptInput?.name || '').trim();
  const path = String(scriptInput?.path || '').trim();
  if (!name || !path) {
    throw new Error('Script name and path are required');
  }
  const scriptId =
    typeof scriptInput?.id === 'string' && scriptInput.id.trim()
      ? assertSafeKey(scriptInput.id, 'script id')
      : `scr-${slugifyCap(name)}-${Date.now().toString(36)}`;
  const record = {
    id: scriptId,
    name: name.slice(0, 120),
    path: path.slice(0, 512),
    assetType: String(scriptInput?.assetType || 'script'),
    executable: scriptInput?.executable !== undefined ? Boolean(scriptInput.executable) : true,
    runtime: scriptInput?.runtime ? String(scriptInput.runtime).slice(0, 60) : null,
    language: scriptInput?.language ? String(scriptInput.language).slice(0, 60) : null,
    inputs: Array.isArray(scriptInput?.inputs) ? scriptInput.inputs.map((i) => String(i)) : [],
    outputs: Array.isArray(scriptInput?.outputs) ? scriptInput.outputs.map((o) => String(o)) : [],
    description: typeof scriptInput?.description === 'string' ? scriptInput.description.slice(0, 1000) : '',
  };
  const existingScripts = Array.isArray(cap.scripts) ? cap.scripts : [];
  const nextScripts = [
    ...existingScripts.filter((s) => s.id !== record.id && s.path !== record.path),
    record,
  ];
  const updatedCap = updateCapabilityInStore(cap.id, {
    name: cap.name,
    slug: cap.slug,
    scripts: nextScripts,
  });
  return { capability: updatedCap, script: record };
}

export function removeCapabilityScriptInStore(capabilityIdOrSlug, scriptIdOrPath, baseCapabilities = []) {
  const cap = findCapabilityBaseOrStore(capabilityIdOrSlug, baseCapabilities);
  const target = assertSafeKey(String(scriptIdOrPath), 'script id or path');
  const existingScripts = Array.isArray(cap.scripts) ? cap.scripts : [];
  const nextScripts = existingScripts.filter((s) => s.id !== target && s.path !== target);
  const removed = nextScripts.length < existingScripts.length;
  const updatedCap = updateCapabilityInStore(cap.id, {
    name: cap.name,
    slug: cap.slug,
    scripts: nextScripts,
  });
  return { success: true, removed, capability: updatedCap };
}

export function registerCapabilityRepoInStore(capabilityIdOrSlug, repoInput, baseCapabilities = []) {
  const cap = findCapabilityBaseOrStore(capabilityIdOrSlug, baseCapabilities);
  const repository = String(repoInput?.repository || '').trim();
  if (!repository) {
    throw new Error('Repository owner/name is required');
  }
  const repoId =
    typeof repoInput?.id === 'string' && repoInput.id.trim()
      ? assertSafeKey(repoInput.id, 'repo id')
      : `repo-${slugifyCap(repository)}-${Date.now().toString(36)}`;
  const record = {
    id: repoId,
    slug: repoInput?.slug ? slugifyCap(repoInput.slug) : slugifyCap(repository),
    name: String(repoInput?.name || repository).trim().slice(0, 160),
    repository: repository.slice(0, 240),
    originUrl: repoInput?.originUrl ? String(repoInput.originUrl).slice(0, 512) : null,
    branch: repoInput?.branch ? String(repoInput.branch).slice(0, 80) : 'main',
    path: repoInput?.path ? String(repoInput.path).slice(0, 256) : undefined,
    role: repoInput?.role ? String(repoInput.role).slice(0, 80) : 'implementation',
  };
  const existingRepos = Array.isArray(cap.repos) ? cap.repos : [];
  const nextRepos = [
    ...existingRepos.filter(
      (r) => r.id !== record.id && r.repository !== record.repository
    ),
    record,
  ];
  const updatedCap = updateCapabilityInStore(cap.id, {
    name: cap.name,
    slug: cap.slug,
    repos: nextRepos,
  });
  return { capability: updatedCap, repo: record };
}

export function removeCapabilityRepoInStore(capabilityIdOrSlug, repoIdOrRepo, baseCapabilities = []) {
  const cap = findCapabilityBaseOrStore(capabilityIdOrSlug, baseCapabilities);
  const target = assertSafeKey(String(repoIdOrRepo), 'repo id or name');
  const existingRepos = Array.isArray(cap.repos) ? cap.repos : [];
  const nextRepos = existingRepos.filter(
    (r) => r.id !== target && r.slug !== target && r.repository !== target
  );
  const removed = nextRepos.length < existingRepos.length;
  const updatedCap = updateCapabilityInStore(cap.id, {
    name: cap.name,
    slug: cap.slug,
    repos: nextRepos,
  });
  return { success: true, removed, capability: updatedCap };
}

// ---------------- STICKY NOTES ----------------

export function parseRuleSetText(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^(?:\d+[.)]\s*|[-*]\s+)/, '').trim())
    .filter(Boolean);
}

export function formatRuleSetText(rules) {
  const clean = (Array.isArray(rules) ? rules : [])
    .map((r) => String(r || '').trim())
    .filter(Boolean);
  return clean.map((rule, idx) => `${idx + 1}. ${rule}`).join('\n');
}

export function normalizeGlobalHighlights(highlights, text) {
  if (!Array.isArray(highlights) || highlights.length === 0) return [];
  const source = typeof text === 'string' ? text : '';
  if (!source) return [];
  const out = [];
  const seen = new Set();
  for (const raw of highlights) {
    if (!raw || typeof raw !== 'object') continue;
    let start = Number.isInteger(raw.start) ? raw.start : -1;
    let end = Number.isInteger(raw.end) ? raw.end : -1;
    let excerpt = typeof raw.excerpt === 'string' ? raw.excerpt.trim().slice(0, 1000) : '';

    if (excerpt) {
      if (start >= 0 && end > start && end <= source.length && source.slice(start, end).trim() === excerpt) {
        // Offsets still match verbatim
      } else {
        const idx = source.indexOf(excerpt);
        if (idx >= 0) {
          start = idx;
          end = idx + excerpt.length;
        } else {
          const lowerIdx = source.toLowerCase().indexOf(excerpt.toLowerCase());
          if (lowerIdx >= 0) {
            start = lowerIdx;
            end = lowerIdx + excerpt.length;
            excerpt = source.slice(start, end);
          } else if (start >= 0 && end > start && end <= source.length) {
            excerpt = source.slice(start, end).trim().slice(0, 1000);
          } else {
            continue;
          }
        }
      }
    } else if (start >= 0 && end > start && end <= source.length) {
      excerpt = source.slice(start, end).trim().slice(0, 1000);
    } else {
      continue;
    }

    if (!excerpt) continue;
    const dedupeKey = `${start}:${end}:${excerpt.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id:
        typeof raw.id === 'string' && raw.id.trim()
          ? assertSafeKey(raw.id, 'highlight id')
          : `ghl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      start,
      end,
      excerpt,
      ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim().slice(0, 120) } : {}),
      promotedAt: typeof raw.promotedAt === 'string' && raw.promotedAt.trim() ? raw.promotedAt : new Date().toISOString(),
    });
    if (out.length >= 20) break;
  }
  return out;
}

export function normalizeGlobalRuleHighlights(ruleHighlights, rules) {
  if (!Array.isArray(ruleHighlights) || ruleHighlights.length === 0) return [];
  const cleanRules = Array.isArray(rules) ? rules.map((r) => String(r || '').trim()).filter(Boolean) : [];
  if (cleanRules.length === 0) return [];
  const out = [];
  const seenIndices = new Set();
  for (const raw of ruleHighlights) {
    if (!raw || typeof raw !== 'object') continue;
    let idx = Number.isInteger(raw.ruleIndex) ? raw.ruleIndex : -1;
    const rawText = typeof raw.ruleText === 'string' ? raw.ruleText.trim() : '';

    if (idx >= 0 && idx < cleanRules.length) {
      if (rawText && cleanRules[idx].toLowerCase() !== rawText.toLowerCase()) {
        const relocated = cleanRules.findIndex((r) => r.toLowerCase() === rawText.toLowerCase());
        if (relocated >= 0) idx = relocated;
      }
    } else if (rawText) {
      idx = cleanRules.findIndex((r) => r.toLowerCase() === rawText.toLowerCase());
    }

    if (idx < 0 || idx >= cleanRules.length || seenIndices.has(idx)) continue;
    seenIndices.add(idx);
    out.push({
      id:
        typeof raw.id === 'string' && raw.id.trim()
          ? assertSafeKey(raw.id, 'rule highlight id')
          : `grl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ruleIndex: idx,
      ruleText: cleanRules[idx],
      ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim().slice(0, 120) } : {}),
      promotedAt: typeof raw.promotedAt === 'string' && raw.promotedAt.trim() ? raw.promotedAt : new Date().toISOString(),
    });
    if (out.length >= 30) break;
  }
  return out.sort((a, b) => a.ruleIndex - b.ruleIndex);
}

export function addStickyNote(item) {
  const id = item.id || `sticky-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const noteType =
    item.noteType === 'rule_set'
      ? 'rule_set'
      : item.noteType === 'guardrail'
        ? 'guardrail'
        : item.noteType === 'memory'
          ? 'memory'
          : 'context';
  const isRuleLike = noteType === 'rule_set' || noteType === 'guardrail';
  const rawRules = Array.isArray(item.rules)
    ? item.rules.map((r) => String(r || '').trim()).filter(Boolean)
    : isRuleLike
      ? parseRuleSetText(item.text || '')
      : undefined;
  const resolvedText =
    isRuleLike
      ? rawRules && rawRules.length > 0
        ? formatRuleSetText(rawRules)
        : String(item.text || '')
      : String(item.text || '');
  const nowIso = new Date().toISOString();
  const domainTags = Array.isArray(item.domainTags)
    ? Array.from(new Set(item.domainTags.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))).slice(0, 24)
    : undefined;
  const globalHighlights = !isRuleLike
    ? normalizeGlobalHighlights(item.globalHighlights, resolvedText)
    : [];
  const globalRuleHighlights = isRuleLike
    ? normalizeGlobalRuleHighlights(item.globalRuleHighlights, rawRules || [])
    : [];
  const record = {
    id,
    scopeKey: item.scopeKey || 'root',
    noteType,
    ...(item.name !== undefined ? { name: String(item.name) } : {}),
    text: resolvedText,
    ...(isRuleLike ? { rules: rawRules || [] } : {}),
    ...(globalHighlights.length > 0 ? { globalHighlights } : {}),
    ...(globalRuleHighlights.length > 0 ? { globalRuleHighlights } : {}),
    color:
      item.color ||
      (noteType === 'guardrail' ? '#FECDD3' : noteType === 'rule_set' ? '#FED7AA' : noteType === 'memory' ? '#DDD6FE' : '#FEF08A'),
    x: Math.round(item.x ?? 200),
    y: Math.round(item.y ?? 200),
    width: Math.round(item.width ?? (isRuleLike ? 260 : 220)),
    height: Math.round(item.height ?? (isRuleLike ? 200 : 164)),
    ...(domainTags ? { domainTags } : {}),
    ...(item.domainCoordinate && typeof item.domainCoordinate === 'object'
      ? { domainCoordinate: item.domainCoordinate }
      : {}),
    ...(typeof item.sourceRef === 'string' && item.sourceRef.trim()
      ? { sourceRef: item.sourceRef.trim().slice(0, 512) }
      : {}),
    ...(typeof item.salience === 'number' && Number.isFinite(item.salience)
      ? { salience: Math.max(0.05, Math.min(5, Number(item.salience.toFixed(3)))) }
      : noteType === 'memory'
        ? { salience: 1.0 }
        : {}),
    ...(typeof item.confidence === 'number' && Number.isFinite(item.confidence)
      ? { confidence: Math.max(0, Math.min(1, Number(item.confidence.toFixed(3)))) }
      : noteType === 'memory'
        ? { confidence: 0.9 }
        : {}),
    ...(typeof item.recallCount === 'number'
      ? { recallCount: Math.max(0, Math.round(item.recallCount)) }
      : noteType === 'memory'
        ? { recallCount: 0 }
        : {}),
    ...(item.lastRecalledAt !== undefined ? { lastRecalledAt: item.lastRecalledAt } : {}),
    createdAt: typeof item.createdAt === 'string' && item.createdAt.trim() ? item.createdAt : nowIso,
    animationSeed: Number.isInteger(item.animationSeed) && item.animationSeed > 0 ? item.animationSeed : ensureNodeAnimationSeed(id, { persist: false }),
    ...(item.supersededBy !== undefined ? { supersededBy: item.supersededBy } : {}),
    ...(item.archived !== undefined ? { archived: Boolean(item.archived) } : {}),
    ...(item.sourceNoteId !== undefined ? { sourceNoteId: item.sourceNoteId } : {}),
    ...(item.isProxy !== undefined ? { isProxy: Boolean(item.isProxy) } : {}),
    ...(item.readOnly !== undefined ? { readOnly: Boolean(item.readOnly) } : {}),
    ...(item.isHeartbeat !== undefined ? { isHeartbeat: Boolean(item.isHeartbeat) } : {}),
    ...(item.heartbeatAt !== undefined ? { heartbeatAt: item.heartbeatAt } : {}),
    ...(item.taskId !== undefined ? { taskId: item.taskId } : {}),
  };
  storeState.stickyNotes = [...storeState.stickyNotes.filter((n) => n.id !== id), record];
  saveStoreToDisk();
  return record;
}

export function updateStickyNote(id, patch) {
  const idx = storeState.stickyNotes.findIndex((n) => n.id === id);
  if (idx < 0) throw new Error(`Sticky note not found: ${id}`);
  const existing = storeState.stickyNotes[idx];
  const nextType =
    patch.noteType === 'rule_set' ||
    patch.noteType === 'guardrail' ||
    patch.noteType === 'context' ||
    patch.noteType === 'memory'
      ? patch.noteType
      : existing.noteType || 'context';
  const isRuleLike = nextType === 'rule_set' || nextType === 'guardrail';

  let nextRules = existing.rules;
  let nextText = patch.text !== undefined ? String(patch.text) : existing.text;

  if (isRuleLike) {
    if (Array.isArray(patch.rules)) {
      nextRules = patch.rules.map((r) => String(r || '').trim()).filter(Boolean);
      nextText = formatRuleSetText(nextRules);
    } else if (patch.text !== undefined) {
      nextRules = parseRuleSetText(nextText);
      nextText = nextRules.length > 0 ? formatRuleSetText(nextRules) : nextText;
    } else if (!Array.isArray(nextRules)) {
      nextRules = parseRuleSetText(nextText);
      nextText = nextRules.length > 0 ? formatRuleSetText(nextRules) : nextText;
    }
  }

  const nextGlobalHighlights = !isRuleLike
    ? normalizeGlobalHighlights(
        patch.globalHighlights !== undefined ? patch.globalHighlights : existing.globalHighlights,
        nextText
      )
    : [];
  const nextGlobalRuleHighlights = isRuleLike
    ? normalizeGlobalRuleHighlights(
        patch.globalRuleHighlights !== undefined ? patch.globalRuleHighlights : existing.globalRuleHighlights,
        nextRules || []
      )
    : [];

  const updated = {
    ...existing,
    noteType: nextType,
    ...(patch.name !== undefined ? { name: String(patch.name) } : {}),
    text: nextText,
    ...(isRuleLike ? { rules: nextRules || [] } : {}),
    ...(nextGlobalHighlights.length > 0 ? { globalHighlights: nextGlobalHighlights } : {}),
    ...(nextGlobalRuleHighlights.length > 0 ? { globalRuleHighlights: nextGlobalRuleHighlights } : {}),
    ...(patch.color ? { color: String(patch.color) } : {}),
    ...(patch.x !== undefined ? { x: Math.round(patch.x) } : {}),
    ...(patch.y !== undefined ? { y: Math.round(patch.y) } : {}),
    ...(patch.width !== undefined ? { width: Math.round(patch.width) } : {}),
    ...(patch.height !== undefined ? { height: Math.round(patch.height) } : {}),
    ...(Array.isArray(patch.domainTags)
      ? {
          domainTags: Array.from(
            new Set(patch.domainTags.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))
          ).slice(0, 24),
        }
      : {}),
    ...(patch.domainCoordinate && typeof patch.domainCoordinate === 'object'
      ? { domainCoordinate: patch.domainCoordinate }
      : {}),
    ...(patch.sourceRef !== undefined
      ? { sourceRef: patch.sourceRef ? String(patch.sourceRef).trim().slice(0, 512) : null }
      : {}),
    ...(typeof patch.salience === 'number' && Number.isFinite(patch.salience)
      ? { salience: Math.max(0.05, Math.min(5, Number(patch.salience.toFixed(3)))) }
      : {}),
    ...(typeof patch.confidence === 'number' && Number.isFinite(patch.confidence)
      ? { confidence: Math.max(0, Math.min(1, Number(patch.confidence.toFixed(3)))) }
      : {}),
    ...(typeof patch.recallCount === 'number' ? { recallCount: Math.max(0, Math.round(patch.recallCount)) } : {}),
    ...(patch.lastRecalledAt !== undefined ? { lastRecalledAt: patch.lastRecalledAt } : {}),
    ...(patch.supersededBy !== undefined ? { supersededBy: patch.supersededBy } : {}),
    ...(patch.archived !== undefined ? { archived: Boolean(patch.archived) } : {}),
  };
  if (!isRuleLike && 'rules' in updated) {
    delete updated.rules;
  }
  if (nextGlobalHighlights.length === 0 && 'globalHighlights' in updated) {
    delete updated.globalHighlights;
  }
  if (nextGlobalRuleHighlights.length === 0 && 'globalRuleHighlights' in updated) {
    delete updated.globalRuleHighlights;
  }
  storeState.stickyNotes[idx] = updated;
  saveStoreToDisk();
  return updated;
}

export function promoteStickyNoteGlobalHighlight(noteId, { excerpt, start, end, label } = {}) {
  const cleanId = assertSafeKey(String(noteId || ''), 'noteId');
  const existing = (storeState.stickyNotes || []).find((n) => n.id === cleanId);
  if (!existing) throw new Error(`Sticky note not found: ${cleanId}`);
  if (existing.archived || existing.supersededBy) {
    throw new Error(`Cannot promote highlight from archived or superseded note: ${cleanId}`);
  }
  const nt = existing.noteType || 'context';
  if (nt === 'rule_set' || nt === 'guardrail') {
    throw new Error(`Note ${cleanId} is a ${nt}; promote individual rules via rule promotion instead.`);
  }
  const sourceText = String(existing.text || '');
  if (!sourceText.trim()) {
    throw new Error(`Sticky note ${cleanId} has no text to highlight.`);
  }

  let resolvedStart = -1;
  let resolvedEnd = -1;
  let resolvedExcerpt = '';

  if (typeof excerpt === 'string' && excerpt.trim()) {
    const cleanExcerpt = excerpt.trim();
    const exactIdx = sourceText.indexOf(cleanExcerpt);
    if (exactIdx >= 0) {
      resolvedStart = exactIdx;
      resolvedEnd = exactIdx + cleanExcerpt.length;
      resolvedExcerpt = cleanExcerpt;
    } else {
      const ciIdx = sourceText.toLowerCase().indexOf(cleanExcerpt.toLowerCase());
      if (ciIdx >= 0) {
        resolvedStart = ciIdx;
        resolvedEnd = ciIdx + cleanExcerpt.length;
        resolvedExcerpt = sourceText.slice(resolvedStart, resolvedEnd);
      } else {
        throw new Error(`Highlighted excerpt not found inside note ${cleanId}.`);
      }
    }
  } else if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= sourceText.length) {
    resolvedStart = start;
    resolvedEnd = end;
    resolvedExcerpt = sourceText.slice(start, end).trim();
    if (!resolvedExcerpt) throw new Error('Highlighted span contains only whitespace.');
  } else {
    throw new Error('Provide either a matching excerpt substring or valid start/end offsets within the note text.');
  }

  const current = normalizeGlobalHighlights(existing.globalHighlights, sourceText);
  const duplicate = current.find(
    (h) =>
      (h.start === resolvedStart && h.end === resolvedEnd) ||
      h.excerpt.toLowerCase() === resolvedExcerpt.toLowerCase()
  );
  if (duplicate) {
    return { note: existing, highlight: duplicate, alreadyPromoted: true };
  }

  const entry = {
    id: `ghl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    start: resolvedStart,
    end: resolvedEnd,
    excerpt: resolvedExcerpt.slice(0, 1000),
    ...(typeof label === 'string' && label.trim() ? { label: label.trim().slice(0, 120) } : {}),
    promotedAt: new Date().toISOString(),
  };
  const updated = updateStickyNote(cleanId, {
    globalHighlights: [...current, entry],
  });
  const saved = (updated.globalHighlights || []).find((h) => h.id === entry.id) || entry;
  return { note: updated, highlight: saved, alreadyPromoted: false };
}

export function unpromoteStickyNoteGlobalHighlight(noteId, { highlightId, excerpt, all } = {}) {
  const cleanId = assertSafeKey(String(noteId || ''), 'noteId');
  const existing = (storeState.stickyNotes || []).find((n) => n.id === cleanId);
  if (!existing) throw new Error(`Sticky note not found: ${cleanId}`);
  const current = normalizeGlobalHighlights(existing.globalHighlights, existing.text || '');
  let next = current;
  if (all === true) {
    next = [];
  } else if (highlightId) {
    next = current.filter((h) => h.id !== highlightId);
  } else if (typeof excerpt === 'string' && excerpt.trim()) {
    const needle = excerpt.trim().toLowerCase();
    next = current.filter((h) => h.excerpt.toLowerCase() !== needle);
  } else {
    throw new Error('Specify highlightId, excerpt, or all=true to unpromote a global context highlight.');
  }
  const removedCount = current.length - next.length;
  const updated = updateStickyNote(cleanId, { globalHighlights: next });
  return { note: updated, removedCount };
}

export function promoteStickyNoteGlobalRule(noteId, { ruleIndex, ruleNumber, ruleText, label } = {}) {
  const cleanId = assertSafeKey(String(noteId || ''), 'noteId');
  const existing = (storeState.stickyNotes || []).find((n) => n.id === cleanId);
  if (!existing) throw new Error(`Sticky note not found: ${cleanId}`);
  if (existing.archived || existing.supersededBy) {
    throw new Error(`Cannot promote rule from archived or superseded note: ${cleanId}`);
  }
  const nt = existing.noteType || 'context';
  if (nt !== 'rule_set' && nt !== 'guardrail') {
    throw new Error(`Note ${cleanId} is a ${nt}; rule promotion requires a rule_set or guardrail note.`);
  }
  const rules =
    Array.isArray(existing.rules) && existing.rules.length > 0
      ? existing.rules.map((r) => String(r || '').trim()).filter(Boolean)
      : parseRuleSetText(existing.text || '');
  if (rules.length === 0) {
    throw new Error(`Rule set ${cleanId} has no rules to promote.`);
  }

  let resolvedIdx = -1;
  if (Number.isInteger(ruleIndex) && ruleIndex >= 0 && ruleIndex < rules.length) {
    resolvedIdx = ruleIndex;
  } else if (Number.isInteger(ruleNumber) && ruleNumber >= 1 && ruleNumber <= rules.length) {
    resolvedIdx = ruleNumber - 1;
  } else if (typeof ruleText === 'string' && ruleText.trim()) {
    const needle = ruleText.trim().toLowerCase();
    resolvedIdx = rules.findIndex((r) => r.toLowerCase() === needle);
    if (resolvedIdx < 0) {
      resolvedIdx = rules.findIndex((r) => r.toLowerCase().includes(needle));
    }
  }
  if (resolvedIdx < 0) {
    throw new Error(`Target rule not found in rule_set ${cleanId} (available rules: 1..${rules.length}).`);
  }

  const current = normalizeGlobalRuleHighlights(existing.globalRuleHighlights, rules);
  const duplicate = current.find((r) => r.ruleIndex === resolvedIdx);
  if (duplicate) {
    return { note: existing, ruleHighlight: duplicate, alreadyPromoted: true };
  }

  const entry = {
    id: `grl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    ruleIndex: resolvedIdx,
    ruleText: rules[resolvedIdx],
    ...(typeof label === 'string' && label.trim() ? { label: label.trim().slice(0, 120) } : {}),
    promotedAt: new Date().toISOString(),
  };
  const updated = updateStickyNote(cleanId, {
    rules,
    globalRuleHighlights: [...current, entry],
  });
  const saved = (updated.globalRuleHighlights || []).find((r) => r.id === entry.id) || entry;
  return { note: updated, ruleHighlight: saved, alreadyPromoted: false };
}

export function unpromoteStickyNoteGlobalRule(noteId, { highlightId, ruleIndex, ruleNumber, ruleText, all } = {}) {
  const cleanId = assertSafeKey(String(noteId || ''), 'noteId');
  const existing = (storeState.stickyNotes || []).find((n) => n.id === cleanId);
  if (!existing) throw new Error(`Sticky note not found: ${cleanId}`);
  const rules =
    Array.isArray(existing.rules) && existing.rules.length > 0
      ? existing.rules
      : parseRuleSetText(existing.text || '');
  const current = normalizeGlobalRuleHighlights(existing.globalRuleHighlights, rules);
  let next = current;
  if (all === true) {
    next = [];
  } else if (highlightId) {
    next = current.filter((r) => r.id !== highlightId);
  } else if (Number.isInteger(ruleIndex)) {
    next = current.filter((r) => r.ruleIndex !== ruleIndex);
  } else if (Number.isInteger(ruleNumber)) {
    next = current.filter((r) => r.ruleIndex !== ruleNumber - 1);
  } else if (typeof ruleText === 'string' && ruleText.trim()) {
    const needle = ruleText.trim().toLowerCase();
    next = current.filter((r) => r.ruleText.toLowerCase() !== needle);
  } else {
    throw new Error('Specify highlightId, ruleIndex, ruleNumber, ruleText, or all=true to unpromote a global rule.');
  }
  const removedCount = current.length - next.length;
  const updated = updateStickyNote(cleanId, { globalRuleHighlights: next });
  return { note: updated, removedCount };
}

export function collectGlobalPromotions() {
  const notes = Array.isArray(storeState.stickyNotes) ? storeState.stickyNotes : [];
  const globalContext = [];
  const globalRules = [];
  for (const note of notes) {
    if (!note || note.archived || note.supersededBy || note.isHeartbeat) continue;
    const nt = note.noteType || 'context';
    const isRuleLike = nt === 'rule_set' || nt === 'guardrail';
    const domainTags = Array.isArray(note.domainTags) ? note.domainTags : [];
    if (!isRuleLike && Array.isArray(note.globalHighlights) && note.globalHighlights.length > 0) {
      const synced = normalizeGlobalHighlights(note.globalHighlights, note.text || '');
      for (const hl of synced) {
        globalContext.push({
          id: hl.id,
          sourceNoteId: note.id,
          sourceNoteName: note.name || 'Context Note',
          sourceNoteType: nt,
          scopeKey: note.scopeKey || 'visions:root',
          domainTags,
          start: hl.start,
          end: hl.end,
          excerpt: hl.excerpt,
          ...(hl.label ? { label: hl.label } : {}),
          promotedAt: hl.promotedAt,
        });
      }
    }
    if (isRuleLike && Array.isArray(note.globalRuleHighlights) && note.globalRuleHighlights.length > 0) {
      const rules =
        Array.isArray(note.rules) && note.rules.length > 0
          ? note.rules
          : parseRuleSetText(note.text || '');
      const synced = normalizeGlobalRuleHighlights(note.globalRuleHighlights, rules);
      for (const rl of synced) {
        globalRules.push({
          id: rl.id,
          sourceNoteId: note.id,
          sourceNoteName: note.name || (nt === 'guardrail' ? 'Guardrail' : 'Rule Set'),
          sourceNoteType: nt,
          scopeKey: note.scopeKey || 'visions:root',
          domainTags,
          ruleIndex: rl.ruleIndex,
          ruleNumber: rl.ruleIndex + 1,
          ruleText: rl.ruleText,
          ...(rl.label ? { label: rl.label } : {}),
          promotedAt: rl.promotedAt,
        });
      }
    }
  }
  return { globalContext, globalRules };
}

export function getAgentAttention() {
  return storeState.agentAttention ? { ...storeState.agentAttention } : null;
}

export function getCoRecallEdges() {
  return Array.isArray(storeState.coRecallEdges) ? [...storeState.coRecallEdges] : [];
}

/**
 * Hebbian co-recall learning: strengthens implicit associative edges between entities
 * retrieved and used together in the same session (bounded to 500 edges).
 */
export function recordCoRecall(entityIds = [], nowIso = new Date().toISOString()) {
  const unique = Array.from(new Set((Array.isArray(entityIds) ? entityIds : []).map((id) => String(id || '').trim()).filter(Boolean))).slice(0, 8);
  if (unique.length < 2) return [];
  const existing = Array.isArray(storeState.coRecallEdges) ? [...storeState.coRecallEdges] : [];
  const byPair = new Map();
  for (const edge of existing) {
    if (!edge?.source || !edge?.target) continue;
    const key = edge.source < edge.target ? `${edge.source}::${edge.target}` : `${edge.target}::${edge.source}`;
    byPair.set(key, edge);
  }
  const touched = [];
  for (let i = 0; i < unique.length; i += 1) {
    for (let j = i + 1; j < unique.length; j += 1) {
      const a = unique[i] < unique[j] ? unique[i] : unique[j];
      const b = unique[i] < unique[j] ? unique[j] : unique[i];
      const key = `${a}::${b}`;
      const prev = byPair.get(key);
      const count = (prev?.count || 0) + 1;
      const weight = Number(Math.min(1, 0.25 + Math.log1p(count) * 0.28).toFixed(4));
      const next = { source: a, target: b, count, weight, updatedAt: nowIso };
      byPair.set(key, next);
      touched.push(next);
    }
  }
  storeState.coRecallEdges = Array.from(byPair.values())
    .sort((x, y) => y.weight - x.weight || String(y.updatedAt).localeCompare(String(x.updatedAt)))
    .slice(0, 500);
  saveStoreToDisk();
  return touched;
}

export function setAgentAttention(attention) {
  if (!attention || typeof attention !== 'object') {
    storeState.agentAttention = null;
  } else {
    storeState.agentAttention = {
      actorId: String(attention.actorId || 'mcp-agent').slice(0, 120),
      label: String(attention.label || 'MCP Agent Focus').slice(0, 160),
      x: Number(attention.x ?? 0),
      y: Number(attention.y ?? 0),
      z: Number(attention.z ?? 0),
      radius: Number.isFinite(Number(attention.radius)) ? Math.max(20, Math.min(1200, Number(attention.radius))) : 280,
      domainTags: Array.isArray(attention.domainTags)
        ? attention.domainTags.map((t) => String(t)).slice(0, 12)
        : [],
      query: typeof attention.query === 'string' ? attention.query.slice(0, 240) : '',
      updatedAt: new Date().toISOString(),
    };
  }
  saveStoreToDisk();
  return getAgentAttention();
}

export function resolveApplicableConstraints({
  targetScopeKey,
  parentScopeKeys = [],
  targetNodeId = null,
} = {}) {
  const allNotes = Array.isArray(storeState.stickyNotes) ? storeState.stickyNotes : [];
  const customEdges = Array.isArray(storeState.customEdges) ? storeState.customEdges : [];
  const seenNoteIds = new Set();
  const ruleSets = [];

  const collectFromNote = (note, inherited) => {
    if (!note || note.isHeartbeat || note.noteType !== 'rule_set') return;
    const stableId = note.sourceNoteId || note.id;
    if (seenNoteIds.has(stableId)) return;
    const rules =
      Array.isArray(note.rules) && note.rules.length > 0
        ? note.rules.map((r) => String(r || '').trim()).filter(Boolean)
        : parseRuleSetText(note.text || '');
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

  if (targetScopeKey) {
    for (const note of allNotes) {
      if (note.scopeKey === targetScopeKey) {
        collectFromNote(note, Boolean(note.isProxy));
      }
    }
  }

  if (targetNodeId && customEdges.length > 0) {
    const connectedSourceIds = new Set(
      customEdges.filter((e) => e.target === targetNodeId).map((e) => e.source)
    );
    for (const note of allNotes) {
      if (
        connectedSourceIds.has(note.id) ||
        (note.sourceNoteId && connectedSourceIds.has(note.sourceNoteId))
      ) {
        collectFromNote(note, note.scopeKey !== targetScopeKey || Boolean(note.isProxy));
      }
    }
  }

  const constraints = [];
  const statements = [];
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

export function deleteStickyNote(id) {
  const before = storeState.stickyNotes.length;
  storeState.stickyNotes = storeState.stickyNotes.filter((n) => n.id !== id);
  saveStoreToDisk();
  return { success: true, id, deleted: storeState.stickyNotes.length < before };
}

// ---------------- GROUPING BOXES ----------------

export function addGroupingBox(item) {
  const id = item.id || `group-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    scopeKey: item.scopeKey || 'root',
    title: item.title || 'Group',
    color: item.color || '#E04819',
    x: Math.round(item.x ?? 200),
    y: Math.round(item.y ?? 200),
    width: Math.round(item.width ?? 480),
    height: Math.round(item.height ?? 300),
    ...(item.autoGenerated !== undefined ? { autoGenerated: Boolean(item.autoGenerated) } : {}),
    ...(typeof item.autoGroupKey === 'string' && item.autoGroupKey.trim()
      ? { autoGroupKey: item.autoGroupKey.trim().slice(0, 160) }
      : {}),
    ...(Array.isArray(item.memberVisionIds)
      ? { memberVisionIds: item.memberVisionIds.map((v) => String(v)).slice(0, 200) }
      : {}),
    ...(typeof item.similarityThreshold === 'number' ? { similarityThreshold: item.similarityThreshold } : {}),
    ...(typeof item.exitThreshold === 'number' ? { exitThreshold: item.exitThreshold } : {}),
    ...(typeof item.averageSimilarity === 'number' ? { averageSimilarity: item.averageSimilarity } : {}),
    ...(Array.isArray(item.domainTags)
      ? { domainTags: item.domainTags.map((t) => String(t)).slice(0, 32) }
      : {}),
    ...(typeof item.algorithmVersion === 'string' && item.algorithmVersion.trim()
      ? { algorithmVersion: item.algorithmVersion.trim().slice(0, 64) }
      : {}),
  };
  storeState.groupBoxes = [...storeState.groupBoxes.filter((b) => b.id !== id), record];
  saveStoreToDisk();
  return record;
}

export function updateGroupingBox(id, patch) {
  const idx = storeState.groupBoxes.findIndex((b) => b.id === id);
  if (idx < 0) throw new Error(`Grouping box not found: ${id}`);
  const existing = storeState.groupBoxes[idx];
  const updated = {
    ...existing,
    ...(patch.title !== undefined ? { title: String(patch.title) } : {}),
    ...(patch.color ? { color: String(patch.color) } : {}),
    ...(patch.x !== undefined ? { x: Math.round(patch.x) } : {}),
    ...(patch.y !== undefined ? { y: Math.round(patch.y) } : {}),
    ...(patch.width !== undefined ? { width: Math.round(patch.width) } : {}),
    ...(patch.height !== undefined ? { height: Math.round(patch.height) } : {}),
    ...(patch.autoGenerated !== undefined ? { autoGenerated: Boolean(patch.autoGenerated) } : {}),
    ...(typeof patch.autoGroupKey === 'string' ? { autoGroupKey: patch.autoGroupKey.trim().slice(0, 160) } : {}),
    ...(Array.isArray(patch.memberVisionIds)
      ? { memberVisionIds: patch.memberVisionIds.map((v) => String(v)).slice(0, 200) }
      : {}),
    ...(typeof patch.similarityThreshold === 'number' ? { similarityThreshold: patch.similarityThreshold } : {}),
    ...(typeof patch.exitThreshold === 'number' ? { exitThreshold: patch.exitThreshold } : {}),
    ...(typeof patch.averageSimilarity === 'number' ? { averageSimilarity: patch.averageSimilarity } : {}),
    ...(Array.isArray(patch.domainTags)
      ? { domainTags: patch.domainTags.map((t) => String(t)).slice(0, 32) }
      : {}),
    ...(typeof patch.algorithmVersion === 'string' ? { algorithmVersion: patch.algorithmVersion.trim().slice(0, 64) } : {}),
  };
  storeState.groupBoxes[idx] = updated;
  saveStoreToDisk();
  return updated;
}

export function deleteGroupingBox(id) {
  const before = storeState.groupBoxes.length;
  storeState.groupBoxes = storeState.groupBoxes.filter((b) => b.id !== id);
  saveStoreToDisk();
  return { success: true, id, deleted: storeState.groupBoxes.length < before };
}

// ---------------- BRANCHING NODES ----------------

export function defaultPortLabelsForKind(kind, count) {
  const portCount = Math.min(4, Math.max(2, Math.round(count || 3)));
  if (kind === 'multi_in_single_out') {
    return Array.from({ length: portCount }, (_, i) => `In ${i + 1}`);
  }
  if (kind === 'single_in_multi_out') {
    const defaultNames = ['Route A', 'Route B', 'Fallback', 'Escalation'];
    return Array.from({ length: portCount }, (_, i) => defaultNames[i] || `Out ${i + 1}`);
  }
  return Array.from({ length: portCount }, (_, i) => `Lane ${i + 1}`);
}

export function addBranchingNode(item) {
  const kind = item.kind;
  if (!['multi_in_single_out', 'single_in_multi_out', 'fan_out'].includes(kind)) {
    throw new Error(`Invalid branching node kind: ${kind}`);
  }
  const id = item.id || `branch-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const portCount = Math.min(4, Math.max(2, Math.round(item.portCount ?? 3)));
  const meta = {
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
  }[kind];

  const record = {
    id,
    scopeKey: item.scopeKey || 'root',
    kind,
    title: item.title || meta.title,
    rule: item.rule || meta.rule,
    description: item.description || meta.description,
    portCount,
    portLabels: Array.isArray(item.portLabels) && item.portLabels.length > 0
      ? item.portLabels.slice(0, portCount)
      : defaultPortLabelsForKind(kind, portCount),
    x: Math.round(item.x ?? 300),
    y: Math.round(item.y ?? 300),
  };

  storeState.branchingNodes = [...storeState.branchingNodes.filter((n) => n.id !== id), record];
  saveStoreToDisk();
  return record;
}

export function updateBranchingNode(id, patch) {
  const idx = storeState.branchingNodes.findIndex((n) => n.id === id);
  if (idx < 0) throw new Error(`Branching node not found: ${id}`);
  const existing = storeState.branchingNodes[idx];
  const portCount = patch.portCount !== undefined
    ? Math.min(4, Math.max(2, Math.round(patch.portCount)))
    : existing.portCount;

  let portLabels = existing.portLabels;
  if (Array.isArray(patch.portLabels)) {
    portLabels = patch.portLabels.slice(0, portCount);
  } else if (portCount !== existing.portCount) {
    portLabels = defaultPortLabelsForKind(existing.kind, portCount);
  }

  const updated = {
    ...existing,
    ...(patch.title !== undefined ? { title: String(patch.title) } : {}),
    ...(patch.rule !== undefined ? { rule: String(patch.rule) } : {}),
    ...(patch.description !== undefined ? { description: String(patch.description) } : {}),
    portCount,
    portLabels,
    ...(patch.x !== undefined ? { x: Math.round(patch.x) } : {}),
    ...(patch.y !== undefined ? { y: Math.round(patch.y) } : {}),
  };
  storeState.branchingNodes[idx] = updated;
  saveStoreToDisk();
  return updated;
}

export function deleteBranchingNode(id) {
  const beforeNodes = storeState.branchingNodes.length;
  storeState.branchingNodes = storeState.branchingNodes.filter((n) => n.id !== id);
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter(
    (e) => e.source !== id && e.target !== id
  );
  saveStoreToDisk();
  return {
    success: true,
    id,
    deleted: storeState.branchingNodes.length < beforeNodes,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

// ---------------- CUSTOM DOMAIN NODES ----------------

export function addCustomDomainNode(item) {
  const domainKind = item.domainKind;
  if (!['vision', 'goal', 'task', 'system', 'subsystem'].includes(domainKind)) {
    throw new Error(`Invalid custom domain kind: ${domainKind}`);
  }
  const scopeKey = assertSafeKey(item.scopeKey || 'root', 'scopeKey');
  const id = item.id
    ? assertSafeKey(String(item.id), 'node id')
    : `custom-${domainKind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const inputType = normalizePortType(item.inputType, 'string');
  const outputType = normalizePortType(item.outputType, 'string');
  const resolvedInputType = inputType === 'any' ? 'string' : inputType;
  const resolvedOutputType = outputType === 'any' ? 'string' : outputType;
  const executionActorType =
    domainKind === 'task'
      ? item.executionActorType === 'human'
        ? 'human'
        : 'agent'
      : undefined;

  const record = {
    id,
    scopeKey,
    domainKind,
    parentId: item.parentId || null,
    ...(executionActorType ? { executionActorType } : {}),
    inputType: resolvedInputType,
    outputType: resolvedOutputType,
    inputFields: normalizeFieldSpecs(item.inputFields, 'input', resolvedInputType),
    outputFields: normalizeFieldSpecs(item.outputFields, 'output', resolvedOutputType),
    readableKey:
      item.readableKey ||
      `${domainKind.toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    title: item.title || `Custom ${domainKind.charAt(0).toUpperCase() + domainKind.slice(1)}`,
    description: item.description || 'User-created custom flow node.',
    status: item.status || (executionActorType === 'human' ? 'queued' : 'active'),
    subtitle:
      domainKind === 'system' || domainKind === 'subsystem'
        ? 'service'
        : executionActorType === 'human'
          ? 'human_review'
          : 'flow',
    x: Math.round(item.x ?? 300),
    y: Math.round(item.y ?? 300),
    ...(Array.isArray(item.domainTags)
      ? {
          domainTags: Array.from(
            new Set(item.domainTags.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))
          ).slice(0, 24),
        }
      : {}),
    ...(item.domainCoordinate && typeof item.domainCoordinate === 'object'
      ? { domainCoordinate: item.domainCoordinate }
      : {}),
    ...(item.linkedRepo && typeof item.linkedRepo === 'object' && item.linkedRepo.repository
      ? { linkedRepo: normalizeLinkedRepo(item.linkedRepo) }
      : {}),
    ...(typeof item.convertedFromVisionId === 'string' && item.convertedFromVisionId.trim()
      ? { convertedFromVisionId: item.convertedFromVisionId.trim() }
      : {}),
    ...(item.convertedFromKind === 'vision' ||
    item.convertedFromKind === 'goal' ||
    item.convertedFromKind === 'task'
      ? { convertedFromKind: item.convertedFromKind }
      : {}),
    ...(item.subsystemRole === 'service' || item.subsystemRole === 'internal_subsystem'
      ? { subsystemRole: item.subsystemRole }
      : {}),
    ...(Array.isArray(item.transferredCapabilities)
      ? { transferredCapabilities: item.transferredCapabilities }
      : {}),
  };
  record.animationSeed = Number.isInteger(item.animationSeed) && item.animationSeed > 0
    ? item.animationSeed
    : ensureNodeAnimationSeed(id, { persist: false });
  storeState.customDomainNodes = [
    ...storeState.customDomainNodes.filter((n) => n.id !== id),
    record,
  ];
  saveStoreToDisk();
  return record;
}

export function updateCustomDomainNode(id, patch) {
  const cleanId = assertSafeKey(id, 'node id');
  const idx = storeState.customDomainNodes.findIndex((n) => n.id === cleanId);
  if (idx < 0) throw new Error(`Custom domain node not found: ${cleanId}`);
  const existing = storeState.customDomainNodes[idx];
  const nextInputType =
    patch.inputType !== undefined
      ? normalizePortType(patch.inputType, existing.inputType || 'string')
      : existing.inputType || 'string';
  const nextOutputType =
    patch.outputType !== undefined
      ? normalizePortType(patch.outputType, existing.outputType || 'string')
      : existing.outputType || 'string';

  const updated = {
    ...existing,
    ...(patch.title !== undefined ? { title: String(patch.title).trim() || existing.title } : {}),
    ...(patch.description !== undefined ? { description: String(patch.description) } : {}),
    ...(patch.status !== undefined ? { status: String(patch.status).trim() || existing.status } : {}),
    ...(patch.readableKey !== undefined ? { readableKey: String(patch.readableKey).trim() || existing.readableKey } : {}),
    ...(patch.parentId !== undefined ? { parentId: patch.parentId || null } : {}),
    ...(existing.domainKind === 'task' && patch.executionActorType !== undefined
      ? { executionActorType: patch.executionActorType === 'human' ? 'human' : 'agent' }
      : {}),
    inputType: nextInputType,
    outputType: nextOutputType,
    ...(patch.inputFields !== undefined
      ? { inputFields: normalizeFieldSpecs(patch.inputFields, 'input', nextInputType) }
      : {}),
    ...(patch.outputFields !== undefined
      ? { outputFields: normalizeFieldSpecs(patch.outputFields, 'output', nextOutputType) }
      : {}),
    ...(patch.x !== undefined ? { x: Math.round(patch.x) } : {}),
    ...(patch.y !== undefined ? { y: Math.round(patch.y) } : {}),
    ...(Array.isArray(patch.domainTags)
      ? {
          domainTags: Array.from(
            new Set(patch.domainTags.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))
          ).slice(0, 24),
        }
      : {}),
    ...(patch.domainCoordinate && typeof patch.domainCoordinate === 'object'
      ? { domainCoordinate: patch.domainCoordinate }
      : {}),
    ...(patch.linkedRepo !== undefined
      ? patch.linkedRepo && typeof patch.linkedRepo === 'object' && patch.linkedRepo.repository
        ? { linkedRepo: normalizeLinkedRepo(patch.linkedRepo) }
        : { linkedRepo: undefined }
      : {}),
    ...(patch.convertedFromVisionId !== undefined
      ? { convertedFromVisionId: patch.convertedFromVisionId ? String(patch.convertedFromVisionId).trim() : null }
      : {}),
    ...(patch.convertedFromKind !== undefined
      ? {
          convertedFromKind:
            patch.convertedFromKind === 'vision' ||
            patch.convertedFromKind === 'goal' ||
            patch.convertedFromKind === 'task'
              ? patch.convertedFromKind
              : null,
        }
      : {}),
    ...(patch.subsystemRole !== undefined
      ? {
          subsystemRole:
            patch.subsystemRole === 'service' || patch.subsystemRole === 'internal_subsystem'
              ? patch.subsystemRole
              : undefined,
        }
      : {}),
    ...(Array.isArray(patch.transferredCapabilities)
      ? { transferredCapabilities: patch.transferredCapabilities }
      : {}),
  };
  storeState.customDomainNodes[idx] = updated;
  saveStoreToDisk();
  return updated;
}

export function deleteCustomDomainNode(id) {
  const cleanId = assertSafeKey(id, 'node id');
  const beforeNodes = storeState.customDomainNodes.length;
  storeState.customDomainNodes = storeState.customDomainNodes.filter((n) => n.id !== cleanId);
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter(
    (e) => e.source !== cleanId && e.target !== cleanId
  );
  if (storeState.nodePortSchemas && storeState.nodePortSchemas[cleanId]) {
    const nextSchemas = { ...storeState.nodePortSchemas };
    delete nextSchemas[cleanId];
    storeState.nodePortSchemas = nextSchemas;
  }
  if (storeState.nodeColors?.byNodeId?.[cleanId]) {
    const nextByNodeId = { ...storeState.nodeColors.byNodeId };
    delete nextByNodeId[cleanId];
    storeState.nodeColors = { ...storeState.nodeColors, byNodeId: nextByNodeId };
  }
  if (storeState.nodeIcons?.byNodeId?.[cleanId]) {
    const nextByNodeId = { ...storeState.nodeIcons.byNodeId };
    delete nextByNodeId[cleanId];
    storeState.nodeIcons = { ...storeState.nodeIcons, byNodeId: nextByNodeId };
  }
  if (storeState.deadlineOverrides?.[cleanId]) {
    const nextDeadlines = { ...storeState.deadlineOverrides };
    delete nextDeadlines[cleanId];
    storeState.deadlineOverrides = nextDeadlines;
  }
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    deleted: storeState.customDomainNodes.length < beforeNodes,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

// ---------------- ATAX STORAGE GITHUB ACCOUNT & BACKUP PLAN ----------------

export function getAtaxGitHubAccount() {
  const cfg = normalizeAtaxGitHubAccount(storeState.ataxGitHubAccount);
  return {
    ...cfg,
    configured: Boolean(cfg.alias && cfg.owner),
    skillsOnlyRepoFullName: cfg.owner ? `${cfg.owner}/${cfg.skillsOnlyRepo}` : null,
    capabilitiesRepoFullName: cfg.owner ? `${cfg.owner}/${cfg.capabilitiesRepo}` : null,
  };
}

export function setAtaxGitHubAccount(input = {}) {
  const current = normalizeAtaxGitHubAccount(storeState.ataxGitHubAccount);
  if (input === null || input?.clear === true || (input?.alias === null && input?.owner === null)) {
    storeState.ataxGitHubAccount = normalizeAtaxGitHubAccount(null);
    saveStoreToDisk();
    return getAtaxGitHubAccount();
  }
  const alias = input?.alias !== undefined ? input.alias : current.alias;
  const owner = input?.owner !== undefined ? input.owner : current.owner;
  if (!alias || !String(alias).trim()) {
    throw new Error('A GitHub account alias is required to designate the ATAX Storage GitHub Account.');
  }
  if (!owner || !String(owner).trim()) {
    throw new Error('A GitHub owner/username is required to designate the ATAX Storage GitHub Account.');
  }
  storeState.ataxGitHubAccount = normalizeAtaxGitHubAccount({
    alias: String(alias).trim(),
    owner: String(owner).trim(),
    skillsOnlyRepo: input?.skillsOnlyRepo || current.skillsOnlyRepo || DEFAULT_ATAX_SKILLS_ONLY_REPO,
    capabilitiesRepo: input?.capabilitiesRepo || current.capabilitiesRepo || DEFAULT_ATAX_CAPABILITIES_REPO,
    updatedAt: new Date().toISOString(),
  });
  saveStoreToDisk();
  return getAtaxGitHubAccount();
}

export function getAtaxCapabilitiesBackupPlan(options = {}) {
  const capabilities = Array.isArray(options.capabilities)
    ? options.capabilities
    : mergeCapabilitiesWithStore(Array.isArray(options.baseCapabilities) ? options.baseCapabilities : []);
  const workflows = Array.isArray(options.workflows)
    ? options.workflows
    : Array.isArray(storeState.workflows)
      ? storeState.workflows
      : [];
  const account = options.ataxGitHubAccount
    ? normalizeAtaxGitHubAccount(options.ataxGitHubAccount)
    : normalizeAtaxGitHubAccount(storeState.ataxGitHubAccount);
  return buildAtaxCapabilityRepoPlan({
    capabilities,
    workflows,
    ataxGitHubAccount: account,
  });
}

export function convertVisionToSystemInStore(visionId, options = {}) {
  const cleanVisionId = assertSafeKey(String(visionId || options.vision?.id || ''), 'visionId');
  const existingCustomNodes = Array.isArray(storeState.customDomainNodes)
    ? storeState.customDomainNodes
    : [];
  const vision =
    options.vision ||
    existingCustomNodes.find((n) => n.id === cleanVisionId && n.domainKind === 'vision');
  if (!vision) {
    throw new Error(`Vision not found: ${cleanVisionId}`);
  }

  const effectiveSourceScope =
    typeof options.sourceScopeKey === 'string' && options.sourceScopeKey.trim()
      ? options.sourceScopeKey.trim()
      : typeof vision.scopeKey === 'string' && vision.scopeKey.trim()
        ? vision.scopeKey.trim()
        : 'visions:root';

  const goals = Array.isArray(options.goals)
    ? options.goals
    : existingCustomNodes
        .filter((n) => n.domainKind === 'goal' && n.parentId === cleanVisionId)
        .map((g) => ({ ...g, visionId: g.parentId }));

  const tasks = Array.isArray(options.tasks)
    ? options.tasks
    : existingCustomNodes
        .filter((n) => n.domainKind === 'task')
        .map((t) => ({ ...t, goalId: t.parentId }));

  const attachedCapabilities = Array.isArray(options.attachedCapabilities)
    ? options.attachedCapabilities
    : Array.isArray(storeState.attachedCapabilities)
      ? storeState.attachedCapabilities
      : [];

  const capabilitiesCatalog = Array.isArray(options.capabilitiesCatalog)
    ? options.capabilitiesCatalog
    : mergeCapabilitiesWithStore([]);

  const baseCustomEdges = Array.isArray(options.customEdges)
    ? [...options.customEdges]
    : Array.isArray(storeState.customEdges)
      ? [...storeState.customEdges]
      : [];

  // Also gather ambient proximity-bound capability edges (auto-prox-cap:*) for Vision & inner Vision scopes
  if (storeState.autoConnectProximity !== false) {
    const scopesToCheck = [effectiveSourceScope, `visions:vision:${cleanVisionId}`];
    const seenEdgeIds = new Set(baseCustomEdges.map((e) => e?.id).filter(Boolean));
    for (const sc of scopesToCheck) {
      try {
        const reconciled = reconcileScopeSemanticSpace(sc, { baseCapabilities: capabilitiesCatalog, persist: false });
        for (const pe of reconciled?.proximityEdges || []) {
          if (pe?.id && !seenEdgeIds.has(pe.id) && pe.kind === 'capability') {
            seenEdgeIds.add(pe.id);
            baseCustomEdges.push({
              id: pe.id,
              scopeKey: sc,
              source: pe.source,
              target: pe.target,
              sourceHandle: 'out-cap',
              targetHandle: 'in-cap',
            });
          }
        }
      } catch {
        // Ignore reconciliation errors for non-semantic or unpopulated scopes
      }
    }
  }

  const ataxAccount = options.ataxGitHubAccount
    ? normalizeAtaxGitHubAccount(options.ataxGitHubAccount)
    : normalizeAtaxGitHubAccount(storeState.ataxGitHubAccount);

  const result = convertVisionHierarchyToSystem({
    vision,
    goals,
    tasks,
    attachedCapabilities,
    customEdges: baseCustomEdges,
    capabilitiesCatalog,
    linkedRepo: options.linkedRepo,
    subsystemRepoOverrides: options.subsystemRepoOverrides || {},
    idPrefix: options.idPrefix,
    sourceScopeKey: effectiveSourceScope,
    targetScopeKey: options.targetScopeKey || effectiveSourceScope,
    autoCreateInAtaxAccount: Boolean(options.autoCreateInAtaxAccount),
    ataxGitHubAccount: ataxAccount,
  });

  const convertedOriginalIds = new Set(Object.keys(result.idMap || {}));
  const removedEdgeIdSet = new Set(result.removedEdgeIds || []);
  const removedAttachedIdSet = new Set(result.removedAttachedCapabilityIds || []);

  storeState.customDomainNodes = [
    ...existingCustomNodes.filter(
      (n) => !convertedOriginalIds.has(n.id) && n.convertedFromVisionId !== vision.id
    ),
    ...result.allNodes,
  ];
  storeState.customEdges = [
    ...(Array.isArray(storeState.customEdges) ? storeState.customEdges : []).filter(
      (e) => !removedEdgeIdSet.has(e.id)
    ),
    ...result.remappedEdges,
  ];
  storeState.attachedCapabilities = (
    Array.isArray(storeState.attachedCapabilities) ? storeState.attachedCapabilities : []
  ).filter((ac) => !removedAttachedIdSet.has(ac.id));

  // Self-improving loop: when stored in the designated ATAX GitHub Account,
  // sync the System & Subsystems back into ATAX's Capability Ledger so they appear globally with tags.
  const syncedCapabilities = [];
  if (
    result.managedAsAtaxCapability &&
    options.syncToCapabilityLedger !== false &&
    Array.isArray(result.generatedCapabilityEntries) &&
    result.generatedCapabilityEntries.length > 0
  ) {
    for (const entry of result.generatedCapabilityEntries) {
      const savedCap = createCapabilityInStore(entry, capabilitiesCatalog);
      syncedCapabilities.push(savedCap);
    }
  }

  saveStoreToDisk();
  return {
    ...result,
    syncedCapabilities,
  };
}

// ---------------- NODE PORT SCHEMAS ----------------

export function getNodePortSchema(nodeId) {
  const cleanId = assertSafeKey(nodeId, 'nodeId');
  const domainNode = (storeState.customDomainNodes || []).find((n) => n.id === cleanId);
  const override = storeState.nodePortSchemas?.[cleanId] || {};
  const inputType = override.inputType || domainNode?.inputType || 'string';
  const outputType = override.outputType || domainNode?.outputType || 'string';
  const inputFields = override.inputFields || domainNode?.inputFields || normalizeFieldSpecs(null, 'input', inputType);
  const outputFields = override.outputFields || domainNode?.outputFields || normalizeFieldSpecs(null, 'output', outputType);
  return {
    nodeId: cleanId,
    inputType,
    outputType,
    inputFields,
    outputFields,
    hasOverride: Boolean(storeState.nodePortSchemas?.[cleanId]),
  };
}

export function setNodePortSchema(nodeId, schema) {
  const cleanId = assertSafeKey(nodeId, 'nodeId');
  const existing = storeState.nodePortSchemas?.[cleanId] || {};
  const inputType = schema.inputType !== undefined
    ? normalizePortType(schema.inputType, existing.inputType || 'string')
    : existing.inputType || 'string';
  const outputType = schema.outputType !== undefined
    ? normalizePortType(schema.outputType, existing.outputType || 'string')
    : existing.outputType || 'string';
  const inputFields = schema.inputFields !== undefined
    ? normalizeFieldSpecs(schema.inputFields, 'input', inputType)
    : existing.inputFields || normalizeFieldSpecs(null, 'input', inputType);
  const outputFields = schema.outputFields !== undefined
    ? normalizeFieldSpecs(schema.outputFields, 'output', outputType)
    : existing.outputFields || normalizeFieldSpecs(null, 'output', outputType);

  const nextSchema = { inputType, outputType, inputFields, outputFields };
  storeState.nodePortSchemas = {
    ...(storeState.nodePortSchemas || {}),
    [cleanId]: nextSchema,
  };

  const domainIdx = (storeState.customDomainNodes || []).findIndex((n) => n.id === cleanId);
  if (domainIdx >= 0) {
    storeState.customDomainNodes[domainIdx] = {
      ...storeState.customDomainNodes[domainIdx],
      ...nextSchema,
    };
  }
  saveStoreToDisk();
  return { success: true, nodeId: cleanId, ...nextSchema };
}

// ---------------- SCOPED OBJECT VARIABLES ----------------

export function listObjectVariables(scopeKey) {
  const items = Array.isArray(storeState.objectVariables) ? storeState.objectVariables : [];
  if (!scopeKey) return [...items];
  const cleanScope = assertSafeKey(scopeKey, 'scopeKey');
  return items.filter((v) => v.scopeKey === cleanScope);
}

export function addObjectVariable(item) {
  const scopeKey = assertSafeKey(item.scopeKey || 'visions:root', 'scopeKey');
  const ownerScope = ['vision', 'goal', 'task'].includes(item.ownerScope) ? item.ownerScope : 'vision';
  const ownerId = assertSafeKey(String(item.ownerId || 'root'), 'ownerId');
  const name = String(item.name || 'variable').trim().slice(0, 120) || 'variable';
  const id = item.id
    ? assertSafeKey(String(item.id), 'variable id')
    : `objvar-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const valueType = normalizePortType(item.valueType, 'string');
  const operation = ['definition', 'get', 'set', 'both'].includes(item.operation)
    ? item.operation
    : 'both';
  const record = {
    id,
    scopeKey,
    ownerScope,
    ownerId,
    variableKey:
      item.variableKey || `var:${ownerScope}:${ownerId}:${name.toLowerCase()}-${Date.now().toString(36)}`,
    operation,
    ...(item.portBinding ? { portBinding: item.portBinding === 'output' ? 'output' : 'input' } : {}),
    ...(Array.isArray(item.schemaFields)
      ? { schemaFields: normalizeFieldSpecs(item.schemaFields, 'input', valueType) }
      : {}),
    name,
    valueType,
    value: typeof item.value === 'string' ? item.value.slice(0, 4000) : '',
    ...(typeof item.description === 'string' ? { description: item.description.slice(0, 512) } : {}),
    x: Math.round(item.x ?? 260),
    y: Math.round(item.y ?? 260),
  };
  storeState.objectVariables = [...(storeState.objectVariables || []).filter((v) => v.id !== id), record];
  saveStoreToDisk();
  return record;
}

export function updateObjectVariable(id, patch) {
  const cleanId = assertSafeKey(id, 'variable id');
  const idx = (storeState.objectVariables || []).findIndex((v) => v.id === cleanId);
  if (idx < 0) throw new Error(`Object variable not found: ${cleanId}`);
  const existing = storeState.objectVariables[idx];
  const valueType =
    patch.valueType !== undefined ? normalizePortType(patch.valueType, existing.valueType) : existing.valueType;
  const updated = {
    ...existing,
    ...(patch.name !== undefined ? { name: String(patch.name).trim() || existing.name } : {}),
    valueType,
    ...(patch.value !== undefined ? { value: String(patch.value).slice(0, 4000) } : {}),
    ...(patch.description !== undefined ? { description: String(patch.description).slice(0, 512) } : {}),
    ...(patch.operation !== undefined && ['definition', 'get', 'set', 'both'].includes(patch.operation)
      ? { operation: patch.operation }
      : {}),
    ...(Array.isArray(patch.schemaFields)
      ? { schemaFields: normalizeFieldSpecs(patch.schemaFields, 'input', valueType) }
      : {}),
    ...(patch.x !== undefined ? { x: Math.round(patch.x) } : {}),
    ...(patch.y !== undefined ? { y: Math.round(patch.y) } : {}),
  };
  storeState.objectVariables[idx] = updated;
  saveStoreToDisk();
  return updated;
}

export function deleteObjectVariable(id) {
  const cleanId = assertSafeKey(id, 'variable id');
  const before = (storeState.objectVariables || []).length;
  storeState.objectVariables = (storeState.objectVariables || []).filter((v) => v.id !== cleanId);
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter((e) => e.source !== cleanId && e.target !== cleanId);
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    deleted: storeState.objectVariables.length < before,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

// ---------------- FIELD BREAK NODES ----------------

export function addFieldBreakNode(item) {
  const scopeKey = assertSafeKey(item.scopeKey || 'visions:root', 'scopeKey');
  const direction = item.direction === 'break_input' ? 'break_input' : 'break_output';
  const parentType = normalizePortType(item.parentType, 'json');
  const id = item.id
    ? assertSafeKey(String(item.id), 'field break id')
    : `fbreak-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    scopeKey,
    direction,
    title:
      (typeof item.title === 'string' && item.title.trim()) ||
      (direction === 'break_output' ? 'Break Fields (Get)' : 'Assemble Fields (Set)'),
    parentType,
    sourceVariableId: item.sourceVariableId || null,
    fields: normalizeFieldSpecs(item.fields, direction === 'break_output' ? 'output' : 'input', 'string'),
    x: Math.round(item.x ?? 320),
    y: Math.round(item.y ?? 260),
  };
  storeState.fieldBreakNodes = [...(storeState.fieldBreakNodes || []).filter((f) => f.id !== id), record];
  saveStoreToDisk();
  return record;
}

export function updateFieldBreakNode(id, patch) {
  const cleanId = assertSafeKey(id, 'field break id');
  const idx = (storeState.fieldBreakNodes || []).findIndex((f) => f.id === cleanId);
  if (idx < 0) throw new Error(`Field break node not found: ${cleanId}`);
  const existing = storeState.fieldBreakNodes[idx];
  const updated = {
    ...existing,
    ...(patch.title !== undefined ? { title: String(patch.title).trim() || existing.title } : {}),
    ...(patch.parentType !== undefined
      ? { parentType: normalizePortType(patch.parentType, existing.parentType) }
      : {}),
    ...(Array.isArray(patch.fields)
      ? {
          fields: normalizeFieldSpecs(
            patch.fields,
            existing.direction === 'break_output' ? 'output' : 'input',
            'string'
          ),
        }
      : {}),
    ...(patch.x !== undefined ? { x: Math.round(patch.x) } : {}),
    ...(patch.y !== undefined ? { y: Math.round(patch.y) } : {}),
  };
  storeState.fieldBreakNodes[idx] = updated;
  saveStoreToDisk();
  return updated;
}

export function deleteFieldBreakNode(id) {
  const cleanId = assertSafeKey(id, 'field break id');
  const before = (storeState.fieldBreakNodes || []).length;
  storeState.fieldBreakNodes = (storeState.fieldBreakNodes || []).filter((f) => f.id !== cleanId);
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter((e) => e.source !== cleanId && e.target !== cleanId);
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    deleted: storeState.fieldBreakNodes.length < before,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

// ---------------- EVAL GATE NODES ----------------

export function addEvalNode(item) {
  const scopeKey = assertSafeKey(item.scopeKey || 'visions:root', 'scopeKey');
  const id = item.id
    ? assertSafeKey(String(item.id), 'eval node id')
    : `eval-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    scopeKey,
    title: (typeof item.title === 'string' && item.title.trim()) || 'Eval Gate',
    sourceType: normalizePortType(item.sourceType, 'string'),
    expectedValue: typeof item.expectedValue === 'string' ? item.expectedValue.slice(0, 2000) : '',
    evaluatorScript:
      (typeof item.evaluatorScript === 'string' && item.evaluatorScript.trim().slice(0, 2000)) || 'equals',
    lastStatus: ['pending', 'pass', 'fail'].includes(item.lastStatus) ? item.lastStatus : 'pending',
    lastEvaluatedAt: item.lastEvaluatedAt || null,
    x: Math.round(item.x ?? 360),
    y: Math.round(item.y ?? 260),
  };
  storeState.evalNodes = [...(storeState.evalNodes || []).filter((n) => n.id !== id), record];
  saveStoreToDisk();
  return record;
}

export function updateEvalNode(id, patch) {
  const cleanId = assertSafeKey(id, 'eval node id');
  const idx = (storeState.evalNodes || []).findIndex((n) => n.id === cleanId);
  if (idx < 0) throw new Error(`Eval node not found: ${cleanId}`);
  const existing = storeState.evalNodes[idx];
  const updated = {
    ...existing,
    ...(patch.title !== undefined ? { title: String(patch.title).trim() || existing.title } : {}),
    ...(patch.sourceType !== undefined
      ? { sourceType: normalizePortType(patch.sourceType, existing.sourceType) }
      : {}),
    ...(patch.expectedValue !== undefined
      ? { expectedValue: String(patch.expectedValue).slice(0, 2000) }
      : {}),
    ...(patch.evaluatorScript !== undefined
      ? { evaluatorScript: String(patch.evaluatorScript).trim().slice(0, 2000) || existing.evaluatorScript }
      : {}),
    ...(patch.lastStatus !== undefined && ['pending', 'pass', 'fail'].includes(patch.lastStatus)
      ? { lastStatus: patch.lastStatus, lastEvaluatedAt: new Date().toISOString() }
      : {}),
    ...(patch.x !== undefined ? { x: Math.round(patch.x) } : {}),
    ...(patch.y !== undefined ? { y: Math.round(patch.y) } : {}),
  };
  storeState.evalNodes[idx] = updated;
  saveStoreToDisk();
  return updated;
}

export function deleteEvalNode(id) {
  const cleanId = assertSafeKey(id, 'eval node id');
  const before = (storeState.evalNodes || []).length;
  storeState.evalNodes = (storeState.evalNodes || []).filter((n) => n.id !== cleanId);
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter((e) => e.source !== cleanId && e.target !== cleanId);
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    deleted: storeState.evalNodes.length < before,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

// ---------------- ATTACHED CAPABILITIES ----------------

export function addAttachedCapability(item) {
  const scopeKey = assertSafeKey(item.scopeKey || 'visions:root', 'scopeKey');
  const kind = item.kind === 'workflow' ? 'workflow' : 'capability';
  const targetId = assertSafeKey(String(item.targetId || ''), 'targetId');
  const id = item.id
    ? assertSafeKey(String(item.id), 'attached capability id')
    : `attcap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    scopeKey,
    kind,
    targetId,
    ...(item.targetSlug ? { targetSlug: String(item.targetSlug).slice(0, 120) } : {}),
    title: String(item.title || targetId).trim().slice(0, 160),
    ...(typeof item.description === 'string' ? { description: item.description.slice(0, 512) } : {}),
    x: Math.round(item.x ?? 320),
    y: Math.round(item.y ?? 320),
  };
  storeState.attachedCapabilities = [
    ...(storeState.attachedCapabilities || []).filter((a) => a.id !== id),
    record,
  ];
  saveStoreToDisk();
  return record;
}

export function deleteAttachedCapability(id) {
  const cleanId = assertSafeKey(id, 'attached capability id');
  const before = (storeState.attachedCapabilities || []).length;
  storeState.attachedCapabilities = (storeState.attachedCapabilities || []).filter((a) => a.id !== cleanId);
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter((e) => e.source !== cleanId && e.target !== cleanId);
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    deleted: storeState.attachedCapabilities.length < before,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

// ---------------- CAPABILITY WORKFLOWS & GRAPH NODES ----------------

export function listWorkflows() {
  return [...(storeState.workflows || [])];
}

export function hydrateWorkflowFromRemote(row) {
  if (!row || typeof row !== 'object') return null;
  const rawSlug = typeof row.slug === 'string' ? row.slug.trim() : '';
  if (!rawSlug || rawSlug === '__atax_visual_substrate_state__') return null;
  const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const wfMeta = meta.workflow && typeof meta.workflow === 'object' ? meta.workflow : {};
  const wfId = assertSafeKey(String(wfMeta.id || rawSlug), 'workflowId');

  if (meta.deleted === true) {
    if ((storeState.workflows || []).some((w) => w.id === wfId)) {
      deleteWorkflow(wfId);
    }
    return null;
  }

  const remoteUpdatedAt =
    (typeof wfMeta.updatedAt === 'string' && wfMeta.updatedAt) ||
    (typeof row.updated_at === 'string' && row.updated_at) ||
    new Date().toISOString();
  const existing = (storeState.workflows || []).find((w) => w.id === wfId);
  const remoteTs = Date.parse(remoteUpdatedAt) || 0;
  const localTs = Date.parse(existing?.updatedAt || '') || 0;
  if (existing && localTs >= remoteTs) {
    return existing;
  }

  const record = {
    id: wfId,
    name: String(row.name || wfMeta.name || wfId).trim().slice(0, 160),
    description: String(row.description ?? wfMeta.description ?? '').trim().slice(0, 1000),
    status: ['draft', 'active', 'archived'].includes(row.status)
      ? row.status
      : ['draft', 'active', 'archived'].includes(wfMeta.status)
        ? wfMeta.status
        : 'draft',
    createdAt:
      (typeof wfMeta.createdAt === 'string' && wfMeta.createdAt) ||
      (typeof row.created_at === 'string' && row.created_at) ||
      remoteUpdatedAt,
    updatedAt: remoteUpdatedAt,
  };

  storeState.workflows = [...(storeState.workflows || []).filter((w) => w.id !== wfId), record];

  const capNodes = Array.isArray(meta.capabilityNodes)
    ? meta.capabilityNodes
    : Array.isArray(row.steps)
      ? row.steps
      : null;
  if (capNodes) {
    storeState.workflowCapabilityNodes = [
      ...(storeState.workflowCapabilityNodes || []).filter((n) => n.workflowId !== wfId),
      ...capNodes.map((n) => ({ ...n, workflowId: wfId })),
    ];
  }
  if (Array.isArray(meta.aspectNodes)) {
    storeState.workflowAspectNodes = [
      ...(storeState.workflowAspectNodes || []).filter((n) => n.workflowId !== wfId),
      ...meta.aspectNodes.map((n) => ({ ...n, workflowId: wfId })),
    ];
  }
  if (Array.isArray(meta.subWorkflowNodes)) {
    storeState.workflowSubWorkflowNodes = [
      ...(storeState.workflowSubWorkflowNodes || []).filter((n) => n.workflowId !== wfId),
      ...meta.subWorkflowNodes.map((n) => ({ ...n, workflowId: wfId })),
    ];
  }

  const scopeKey = `workflow:${wfId}`;
  if (Array.isArray(meta.branchingNodes)) {
    storeState.branchingNodes = [
      ...(storeState.branchingNodes || []).filter((n) => n.scopeKey !== scopeKey),
      ...meta.branchingNodes.map((n) => ({ ...n, scopeKey })),
    ];
  }
  if (Array.isArray(meta.stickyNotes)) {
    storeState.stickyNotes = [
      ...(storeState.stickyNotes || []).filter((n) => n.scopeKey !== scopeKey),
      ...meta.stickyNotes.map((n) => ({ ...n, scopeKey })),
    ];
  }
  if (Array.isArray(meta.groupBoxes)) {
    storeState.groupBoxes = [
      ...(storeState.groupBoxes || []).filter((b) => b.scopeKey !== scopeKey),
      ...meta.groupBoxes.map((b) => ({ ...b, scopeKey })),
    ];
  }
  const wfEdges = Array.isArray(meta.edges)
    ? meta.edges
    : Array.isArray(row.edges)
      ? row.edges
      : null;
  if (wfEdges) {
    storeState.customEdges = [
      ...(storeState.customEdges || []).filter((e) => e.scopeKey !== scopeKey),
      ...wfEdges.map((e) => ({ ...e, scopeKey })),
    ];
  }

  writeSnapshotToDisk();
  return record;
}

export function getWorkflowGraph(workflowId) {
  const cleanId = assertSafeKey(workflowId, 'workflowId');
  const workflow = (storeState.workflows || []).find((w) => w.id === cleanId);
  if (!workflow) throw new Error(`Workflow not found: ${cleanId}`);
  const scopeKey = `workflow:${cleanId}`;
  return {
    workflow,
    scopeKey,
    capabilityNodes: (storeState.workflowCapabilityNodes || []).filter((n) => n.workflowId === cleanId),
    aspectNodes: (storeState.workflowAspectNodes || []).filter((n) => n.workflowId === cleanId),
    subWorkflowNodes: (storeState.workflowSubWorkflowNodes || []).filter((n) => n.workflowId === cleanId),
    branchingNodes: (storeState.branchingNodes || []).filter((n) => n.scopeKey === scopeKey),
    stickyNotes: (storeState.stickyNotes || []).filter((n) => n.scopeKey === scopeKey),
    groupBoxes: (storeState.groupBoxes || []).filter((b) => b.scopeKey === scopeKey),
    edges: (storeState.customEdges || []).filter((e) => e.scopeKey === scopeKey),
  };
}

export function createWorkflow(input) {
  const name = String(input?.name || '').trim();
  if (!name) throw new Error('Workflow name is required');
  const now = new Date().toISOString();
  const id = input?.id
    ? assertSafeKey(String(input.id), 'workflowId')
    : `wf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const status = ['draft', 'active', 'archived'].includes(input?.status) ? input.status : 'draft';
  const record = {
    id,
    name: name.slice(0, 160),
    description:
      typeof input?.description === 'string'
        ? input.description.trim().slice(0, 1000)
        : 'Chain capabilities across MCP servers, APIs, scripts, repos, and skills.',
    status,
    ...(typeof input?.sourceTaskId === 'string' && input.sourceTaskId.trim()
      ? { sourceTaskId: input.sourceTaskId.trim() }
      : {}),
    ...(typeof input?.sourceGoalId === 'string' && input.sourceGoalId.trim()
      ? { sourceGoalId: input.sourceGoalId.trim() }
      : {}),
    ...(Array.isArray(input?.domainTags) && input.domainTags.length > 0
      ? { domainTags: [...input.domainTags] }
      : {}),
    ...(input?.inputType ? { inputType: normalizePortType(input.inputType, 'string') } : {}),
    ...(input?.outputType ? { outputType: normalizePortType(input.outputType, 'string') } : {}),
    ...(Array.isArray(input?.inputFields) && input.inputFields.length > 0
      ? { inputFields: input.inputFields }
      : {}),
    ...(Array.isArray(input?.outputFields) && input.outputFields.length > 0
      ? { outputFields: input.outputFields }
      : {}),
    createdAt: now,
    updatedAt: now,
  };
  storeState.workflows = [...(storeState.workflows || []).filter((w) => w.id !== id), record];
  saveStoreToDisk();
  return record;
}

/**
 * Saves a well-crafted Task (its inner capability nodes, scripts, steps, branching logic,
 * sticky notes, edges, I/O ports, and domainTags) as a reusable Capability Workflow.
 */
export function saveTaskAsCapabilityWorkflow(taskId, options = {}) {
  const cleanTaskId = assertSafeKey(String(taskId || options.task?.id || ''), 'taskId');
  const existingTask =
    options.task ||
    (storeState.customDomainNodes || []).find((n) => n.id === cleanTaskId && n.domainKind === 'task');
  if (!existingTask) {
    throw new Error(`Task not found: ${cleanTaskId}`);
  }

  const taskScopeKey = `visions:task:${cleanTaskId}`;
  const parentGoalId = existingTask.parentId || options.goalId || null;
  const parentGoalScopeKey = parentGoalId ? `visions:goal:${parentGoalId}` : null;

  const workflowName = String(
    options.name || existingTask.title || `Task Workflow ${cleanTaskId}`
  ).trim();
  const workflowDescription = String(
    options.description ||
      existingTask.description ||
      `Reusable Capability Workflow saved from Task "${existingTask.title || cleanTaskId}".`
  ).trim();

  const domainTags = Array.isArray(options.domainTags)
    ? [...options.domainTags]
    : Array.isArray(existingTask.domainTags)
      ? [...existingTask.domainTags]
      : [];

  const workflow = createWorkflow({
    id: options.workflowId,
    name: workflowName,
    description: workflowDescription,
    status: options.status || 'active',
    sourceTaskId: cleanTaskId,
    sourceGoalId: parentGoalId,
    domainTags,
    inputType: existingTask.inputType || 'string',
    outputType: existingTask.outputType || 'string',
    inputFields: Array.isArray(existingTask.inputFields) ? existingTask.inputFields : [],
    outputFields: Array.isArray(existingTask.outputFields) ? existingTask.outputFields : [],
  });

  const wfScopeKey = `workflow:${workflow.id}`;
  const idMap = new Map();
  const copiedCapabilityNodes = [];
  const copiedScriptNodes = [];
  const copiedTaskSteps = [];
  const copiedBranchingNodes = [];
  const copiedStickyNotes = [];
  const copiedEdges = [];

  // 1. Copy attached capabilities inside the task scope (and any attached capabilities in parent goal wired to this task)
  const taskAttachedCaps = (storeState.attachedCapabilities || []).filter((ac) => {
    if (!ac) return false;
    if (ac.scopeKey === taskScopeKey) return true;
    if (parentGoalScopeKey && ac.scopeKey === parentGoalScopeKey) {
      return (storeState.customEdges || []).some(
        (e) =>
          e.scopeKey === parentGoalScopeKey &&
          ((e.source === ac.id && e.target === cleanTaskId) || (e.target === ac.id && e.source === cleanTaskId))
      );
    }
    return false;
  });

  const seenCapTargets = new Set();
  taskAttachedCaps.forEach((ac, idx) => {
    const dedupeKey = `${ac.targetId || ac.targetSlug || ac.id}`;
    if (seenCapTargets.has(dedupeKey)) return;
    seenCapTargets.add(dedupeKey);
    const wfCap = addWorkflowCapabilityNode({
      workflowId: workflow.id,
      capabilityId: ac.targetId || ac.targetSlug || ac.id,
      capabilitySlug: ac.targetSlug || slugifySegment(ac.title || ac.targetId, 'capability'),
      label: ac.title || ac.targetSlug || 'Capability',
      x: Math.round(ac.x ?? 160 + (idx % 3) * 280),
      y: Math.round(ac.y ?? 140 + Math.floor(idx / 3) * 180),
    });
    idMap.set(ac.id, wfCap.id);
    copiedCapabilityNodes.push(wfCap);
  });

  // 2. Copy inline script nodes inside the task scope
  const taskScripts = (storeState.scriptNodes || []).filter((s) => s && s.scopeKey === taskScopeKey);
  taskScripts.forEach((s, idx) => {
    const newId = `script-wf-${slugifySegment(s.title || s.id, `s${idx + 1}`)}-${Date.now().toString(36)}-${idx}`;
    const cloned = {
      ...s,
      id: newId,
      scopeKey: wfScopeKey,
    };
    storeState.scriptNodes = [...(storeState.scriptNodes || []), cloned];
    idMap.set(s.id, newId);
    copiedScriptNodes.push(cloned);
  });

  // 3. Copy task steps inside the task scope
  const steps = (storeState.taskSteps || []).filter((st) => st && (st.scopeKey === taskScopeKey || st.taskId === cleanTaskId));
  steps.forEach((st, idx) => {
    const newId = `step-wf-${slugifySegment(st.title || st.id, `st${idx + 1}`)}-${Date.now().toString(36)}-${idx}`;
    const cloned = {
      ...st,
      id: newId,
      scopeKey: wfScopeKey,
    };
    storeState.taskSteps = [...(storeState.taskSteps || []), cloned];
    idMap.set(st.id, newId);
    copiedTaskSteps.push(cloned);
  });

  // 4. Copy branching nodes inside the task scope
  const branches = (storeState.branchingNodes || []).filter((b) => b && b.scopeKey === taskScopeKey);
  branches.forEach((b, idx) => {
    const newId = `branch-wf-${Date.now().toString(36)}-${idx}`;
    const cloned = {
      ...b,
      id: newId,
      scopeKey: wfScopeKey,
    };
    storeState.branchingNodes = [...(storeState.branchingNodes || []), cloned];
    idMap.set(b.id, newId);
    copiedBranchingNodes.push(cloned);
  });

  // 5. Copy sticky notes inside the task scope (reusable prompt/SOP notes)
  const notes = (storeState.stickyNotes || []).filter((n) => n && n.scopeKey === taskScopeKey);
  notes.forEach((n, idx) => {
    const newId = `note-wf-${Date.now().toString(36)}-${idx}`;
    const cloned = {
      ...n,
      id: newId,
      scopeKey: wfScopeKey,
    };
    storeState.stickyNotes = [...(storeState.stickyNotes || []), cloned];
    idMap.set(n.id, newId);
    copiedStickyNotes.push(cloned);
  });

  // 6. Remap edges inside the task scope
  const taskEdges = (storeState.customEdges || []).filter((e) => e && e.scopeKey === taskScopeKey);
  taskEdges.forEach((e, idx) => {
    const nextSource = idMap.get(e.source) || e.source;
    const nextTarget = idMap.get(e.target) || e.target;
    const newEdge = {
      ...e,
      id: `cedge-wf-${Date.now().toString(36)}-${idx}`,
      scopeKey: wfScopeKey,
      source: nextSource,
      target: nextTarget,
    };
    storeState.customEdges = [...(storeState.customEdges || []), newEdge];
    copiedEdges.push(newEdge);
  });

  saveStoreToDisk();
  return {
    success: true,
    sourceTaskId: cleanTaskId,
    workflow,
    copiedCounts: {
      capabilityNodes: copiedCapabilityNodes.length,
      scriptNodes: copiedScriptNodes.length,
      taskSteps: copiedTaskSteps.length,
      branchingNodes: copiedBranchingNodes.length,
      stickyNotes: copiedStickyNotes.length,
      edges: copiedEdges.length,
    },
    idMap: Object.fromEntries(idMap.entries()),
  };
}

export function updateWorkflow(id, patch) {
  const cleanId = assertSafeKey(id, 'workflowId');
  const idx = (storeState.workflows || []).findIndex((w) => w.id === cleanId);
  if (idx < 0) throw new Error(`Workflow not found: ${cleanId}`);
  const existing = storeState.workflows[idx];
  const updated = {
    ...existing,
    ...(patch.name !== undefined ? { name: String(patch.name).trim().slice(0, 160) || existing.name } : {}),
    ...(patch.description !== undefined ? { description: String(patch.description).trim().slice(0, 1000) } : {}),
    ...(patch.status !== undefined && ['draft', 'active', 'archived'].includes(patch.status)
      ? { status: patch.status }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  storeState.workflows[idx] = updated;
  saveStoreToDisk();
  return updated;
}

export function deleteWorkflow(id) {
  const cleanId = assertSafeKey(id, 'workflowId');
  const before = (storeState.workflows || []).length;
  storeState.workflows = (storeState.workflows || []).filter((w) => w.id !== cleanId);
  const scopeKey = `workflow:${cleanId}`;
  const removedNodeIds = new Set();
  for (const n of storeState.workflowCapabilityNodes || []) {
    if (n.workflowId === cleanId) removedNodeIds.add(n.id);
  }
  for (const n of storeState.workflowAspectNodes || []) {
    if (n.workflowId === cleanId) removedNodeIds.add(n.id);
  }
  for (const n of storeState.workflowSubWorkflowNodes || []) {
    if (n.workflowId === cleanId || n.targetWorkflowId === cleanId) removedNodeIds.add(n.id);
  }
  for (const n of storeState.branchingNodes || []) {
    if (n.scopeKey === scopeKey) removedNodeIds.add(n.id);
  }
  storeState.workflowCapabilityNodes = (storeState.workflowCapabilityNodes || []).filter(
    (n) => n.workflowId !== cleanId
  );
  storeState.workflowAspectNodes = (storeState.workflowAspectNodes || []).filter(
    (n) => n.workflowId !== cleanId
  );
  storeState.workflowSubWorkflowNodes = (storeState.workflowSubWorkflowNodes || []).filter(
    (n) => n.workflowId !== cleanId && n.targetWorkflowId !== cleanId
  );
  storeState.branchingNodes = (storeState.branchingNodes || []).filter((n) => n.scopeKey !== scopeKey);
  storeState.stickyNotes = (storeState.stickyNotes || []).filter((n) => n.scopeKey !== scopeKey);
  storeState.groupBoxes = (storeState.groupBoxes || []).filter((b) => b.scopeKey !== scopeKey);
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter(
    (e) => e.scopeKey !== scopeKey && !removedNodeIds.has(e.source) && !removedNodeIds.has(e.target)
  );
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    deleted: storeState.workflows.length < before,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

export function addWorkflowCapabilityNode(item) {
  const workflowId = assertSafeKey(item.workflowId, 'workflowId');
  if (!(storeState.workflows || []).some((w) => w.id === workflowId)) {
    throw new Error(`Workflow not found: ${workflowId}`);
  }
  const capabilityId = assertSafeKey(String(item.capabilityId || ''), 'capabilityId');
  const capabilitySlug = String(item.capabilitySlug || capabilityId).trim().slice(0, 120);
  const id = item.id
    ? assertSafeKey(String(item.id), 'node id')
    : `wfcap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    workflowId,
    capabilityId,
    capabilitySlug,
    label: String(item.label || capabilitySlug).trim().slice(0, 160),
    x: Math.round(item.x ?? 260),
    y: Math.round(item.y ?? 220),
  };
  storeState.workflowCapabilityNodes = [
    ...(storeState.workflowCapabilityNodes || []).filter((n) => n.id !== id),
    record,
  ];
  saveStoreToDisk();
  return record;
}

export function deleteWorkflowCapabilityNode(id) {
  const cleanId = assertSafeKey(id, 'node id');
  const existingNode = (storeState.workflowCapabilityNodes || []).find((n) => n.id === cleanId);
  const before = (storeState.workflowCapabilityNodes || []).length;
  storeState.workflowCapabilityNodes = (storeState.workflowCapabilityNodes || []).filter(
    (n) => n.id !== cleanId
  );
  const childAspectIds = new Set(
    (storeState.workflowAspectNodes || [])
      .filter((a) => a.parentCapabilityNodeId === cleanId)
      .map((a) => a.id)
  );
  storeState.workflowAspectNodes = (storeState.workflowAspectNodes || []).filter(
    (a) => a.parentCapabilityNodeId !== cleanId
  );
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter(
    (e) =>
      e.source !== cleanId &&
      e.target !== cleanId &&
      !childAspectIds.has(e.source) &&
      !childAspectIds.has(e.target)
  );
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    workflowId: existingNode?.workflowId || null,
    deleted: storeState.workflowCapabilityNodes.length < before,
    removedAspectNodesCount: childAspectIds.size,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

export function addWorkflowAspectNode(item) {
  const workflowId = assertSafeKey(item.workflowId, 'workflowId');
  if (!(storeState.workflows || []).some((w) => w.id === workflowId)) {
    throw new Error(`Workflow not found: ${workflowId}`);
  }
  const parentCapabilityNodeId = assertSafeKey(item.parentCapabilityNodeId, 'parentCapabilityNodeId');
  const aspectKind = ['mcp', 'api', 'scripts', 'repo', 'skills'].includes(item.aspectKind)
    ? item.aspectKind
    : null;
  if (!aspectKind) throw new Error(`Invalid aspectKind: ${item.aspectKind}`);
  const direction = item.direction === 'input' ? 'input' : 'output';
  const id = item.id
    ? assertSafeKey(String(item.id), 'aspect node id')
    : `wfasp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const selectedItems = Array.isArray(item.selectedItems)
    ? item.selectedItems.map((si, idx) => ({
        id: String(si?.id || `item-${idx + 1}`),
        label: String(si?.label || `Item ${idx + 1}`).slice(0, 160),
        ...(si?.detail ? { detail: String(si.detail).slice(0, 256) } : {}),
        ...(si?.text ? { text: String(si.text).slice(0, 2000) } : {}),
        ...(Array.isArray(si?.inputs) ? { inputs: si.inputs.map((x) => String(x)) } : {}),
        ...(Array.isArray(si?.outputs) ? { outputs: si.outputs.map((x) => String(x)) } : {}),
      }))
    : [];

  const record = {
    id,
    workflowId,
    parentCapabilityNodeId,
    capabilitySlug: String(item.capabilitySlug || '').trim().slice(0, 120),
    aspectKind,
    direction,
    title: String(item.title || `${aspectKind} aspect`).trim().slice(0, 160),
    subtitle: String(item.subtitle || `${selectedItems.length} selected`).trim().slice(0, 160),
    selectedItems,
    inputs: Array.isArray(item.inputs) ? item.inputs.map((i) => String(i)) : [],
    outputs: Array.isArray(item.outputs) ? item.outputs.map((o) => String(o)) : [],
    x: Math.round(item.x ?? 420),
    y: Math.round(item.y ?? 260),
  };
  storeState.workflowAspectNodes = [
    ...(storeState.workflowAspectNodes || []).filter((n) => n.id !== id),
    record,
  ];
  saveStoreToDisk();
  return record;
}

export function deleteWorkflowAspectNode(id) {
  const cleanId = assertSafeKey(id, 'aspect node id');
  const existingNode = (storeState.workflowAspectNodes || []).find((n) => n.id === cleanId);
  const before = (storeState.workflowAspectNodes || []).length;
  storeState.workflowAspectNodes = (storeState.workflowAspectNodes || []).filter((n) => n.id !== cleanId);
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter((e) => e.source !== cleanId && e.target !== cleanId);
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    workflowId: existingNode?.workflowId || null,
    deleted: storeState.workflowAspectNodes.length < before,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

export function wouldCreateWorkflowCycle(parentWorkflowId, targetWorkflowId) {
  if (!parentWorkflowId || !targetWorkflowId) return false;
  if (parentWorkflowId === targetWorkflowId) return true;
  const subNodes = storeState.workflowSubWorkflowNodes || [];
  const adj = new Map();
  for (const node of subNodes) {
    if (!adj.has(node.workflowId)) adj.set(node.workflowId, []);
    adj.get(node.workflowId).push(node.targetWorkflowId);
  }
  const visited = new Set();
  const queue = [targetWorkflowId];
  while (queue.length > 0) {
    const curr = queue.shift();
    if (curr === parentWorkflowId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const next of adj.get(curr) || []) {
      if (!visited.has(next)) queue.push(next);
    }
  }
  return false;
}

export function addWorkflowSubWorkflowNode(item) {
  const workflowId = assertSafeKey(item.workflowId, 'workflowId');
  const targetWorkflowId = assertSafeKey(item.targetWorkflowId, 'targetWorkflowId');
  if (!(storeState.workflows || []).some((w) => w.id === workflowId)) {
    throw new Error(`Parent workflow not found: ${workflowId}`);
  }
  const targetWorkflow = (storeState.workflows || []).find((w) => w.id === targetWorkflowId);
  if (!targetWorkflow) {
    throw new Error(`Target workflow not found: ${targetWorkflowId}`);
  }
  if (wouldCreateWorkflowCycle(workflowId, targetWorkflowId)) {
    throw new Error(`Cycle rejected: adding workflow ${targetWorkflowId} inside ${workflowId} creates a cycle`);
  }
  const id = item.id
    ? assertSafeKey(String(item.id), 'sub-workflow node id')
    : `wfsub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    workflowId,
    targetWorkflowId,
    label: String(item.label || targetWorkflow.name).trim().slice(0, 160),
    x: Math.round(item.x ?? 460),
    y: Math.round(item.y ?? 260),
  };
  storeState.workflowSubWorkflowNodes = [
    ...(storeState.workflowSubWorkflowNodes || []).filter((n) => n.id !== id),
    record,
  ];
  saveStoreToDisk();
  return record;
}

export function deleteWorkflowSubWorkflowNode(id) {
  const cleanId = assertSafeKey(id, 'sub-workflow node id');
  const existingNode = (storeState.workflowSubWorkflowNodes || []).find((n) => n.id === cleanId);
  const before = (storeState.workflowSubWorkflowNodes || []).length;
  storeState.workflowSubWorkflowNodes = (storeState.workflowSubWorkflowNodes || []).filter(
    (n) => n.id !== cleanId
  );
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter((e) => e.source !== cleanId && e.target !== cleanId);
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    workflowId: existingNode?.workflowId || null,
    deleted: storeState.workflowSubWorkflowNodes.length < before,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

// ---------------- SCRIPT NODES (<= 200 LINES, NO IMPORTS) ----------------

export const MAX_SCRIPT_LINES = 200;

function stripJsCommentsAndStrings(code) {
  let out = '';
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && code[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < n) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i += 1;
          break;
        }
        if (code[i] === '\n') out += '\n';
        i += 1;
      }
      out += '""';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function validateScriptNodeCode(code) {
  const source = typeof code === 'string' ? code : '';
  const lineCount = source ? source.split(/\r\n|\r|\n/).length : 0;
  if (lineCount > MAX_SCRIPT_LINES) {
    throw new Error(
      `Script exceeds ${MAX_SCRIPT_LINES}-line limit (${lineCount}/${MAX_SCRIPT_LINES} lines). Use external execution capabilities for heavy scripts.`
    );
  }
  const stripped = stripJsCommentsAndStrings(source);
  if (/(?:^|[;\n\r{}])\s*import\b/.test(stripped) || /\bimport\s*\(/.test(stripped)) {
    throw new Error(
      'External imports are not allowed in inbuilt JS sandbox scripts (standalone scripts <= 200 lines only).'
    );
  }
  if (/(?:^|[;\n\r{}])\s*export\b/.test(stripped)) {
    throw new Error('Module exports are not supported in standalone inbuilt JS sandbox scripts.');
  }
  if (/\brequire\s*\(/.test(stripped)) {
    throw new Error(
      'External library require() calls are not allowed in inbuilt JS sandbox scripts.'
    );
  }
  return source;
}

export function addScriptNode(item) {
  const scopeKey = assertSafeKey(item.scopeKey || 'visions:root', 'scopeKey');
  const code = validateScriptNodeCode(
    typeof item.code === 'string'
      ? item.code
      : "// Runs inside ATAX's sandboxed JS engine (<= 200 lines, no imports)\nreturn 'ready';"
  );
  const id = item.id
    ? assertSafeKey(String(item.id), 'script node id')
    : `script-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    scopeKey,
    title: String(item.title || 'Script').trim().slice(0, 120) || 'Script',
    code,
    x: Math.round(item.x ?? 420),
    y: Math.round(item.y ?? 520),
    width: Math.max(240, Math.min(720, Math.round(item.width ?? 320))),
    height: Math.max(180, Math.min(640, Math.round(item.height ?? 256))),
    runCount: typeof item.runCount === 'number' ? item.runCount : 0,
    lastRunAt: item.lastRunAt ?? null,
    lastOutput: item.lastOutput ?? null,
    lastLogs: Array.isArray(item.lastLogs) ? item.lastLogs : [],
    lastError: item.lastError ?? null,
    lastDurationMs: typeof item.lastDurationMs === 'number' ? item.lastDurationMs : null,
  };
  storeState.scriptNodes = [...(storeState.scriptNodes || []).filter((n) => n.id !== id), record];
  saveStoreToDisk();
  return record;
}

export function updateScriptNode(id, patch) {
  const cleanId = assertSafeKey(id, 'script node id');
  const idx = (storeState.scriptNodes || []).findIndex((n) => n.id === cleanId);
  if (idx < 0) throw new Error(`Script node not found: ${cleanId}`);
  const existing = storeState.scriptNodes[idx];
  const nextCode =
    patch.code !== undefined ? validateScriptNodeCode(String(patch.code)) : existing.code;
  const updated = {
    ...existing,
    ...(patch.title !== undefined ? { title: String(patch.title).trim().slice(0, 120) || existing.title } : {}),
    code: nextCode,
    ...(patch.x !== undefined ? { x: Math.round(patch.x) } : {}),
    ...(patch.y !== undefined ? { y: Math.round(patch.y) } : {}),
    ...(patch.width !== undefined ? { width: Math.max(240, Math.min(720, Math.round(patch.width))) } : {}),
    ...(patch.height !== undefined ? { height: Math.max(180, Math.min(640, Math.round(patch.height))) } : {}),
    ...(patch.runCount !== undefined ? { runCount: Number(patch.runCount) || 0 } : {}),
    ...(patch.lastRunAt !== undefined ? { lastRunAt: patch.lastRunAt } : {}),
    ...(patch.lastOutput !== undefined ? { lastOutput: patch.lastOutput } : {}),
    ...(Array.isArray(patch.lastLogs) ? { lastLogs: patch.lastLogs } : {}),
    ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
    ...(patch.lastDurationMs !== undefined ? { lastDurationMs: patch.lastDurationMs } : {}),
  };
  storeState.scriptNodes[idx] = updated;
  saveStoreToDisk();
  return updated;
}

export function deleteScriptNode(id) {
  const cleanId = assertSafeKey(id, 'script node id');
  const before = (storeState.scriptNodes || []).length;
  storeState.scriptNodes = (storeState.scriptNodes || []).filter((n) => n.id !== cleanId);
  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter((e) => e.source !== cleanId && e.target !== cleanId);
  storeState.taskSteps = (storeState.taskSteps || []).map((step) =>
    Array.isArray(step.scriptNodeIds) && step.scriptNodeIds.includes(cleanId)
      ? { ...step, scriptNodeIds: step.scriptNodeIds.filter((sid) => sid !== cleanId) }
      : step
  );
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    deleted: storeState.scriptNodes.length < before,
    removedEdgesCount: beforeEdges - storeState.customEdges.length,
  };
}

// ---------------- TASK EXECUTION CHECKLIST STEPS ----------------

function normalizeStepLinks(links) {
  if (!Array.isArray(links)) return [];
  const clean = [];
  for (let i = 0; i < links.length && clean.length < 24; i += 1) {
    const raw = links[i];
    if (!raw || typeof raw.url !== 'string') continue;
    try {
      const parsed = new URL(raw.url.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      clean.push({
        id:
          typeof raw.id === 'string' && raw.id.trim()
            ? assertSafeKey(raw.id, 'step link id')
            : `lnk-${Date.now()}-${i}`,
        label: String(raw.label || parsed.hostname || parsed.toString()).trim().slice(0, 120),
        url: parsed.toString(),
      });
    } catch {
      // ignore invalid URLs
    }
  }
  return clean;
}

export function addTaskStep(item) {
  const taskId = assertSafeKey(String(item.taskId || ''), 'taskId');
  const scopeKey = item.scopeKey ? assertSafeKey(item.scopeKey, 'scopeKey') : `visions:task:${taskId}`;
  const existingCount = (storeState.taskSteps || []).filter(
    (s) => s.scopeKey === scopeKey && s.taskId === taskId
  ).length;
  const id = item.id
    ? assertSafeKey(String(item.id), 'task step id')
    : `step-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const completed = Boolean(item.completed);
  const nowIso = new Date().toISOString();
  const record = {
    id,
    scopeKey,
    taskId,
    title: String(item.title || 'Execution step').trim().slice(0, 500) || 'Execution step',
    completed,
    completedAt: completed ? item.completedAt || nowIso : null,
    completedBy: completed ? String(item.completedBy || 'agent').slice(0, 120) : null,
    capabilitySlugs: Array.isArray(item.capabilitySlugs)
      ? Array.from(new Set(item.capabilitySlugs.map((s) => String(s).trim()).filter(Boolean)))
      : [],
    scriptNodeIds: Array.isArray(item.scriptNodeIds)
      ? Array.from(new Set(item.scriptNodeIds.map((s) => String(s).trim()).filter(Boolean)))
      : [],
    links: normalizeStepLinks(item.links),
    createdAt: item.createdAt || nowIso,
    order: typeof item.order === 'number' ? item.order : existingCount,
  };
  storeState.taskSteps = [...(storeState.taskSteps || []).filter((s) => s.id !== id), record];
  saveStoreToDisk();
  return record;
}

export function updateTaskStep(id, patch) {
  const cleanId = assertSafeKey(id, 'task step id');
  const idx = (storeState.taskSteps || []).findIndex((s) => s.id === cleanId);
  if (idx < 0) throw new Error(`Task step not found: ${cleanId}`);
  const existing = storeState.taskSteps[idx];
  const nextCompleted =
    patch.completed !== undefined ? Boolean(patch.completed) : existing.completed;
  const nowIso = new Date().toISOString();
  const updated = {
    ...existing,
    ...(patch.title !== undefined
      ? { title: String(patch.title).trim().slice(0, 500) || existing.title }
      : {}),
    completed: nextCompleted,
    completedAt:
      patch.completed !== undefined
        ? nextCompleted
          ? patch.completedAt || existing.completedAt || nowIso
          : null
        : existing.completedAt,
    completedBy:
      patch.completed !== undefined
        ? nextCompleted
          ? String(patch.completedBy || existing.completedBy || 'agent').slice(0, 120)
          : null
        : existing.completedBy,
    ...(Array.isArray(patch.capabilitySlugs)
      ? {
          capabilitySlugs: Array.from(
            new Set(patch.capabilitySlugs.map((s) => String(s).trim()).filter(Boolean))
          ),
        }
      : {}),
    ...(Array.isArray(patch.scriptNodeIds)
      ? {
          scriptNodeIds: Array.from(
            new Set(patch.scriptNodeIds.map((s) => String(s).trim()).filter(Boolean))
          ),
        }
      : {}),
    ...(Array.isArray(patch.links) ? { links: normalizeStepLinks(patch.links) } : {}),
    ...(patch.order !== undefined ? { order: Number(patch.order) || 0 } : {}),
  };
  storeState.taskSteps[idx] = updated;
  saveStoreToDisk();
  return updated;
}

export function deleteTaskStep(id) {
  const cleanId = assertSafeKey(id, 'task step id');
  const before = (storeState.taskSteps || []).length;
  storeState.taskSteps = (storeState.taskSteps || []).filter((s) => s.id !== cleanId);
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    deleted: storeState.taskSteps.length < before,
  };
}

// ---------------- CUSTOM EDGES ----------------

export function addCustomEdge(edge) {
  if (!edge || !edge.source || !edge.target) {
    throw new Error('Edge requires source and target node IDs');
  }
  const source = assertSafeKey(String(edge.source), 'source');
  const target = assertSafeKey(String(edge.target), 'target');
  if (source === target) {
    throw new Error('Self-loop edges are not permitted');
  }
  const scopeKey = assertSafeKey(edge.scopeKey || 'root', 'scopeKey');
  const sourceHandle = edge.sourceHandle ?? null;
  const targetHandle = edge.targetHandle ?? null;

  const exists = storeState.customEdges.some(
    (e) =>
      e.scopeKey === scopeKey &&
      e.source === source &&
      e.target === target &&
      (e.sourceHandle || null) === sourceHandle &&
      (e.targetHandle || null) === targetHandle
  );
  if (exists) {
    return storeState.customEdges.find(
      (e) =>
        e.scopeKey === scopeKey &&
        e.source === source &&
        e.target === target &&
        (e.sourceHandle || null) === sourceHandle &&
        (e.targetHandle || null) === targetHandle
    );
  }

  const id = edge.id
    ? assertSafeKey(String(edge.id), 'edge id')
    : `cedge-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    scopeKey,
    source,
    target,
    sourceHandle,
    targetHandle,
    ...(edge.sourceType ? { sourceType: normalizePortType(edge.sourceType, 'string') } : {}),
    ...(edge.targetType ? { targetType: normalizePortType(edge.targetType, 'string') } : {}),
    ...(edge.typed ? { typed: Boolean(edge.typed) } : {}),
    label: edge.label?.trim() || 'flow',
    ...(edge.lastPayload !== undefined ? { lastPayload: edge.lastPayload } : {}),
    ...(edge.lastPassedAt !== undefined ? { lastPassedAt: edge.lastPassedAt } : {}),
    ...(edge.lastStatus !== undefined ? { lastStatus: edge.lastStatus } : {}),
  };
  storeState.customEdges = [...storeState.customEdges, record];
  if (
    !id.startsWith('auto-prox:') &&
    !id.startsWith('auto-prox-cap:') &&
    Array.isArray(storeState.brokenProximityEdges) &&
    storeState.brokenProximityEdges.length > 0
  ) {
    storeState.brokenProximityEdges = storeState.brokenProximityEdges.filter(
      (b) => !(b.scopeKey === scopeKey && ((b.source === source && b.target === target) || (b.source === target && b.target === source)))
    );
  }
  saveStoreToDisk();
  return record;
}

export function deleteCustomEdge(id) {
  const cleanId = assertSafeKey(id, 'edge id');
  const existing = storeState.customEdges.find((e) => e.id === cleanId) || null;
  const before = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter((e) => e.id !== cleanId);
  let suppressedProximity = false;
  if (cleanId.startsWith('auto-prox:') || cleanId.startsWith('auto-prox-cap:')) {
    const isCap = cleanId.startsWith('auto-prox-cap:');
    const prefix = isCap ? 'auto-prox-cap:' : 'auto-prox:';
    const pair = cleanId.slice(prefix.length).split('->');
    const source = existing?.source || pair[0] || '';
    const target = existing?.target || pair[1] || '';
    const scopeKey = existing?.scopeKey || 'visions:root';
    if (source && target) {
      const current = Array.isArray(storeState.brokenProximityEdges) ? storeState.brokenProximityEdges : [];
      if (!current.some((b) => b.id === cleanId)) {
        storeState.brokenProximityEdges = [
          ...current,
          {
            id: cleanId,
            scopeKey,
            source,
            target,
            kind: isCap ? 'capability' : 'sticky_note',
            brokenBy: 'mcp',
            brokenAt: new Date().toISOString(),
          },
        ];
      }
      suppressedProximity = true;
    }
  }
  saveStoreToDisk();
  return {
    success: true,
    id: cleanId,
    deleted: storeState.customEdges.length < before,
    suppressedProximity,
  };
}

export function getAutoConnectProximity() {
  return storeState.autoConnectProximity !== false;
}

export function setAutoConnectProximity(enabled) {
  storeState.autoConnectProximity = Boolean(enabled);
  saveStoreToDisk();
  return { success: true, autoConnectProximity: storeState.autoConnectProximity };
}

export function listBrokenProximityEdges(scopeKey) {
  const list = Array.isArray(storeState.brokenProximityEdges) ? storeState.brokenProximityEdges : [];
  if (!scopeKey) return [...list];
  return list.filter((item) => item.scopeKey === scopeKey);
}

export function breakProximityEdge(input = {}) {
  const rawId = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : '';
  let source = typeof input.source === 'string' && input.source.trim() ? input.source.trim() : '';
  let target = typeof input.target === 'string' && input.target.trim() ? input.target.trim() : '';
  let scopeKey = typeof input.scopeKey === 'string' && input.scopeKey.trim() ? input.scopeKey.trim() : 'visions:root';
  let kind = input.kind === 'capability' ? 'capability' : input.kind === 'sticky_note' ? 'sticky_note' : null;

  if (rawId) {
    const existingEdge = storeState.customEdges.find((e) => e.id === rawId);
    if (existingEdge) {
      source = source || existingEdge.source;
      target = target || existingEdge.target;
      scopeKey = input.scopeKey?.trim() || existingEdge.scopeKey || scopeKey;
    }
    if (rawId.startsWith('auto-prox-cap:')) {
      kind = kind || 'capability';
      const pair = rawId.slice('auto-prox-cap:'.length).split('->');
      source = source || pair[0] || '';
      target = target || pair[1] || '';
    } else if (rawId.startsWith('auto-prox:')) {
      kind = kind || 'sticky_note';
      const pair = rawId.slice('auto-prox:'.length).split('->');
      source = source || pair[0] || '';
      target = target || pair[1] || '';
    }
  }

  if (!source || !target) {
    throw new Error('breakProximityEdge requires either a valid auto-prox edge id or both source and target node IDs');
  }

  const resolvedKind = kind || (source.startsWith('semantic-cap:') || source.startsWith('auto-cap:') ? 'capability' : 'sticky_note');
  const resolvedId = rawId || `${resolvedKind === 'capability' ? 'auto-prox-cap:' : 'auto-prox:'}${source}->${target}`;
  const cleanScope = assertSafeKey(scopeKey, 'scopeKey');

  const record = {
    id: resolvedId,
    scopeKey: cleanScope,
    source: assertSafeKey(source, 'source'),
    target: assertSafeKey(target, 'target'),
    kind: resolvedKind,
    ...(typeof input.reason === 'string' && input.reason.trim() ? { reason: input.reason.trim().slice(0, 300) } : {}),
    brokenBy: input.brokenBy === 'ui' ? 'ui' : 'mcp',
    brokenAt: new Date().toISOString(),
  };

  const current = Array.isArray(storeState.brokenProximityEdges) ? storeState.brokenProximityEdges : [];
  const filtered = current.filter(
    (b) => !(b.id === record.id || (b.scopeKey === record.scopeKey && b.source === record.source && b.target === record.target))
  );
  storeState.brokenProximityEdges = [...filtered, record];

  const beforeEdges = storeState.customEdges.length;
  storeState.customEdges = storeState.customEdges.filter(
    (e) =>
      !(
        e.id === record.id ||
        (e.scopeKey === record.scopeKey &&
          e.source === record.source &&
          e.target === record.target &&
          (e.id.startsWith('auto-prox:') || e.id.startsWith('auto-prox-cap:')))
      )
  );
  saveStoreToDisk();
  return {
    success: true,
    brokenEdge: record,
    removedActiveEdge: storeState.customEdges.length < beforeEdges,
  };
}

export function restoreProximityEdge(input = {}) {
  const rawId = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : '';
  const source = typeof input.source === 'string' && input.source.trim() ? input.source.trim() : '';
  const target = typeof input.target === 'string' && input.target.trim() ? input.target.trim() : '';
  const scopeKey = typeof input.scopeKey === 'string' && input.scopeKey.trim() ? input.scopeKey.trim() : '';

  if (!rawId && !(source && target)) {
    throw new Error('restoreProximityEdge requires either edge id or source and target node IDs');
  }

  const current = Array.isArray(storeState.brokenProximityEdges) ? storeState.brokenProximityEdges : [];
  const next = current.filter((b) => {
    if (rawId && b.id === rawId) return false;
    if (source && target && b.source === source && b.target === target && (!scopeKey || b.scopeKey === scopeKey)) {
      return false;
    }
    return true;
  });
  const restoredCount = current.length - next.length;
  storeState.brokenProximityEdges = next;
  saveStoreToDisk();
  return {
    success: true,
    restored: restoredCount > 0,
    restoredCount,
    remainingBrokenCount: next.length,
  };
}

export function recordTaskWorkflowRunInStore(runResult, actorLabel = 'agent-workflow-runner') {
  if (!runResult || typeof runResult !== 'object') return null;
  let changed = false;
  const wireTraces = runResult.wireTraces && typeof runResult.wireTraces === 'object' ? runResult.wireTraces : {};
  const nodeTraces = runResult.nodeTraces && typeof runResult.nodeTraces === 'object' ? runResult.nodeTraces : {};
  const stepResults = Array.isArray(runResult.stepResults) ? runResult.stepResults : [];

  if (Object.keys(wireTraces).length > 0) {
    storeState.customEdges = (storeState.customEdges || []).map((ce) => {
      const wt = wireTraces[ce.id];
      if (!wt) return ce;
      changed = true;
      return {
        ...ce,
        lastPayload: wt.serializedValue ?? null,
        lastPassedAt: wt.passedAt ?? runResult.completedAt ?? new Date().toISOString(),
        lastStatus: wt.status ?? 'ok',
      };
    });
  }

  if (Object.keys(nodeTraces).length > 0) {
    storeState.scriptNodes = (storeState.scriptNodes || []).map((sn) => {
      const trace = nodeTraces[sn.id];
      if (!trace) return sn;
      changed = true;
      return {
        ...sn,
        runCount: (sn.runCount || 0) + 1,
        lastRunAt: trace.executedAt ?? runResult.completedAt ?? new Date().toISOString(),
        lastOutput: trace.serializedOutput ?? null,
        lastLogs: Array.isArray(trace.logs) ? trace.logs : [],
        lastError: trace.error ?? null,
        lastDurationMs: typeof trace.durationMs === 'number' ? trace.durationMs : null,
      };
    });

    storeState.evalNodes = (storeState.evalNodes || []).map((en) => {
      const trace = nodeTraces[en.id];
      if (!trace) return en;
      changed = true;
      return {
        ...en,
        lastStatus: trace.status === 'success' ? 'pass' : 'fail',
        lastEvaluatedAt: trace.executedAt ?? runResult.completedAt ?? new Date().toISOString(),
        lastReason: trace.error || (Array.isArray(trace.logs) ? trace.logs[0] : null) || null,
      };
    });
  }

  if (stepResults.length > 0) {
    const byStepId = new Map(stepResults.map((sr) => [sr.stepId, sr]));
    storeState.taskSteps = (storeState.taskSteps || []).map((st) => {
      const sr = byStepId.get(st.id);
      if (!sr) return st;
      changed = true;
      const passed = sr.status === 'passed';
      return {
        ...st,
        completed: passed ? true : st.completed,
        completedAt: passed ? st.completedAt || runResult.completedAt || new Date().toISOString() : st.completedAt,
        completedBy: passed ? st.completedBy || actorLabel : st.completedBy,
        lastRunStatus: sr.status === 'skipped' ? 'idle' : sr.status,
        lastOutput: sr.serializedOutput ?? null,
        lastError: sr.error ?? null,
        lastRunAt: runResult.completedAt || new Date().toISOString(),
      };
    });
  }

  if (changed) {
    saveStoreToDisk();
  }
  return { updated: changed, updatedAt: storeState.updatedAt };
}

export function listCustomEdges(scopeKey) {
  if (!scopeKey) return [...storeState.customEdges];
  return storeState.customEdges.filter((e) => e.scopeKey === scopeKey);
}

// ---------------- NODE POSITIONS ----------------

export function setNodePosition(scopeKey, nodeId, pos) {
  if (!scopeKey || !nodeId || !pos) throw new Error('ScopeKey, nodeId, and {x, y} required');
  const cleanScope = assertSafeKey(scopeKey, 'scopeKey');
  const cleanNode = assertSafeKey(nodeId, 'nodeId');
  const scopePositions = { ...(storeState.savedPositions[cleanScope] || {}) };
  scopePositions[cleanNode] = { x: Math.round(pos.x), y: Math.round(pos.y) };
  storeState.savedPositions = {
    ...storeState.savedPositions,
    [cleanScope]: scopePositions,
  };
  saveStoreToDisk();
  return { success: true, scopeKey: cleanScope, nodeId: cleanNode, position: scopePositions[cleanNode] };
}

export function resetNodePosition(scopeKey, nodeId) {
  if (!scopeKey || !nodeId) throw new Error('ScopeKey and nodeId required');
  const cleanScope = assertSafeKey(scopeKey, 'scopeKey');
  const cleanNode = assertSafeKey(nodeId, 'nodeId');
  if (storeState.savedPositions[cleanScope]) {
    const scopePositions = { ...storeState.savedPositions[cleanScope] };
    delete scopePositions[cleanNode];
    storeState.savedPositions = {
      ...storeState.savedPositions,
      [cleanScope]: scopePositions,
    };
    saveStoreToDisk();
  }
  return { success: true, scopeKey: cleanScope, nodeId: cleanNode };
}

// ---------------- NODE COLORS & DEADLINES ----------------

export function setNodeColor(color, nodeId, nodeType) {
  if (!color || typeof color !== 'string') throw new Error('Valid color hex required');
  if (nodeId) {
    const cleanNode = assertSafeKey(nodeId, 'nodeId');
    storeState.nodeColors.byNodeId = {
      ...storeState.nodeColors.byNodeId,
      [cleanNode]: color,
    };
  } else if (nodeType) {
    const cleanType = assertSafeKey(nodeType, 'nodeType');
    storeState.nodeColors.byType = {
      ...storeState.nodeColors.byType,
      [cleanType]: color,
    };
  } else {
    throw new Error('Either nodeId or nodeType must be specified');
  }
  saveStoreToDisk();
  return { ...storeState.nodeColors };
}

export function setNodeDeadline(nodeId, deadlineAt, startAt) {
  if (!nodeId || !deadlineAt) throw new Error('nodeId and deadlineAt required');
  const cleanNode = assertSafeKey(nodeId, 'nodeId');
  const record = {
    startAt: startAt || new Date().toISOString(),
    deadlineAt: new Date(deadlineAt).toISOString(),
  };
  storeState.deadlineOverrides = {
    ...storeState.deadlineOverrides,
    [cleanNode]: record,
  };
  saveStoreToDisk();
  return { success: true, nodeId: cleanNode, ...record };
}

export function resetVisualState(target = 'all', scopeKey) {
  if (target === 'all') {
    storeState = defaultState();
  } else if (target === 'annotations') {
    if (scopeKey) {
      storeState.stickyNotes = storeState.stickyNotes.filter((n) => n.scopeKey !== scopeKey);
      storeState.groupBoxes = storeState.groupBoxes.filter((b) => b.scopeKey !== scopeKey);
    } else {
      storeState.stickyNotes = [];
      storeState.groupBoxes = [];
    }
  } else if (target === 'branching_nodes') {
    const idsToRemove = new Set(
      (scopeKey
        ? storeState.branchingNodes.filter((n) => n.scopeKey === scopeKey)
        : storeState.branchingNodes
      ).map((n) => n.id)
    );
    storeState.branchingNodes = scopeKey
      ? storeState.branchingNodes.filter((n) => n.scopeKey !== scopeKey)
      : [];
    storeState.customEdges = storeState.customEdges.filter(
      (e) => !idsToRemove.has(e.source) && !idsToRemove.has(e.target)
    );
  } else if (target === 'domain_nodes') {
    const idsToRemove = new Set(
      (scopeKey
        ? storeState.customDomainNodes.filter((n) => n.scopeKey === scopeKey)
        : storeState.customDomainNodes
      ).map((n) => n.id)
    );
    storeState.customDomainNodes = scopeKey
      ? storeState.customDomainNodes.filter((n) => n.scopeKey !== scopeKey)
      : [];
    storeState.customEdges = storeState.customEdges.filter(
      (e) => !idsToRemove.has(e.source) && !idsToRemove.has(e.target)
    );
  } else if (target === 'variables') {
    const idsToRemove = new Set(
      (scopeKey
        ? storeState.objectVariables.filter((v) => v.scopeKey === scopeKey)
        : storeState.objectVariables
      ).map((v) => v.id)
    );
    storeState.objectVariables = scopeKey
      ? storeState.objectVariables.filter((v) => v.scopeKey !== scopeKey)
      : [];
    storeState.customEdges = storeState.customEdges.filter(
      (e) => !idsToRemove.has(e.source) && !idsToRemove.has(e.target)
    );
  } else if (target === 'field_breaks') {
    const idsToRemove = new Set(
      (scopeKey
        ? storeState.fieldBreakNodes.filter((f) => f.scopeKey === scopeKey)
        : storeState.fieldBreakNodes
      ).map((f) => f.id)
    );
    storeState.fieldBreakNodes = scopeKey
      ? storeState.fieldBreakNodes.filter((f) => f.scopeKey !== scopeKey)
      : [];
    storeState.customEdges = storeState.customEdges.filter(
      (e) => !idsToRemove.has(e.source) && !idsToRemove.has(e.target)
    );
  } else if (target === 'eval_nodes') {
    const idsToRemove = new Set(
      (scopeKey
        ? storeState.evalNodes.filter((n) => n.scopeKey === scopeKey)
        : storeState.evalNodes
      ).map((n) => n.id)
    );
    storeState.evalNodes = scopeKey
      ? storeState.evalNodes.filter((n) => n.scopeKey !== scopeKey)
      : [];
    storeState.customEdges = storeState.customEdges.filter(
      (e) => !idsToRemove.has(e.source) && !idsToRemove.has(e.target)
    );
  } else if (target === 'attached_capabilities') {
    const idsToRemove = new Set(
      (scopeKey
        ? storeState.attachedCapabilities.filter((a) => a.scopeKey === scopeKey)
        : storeState.attachedCapabilities
      ).map((a) => a.id)
    );
    storeState.attachedCapabilities = scopeKey
      ? storeState.attachedCapabilities.filter((a) => a.scopeKey !== scopeKey)
      : [];
    storeState.customEdges = storeState.customEdges.filter(
      (e) => !idsToRemove.has(e.source) && !idsToRemove.has(e.target)
    );
  } else if (target === 'workflows') {
    if (scopeKey && scopeKey.startsWith('workflow:')) {
      deleteWorkflow(scopeKey.slice('workflow:'.length));
      return { success: true, target, scopeKey };
    }
    const wfIds = new Set([
      ...(storeState.workflowCapabilityNodes || []).map((n) => n.id),
      ...(storeState.workflowAspectNodes || []).map((n) => n.id),
      ...(storeState.workflowSubWorkflowNodes || []).map((n) => n.id),
    ]);
    storeState.workflows = [];
    storeState.workflowCapabilityNodes = [];
    storeState.workflowAspectNodes = [];
    storeState.workflowSubWorkflowNodes = [];
    storeState.customEdges = storeState.customEdges.filter(
      (e) => !e.scopeKey.startsWith('workflow:') && !wfIds.has(e.source) && !wfIds.has(e.target)
    );
  } else if (target === 'custom_edges') {
    storeState.customEdges = scopeKey
      ? storeState.customEdges.filter((e) => e.scopeKey !== scopeKey)
      : [];
  } else if (target === 'positions') {
    if (scopeKey) {
      delete storeState.savedPositions[scopeKey];
    } else {
      storeState.savedPositions = {};
    }
  } else if (target === 'script_nodes') {
    storeState.scriptNodes = scopeKey
      ? (storeState.scriptNodes || []).filter((s) => s.scopeKey !== scopeKey)
      : [];
  } else if (target === 'task_steps') {
    storeState.taskSteps = scopeKey
      ? (storeState.taskSteps || []).filter((s) => s.scopeKey !== scopeKey)
      : [];
  } else if (target === 'colors') {
    storeState.nodeColors = {
      byType: { ...DEFAULT_NODE_BODY_COLORS },
      byNodeId: {},
    };
  }
  saveStoreToDisk();
  return { success: true, target, scopeKey: scopeKey || 'all' };
}

export const DEFAULT_BRAIN_ID = 'brain-default';
export const DEFAULT_BRAIN_SCOPE_KEY = 'visions:root';
const BRAIN_COLORS = ['#E04819', '#10B981', '#38BDF8', '#A78BFA', '#F59E0B', '#EC4899'];

function randomSeedInt() {
  try {
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      globalThis.crypto.getRandomValues(buf);
      return (buf[0] % 999983) + 1;
    }
  } catch {}
  return Math.floor(Math.random() * 999983) + 1;
}

function randomShortId(prefix) {
  const rand = randomSeedInt().toString(36) + Date.now().toString(36).slice(-4);
  return `${prefix}-${rand}`;
}

export function getNodeAnimationSeeds() {
  if (!storeState.nodeSeeds || typeof storeState.nodeSeeds !== 'object') storeState.nodeSeeds = {};
  return { ...storeState.nodeSeeds };
}

export function ensureNodeAnimationSeed(nodeId, options = {}) {
  const cleanId = assertSafeKey(String(nodeId || ''), 'node id');
  if (!storeState.nodeSeeds || typeof storeState.nodeSeeds !== 'object') storeState.nodeSeeds = {};
  const existing = storeState.nodeSeeds[cleanId];
  if (Number.isInteger(existing) && existing > 0) return existing;
  const next = randomSeedInt();
  storeState.nodeSeeds[cleanId] = next;
  if (options.persist !== false) saveStoreToDisk();
  return next;
}

export function ensureNodeAnimationSeeds(nodeIds = []) {
  if (!storeState.nodeSeeds || typeof storeState.nodeSeeds !== 'object') storeState.nodeSeeds = {};
  let mutated = false;
  const out = {};
  for (const rawId of Array.isArray(nodeIds) ? nodeIds : []) {
    if (typeof rawId !== 'string' || !rawId.trim()) continue;
    const cleanId = rawId.trim();
    if (BANNED_KEYS.has(cleanId) || cleanId.length > 200) continue;
    const existing = storeState.nodeSeeds[cleanId];
    if (Number.isInteger(existing) && existing > 0) {
      out[cleanId] = existing;
    } else {
      const next = randomSeedInt();
      storeState.nodeSeeds[cleanId] = next;
      out[cleanId] = next;
      mutated = true;
    }
  }
  if (mutated) saveStoreToDisk();
  return out;
}

export function resolveBrainScopeKey(brainId) {
  if (!brainId || brainId === DEFAULT_BRAIN_ID || brainId === 'root' || brainId === DEFAULT_BRAIN_SCOPE_KEY) {
    return DEFAULT_BRAIN_SCOPE_KEY;
  }
  const clean = assertSafeKey(String(brainId), 'brain id');
  if (clean === 'working' || clean === 'working_brain' || clean === 'working-brain') {
    return ensureWorkingBrainRecord().scopeKey;
  }
  const matchedWb = (storeState.workingBrains || []).find((w) => w && (clean === w.id || clean === w.scopeKey))
    || (storeState.workingBrain && (clean === storeState.workingBrain.id || clean === storeState.workingBrain.scopeKey) ? storeState.workingBrain : null);
  if (matchedWb) {
    return matchedWb.scopeKey;
  }
  if (clean.startsWith('visions:')) return clean;
  const existing = (storeState.brains || []).find((b) => b.id === clean);
  if (existing && typeof existing.scopeKey === 'string' && existing.scopeKey.trim()) return existing.scopeKey;
  return `visions:brain:${clean}`;
}

function normalizeBrainTagWeights(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const slug = String(k || '').trim().toLowerCase().slice(0, 80);
    const num = Number(v);
    if (slug && Number.isFinite(num) && num > 0) {
      out[slug] = Number(Math.max(0.1, Math.min(3.0, num)).toFixed(3));
    }
  }
  return out;
}

function buildBrainSummary(brain) {
  const scopeKey = brain.scopeKey || resolveBrainScopeKey(brain.id);
  const notes = (storeState.stickyNotes || []).filter((n) => n.scopeKey === scopeKey && !n.archived);
  const domainNodes = (storeState.customDomainNodes || []).filter((n) => n.scopeKey === scopeKey);
  const edges = (storeState.customEdges || []).filter((e) => e.scopeKey === scopeKey);
  const tagCounts = new Map();
  for (const n of [...notes, ...domainNodes]) {
    for (const t of Array.isArray(n.domainTags) ? n.domainTags : []) {
      const slug = String(t || '').trim().toLowerCase();
      if (!slug) continue;
      tagCounts.set(slug, (tagCounts.get(slug) || 0) + 1);
    }
  }
  const topTags = Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([slug]) => slug);
  const normalizedTagWeights = normalizeBrainTagWeights(brain.tagWeights || brain.tagImportance);
  return {
    ...brain,
    scopeKey,
    isGuardrail: Boolean(brain.isGuardrail),
    ...(Number.isFinite(Number(brain.triggerThreshold)) ? { triggerThreshold: Number(brain.triggerThreshold) } : {}),
    ...(Object.keys(normalizedTagWeights).length > 0 ? { tagWeights: normalizedTagWeights } : {}),
    stickyNoteCount: notes.length,
    customVisionCount: domainNodes.filter((n) => n.domainKind === 'vision').length,
    edgeCount: edges.length,
    topTags,
  };
}

export function listBrains() {
  const list = Array.isArray(storeState.brains) ? storeState.brains : [];
  const defaultEntry = list.find((b) => b.id === DEFAULT_BRAIN_ID) || {
    id: DEFAULT_BRAIN_ID,
    name: 'Primary Brain',
    description: 'Default semantic vision graph and spatial memory substrate.',
    scopeKey: DEFAULT_BRAIN_SCOPE_KEY,
    color: '#E04819',
    tags: [],
    isDefault: true,
    createdAt: storeState.updatedAt || new Date().toISOString(),
    updatedAt: storeState.updatedAt || new Date().toISOString(),
  };
  const customBrains = list.filter((b) => b.id !== DEFAULT_BRAIN_ID);
  return [buildBrainSummary({ ...defaultEntry, isDefault: true }), ...customBrains.map(buildBrainSummary)];
}

export function getBrain(id) {
  const targetId = !id || id === 'root' ? DEFAULT_BRAIN_ID : assertSafeKey(String(id), 'brain id');
  return listBrains().find((b) => b.id === targetId || b.scopeKey === targetId) || null;
}

export function createBrain(input = {}) {
  if (!Array.isArray(storeState.brains)) storeState.brains = [];
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 120) : `Brain ${storeState.brains.length + 2}`;
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 512) : '';
  const id = typeof input.id === 'string' && input.id.trim() ? assertSafeKey(input.id.trim(), 'brain id') : randomShortId('brain');
  if (id === DEFAULT_BRAIN_ID || storeState.brains.some((b) => b.id === id)) throw new Error(`Brain already exists: ${id}`);
  const color = typeof input.color === 'string' && input.color.trim() ? input.color.trim().slice(0, 32) : BRAIN_COLORS[storeState.brains.length % BRAIN_COLORS.length];
  const tags = Array.isArray(input.tags) ? Array.from(new Set(input.tags.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))).slice(0, 16) : [];
  const isGuardrail = Boolean(input.isGuardrail);
  const triggerThreshold = Number.isFinite(Number(input.triggerThreshold))
    ? Math.max(0.15, Math.min(0.95, Number(input.triggerThreshold)))
    : undefined;
  const now = new Date().toISOString();
  const brain = {
    id,
    name,
    description,
    scopeKey: `visions:brain:${id}`,
    color,
    tags,
    isDefault: false,
    isGuardrail,
    ...(triggerThreshold !== undefined ? { triggerThreshold } : {}),
    ...(Object.keys(normalizeBrainTagWeights(input.tagWeights || input.tagImportance)).length > 0
      ? { tagWeights: normalizeBrainTagWeights(input.tagWeights || input.tagImportance) }
      : {}),
    createdAt: now,
    updatedAt: now,
  };
  storeState.brains.push(brain);
  saveStoreToDisk();
  return buildBrainSummary(brain);
}

export function updateBrain(id, patch = {}) {
  const cleanId = assertSafeKey(String(id || ''), 'brain id');
  if (!Array.isArray(storeState.brains)) storeState.brains = [];
  let idx = storeState.brains.findIndex((b) => b.id === cleanId);
  if (idx < 0 && cleanId === DEFAULT_BRAIN_ID) {
    const base = getBrain(DEFAULT_BRAIN_ID);
    storeState.brains.unshift({ id: DEFAULT_BRAIN_ID, name: base.name, description: base.description, scopeKey: DEFAULT_BRAIN_SCOPE_KEY, color: base.color, tags: base.tags || [], isDefault: true, createdAt: base.createdAt, updatedAt: base.updatedAt });
    idx = 0;
  }
  if (idx < 0) return null;
  const cur = storeState.brains[idx];
  const updated = {
    ...cur,
    name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim().slice(0, 120) : cur.name,
    description: typeof patch.description === 'string' ? patch.description.trim().slice(0, 512) : cur.description,
    color: typeof patch.color === 'string' && patch.color.trim() ? patch.color.trim().slice(0, 32) : cur.color,
    tags: Array.isArray(patch.tags) ? Array.from(new Set(patch.tags.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))).slice(0, 16) : cur.tags || [],
    isGuardrail: typeof patch.isGuardrail === 'boolean' ? patch.isGuardrail : Boolean(cur.isGuardrail),
    ...(Number.isFinite(Number(patch.triggerThreshold))
      ? { triggerThreshold: Math.max(0.15, Math.min(0.95, Number(patch.triggerThreshold))) }
      : {}),
    ...(patch.tagWeights || patch.tagImportance
      ? { tagWeights: normalizeBrainTagWeights(patch.tagWeights || patch.tagImportance) }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  storeState.brains[idx] = updated;
  saveStoreToDisk();
  return buildBrainSummary(updated);
}

export function deleteBrain(id) {
  const cleanId = assertSafeKey(String(id || ''), 'brain id');
  if (cleanId === DEFAULT_BRAIN_ID) throw new Error('Cannot delete the default Primary Brain.');
  if (!Array.isArray(storeState.brains)) return false;
  const target = storeState.brains.find((b) => b.id === cleanId);
  if (!target) return false;
  const scopeKey = target.scopeKey || `visions:brain:${cleanId}`;
  storeState.brains = storeState.brains.filter((b) => b.id !== cleanId);
  storeState.stickyNotes = (storeState.stickyNotes || []).filter((n) => n.scopeKey !== scopeKey);
  storeState.groupBoxes = (storeState.groupBoxes || []).filter((g) => g.scopeKey !== scopeKey);
  storeState.branchingNodes = (storeState.branchingNodes || []).filter((b) => b.scopeKey !== scopeKey);
  storeState.customDomainNodes = (storeState.customDomainNodes || []).filter((n) => n.scopeKey !== scopeKey);
  storeState.attachedCapabilities = (storeState.attachedCapabilities || []).filter((c) => c.scopeKey !== scopeKey);
  storeState.customEdges = (storeState.customEdges || []).filter((e) => e.scopeKey !== scopeKey);
  if (storeState.savedPositions?.[scopeKey]) delete storeState.savedPositions[scopeKey];
  if (storeState.savedViewports?.[scopeKey]) delete storeState.savedViewports[scopeKey];
  saveStoreToDisk();
  return true;
}

export function isSemanticFabricScope(scopeKey) {
  const key = String(scopeKey || DEFAULT_BRAIN_SCOPE_KEY);
  if (key.startsWith('goal:') || key.startsWith('visions:goal:') || key.startsWith('visions:task:') || key.startsWith('workflow:')) return false;
  return true;
}

const CAPABILITY_TAG_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'onto', 'over',
  'under', 'about', 'after', 'before', 'between', 'using', 'used', 'make',
  'build', 'create', 'update', 'tool', 'tools', 'capability', 'capabilities',
  'atax', 'mcp', 'node', 'nodes', 'data', 'item', 'items', 'list', 'get', 'set',
]);

export function makeSemanticCapabilityNodeId(slugOrId) {
  const clean = String(slugOrId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `semantic-cap:${clean || 'unknown'}`;
}

function deriveCapabilityTagsForFabric(cap) {
  const explicit = Array.isArray(cap?.metadata?.domainTags)
    ? cap.metadata.domainTags
    : Array.isArray(cap?.domainTags)
      ? cap.domainTags
      : [];
  const normalizedExplicit = Array.from(
    new Set(explicit.map((t) => normalizeSemanticSlug(String(t || ''))).filter(Boolean)),
  );
  if (normalizedExplicit.length > 0) return normalizedExplicit.slice(0, 10);
  const raw = `${cap?.name || ''} ${cap?.slug || ''} ${cap?.description || ''}`
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !CAPABILITY_TAG_STOP_WORDS.has(tok) && !/^\d+$/.test(tok));
  return Array.from(new Set(raw.map((t) => normalizeSemanticSlug(t)).filter(Boolean))).slice(0, 8);
}

export function buildAmbientCapabilityFabricNodes(baseCapabilities = []) {
  const merged = mergeCapabilitiesWithStore(Array.isArray(baseCapabilities) ? baseCapabilities : []);
  const out = [];
  const seen = new Set();
  for (const cap of merged) {
    if (!cap || (cap.status && String(cap.status).toLowerCase() !== 'active')) continue;
    const slug = String(cap.slug || cap.id || '').trim();
    if (!slug) continue;
    const nodeId = makeSemanticCapabilityNodeId(slug);
    if (seen.has(nodeId)) continue;
    seen.add(nodeId);
    const domainTags = deriveCapabilityTagsForFabric(cap);
    out.push({
      id: nodeId,
      kind: 'capability',
      targetId: String(cap.id || slug),
      targetSlug: slug,
      title: String(cap.name || slug),
      description: String(cap.description || ''),
      width: 210,
      height: 108,
      domainTags,
    });
  }
  return out;
}

function resolveParentVisionContext(visionId, options = {}) {
  const cleanId = String(visionId || '').trim();
  if (!cleanId) {
    return {
      visionId: '',
      parentScopeKey: null,
      parentVisionTags: [],
      connectedCapabilitySlugs: new Set(),
      connectedCapabilityIds: new Set(),
      connectedStickyNotes: [],
    };
  }
  const visionScopeKey = `visions:vision:${cleanId}`;
  const customVision = (storeState.customDomainNodes || []).find((n) => n.id === cleanId) || null;
  const externalVision = Array.isArray(options.parentExternalNodes)
    ? options.parentExternalNodes.find((n) => n && n.id === cleanId) || null
    : null;
  const parentVision = customVision || externalVision || null;
  const parentScopeKey = customVision?.scopeKey || null;
  const parentVisionTags = Array.isArray(options.parentContextTags)
    ? [...options.parentContextTags]
    : Array.isArray(parentVision?.domainTags)
      ? [...parentVision.domainTags]
      : [];

  const connectedCapabilitySlugs = new Set();
  const connectedCapabilityIds = new Set();
  const connectedNoteIds = new Set();
  const attachedById = new Map((storeState.attachedCapabilities || []).map((ac) => [ac.id, ac]));

  for (const edge of storeState.customEdges || []) {
    if (!edge || edge.scopeKey === visionScopeKey) continue;
    const otherId =
      edge.source === cleanId ? edge.target : edge.target === cleanId ? edge.source : null;
    if (!otherId) continue;
    if (otherId.startsWith('semantic-cap:')) {
      connectedCapabilitySlugs.add(otherId.slice('semantic-cap:'.length).toLowerCase());
    } else if (attachedById.has(otherId)) {
      const ac = attachedById.get(otherId);
      if (ac.targetSlug) connectedCapabilitySlugs.add(String(ac.targetSlug).toLowerCase());
      if (ac.targetId) connectedCapabilityIds.add(String(ac.targetId));
    } else {
      connectedNoteIds.add(otherId);
    }
  }

  const localSourceIds = new Set(
    (storeState.stickyNotes || [])
      .filter((n) => n.scopeKey === visionScopeKey && !n.archived)
      .map((n) => n.sourceNoteId || n.id),
  );
  const connectedStickyNotes = [];
  for (const note of storeState.stickyNotes || []) {
    if (!note || note.archived || note.isHeartbeat || note.scopeKey === visionScopeKey) continue;
    const stableId = note.sourceNoteId || note.id;
    if (!connectedNoteIds.has(note.id) && !connectedNoteIds.has(stableId)) continue;
    if (localSourceIds.has(stableId)) continue;
    localSourceIds.add(stableId);
    connectedStickyNotes.push({
      id: `proxy:${visionScopeKey}:${stableId}`,
      sourceNoteId: stableId,
      scopeKey: visionScopeKey,
      kind: 'sticky_note',
      noteType: note.noteType || 'context',
      title: note.name || note.text?.slice(0, 48) || stableId,
      text: note.text || '',
      rules: Array.isArray(note.rules) ? [...note.rules] : [],
      x: Number(note.x) || 0,
      y: Number(note.y) || 0,
      width: Number(note.width) || 220,
      height: Number(note.height) || 160,
      domainTags: Array.isArray(note.domainTags) ? [...note.domainTags] : [],
      isInherited: true,
    });
  }

  return {
    visionId: cleanId,
    parentScopeKey,
    parentVisionTags,
    connectedCapabilitySlugs,
    connectedCapabilityIds,
    connectedStickyNotes,
  };
}

export function resolveParentGoalContext(goalId, options = {}) {
  const cleanId = String(goalId || '').trim();
  if (!cleanId) {
    return {
      goalId: '',
      inheritedCapabilities: [],
      inheritedMemories: [],
      inheritedRuleSets: [],
    };
  }
  const goalScopeKey = `visions:goal:${cleanId}`;
  const connectedCapSlugs = new Set();
  const connectedCapIds = new Set();
  const connectedNoteIds = new Set();
  const attachedById = new Map((storeState.attachedCapabilities || []).map((ac) => [ac.id, ac]));

  for (const edge of storeState.customEdges || []) {
    if (!edge || edge.scopeKey === goalScopeKey) continue;
    const otherId =
      edge.source === cleanId ? edge.target : edge.target === cleanId ? edge.source : null;
    if (!otherId) continue;
    if (otherId.startsWith('semantic-cap:')) {
      connectedCapSlugs.add(otherId.slice('semantic-cap:'.length).toLowerCase());
    } else if (attachedById.has(otherId)) {
      const ac = attachedById.get(otherId);
      if (ac.targetSlug) connectedCapSlugs.add(String(ac.targetSlug).toLowerCase());
      if (ac.targetId) connectedCapIds.add(String(ac.targetId));
    } else {
      connectedNoteIds.add(otherId);
      if (otherId.startsWith('proxy:')) {
        const parts = otherId.split(':');
        const unwrapped = parts[parts.length - 1];
        if (unwrapped) connectedNoteIds.add(unwrapped);
      }
    }
  }

  const allCaps = buildAmbientCapabilityFabricNodes(options.capabilities || []);
  const inheritedCapabilities = allCaps
    .filter(
      (c) =>
        connectedCapSlugs.has(String(c.targetSlug || '').toLowerCase()) ||
        connectedCapIds.has(String(c.targetId || '')),
    )
    .map((c) => ({
      nodeId: c.id,
      capabilityId: c.targetId,
      slug: c.targetSlug,
      name: c.title,
      domainTags: c.domainTags || [],
      inheritedFromGoalId: cleanId,
    }));

  const inheritedMemories = [];
  const inheritedRuleSets = [];
  const seenNoteIds = new Set();
  for (const note of storeState.stickyNotes || []) {
    if (!note || note.archived || note.isHeartbeat || note.scopeKey === goalScopeKey) continue;
    const stableId = note.sourceNoteId || note.id;
    if (!connectedNoteIds.has(note.id) && !connectedNoteIds.has(stableId)) continue;
    if (seenNoteIds.has(stableId)) continue;
    seenNoteIds.add(stableId);
    const isRule = note.noteType === 'rule_set' || note.noteType === 'guardrail';
    if (isRule) {
      inheritedRuleSets.push({
        id: stableId,
        noteType: note.noteType,
        title: note.name || 'Goal Rule Set',
        rules: Array.isArray(note.rules) ? [...note.rules] : [],
        text: String(note.text || '').slice(0, 280),
        domainTags: Array.isArray(note.domainTags) ? [...note.domainTags] : [],
      });
    } else {
      inheritedMemories.push({
        id: stableId,
        noteType: note.noteType || 'context',
        title: note.name || note.text?.slice(0, 48) || stableId,
        snippet: String(note.text || '').slice(0, 280),
        domainTags: Array.isArray(note.domainTags) ? [...note.domainTags] : [],
      });
    }
  }

  return {
    goalId: cleanId,
    inheritedCapabilities,
    inheritedMemories,
    inheritedRuleSets,
  };
}

export function computeScopeFabricAndGhostWires(scopeKey, externalNodes = [], options = {}) {
  const key = resolveBrainScopeKey(scopeKey || DEFAULT_BRAIN_SCOPE_KEY);
  const canCache =
    (!Array.isArray(externalNodes) || externalNodes.length === 0) &&
    (!Array.isArray(options.capabilities) || options.capabilities.length === 0) &&
    !options.focusNodeId &&
    (!Array.isArray(options.parentContextTags) || options.parentContextTags.length === 0) &&
    options.proximityRadius === undefined &&
    options.edgeBoost === undefined &&
    options.magneticRadius === undefined &&
    options.maxWires === undefined;
  let cacheKey = null;
  if (canCache) {
    ensureVisualCacheRevision();
    cacheKey = `${key}|${options.useSemanticLayout === true ? '1' : '0'}|${options.includeCapabilities !== false ? '1' : '0'}`;
    const cached = _fabricCache.get(cacheKey);
    if (cached) return cached;
  }
  const scopePos = storeState.savedPositions?.[key] || {};
  const notes = (storeState.stickyNotes || []).filter((n) => n.scopeKey === key && !n.archived);
  const customNodes = (storeState.customDomainNodes || []).filter((n) => n.scopeKey === key);
  const edges = (storeState.customEdges || []).filter((e) => e.scopeKey === key);

  const byId = new Map();
  for (const ext of Array.isArray(externalNodes) ? externalNodes : []) {
    if (!ext || !ext.id) continue;
    const saved = scopePos[ext.id];
    byId.set(ext.id, {
      id: ext.id,
      kind: ext.kind || 'vision',
      title: ext.title || ext.name || ext.id,
      x: Number.isFinite(Number(saved?.x)) ? Number(saved.x) : Number(ext.x) || 0,
      y: Number.isFinite(Number(saved?.y)) ? Number(saved.y) : Number(ext.y) || 0,
      width: Number(ext.width) || 260,
      height: Number(ext.height) || 140,
      domainTags: Array.isArray(ext.domainTags) ? ext.domainTags : [],
    });
  }
  for (const cn of customNodes) {
    const saved = scopePos[cn.id];
    byId.set(cn.id, {
      id: cn.id,
      kind: cn.domainKind || 'vision',
      title: cn.title || cn.id,
      x: Number.isFinite(Number(saved?.x)) ? Number(saved.x) : Number(cn.x) || 0,
      y: Number.isFinite(Number(saved?.y)) ? Number(saved.y) : Number(cn.y) || 0,
      width: 260,
      height: 140,
      domainTags: Array.isArray(cn.domainTags) ? cn.domainTags : [],
    });
  }
  for (const sn of notes) {
    const saved = scopePos[sn.id];
    byId.set(sn.id, {
      id: sn.id,
      kind: 'sticky_note',
      noteType: sn.noteType || 'context',
      title: sn.name || sn.text?.slice(0, 48) || sn.id,
      text: sn.text || '',
      rules: Array.isArray(sn.rules) ? sn.rules : [],
      x: Number.isFinite(Number(saved?.x)) ? Number(saved.x) : Number(sn.x) || 0,
      y: Number.isFinite(Number(saved?.y)) ? Number(saved.y) : Number(sn.y) || 0,
      width: Number(sn.width) || 220,
      height: Number(sn.height) || 160,
      domainTags: Array.isArray(sn.domainTags) ? sn.domainTags : [],
    });
  }

  const fabricEnabled = isSemanticFabricScope(key);
  const isVisionInnerScope = key.startsWith('visions:vision:');
  const isGoalTaskScope = key.startsWith('visions:goal:');
  const parentVisionCtx = isVisionInnerScope
    ? resolveParentVisionContext(key.slice('visions:vision:'.length), options)
    : null;
  const inheritedFromParentGoal = isGoalTaskScope
    ? resolveParentGoalContext(key.slice('visions:goal:'.length), options)
    : null;

  // Inside a Vision (Goal level), inherit sticky notes connected to the parent Vision into the semantic space.
  if (parentVisionCtx) {
    for (const inhNote of parentVisionCtx.connectedStickyNotes) {
      if (!byId.has(inhNote.id)) {
        const saved = scopePos[inhNote.id];
        byId.set(inhNote.id, {
          ...inhNote,
          x: Number.isFinite(Number(saved?.x)) ? Number(saved.x) : inhNote.x,
          y: Number.isFinite(Number(saved?.y)) ? Number(saved.y) : inhNote.y,
        });
      }
    }
  }

  // Root / Brain scopes expose all global capabilities; Vision inner scopes expose ONLY
  // capabilities connected to the parent Vision; Goal (Task) scopes have no semantic fabric.
  const allAmbientCapabilities =
    fabricEnabled && options.includeCapabilities !== false
      ? buildAmbientCapabilityFabricNodes(options.capabilities || [])
      : [];
  const ambientCapabilities = parentVisionCtx
    ? allAmbientCapabilities.filter(
        (cap) =>
          parentVisionCtx.connectedCapabilitySlugs.has(String(cap.targetSlug || '').toLowerCase()) ||
          parentVisionCtx.connectedCapabilityIds.has(String(cap.targetId || '')),
      )
    : allAmbientCapabilities;
  for (const cap of ambientCapabilities) {
    if (!byId.has(cap.id)) {
      const saved = scopePos[cap.id];
      byId.set(cap.id, {
        ...cap,
        x: Number.isFinite(Number(saved?.x)) ? Number(saved.x) : 0,
        y: Number.isFinite(Number(saved?.y)) ? Number(saved.y) : 0,
      });
    }
  }

  const allNodes = Array.from(byId.values());

  const wb = (storeState.workingBrains || []).find((w) => w && w.scopeKey === key)
    || (storeState.workingBrain && storeState.workingBrain.scopeKey === key ? storeState.workingBrain : null);
  const isWorkingScope = Boolean(wb && wb.scopeKey === key);
  const matchingLongTerm = !isWorkingScope
    ? (storeState.brains || []).find((b) => b.scopeKey === key)
    : null;
  const activeMounts = isWorkingScope
    ? (Array.isArray(wb.mounts) ? wb.mounts : [])
    : (Array.isArray(matchingLongTerm?.mounts) ? matchingLongTerm.mounts : []);
  const activeMasks = isWorkingScope
    ? (Array.isArray(wb.masks) ? wb.masks : [])
    : (Array.isArray(matchingLongTerm?.masks) ? matchingLongTerm.masks : []);

  let composeFabricFn = null;
  if (fabricEnabled && (activeMounts.length > 0 || activeMasks.length > 0)) {
    const mountedItems = activeMounts
      .map((m) => {
        if (m.brainId === matchingLongTerm?.id) return null;
        const def = getBrainDefinition(m.brainId);
        if (!def) return null;
        return {
          brainId: m.brainId,
          name: def.name || m.name,
          op: m.op,
          weight: m.weight,
          distortion: def.distortion,
        };
      })
      .filter(Boolean);
    composeFabricFn = (local) => composeBrainDistortions(local, mountedItems, activeMasks);
  }

  let fabric = null;
  let positionsById = {};
  let semanticCentersById = {};
  let tagPositions2D = {};

  const parentContextTags = parentVisionCtx
    ? parentVisionCtx.parentVisionTags
    : Array.isArray(options.parentContextTags)
      ? options.parentContextTags
      : [];

  if (fabricEnabled) {
    if (options.useSemanticLayout === true) {
      const layout = computeSemanticFabricLayout2D(allNodes, edges, {
        proximityRadius: options.proximityRadius,
        edgeBoost: options.edgeBoost,
        composeFabric: composeFabricFn,
        parentContextTags,
      });
      fabric = layout.fabric;
      positionsById = layout.positionsById || {};
      semanticCentersById = layout.semanticCentersById || {};
      tagPositions2D = layout.tagPositions2D || {};
      for (const node of allNodes) {
        const pos = positionsById[node.id];
        if (pos) {
          node.x = pos.x;
          node.y = pos.y;
        }
      }
    } else {
      const localFabric = computeSemanticFabricDistortion(allNodes, edges, {
        proximityRadius: options.proximityRadius,
        edgeBoost: options.edgeBoost,
        parentContextTags,
      });
      fabric = composeFabricFn ? composeFabricFn(localFabric) || localFabric : localFabric;
      tagPositions2D = fabric?.tagPositions2D || {};
      for (const node of allNodes) {
        positionsById[node.id] = {
          x: node.x,
          y: node.y,
          cx: Math.round(node.x + (node.width || 220) * 0.5),
          cy: Math.round(node.y + (node.height || 140) * 0.5),
        };
      }
    }
  }

  const ghostWires = computeProximityGhostWires(allNodes, edges, {
    magneticRadius: options.magneticRadius,
    focusNodeId: options.focusNodeId,
    maxWires: options.maxWires,
  });

  const computedResult = {
    scopeKey: key,
    fabricEnabled,
    nodeCount: allNodes.length,
    fabric,
    ghostWires,
    positionsById,
    semanticCentersById,
    tagPositions2D,
    ambientCapabilities,
    allNodes,
    parentContextTags,
    inheritedFromParentGoal,
  };
  if (cacheKey) {
    if (_fabricCache.size >= MAX_VISUAL_CACHE_ENTRIES) _fabricCache.clear();
    _fabricCache.set(cacheKey, computedResult);
  }
  return computedResult;
}

export function reconcileScopeSemanticSpace(scopeKey, options = {}) {
  const key = resolveBrainScopeKey(scopeKey || DEFAULT_BRAIN_SCOPE_KEY);
  const persist = options.persist !== false;
  const computed = computeScopeFabricAndGhostWires(key, options.externalNodes || [], {
    ...options,
    useSemanticLayout: true,
    includeCapabilities: options.includeCapabilities !== false,
  });

  const autoConnect = getAutoConnectProximity();
  const brokenList = listBrokenProximityEdges(key);
  const brokenIds = new Set(brokenList.map((b) => b.id));
  const currentScopeEdges = (storeState.customEdges || []).filter((e) => e.scopeKey === key);
  const voluntaryEdges = currentScopeEdges.filter(
    (e) => !e.id.startsWith('auto-prox:') && !e.id.startsWith('auto-prox-cap:'),
  );
  const currentAutoEdges = currentScopeEdges.filter(
    (e) => e.id.startsWith('auto-prox:') || e.id.startsWith('auto-prox-cap:'),
  );

  let desiredAutoEdges = currentAutoEdges;
  const proximityEdgesAdded = [];
  const proximityEdgesRemoved = [];

  if (computed.fabricEnabled && autoConnect) {
    desiredAutoEdges = computeProximityAutoEdgesInFabric(computed.allNodes, {
      scopeKey: key,
      fabric: computed.fabric,
      brokenEdgeIds: brokenIds,
      maxEdgeGap: options.maxEdgeGap,
      maxCenterDistance: options.maxCenterDistance,
      maxTargetsPerNote: options.maxTargetsPerNote,
      maxTargetsPerCapability: options.maxTargetsPerCapability,
    });

    const currentAutoById = new Map(currentAutoEdges.map((e) => [e.id, e]));
    const desiredAutoById = new Map(desiredAutoEdges.map((e) => [e.id, e]));

    for (const d of desiredAutoEdges) {
      if (!currentAutoById.has(d.id)) proximityEdgesAdded.push(d);
    }
    for (const c of currentAutoEdges) {
      if (!desiredAutoById.has(c.id)) proximityEdgesRemoved.push(c);
    }

    if (persist && (proximityEdgesAdded.length > 0 || proximityEdgesRemoved.length > 0)) {
      const otherScopeEdges = (storeState.customEdges || []).filter((e) => e.scopeKey !== key);
      storeState.customEdges = [...otherScopeEdges, ...voluntaryEdges, ...desiredAutoEdges];
    }
  }

  let positionsUpdated = false;
  if (persist && computed.fabricEnabled && computed.positionsById) {
    if (!storeState.savedPositions) storeState.savedPositions = {};
    if (!storeState.savedPositions[key]) storeState.savedPositions[key] = {};
    for (const node of computed.allNodes) {
      if (!Array.isArray(node.domainTags) || node.domainTags.length === 0) continue;
      const pos = computed.positionsById[node.id];
      if (!pos) continue;
      const prev = storeState.savedPositions[key][node.id];
      if (!prev || prev.x !== pos.x || prev.y !== pos.y) {
        storeState.savedPositions[key][node.id] = { x: pos.x, y: pos.y };
        positionsUpdated = true;
      }
    }
  }

  if (persist && (proximityEdgesAdded.length > 0 || proximityEdgesRemoved.length > 0 || positionsUpdated)) {
    saveStoreToDisk();
  }

  const allActiveEdges = [...voluntaryEdges, ...desiredAutoEdges];
  const nodeById = new Map(computed.allNodes.map((n) => [n.id, n]));
  const bindingsByNodeId = {};

  for (const node of computed.allNodes) {
    const boundCapabilities = [];
    const boundMemories = [];
    const boundRuleSets = [];
    const voluntaryConnections = [];
    const seenCap = new Set();
    const seenMem = new Set();
    const seenRule = new Set();

    for (const edge of allActiveEdges) {
      const isAuto = edge.id.startsWith('auto-prox:') || edge.id.startsWith('auto-prox-cap:');
      const otherId = edge.source === node.id ? edge.target : edge.target === node.id ? edge.source : null;
      if (!otherId) continue;
      const other = nodeById.get(otherId);
      if (!other) continue;

      if (!isAuto) {
        voluntaryConnections.push({
          edgeId: edge.id,
          nodeId: other.id,
          kind: other.kind,
          title: other.title,
          domainTags: other.domainTags || [],
          label: edge.label || 'flow',
        });
      }

      if (other.kind === 'capability' && !seenCap.has(other.id)) {
        seenCap.add(other.id);
        boundCapabilities.push({
          nodeId: other.id,
          capabilityId: other.targetId || other.id,
          slug: other.targetSlug || other.id.replace(/^semantic-cap:/, ''),
          name: other.title,
          domainTags: other.domainTags || [],
          via: isAuto ? 'proximity' : 'voluntary',
          edgeId: edge.id,
        });
      } else if (other.kind === 'sticky_note') {
        const isRule = other.noteType === 'rule_set' || other.noteType === 'guardrail';
        if (isRule && !seenRule.has(other.id)) {
          seenRule.add(other.id);
          boundRuleSets.push({
            id: other.id,
            noteType: other.noteType,
            title: other.title,
            rules: Array.isArray(other.rules) ? other.rules : [],
            text: String(other.text || '').slice(0, 280),
            domainTags: other.domainTags || [],
            via: isAuto ? 'proximity' : 'voluntary',
            edgeId: edge.id,
          });
        } else if (!isRule && !seenMem.has(other.id)) {
          seenMem.add(other.id);
          boundMemories.push({
            id: other.id,
            noteType: other.noteType || 'context',
            title: other.title,
            snippet: String(other.text || '').slice(0, 280),
            domainTags: other.domainTags || [],
            via: isAuto ? 'proximity' : 'voluntary',
            edgeId: edge.id,
          });
        }
      }
    }

    const fabricNodeState = computed.fabric?.nodeStatesById?.[node.id] || null;
    bindingsByNodeId[node.id] = {
      nodeId: node.id,
      kind: node.kind,
      title: node.title,
      domainTags: node.domainTags || [],
      semanticPosition: computed.positionsById?.[node.id] || { x: node.x, y: node.y },
      boundCapabilities,
      boundMemories,
      boundRuleSets,
      voluntaryConnections,
      emergentTags: (fabricNodeState?.emergentTags || []).slice(0, 6),
      distortionMagnitude: fabricNodeState?.distortionMagnitude ?? 0,
    };
  }

  return {
    scopeKey: key,
    fabricEnabled: computed.fabricEnabled,
    autoConnectProximity: autoConnect,
    fabric: computed.fabric,
    positionsById: computed.positionsById,
    semanticCentersById: computed.semanticCentersById,
    tagPositions2D: computed.tagPositions2D,
    ambientCapabilities: computed.ambientCapabilities,
    proximityEdgesAdded,
    proximityEdgesRemoved,
    activeProximityEdges: desiredAutoEdges,
    voluntaryEdges,
    brokenProximityEdges: brokenList,
    bindingsByNodeId,
    parentContextTags: computed.parentContextTags || [],
    inheritedFromParentGoal: computed.inheritedFromParentGoal || null,
  };
}

export function getWorkingBrainActiveContext(options = {}) {
  const wb = ensureWorkingBrainRecord(options.workingBrainId || null);
  const reconciled = reconcileScopeSemanticSpace(wb.scopeKey, {
    persist: options.persist === true,
    capabilities: options.capabilities,
  });

  const activeVisions = [];
  const activeMemories = [];
  const activeRuleSets = [];
  const seenMemoryIds = new Set();
  const seenRuleIds = new Set();

  const wbNodes = (storeState.customDomainNodes || []).filter((n) => n.scopeKey === wb.scopeKey);
  for (const cn of wbNodes) {
    if (cn.domainKind !== 'vision' && cn.domainKind !== 'goal') continue;
    const binding = reconciled.bindingsByNodeId?.[cn.id];
    activeVisions.push({
      id: cn.id,
      kind: cn.domainKind,
      title: cn.title,
      status: cn.status || 'active',
      domainTags: cn.domainTags || [],
      semanticPosition: binding?.semanticPosition || { x: cn.x, y: cn.y },
      boundCapabilities: (binding?.boundCapabilities || []).map((c) => ({
        slug: c.slug,
        name: c.name,
        via: c.via,
      })),
      boundMemories: (binding?.boundMemories || []).map((m) => ({
        id: m.id,
        title: m.title,
        snippet: m.snippet,
        via: m.via,
      })),
      boundRuleSets: (binding?.boundRuleSets || []).map((r) => ({
        id: r.id,
        title: r.title,
        rules: r.rules,
        via: r.via,
      })),
      voluntaryConnections: (binding?.voluntaryConnections || []).map((v) => ({
        nodeId: v.nodeId,
        kind: v.kind,
        title: v.title,
      })),
      emergentTags: (binding?.emergentTags || []).slice(0, 5),
      goals: (() => {
        if (cn.domainKind !== 'vision') return [];
        const vScope = `visions:vision:${cn.id}`;
        const vGoals = (storeState.customDomainNodes || []).filter(
          (g) => g.scopeKey === vScope && g.domainKind === 'goal',
        );
        if (vGoals.length === 0) return [];
        const vReconciled = reconcileScopeSemanticSpace(vScope, {
          persist: false,
          capabilities: options.capabilities,
        });
        return vGoals.slice(0, 12).map((g) => {
          const gb = vReconciled.bindingsByNodeId?.[g.id];
          return {
            id: g.id,
            title: g.title,
            domainTags: g.domainTags || [],
            boundCapabilities: (gb?.boundCapabilities || []).map((c) => ({
              slug: c.slug,
              name: c.name,
              via: c.via,
            })),
            boundMemories: (gb?.boundMemories || []).map((m) => ({
              id: m.id,
              title: m.title,
              via: m.via,
            })),
          };
        });
      })(),
    });
  }

  const collectNotesFromScope = (scopeKey, sourceBrainName) => {
    const notes = (storeState.stickyNotes || []).filter(
      (n) => n.scopeKey === scopeKey && !n.archived && !n.supersededBy,
    );
    for (const note of notes) {
      const isRule = note.noteType === 'rule_set' || note.noteType === 'guardrail';
      if (isRule) {
        if (seenRuleIds.has(note.id)) continue;
        seenRuleIds.add(note.id);
        activeRuleSets.push({
          id: note.id,
          noteType: note.noteType,
          title: note.name || (note.noteType === 'guardrail' ? 'Guardrail' : 'Rule Set'),
          rules: Array.isArray(note.rules) ? note.rules.slice(0, 12) : [],
          domainTags: note.domainTags || [],
          sourceBrain: note.mountedFromBrainName || sourceBrainName,
          ...(note.mountedFromBrainId ? { mountedFromBrainId: note.mountedFromBrainId } : {}),
        });
      } else {
        if (seenMemoryIds.has(note.id)) continue;
        seenMemoryIds.add(note.id);
        activeMemories.push({
          id: note.id,
          noteType: note.noteType || 'context',
          title: note.name || note.text?.slice(0, 48) || note.id,
          snippet: String(note.text || '').slice(0, 240),
          domainTags: note.domainTags || [],
          sourceBrain: note.mountedFromBrainName || sourceBrainName,
          ...(note.mountedFromBrainId ? { mountedFromBrainId: note.mountedFromBrainId } : {}),
        });
      }
    }
  };

  // Working Brain keeps its own context space (memories & rule sets created in wb.scopeKey);
  // mounted Long-Term Brains shape its 64D semantic distortion and are surfaced separately as preset influences.
  collectNotesFromScope(wb.scopeKey, wb.name || 'Working Brain');

  const mountedPresetInfluences = (wb.mounts || []).map((mount) => {
    const targetBrain = getBrain(mount.brainId);
    const guardrailRuleSets = targetBrain?.scopeKey
      ? (storeState.stickyNotes || [])
          .filter(
            (n) =>
              n.scopeKey === targetBrain.scopeKey &&
              !n.archived &&
              !n.supersededBy &&
              (n.noteType === 'rule_set' || n.noteType === 'guardrail'),
          )
          .slice(0, 6)
          .map((n) => ({
            id: n.id,
            noteType: n.noteType,
            title: n.name || (n.noteType === 'guardrail' ? 'Guardrail' : 'Rule Set'),
            rules: Array.isArray(n.rules) ? n.rules.slice(0, 8) : [],
            domainTags: n.domainTags || [],
          }))
      : [];
    return {
      brainId: mount.brainId,
      name: targetBrain?.name || mount.name || mount.brainId,
      op: mount.op,
      weight: mount.weight,
      source: mount.source || 'manual',
      ...(Number.isFinite(mount.resonanceScore) ? { resonanceScore: mount.resonanceScore } : {}),
      isGuardrail: Boolean(targetBrain?.isGuardrail),
      tags: targetBrain?.tags || [],
      ...(guardrailRuleSets.length > 0 ? { guardrailRuleSets } : {}),
    };
  });

  const warpPairs = (reconciled.fabric?.warpPairs || []).slice(0, 12).map((wp) => ({
    tagA: wp.tagA,
    tagB: wp.tagB,
    strength: Number((wp.strength || 0).toFixed(3)),
    source: wp.source,
  }));

  return {
    id: wb.id,
    name: wb.name,
    scopeKey: wb.scopeKey,
    autoConnectProximity: reconciled.autoConnectProximity,
    activeVisions: activeVisions.slice(0, 16),
    activeMemories: activeMemories.slice(0, 16),
    activeRuleSets: activeRuleSets.slice(0, 12),
    mountedPresetInfluences,
    voluntaryWires: reconciled.voluntaryEdges.slice(0, 20).map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      label: e.label || 'flow',
    })),
    proximityEdgeCount: reconciled.activeProximityEdges.length,
    brokenProximityEdgeCount: reconciled.brokenProximityEdges.length,
    distortedTagRelations: warpPairs,
  };
}

function collectGraphSliceForScope(scopeKey) {
  const key = String(scopeKey || DEFAULT_BRAIN_SCOPE_KEY);
  const scopePos = storeState.savedPositions?.[key] || {};
  const nodeLayouts = {};
  for (const [nodeId, pos] of Object.entries(scopePos)) {
    if (!pos || typeof pos !== 'object') continue;
    const entry = { x: Number(pos.x) || 0, y: Number(pos.y) || 0 };
    if (storeState.nodeSeeds?.[nodeId]) entry.seed = storeState.nodeSeeds[nodeId];
    nodeLayouts[nodeId] = entry;
  }
  return {
    viewport: storeState.savedViewports?.[key] || null,
    nodeLayouts,
    customNodes: (storeState.customDomainNodes || []).filter((n) => n.scopeKey === key),
    stickyNotes: (storeState.stickyNotes || []).filter((n) => n.scopeKey === key && !n.archived),
    edges: (storeState.customEdges || []).filter((e) => e.scopeKey === key),
    attachedCapabilities: (storeState.attachedCapabilities || []).filter((c) => c.scopeKey === key),
    groupBoxes: (storeState.groupBoxes || []).filter((g) => g.scopeKey === key),
    branchingNodes: (storeState.branchingNodes || []).filter((b) => b.scopeKey === key),
  };
}

function clearScopeGraphData(scopeKey) {
  const key = String(scopeKey || '');
  if (!key || key === DEFAULT_BRAIN_SCOPE_KEY) return;
  storeState.stickyNotes = (storeState.stickyNotes || []).filter((n) => n.scopeKey !== key);
  storeState.groupBoxes = (storeState.groupBoxes || []).filter((g) => g.scopeKey !== key);
  storeState.branchingNodes = (storeState.branchingNodes || []).filter((b) => b.scopeKey !== key);
  storeState.customDomainNodes = (storeState.customDomainNodes || []).filter((n) => n.scopeKey !== key);
  storeState.attachedCapabilities = (storeState.attachedCapabilities || []).filter((c) => c.scopeKey !== key);
  storeState.customEdges = (storeState.customEdges || []).filter((e) => e.scopeKey !== key);
  if (storeState.savedPositions?.[key]) delete storeState.savedPositions[key];
  if (storeState.savedViewports?.[key]) delete storeState.savedViewports[key];
}

function hydrateScopeGraphData(targetScopeKey, graphSlice = {}, options = {}) {
  const key = String(targetScopeKey || '');
  if (!key) return;
  const stripMountProvenance = options.stripMountProvenance === true;
  clearScopeGraphData(key);
  if (graphSlice.viewport) {
    if (!storeState.savedViewports) storeState.savedViewports = {};
    storeState.savedViewports[key] = { ...graphSlice.viewport };
  }
  if (graphSlice.nodeLayouts && typeof graphSlice.nodeLayouts === 'object') {
    if (!storeState.savedPositions) storeState.savedPositions = {};
    storeState.savedPositions[key] = {};
    for (const [nodeId, layout] of Object.entries(graphSlice.nodeLayouts)) {
      if (!layout || typeof layout !== 'object') continue;
      storeState.savedPositions[key][nodeId] = { x: Number(layout.x) || 0, y: Number(layout.y) || 0 };
      if (Number.isFinite(Number(layout.seed))) {
        if (!storeState.nodeSeeds) storeState.nodeSeeds = {};
        storeState.nodeSeeds[nodeId] = Number(layout.seed);
      }
    }
  }
  const cloneScoped = (arr) =>
    (Array.isArray(arr) ? arr : []).map((item) => {
      const next = { ...item, scopeKey: key };
      if (stripMountProvenance) {
        delete next.mountedFromBrainId;
        delete next.mountedFromBrainName;
        delete next.mountedFromNodeId;
      }
      return next;
    });
  if (Array.isArray(graphSlice.customNodes) && graphSlice.customNodes.length > 0) {
    storeState.customDomainNodes = [...(storeState.customDomainNodes || []), ...cloneScoped(graphSlice.customNodes)];
  }
  if (Array.isArray(graphSlice.stickyNotes) && graphSlice.stickyNotes.length > 0) {
    storeState.stickyNotes = [...(storeState.stickyNotes || []), ...cloneScoped(graphSlice.stickyNotes)];
  }
  if (Array.isArray(graphSlice.edges) && graphSlice.edges.length > 0) {
    storeState.customEdges = [...(storeState.customEdges || []), ...cloneScoped(graphSlice.edges)];
  }
  if (Array.isArray(graphSlice.attachedCapabilities) && graphSlice.attachedCapabilities.length > 0) {
    storeState.attachedCapabilities = [...(storeState.attachedCapabilities || []), ...cloneScoped(graphSlice.attachedCapabilities)];
  }
  if (Array.isArray(graphSlice.groupBoxes) && graphSlice.groupBoxes.length > 0) {
    storeState.groupBoxes = [...(storeState.groupBoxes || []), ...cloneScoped(graphSlice.groupBoxes)];
  }
  if (Array.isArray(graphSlice.branchingNodes) && graphSlice.branchingNodes.length > 0) {
    storeState.branchingNodes = [...(storeState.branchingNodes || []), ...cloneScoped(graphSlice.branchingNodes)];
  }
}

/**
 * Materializes a mounted Long-Term Brain's reusable Visions, Goals, Tasks, Sticky Notes,
 * voluntary node flows (edges), capabilities, group boxes, and flow-control nodes into
 * the Working Brain so they are immediately live in both the UI canvas and MCP context.
 */
function materializeMountedBrainIntoWorking(wbScopeKey, sourceBrain) {
  if (!wbScopeKey || !sourceBrain?.id || !sourceBrain?.scopeKey) return;
  if (sourceBrain.scopeKey === wbScopeKey) return;
  const bId = sourceBrain.id;
  const bName = sourceBrain.name || bId;
  const prefix = `mnt:${bId}:`;

  // Idempotent: skip if this Long-Term Brain's items are already materialized in wbScopeKey
  const alreadyPresent =
    (storeState.customDomainNodes || []).some((n) => n.scopeKey === wbScopeKey && n.mountedFromBrainId === bId) ||
    (storeState.stickyNotes || []).some((n) => n.scopeKey === wbScopeKey && n.mountedFromBrainId === bId) ||
    (storeState.customEdges || []).some((e) => e.scopeKey === wbScopeKey && e.mountedFromBrainId === bId) ||
    (storeState.attachedCapabilities || []).some((c) => c.scopeKey === wbScopeKey && c.mountedFromBrainId === bId) ||
    (storeState.branchingNodes || []).some((b) => b.scopeKey === wbScopeKey && b.mountedFromBrainId === bId);
  if (alreadyPresent) return;

  const cloneScopeItems = (srcScope, dstScope) => {
    const idMap = new Map();
    const mapId = (origId) => {
      if (!origId) return origId;
      if (idMap.has(origId)) return idMap.get(origId);
      const mapped = `${prefix}${origId}`;
      idMap.set(origId, mapped);
      return mapped;
    };

    const srcCustom = (storeState.customDomainNodes || []).filter((n) => n.scopeKey === srcScope);
    const srcStickies = (storeState.stickyNotes || []).filter((n) => n.scopeKey === srcScope && !n.archived && !n.supersededBy);
    const srcCaps = (storeState.attachedCapabilities || []).filter((c) => c.scopeKey === srcScope);
    const srcGroups = (storeState.groupBoxes || []).filter((g) => g.scopeKey === srcScope);
    const srcBranches = (storeState.branchingNodes || []).filter((b) => b.scopeKey === srcScope);
    const srcEdges = (storeState.customEdges || []).filter(
      (e) => e.scopeKey === srcScope && !String(e.id || '').startsWith('auto-prox:') && !String(e.id || '').startsWith('auto-prox-cap:'),
    );

    const existingNodeIds = new Set((storeState.customDomainNodes || []).map((n) => n.id));
    const clonedVisions = [];
    const clonedGoals = [];

    for (const n of srcCustom) {
      const newId = mapId(n.id);
      if (existingNodeIds.has(newId)) continue;
      existingNodeIds.add(newId);
      storeState.customDomainNodes.push({
        ...n,
        id: newId,
        scopeKey: dstScope,
        mountedFromBrainId: bId,
        mountedFromBrainName: bName,
        mountedFromNodeId: n.id,
      });
      if (n.domainKind === 'vision') clonedVisions.push({ origId: n.id, newId });
      if (n.domainKind === 'goal') clonedGoals.push({ origId: n.id, newId });
    }

    const existingStickyIds = new Set((storeState.stickyNotes || []).map((n) => n.id));
    for (const n of srcStickies) {
      const newId = mapId(n.id);
      if (existingStickyIds.has(newId)) continue;
      existingStickyIds.add(newId);
      storeState.stickyNotes.push({
        ...n,
        id: newId,
        scopeKey: dstScope,
        mountedFromBrainId: bId,
        mountedFromBrainName: bName,
        mountedFromNodeId: n.id,
      });
    }

    const existingCapIds = new Set((storeState.attachedCapabilities || []).map((c) => c.id));
    for (const c of srcCaps) {
      const newId = mapId(c.id);
      if (existingCapIds.has(newId)) continue;
      existingCapIds.add(newId);
      storeState.attachedCapabilities.push({
        ...c,
        id: newId,
        scopeKey: dstScope,
        mountedFromBrainId: bId,
        mountedFromBrainName: bName,
        mountedFromNodeId: c.id,
      });
    }

    const existingGroupIds = new Set((storeState.groupBoxes || []).map((g) => g.id));
    for (const g of srcGroups) {
      const newId = mapId(g.id);
      if (existingGroupIds.has(newId)) continue;
      existingGroupIds.add(newId);
      storeState.groupBoxes.push({
        ...g,
        id: newId,
        scopeKey: dstScope,
        mountedFromBrainId: bId,
        mountedFromBrainName: bName,
        mountedFromNodeId: g.id,
      });
    }

    const existingBranchIds = new Set((storeState.branchingNodes || []).map((b) => b.id));
    for (const b of srcBranches) {
      const newId = mapId(b.id);
      if (existingBranchIds.has(newId)) continue;
      existingBranchIds.add(newId);
      storeState.branchingNodes.push({
        ...b,
        id: newId,
        scopeKey: dstScope,
        mountedFromBrainId: bId,
        mountedFromBrainName: bName,
        mountedFromNodeId: b.id,
      });
    }

    const existingEdgeIds = new Set((storeState.customEdges || []).map((e) => e.id));
    for (const e of srcEdges) {
      const newId = `${prefix}${e.id}`;
      if (existingEdgeIds.has(newId)) continue;
      existingEdgeIds.add(newId);
      storeState.customEdges.push({
        ...e,
        id: newId,
        scopeKey: dstScope,
        source: idMap.get(e.source) || e.source,
        target: idMap.get(e.target) || e.target,
        mountedFromBrainId: bId,
        mountedFromBrainName: bName,
        mountedFromNodeId: e.id,
      });
    }

    // Recursively bring in Goals inside mounted Visions and Tasks inside mounted Goals
    for (const v of clonedVisions) {
      cloneScopeItems(`visions:vision:${v.origId}`, `visions:vision:${v.newId}`);
    }
    for (const g of clonedGoals) {
      cloneScopeItems(`visions:goal:${g.origId}`, `visions:goal:${g.newId}`);
    }
  };

  cloneScopeItems(sourceBrain.scopeKey, wbScopeKey);
}

/**
 * Cleanly removes items materialized from a specific Long-Term Brain when unmounted,
 * switched to subtract, or evicted by attention decay, without touching native Working Brain work.
 */
function removeMountedBrainItemsFromWorking(wbScopeKey, sourceBrainId) {
  if (!wbScopeKey || !sourceBrainId) return;
  const bId = String(sourceBrainId);
  const removedNodeIds = new Set();

  const isTargetMounted = (item) => item && item.mountedFromBrainId === bId;
  for (const n of storeState.customDomainNodes || []) {
    if (isTargetMounted(n)) removedNodeIds.add(n.id);
  }
  for (const n of storeState.stickyNotes || []) {
    if (isTargetMounted(n)) removedNodeIds.add(n.id);
  }
  for (const c of storeState.attachedCapabilities || []) {
    if (isTargetMounted(c)) removedNodeIds.add(c.id);
  }
  for (const b of storeState.branchingNodes || []) {
    if (isTargetMounted(b)) removedNodeIds.add(b.id);
  }

  if (removedNodeIds.size === 0 && !(storeState.customEdges || []).some(isTargetMounted)) return;

  storeState.customDomainNodes = (storeState.customDomainNodes || []).filter((n) => !isTargetMounted(n));
  storeState.stickyNotes = (storeState.stickyNotes || []).filter((n) => !isTargetMounted(n));
  storeState.attachedCapabilities = (storeState.attachedCapabilities || []).filter((c) => !isTargetMounted(c));
  storeState.groupBoxes = (storeState.groupBoxes || []).filter((g) => !isTargetMounted(g));
  storeState.branchingNodes = (storeState.branchingNodes || []).filter((b) => !isTargetMounted(b));
  storeState.customEdges = (storeState.customEdges || []).filter(
    (e) => !isTargetMounted(e) && !removedNodeIds.has(e.source) && !removedNodeIds.has(e.target),
  );
}

export const MAX_WORKING_BRAIN_MOUNTS = 25;
const MAX_VIEWPORT_HISTORY = 40;
const DEFAULT_VIEWPORT_MAX_NEIGHBORS = 6;
const MAX_VIEWPORT_NEIGHBORS = 10;

function normalizeViewportEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const focusId = typeof entry.focusId === 'string' ? entry.focusId.trim() : '';
  if (!focusId) return null;
  return {
    focusId,
    focusKind: typeof entry.focusKind === 'string' ? entry.focusKind : 'node',
    focusScopeKey: typeof entry.focusScopeKey === 'string' ? entry.focusScopeKey : null,
    focusBrainId: typeof entry.focusBrainId === 'string' ? entry.focusBrainId : null,
    title: typeof entry.title === 'string' ? entry.title.slice(0, 120) : focusId,
    visitedAt: typeof entry.visitedAt === 'string' ? entry.visitedAt : new Date().toISOString(),
  };
}

function normalizeViewportState(vp) {
  const raw = vp && typeof vp === 'object' ? vp : {};
  const history = Array.isArray(raw.history)
    ? raw.history.map(normalizeViewportEntry).filter(Boolean).slice(-MAX_VIEWPORT_HISTORY)
    : [];
  let historyIndex = Number.isInteger(raw.historyIndex) ? raw.historyIndex : history.length - 1;
  if (history.length === 0) historyIndex = -1;
  else historyIndex = Math.max(0, Math.min(history.length - 1, historyIndex));
  const maxNeighbors = Math.max(
    1,
    Math.min(MAX_VIEWPORT_NEIGHBORS, Number.isFinite(Number(raw.maxNeighbors)) ? Number(raw.maxNeighbors) : DEFAULT_VIEWPORT_MAX_NEIGHBORS),
  );
  return {
    focusId: typeof raw.focusId === 'string' && raw.focusId.trim() ? raw.focusId.trim() : null,
    focusKind: typeof raw.focusKind === 'string' && raw.focusKind.trim() ? raw.focusKind.trim() : null,
    focusScopeKey: typeof raw.focusScopeKey === 'string' && raw.focusScopeKey.trim() ? raw.focusScopeKey.trim() : null,
    focusBrainId: typeof raw.focusBrainId === 'string' && raw.focusBrainId.trim() ? raw.focusBrainId.trim() : null,
    radius: raw.radius === 2 ? 2 : 1,
    maxNeighbors,
    history,
    historyIndex,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

function createFreshWorkingBrainRecord(overrides = {}) {
  const now = new Date().toISOString();
  const id = overrides.id || randomShortId('working');
  return {
    id,
    name: typeof overrides.name === 'string' && overrides.name.trim() ? overrides.name.trim().slice(0, 120) : 'Working Brain',
    description: typeof overrides.description === 'string'
      ? overrides.description.trim().slice(0, 512)
      : 'Active temporary workspace shaped by lazy-mounted Long-Term Brain presets and a focal exploration viewport.',
    kind: 'working',
    scopeKey: `${WORKING_BRAIN_SCOPE_PREFIX}${id}`,
    color: typeof overrides.color === 'string' && overrides.color.trim() ? overrides.color.trim().slice(0, 32) : '#38BDF8',
    tags: Array.isArray(overrides.tags) ? overrides.tags : [],
    isDefault: false,
    autoMountMode:
      overrides.autoMountMode === 'off' || overrides.autoMountMode === 'suggest'
        ? overrides.autoMountMode
        : 'auto',
    mounts: Array.isArray(overrides.mounts) ? overrides.mounts.map(normalizeBrainMount).filter(Boolean) : [],
    masks: Array.isArray(overrides.masks) ? overrides.masks.map(normalizeBrainMask).filter(Boolean) : [],
    viewport: normalizeViewportState(overrides.viewport),
    createdAt: overrides.createdAt || now,
    updatedAt: now,
  };
}

function normalizeWorkingBrainRecord(wb) {
  if (!wb || typeof wb !== 'object') return null;
  if (!Array.isArray(wb.mounts)) wb.mounts = [];
  if (!Array.isArray(wb.masks)) wb.masks = [];
  if (!['off', 'suggest', 'auto'].includes(wb.autoMountMode)) wb.autoMountMode = 'auto';
  if (typeof wb.name !== 'string' || !wb.name.trim()) wb.name = 'Working Brain';
  if (typeof wb.description !== 'string') wb.description = '';
  wb.viewport = normalizeViewportState(wb.viewport);
  wb.kind = 'working';
  return wb;
}

function syncActiveWorkingBrain(wb) {
  storeState.activeWorkingBrainId = wb.id;
  storeState.workingBrain = wb;
  return wb;
}

function ensureWorkingBrainRecord(workingBrainId = null) {
  if (!Array.isArray(storeState.workingBrains)) {
    storeState.workingBrains = [];
  }
  if (storeState.workingBrains.length === 0 && storeState.workingBrain && typeof storeState.workingBrain === 'object' && storeState.workingBrain.id) {
    storeState.workingBrains.push(normalizeWorkingBrainRecord(storeState.workingBrain));
  }
  if (storeState.workingBrains.length === 0) {
    const fresh = createFreshWorkingBrainRecord();
    storeState.workingBrains.push(fresh);
    syncActiveWorkingBrain(fresh);
  }
  for (const rec of storeState.workingBrains) {
    normalizeWorkingBrainRecord(rec);
  }

  const cleanTarget = typeof workingBrainId === 'string' ? workingBrainId.trim() : '';
  if (cleanTarget && !['working', 'working_brain', 'working-brain'].includes(cleanTarget)) {
    const targetLower = cleanTarget.toLowerCase();
    const matched = storeState.workingBrains.find((w) => w.id === cleanTarget || w.scopeKey === cleanTarget)
      || storeState.workingBrains.find((w) => String(w.name || '').trim().toLowerCase() === targetLower);
    if (!matched) {
      throw new Error(`Working Brain not found: ${cleanTarget}`);
    }
    return matched;
  }

  let active = storeState.workingBrains.find((w) => w.id === storeState.activeWorkingBrainId)
    || (storeState.workingBrain?.id ? storeState.workingBrains.find((w) => w.id === storeState.workingBrain.id) : null)
    || storeState.workingBrains[0];
  syncActiveWorkingBrain(active);
  return active;
}

export function listWorkingBrains() {
  const active = ensureWorkingBrainRecord();
  return (storeState.workingBrains || []).map((wb) => ({
    ...buildBrainSummary(wb),
    kind: 'working',
    isActive: wb.id === active.id,
    autoMountMode: wb.autoMountMode || 'auto',
    mounts: wb.mounts || [],
    masks: wb.masks || [],
    lastUsedAt: wb.lastUsedAt || null,
    lastUsedPurpose: wb.lastUsedPurpose || null,
    usageHistoryCount: Array.isArray(wb.usageHistory) ? wb.usageHistory.length : 0,
  }));
}

export function recordWorkingBrainUsage(workingBrainId = null, usage = {}) {
  const wb = ensureWorkingBrainRecord(workingBrainId || null);
  const usedAt = typeof usage.usedAt === 'string' && usage.usedAt ? usage.usedAt : new Date().toISOString();
  const nowMs = Number.isFinite(Date.parse(usedAt)) ? Date.parse(usedAt) : Date.now();
  const cutoffMs = nowMs - EPISODIC_RETENTION_MS;
  const purpose = String(usage.purpose || usage.mode || 'context_retrieval').trim().slice(0, 240);
  const entry = {
    usedAt,
    purpose,
    mode: typeof usage.mode === 'string' ? usage.mode.slice(0, 40) : 'query',
    actionId: typeof usage.actionId === 'string' && usage.actionId ? usage.actionId.slice(0, 160) : null,
    semanticTags: Array.isArray(usage.semanticTags) ? usage.semanticTags.slice(0, 16) : [],
    cacheHit: Boolean(usage.cacheHit),
  };
  const prev = Array.isArray(wb.usageHistory) ? wb.usageHistory : [];
  const pruned = prev.filter((item) => {
    const ts = Date.parse(item?.usedAt || '');
    return Number.isFinite(ts) && ts >= cutoffMs;
  });
  wb.usageHistory = [entry, ...pruned].slice(0, 50);
  wb.lastUsedAt = usedAt;
  wb.lastUsedPurpose = purpose;
  if (usage.persist !== false) saveStoreToDisk();
  return {
    workingBrainId: wb.id,
    lastUsedAt: wb.lastUsedAt,
    lastUsedPurpose: wb.lastUsedPurpose,
    usageHistory: wb.usageHistory,
  };
}

export function createWorkingBrain(input = {}) {
  ensureWorkingBrainRecord();
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 120) : '';
  if (!name) {
    throw new Error('Working Brain name is required.');
  }
  if ((storeState.workingBrains || []).some((w) => String(w.name || '').trim().toLowerCase() === name.toLowerCase())) {
    throw new Error(`A Working Brain named "${name}" already exists.`);
  }
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 512) : '';
  const created = createFreshWorkingBrainRecord({
    name,
    description,
    color: input.color,
    tags: input.tags,
    autoMountMode: input.autoMountMode ?? input.auto_mount_mode,
  });
  storeState.workingBrains.push(created);
  if (input.select !== false) {
    syncActiveWorkingBrain(created);
  }
  saveStoreToDisk();
  return {
    created: true,
    workingBrain: getWorkingBrain(created.id),
    workingBrains: listWorkingBrains(),
    activeWorkingBrainId: storeState.activeWorkingBrainId,
  };
}

export function updateWorkingBrain(idOrName, updates = {}) {
  const wb = ensureWorkingBrainRecord(idOrName);
  if (typeof updates.name === 'string') {
    const nextName = updates.name.trim().slice(0, 120);
    if (!nextName) throw new Error('Working Brain name cannot be empty.');
    const duplicate = (storeState.workingBrains || []).find(
      (w) => w.id !== wb.id && String(w.name || '').trim().toLowerCase() === nextName.toLowerCase(),
    );
    if (duplicate) throw new Error(`A Working Brain named "${nextName}" already exists.`);
    wb.name = nextName;
  }
  if (typeof updates.description === 'string') {
    wb.description = updates.description.trim().slice(0, 512);
  }
  if (typeof updates.color === 'string' && updates.color.trim()) {
    wb.color = updates.color.trim().slice(0, 32);
  }
  if (Array.isArray(updates.tags)) {
    wb.tags = updates.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 16);
  }
  const modeVal = updates.autoMountMode ?? updates.auto_mount_mode;
  if (modeVal && ['off', 'suggest', 'auto'].includes(modeVal)) {
    wb.autoMountMode = modeVal;
  }
  wb.updatedAt = new Date().toISOString();
  saveStoreToDisk();
  return {
    updated: true,
    workingBrain: getWorkingBrain(wb.id),
    workingBrains: listWorkingBrains(),
  };
}

export function selectWorkingBrain(idOrName) {
  const wb = ensureWorkingBrainRecord(idOrName);
  syncActiveWorkingBrain(wb);
  saveStoreToDisk();
  return {
    selected: true,
    workingBrain: getWorkingBrain(wb.id),
    viewport: getWorkingBrainViewport({ workingBrainId: wb.id, persist: false }),
    workingBrains: listWorkingBrains(),
  };
}

export function getBrainDefinition(idOrScopeKey) {
  const key = String(idOrScopeKey || '').trim();
  if (!key) return null;
  ensureVisualCacheRevision();
  if (_brainDefCache.has(key)) return _brainDefCache.get(key);

  const wbList = Array.isArray(storeState.workingBrains) ? storeState.workingBrains : [];
  const wb = key === 'working'
    ? ensureWorkingBrainRecord()
    : (wbList.find((w) => w.id === key || w.scopeKey === key)
      || (storeState.workingBrain && (storeState.workingBrain.id === key || storeState.workingBrain.scopeKey === key) ? storeState.workingBrain : null));
  if (wb) {
    const graphSlice = collectGraphSliceForScope(wb.scopeKey);
    const { fabric } = computeScopeFabricAndGhostWires(wb.scopeKey);
    const distortion = extractSparseDistortionDelta(fabric);
    return buildBrainDefinition({ ...wb, kind: 'working', distortion }, graphSlice, fabric);
  }

  const hist = pruneEpisodicHistory(storeState.workingBrainHistory || []);
  const archived = hist.find((h) => h.id === key || h.scopeKey === key);
  if (archived) {
    return buildBrainDefinition({ ...archived, kind: 'episodic' }, archived.graph || {}, null);
  }

  const longTerm = getBrain(key);
  if (!longTerm) return null;
  const scopeKey = longTerm.scopeKey || DEFAULT_BRAIN_SCOPE_KEY;
  const graphSlice = collectGraphSliceForScope(scopeKey);
  const { fabric } = computeScopeFabricAndGhostWires(scopeKey);
  const def = buildBrainDefinition({ ...longTerm, kind: 'long_term' }, graphSlice, fabric);
  if (_brainDefCache.size >= MAX_VISUAL_CACHE_ENTRIES) _brainDefCache.clear();
  _brainDefCache.set(key, def);
  return def;
}

export function getWorkingBrainSummary(workingBrainId = null) {
  const wb = ensureWorkingBrainRecord(workingBrainId);
  const summary = buildBrainSummary(wb);
  return {
    ...summary,
    kind: 'working',
    isActive: wb.id === storeState.activeWorkingBrainId,
    autoMountMode: wb.autoMountMode || 'auto',
    mounts: wb.mounts || [],
    masks: wb.masks || [],
  };
}

export function getWorkingBrain(workingBrainId = null) {
  const wb = ensureWorkingBrainRecord(workingBrainId);
  const def = getBrainDefinition(wb.id);
  const summary = buildBrainSummary(wb);
  return {
    ...summary,
    kind: 'working',
    isActive: wb.id === storeState.activeWorkingBrainId,
    autoMountMode: wb.autoMountMode || 'auto',
    mounts: wb.mounts || [],
    masks: wb.masks || [],
    lastUsedAt: wb.lastUsedAt || null,
    lastUsedPurpose: wb.lastUsedPurpose || null,
    usageHistory: Array.isArray(wb.usageHistory) ? wb.usageHistory : [],
    distortion: def?.distortion || extractSparseDistortionDelta(null),
    definition: def,
  };
}

export function mountBrainIntoWorking(input = {}) {
  const wb = ensureWorkingBrainRecord(input.workingBrainId || input.working_brain_id || null);
  const brainId = String(input.brainId || input.id || '').trim();
  if (!brainId) throw new Error('brainId is required to mount into Working Brain.');
  const target = getBrain(brainId);
  if (!target) throw new Error(`Long-term Brain not found: ${brainId}`);

  const mount = normalizeBrainMount({
    brainId: target.id,
    name: target.name,
    color: target.color,
    op: input.op === 'subtract' ? 'subtract' : 'add',
    weight: input.weight ?? 1.0,
    mountedAt: new Date().toISOString(),
  });

  const maxMounts = Math.max(1, Number.isFinite(Number(input.maxMounts)) ? Number(input.maxMounts) : MAX_WORKING_BRAIN_MOUNTS);
  const existingIdx = wb.mounts.findIndex((m) => m.brainId === target.id);
  if (existingIdx >= 0) {
    wb.mounts[existingIdx] = mount;
  } else {
    if (wb.mounts.length >= maxMounts) {
      throw new Error(`Working Brain mount limit reached (${maxMounts}). Unmount an unused brain or create a separate Working Brain workspace.`);
    }
    wb.mounts.push(mount);
  }
  // Lazy reference mounting: attach only the lightweight brain mount pointer so Worker
  // memory/CPU stay O(local viewport) instead of copying whole graphs into wb.scopeKey.
  // If any legacy materialized copies exist when switching to subtract, still clean them up.
  if (mount.op === 'subtract') {
    removeMountedBrainItemsFromWorking(wb.scopeKey, target.id);
  }
  wb.updatedAt = new Date().toISOString();
  saveStoreToDisk();
  return getWorkingBrain(wb.id);
}

export function unmountBrainFromWorking(brainId, workingBrainId = null) {
  const wb = ensureWorkingBrainRecord(workingBrainId);
  const cleanId = String(brainId || '').trim();
  const before = wb.mounts.length;
  wb.mounts = wb.mounts.filter((m) => m.brainId !== cleanId);
  removeMountedBrainItemsFromWorking(wb.scopeKey, cleanId);
  if (wb.mounts.length !== before) {
    wb.updatedAt = new Date().toISOString();
    saveStoreToDisk();
  }
  return getWorkingBrain(wb.id);
}

export function upsertWorkingBrainMask(input = {}) {
  const wb = ensureWorkingBrainRecord(input.workingBrainId || input.working_brain_id || null);
  const mask = normalizeBrainMask(input);
  if (!mask || mask.anchorTags.length === 0) {
    throw new Error('At least one anchor tag is required to define a semantic zone mask.');
  }
  const idx = wb.masks.findIndex((m) => m.id === mask.id);
  if (idx >= 0) {
    wb.masks[idx] = { ...wb.masks[idx], ...mask, createdAt: wb.masks[idx].createdAt || mask.createdAt, updatedAt: new Date().toISOString() };
  } else {
    wb.masks.push(mask);
  }
  wb.updatedAt = new Date().toISOString();
  saveStoreToDisk();
  return { mask: wb.masks.find((m) => m.id === mask.id), workingBrain: getWorkingBrain(wb.id) };
}

export function deleteWorkingBrainMask(maskId, workingBrainId = null) {
  const wb = ensureWorkingBrainRecord(workingBrainId);
  const cleanId = String(maskId || '').trim();
  const before = wb.masks.length;
  wb.masks = wb.masks.filter((m) => m.id !== cleanId);
  if (wb.masks.length === before) return null;
  wb.updatedAt = new Date().toISOString();
  saveStoreToDisk();
  return { deleted: true, id: cleanId, workingBrain: getWorkingBrain(wb.id) };
}

export function listWorkingBrainHistory() {
  const pruned = pruneEpisodicHistory(storeState.workingBrainHistory || []);
  if (pruned.length !== (storeState.workingBrainHistory || []).length) {
    storeState.workingBrainHistory = pruned;
    saveStoreToDisk();
  }
  return pruned.map((entry) => ({
    id: entry.id,
    name: entry.name,
    description: entry.description,
    kind: 'episodic',
    scopeKey: entry.scopeKey,
    color: entry.color,
    tags: entry.tags || [],
    mounts: entry.mounts || [],
    masks: entry.masks || [],
    pinnedTagCount: entry.distortion?.pinnedTagCount ?? 0,
    customVisionCount: (entry.graph?.customNodes || []).filter((n) => n.domainKind === 'vision').length,
    stickyNoteCount: (entry.graph?.stickyNotes || []).length,
    edgeCount: (entry.graph?.edges || []).length,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    archivedAt: entry.archivedAt,
    expiresAt: entry.expiresAt,
  }));
}

export function ejectWorkingBrain(options = {}) {
  const current = ensureWorkingBrainRecord(options.workingBrainId || options.working_brain_id || null);
  const def = getBrainDefinition(current.id);
  const nowMs = Date.now();
  const archivedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + EPISODIC_RETENTION_MS).toISOString();

  const hasContent =
    (current.mounts && current.mounts.length > 0) ||
    (current.masks && current.masks.length > 0) ||
    (def?.graph?.customNodes?.length || 0) > 0 ||
    (def?.graph?.stickyNotes?.length || 0) > 0 ||
    (def?.graph?.edges?.length || 0) > 0 ||
    (def?.distortion?.pinnedTagCount || 0) > 0;

  let archivedEntry = null;
  if (hasContent && options.skipArchive !== true) {
    archivedEntry = {
      ...def,
      kind: 'episodic',
      name: typeof options.archiveName === 'string' && options.archiveName.trim()
        ? options.archiveName.trim().slice(0, 120)
        : current.name,
      archivedAt,
      expiresAt,
    };
    storeState.workingBrainHistory = pruneEpisodicHistory([
      archivedEntry,
      ...(storeState.workingBrainHistory || []),
    ], nowMs, EPISODIC_RETENTION_DAYS);
  }

  clearScopeGraphData(current.scopeKey);
  const idxInList = (storeState.workingBrains || []).findIndex((w) => w.id === current.id);
  if (options.deleteWorkspace === true && (storeState.workingBrains || []).length > 1) {
    storeState.workingBrains = storeState.workingBrains.filter((w) => w.id !== current.id);
    if (storeState.activeWorkingBrainId === current.id) {
      syncActiveWorkingBrain(storeState.workingBrains[0]);
    }
  } else {
    const fresh = createFreshWorkingBrainRecord({
      name: options.nextName || 'Working Brain',
      description: options.nextDescription,
    });
    if (idxInList >= 0) {
      storeState.workingBrains[idxInList] = fresh;
    } else {
      storeState.workingBrains.push(fresh);
    }
    if (storeState.activeWorkingBrainId === current.id || !storeState.activeWorkingBrainId) {
      syncActiveWorkingBrain(fresh);
    }
  }
  saveStoreToDisk();

  return {
    ejected: true,
    archived: archivedEntry,
    workingBrain: getWorkingBrain(),
    workingBrains: listWorkingBrains(),
    history: listWorkingBrainHistory(),
  };
}

export function promoteWorkingBrainToLongTerm(input = {}) {
  const wb = ensureWorkingBrainRecord(input.workingBrainId || input.working_brain_id || null);
  const def = getBrainDefinition(wb.id);
  const name = typeof input.name === 'string' && input.name.trim()
    ? input.name.trim().slice(0, 120)
    : `${wb.name} Snapshot`;
  const description = typeof input.description === 'string' && input.description.trim()
    ? input.description.trim().slice(0, 512)
    : wb.description || 'Promoted from Working Brain.';
  const tags = Array.isArray(input.tags) && input.tags.length > 0
    ? input.tags
    : Array.from(new Set([...(wb.tags || []), ...(def?.distortion?.pinnedTags || [])])).slice(0, 16);

  const created = createBrain({
    name,
    description,
    color: input.color || wb.color || '#10B981',
    tags,
    isGuardrail: Boolean(input.isGuardrail ?? input.is_guardrail),
    triggerThreshold: input.triggerThreshold ?? input.trigger_threshold,
  });

  // Preserve the Working Brain's graph slice (including reused flows & new work) and broken-proximity feedback inside the newly saved Long-Term Brain preset
  if (def?.graph) {
    hydrateScopeGraphData(created.scopeKey, def.graph, { stripMountProvenance: true });
  }
  for (const b of listBrokenProximityEdges(wb.scopeKey)) {
    breakProximityEdge({
      scopeKey: created.scopeKey,
      source: b.source,
      target: b.target,
      kind: b.kind,
      reason: b.reason || `Saved from Working Brain ${wb.id}`,
    });
  }
  // Record provenance, mount lineage (with weights), and semantic zone masks on the saved Long-Term Brain preset
  const idx = (storeState.brains || []).findIndex((b) => b.id === created.id);
  if (idx >= 0) {
    storeState.brains[idx] = {
      ...storeState.brains[idx],
      promotedFromWorkingBrainId: wb.id,
      ...(Array.isArray(wb.mounts) && wb.mounts.length > 0 ? { mounts: wb.mounts.map((m) => ({ ...m })) } : {}),
      ...(Array.isArray(wb.masks) && wb.masks.length > 0 ? { masks: wb.masks.map((m) => ({ ...m })) } : {}),
      updatedAt: new Date().toISOString(),
    };
  }
  saveStoreToDisk();

  return {
    promoted: true,
    brain: getBrain(created.id),
    definition: getBrainDefinition(created.id),
    brains: listBrains(),
  };
}

export function restoreWorkingBrainFromHistory(historyId) {
  const cleanId = String(historyId || '').trim();
  const pruned = pruneEpisodicHistory(storeState.workingBrainHistory || []);
  const target = pruned.find((h) => h.id === cleanId);
  if (!target) return null;

  // Archive current working brain if it has content
  const current = ensureWorkingBrainRecord();
  const currentDef = getBrainDefinition(current.id);
  const currentHasContent =
    (current.mounts && current.mounts.length > 0) ||
    (currentDef?.graph?.customNodes?.length || 0) > 0 ||
    (currentDef?.graph?.stickyNotes?.length || 0) > 0 ||
    (currentDef?.graph?.edges?.length || 0) > 0;

  let nextHistory = pruned.filter((h) => h.id !== cleanId);
  if (currentHasContent) {
    const nowMs = Date.now();
    nextHistory = pruneEpisodicHistory([
      {
        ...currentDef,
        kind: 'episodic',
        archivedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + EPISODIC_RETENTION_MS).toISOString(),
      },
      ...nextHistory,
    ], nowMs, EPISODIC_RETENTION_DAYS);
  }

  clearScopeGraphData(current.scopeKey);
  const restored = createFreshWorkingBrainRecord({
    name: target.name || 'Working Brain',
    description: target.description || '',
    color: target.color || '#38BDF8',
    tags: target.tags || [],
    mounts: target.mounts || [],
    masks: target.masks || [],
  });
  const restoreIdx = (storeState.workingBrains || []).findIndex((w) => w.id === current.id);
  if (restoreIdx >= 0) {
    storeState.workingBrains[restoreIdx] = restored;
  } else {
    storeState.workingBrains.push(restored);
  }
  syncActiveWorkingBrain(restored);
  storeState.workingBrainHistory = nextHistory;
  if (target.graph) {
    hydrateScopeGraphData(restored.scopeKey, target.graph);
  }
  saveStoreToDisk();

  return {
    restored: true,
    workingBrain: getWorkingBrain(restored.id),
    workingBrains: listWorkingBrains(),
    history: listWorkingBrainHistory(),
  };
}

const ROUTER_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'have',
  'will', 'what', 'when', 'where', 'which', 'about', 'make', 'create', 'update',
  'delete', 'list', 'get', 'set', 'node', 'graph', 'brain', 'working', 'scope',
  'visual', 'atax', 'true', 'false', 'null', 'none', 'all', 'use', 'using',
]);

export function setWorkingBrainAutoMountMode(mode, workingBrainId = null) {
  const wb = ensureWorkingBrainRecord(workingBrainId);
  const normalized = mode === 'off' || mode === 'suggest' ? mode : 'auto';
  wb.autoMountMode = normalized;
  wb.updatedAt = new Date().toISOString();
  saveStoreToDisk();
  return getWorkingBrain(wb.id);
}

function extractSignalTagsForBrainRouter(signal = {}, wb = null) {
  const tags = [];
  const pushTag = (raw) => {
    const slug = normalizeSemanticSlug(String(raw || ''));
    if (slug && slug.length >= 2 && !ROUTER_STOP_WORDS.has(slug)) tags.push(slug);
  };
  const pushText = (text) => {
    if (typeof text !== 'string' || !text.trim()) return;
    const tokens = text
      .toLowerCase()
      .replace(/[^a-z0-9._:-]+/g, ' ')
      .split(/\s+/)
      .filter((tok) => tok.length >= 3 && !ROUTER_STOP_WORDS.has(tok) && !/^\d+$/.test(tok));
    for (const tok of tokens.slice(0, 32)) pushTag(tok);
  };

  if (Array.isArray(signal.tags)) {
    for (const t of signal.tags) pushTag(t);
  }
  if (typeof signal.text === 'string') {
    pushText(signal.text);
  }
  if (signal.args && typeof signal.args === 'object') {
    if (Array.isArray(signal.args.domain_tags)) {
      for (const t of signal.args.domain_tags) pushTag(t);
    }
    if (Array.isArray(signal.args.tags)) {
      for (const t of signal.args.tags) pushTag(t);
    }
    for (const field of ['title', 'description', 'text', 'name', 'query', 'prompt', 'focus_vision_id']) {
      if (typeof signal.args[field] === 'string' && field !== 'focus_vision_id') {
        pushText(signal.args[field]);
      }
    }
  }

  // Focus Vision trigger: pull tags from the focused Vision & its Goals
  const focusVisionId = String(signal.focusVisionId || signal.args?.focus_vision_id || '').trim();
  if (focusVisionId) {
    const vNode = (storeState.customDomainNodes || []).find((n) => n.id === focusVisionId);
    if (vNode) {
      if (Array.isArray(vNode.domainTags)) vNode.domainTags.forEach(pushTag);
      pushText(vNode.title);
    }
    const vScope = `visions:vision:${focusVisionId}`;
    for (const g of (storeState.customDomainNodes || []).filter((n) => n.scopeKey === vScope)) {
      if (Array.isArray(g.domainTags)) g.domainTags.forEach(pushTag);
    }
  }

  // Also include active Working Brain Visions/Goals unless caller explicitly requested isolated signal evaluation
  if (!signal.overrideSignalOnly && wb?.scopeKey) {
    for (const cn of (storeState.customDomainNodes || []).filter((n) => n.scopeKey === wb.scopeKey)) {
      if (Array.isArray(cn.domainTags)) cn.domainTags.forEach(pushTag);
    }
  }

  return Array.from(new Set(tags)).slice(0, 48);
}

/**
 * 64D Spatial Brain Router with Attention Decay, Guardrail Triggers, and Rule-Set Conflict Detection.
 */
export function routeWorkingBrainMounts(signal = {}, options = {}) {
  const wb = ensureWorkingBrainRecord(options.workingBrainId || signal.workingBrainId || null);
  const mode = options.mode || wb.autoMountMode || 'auto';
  const dryRun = options.dryRun === true || mode !== 'auto';
  const defaultThreshold = Number.isFinite(options.defaultThreshold) ? Number(options.defaultThreshold) : 0.48;
  const guardrailThreshold = Number.isFinite(options.guardrailThreshold) ? Number(options.guardrailThreshold) : 0.32;
  const evictionFloor = Number.isFinite(options.evictionFloor) ? Number(options.evictionFloor) : 0.22;
  const decayTurns = Math.max(1, Math.min(10, Number.isFinite(options.decayTurns) ? Number(options.decayTurns) : 3));
  const decayFactor = Number.isFinite(options.decayFactor) ? Number(options.decayFactor) : 0.65;
  const persist = options.persist !== false;

  const signalTags = extractSignalTagsForBrainRouter(signal, wb);
  const longTermBrains = listBrains();
  const now = new Date().toISOString();

  // Single-pass index of note domain tags by scopeKey (avoids O(B*N) scans and O(B) 64D fabric recomputations)
  const noteTagsByScope = new Map();
  for (const n of storeState.stickyNotes || []) {
    if (!n || n.archived || n.supersededBy || !Array.isArray(n.domainTags) || n.domainTags.length === 0) continue;
    let list = noteTagsByScope.get(n.scopeKey);
    if (!list) {
      list = [];
      noteTagsByScope.set(n.scopeKey, list);
    }
    if (list.length < 32) {
      for (const dt of n.domainTags) {
        if (list.length >= 32) break;
        list.push(dt);
      }
    }
  }

  const scoredBrains = [];
  for (const brain of longTermBrains) {
    const memoryTags = noteTagsByScope.get(brain.scopeKey) || [];
    const res = computeBrainResonance64(
      signalTags,
      {
        id: brain.id,
        name: brain.name,
        tags: brain.tags || [],
        topTags: brain.topTags || [],
        distortion: brain.distortion || null,
        memoryTags,
        isGuardrail: Boolean(brain.isGuardrail),
        triggerThreshold: brain.triggerThreshold,
        tagWeights: brain.tagWeights || {},
      },
      { defaultThreshold, guardrailThreshold },
    );
    scoredBrains.push({ ...res, brain });
  }
  scoredBrains.sort((a, b) => b.score - a.score || a.brainId.localeCompare(b.brainId));

  const autoMounted = [];
  const updatedWeights = [];
  const decayed = [];
  const unmounted = [];
  let changed = false;

  if (!dryRun && mode === 'auto' && signalTags.length > 0) {
    const scoreById = new Map(scoredBrains.map((s) => [s.brainId, s]));
    const nextMounts = [];

    // 1. Update or decay existing mounts (manual/pinned mounts are NEVER decayed or auto-unmounted)
    for (const existing of wb.mounts || []) {
      const m = normalizeBrainMount(existing);
      if (!m) continue;
      if (m.source !== 'auto') {
        nextMounts.push(m);
        continue;
      }
      const res = scoreById.get(m.brainId);
      const score = res ? res.score : 0;
      if (res && (res.meetsThreshold || score >= evictionFloor)) {
        const targetWeight = res.meetsThreshold
          ? res.recommendedWeight
          : Math.max(0.25, Math.min(m.weight, Number((score * 1.1).toFixed(2))));
        const updated = normalizeBrainMount({
          ...m,
          weight: targetWeight,
          source: 'auto',
          resonanceScore: score,
          missedTurns: 0,
          lastMatchedAt: now,
        });
        if (updated.weight !== m.weight || updated.missedTurns !== m.missedTurns) {
          updatedWeights.push({ brainId: m.brainId, name: m.name, weight: updated.weight, resonanceScore: score });
          changed = true;
        }
        nextMounts.push(updated);
      } else {
        const nextMissed = (Number(m.missedTurns) || 0) + 1;
        const nextWeight = Math.round(m.weight * decayFactor * 100) / 100;
        if (nextMissed >= decayTurns || nextWeight < 0.18) {
          unmounted.push({
            brainId: m.brainId,
            name: m.name,
            reason: nextMissed >= decayTurns ? 'attention_decay_turns' : 'weight_below_floor',
            missedTurns: nextMissed,
            finalScore: score,
          });
          changed = true;
        } else {
          const dec = normalizeBrainMount({
            ...m,
            weight: nextWeight,
            source: 'auto',
            resonanceScore: score,
            missedTurns: nextMissed,
          });
          decayed.push({ brainId: m.brainId, name: m.name, weight: dec.weight, missedTurns: nextMissed, score });
          nextMounts.push(dec);
          changed = true;
        }
      }
    }

    // 2. Lazy auto-mount newly resonant Brains (guardrails + normal Brains above threshold, within safety cap)
    const maxMounts = Math.max(1, Number.isFinite(Number(options.maxMounts)) ? Number(options.maxMounts) : MAX_WORKING_BRAIN_MOUNTS);
    const mountedSet = new Set(nextMounts.map((m) => m.brainId));
    for (const res of scoredBrains) {
      if (!res.meetsThreshold || mountedSet.has(res.brainId)) continue;
      if (nextMounts.length >= maxMounts) break;
      const newMount = normalizeBrainMount({
        brainId: res.brainId,
        name: res.name,
        color: res.brain?.color || '#E04819',
        op: 'add',
        weight: res.recommendedWeight,
        source: 'auto',
        resonanceScore: res.score,
        missedTurns: 0,
        lastMatchedAt: now,
        mountedAt: now,
      });
      if (newMount) {
        nextMounts.push(newMount);
        mountedSet.add(res.brainId);
        autoMounted.push({
          brainId: res.brainId,
          name: res.name,
          weight: newMount.weight,
          resonanceScore: res.score,
          isGuardrail: res.isGuardrail,
          matchedTags: res.matchedTags,
          emergentMatches: res.emergentMatches,
        });
        changed = true;
      }
    }

    if (changed) {
      // Lazy mounts: never copy Long-Term Brain items into wb.scopeKey.
      // Still clean up any legacy materialized items when a brain decays/unmounts.
      for (const um of unmounted) {
        removeMountedBrainItemsFromWorking(wb.scopeKey, um.brainId);
      }
      wb.mounts = nextMounts;
      wb.updatedAt = now;
      if (persist) saveStoreToDisk();
    }
  }

  // 3. Detect overlapping Rule-Set / Guardrail conflicts across currently mounted Brains
  const ruleConflicts = [];
  const activeAddMounts = (wb.mounts || []).filter((m) => m.op !== 'subtract');
  if (activeAddMounts.length >= 2) {
    const tagToRuleSources = new Map();
    for (const m of activeAddMounts) {
      const b = getBrain(m.brainId);
      if (!b?.scopeKey) continue;
      const ruleNotes = (storeState.stickyNotes || []).filter(
        (n) =>
          n.scopeKey === b.scopeKey &&
          !n.archived &&
          !n.supersededBy &&
          (n.noteType === 'rule_set' || n.noteType === 'guardrail'),
      );
      for (const rn of ruleNotes) {
        const rTags = Array.isArray(rn.domainTags) ? rn.domainTags : [];
        for (const rt of rTags) {
          const slug = normalizeSemanticSlug(String(rt || ''));
          if (!slug) continue;
          if (!tagToRuleSources.has(slug)) tagToRuleSources.set(slug, []);
          tagToRuleSources.get(slug).push({
            brainId: m.brainId,
            brainName: m.name || b.name,
            weight: Number(m.weight) || 1,
            resonanceScore: Number(m.resonanceScore) || 0,
            noteId: rn.id,
            noteTitle: rn.name || 'Rule Set',
            rules: Array.isArray(rn.rules) ? rn.rules.slice(0, 6) : [],
          });
        }
      }
    }
    for (const [tag, sources] of tagToRuleSources.entries()) {
      const distinctBrainIds = new Set(sources.map((s) => s.brainId));
      if (distinctBrainIds.size >= 2) {
        const sorted = [...sources].sort((a, b) => b.weight - a.weight || b.resonanceScore - a.resonanceScore);
        ruleConflicts.push({
          tag,
          winnerBrainId: sorted[0].brainId,
          winnerBrainName: sorted[0].brainName,
          contenders: sorted,
        });
      }
    }
  }

  return {
    mode,
    dryRun,
    signalTags,
    changed,
    autoMounted,
    updatedWeights,
    decayed,
    unmounted,
    ruleConflicts,
    scoredBrains: scoredBrains.slice(0, 12).map(({ brain, ...rest }) => rest),
    workingBrain: getWorkingBrain(wb.id),
  };
}

/**
 * Working Brain -> Long-Term Brain Consolidation ("Sleep" Step):
 * Previews (dryRun: true) or merges new memories, rule sets, voluntary wires,
 * broken proximity feedback, and tag distortions from the Working Brain into an
 * existing Long-Term Brain without overwriting existing knowledge.
 */
export function consolidateWorkingBrainToLongTerm(targetBrainId = '', options = {}) {
  const wb = ensureWorkingBrainRecord(options.workingBrainId || null);
  const dryRun = options.dryRun === true;

  const resolvedTargetId = String(targetBrainId || '').trim();
  if (!resolvedTargetId) {
    throw new Error(
      'An explicit targetBrainId is required to update an existing Long-Term Brain preset. To save this Working Brain as a new reusable Long-Term Brain preset, use promoteWorkingBrainToLongTerm instead.',
    );
  }
  const targetBrain = getBrain(resolvedTargetId);
  if (!targetBrain) throw new Error(`Target Long-Term Brain not found: ${resolvedTargetId}`);
  const targetScope = targetBrain.scopeKey || DEFAULT_BRAIN_SCOPE_KEY;

  const wbNotes = (storeState.stickyNotes || []).filter(
    (n) => n.scopeKey === wb.scopeKey && !n.archived && !n.supersededBy && n.mountedFromBrainId !== targetBrain.id,
  );
  const existingTargetNotes = (storeState.stickyNotes || []).filter(
    (n) => n.scopeKey === targetScope && !n.archived,
  );
  const existingNoteSigs = new Set(
    existingTargetNotes.map((n) => `${(n.name || '').trim().toLowerCase()}::${(n.text || '').trim().toLowerCase()}`),
  );
  const newNotes = wbNotes.filter(
    (n) => !existingNoteSigs.has(`${(n.name || '').trim().toLowerCase()}::${(n.text || '').trim().toLowerCase()}`),
  );

  const wbVoluntaryEdges = (storeState.customEdges || []).filter(
    (e) =>
      e.scopeKey === wb.scopeKey &&
      !e.id.startsWith('auto-prox:') &&
      !e.id.startsWith('auto-prox-cap:') &&
      e.mountedFromBrainId !== targetBrain.id,
  );
  const existingTargetEdges = (storeState.customEdges || []).filter((e) => e.scopeKey === targetScope);
  const existingEdgePairs = new Set(existingTargetEdges.map((e) => `${e.source}->${e.target}`));
  const newVoluntaryEdges = wbVoluntaryEdges.filter((e) => !existingEdgePairs.has(`${e.source}->${e.target}`));

  const wbBroken = listBrokenProximityEdges(wb.scopeKey);
  const existingTargetBroken = new Set(listBrokenProximityEdges(targetScope).map((b) => `${b.source}->${b.target}`));
  const newBrokenFeedback = wbBroken.filter((b) => !existingTargetBroken.has(`${b.source}->${b.target}`));

  const wbFabric = computeScopeFabricAndGhostWires(wb.scopeKey, [], { useSemanticLayout: true });
  const existingBrainTags = new Set((targetBrain.tags || []).map((t) => normalizeSemanticSlug(t)));
  const newTags = Array.from(
    new Set(
      Object.keys(wbFabric.fabric?.tagVectors64 || {})
        .map((t) => normalizeSemanticSlug(t))
        .filter((t) => t && !existingBrainTags.has(t)),
    ),
  );

  const diff = {
    newMemoriesCount: newNotes.length,
    newMemories: newNotes.map((n) => ({
      id: n.id,
      noteType: n.noteType || 'context',
      title: n.name || n.text?.slice(0, 48) || n.id,
      domainTags: n.domainTags || [],
    })),
    newVoluntaryWiresCount: newVoluntaryEdges.length,
    newVoluntaryWires: newVoluntaryEdges.map((e) => ({
      source: e.source,
      target: e.target,
      label: e.label || 'flow',
    })),
    newBrokenFeedbackCount: newBrokenFeedback.length,
    newTags,
    warpedTagPairsCount: (wbFabric.fabric?.warpedTagPairs || []).length,
  };

  if (dryRun) {
    return {
      consolidated: false,
      dryRun: true,
      workingBrainId: wb.id,
      targetBrainId: targetBrain.id,
      targetBrainName: targetBrain.name,
      diff,
    };
  }

  const now = new Date().toISOString();
  for (const n of newNotes) {
    const clonedId = `${n.id}-c-${Date.now().toString(36).slice(-4)}`;
    storeState.stickyNotes.push({
      ...n,
      id: clonedId,
      scopeKey: targetScope,
      consolidatedFromWorkingBrainId: wb.id,
      updatedAt: now,
    });
  }
  for (const e of newVoluntaryEdges) {
    const clonedEdgeId = `consolidated:${targetScope}:${e.source}->${e.target}`;
    if (!(storeState.customEdges || []).some((x) => x.id === clonedEdgeId)) {
      storeState.customEdges.push({
        ...e,
        id: clonedEdgeId,
        scopeKey: targetScope,
      });
    }
  }
  for (const b of newBrokenFeedback) {
    breakProximityEdge({
      scopeKey: targetScope,
      source: b.source,
      target: b.target,
      kind: b.kind,
      reason: `Consolidated negative feedback from Working Brain ${wb.id}`,
    });
  }
  if (newTags.length > 0) {
    updateBrain(targetBrain.id, {
      tags: Array.from(new Set([...(targetBrain.tags || []), ...newTags])).slice(0, 24),
    });
  }
  saveStoreToDisk();

  return {
    consolidated: true,
    dryRun: false,
    workingBrainId: wb.id,
    targetBrainId: targetBrain.id,
    targetBrainName: targetBrain.name,
    diff,
    updatedTargetBrain: getBrain(targetBrain.id),
  };
}

const ACTION_CORTEX_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'have',
  'will', 'what', 'when', 'where', 'which', 'about', 'make', 'create', 'update',
  'delete', 'list', 'get', 'set', 'node', 'graph', 'brain', 'working', 'scope',
  'visual', 'atax', 'true', 'false', 'null', 'none', 'all', 'use', 'using',
  'module', 'operation', 'input', 'output', 'status', 'result', 'value', 'data',
  'count', 'items', 'item', 'error', 'message', 'text', 'type', 'name', 'title',
  'id', 'ok', 'yes', 'no', 'default', 'state', 'info', 'details', 'check',
]);

function tokenizeActionCortexText(raw) {
  const tokens = new Set();
  const str = String(raw || '').toLowerCase();
  if (!str) return tokens;
  const parts = str.split(/[^a-z0-9]+/);
  for (let i = 0; i < parts.length; i += 1) {
    const tok = parts[i];
    if (tok.length >= 2 && tok.length <= 48 && !ACTION_CORTEX_STOP_WORDS.has(tok) && !/^\d+$/.test(tok)) {
      tokens.add(tok);
    }
  }
  return tokens;
}

function collectActionCortexSignalTokens({ toolName = '', args = null, result = null, extraTokens = null } = {}) {
  const parts = [];
  if (typeof toolName === 'string' && toolName.trim()) {
    parts.push(toolName.replace(/^atax_(?:module_|visual_|domain_space_|context_)?/i, '').replace(/[_-]+/g, ' '));
  }
  const collect = (val, depth = 0) => {
    if (depth > 2 || val == null) return;
    if (typeof val === 'string') {
      if (val.length >= 2) parts.push(val.slice(0, 200));
    } else if (Array.isArray(val)) {
      const limit = Math.min(val.length, 10);
      for (let i = 0; i < limit; i += 1) collect(val[i], depth + 1);
    } else if (typeof val === 'object') {
      const entries = Object.entries(val);
      const limit = Math.min(entries.length, 14);
      for (let i = 0; i < limit; i += 1) {
        const [k, v] = entries[i];
        if (/token|secret|password|passwd|api[_-]?key|authorization|cookie|credential|content|base64/i.test(k)) continue;
        parts.push(k);
        collect(v, depth + 1);
      }
    }
  };
  if (args) collect(args, 0);
  if (result) collect(result, 0);
  const tokens = tokenizeActionCortexText(parts.join(' '));
  if (extraTokens) {
    for (const t of extraTokens) {
      for (const tok of tokenizeActionCortexText(t)) tokens.add(tok);
    }
  }
  return tokens;
}

function buildActionCortexIndexForWorkingBrain(wb) {
  const brains = listBrains();
  const brainByScope = new Map();
  for (const b of brains) {
    if (b.scopeKey) brainByScope.set(b.scopeKey, b);
  }
  const mountedAddIds = new Set((wb.mounts || []).filter((m) => m.op !== 'subtract').map((m) => m.brainId));
  const mountedSubtractIds = new Set((wb.mounts || []).filter((m) => m.op === 'subtract').map((m) => m.brainId));

  const ruleSets = [];
  const memories = [];
  const seenNoteIds = new Set();

  let unpromotedWorkingNotes = 0;
  let unpromotedWorkingVisions = 0;

  for (const note of storeState.stickyNotes || []) {
    if (!note || note.archived || note.supersededBy || seenNoteIds.has(note.id)) continue;
    seenNoteIds.add(note.id);
    const isWorking = note.scopeKey === wb.scopeKey;
    if (isWorking && !note.mountedFromBrainId) {
      unpromotedWorkingNotes += 1;
    }
    const ownerBrain = brainByScope.get(note.scopeKey) || null;
    const sourceBrainId = note.mountedFromBrainId || ownerBrain?.id || (isWorking ? wb.id : null);
    const sourceBrainName = note.mountedFromBrainName || ownerBrain?.name || (isWorking ? (wb.name || 'Working Brain') : note.scopeKey);
    const isMounted = Boolean(sourceBrainId && mountedAddIds.has(sourceBrainId));
    const isSubtracted = Boolean(sourceBrainId && mountedSubtractIds.has(sourceBrainId));
    const isGuardrailBrain = Boolean(ownerBrain?.isGuardrail);
    const domainTags = Array.isArray(note.domainTags) ? note.domainTags.filter(Boolean) : [];
    const tagSet = new Set();
    for (const dt of domainTags) {
      const slug = normalizeSemanticSlug(String(dt || ''));
      if (slug) tagSet.add(slug);
      for (const tok of tokenizeActionCortexText(dt)) tagSet.add(tok);
    }
    const rulesArr = Array.isArray(note.rules) ? note.rules.filter(Boolean).slice(0, 10) : [];
    const textTokens = tokenizeActionCortexText(`${note.name || ''} ${note.text || ''} ${rulesArr.join(' ')}`);
    const isRule = note.noteType === 'rule_set' || note.noteType === 'guardrail';
    const entry = {
      id: note.id,
      noteType: note.noteType || 'context',
      title: note.name || (isRule ? (note.noteType === 'guardrail' ? 'Guardrail' : 'Rule Set') : (String(note.text || '').slice(0, 48) || note.id)),
      snippet: String(note.text || '').slice(0, 220),
      rules: rulesArr,
      domainTags: domainTags.slice(0, 10),
      sourceBrain: sourceBrainName,
      sourceBrainId,
      isWorking,
      isMounted,
      isSubtracted,
      isGuardrail: isRule && (note.noteType === 'guardrail' || isGuardrailBrain),
      isGlobal: false,
      tagSet,
      textTokens,
    };
    if (isRule) ruleSets.push(entry);
    else memories.push(entry);
  }

  // Include promoted Global Rules & Global Context highlights
  const globalPromos = collectGlobalPromotions();
  if (Array.isArray(globalPromos?.globalRules) && globalPromos.globalRules.length > 0) {
    const groupedGlobal = new Map();
    for (const gr of globalPromos.globalRules) {
      const key = gr.sourceNoteId || 'global-rules';
      if (!groupedGlobal.has(key)) {
        groupedGlobal.set(key, {
          id: `global:${key}`,
          noteType: 'guardrail',
          title: gr.label || gr.sourceNoteTitle || 'Global Rule',
          rules: [],
          domainTags: Array.isArray(gr.domainTags) ? gr.domainTags.slice(0, 10) : ['global-rule'],
          sourceBrain: 'Global Rules',
          sourceBrainId: null,
          isWorking: false,
          isMounted: true,
          isSubtracted: false,
          isGuardrail: true,
          isGlobal: true,
          tagSet: new Set(['global', 'guardrail']),
          textTokens: new Set(),
        });
      }
      const bucket = groupedGlobal.get(key);
      if (gr.ruleText) {
        bucket.rules.push(gr.ruleText);
        for (const tok of tokenizeActionCortexText(gr.ruleText)) bucket.textTokens.add(tok);
      }
      for (const dt of gr.domainTags || []) {
        const slug = normalizeSemanticSlug(String(dt || ''));
        if (slug) bucket.tagSet.add(slug);
      }
    }
    for (const bucket of groupedGlobal.values()) {
      ruleSets.push(bucket);
    }
  }

  const visions = [];
  const seenVisionIds = new Set();
  for (const cn of storeState.customDomainNodes || []) {
    if (!cn || (cn.domainKind !== 'vision' && cn.domainKind !== 'goal') || seenVisionIds.has(cn.id)) continue;
    seenVisionIds.add(cn.id);
    const isWorking = cn.scopeKey === wb.scopeKey;
    if (isWorking && !cn.mountedFromBrainId && cn.domainKind === 'vision') {
      unpromotedWorkingVisions += 1;
    }
    const ownerBrain = brainByScope.get(cn.scopeKey) || null;
    const sourceBrainId = cn.mountedFromBrainId || ownerBrain?.id || (isWorking ? wb.id : null);
    const sourceBrainName = cn.mountedFromBrainName || ownerBrain?.name || (isWorking ? (wb.name || 'Working Brain') : cn.scopeKey);
    const isMounted = Boolean(sourceBrainId && mountedAddIds.has(sourceBrainId));
    const isSubtracted = Boolean(sourceBrainId && mountedSubtractIds.has(sourceBrainId));
    const domainTags = Array.isArray(cn.domainTags) ? cn.domainTags.filter(Boolean) : [];
    const tagSet = new Set();
    for (const dt of domainTags) {
      const slug = normalizeSemanticSlug(String(dt || ''));
      if (slug) tagSet.add(slug);
      for (const tok of tokenizeActionCortexText(dt)) tagSet.add(tok);
    }
    const textTokens = tokenizeActionCortexText(`${cn.title || ''} ${cn.description || ''}`);
    visions.push({
      id: cn.id,
      kind: cn.domainKind,
      title: cn.title || cn.id,
      status: cn.status || 'active',
      domainTags: domainTags.slice(0, 10),
      sourceBrain: sourceBrainName,
      sourceBrainId,
      isWorking,
      isMounted,
      isSubtracted,
      tagSet,
      textTokens,
    });
  }

  const capabilities = [];
  const seenCapSlugs = new Set();
  for (const cap of storeState.attachedCapabilities || []) {
    if (!cap) continue;
    const slug = String(cap.slug || cap.id || '').trim();
    if (!slug || seenCapSlugs.has(slug)) continue;
    seenCapSlugs.add(slug);
    const domainTags = Array.isArray(cap.domainTags) ? cap.domainTags.filter(Boolean) : (Array.isArray(cap.tags) ? cap.tags.filter(Boolean) : []);
    const tagSet = new Set();
    for (const dt of domainTags) {
      const slugTag = normalizeSemanticSlug(String(dt || ''));
      if (slugTag) tagSet.add(slugTag);
      for (const tok of tokenizeActionCortexText(dt)) tagSet.add(tok);
    }
    const textTokens = tokenizeActionCortexText(`${slug} ${cap.name || ''} ${cap.description || ''}`);
    capabilities.push({
      slug,
      name: cap.name || slug,
      kind: cap.kind || 'capability',
      domainTags: domainTags.slice(0, 8),
      tagSet,
      textTokens,
    });
  }
  for (const wf of storeState.workflows || []) {
    if (!wf) continue;
    const slug = String(wf.slug || wf.id || '').trim();
    if (!slug || seenCapSlugs.has(`workflow:${slug}`)) continue;
    seenCapSlugs.add(`workflow:${slug}`);
    const domainTags = Array.isArray(wf.tags) ? wf.tags.filter(Boolean) : [];
    const tagSet = new Set(['workflow']);
    for (const dt of domainTags) {
      const slugTag = normalizeSemanticSlug(String(dt || ''));
      if (slugTag) tagSet.add(slugTag);
      for (const tok of tokenizeActionCortexText(dt)) tagSet.add(tok);
    }
    const textTokens = tokenizeActionCortexText(`${wf.name || ''} ${wf.description || ''}`);
    capabilities.push({
      slug,
      name: wf.name || slug,
      kind: 'workflow',
      domainTags: domainTags.slice(0, 8),
      tagSet,
      textTokens,
    });
  }

  const indexedBrains = brains.map((b) => {
    const tags = Array.from(new Set([...(b.tags || []), ...(b.topTags || [])])).filter(Boolean);
    const tagSet = new Set();
    for (const t of tags) {
      const slug = normalizeSemanticSlug(String(t || ''));
      if (slug) tagSet.add(slug);
      for (const tok of tokenizeActionCortexText(t)) tagSet.add(tok);
    }
    const textTokens = tokenizeActionCortexText(`${b.name || ''} ${b.description || ''}`);
    return {
      brainId: b.id,
      name: b.name,
      scopeKey: b.scopeKey,
      isGuardrail: Boolean(b.isGuardrail),
      isMounted: mountedAddIds.has(b.id),
      isSubtracted: mountedSubtractIds.has(b.id),
      tags: tags.slice(0, 10),
      tagSet,
      textTokens,
    };
  });

  return {
    revision: String(storeState?.updatedAt || ''),
    workingBrainId: wb.id,
    workingBrainScopeKey: wb.scopeKey,
    ruleSets,
    memories,
    visions,
    capabilities,
    brains: indexedBrains,
    unpromotedWorkingCount: {
      notes: unpromotedWorkingNotes,
      visions: unpromotedWorkingVisions,
      total: unpromotedWorkingNotes + unpromotedWorkingVisions,
    },
  };
}

function scoreActionIndexEntry(entry, signalTokens) {
  if (entry.isSubtracted) return { score: 0, reasons: [] };
  let tagMatches = 0;
  let textMatches = 0;
  const matchedTerms = [];
  for (const tok of signalTokens) {
    if (entry.tagSet.has(tok)) {
      tagMatches += 1;
      matchedTerms.push(tok);
    } else if (entry.textTokens.has(tok)) {
      textMatches += 1;
      matchedTerms.push(tok);
    }
  }
  const rawMatch = tagMatches * 3 + textMatches * 1;
  if (rawMatch === 0 && !entry.isGlobal && !(entry.isGuardrail && entry.isMounted)) {
    return { score: 0, reasons: [] };
  }
  let score = rawMatch;
  const reasons = [];
  if (matchedTerms.length > 0) reasons.push(`matched:${matchedTerms.slice(0, 4).join(',')}`);
  if (entry.isGlobal) {
    score += 2.5;
    reasons.push('global_rule');
  }
  if (entry.isGuardrail && (rawMatch > 0 || entry.isMounted)) {
    score += 1.5;
    reasons.push('guardrail');
  }
  if (entry.isWorking) {
    score += 1;
    reasons.push('working_brain');
  } else if (entry.isMounted) {
    score += 0.75;
    reasons.push('mounted_brain');
  }
  return { score: Math.round(score * 100) / 100, reasons: reasons.slice(0, 4), matchedTerms: matchedTerms.slice(0, 5) };
}

/**
 * Revision-cached, bounded O(N) action-context slicer for Cloudflare Free-plan CPU budgets.
 * Never calls reconcileScopeSemanticSpace or writes to storage.
 */
export function buildActionMatchedCortexContext(signal = {}, options = {}) {
  const wb = ensureWorkingBrainRecord(options.workingBrainId || signal.workingBrainId || null);
  ensureVisualCacheRevision();
  const cacheKey = `${wb.id}:${wb.updatedAt || ''}`;
  let index = _actionCortexIndexCache.get(cacheKey);
  const cacheHit = Boolean(index);
  if (!index) {
    index = buildActionCortexIndexForWorkingBrain(wb);
    if (_actionCortexIndexCache.size >= MAX_VISUAL_CACHE_ENTRIES) _actionCortexIndexCache.clear();
    _actionCortexIndexCache.set(cacheKey, index);
  }

  const maxPerCategory = Math.max(1, Math.min(5, Number(options.maxPerCategory) || 4));
  const signalTokens = collectActionCortexSignalTokens({
    toolName: signal.toolName,
    args: signal.args,
    result: signal.result,
    extraTokens: signal.tokens,
  });

  const activeRuleSets = index.ruleSets
    .map((entry) => ({ entry, ...scoreActionIndexEntry(entry, signalTokens) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.entry.isGlobal ? 1 : 0) - (a.entry.isGlobal ? 1 : 0))
    .slice(0, maxPerCategory)
    .map(({ entry, score, reasons }) => ({
      id: entry.id,
      noteType: entry.noteType,
      title: entry.title,
      rules: entry.rules.slice(0, 8),
      domainTags: entry.domainTags,
      sourceBrain: entry.sourceBrain,
      ...(entry.isGlobal ? { isGlobal: true } : {}),
      relevanceScore: score,
      matchReasons: reasons,
    }));

  const activeMemories = index.memories
    .map((entry) => ({ entry, ...scoreActionIndexEntry(entry, signalTokens) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxPerCategory)
    .map(({ entry, score, reasons }) => ({
      id: entry.id,
      noteType: entry.noteType,
      title: entry.title,
      snippet: entry.snippet,
      domainTags: entry.domainTags,
      sourceBrain: entry.sourceBrain,
      relevanceScore: score,
      matchReasons: reasons,
    }));

  const activeVisions = index.visions
    .map((entry) => ({ entry, ...scoreActionIndexEntry(entry, signalTokens) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxPerCategory)
    .map(({ entry, score, reasons }) => ({
      id: entry.id,
      kind: entry.kind,
      title: entry.title,
      status: entry.status,
      domainTags: entry.domainTags,
      sourceBrain: entry.sourceBrain,
      relevanceScore: score,
      matchReasons: reasons,
    }));

  const matchedCapabilities = index.capabilities
    .map((entry) => ({ entry, ...scoreActionIndexEntry(entry, signalTokens) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxPerCategory)
    .map(({ entry, score, reasons }) => ({
      slug: entry.slug,
      name: entry.name,
      kind: entry.kind,
      domainTags: entry.domainTags,
      relevanceScore: score,
      matchReasons: reasons,
    }));

  const brainResonance = index.brains
    .map((entry) => {
      if (entry.isSubtracted) return null;
      let score = 0;
      const matchedTerms = [];
      for (const tok of signalTokens) {
        if (entry.tagSet.has(tok)) {
          score += 3;
          matchedTerms.push(tok);
        } else if (entry.textTokens.has(tok)) {
          score += 1;
          matchedTerms.push(tok);
        }
      }
      if (score === 0) return null;
      return {
        brainId: entry.brainId,
        name: entry.name,
        scopeKey: entry.scopeKey,
        score,
        matchedTerms: matchedTerms.slice(0, 6),
        isMounted: entry.isMounted,
        isGuardrail: entry.isGuardrail,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  return {
    contextMode: 'action_matched',
    workingBrainId: wb.id,
    revision: index.revision,
    cacheHit,
    signalTokens: Array.from(signalTokens).slice(0, 12),
    activeRuleSets,
    activeMemories,
    activeVisions,
    matchedCapabilities,
    topResonantBrain: brainResonance[0] || null,
    brainResonance,
    unpromotedWorkingCount: index.unpromotedWorkingCount,
  };
}


// ============================================================================
// FOCAL VIEWPORT EXPLORATION ("Flashlight" Local Neighborhood Navigation)
// ============================================================================
// Instead of loading or reconciling entire brains on every MCP call, each
// Working Brain maintains a lightweight focal cursor (focusId + trail history).
// Every viewport read/step/back/forward/jump resolves ONLY the focused item and
// its immediate 1-hop local neighborhood across the Working Brain + lazy-mounted
// Long-Term Brains — keeping Cloudflare Worker CPU & payload size flat O(local).

function collectAllowedViewportScopes(wb) {
  const scopes = new Map(); // scopeKey -> { brainId, brainName, isWorking, weight }
  scopes.set(wb.scopeKey, {
    brainId: wb.id,
    brainName: wb.name || 'Working Brain',
    isWorking: true,
    weight: 1.0,
  });

  const subtractedBrainIds = new Set();
  const mountedAddBrains = [];
  for (const m of wb.mounts || []) {
    if (!m || !m.brainId) continue;
    if (m.op === 'subtract') {
      subtractedBrainIds.add(m.brainId);
      continue;
    }
    const brain = getBrain(m.brainId);
    if (!brain || !brain.scopeKey) continue;
    mountedAddBrains.push({ brain, mount: m });
    scopes.set(brain.scopeKey, {
      brainId: brain.id,
      brainName: brain.name || brain.id,
      isWorking: false,
      weight: Number(m.weight) || 1.0,
    });
  }

  // Also include child Vision goal scopes (`visions:vision:<visionId>`) for visions inside allowed scopes
  const baseScopes = new Set(scopes.keys());
  for (const cn of storeState.customDomainNodes || []) {
    if (!cn || cn.domainKind !== 'vision' || !baseScopes.has(cn.scopeKey)) continue;
    const owner = scopes.get(cn.scopeKey);
    scopes.set(`visions:vision:${cn.id}`, {
      brainId: owner.brainId,
      brainName: owner.brainName,
      isWorking: owner.isWorking,
      weight: owner.weight,
      parentVisionId: cn.id,
    });
  }

  return { scopes, subtractedBrainIds, mountedAddBrains };
}

function buildViewportNodeCatalog(wb) {
  const { scopes, subtractedBrainIds, mountedAddBrains } = collectAllowedViewportScopes(wb);
  const byId = new Map();
  const items = [];

  for (const cn of storeState.customDomainNodes || []) {
    if (!cn || !cn.id || !scopes.has(cn.scopeKey)) continue;
    if (cn.mountedFromBrainId && subtractedBrainIds.has(cn.mountedFromBrainId)) continue;
    const owner = scopes.get(cn.scopeKey);
    const tags = Array.isArray(cn.domainTags) ? cn.domainTags.filter(Boolean).slice(0, 10) : [];
    const entry = {
      id: cn.id,
      kind: cn.domainKind || 'node',
      title: cn.title || cn.name || cn.id,
      snippet: String(cn.description || cn.summary || '').slice(0, 240),
      status: cn.status || 'active',
      domainTags: tags,
      scopeKey: cn.scopeKey,
      sourceBrainId: cn.mountedFromBrainId || owner.brainId,
      sourceBrain: cn.mountedFromBrainName || owner.brainName,
      isWorking: owner.isWorking,
      parentVisionId: owner.parentVisionId || null,
      updatedAt: cn.updatedAt || cn.createdAt || '',
    };
    byId.set(entry.id, entry);
    items.push(entry);
  }

  for (const note of storeState.stickyNotes || []) {
    if (!note || !note.id || note.archived || note.supersededBy || !scopes.has(note.scopeKey)) continue;
    if (note.mountedFromBrainId && subtractedBrainIds.has(note.mountedFromBrainId)) continue;
    const owner = scopes.get(note.scopeKey);
    const isRule = note.noteType === 'rule_set' || note.noteType === 'guardrail';
    const tags = Array.isArray(note.domainTags) ? note.domainTags.filter(Boolean).slice(0, 10) : [];
    const rules = Array.isArray(note.rules) ? note.rules.filter(Boolean).slice(0, 10) : [];
    const entry = {
      id: note.id,
      kind: isRule ? note.noteType : 'memory',
      noteType: note.noteType || 'context',
      title: note.name || (isRule ? (note.noteType === 'guardrail' ? 'Guardrail' : 'Rule Set') : (String(note.text || '').slice(0, 56) || note.id)),
      snippet: String(note.text || '').slice(0, 240),
      ...(rules.length > 0 ? { rules } : {}),
      domainTags: tags,
      scopeKey: note.scopeKey,
      sourceBrainId: note.mountedFromBrainId || owner.brainId,
      sourceBrain: note.mountedFromBrainName || owner.brainName,
      isWorking: owner.isWorking,
      parentVisionId: owner.parentVisionId || null,
      updatedAt: note.updatedAt || note.createdAt || '',
    };
    byId.set(entry.id, entry);
    items.push(entry);
  }

  for (const cap of storeState.attachedCapabilities || []) {
    if (!cap || !cap.id || !scopes.has(cap.scopeKey)) continue;
    const owner = scopes.get(cap.scopeKey);
    const tags = Array.isArray(cap.domainTags) ? cap.domainTags.filter(Boolean).slice(0, 8) : (Array.isArray(cap.tags) ? cap.tags.filter(Boolean).slice(0, 8) : []);
    const entry = {
      id: cap.id,
      kind: 'capability',
      title: cap.name || cap.slug || cap.id,
      slug: cap.slug || cap.id,
      snippet: String(cap.description || '').slice(0, 180),
      domainTags: tags,
      scopeKey: cap.scopeKey,
      sourceBrainId: cap.mountedFromBrainId || owner.brainId,
      sourceBrain: cap.mountedFromBrainName || owner.brainName,
      isWorking: owner.isWorking,
      parentVisionId: owner.parentVisionId || null,
      updatedAt: cap.updatedAt || cap.createdAt || '',
    };
    byId.set(entry.id, entry);
    items.push(entry);
  }

  return { scopes, mountedAddBrains, byId, items };
}

function pickDefaultViewportFocus(wb, catalog) {
  if (catalog.items.length === 0) return null;
  const rankItem = (it) => {
    let score = 0;
    if (it.isWorking) score += 4;
    if (it.kind === 'vision') score += 3;
    else if (it.kind === 'goal') score += 2;
    else if (it.kind === 'memory') score += 1;
    return score;
  };
  let best = catalog.items[0];
  let bestScore = rankItem(best);
  for (let i = 1; i < catalog.items.length; i += 1) {
    const cand = catalog.items[i];
    const s = rankItem(cand);
    if (s > bestScore || (s === bestScore && String(cand.updatedAt || '') > String(best.updatedAt || ''))) {
      best = cand;
      bestScore = s;
    }
  }
  return best;
}

function resolveViewportNeighbors(focusItem, catalog, maxNeighbors = DEFAULT_VIEWPORT_MAX_NEIGHBORS) {
  if (!focusItem) return [];
  const cap = Math.max(1, Math.min(MAX_VIEWPORT_NEIGHBORS, Number(maxNeighbors) || DEFAULT_VIEWPORT_MAX_NEIGHBORS));
  const candidates = new Map();

  const addCandidate = (item, score, relation) => {
    if (!item || item.id === focusItem.id) return;
    const prev = candidates.get(item.id);
    if (!prev || score > prev.score) {
      candidates.set(item.id, { item, score, relation });
    }
  };

  for (const edge of storeState.customEdges || []) {
    if (!edge) continue;
    if (edge.source === focusItem.id && catalog.byId.has(edge.target)) {
      addCandidate(catalog.byId.get(edge.target), 100, `edge_out:${edge.label || 'flow'}`);
    } else if (edge.target === focusItem.id && catalog.byId.has(edge.source)) {
      addCandidate(catalog.byId.get(edge.source), 95, `edge_in:${edge.label || 'flow'}`);
    }
  }

  if (focusItem.kind === 'vision') {
    const childScope = `visions:vision:${focusItem.id}`;
    for (const item of catalog.items) {
      if (item.scopeKey === childScope) {
        addCandidate(item, 85, 'child_goal');
      }
    }
  }
  if (focusItem.parentVisionId && catalog.byId.has(focusItem.parentVisionId)) {
    addCandidate(catalog.byId.get(focusItem.parentVisionId), 88, 'parent_vision');
  }

  const focusTags = new Set(
    (focusItem.domainTags || [])
      .map((t) => normalizeSemanticSlug(String(t || '')))
      .filter(Boolean),
  );
  if (focusTags.size > 0) {
    for (const item of catalog.items) {
      if (item.id === focusItem.id) continue;
      let shared = 0;
      let firstTag = '';
      for (const t of item.domainTags || []) {
        const slug = normalizeSemanticSlug(String(t || ''));
        if (slug && focusTags.has(slug)) {
          shared += 1;
          if (!firstTag) firstTag = slug;
        }
      }
      if (shared > 0) {
        const bonus = item.scopeKey === focusItem.scopeKey ? 4 : 0;
        addCandidate(item, 40 + shared * 12 + bonus, `shared_tag:${firstTag}`);
      }
    }
  }

  if (candidates.size < cap) {
    for (const item of catalog.items) {
      if (item.id === focusItem.id || candidates.has(item.id)) continue;
      if (item.scopeKey === focusItem.scopeKey) {
        addCandidate(item, 15, 'same_scope');
        if (candidates.size >= cap * 2) break;
      }
    }
  }

  return Array.from(candidates.values())
    .sort((a, b) => b.score - a.score || String(a.item.title).localeCompare(String(b.item.title)))
    .slice(0, cap)
    .map(({ item, relation }) => ({
      id: item.id,
      kind: item.kind,
      title: item.title,
      relation,
      sourceBrain: item.sourceBrain,
      sourceBrainId: item.sourceBrainId,
      domainTags: (item.domainTags || []).slice(0, 5),
      ...(item.snippet ? { snippet: item.snippet.slice(0, 110) } : {}),
    }));
}

function resolveLocalGuardrailsForFocus(focusItem, catalog, limit = 3) {
  const focusTags = new Set(
    (focusItem?.domainTags || [])
      .map((t) => normalizeSemanticSlug(String(t || '')))
      .filter(Boolean),
  );
  const scored = [];
  for (const item of catalog.items) {
    if (item.kind !== 'rule_set' && item.kind !== 'guardrail') continue;
    let score = item.kind === 'guardrail' ? 2 : 1;
    let matchedTag = null;
    for (const dt of item.domainTags || []) {
      const slug = normalizeSemanticSlug(String(dt || ''));
      if (slug && focusTags.has(slug)) {
        score += 4;
        if (!matchedTag) matchedTag = slug;
      }
    }
    if (focusItem && item.scopeKey === focusItem.scopeKey) score += 1.5;
    if (score >= 2) {
      scored.push({
        id: item.id,
        noteType: item.kind,
        title: item.title,
        rules: (item.rules || []).slice(0, 6),
        sourceBrain: item.sourceBrain,
        ...(matchedTag ? { matchedTag } : {}),
        score,
      });
    }
  }

  const globalPromos = collectGlobalPromotions();
  if (Array.isArray(globalPromos?.globalRules) && globalPromos.globalRules.length > 0) {
    scored.push({
      id: 'global:rules',
      noteType: 'guardrail',
      title: 'Global Rules',
      rules: globalPromos.globalRules.slice(0, 5).map((r) => r.ruleText).filter(Boolean),
      sourceBrain: 'Global Rules',
      isGlobal: true,
      score: 10,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score: _s, ...rest }) => rest);
}

function buildViewportPayload(wb, focusItem, catalog, options = {}) {
  const vp = normalizeViewportState(wb.viewport);
  const maxNeighbors = Math.max(
    1,
    Math.min(MAX_VIEWPORT_NEIGHBORS, Number.isFinite(Number(options.maxNeighbors)) ? Number(options.maxNeighbors) : vp.maxNeighbors),
  );
  const neighbors = resolveViewportNeighbors(focusItem, catalog, maxNeighbors);
  const localGuardrails = resolveLocalGuardrailsForFocus(focusItem, catalog, 3);
  const canGoBack = vp.historyIndex > 0;
  const canGoForward = vp.historyIndex >= 0 && vp.historyIndex < vp.history.length - 1;
  const recentTrail = vp.history
    .slice(Math.max(0, vp.historyIndex - 4), vp.historyIndex + 1)
    .map((h) => ({ focusId: h.focusId, focusKind: h.focusKind, title: h.title }));

  return {
    mode: 'focal_viewport',
    workingBrainId: wb.id,
    workingBrainName: wb.name,
    focus: focusItem
      ? {
          id: focusItem.id,
          kind: focusItem.kind,
          title: focusItem.title,
          ...(focusItem.snippet ? { snippet: focusItem.snippet } : {}),
          ...(Array.isArray(focusItem.rules) ? { rules: focusItem.rules } : {}),
          ...(focusItem.status ? { status: focusItem.status } : {}),
          ...(focusItem.slug ? { slug: focusItem.slug } : {}),
          domainTags: focusItem.domainTags || [],
          scopeKey: focusItem.scopeKey,
          sourceBrain: focusItem.sourceBrain,
          sourceBrainId: focusItem.sourceBrainId,
        }
      : null,
    neighbors,
    localGuardrails,
    navigation: {
      canGoBack,
      canGoForward,
      historyIndex: vp.historyIndex,
      trailLength: vp.history.length,
      recentTrail,
      commands: {
        step: 'atax_visual_brain_viewport_step',
        back: 'atax_visual_brain_viewport_back',
        forward: 'atax_visual_brain_viewport_forward',
        jump: 'atax_visual_brain_viewport_jump',
      },
    },
    scopeStats: {
      mountedBrainsCount: (wb.mounts || []).filter((m) => m.op !== 'subtract').length,
      maxMounts: MAX_WORKING_BRAIN_MOUNTS,
      visibleScopesCount: catalog.scopes.size,
      totalReachableNodes: catalog.items.length,
    },
  };
}

function recordViewportVisit(wb, focusItem, persist = true) {
  const vp = normalizeViewportState(wb.viewport);
  const now = new Date().toISOString();
  const entry = {
    focusId: focusItem.id,
    focusKind: focusItem.kind,
    focusScopeKey: focusItem.scopeKey,
    focusBrainId: focusItem.sourceBrainId || wb.id,
    title: focusItem.title || focusItem.id,
    visitedAt: now,
  };
  const current = vp.historyIndex >= 0 ? vp.history[vp.historyIndex] : null;
  if (!current || current.focusId !== focusItem.id) {
    const nextHistory = vp.history.slice(0, vp.historyIndex + 1);
    nextHistory.push(entry);
    const trimmed = nextHistory.slice(-MAX_VIEWPORT_HISTORY);
    vp.history = trimmed;
    vp.historyIndex = trimmed.length - 1;
  }
  vp.focusId = entry.focusId;
  vp.focusKind = entry.focusKind;
  vp.focusScopeKey = entry.focusScopeKey;
  vp.focusBrainId = entry.focusBrainId;
  vp.updatedAt = now;
  wb.viewport = vp;
  if (persist) {
    wb.updatedAt = now;
    saveStoreToDisk();
  }
}

export function getWorkingBrainViewport(options = {}) {
  const wb = ensureWorkingBrainRecord(options.workingBrainId || options.working_brain_id || null);
  const catalog = buildViewportNodeCatalog(wb);
  const vp = normalizeViewportState(wb.viewport);
  let focusItem = vp.focusId ? catalog.byId.get(vp.focusId) || null : null;
  if (!focusItem) {
    focusItem = pickDefaultViewportFocus(wb, catalog);
    if (focusItem && options.persist !== false) {
      recordViewportVisit(wb, focusItem, true);
    } else if (focusItem) {
      recordViewportVisit(wb, focusItem, false);
    }
  }
  return buildViewportPayload(wb, focusItem, catalog, options);
}

export function stepWorkingBrainViewport(targetId, options = {}) {
  const wb = ensureWorkingBrainRecord(options.workingBrainId || options.working_brain_id || null);
  const cleanTarget = String(targetId || '').trim();
  if (!cleanTarget) throw new Error('target_id is required to step the focal viewport.');
  const catalog = buildViewportNodeCatalog(wb);
  const target = catalog.byId.get(cleanTarget);
  if (!target) {
    throw new Error(`Viewport target not found in Working Brain or mounted brains: ${cleanTarget}`);
  }
  recordViewportVisit(wb, target, options.persist !== false);
  return {
    moved: 'step',
    viewport: buildViewportPayload(wb, target, catalog, options),
  };
}

export function moveWorkingBrainViewportBack(options = {}) {
  const wb = ensureWorkingBrainRecord(options.workingBrainId || options.working_brain_id || null);
  const vp = normalizeViewportState(wb.viewport);
  const catalog = buildViewportNodeCatalog(wb);
  if (vp.historyIndex <= 0 || vp.history.length === 0) {
    const current = vp.focusId ? catalog.byId.get(vp.focusId) || pickDefaultViewportFocus(wb, catalog) : pickDefaultViewportFocus(wb, catalog);
    return {
      moved: 'none',
      reason: 'Already at the beginning of the exploration trail.',
      viewport: buildViewportPayload(wb, current, catalog, options),
    };
  }
  const steps = Math.max(1, Math.min(10, Number(options.steps) || 1));
  vp.historyIndex = Math.max(0, vp.historyIndex - steps);
  const entry = vp.history[vp.historyIndex];
  const focusItem = catalog.byId.get(entry.focusId) || pickDefaultViewportFocus(wb, catalog);
  vp.focusId = focusItem?.id || null;
  vp.focusKind = focusItem?.kind || null;
  vp.focusScopeKey = focusItem?.scopeKey || null;
  vp.focusBrainId = focusItem?.sourceBrainId || null;
  vp.updatedAt = new Date().toISOString();
  wb.viewport = vp;
  if (options.persist !== false) {
    wb.updatedAt = vp.updatedAt;
    saveStoreToDisk();
  }
  return {
    moved: 'back',
    viewport: buildViewportPayload(wb, focusItem, catalog, options),
  };
}

export function moveWorkingBrainViewportForward(options = {}) {
  const wb = ensureWorkingBrainRecord(options.workingBrainId || options.working_brain_id || null);
  const vp = normalizeViewportState(wb.viewport);
  const catalog = buildViewportNodeCatalog(wb);
  if (vp.historyIndex < 0 || vp.historyIndex >= vp.history.length - 1) {
    const current = vp.focusId ? catalog.byId.get(vp.focusId) || pickDefaultViewportFocus(wb, catalog) : pickDefaultViewportFocus(wb, catalog);
    return {
      moved: 'none',
      reason: 'Already at the latest point in the exploration trail.',
      viewport: buildViewportPayload(wb, current, catalog, options),
    };
  }
  const steps = Math.max(1, Math.min(10, Number(options.steps) || 1));
  vp.historyIndex = Math.min(vp.history.length - 1, vp.historyIndex + steps);
  const entry = vp.history[vp.historyIndex];
  const focusItem = catalog.byId.get(entry.focusId) || pickDefaultViewportFocus(wb, catalog);
  vp.focusId = focusItem?.id || null;
  vp.focusKind = focusItem?.kind || null;
  vp.focusScopeKey = focusItem?.scopeKey || null;
  vp.focusBrainId = focusItem?.sourceBrainId || null;
  vp.updatedAt = new Date().toISOString();
  wb.viewport = vp;
  if (options.persist !== false) {
    wb.updatedAt = vp.updatedAt;
    saveStoreToDisk();
  }
  return {
    moved: 'forward',
    viewport: buildViewportPayload(wb, focusItem, catalog, options),
  };
}

export function jumpWorkingBrainViewport(input = {}, options = {}) {
  const wb = ensureWorkingBrainRecord(options.workingBrainId || input.workingBrainId || input.working_brain_id || null);
  const catalog = buildViewportNodeCatalog(wb);

  const directNodeId = String(input.nodeId || input.node_id || '').trim();
  if (directNodeId) {
    const target = catalog.byId.get(directNodeId);
    if (!target) throw new Error(`Viewport jump target not found: ${directNodeId}`);
    recordViewportVisit(wb, target, options.persist !== false);
    return {
      moved: 'jump',
      matchedBy: 'node_id',
      viewport: buildViewportPayload(wb, target, catalog, options),
      jumpCandidates: [],
    };
  }

  const filterBrainId = String(input.brainId || input.brain_id || '').trim();
  const filterTag = normalizeSemanticSlug(String(input.tag || '').trim());
  const queryText = String(input.query || '').trim();
  const queryTokens = tokenizeActionCortexText(queryText);

  const scored = [];
  for (const item of catalog.items) {
    if (filterBrainId && item.sourceBrainId !== filterBrainId) continue;
    let score = 0;
    const itemTagSlugs = new Set((item.domainTags || []).map((t) => normalizeSemanticSlug(String(t || ''))).filter(Boolean));
    if (filterTag) {
      if (itemTagSlugs.has(filterTag)) score += 6;
      else continue;
    }
    if (queryTokens.size > 0) {
      const textTokens = tokenizeActionCortexText(`${item.title || ''} ${item.snippet || ''} ${(item.rules || []).join(' ')}`);
      for (const tok of queryTokens) {
        if (itemTagSlugs.has(tok)) score += 4;
        else if (textTokens.has(tok)) score += 1.5;
      }
      if (score === 0) continue;
    } else if (!filterTag && filterBrainId) {
      score = item.kind === 'vision' ? 4 : item.kind === 'goal' ? 3 : 2;
    }
    if (item.isWorking) score += 0.5;
    if (score > 0) scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score || String(a.item.title).localeCompare(String(b.item.title)));
  if (scored.length === 0) {
    const current = getWorkingBrainViewport({ workingBrainId: wb.id, persist: false, maxNeighbors: options.maxNeighbors });
    return {
      moved: 'none',
      reason: 'No matching node found in Working Brain or mounted brains.',
      viewport: current,
      jumpCandidates: [],
    };
  }

  const best = scored[0].item;
  recordViewportVisit(wb, best, options.persist !== false);
  return {
    moved: 'jump',
    matchedBy: queryText ? 'query' : (filterTag ? 'tag' : 'brain_id'),
    viewport: buildViewportPayload(wb, best, catalog, options),
    jumpCandidates: scored.slice(1, 6).map(({ item, score }) => ({
      id: item.id,
      kind: item.kind,
      title: item.title,
      sourceBrain: item.sourceBrain,
      domainTags: (item.domainTags || []).slice(0, 5),
      score: Math.round(score * 100) / 100,
    })),
  };
}
