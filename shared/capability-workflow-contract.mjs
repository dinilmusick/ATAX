/**
 * Shared contracts for the unified ATAX Capability Workflow execution model.
 *
 * This module is intentionally runtime-agnostic (Cloudflare Workers + Node + Browser).
 * Persistence, authorization, and execution are supplied by the server adapters.
 */

import {
  WORKFLOW_ENTITY_KIND,
  CAPABILITY_WORKFLOW_ENTITY_KIND,
  GOAL_WORKFLOW_NODE_TYPE,
  isWorkflowEntityKind,
  createWorkflowReference,
  assertWorkflowReference,
  createGoalWorkflowNode,
} from './capability-workflow-identity-contract.mjs';
import {
  WORKFLOW_INVOKE_NODE_KIND,
  LEGACY_SUBWORKFLOW_NODE_KIND,
  WORKFLOW_SCOPE_KINDS,
  WORKFLOW_MODULE_CATEGORIES,
  WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
  MAX_TOTAL_EXECUTION_NODES,
  HARD_MAX_NESTING_DEPTH,
  DEFAULT_MAX_NESTING_DEPTH,
  PORT_PRIMITIVE_TYPES,
  BUILT_IN_NODE_KIND_TO_CATEGORY,
  isWorkflowInvokeNode,
  getTargetWorkflowId,
  resolveNodeModuleCategory,
  createWorkflowNodeAdapterRegistry,
  matchesPortType,
  validateValueAgainstPortSchema,
  applyTypedPortMapping,
  validateWorkflowInvokeNode,
  extractReferencedWorkflows,
  validateTransitiveWorkflowGraph,
  createExecutionBudgetTracker,
  createWorkflowCallProvenance,
  createGoalWorkflowInstanceProvenance,
  createGoalWorkflowNodeInstance,
  saveGoalWorkflowInstanceBackToPreset,
} from './techne-workflow-contract.mjs';
import { STORAGE_VOLUME_NODE_KIND, validateStorageVolumeNode } from './storage-volume-contract.mjs';
import { HYDRA_DRIVE_NODE_KIND, validateHydraDriveNode } from './elements/hydra/contract.mjs';
import { FERNA_FURNACE_NODE_KIND, validateFernaFurnaceNode } from './elements/ferna/contract.mjs';
import { TERRA_BURROW_NODE_KIND, validateTerraBurrowNode } from './elements/terra/contract.mjs';

export {
  WORKFLOW_ENTITY_KIND,
  CAPABILITY_WORKFLOW_ENTITY_KIND,
  GOAL_WORKFLOW_NODE_TYPE,
  isWorkflowEntityKind,
  createWorkflowReference,
  assertWorkflowReference,
  createGoalWorkflowNode,
  WORKFLOW_INVOKE_NODE_KIND,
  LEGACY_SUBWORKFLOW_NODE_KIND,
  WORKFLOW_SCOPE_KINDS,
  WORKFLOW_MODULE_CATEGORIES,
  WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
  MAX_TOTAL_EXECUTION_NODES,
  HARD_MAX_NESTING_DEPTH,
  DEFAULT_MAX_NESTING_DEPTH,
  PORT_PRIMITIVE_TYPES,
  BUILT_IN_NODE_KIND_TO_CATEGORY,
  isWorkflowInvokeNode,
  getTargetWorkflowId,
  resolveNodeModuleCategory,
  createWorkflowNodeAdapterRegistry,
  matchesPortType,
  validateValueAgainstPortSchema,
  applyTypedPortMapping,
  validateWorkflowInvokeNode,
  extractReferencedWorkflows,
  validateTransitiveWorkflowGraph,
  createExecutionBudgetTracker,
  createWorkflowCallProvenance,
  createGoalWorkflowInstanceProvenance,
  createGoalWorkflowNodeInstance,
  saveGoalWorkflowInstanceBackToPreset,
};

export const BRAIN_CONTEXT_NODE_KIND = 'brain_context';
export const BRAIN_CONTEXT_NODE_OPERATIONS = Object.freeze([
  'get_context',
  'viewport',
  'search_memory',
  'store_memory',
]);

export function validateBrainContextNode(node) {
  const errors = [];
  if (!node || typeof node !== 'object') {
    return { valid: false, errors: ['Brain Context node must be an object.'] };
  }
  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  const op = typeof node.operation === 'string' && node.operation.trim()
    ? node.operation.trim().toLowerCase()
    : 'get_context';
  if (!BRAIN_CONTEXT_NODE_OPERATIONS.includes(op)) {
    errors.push(`Brain Context node "${id}" has invalid operation "${node.operation}". Expected one of: ${BRAIN_CONTEXT_NODE_OPERATIONS.join(', ')}.`);
  }
  return { valid: errors.length === 0, errors };
}

export const WORKFLOW_MODULE_PORT_COMPATIBILITY = Object.freeze({
  [HYDRA_DRIVE_NODE_KIND]: Object.freeze({
    emits: Object.freeze(['hydra_asset', 'hydra_repo', 'hydra_folder', 'hydra_file', 'hydra_script', 'hydra_media', 'hydra_document']),
    accepts: Object.freeze(['any', 'brain_context', 'furnace_artifact', 'capability_output', 'script_output']),
  }),
  [FERNA_FURNACE_NODE_KIND]: Object.freeze({
    emits: Object.freeze(['furnace_output', 'furnace_artifact', 'repo_ref']),
    accepts: Object.freeze(['hydra_asset', 'hydra_repo', 'hydra_folder', 'hydra_file', 'hydra_script', 'brain_context', 'capability_output', 'script_output']),
  }),
  [TERRA_BURROW_NODE_KIND]: Object.freeze({
    emits: Object.freeze(['terra_deployment', 'app_url']),
    accepts: Object.freeze(['hydra_asset', 'hydra_repo', 'hydra_folder', 'furnace_output', 'furnace_artifact', 'brain_context', 'capability_output']),
  }),
  [BRAIN_CONTEXT_NODE_KIND]: Object.freeze({
    emits: Object.freeze(['brain_context', 'context_bundle']),
    accepts: Object.freeze(['any', 'hydra_asset', 'furnace_output', 'terra_deployment', 'capability_output']),
  }),
});

export function validateWorkflowPortCompatibility(sourceNode, targetNode) {
  const sourceKind = sourceNode?.kind || 'capability_endpoint';
  const targetKind = targetNode?.kind || 'capability_endpoint';
  if (sourceKind === HYDRA_DRIVE_NODE_KIND && targetKind === TERRA_BURROW_NODE_KIND) {
    const assetKind = String(sourceNode.assetKind || '').toLowerCase();
    const tags = Array.isArray(sourceNode.tags) ? sourceNode.tags.map((t) => String(t).toLowerCase()) : [];
    if (assetKind === 'media' || (tags.includes('media') && !tags.includes('repo') && !tags.includes('folder'))) {
      return {
        compatible: false,
        warning: `Hydra node "${sourceNode.id}" outputs a media asset which is not directly deployable to Terra Burrow "${targetNode.id}". Select a repo/folder or route through a Ferna Furnace first.`,
      };
    }
  }
  return { compatible: true, warning: null };
}

