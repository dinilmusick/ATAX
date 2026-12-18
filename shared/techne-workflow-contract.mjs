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

    const normalized = Object.freeze({
      contractVersion: adapter.contractVersion ?? WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
      category,
      nodeKinds: Object.freeze([...nodeKinds]),
      operations: isObj(adapter.operations) ? cloneSafe(adapter.operations) : {},
      portSpec: isObj(adapter.portSpec) ? cloneSafe(adapter.portSpec) : {},
      validateNode: adapter.validateNode || null,
      executeNode: adapter.executeNode || null,
    });

    adapters.push(normalized);
    for (const kind of nodeKinds) {
      byNodeKind.set(kind, normalized);
    }
    return normalized;
  }

  function unregister(nodeKind) {
    return byNodeKind.delete(nodeKind);
  }

  function getByNodeKind(nodeKind) {
    return byNodeKind.get(nodeKind) || null;
  }

  function hasNodeKind(nodeKind) {
    return byNodeKind.has(nodeKind);
  }

  function listNodeKinds() {
    return Array.from(byNodeKind.keys());
  }

  function listByCategory(category) {
    const clean = String(category || '').trim().toLowerCase();
    return adapters.filter((a) => a.category === clean);
  }

  function validateNode(node, ctx = {}) {
    const kind = node?.kind || 'capability_endpoint';
    const adapter = byNodeKind.get(kind);
    if (!adapter || !adapter.validateNode) {
      return { handled: false, valid: true, errors: [], warnings: [] };
    }
    const res = adapter.validateNode(node, ctx) || { valid: true, errors: [] };
    return {
      handled: true,
      valid: Boolean(res.valid),
      errors: Array.isArray(res.errors) ? res.errors : [],
      warnings: Array.isArray(res.warnings) ? res.warnings : [],
    };
  }

  function describeCatalog() {
    const byCategory = {};
    for (const cat of WORKFLOW_MODULE_CATEGORIES) {
      byCategory[cat] = {
        category: cat,
        nodeKinds: [],
        operations: {},
        portSpec: {},
      };
    }
    for (const [kind, cat] of Object.entries(BUILT_IN_NODE_KIND_TO_CATEGORY)) {
      if (byCategory[cat] && !byCategory[cat].nodeKinds.includes(kind)) {
        byCategory[cat].nodeKinds.push(kind);
      }
    }
    for (const adapter of adapters) {
      const entry = byCategory[adapter.category];
      if (!entry) continue;
      for (const kind of adapter.nodeKinds) {
        if (!entry.nodeKinds.includes(kind)) entry.nodeKinds.push(kind);
      }
      Object.assign(entry.operations, adapter.operations);
      Object.assign(entry.portSpec, adapter.portSpec);
    }
    return {
      contractVersion: WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
      categories: byCategory,
    };
  }

  for (const adapter of Array.isArray(initialAdapters) ? initialAdapters : []) {
    register(adapter);
  }

  return {
    register,
    unregister,
    getByNodeKind,
    hasNodeKind,
    listNodeKinds,
    listByCategory,
    validateNode,
    describeCatalog,
  };
}

/**
 * Lightweight runtime type checker for typed Workflow input/output ports and mappings.
 */
export function matchesPortType(value, expectedType) {
  if (!expectedType || expectedType === 'any') return true;
  if (expectedType === 'null') return value === null;
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return isObj(value);
  if (expectedType === 'integer') return Number.isInteger(value);
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (expectedType === 'string') return typeof value === 'string';
  if (expectedType === 'boolean') return typeof value === 'boolean';
  return true;
}

export function validateValueAgainstPortSchema(value, schema, label = 'value') {
  const errors = [];
  if (!isObj(schema)) return { valid: true, errors };

  if (schema.type && !matchesPortType(value, schema.type)) {
    errors.push(`${label} expected type "${schema.type}", received "${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}".`);
    return { valid: false, errors };
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${label} value is not in allowed enum [${schema.enum.join(', ')}].`);
  }

  if (isObj(value)) {
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, req) || value[req] === undefined) {
          errors.push(`${label} is missing required field "${req}".`);
        }
      }
    }
    if (isObj(schema.properties)) {
      for (const [prop, propSchema] of Object.entries(schema.properties)) {
        if (Object.prototype.hasOwnProperty.call(value, prop) && value[prop] !== undefined) {
          const nested = validateValueAgainstPortSchema(value[prop], propSchema, `${label}.${prop}`);
          if (!nested.valid) errors.push(...nested.errors);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function readNestedPath(root, pathStr) {
  if (pathStr === undefined || pathStr === null || pathStr === '' || pathStr === '$') return root;
  const parts = String(pathStr).split('.').filter(Boolean);
  let cur = root;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') return undefined;
    cur = cur[part];
  }
  return cur;
}

// __NEXT_CHUNK__
