/**
 * ATAX 3.0 Techne Core — Canonical Workflow Model, Module Adapter Extension Contract,
 * Typed Nested Workflow Invocation, Transitive Cycle Prevention, and Goal-Scoped Instance Semantics.
 *
 * Runtime-agnostic (Cloudflare Workers + Node + Browser).
 *
 * Naming & Migration Strategy:
 *  - Public canonical executable artifact is "Workflow" (entityKind: 'workflow').
 *  - Legacy "Capability Workflow" identifiers ('capability_workflow', 'sub_workflow')
 *    remain accepted as backward-compatible aliases during normalization and migration.
 *  - Capabilities are exposed as Techne-category graph nodes ('capability_endpoint');
 *    saved Workflows are invoked as Techne-category graph nodes ('workflow_invoke', alias 'sub_workflow').
 */

export const WORKFLOW_ENTITY_KIND = 'workflow';
export const LEGACY_CAPABILITY_WORKFLOW_ENTITY_KIND = 'capability_workflow';
export const GOAL_WORKFLOW_NODE_TYPE = 'workflow_node';

export const WORKFLOW_INVOKE_NODE_KIND = 'workflow_invoke';
export const LEGACY_SUBWORKFLOW_NODE_KIND = 'sub_workflow';

export const WORKFLOW_SCOPE_KINDS = Object.freeze([
  'temporary',
  'reusable',
  'goal_instance',
]);

export const WORKFLOW_MODULE_CATEGORIES = Object.freeze([
  'techne',
  'neura',
  'hydra',
  'ferna',
  'terra',
  'agora',
]);

export const WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION = 1;

export const MAX_TOTAL_EXECUTION_NODES = 256;
export const HARD_MAX_NESTING_DEPTH = 8;
export const DEFAULT_MAX_NESTING_DEPTH = 4;

export const PORT_PRIMITIVE_TYPES = Object.freeze([
  'any',
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'array',
  'null',
]);

/**
 * Default mapping from built-in graph node kinds to ATAX 3.0 module categories.
 * Only actual supported node kinds present in the codebase are listed here.
 */
export const BUILT_IN_NODE_KIND_TO_CATEGORY = Object.freeze({
  capability_endpoint: 'techne',
  [WORKFLOW_INVOKE_NODE_KIND]: 'techne',
  [LEGACY_SUBWORKFLOW_NODE_KIND]: 'techne',
  branch: 'techne',
  eval: 'techne',
  script: 'techne',
  storage_volume: 'hydra',
  hydra_drive: 'hydra',
  ferna_furnace: 'ferna',
  terra_burrow: 'terra',
  brain_context: 'neura',
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function cloneSafe(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

export function isWorkflowEntityKind(value) {
  return value === WORKFLOW_ENTITY_KIND || value === LEGACY_CAPABILITY_WORKFLOW_ENTITY_KIND;
}

export function isWorkflowInvokeNode(node) {
  if (!isObj(node)) return false;
  const kind = node.kind || 'capability_endpoint';
  return kind === WORKFLOW_INVOKE_NODE_KIND || kind === LEGACY_SUBWORKFLOW_NODE_KIND;
}

export function getTargetWorkflowId(node) {
  if (!isObj(node)) return '';
  const raw = node.targetWorkflowId ?? node.subWorkflowId ?? node.workflowId ?? '';
  return typeof raw === 'string' ? raw.trim() : '';
}

export function resolveNodeModuleCategory(node, adapterRegistry = null) {
  if (!isObj(node)) return null;
  if (typeof node.moduleCategory === 'string' && WORKFLOW_MODULE_CATEGORIES.includes(node.moduleCategory)) {
    return node.moduleCategory;
  }
  const kind = node.kind || 'capability_endpoint';
  if (adapterRegistry && typeof adapterRegistry.getByNodeKind === 'function') {
    const adapter = adapterRegistry.getByNodeKind(kind);
    if (adapter?.category) return adapter.category;
  }
  return BUILT_IN_NODE_KIND_TO_CATEGORY[kind] || null;
}

/**
 * Stable extension-point registry for module-category graph node adapters
 * (Techne, Neura, Hydra, Ferna, Terra, Agora).
 *
 * Adapter contract shape:
 * {
 *   contractVersion?: 1,
 *   category: 'techne' | 'neura' | 'hydra' | 'ferna' | 'terra' | 'agora',
 *   nodeKinds: string[],
 *   operations?: Record<string, string[]>,
 *   portSpec?: Record<string, { emits: string[], accepts: string[] }>,
 *   validateNode?: (node, ctx) => { valid: boolean, errors: string[], warnings?: string[] },
 *   executeNode?: async ({ node, nodeInput, principal, db, env, fetcher, context, signal, invokeTool }) => any,
 * }
 */
export function createWorkflowNodeAdapterRegistry(initialAdapters = []) {
  const byNodeKind = new Map();
  const adapters = [];

  function register(adapter, { override = false } = {}) {
    if (!isObj(adapter)) {
      throw new TypeError('Workflow module node adapter must be an object.');
    }
    const category = typeof adapter.category === 'string' ? adapter.category.trim().toLowerCase() : '';
    if (!WORKFLOW_MODULE_CATEGORIES.includes(category)) {
      throw new TypeError(
        `Adapter category "${adapter.category}" is invalid. Expected one of: ${WORKFLOW_MODULE_CATEGORIES.join(', ')}.`
      );
    }
    const nodeKinds = Array.isArray(adapter.nodeKinds)
      ? adapter.nodeKinds.map((k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean)
      : [];
    if (nodeKinds.length === 0) {
      throw new TypeError(`Adapter for category "${category}" must declare at least one nodeKind.`);
    }
    if (adapter.validateNode !== undefined && typeof adapter.validateNode !== 'function') {
      throw new TypeError(`Adapter for category "${category}" validateNode must be a function.`);
    }
    if (adapter.executeNode !== undefined && typeof adapter.executeNode !== 'function') {
      throw new TypeError(`Adapter for category "${category}" executeNode must be a function.`);
    }

    for (const kind of nodeKinds) {
      if (byNodeKind.has(kind) && !override) {
        throw new Error(
          `Node kind "${kind}" is already registered by category "${byNodeKind.get(kind).category}".`
        );
      }
    }

// __NEXT_CHUNK__