export const TEMPORARY_WORKFLOW_RETENTION_MS = 24 * 60 * 60 * 1000;
export const WORKFLOW_ID_PREFIX = 'w_';
export const WORKFLOW_RUN_ID_PREFIX = 'r_';
export const WORKFLOW_CHECKPOINT_ID_PREFIX = 'c_';

export const CAPABILITY_CATEGORIES = Object.freeze(['stock', 'custom']);
export const WORKFLOW_KINDS = Object.freeze(['temporary', 'saved']);
export const WORKFLOW_STATUSES = Object.freeze([
  'draft',
  'queued',
  'running',
  'completed',
  'failed',
  'blocked',
  'deprecated',
  'expired',
]);
export const FAN_IN_COLLECTION_TARGET_FIELDS = Object.freeze([
  'context',
  'contextInputs',
  'inputs',
  'input',
  'items',
  'sources',
  'results',
  'outputs',
  'messages',
  'evidence',
  'artifacts',
  'workerOutputs',
  'fanIn',
]);

import {
  REMOTE_WORKFLOW_NODE_KIND,
  validateRemoteWorkflowNode,
} from './remote-workflow-protocol.mjs';

export { REMOTE_WORKFLOW_NODE_KIND };

export const WORKFLOW_NODE_KINDS = Object.freeze([
  'capability_endpoint',
  WORKFLOW_INVOKE_NODE_KIND,
  LEGACY_SUBWORKFLOW_NODE_KIND,
  REMOTE_WORKFLOW_NODE_KIND,
  'branch',
  'script',
  'eval',
  STORAGE_VOLUME_NODE_KIND,
  HYDRA_DRIVE_NODE_KIND,
  FERNA_FURNACE_NODE_KIND,
  TERRA_BURROW_NODE_KIND,
  BRAIN_CONTEXT_NODE_KIND,
]);
export const WORKFLOW_PLACEMENT_MODES = Object.freeze([
  'local_only',
  'remote_preferred',
  'remote_required',
  'automatic',
]);
export const WORKFLOW_TARGET_CLASSES = Object.freeze([
  'remote_device',
  'atax_deployment',
  'cloud_remote',
  'non_repo_ci',
  'cloud_sandbox',
  'cloudflare_worker',
  'persistent_hosting',
]);

export const MAX_WORKFLOW_NODES = 64;
export const MAX_WORKFLOW_EDGES = 192;
export const MAX_WORKFLOW_FAN_OUT = 16;
export const MAX_SUBWORKFLOW_DEPTH = 4;
export const MAX_CHECKPOINT_BYTES = 32 * 1024;
export const MAX_RECEIPT_SUMMARY_CHARS = 512;
export const DEFAULT_NODE_TIMEOUT_MS = 30_000;
export const DEFAULT_RUN_TIMEOUT_MS = 60_000;

const COMPACT_ID_BODY_LENGTH = 12;
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const SECRET_KEY_RE = /(?:^|_|-)(?:secret|token|password|passwd|api_?key|access_?key|private_?key|client_?secret|service_?role|authorization|cookie|credential|bearer|pat)(?:$|_|-)/i;
const SECRET_VALUE_PATTERNS = [
  /^Bearer\s+\S{10,}/i,
  /^gh[pousr]_[A-Za-z0-9_]{20,}$/,
  /^github_pat_[A-Za-z0-9_]{20,}$/,
  /^sk-[A-Za-z0-9_-]{20,}$/,
  /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/,
  /^-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function randomCompactBody() {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
    throw new Error('Secure randomness is required to generate workflow identifiers.');
  }
  const bytes = cryptoApi.getRandomValues(new Uint8Array(9));
  let output = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    output += BASE64URL[a >> 2];
    output += BASE64URL[((a & 3) << 4) | (b >> 4)];
    output += BASE64URL[((b & 15) << 2) | (c >> 6)];
    output += BASE64URL[c & 63];
  }
  return output;
}

function compactId(prefix, bodyFactory = randomCompactBody) {
  const body = bodyFactory();
  if (typeof body !== 'string' || body.length !== COMPACT_ID_BODY_LENGTH || !/^[A-Za-z0-9_-]+$/.test(body)) {
    throw new Error('Compact workflow identifier body must be 12 URL-safe characters.');
  }
  return prefix + body;
}

export function createTemporaryWorkflowId(bodyFactory) {
  return compactId(WORKFLOW_ID_PREFIX, bodyFactory);
}

export function createWorkflowRunId(bodyFactory) {
  return compactId(WORKFLOW_RUN_ID_PREFIX, bodyFactory);
}

export function createWorkflowCheckpointId(bodyFactory) {
  return compactId(WORKFLOW_CHECKPOINT_ID_PREFIX, bodyFactory);
}

export function isCompactWorkflowId(value) {
  return typeof value === 'string' && /^w_[A-Za-z0-9_-]{12}$/.test(value);
}

export function isCompactRunId(value) {
  return typeof value === 'string' && /^r_[A-Za-z0-9_-]{12}$/.test(value);
}

export function isCompactCheckpointId(value) {
  return typeof value === 'string' && /^c_[A-Za-z0-9_-]{12}$/.test(value);
}

export function isTemporaryWorkflowExpired(record, nowMs = Date.now()) {
  if (!record || record.kind !== 'temporary') return false;
  const expiresAtMs = Date.parse(record.expiresAt || '');
  return Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs;
}

function looksLikeRawSecretString(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < 12) return false;
  return SECRET_VALUE_PATTERNS.some((re) => re.test(trimmed));
}

function isSecretKeyName(key) {
  if (typeof key !== 'string') return false;
  if (/^(?:auth_?reference|secret_?ref|credential_?ref|token_?ref|secret_name|fmrl_authorization|source_account_authorization)$/i.test(key)) return false;
  return SECRET_KEY_RE.test(key);
}

export function containsEmbeddedCredentials(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return looksLikeRawSecretString(value);
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => containsEmbeddedCredentials(item, seen));
  }
  for (const [key, val] of Object.entries(value)) {
    if (isSecretKeyName(key) && val !== null && val !== undefined && String(val).trim() !== '') {
      return true;
    }
    if (containsEmbeddedCredentials(val, seen)) return true;
  }
  return false;
}

