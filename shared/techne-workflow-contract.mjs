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

export const PUBLIC_MCP_WORKFLOW_TOOL_NAME = 'atax_workflow';
export const SINGLE_MCP_WORKFLOW_OPERATIONS = Object.freeze([
  'operations.list',
  'discover',
  'compose',
  'validate',
  'execute',
  'inspect',
  'edit',
  'rerun',
  'resume',
  'cancel',
  'checkpoint',
  'history',
  'save',
]);
export const SINGLE_MCP_EXTENDED_OPERATIONS = Object.freeze([
  'instantiate_for_goal',
  'save_back_to_preset',
  'reconcile_stale',
  'cleanup_expired',
  'session.brain.options',
  'session.brain.select',
  'session.context.get',
]);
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
  neura_brain_context: 'neura',
  neura_model_rank: 'neura',
  neura_llm_inference: 'neura',
  neura_intelligence: 'neura',
  agora_message: 'agora',
  agora_approval: 'agora',
  work_socket: 'techne',
  techne_core: 'techne',
  techne_deployment: 'techne',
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

/**
 * Applies typed inputMapping or outputMapping for a nested Workflow invocation.
 * Each mapping entry maps targetKey -> string sourcePath OR
 * { source?: string, type?: string, required?: boolean, default?: any }.
 */
export function applyTypedPortMapping({
  mapping,
  sourceData,
  fallbackData = undefined,
  direction = 'input',
  nodeId = 'workflow_invoke',
}) {
  if (!isObj(mapping) || Object.keys(mapping).length === 0) {
    return fallbackData !== undefined ? fallbackData : sourceData;
  }

  const out = {};
  const errors = [];

  for (const [targetKey, spec] of Object.entries(mapping)) {
    let sourcePath = targetKey;
    let expectedType = 'any';
    let required = false;
    let hasDefault = false;
    let defaultValue;

    if (typeof spec === 'string') {
      sourcePath = spec;
    } else if (isObj(spec)) {
      if (typeof spec.source === 'string' && spec.source.trim()) sourcePath = spec.source.trim();
      else if (typeof spec.from === 'string' && spec.from.trim()) sourcePath = spec.from.trim();
      if (typeof spec.type === 'string' && spec.type.trim()) expectedType = spec.type.trim();
      required = Boolean(spec.required);
      if (Object.prototype.hasOwnProperty.call(spec, 'default')) {
        hasDefault = true;
        defaultValue = spec.default;
      }
    } else {
      errors.push(`Node "${nodeId}" ${direction}Mapping.${targetKey} must be a path string or mapping descriptor.`);
      continue;
    }

    let val = readNestedPath(sourceData, sourcePath);
    if (val === undefined && hasDefault) {
      val = cloneSafe(defaultValue);
    }

    if (val === undefined) {
      if (required) {
        errors.push(`Node "${nodeId}" ${direction}Mapping.${targetKey} (from "${sourcePath}") is required but missing.`);
      }
      continue;
    }

    if (!matchesPortType(val, expectedType)) {
      errors.push(
        `Node "${nodeId}" ${direction}Mapping.${targetKey} expected type "${expectedType}", received "${val === null ? 'null' : Array.isArray(val) ? 'array' : typeof val}".`
      );
      continue;
    }

    out[targetKey] = val;
  }

  if (errors.length > 0) {
    const err = new Error(errors.join(' '));
    err.code = direction === 'output' ? 'WORKFLOW_OUTPUT_MAPPING_ERROR' : 'WORKFLOW_INPUT_MAPPING_ERROR';
    err.mappingErrors = errors;
    throw err;
  }

  return out;
}