export function redactSecretFields(value, state = { redacted: false }, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (looksLikeRawSecretString(value)) {
      state.redacted = true;
      return '[REDACTED]';
    }
    return value;
  }
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactSecretFields(item, state, seen));
    }
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (isSecretKeyName(key)) {
        state.redacted = true;
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSecretFields(val, state, seen);
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function boundPayloadForCheckpoint(payload, maxBytes = MAX_CHECKPOINT_BYTES) {
  const redactionState = { redacted: false };
  const safeValue = redactSecretFields(payload, redactionState);
  let serialized;
  try {
    serialized = JSON.stringify(safeValue);
  } catch {
    serialized = JSON.stringify(String(safeValue));
  }
  const encoder = new TextEncoder();
  const bytes = encoder.encode(serialized ?? 'null').length;
  if (bytes <= maxBytes) {
    return {
      payload: safeValue,
      sizeBytes: bytes,
      truncated: false,
      redacted: redactionState.redacted,
    };
  }
  const previewLen = Math.max(64, Math.min(2048, Math.floor(maxBytes / 4)));
  const preview = (serialized || '').slice(0, previewLen);
  const bounded = {
    truncated: true,
    originalBytes: bytes,
    maxBytes,
    preview,
  };
  return {
    payload: bounded,
    sizeBytes: encoder.encode(JSON.stringify(bounded)).length,
    truncated: true,
    redacted: redactionState.redacted,
  };
}

export function summarizeBoundedValue(value, maxChars = MAX_RECEIPT_SUMMARY_CHARS) {
  if (value === undefined) return null;
  const redactionState = { redacted: false };
  const safe = redactSecretFields(value, redactionState);
  if (safe === null || typeof safe === 'boolean' || typeof safe === 'number') {
    return safe;
  }
  if (typeof safe === 'string') {
    return safe.length <= maxChars ? safe : `${safe.slice(0, maxChars)}… (${safe.length} chars)`;
  }
  let serialized;
  try {
    serialized = JSON.stringify(safe);
  } catch {
    serialized = String(safe);
  }
  if (serialized.length <= maxChars) {
    return safe;
  }
  return {
    truncated: true,
    type: Array.isArray(safe) ? 'array' : 'object',
    ...(Array.isArray(safe) ? { length: safe.length } : { keys: Object.keys(safe).slice(0, 12) }),
    preview: serialized.slice(0, maxChars),
  };
}

export function normalizeWorkflowTags(rawTags) {
  if (!Array.isArray(rawTags)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of rawTags) {
    const clean = String(raw ?? '').trim().toLowerCase().replace(/[^a-z0-9_.:-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

export function createTemporaryWorkflowRecord({
  ownerId,
  definition,
  nowMs = Date.now(),
  idFactory = createTemporaryWorkflowId,
}) {
  if (typeof ownerId !== 'string' || !ownerId.trim()) {
    throw new Error('A principal owner ID is required for a temporary workflow.');
  }
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    throw new Error('A workflow definition object is required.');
  }
  const id = idFactory();
  const createdAt = new Date(nowMs).toISOString();
  return {
    id,
    entityKind: WORKFLOW_ENTITY_KIND,
    kind: 'temporary',
    scope: 'temporary',
    ownerId,
    stickyNotes: Array.isArray(definition.stickyNotes) ? [...definition.stickyNotes] : [],
    annotations: Array.isArray(definition.annotations) ? [...definition.annotations] : [],
    dependencies: extractWorkflowDependencies(definition),
    mentionGrants: Array.isArray(definition.mentionGrants) ? [...definition.mentionGrants] : [],
    inputSchema: definition.inputSchema && typeof definition.inputSchema === 'object' ? definition.inputSchema : null,
    outputSchema: definition.outputSchema && typeof definition.outputSchema === 'object' ? definition.outputSchema : null,
    accessScope: typeof definition.accessScope === 'string' && definition.accessScope.trim() ? definition.accessScope.trim() : 'private',
    executionPermissions: Array.isArray(definition.executionPermissions) ? [...definition.executionPermissions] : [],
    graphSignature: computeWorkflowGraphSignature(definition),
    tags: normalizeWorkflowTags(definition.tags),
    definition,
    revision: 1,
    status: 'draft',
    createdAt,
    updatedAt: createdAt,
    expiresAt: new Date(nowMs + TEMPORARY_WORKFLOW_RETENTION_MS).toISOString(),
  };
}

export function createSavedWorkflowRecord({
  ownerId,
  definition,
  slug = null,
  scope = 'reusable',
  goalId = null,
  goalNodeId = null,
  provenance = null,
  nowMs = Date.now(),
  idFactory = createTemporaryWorkflowId,
}) {
  if (typeof ownerId !== 'string' || !ownerId.trim()) {
    throw new Error('A principal owner ID is required for a saved workflow.');
  }
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    throw new Error('A workflow definition object is required.');
  }
  const id = idFactory();
  const createdAt = new Date(nowMs).toISOString();
  return {
    id,
    entityKind: WORKFLOW_ENTITY_KIND,
    kind: 'saved',
    scope: WORKFLOW_SCOPE_KINDS.includes(scope) ? scope : 'reusable',
    ...(goalId ? { goalId } : {}),
    ...(goalNodeId ? { goalNodeId } : {}),
    ...(provenance ? { provenance } : {}),
    ownerId,
    stickyNotes: Array.isArray(definition.stickyNotes) ? [...definition.stickyNotes] : [],
    annotations: Array.isArray(definition.annotations) ? [...definition.annotations] : [],
    dependencies: extractWorkflowDependencies(definition),
    mentionGrants: Array.isArray(definition.mentionGrants) ? [...definition.mentionGrants] : [],
    inputSchema: definition.inputSchema && typeof definition.inputSchema === 'object' ? definition.inputSchema : null,
    outputSchema: definition.outputSchema && typeof definition.outputSchema === 'object' ? definition.outputSchema : null,
    accessScope: typeof definition.accessScope === 'string' && definition.accessScope.trim() ? definition.accessScope.trim() : 'private',
    executionPermissions: Array.isArray(definition.executionPermissions) ? [...definition.executionPermissions] : [],
    graphSignature: computeWorkflowGraphSignature(definition),
    deprecatedAt: null,
    deprecationReason: null,
    replacementWorkflowId: null,
    slug: slug || definition.slug || null,
    tags: normalizeWorkflowTags(definition.tags),
    definition,
    revision: 1,
    status: 'draft',
    createdAt,
    updatedAt: createdAt,
    expiresAt: null,
  };
}

export function applyWorkflowEdit({
  workflow,
  ownerId,
  patch,
  nowMs = Date.now(),
}) {
  if (!workflow || typeof workflow.id !== 'string') {
    throw new Error('A valid workflow record is required to edit.');
  }
  if (typeof ownerId !== 'string' || !ownerId.trim() || workflow.ownerId !== ownerId) {
    throw new Error('Workflow owner authorization failed.');
  }
  if (isTemporaryWorkflowExpired(workflow, nowMs)) {
    throw new Error('Temporary workflow has expired and can no longer be edited.');
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('An edit patch object is required.');
  }
  const prevDef = workflow.definition && typeof workflow.definition === 'object' ? workflow.definition : {};
  const nextDef = {
    ...prevDef,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.nodes !== undefined ? { nodes: patch.nodes } : {}),
    ...(patch.edges !== undefined ? { edges: patch.edges } : {}),
    ...(patch.outputNodeId !== undefined ? { outputNodeId: patch.outputNodeId } : {}),
    ...(patch.policy !== undefined ? { policy: patch.policy } : {}),
    ...(patch.inputSchema !== undefined ? { inputSchema: patch.inputSchema } : {}),
    ...(patch.outputSchema !== undefined ? { outputSchema: patch.outputSchema } : {}),
    ...(patch.definition && typeof patch.definition === 'object' ? patch.definition : {}),
  };
  const nextRevision = (Number.isInteger(workflow.revision) ? workflow.revision : 1) + 1;
  return {
    ...workflow,
    entityKind: WORKFLOW_ENTITY_KIND,
    ...(patch.stickyNotes !== undefined ? { stickyNotes: Array.isArray(patch.stickyNotes) ? [...patch.stickyNotes] : [] } : {}),
    ...(patch.annotations !== undefined ? { annotations: Array.isArray(patch.annotations) ? [...patch.annotations] : [] } : {}),
    dependencies: patch.dependencies !== undefined
      ? (Array.isArray(patch.dependencies) ? [...patch.dependencies] : [])
      : extractWorkflowDependencies(nextDef),
    ...(patch.mentionGrants !== undefined ? { mentionGrants: Array.isArray(patch.mentionGrants) ? [...patch.mentionGrants] : [] } : {}),
    ...(patch.inputSchema !== undefined ? { inputSchema: patch.inputSchema } : {}),
    ...(patch.outputSchema !== undefined ? { outputSchema: patch.outputSchema } : {}),
    ...(patch.accessScope !== undefined ? { accessScope: patch.accessScope } : {}),
    ...(patch.executionPermissions !== undefined ? { executionPermissions: Array.isArray(patch.executionPermissions) ? [...patch.executionPermissions] : [] } : {}),
    graphSignature: computeWorkflowGraphSignature(nextDef),
    definition: nextDef,
    revision: nextRevision,
    updatedAt: new Date(nowMs).toISOString(),
  };
}

export function createWorkflowRunRecord({
  workflow,
  ownerId,
  nowMs = Date.now(),
  idFactory = createWorkflowRunId,
}) {
  if (!workflow || typeof workflow.id !== 'string' || !workflow.id) {
    throw new Error('A workflow ID is required to create a run.');
  }
  if (typeof ownerId !== 'string' || !ownerId.trim()) {
    throw new Error('A principal owner ID is required to create a workflow run.');
  }
  if (workflow.ownerId && workflow.ownerId !== ownerId) {
    throw new Error('Workflow owner authorization failed.');
  }
  const startedAt = new Date(nowMs).toISOString();
  return {
    id: idFactory(),
    workflowId: workflow.id,
    workflowRevision: Number.isInteger(workflow.revision) ? workflow.revision : 1,
    definitionSnapshot: workflow.definition ? structuredCloneSafe(workflow.definition) : null,
    ownerId,
    status: 'queued',
    startedAt,
    updatedAt: startedAt,
    completedAt: null,
  };
}

export function createWorkflowCheckpointRecord({
  workflowId,
  runId,
  nodeId,
  phase,
  payload,
  ownerId = null,
  maxBytes = MAX_CHECKPOINT_BYTES,
  nowMs = Date.now(),
  idFactory = createWorkflowCheckpointId,
}) {
  if (!workflowId || !runId || !nodeId) {
    throw new Error('workflowId, runId, and nodeId are required for a checkpoint.');
  }
  if (phase !== 'input' && phase !== 'output') {
    throw new Error('Checkpoint phase must be input or output.');
  }
  const bounded = boundPayloadForCheckpoint(payload, maxBytes);
  return {
    id: idFactory(),
    workflowId,
    runId,
    ...(ownerId ? { ownerId } : {}),
    nodeId,
    phase,
    payload: bounded.payload,
    sizeBytes: bounded.sizeBytes,
    truncated: bounded.truncated,
    redacted: bounded.redacted,
    capturedAt: new Date(nowMs).toISOString(),
  };
}

function structuredCloneSafe(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

export const WORKFLOW_NODE_FIELD_ALIASES = Object.freeze({
  type: 'kind',
  config: 'input',
  category: 'capabilityCategory',
});

export function normalizeWorkflowNode(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
  let normalized = node;
  for (const [alias, canonical] of Object.entries(WORKFLOW_NODE_FIELD_ALIASES)) {
    if (!(alias in normalized)) continue;
    if (normalized === node) normalized = { ...node };
    if (normalized[canonical] === undefined && normalized[alias] !== undefined) {
      normalized[canonical] = normalized[alias];
    }
    delete normalized[alias];
  }
  return normalized;
}

export function normalizeWorkflowDefinition(definition) {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) return definition;
  if (!Array.isArray(definition.nodes)) return definition;
  return { ...definition, nodes: definition.nodes.map((node) => normalizeWorkflowNode(node)) };
}

export function validateWorkflowDefinition(definition, options = {}) {
  const errors = [];
  const warnings = [];
  const maxNodes = options.maxNodes ?? MAX_WORKFLOW_NODES;
  const maxEdges = options.maxEdges ?? MAX_WORKFLOW_EDGES;
  const maxFanOut = options.maxFanOut ?? MAX_WORKFLOW_FAN_OUT;
  const maxSubworkflowDepth = options.maxSubworkflowDepth ?? MAX_SUBWORKFLOW_DEPTH;
  const maxTotalNodes = options.maxTotalNodes ?? MAX_TOTAL_EXECUTION_NODES;
  const requireSubworkflowTargetsExist = Boolean(options.requireSubworkflowTargetsExist);
  const endpointResolver = typeof options.endpointResolver === 'function' ? options.endpointResolver : null;
  const adapterRegistry = options.adapterRegistry && typeof options.adapterRegistry.getByNodeKind === 'function'
    ? options.adapterRegistry
    : null;
  const knownWorkflowsById = options.knownWorkflowsById instanceof Map ? options.knownWorkflowsById : null;
  const selfWorkflowId = options.selfWorkflowId || definition?.id || null;

  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    return { valid: false, errors: ['Workflow definition must be an object.'], warnings, topologicalOrder: [], stats: { nodeCount: 0, edgeCount: 0 } };
  }

  if (containsEmbeddedCredentials(definition)) {
    errors.push('Workflow definition must not embed raw credentials or secret-bearing configuration.');
  }

  if (definition.kind === 'task') {
    errors.push('Workflow kind "task" has been removed; Capability Workflow is the sole executable work entity.');
  }
  if ('taskId' in definition || 'task_id' in definition || 'actions' in definition || 'actionList' in definition) {
    errors.push('Parallel legacy identity or numbered action-list fields (taskId, task_id, actions, actionList) are forbidden in Capability Workflows.');
  }

  const rawNodes = Array.isArray(definition.nodes) ? definition.nodes : [];
  const rawEdges = Array.isArray(definition.edges) ? definition.edges : [];

  if (rawNodes.length === 0) {
    errors.push('Workflow definition requires at least one node.');
  }
  if (rawNodes.length > maxNodes) {
    errors.push(`Workflow exceeds maximum node limit (${maxNodes}).`);
  }
  if (rawEdges.length > maxEdges) {
    errors.push(`Workflow exceeds maximum edge limit (${maxEdges}).`);
  }

  const validatePlacementObject = (placement, label) => {
    if (placement === undefined || placement === null) return;
    if (typeof placement !== 'object' || Array.isArray(placement)) {
      errors.push(`${label} placement must be an object.`);
      return;
    }
    if (placement.mode !== undefined && !WORKFLOW_PLACEMENT_MODES.includes(placement.mode)) {
      errors.push(`${label} placement.mode "${placement.mode}" is invalid. Allowed: ${WORKFLOW_PLACEMENT_MODES.join(', ')}.`);
    }
    if (placement.targetClass !== undefined && placement.targetClass !== null && !WORKFLOW_TARGET_CLASSES.includes(placement.targetClass)) {
      errors.push(`${label} placement.targetClass "${placement.targetClass}" is invalid.`);
    }
    if (placement.requiredCapabilities !== undefined && !Array.isArray(placement.requiredCapabilities)) {
      errors.push(`${label} placement.requiredCapabilities must be an array of strings.`);
    }
    if (placement.leaseSeconds !== undefined && (!Number.isFinite(placement.leaseSeconds) || placement.leaseSeconds < 10 || placement.leaseSeconds > 900)) {
      errors.push(`${label} placement.leaseSeconds must be between 10 and 900.`);
    }
    if (placement.maxAttempts !== undefined && (!Number.isInteger(placement.maxAttempts) || placement.maxAttempts < 1 || placement.maxAttempts > 5)) {
      errors.push(`${label} placement.maxAttempts must be an integer between 1 and 5.`);
    }
  };

  if (definition.policy && typeof definition.policy === 'object' && !Array.isArray(definition.policy)) {
    validatePlacementObject(definition.policy.placement, 'Workflow policy');
    if (definition.policy.maxParallelNodes !== undefined) {
      const mpn = definition.policy.maxParallelNodes;
      if (!Number.isInteger(mpn) || mpn < 1 || mpn > MAX_WORKFLOW_FAN_OUT) {
        errors.push(`Workflow policy.maxParallelNodes must be an integer between 1 and ${MAX_WORKFLOW_FAN_OUT}.`);
      }
    }
  }

  const nodeMap = new Map();
  for (let i = 0; i < rawNodes.length; i += 1) {
    const node = rawNodes[i];
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      errors.push(`Node at index ${i} must be an object.`);
      continue;
    }
    const id = typeof node.id === 'string' ? node.id.trim() : '';
    if (!id) {
      errors.push(`Node at index ${i} is missing a non-empty string id.`);
      continue;
    }
    if (nodeMap.has(id)) {
      errors.push(`Duplicate node id "${id}".`);
      continue;
    }
    nodeMap.set(id, node);

    for (const [alias, canonical] of Object.entries(WORKFLOW_NODE_FIELD_ALIASES)) {
      if (alias in node) {
        errors.push(`Node "${id}" uses legacy alias field "${alias}"; use canonical field "${canonical}" (normalize the definition before validation).`);
      }
    }

    const kind = node.kind || 'capability_endpoint';
    const registeredAdapter = adapterRegistry ? adapterRegistry.getByNodeKind(kind) : null;
    if (!WORKFLOW_NODE_KINDS.includes(kind) && !registeredAdapter) {
      errors.push(`Node "${id}" has unsupported kind "${kind}".`);
      continue;
    }
    if (node.moduleCategory !== undefined && !WORKFLOW_MODULE_CATEGORIES.includes(node.moduleCategory)) {
      errors.push(`Node "${id}" has invalid moduleCategory "${node.moduleCategory}". Allowed: ${WORKFLOW_MODULE_CATEGORIES.join(', ')}.`);
    }

    if (kind === REMOTE_WORKFLOW_NODE_KIND) {
      const rwCheck = validateRemoteWorkflowNode(node);
      if (!rwCheck.valid) {
        errors.push(...rwCheck.errors);
      }
    }

    if (node.checkpoints !== undefined) {
      if (!node.checkpoints || typeof node.checkpoints !== 'object' || Array.isArray(node.checkpoints)) {
        errors.push(`Node "${id}" checkpoints must be an object with optional boolean input/output flags.`);
      } else {
        if (node.checkpoints.input !== undefined && typeof node.checkpoints.input !== 'boolean') {
          errors.push(`Node "${id}" checkpoints.input must be a boolean.`);
        }
        if (node.checkpoints.output !== undefined && typeof node.checkpoints.output !== 'boolean') {
          errors.push(`Node "${id}" checkpoints.output must be a boolean.`);
        }
      }
    }

    if (node.timeoutMs !== undefined && (!Number.isFinite(node.timeoutMs) || node.timeoutMs < 100 || node.timeoutMs > 300_000)) {
      errors.push(`Node "${id}" timeoutMs must be between 100 and 300000.`);
    }

    validatePlacementObject(node.placement, `Node "${id}"`);

    if (kind === 'capability_endpoint') {
      const category = node.capabilityCategory || node.category || 'stock';
      if (!CAPABILITY_CATEGORIES.includes(category)) {
        errors.push(`Node "${id}" has invalid capabilityCategory "${category}". Allowed: stock, custom.`);
      }
      const capabilityId = typeof node.capabilityId === 'string' ? node.capabilityId.trim() : '';
      const endpointId = typeof node.endpointId === 'string' ? node.endpointId.trim() : '';
      if (!capabilityId) {
        errors.push(`Node "${id}" requires a distinct capabilityId.`);
      }
      if (!endpointId) {
        errors.push(`Node "${id}" requires a distinct endpointId.`);
      }
      if (capabilityId && endpointId && endpointResolver) {
        const resolved = endpointResolver({ category, capabilityId, endpointId });
        if (!resolved) {
          errors.push(`Node "${id}" references unknown ${category} capability endpoint "${capabilityId}/${endpointId}".`);
        } else if (resolved.status && resolved.status !== 'active') {
          errors.push(`Node "${id}" references inactive capability endpoint "${capabilityId}/${endpointId}" (status: ${resolved.status}).`);
        } else if (resolved.inputSchema && Array.isArray(resolved.inputSchema.required)) {
          const staticInput = node.input && typeof node.input === 'object' ? node.input : {};
          const bindings = node.inputBindings && typeof node.inputBindings === 'object' ? node.inputBindings : {};
          for (const reqField of resolved.inputSchema.required) {
            const hasStatic = Object.prototype.hasOwnProperty.call(staticInput, reqField);
            const hasBinding = Object.prototype.hasOwnProperty.call(bindings, reqField);
            const hasIncomingEdge = rawEdges.some((e) => e && e.target === id && (!e.targetField || e.targetField === reqField));
            if (!hasStatic && !hasBinding && !hasIncomingEdge) {
              warnings.push(`Node "${id}" may be missing required input field "${reqField}" unless supplied via runtime inputs.`);
            }
          }
        }
      }
    } else if (isWorkflowInvokeNode(node)) {
      const targetId = getTargetWorkflowId(node);
      const calleeRecord = knownWorkflowsById && targetId ? knownWorkflowsById.get(targetId) || null : null;
      const invokeValidation = validateWorkflowInvokeNode(node, { calleeWorkflow: calleeRecord });
      if (!invokeValidation.valid) {
        errors.push(...invokeValidation.errors);
      }
      if (invokeValidation.warnings.length > 0) {
        warnings.push(...invokeValidation.warnings);
      }
    } else if (kind === STORAGE_VOLUME_NODE_KIND) {
      const volValidation = validateStorageVolumeNode(node);
      if (!volValidation.valid) {
        errors.push(...volValidation.errors);
      }
    } else if (kind === HYDRA_DRIVE_NODE_KIND) {
      const hydraValidation = validateHydraDriveNode(node);
      if (!hydraValidation.valid) {
        errors.push(...hydraValidation.errors);
      }
    } else if (kind === FERNA_FURNACE_NODE_KIND) {
      const fernaValidation = validateFernaFurnaceNode(node);
      if (!fernaValidation.valid) {
        errors.push(...fernaValidation.errors);
      }
    } else if (kind === TERRA_BURROW_NODE_KIND) {
      const terraValidation = validateTerraBurrowNode(node);
      if (!terraValidation.valid) {
        errors.push(...terraValidation.errors);
      }
    } else if (kind === BRAIN_CONTEXT_NODE_KIND) {
      const brainValidation = validateBrainContextNode(node);
      if (!brainValidation.valid) {
        errors.push(...brainValidation.errors);
      }
    } else if (registeredAdapter && adapterRegistry) {
      const adapterRes = adapterRegistry.validateNode(node, { definition, edges: rawEdges });
      if (!adapterRes.valid) {
        errors.push(...adapterRes.errors);
      }
      if (adapterRes.warnings.length > 0) {
        warnings.push(...adapterRes.warnings);
      }
    }
  }

  const adjacency = new Map();
  const inDegree = new Map();
  for (const id of nodeMap.keys()) {
    adjacency.set(id, []);
    inDegree.set(id, 0);
  }

  for (let i = 0; i < rawEdges.length; i += 1) {
    const edge = rawEdges[i];
    if (!edge || typeof edge !== 'object' || Array.isArray(edge)) {
      errors.push(`Edge at index ${i} must be an object.`);
      continue;
    }
    const source = typeof edge.source === 'string' ? edge.source.trim() : '';
    const target = typeof edge.target === 'string' ? edge.target.trim() : '';
    if (!source || !target) {
      errors.push(`Edge at index ${i} requires source and target node IDs.`);
      continue;
    }
    if (!nodeMap.has(source)) {
      errors.push(`Edge at index ${i} references unknown source node "${source}".`);
      continue;
    }
    if (!nodeMap.has(target)) {
      errors.push(`Edge at index ${i} references unknown target node "${target}".`);
      continue;
    }
    if (source === target) {
      errors.push(`Edge at index ${i} creates a self-loop on node "${source}".`);
      continue;
    }
    const portCheck = validateWorkflowPortCompatibility(nodeMap.get(source), nodeMap.get(target));
    if (!portCheck.compatible && portCheck.warning) {
      warnings.push(portCheck.warning);
    }
    adjacency.get(source).push(target);
    inDegree.set(target, (inDegree.get(target) || 0) + 1);
  }

  for (const [sourceId, targets] of adjacency.entries()) {
    if (targets.length > maxFanOut) {
      errors.push(`Node "${sourceId}" exceeds maximum fan-out limit (${maxFanOut}); found ${targets.length} outgoing edges.`);
    }
  }

  // Validate fan-in targetField ambiguity: reject duplicate edges targeting the same scalar field
  // unless the field is an explicit collection target or opts in via mergeStrategy/fanInMode.
  const fanInTargetMap = new Map();
  for (let i = 0; i < rawEdges.length; i += 1) {
    const edge = rawEdges[i];
    if (!edge || typeof edge !== 'object' || Array.isArray(edge)) continue;
    const source = typeof edge.source === 'string' ? edge.source.trim() : '';
    const target = typeof edge.target === 'string' ? edge.target.trim() : '';
    const targetField = typeof edge.targetField === 'string' ? edge.targetField.trim() : '';
    if (!source || !target || !targetField || !nodeMap.has(target)) continue;
    const key = `${target}::${targetField}`;
    if (!fanInTargetMap.has(key)) fanInTargetMap.set(key, []);
    fanInTargetMap.get(key).push({ source, edge });
  }
  const collectionFieldSet = new Set(FAN_IN_COLLECTION_TARGET_FIELDS);
  for (const [key, list] of fanInTargetMap.entries()) {
    if (list.length <= 1) continue;
    const [targetId, targetField] = key.split('::');
    const targetNode = nodeMap.get(targetId);
    const allowsCollect =
      collectionFieldSet.has(targetField) ||
      targetNode?.fanInMode === 'collect' ||
      targetNode?.input?.fanInMode === 'collect' ||
      list.some((item) => item.edge?.mergeStrategy === 'array');
    if (!allowsCollect) {
      const sources = list.map((item) => item.source).join(', ');
      errors.push(
        `Node "${targetId}" has ${list.length} incoming edges targeting scalar field "${targetField}" (${sources}). Use a collection targetField (e.g. contextInputs, context, items) or set mergeStrategy: "array" / fanInMode: "collect".`,
      );
    }
  }

  for (const [id, node] of nodeMap.entries()) {
    if (node.inputBindings && typeof node.inputBindings === 'object') {
      for (const [field, binding] of Object.entries(node.inputBindings)) {
        if (binding && typeof binding === 'object' && typeof binding.fromNode === 'string') {
          if (!nodeMap.has(binding.fromNode)) {
            errors.push(`Node "${id}" inputBinding "${field}" references unknown node "${binding.fromNode}".`);
          }
        }
      }
    }
  }

  if (definition.outputNodeId && !nodeMap.has(definition.outputNodeId)) {
    errors.push(`outputNodeId "${definition.outputNodeId}" does not match any node in the workflow.`);
  }

  const queue = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  const topologicalOrder = [];
  while (queue.length > 0) {
    const current = queue.shift();
    topologicalOrder.push(current);
    for (const next of adjacency.get(current) || []) {
      const nextDeg = (inDegree.get(next) || 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (topologicalOrder.length !== nodeMap.size && nodeMap.size > 0) {
    errors.push('Workflow graph contains a dependency cycle.');
  }

  if (definition.inputSchema !== undefined && (definition.inputSchema === null || typeof definition.inputSchema !== 'object' || Array.isArray(definition.inputSchema))) {
    errors.push('Workflow definition inputSchema must be an object.');
  }
  if (definition.outputSchema !== undefined && (definition.outputSchema === null || typeof definition.outputSchema !== 'object' || Array.isArray(definition.outputSchema))) {
    errors.push('Workflow definition outputSchema must be an object.');
  }

  const transitiveGraph = validateTransitiveWorkflowGraph({
    rootWorkflowId: selfWorkflowId,
    rootDefinition: definition,
    knownWorkflowsById: knownWorkflowsById || new Map(),
    maxDepth: maxSubworkflowDepth,
    maxTotalNodes,
    requireTargetsExist: requireSubworkflowTargetsExist,
  });
  if (!transitiveGraph.valid) {
    errors.push(...transitiveGraph.errors);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    topologicalOrder,
    transitiveGraph,
    stats: {
      nodeCount: nodeMap.size,
      edgeCount: rawEdges.length,
      maxNestedDepth: transitiveGraph.maxObservedDepth,
      estimatedTotalNodes: transitiveGraph.estimatedTotalNodes,
    },
  };
}

function detectSubworkflowCycle(workflowId, visited, knownWorkflowsById, depth, maxDepth) {
  if (visited.has(workflowId)) {
    return `Sub-workflow cycle detected involving "${workflowId}".`;
  }
  if (depth > maxDepth) {
    return `Sub-workflow nesting exceeds maximum depth (${maxDepth}).`;
  }
  const target = knownWorkflowsById.get(workflowId);
  if (!target) return null;
  const def = target.definition || target;
  const nodes = Array.isArray(def?.nodes) ? def.nodes : [];
  const nextVisited = new Set(visited);
  nextVisited.add(workflowId);
  for (const node of nodes) {
    if (node?.kind === 'sub_workflow' && typeof node.subWorkflowId === 'string') {
      const err = detectSubworkflowCycle(node.subWorkflowId, nextVisited, knownWorkflowsById, depth + 1, maxDepth);
      if (err) return err;
    }
  }
  return null;
}

export function buildBoundedExecutionReceipt({
  workflow,
  run,
  nodeSummaries = [],
  finalOutput = undefined,
  checkpoints = [],
  failure = null,
  distributed = null,
  fmrl = null,
  callProvenance = null,
  nestedRuns = null,
  budget = null,
  resolvedRevisions = null,
}) {
  const startedMs = Date.parse(run.startedAt || '');
  const completedMs = run.completedAt ? Date.parse(run.completedAt) : Date.now();
  const durationMs = Number.isFinite(startedMs) && Number.isFinite(completedMs)
    ? Math.max(0, completedMs - startedMs)
    : 0;

  return {
    entityKind: WORKFLOW_ENTITY_KIND,
    workflowId: workflow.id,
    runId: run.id,
    workflowKind: workflow.kind || 'temporary',
    ...(workflow.scope ? { workflowScope: workflow.scope } : {}),
    ...(workflow.provenance ? { provenance: workflow.provenance } : {}),
    workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
    status: run.status,
    steps: nodeSummaries.map((step) => ({
      nodeId: step.nodeId,
      kind: step.kind,
      ...(step.moduleCategory ? { moduleCategory: step.moduleCategory } : {}),
      ...(step.capabilityId ? { capabilityId: step.capabilityId } : {}),
      ...(step.endpointId ? { endpointId: step.endpointId } : {}),
      ...(step.targetWorkflowId ? { targetWorkflowId: step.targetWorkflowId } : {}),
      ...(step.calleeRunId ? { calleeRunId: step.calleeRunId } : {}),
      ...(Number.isInteger(step.calleeRevision) ? { calleeRevision: step.calleeRevision } : {}),
      status: step.status,
      durationMs: step.durationMs ?? 0,
      ...(step.placement ? { placement: step.placement } : {}),
      ...(step.dispatchId ? { dispatchId: step.dispatchId } : {}),
      ...(step.workerId ? { workerId: step.workerId } : {}),
      ...(step.targetClass ? { targetClass: step.targetClass } : {}),
      ...(Number.isInteger(step.attempt) ? { attempt: step.attempt } : {}),
      ...(step.error ? { error: String(step.error).slice(0, 240) } : {}),
    })),
    finalOutputSummary: summarizeBoundedValue(finalOutput),
    checkpoints: checkpoints.map((cp) => ({
      checkpointId: cp.id,
      nodeId: cp.nodeId,
      phase: cp.phase,
      sizeBytes: cp.sizeBytes ?? 0,
      truncated: Boolean(cp.truncated),
      redacted: Boolean(cp.redacted),
      capturedAt: cp.capturedAt,
    })),
    failure: failure
      ? {
          nodeId: failure.nodeId || null,
          code: failure.code || 'NODE_EXECUTION_FAILED',
          message: String(failure.message || 'Workflow execution failed.').slice(0, 300),
        }
      : null,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    durationMs,
    expiresAt: workflow.expiresAt ?? null,
    ...(callProvenance ? { callProvenance } : {}),
    ...(Array.isArray(nestedRuns) && nestedRuns.length > 0 ? { nestedRuns } : {}),
    ...(budget ? { budget } : {}),
    ...(resolvedRevisions && Object.keys(resolvedRevisions).length > 0 ? { resolvedRevisions } : {}),
    ...(distributed ? { distributed } : {}),
    ...(fmrl ? { fmrl } : {}),
  };
}

const NESTED_WORKFLOW_NODE_KINDS = new Set([
  'workflow_invoke',
  'sub_workflow',
  'nested_workflow',
  'subworkflow',
  'workflow_ref',
]);

function extractNestedWorkflowTargetId(node) {
  return node?.targetWorkflowId || node?.subWorkflowId || node?.workflowId || node?.target_workflow_id || null;
}

export function extractWorkflowDependencies(definition) {
  const explicit = Array.isArray(definition?.dependencies) ? definition.dependencies : [];
  const deps = new Set();
  for (const d of explicit) {
    if (typeof d === 'string' && d.trim()) deps.add(d.trim());
  }
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const kind = String(node.kind || '');
    if (NESTED_WORKFLOW_NODE_KINDS.has(kind)) {
      const targetId = extractNestedWorkflowTargetId(node);
      if (typeof targetId === 'string' && targetId.trim()) {
        deps.add(`workflow:${targetId.trim()}`);
      }
    } else if (kind === REMOTE_WORKFLOW_NODE_KIND) {
      const worker = String(node.workerId || node.targetWorkerId || node.input?.workerId || 'dynamic').trim();
      const target = String(
        node.workflowName || node.remoteWorkflowName || node.sourceWorkflowId || node.input?.workflowName || node.operation || node.input?.operation || 'remote'
      ).trim();
      deps.add(`remote_workflow:${worker}:${target}`);
    } else if (kind === 'capability_endpoint' && node.endpointId) {
      const cap = node.capabilityId || 'stock';
      deps.add(`capability:${cap}/${node.endpointId}`);
    } else if (node.operation && kind) {
      deps.add(`module:${kind}/${node.operation}`);
    }
  }
  return Array.from(deps).sort();
}

export function extractSubworkflowIds(definition) {
  const ids = new Set();
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const kind = String(node.kind || '');
    if (NESTED_WORKFLOW_NODE_KINDS.has(kind)) {
      const targetId = extractNestedWorkflowTargetId(node);
      if (typeof targetId === 'string' && targetId.trim()) ids.add(targetId.trim());
    }
  }
  return Array.from(ids).sort();
}

function stableHashHex(text) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function computeWorkflowGraphSignature(definition) {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    return 'wf_sig_empty';
  }
  const nodes = Array.isArray(definition.nodes) ? definition.nodes : [];
  const edges = Array.isArray(definition.edges) ? definition.edges : [];
  const idMap = new Map();
  const canonicalNodes = nodes
    .filter((n) => n && typeof n === 'object')
    .map((n) => {
      const kind = String(n.kind || '');
      const key = JSON.stringify({
        kind,
        capabilityId: n.capabilityId || null,
        endpointId: n.endpointId || null,
        operation: n.operation || n.input?.operation || null,
        workflowId: extractNestedWorkflowTargetId(n),
        workerId: kind === REMOTE_WORKFLOW_NODE_KIND ? (n.workerId || n.targetWorkerId || n.input?.workerId || null) : null,
        remoteWorkflowName: kind === REMOTE_WORKFLOW_NODE_KIND ? (n.workflowName || n.remoteWorkflowName || n.input?.workflowName || null) : null,
        expression: n.expression || n.condition || null,
      });
      return { origId: String(n.id || ''), key };
    })
    .sort((a, b) => a.key.localeCompare(b.key) || a.origId.localeCompare(b.origId));

  canonicalNodes.forEach((entry, idx) => {
    idMap.set(entry.origId, `n${idx}`);
  });

  const canonicalEdges = edges
    .filter((e) => e && typeof e === 'object')
    .map((e) => JSON.stringify({
      from: idMap.get(String(e.from || e.source || '')) || '?',
      to: idMap.get(String(e.to || e.target || '')) || '?',
      fromField: e.fromField || e.sourceHandle || null,
      toField: e.toField || e.targetHandle || null,
      when: e.when || e.condition || null,
    }))
    .sort();

  const payload = JSON.stringify({
    nodes: canonicalNodes.map((n) => n.key),
    edges: canonicalEdges,
  });
  return `wf_sig_${stableHashHex(payload)}`;
}