export function validateWorkflowInvokeNode(node, { calleeWorkflow = null } = {}) {
  const errors = [];
  const warnings = [];
  if (!isObj(node)) {
    return { valid: false, errors: ['Workflow invocation node must be an object.'], warnings };
  }
  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  const targetId = getTargetWorkflowId(node);
  if (!targetId) {
    errors.push(`Workflow invocation node "${id}" requires targetWorkflowId (or subWorkflowId).`);
  }

  if (node.pinnedRevision !== undefined && node.pinnedRevision !== null) {
    if (!Number.isInteger(node.pinnedRevision) || node.pinnedRevision < 1) {
      errors.push(`Workflow invocation node "${id}" pinnedRevision must be a positive integer or null.`);
    }
  }

  const validateMappingSpec = (mapping, label) => {
    if (mapping === undefined || mapping === null) return;
    if (!isObj(mapping)) {
      errors.push(`Workflow invocation node "${id}" ${label} must be an object.`);
      return;
    }
    for (const [k, spec] of Object.entries(mapping)) {
      if (typeof spec === 'string') continue;
      if (!isObj(spec)) {
        errors.push(`Workflow invocation node "${id}" ${label}.${k} must be a string path or descriptor object.`);
        continue;
      }
      if (spec.type !== undefined && !PORT_PRIMITIVE_TYPES.includes(spec.type)) {
        errors.push(`Workflow invocation node "${id}" ${label}.${k} has invalid port type "${spec.type}".`);
      }
    }
  };

  validateMappingSpec(node.inputMapping, 'inputMapping');
  validateMappingSpec(node.outputMapping, 'outputMapping');

  if (calleeWorkflow) {
    const calleeDef = calleeWorkflow.definition || calleeWorkflow;
    const calleeInputSchema = calleeDef?.inputSchema || null;
    if (isObj(calleeInputSchema) && isObj(calleeInputSchema.properties) && isObj(node.inputMapping)) {
      for (const [key, spec] of Object.entries(node.inputMapping)) {
        const declaredType = isObj(spec) ? spec.type : null;
        const calleeProp = calleeInputSchema.properties[key];
        if (declaredType && declaredType !== 'any' && calleeProp?.type && calleeProp.type !== 'any' && declaredType !== calleeProp.type) {
          errors.push(
            `Workflow invocation node "${id}" inputMapping.${key} type "${declaredType}" does not match callee inputSchema.${key} type "${calleeProp.type}".`
          );
        }
      }
    }
    const calleeOutputSchema = calleeDef?.outputSchema || null;
    if (isObj(calleeOutputSchema) && isObj(calleeOutputSchema.properties) && isObj(node.outputMapping)) {
      for (const [key, spec] of Object.entries(node.outputMapping)) {
        const declaredType = isObj(spec) ? spec.type : null;
        const srcPath = typeof spec === 'string' ? spec : (spec?.source || spec?.from || key);
        const topField = String(srcPath).split('.')[0];
        const calleeProp = calleeOutputSchema.properties[topField];
        if (declaredType && declaredType !== 'any' && calleeProp?.type && calleeProp.type !== 'any' && declaredType !== calleeProp.type) {
          errors.push(
            `Workflow invocation node "${id}" outputMapping.${key} type "${declaredType}" does not match callee outputSchema.${topField} type "${calleeProp.type}".`
          );
        }
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

/**
 * Extracts all nested Workflow references from a Workflow definition.
 */
export function extractReferencedWorkflows(definition) {
  const refs = [];
  if (!isObj(definition) || !Array.isArray(definition.nodes)) return refs;
  for (const node of definition.nodes) {
    if (!isWorkflowInvokeNode(node)) continue;
    const targetWorkflowId = getTargetWorkflowId(node);
    if (!targetWorkflowId) continue;
    refs.push({
      nodeId: typeof node.id === 'string' ? node.id.trim() : '',
      targetWorkflowId,
      pinnedRevision: Number.isInteger(node.pinnedRevision) ? node.pinnedRevision : null,
    });
  }
  return refs;
}

/**
 * Validates the full transitive Workflow dependency graph starting from a root definition.
 *
 * Detects:
 *  - Direct self-cycles (A -> A)
 *  - Indirect transitive cycles (A -> B -> C -> A, or B -> C -> B)
 *  - Cycles introduced by editing an existing callee (when knownWorkflowsById contains callers)
 *  - Excessive nesting depth (> maxDepth)
 *  - Excessive expanded transitive node count (> maxTotalNodes)
 *  - Missing referenced workflows (when requireTargetsExist is true)
 *
 * Returns { valid, errors, cyclePath, maxObservedDepth, estimatedTotalNodes, resolvedRevisions }.
 */
export function validateTransitiveWorkflowGraph({
  rootWorkflowId = null,
  rootDefinition,
  knownWorkflowsById = new Map(),
  maxDepth = DEFAULT_MAX_NESTING_DEPTH,
  maxTotalNodes = MAX_TOTAL_EXECUTION_NODES,
  requireTargetsExist = false,
}) {
  const errors = [];
  const resolvedRevisions = {};
  let cyclePath = null;
  let maxObservedDepth = 0;
  let estimatedTotalNodes = Array.isArray(rootDefinition?.nodes) ? rootDefinition.nodes.length : 0;

  const effectiveMaxDepth = Math.min(Math.max(1, Number(maxDepth) || DEFAULT_MAX_NESTING_DEPTH), HARD_MAX_NESTING_DEPTH);
  const effectiveMaxNodes = Math.max(1, Number(maxTotalNodes) || MAX_TOTAL_EXECUTION_NODES);

  const rootKey = typeof rootWorkflowId === 'string' && rootWorkflowId.trim() ? rootWorkflowId.trim() : '__root__';

  function dfs(currentId, currentDef, path, depth) {
    if (depth > maxObservedDepth) maxObservedDepth = depth;
    const refs = extractReferencedWorkflows(currentDef);
    for (const ref of refs) {
      const targetId = ref.targetWorkflowId;
      const cycleIdx = path.indexOf(targetId);
      if (cycleIdx !== -1) {
        const chain = [...path.slice(cycleIdx), targetId];
        if (!cyclePath) cyclePath = chain;
        const kindLabel = chain.length === 2 ? 'Direct self-cycle' : 'Transitive workflow cycle';
        errors.push(`${kindLabel} detected via node "${ref.nodeId}": ${chain.join(' -> ')}.`);
        continue;
      }

      const nextDepth = depth + 1;
      if (nextDepth > effectiveMaxDepth) {
        errors.push(
          `Nested workflow depth exceeded maximum (${effectiveMaxDepth}) via "${[...path, targetId].join(' -> ')}".`
        );
        continue;
      }

      const targetRecord = knownWorkflowsById instanceof Map ? knownWorkflowsById.get(targetId) : null;
      if (!targetRecord) {
        if (requireTargetsExist) {
          errors.push(`Workflow invocation node "${ref.nodeId}" references missing workflow "${targetId}".`);
        }
        continue;
      }

      const targetDef = targetRecord.definition || targetRecord;
      if (Number.isInteger(targetRecord.revision)) {
        resolvedRevisions[targetId] = targetRecord.revision;
      }
      if (ref.pinnedRevision !== null && Number.isInteger(targetRecord.revision) && targetRecord.revision !== ref.pinnedRevision) {
        // Not an error by itself unless caller requires strict pin, tracked via resolvedRevisions
      }

      const targetNodesCount = Array.isArray(targetDef?.nodes) ? targetDef.nodes.length : 0;
      estimatedTotalNodes += targetNodesCount;
      if (estimatedTotalNodes > effectiveMaxNodes) {
        errors.push(
          `Transitive workflow execution node budget exceeded (${estimatedTotalNodes} > ${effectiveMaxNodes}).`
        );
        return;
      }

      dfs(targetId, targetDef, [...path, targetId], nextDepth);
    }
  }

  dfs(rootKey, rootDefinition, [rootKey], 0);

  return {
    valid: errors.length === 0,
    errors,
    cyclePath,
    maxObservedDepth,
    estimatedTotalNodes,
    resolvedRevisions,
  };
}

/**
 * Shared execution budget tracker passed across root and nested workflow runs.
 */
export function createExecutionBudgetTracker({
  maxDepth = DEFAULT_MAX_NESTING_DEPTH,
  maxTotalNodes = MAX_TOTAL_EXECUTION_NODES,
  runTimeoutMs = 60_000,
  startedAtMs = Date.now(),
} = {}) {
  const effectiveMaxDepth = Math.min(Math.max(1, Number(maxDepth) || DEFAULT_MAX_NESTING_DEPTH), HARD_MAX_NESTING_DEPTH);
  const effectiveMaxNodes = Math.max(1, Number(maxTotalNodes) || MAX_TOTAL_EXECUTION_NODES);
  const deadlineMs = startedAtMs + Math.max(500, Number(runTimeoutMs) || 60_000);
  let executedNodes = 0;

  return {
    maxDepth: effectiveMaxDepth,
    maxTotalNodes: effectiveMaxNodes,
    deadlineMs,
    checkDepth(depth) {
      if (depth > effectiveMaxDepth) {
        const err = new Error(`Nested workflow depth exceeded maximum (${effectiveMaxDepth}).`);
        err.code = 'WORKFLOW_MAX_DEPTH_EXCEEDED';
        throw err;
      }
    },
    consumeNode(nodeId) {
      executedNodes += 1;
      if (executedNodes > effectiveMaxNodes) {
        const err = new Error(
          `Workflow total node execution budget exceeded (${executedNodes} > ${effectiveMaxNodes}) at node "${nodeId}".`
        );
        err.code = 'WORKFLOW_NODE_BUDGET_EXCEEDED';
        throw err;
      }
      return executedNodes;
    },
    remainingMs(nowMs = Date.now()) {
      return Math.max(0, deadlineMs - nowMs);
    },
    snapshot() {
      return {
        executedNodes,
        maxTotalNodes: effectiveMaxNodes,
        maxDepth: effectiveMaxDepth,
        remainingMs: Math.max(0, deadlineMs - Date.now()),
      };
    },
  };
}

/**
 * Caller/callee provenance frame attached to nested workflow runs and receipts.
 */
export function createWorkflowCallProvenance({
  parentWorkflowId = null,
  parentWorkflowRevision = null,
  parentRunId = null,
  callerNodeId = null,
  calleeWorkflowId,
  calleeWorkflowRevision = 1,
  calleeRunId = null,
  depth = 0,
  callChain = [],
}) {
  return Object.freeze({
    parentWorkflowId,
    parentWorkflowRevision,
    parentRunId,
    callerNodeId,
    calleeWorkflowId,
    calleeWorkflowRevision,
    calleeRunId,
    depth,
    callChain: Object.freeze([...callChain]),
  });
}

/**
 * Preserves hierarchy: Goal -> Workflow Nodes -> Workflow Node Graph -> Graph Nodes.
 *
 * Creates a Goal-scoped Workflow instance from a reusable preset Workflow.
 * - Uses the exact same canonical Workflow schema/runtime as reusable Workflows.
 * - Retains sourceWorkflowId and sourceWorkflowRevision provenance.
 * - Deep-clones the definition so editing the Goal-scoped instance NEVER mutates
 *   the reusable preset unless explicitly saved back.
 */
export function createGoalWorkflowInstanceProvenance({
  goalId,
  goalNodeId = null,
  sourceWorkflowId,
  sourceWorkflowRevision = 1,
  instantiatedAt = new Date().toISOString(),
  syncedRevision = sourceWorkflowRevision,
  lastSavedBackAt = null,
}) {
  const cleanGoalId = typeof goalId === 'string' ? goalId.trim() : '';
  const cleanSourceId = typeof sourceWorkflowId === 'string' ? sourceWorkflowId.trim() : '';
  if (!cleanGoalId) throw new TypeError('goalId is required for Goal-scoped Workflow provenance.');
  if (!cleanSourceId) throw new TypeError('sourceWorkflowId is required for Goal-scoped Workflow provenance.');
  if (!Number.isInteger(sourceWorkflowRevision) || sourceWorkflowRevision < 1) {
    throw new TypeError('sourceWorkflowRevision must be a positive integer.');
  }
  return Object.freeze({
    goalId: cleanGoalId,
    goalNodeId: typeof goalNodeId === 'string' && goalNodeId.trim() ? goalNodeId.trim() : null,
    sourceWorkflowId: cleanSourceId,
    sourceWorkflowRevision,
    syncedRevision: Number.isInteger(syncedRevision) && syncedRevision >= 1 ? syncedRevision : sourceWorkflowRevision,
    instantiatedAt,
    lastSavedBackAt,
  });
}

export function createGoalWorkflowNodeInstance({
  goalId,
  goalNodeId = null,
  sourceWorkflow,
  ownerId,
  label = null,
  nowMs = Date.now(),
  idFactory,
}) {
  if (!isObj(sourceWorkflow) || typeof sourceWorkflow.id !== 'string' || !sourceWorkflow.id.trim()) {
    throw new TypeError('A valid sourceWorkflow record is required to instantiate a Goal Workflow Node.');
  }
  if (typeof ownerId !== 'string' || !ownerId.trim()) {
    throw new TypeError('ownerId is required to instantiate a Goal Workflow Node.');
  }
  if (typeof idFactory !== 'function') {
    throw new TypeError('idFactory is required to generate the Goal-scoped Workflow instance ID.');
  }
  const cleanGoalId = typeof goalId === 'string' ? goalId.trim() : '';
  if (!cleanGoalId) throw new TypeError('goalId is required.');

  const instanceId = idFactory();
  const resolvedGoalNodeId = typeof goalNodeId === 'string' && goalNodeId.trim()
    ? goalNodeId.trim()
    : `gwn_${instanceId.replace(/^w_/, '')}`;
  const createdAt = new Date(nowMs).toISOString();
  const sourceRev = Number.isInteger(sourceWorkflow.revision) && sourceWorkflow.revision >= 1
    ? sourceWorkflow.revision
    : 1;
  const clonedDefinition = cloneSafe(sourceWorkflow.definition || { schemaVersion: 1, nodes: [], edges: [] });

  const provenance = createGoalWorkflowInstanceProvenance({
    goalId: cleanGoalId,
    goalNodeId: resolvedGoalNodeId,
    sourceWorkflowId: sourceWorkflow.id,
    sourceWorkflowRevision: sourceRev,
    instantiatedAt: createdAt,
    syncedRevision: sourceRev,
  });

  const instanceWorkflow = {
    id: instanceId,
    entityKind: WORKFLOW_ENTITY_KIND,
    kind: 'saved',
    scope: 'goal_instance',
    ownerId,
    goalId: cleanGoalId,
    goalNodeId: resolvedGoalNodeId,
    provenance,
    name: label || sourceWorkflow.name || sourceWorkflow.definition?.name || instanceId,
    description: sourceWorkflow.description || sourceWorkflow.definition?.description || '',
    slug: null,
    tags: Array.isArray(sourceWorkflow.tags) ? [...sourceWorkflow.tags] : [],
    stickyNotes: Array.isArray(sourceWorkflow.stickyNotes) ? cloneSafe(sourceWorkflow.stickyNotes) : [],
    annotations: Array.isArray(sourceWorkflow.annotations) ? cloneSafe(sourceWorkflow.annotations) : [],
    dependencies: Array.isArray(sourceWorkflow.dependencies) ? [...sourceWorkflow.dependencies] : [],
    mentionGrants: Array.isArray(sourceWorkflow.mentionGrants) ? cloneSafe(sourceWorkflow.mentionGrants) : [],
    definition: clonedDefinition,
    revision: 1,
    status: 'draft',
    createdAt,
    updatedAt: createdAt,
    expiresAt: null,
  };

  const goalWorkflowNode = Object.freeze({
    id: resolvedGoalNodeId,
    type: GOAL_WORKFLOW_NODE_TYPE,
    goalId: cleanGoalId,
    data: Object.freeze({
      kind: WORKFLOW_ENTITY_KIND,
      scope: 'goal_instance',
      workflowId: instanceId,
      revision: 1,
      goalId: cleanGoalId,
      goalNodeId: resolvedGoalNodeId,
      sourceWorkflowId: sourceWorkflow.id,
      sourceWorkflowRevision: sourceRev,
      label: instanceWorkflow.name,
    }),
  });

  return {
    instanceWorkflow,
    goalWorkflowNode,
    provenance,
  };
}

/**
 * Explicitly saves edits from a Goal-scoped Workflow instance back to its reusable preset.
 * Never runs implicitly on normal instance edits.
 */
export function saveGoalWorkflowInstanceBackToPreset({
  instanceWorkflow,
  presetWorkflow,
  ownerId,
  nowMs = Date.now(),
}) {
  if (!isObj(instanceWorkflow) || instanceWorkflow.scope !== 'goal_instance') {
    throw new Error('Only a Goal-scoped Workflow instance (scope: "goal_instance") can be saved back to a preset.');
  }
  if (!isObj(presetWorkflow) || typeof presetWorkflow.id !== 'string') {
    throw new Error('A valid reusable preset Workflow is required.');
  }
  if (typeof ownerId !== 'string' || !ownerId.trim() || instanceWorkflow.ownerId !== ownerId || presetWorkflow.ownerId !== ownerId) {
    throw new Error('Workflow owner authorization failed.');
  }
  const prov = instanceWorkflow.provenance;
  if (!isObj(prov) || prov.sourceWorkflowId !== presetWorkflow.id) {
    throw new Error(
      `Goal-scoped Workflow instance "${instanceWorkflow.id}" does not originate from preset "${presetWorkflow.id}".`
    );
  }

  const updatedAt = new Date(nowMs).toISOString();
  const nextPresetRevision = (Number.isInteger(presetWorkflow.revision) ? presetWorkflow.revision : 1) + 1;

  const updatedPreset = {
    ...presetWorkflow,
    entityKind: WORKFLOW_ENTITY_KIND,
    scope: presetWorkflow.scope || 'reusable',
    definition: cloneSafe(instanceWorkflow.definition),
    revision: nextPresetRevision,
    updatedAt,
  };

  const updatedInstance = {
    ...instanceWorkflow,
    provenance: createGoalWorkflowInstanceProvenance({
      ...prov,
      syncedRevision: nextPresetRevision,
      lastSavedBackAt: updatedAt,
    }),
    updatedAt,
  };

  return {
    updatedPreset,
    updatedInstance,
  };
}