export function findEquivalentWorkflowMatches(candidateDefinition, existingWorkflows = [], options = {}) {
  const { minOverlapScore = 0.6, maxResults = 5, excludeWorkflowId = null } = options;
  if (!candidateDefinition || typeof candidateDefinition !== 'object') return [];
  const candidateSig = computeWorkflowGraphSignature(candidateDefinition);
  const candidateDeps = new Set(extractWorkflowDependencies(candidateDefinition));
  const matches = [];

  for (const wf of existingWorkflows) {
    if (!wf || typeof wf !== 'object') continue;
    if (excludeWorkflowId && wf.id === excludeWorkflowId) continue;
    if (wf.kind !== 'saved') continue;
    if (wf.status === 'deprecated' || wf.deprecatedAt) continue;
    const scope = wf.scope || 'reusable';
    if (scope !== 'reusable') continue;

    const wfSig = wf.graphSignature || (wf.definition ? computeWorkflowGraphSignature(wf.definition) : null);
    if (wfSig && wfSig === candidateSig && candidateSig !== 'wf_sig_empty') {
      matches.push({
        workflowId: wf.id,
        name: wf.name || wf.definition?.name || wf.id,
        slug: wf.slug ?? null,
        revision: wf.revision ?? 1,
        matchType: 'exact_graph',
        score: 1.0,
        graphSignature: wfSig,
        tags: normalizeWorkflowTags(wf.tags || wf.definition?.tags),
      });
      continue;
    }

    const wfDeps = new Set(Array.isArray(wf.dependencies) ? wf.dependencies : extractWorkflowDependencies(wf.definition));
    if (candidateDeps.size > 0 && wfDeps.size > 0) {
      let intersection = 0;
      for (const dep of candidateDeps) {
        if (wfDeps.has(dep)) intersection += 1;
      }
      const union = candidateDeps.size + wfDeps.size - intersection;
      const jaccard = union > 0 ? intersection / union : 0;
      if (jaccard >= minOverlapScore) {
        matches.push({
          workflowId: wf.id,
          name: wf.name || wf.definition?.name || wf.id,
          slug: wf.slug ?? null,
          revision: wf.revision ?? 1,
          matchType: 'high_overlap',
          score: Number(jaccard.toFixed(3)),
          graphSignature: wfSig,
          tags: normalizeWorkflowTags(wf.tags || wf.definition?.tags),
        });
      }
    }
  }

  return matches
    .sort((a, b) => b.score - a.score || (a.matchType === 'exact_graph' ? -1 : 1))
    .slice(0, maxResults);
}

export function applyWorkflowDeprecation({
  workflow,
  ownerId,
  reason = '',
  replacementWorkflowId = null,
  nowMs = Date.now(),
}) {
  if (!workflow || typeof workflow.id !== 'string') {
    throw new Error('A valid workflow record is required to deprecate.');
  }
  if (typeof ownerId !== 'string' || !ownerId.trim() || workflow.ownerId !== ownerId) {
    throw new Error('Workflow owner authorization failed.');
  }
  const nowIso = new Date(nowMs).toISOString();
  const nextRevision = (Number.isInteger(workflow.revision) ? workflow.revision : 1) + 1;
  return {
    ...workflow,
    status: 'deprecated',
    deprecatedAt: nowIso,
    deprecationReason: typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 500) : null,
    replacementWorkflowId: typeof replacementWorkflowId === 'string' && replacementWorkflowId.trim() ? replacementWorkflowId.trim() : null,
    revision: nextRevision,
    updatedAt: nowIso,
  };
}
