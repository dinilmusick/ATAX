import { createIndraService } from './indra-service.mjs';
/**
 * Canonical Server-Side Capability Workflow Service & Execution Engine.
 *
 * Unifies:
 *  - Stock Capabilities (native ATAX operations) and Custom Capabilities
 *  - Temporary Workflows (24-hour principal-scoped TTL), Saved Workflows, and Task Workflows
 *  - Server-side node-to-node dataflow (no client payload relay)
 *  - Opt-in bounded/redacted node input/output checkpoints
 *  - Append-only run history with immutable workflow revision snapshots
 *  - Principal/tenant authorization, schema/cycle/fan-out validation, and deterministic expiry
 */
import {
  STORAGE_VOLUME_NODE_KIND,
  assertStorageVolumeOperationAuthorized,
  createStorageVolumeDescriptor,
} from '../../shared/storage-volume-contract.mjs';
import {
  HYDRA_DRIVE_NODE_KIND,
  classifyHydraAsset,
  resolveMandatoryDriveAlias,
  validateHydraDriveNode,
} from '../../shared/elements/hydra/contract.mjs';
import {
  WORKFLOW_ENTITY_KIND,
  CAPABILITY_WORKFLOW_ENTITY_KIND,
} from '../../shared/capability-workflow-identity-contract.mjs';
import {
  createDistributedWorkflowDispatcher,
  defaultWorkflowDispatchStore,
  decomposeWorkflowGraph,
} from './distributed-workflow-dispatcher.mjs';
import { tryExecuteFullRemoteChunk } from './remote-workflow-chunks.mjs';

const MAX_CONCURRENT_AUTO_DRAINS = 2;
const MAX_AUTO_DRAIN_WAVES = 4;
const MAX_AUTO_DRAIN_MS = 20_000;
let activeAutoDrainCount = 0;
import {
  DEFAULT_NODE_TIMEOUT_MS,
  DEFAULT_RUN_TIMEOUT_MS,
  MAX_CHECKPOINT_BYTES,
  MAX_SUBWORKFLOW_DEPTH,
  MAX_TOTAL_EXECUTION_NODES,
  WORKFLOW_INVOKE_NODE_KIND,
  applyWorkflowDeprecation,
  applyWorkflowEdit,
  computeWorkflowGraphSignature,
  extractWorkflowDependencies,
  findEquivalentWorkflowMatches,
  normalizeWorkflowTags,
  boundPayloadForCheckpoint,
  buildBoundedExecutionReceipt,
  containsEmbeddedCredentials,
  createSavedWorkflowRecord,
  createTemporaryWorkflowId,
  createTemporaryWorkflowRecord,
  createWorkflowCheckpointRecord,
  createWorkflowRunRecord,
  isTemporaryWorkflowExpired,
  redactSecretFields,
  BRAIN_CONTEXT_NODE_KIND,
  WORKFLOW_NODE_KINDS,
  validateBrainContextNode,
  FAN_IN_COLLECTION_TARGET_FIELDS,
  validateWorkflowDefinition,
  normalizeWorkflowDefinition,
  validateWorkflowPortCompatibility,
  isWorkflowInvokeNode,
  getTargetWorkflowId,
  resolveNodeModuleCategory,
  createWorkflowNodeAdapterRegistry,
  applyTypedPortMapping,
  validateValueAgainstPortSchema,
  extractReferencedWorkflows,
  createExecutionBudgetTracker,
  createWorkflowCallProvenance,
  createGoalWorkflowNodeInstance,
  saveGoalWorkflowInstanceBackToPreset,
} from '../../shared/capability-workflow-contract.mjs';
import {
  BUILT_IN_NODE_KIND_TO_CATEGORY,
  WORKFLOW_MODULE_CATEGORIES,
  getWorkflowNodeHandles,
  areHandleTypesCompatible,
  parseWorkflowHistoryDuration,
} from '../../shared/techne-workflow-contract.mjs';
import {
  FERNA_FURNACE_NODE_KIND,
  validateFernaFurnaceNode,
} from '../../shared/elements/ferna/contract.mjs';
import {
  TERRA_BURROW_NODE_KIND,
  validateTerraBurrowNode,
} from '../../shared/elements/terra/contract.mjs';
import {
  buildCapabilityDiscoveryExecutionContract,
  buildEndpointAccountRouting,
  buildEndpointConnectorPreference,
  buildStockCapabilityCatalog,
  resolveStockCapabilityEndpoint,
} from '../../shared/stock-capabilities.mjs';
import {
  FMRL_DEFAULT_MAX_DEPTH,
  buildRecursiveReceipt,
  createRecursiveEnvelope,
  spawnChildEnvelope,
} from './fmrl-recursive-envelope.mjs';
import {
  SEMANTIC_FABRIC_DIMS,
  buildTagVector64,
  normalizeSemanticSlug,
} from '../../shared/semantic-nlp-kernel.mjs';
import {
  computeScopeFabricAndGhostWires,
  getWorkingBrain,
} from './brain-store.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function toIsoTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : value;
}

/**
 * Single canonical run-summary shape used by every read path (in-memory cache,
 * RPC, and REST fallbacks) so clients never observe per-isolate shape drift.
 */
export function serializeWorkflowRunSummary(r) {
  const nodeSummaries = Array.isArray(r?.nodeSummaries) ? r.nodeSummaries : [];
  const startedAt = toIsoTimestamp(r?.startedAt);
  return {
    id: r?.id ?? null,
    workflowId: r?.workflowId ?? null,
    workflowRevision: r?.workflowRevision ?? 1,
    ownerId: r?.ownerId ?? null,
    status: r?.status ?? null,
    durationMs: Number.isFinite(r?.durationMs) ? r.durationMs : 0,
    startedAt,
    updatedAt: toIsoTimestamp(r?.updatedAt) || startedAt,
    completedAt: toIsoTimestamp(r?.completedAt),
    stepCount: Array.isArray(r?.nodeSummaries)
      ? r.nodeSummaries.length
      : (Number.isInteger(r?.stepCount) ? r.stepCount : nodeSummaries.length),
    nodeSummaries,
    finalOutputSummary: r?.finalOutputSummary ?? null,
    failure: r?.failure ?? null,
  };
}

function readPath(root, pathStr) {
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

function unwrapInnerResult(response) {
  if (response?.isError) {
    const msg = response.content?.find((c) => c.type === 'text')?.text || 'Capability endpoint failed.';
    const err = new Error(msg);
    err.code = 'ENDPOINT_ERROR';
    throw err;
  }
  if (response?.structuredContent && Object.prototype.hasOwnProperty.call(response.structuredContent, 'result')) {
    return response.structuredContent.result;
  }
  const textPart = response?.content?.find((c) => c.type === 'text')?.text;
  if (typeof textPart === 'string') {
    try {
      return JSON.parse(textPart);
    } catch {
      return textPart;
    }
  }
  return response;
}

function resolveTemplateValue(value, { inputs, nodeOutputs }) {
  if (typeof value === 'string') {
    const exactMatch = value.match(/^\$(inputs|nodes)\.([A-Za-z0-9_.-]+)$/);
    if (exactMatch) {
      const [, scope, path] = exactMatch;
      if (scope === 'inputs') return readPath(inputs, path);
      const dotIdx = path.indexOf('.');
      if (dotIdx === -1) return nodeOutputs.get(path);
      return readPath(nodeOutputs.get(path.slice(0, dotIdx)), path.slice(dotIdx + 1));
    }
    if (value.includes('{{') && value.includes('}}')) {
      return value.replace(/\{\{\s*\$(inputs|nodes)\.([A-Za-z0-9_.-]+)\s*\}\}/g, (_m, scope, path) => {
        let resolved;
        if (scope === 'inputs') {
          resolved = readPath(inputs, path);
        } else {
          const dotIdx = path.indexOf('.');
          resolved = dotIdx === -1
            ? nodeOutputs.get(path)
            : readPath(nodeOutputs.get(path.slice(0, dotIdx)), path.slice(dotIdx + 1));
        }
        return resolved === undefined || resolved === null ? '' : typeof resolved === 'object' ? JSON.stringify(resolved) : String(resolved);
      });
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplateValue(item, { inputs, nodeOutputs }));
  }
  if (isObj(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolveTemplateValue(v, { inputs, nodeOutputs });
    }
    return out;
  }
  return value;
}

const FAN_IN_COLLECTION_FIELD_SET = new Set(FAN_IN_COLLECTION_TARGET_FIELDS);
const MAX_FAN_IN_COLLECTION_ITEMS = 64;

function buildNodeInput(node, { edges, inputs, nodeOutputs, edgeTraceCollector = null }) {
  const staticInput = isObj(node.input) ? resolveTemplateValue(node.input, { inputs, nodeOutputs }) : {};
  const merged = { ...staticInput };
  const incomingByTargetKey = new Map();

  // Wire incoming edges directly from upstream node outputs inside the Worker,
  // preserving deterministic fan-in collections with provenance instead of silently overwriting.
  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i];
    if (edge.target !== node.id) continue;
    const edgeId = edge.id || `${edge.source}->${edge.target}#${i}`;
    const upstreamValue = nodeOutputs.get(edge.source);
    if (upstreamValue === undefined) {
      if (Array.isArray(edgeTraceCollector)) {
        edgeTraceCollector.push({
          edgeId,
          source: edge.source,
          sourceHandle: edge.sourceHandle || edge.sourceField || 'out',
          sourceField: edge.sourceField || null,
          target: edge.target,
          targetHandle: edge.targetHandle || edge.targetField || 'in',
          targetField: edge.targetField || null,
          status: 'missing_source_output',
          data: null,
        });
      }
      continue;
    }
    const extracted = edge.sourceField ? readPath(upstreamValue, edge.sourceField) : upstreamValue;
    const namedHandle = typeof edge.targetHandle === 'string' ? edge.targetHandle.trim() : '';
    let resolvedKey = null;
    if (edge.targetField) {
      resolvedKey = edge.targetField;
    } else if (namedHandle && namedHandle !== 'in' && namedHandle !== 'default') {
      resolvedKey = namedHandle === 'model' ? 'modelSelection' : namedHandle;
    } else if (isObj(extracted)) {
      Object.assign(merged, extracted);
    } else {
      resolvedKey = 'input';
    }

    if (resolvedKey) {
      if (!incomingByTargetKey.has(resolvedKey)) incomingByTargetKey.set(resolvedKey, []);
      incomingByTargetKey.get(resolvedKey).push({
        edgeId,
        source: edge.source,
        sourceHandle: edge.sourceHandle || edge.sourceField || 'out',
        sourceField: edge.sourceField || null,
        targetHandle: edge.targetHandle || edge.targetField || 'in',
        targetField: edge.targetField || null,
        mergeStrategy: edge.mergeStrategy || null,
        value: extracted,
      });
    }
    if (Array.isArray(edgeTraceCollector)) {
      const bounded = boundPayloadForCheckpoint(extracted, MAX_CHECKPOINT_BYTES);
      edgeTraceCollector.push({
        edgeId,
        source: edge.source,
        sourceHandle: edge.sourceHandle || edge.sourceField || 'out',
        sourceField: edge.sourceField || null,
        target: edge.target,
        targetHandle: edge.targetHandle || edge.targetField || 'in',
        targetField: edge.targetField || null,
        status: 'transferred',
        data: {
          payload: bounded.payload,
          sizeBytes: bounded.sizeBytes,
          truncated: bounded.truncated,
          redacted: bounded.redacted,
        },
      });
    }
  }

  for (const [targetKey, entries] of incomingByTargetKey.entries()) {
    if (entries.length === 1) {
      merged[targetKey] = entries[0].value;
      continue;
    }
    const allowsCollect =
      FAN_IN_COLLECTION_FIELD_SET.has(targetKey) ||
      node.fanInMode === 'collect' ||
      staticInput.fanInMode === 'collect' ||
      entries.some((e) => e.mergeStrategy === 'array');
    if (!allowsCollect) {
      const sources = entries.map((e) => e.source).join(', ');
      const err = new Error(
        `Ambiguous fan-in on node "${node.id}": ${entries.length} edges (${sources}) target scalar field "${targetKey}". Use a collection field (e.g. contextInputs, context, items) or set mergeStrategy: "array".`,
      );
      err.code = 'AMBIGUOUS_FAN_IN_TARGET_FIELD';
      throw err;
    }
    const existingStatic = Array.isArray(staticInput[targetKey]) ? staticInput[targetKey] : [];
    const collected = [
      ...existingStatic,
      ...entries.map((e) => ({
        sourceNodeId: e.source,
        edgeId: e.edgeId,
        sourceField: e.sourceField,
        value: e.value,
      })),
    ].slice(0, MAX_FAN_IN_COLLECTION_ITEMS);
    merged[targetKey] = collected;
  }

  // Apply explicit inputBindings ({ fromNode, path } or { fromInput, path })
  if (isObj(node.inputBindings)) {
    for (const [targetKey, binding] of Object.entries(node.inputBindings)) {
      if (isObj(binding)) {
        if (typeof binding.fromNode === 'string') {
          merged[targetKey] = readPath(nodeOutputs.get(binding.fromNode), binding.path);
        } else if (binding.fromInput === true || typeof binding.fromInput === 'string') {
          const path = typeof binding.fromInput === 'string' ? binding.fromInput : binding.path || targetKey;
          merged[targetKey] = readPath(inputs, path);
        }
      } else if (typeof binding === 'string') {
        merged[targetKey] = resolveTemplateValue(binding, { inputs, nodeOutputs });
      }
    }
  }

  return merged;
}

async function withTimeout(promiseFactory, timeoutMs, label) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(promiseFactory),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`${label} timed out after ${timeoutMs}ms.`);
          err.code = 'EXECUTION_TIMEOUT';
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Principal-scoped persistence adapter supporting Supabase Data API RPCs with
 * an isolated fallback store for local tests / non-Supabase unit execution.
 */
export function createWorkflowPersistenceStore() {
  const workflows = new Map(); // id -> workflow record
  const runsByWorkflow = new Map(); // workflowId -> run[]
  const checkpoints = new Map(); // `${workflowId}::${runId}::${nodeId}::${phase}` -> checkpoint record
  const debugTracesByRun = new Map(); // `${workflowId}::${runId}` -> debug trace

  async function tryRpc(db, rpcName, params) {
    if (!db || typeof db.rpc !== 'function') return { supported: false, value: null };
    try {
      const value = await db.rpc(rpcName, params);
      return { supported: true, value };
    } catch (err) {
      const msg = String(err?.message || '');
      if (msg.includes('owner authorization') || msg.includes('expired')) {
        throw err;
      }
      const isMissingRpc =
        /not mocked|unhandled rpc|unexpected rpc|PGRST202|does not exist|404/i.test(msg);
      if (isMissingRpc) {
        return { supported: false, value: null };
      }
      console.warn('[capability-workflow:rpc-error]', rpcName, msg);
      throw err;
    }
  }

  return {
    async saveWorkflow(db, record) {
      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_record_upsert_v1', {
        owner_subject_in: record.ownerId,
        payload: record,
      });
      workflows.set(record.id, JSON.parse(JSON.stringify(record)));
      return rpcRes.supported && isObj(rpcRes.value) && rpcRes.value.id ? rpcRes.value : record;
    },

    async getWorkflow(db, { ownerId, workflowId, nowMs = Date.now() }) {
      const local = workflows.get(workflowId) || null;
      if (local) {
        if (local.ownerId !== ownerId) {
          const err = new Error('Workflow owner authorization failed.');
          err.code = 'UNAUTHORIZED';
          throw err;
        }
        if (isTemporaryWorkflowExpired(local, nowMs)) {
          const err = new Error('Temporary workflow has expired (24-hour retention limit).');
          err.code = 'WORKFLOW_EXPIRED';
          throw err;
        }
        return JSON.parse(JSON.stringify(local));
      }

      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_record_get_v1', {
        owner_subject_in: ownerId,
        workflow_id_in: workflowId,
      });
      if (rpcRes.supported && isObj(rpcRes.value) && rpcRes.value.id) {
        if (rpcRes.value.ownerId && rpcRes.value.ownerId !== ownerId) {
          const err = new Error('Workflow owner authorization failed.');
          err.code = 'UNAUTHORIZED';
          throw err;
        }
        if (isTemporaryWorkflowExpired(rpcRes.value, nowMs)) {
          const err = new Error('Temporary workflow has expired (24-hour retention limit).');
          err.code = 'WORKFLOW_EXPIRED';
          throw err;
        }
        return rpcRes.value;
      }
      return null;
    },

    async listWorkflows(db, {
      ownerId,
      kind = null,
      scope = null,
      tags = null,
      query = '',
      capabilityId = null,
      dependencyWorkflowId = null,
      includeDeprecated = true,
      deprecatedOnly = false,
      limit = 50,
      nowMs = Date.now(),
    }) {
      const merged = new Map();
      const normTags = normalizeWorkflowTags(tags);
      const qTokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
      const fetchLimit = (normTags.length > 0 || qTokens.length > 0) ? Math.max(limit, 100) : limit;
      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_history_list_v1', {
        owner_subject_in: ownerId,
        kind_in: kind,
        limit_in: fetchLimit,
      });
      if (rpcRes.supported && Array.isArray(rpcRes.value)) {
        for (const row of rpcRes.value) {
          if (row?.id && (!row.ownerId || row.ownerId === ownerId) && !isTemporaryWorkflowExpired(row, nowMs)) {
            merged.set(row.id, {
              ...row,
              tags: normalizeWorkflowTags(row.tags || row.definition?.tags),
            });
          }
        }
      }
      // Backfill tags from table if SQL RPC omitted tags column
      const missingTagsIds = Array.from(merged.values()).filter((r) => !Array.isArray(r.tags) || r.tags.length === 0).map((r) => r.id);
      if (missingTagsIds.length > 0 && db && typeof db.request === 'function') {
        try {
          const rows = await db.request(`atax_capability_workflows?select=id,definition&owner_subject=eq.${encodeURIComponent(ownerId)}&limit=200`);
          for (const r of (Array.isArray(rows) ? rows : [])) {
            const existing = merged.get(r?.id);
            if (existing) {
              existing.tags = normalizeWorkflowTags(r?.tags || r?.definition?.tags);
            }
          }
        } catch {}
      }
      for (const wf of workflows.values()) {
        if (wf.ownerId !== ownerId) continue;
        if (kind && wf.kind !== kind) continue;
        if (isTemporaryWorkflowExpired(wf, nowMs)) continue;
        merged.set(wf.id, {
          id: wf.id,
          entityKind: wf.entityKind || WORKFLOW_ENTITY_KIND,
          kind: wf.kind,
          scope: wf.scope || (wf.kind === 'temporary' ? 'temporary' : 'reusable'),
          ownerId: wf.ownerId,
          slug: wf.slug ?? null,
          name: wf.definition?.name || wf.name || wf.id,
          description: wf.definition?.description || wf.description || '',
          tags: normalizeWorkflowTags(wf.tags || wf.definition?.tags),
          revision: wf.revision,
          status: wf.status,
          lastRunId: wf.lastRunId ?? null,
          goalId: wf.goalId ?? null,
          goalNodeId: wf.goalNodeId ?? null,
          provenance: wf.provenance ?? null,
          dependencies: Array.isArray(wf.dependencies) ? wf.dependencies : extractWorkflowDependencies(wf.definition),
          graphSignature: wf.graphSignature || computeWorkflowGraphSignature(wf.definition),
          inputSchema: wf.inputSchema ?? wf.definition?.inputSchema ?? null,
          outputSchema: wf.outputSchema ?? wf.definition?.outputSchema ?? null,
          accessScope: wf.accessScope || 'private',
          executionPermissions: Array.isArray(wf.executionPermissions) ? wf.executionPermissions : [],
          deprecatedAt: wf.deprecatedAt ?? null,
          deprecationReason: wf.deprecationReason ?? null,
          replacementWorkflowId: wf.replacementWorkflowId ?? null,
          nodeCount: Array.isArray(wf.definition?.nodes) ? wf.definition.nodes.length : 0,
          edgeCount: Array.isArray(wf.definition?.edges) ? wf.definition.edges.length : 0,
          createdAt: wf.createdAt,
          updatedAt: wf.updatedAt,
          expiresAt: wf.expiresAt ?? null,
        });
      }
      let items = Array.from(merged.values()).filter((item) => {
        const itemScope = item.scope || (item.kind === 'temporary' ? 'temporary' : 'reusable');
        if (scope && itemScope !== scope) return false;
        const isDep = item.status === 'deprecated' || Boolean(item.deprecatedAt);
        if (deprecatedOnly && !isDep) return false;
        if (!includeDeprecated && isDep) return false;
        if (capabilityId) {
          const capTarget = String(capabilityId).trim().toLowerCase();
          const deps = Array.isArray(item.dependencies) ? item.dependencies : [];
          if (!deps.some((d) => String(d).toLowerCase().includes(capTarget))) return false;
        }
        if (dependencyWorkflowId) {
          const wfTarget = `workflow:${String(dependencyWorkflowId).trim()}`.toLowerCase();
          const deps = Array.isArray(item.dependencies) ? item.dependencies : [];
          if (!deps.some((d) => String(d).toLowerCase() === wfTarget)) return false;
        }
        return true;
      });
      if (normTags.length > 0 || qTokens.length > 0) {
        items = items
          .map((item) => {
            const itemTags = normalizeWorkflowTags(item.tags);
            const tagMatches = normTags.filter((t) => itemTags.includes(t)).length;
            const hay = `${item.name || ''} ${item.description || ''} ${item.slug || ''} ${itemTags.join(' ')}`.toLowerCase();
            const qMatches = qTokens.filter((tok) => hay.includes(tok)).length;
            const score = tagMatches * 3 + qMatches;
            return { item: { ...item, tags: itemTags }, score, tagMatches, qMatches };
          })
          .filter((entry) => {
            if (normTags.length > 0 && entry.tagMatches === 0 && entry.qMatches === 0) return false;
            if (qTokens.length > 0 && entry.qMatches === 0 && entry.tagMatches === 0) return false;
            return true;
          })
          .sort((a, b) => b.score - a.score || Date.parse(b.item.updatedAt || '') - Date.parse(a.item.updatedAt || ''))
          .map((entry) => entry.item);
      } else {
        items.sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));
      }
      return items.slice(0, limit);
    },

    async recordRun(db, run) {
      try {
        await tryRpc(db, 'atax_mcp_workflow_run_record_v1', {
          owner_subject_in: run.ownerId,
          payload: run,
        });
      } catch (err) {
        const isDup = err?.code === 'UNIQUE_VIOLATION' || /duplicate record/i.test(String(err?.message || ''));
        if (!(isDup && run.status !== 'running')) throw err;
        // Fallback REST PATCH so terminal run transitions are NEVER silently dropped
        // even if a target database has not yet applied the ON CONFLICT upsert migration.
        if (db && typeof db.request === 'function') {
          try {
            await db.request(
              `capability_workflow_runs?id=eq.${encodeURIComponent(run.id)}&owner_subject=eq.${encodeURIComponent(run.ownerId)}`,
              {
                method: 'PATCH',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify({
                  status: run.status,
                  node_summaries: run.nodeSummaries || [],
                  final_output_summary: run.finalOutputSummary ?? null,
                  failure: run.failure ?? null,
                  duration_ms: Math.max(0, Number(run.durationMs) || 0),
                  completed_at: run.completedAt || new Date().toISOString(),
                  updated_at: run.updatedAt || new Date().toISOString(),
                }),
              }
            );
            await db.request(
              `atax_capability_workflows?id=eq.${encodeURIComponent(run.workflowId)}&owner_subject=eq.${encodeURIComponent(run.ownerId)}`,
              {
                method: 'PATCH',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify({
                  status: run.status,
                  last_run_id: run.id,
                  updated_at: run.completedAt || run.updatedAt || new Date().toISOString(),
                }),
              }
            );
          } catch (patchErr) {
            console.warn('[capability-workflow:recordRun-patch-fallback-error]', String(patchErr?.message || patchErr));
          }
        }
      }
      const existing = runsByWorkflow.get(run.workflowId) || [];
      const copy = JSON.parse(JSON.stringify(run));
      const idx = existing.findIndex((r) => r.id === run.id);
      if (idx >= 0) {
        existing[idx] = copy;
      } else {
        existing.unshift(copy);
      }
      runsByWorkflow.set(run.workflowId, existing);
      const wf = workflows.get(run.workflowId);
      if (wf) {
        wf.status = run.status;
        wf.lastRunId = run.id;
        wf.updatedAt = run.completedAt || run.updatedAt;
      }
      return run;
    },

    async listRuns(db, { ownerId, workflowId, limit = 25, nowMs = Date.now() }) {
      const wf = await this.getWorkflow(db, { ownerId, workflowId, nowMs });
      if (!wf) return [];
      const localRuns = (runsByWorkflow.get(workflowId) || []).filter((r) => r.ownerId === ownerId);
      if (localRuns.length > 0) {
        return localRuns.slice(0, limit).map((r) => serializeWorkflowRunSummary(r));
      }
      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_runs_list_v1', {
        owner_subject_in: ownerId,
        workflow_id_in: workflowId,
        limit_in: limit,
      });
      if (rpcRes.supported && Array.isArray(rpcRes.value)) {
        return rpcRes.value.map((r) => serializeWorkflowRunSummary(r));
      }
      return [];
    },

    async findRunByIdempotencyKey(db, { ownerId, workflowId, idempotencyKey }) {
      const cleanKey = String(idempotencyKey || '').trim();
      if (!cleanKey) return null;
      const localRuns = (runsByWorkflow.get(workflowId) || []).filter(
        (r) => r.ownerId === ownerId && r.idempotencyKey === cleanKey
      );
      if (localRuns.length > 0) return JSON.parse(JSON.stringify(localRuns[0]));
      if (db && typeof db.request === 'function') {
        try {
          const rows = await db.request(
            `capability_workflow_runs?select=*&owner_subject=eq.${encodeURIComponent(ownerId)}&workflow_id=eq.${encodeURIComponent(workflowId)}&idempotency_key=eq.${encodeURIComponent(cleanKey)}&limit=1`
          );
          if (Array.isArray(rows) && rows.length > 0) {
            const r = rows[0];
            return {
              id: r.id,
              workflowId: r.workflow_id,
              workflowRevision: r.workflow_revision,
              ownerId: r.owner_subject,
              status: r.status,
              nodeSummaries: Array.isArray(r.node_summaries) ? r.node_summaries : [],
              finalOutputSummary: r.final_output_summary ?? null,
              failure: r.failure ?? null,
              durationMs: r.duration_ms ?? 0,
              startedAt: r.started_at,
              updatedAt: r.updated_at,
              completedAt: r.completed_at,
              expiresAt: r.expires_at ?? null,
              idempotencyKey: r.idempotency_key ?? cleanKey,
            };
          }
        } catch {
          // Older schemas without idempotency_key column gracefully fall through.
        }
      }
      return null;
    },

    async reconcileStaleRuns(db, { ownerId, staleBeforeIso = null, limit = 500, nowMs = Date.now() }) {
      const cutoffMs = staleBeforeIso ? Date.parse(staleBeforeIso) : (nowMs - 5 * 60_000);
      const effectiveCutoffIso = new Date(Number.isFinite(cutoffMs) ? cutoffMs : nowMs - 5 * 60_000).toISOString();
      const nowIso = new Date(nowMs).toISOString();
      let reconciledLocal = 0;
      const localSampleIds = [];

      for (const [wfId, list] of runsByWorkflow.entries()) {
        for (const r of list) {
          if (r.ownerId !== ownerId) continue;
          if (r.status === 'admitted') {
            const admittedMs = Date.parse(r.updatedAt || r.startedAt || '');
            if (!Number.isFinite(admittedMs) || admittedMs > cutoffMs) continue;
            r.status = 'failed';
            r.completedAt = r.completedAt || nowIso;
            r.updatedAt = nowIso;
            r.reconciledAt = nowIso;
            r.reconciliationReason = 'admitted_run_without_active_dispatch_reconciled';
            r.failure = r.failure || {
              code: 'ADMITTED_RUN_STALLED',
              message: 'Run was admitted but no dispatch is active; transitioned to failed by stale reconciliation instead of remaining admitted indefinitely.',
              reconciled: true,
              reconciledAt: nowIso,
            };
            reconciledLocal += 1;
            if (localSampleIds.length < 20) localSampleIds.push(r.id);
            const wf = workflows.get(wfId);
            if (wf && wf.ownerId === ownerId && wf.status === 'admitted' && (wf.lastRunId === r.id || !wf.lastRunId)) {
              wf.status = 'failed';
              wf.updatedAt = nowIso;
            }
            continue;
          }
          if (r.status !== 'running') continue;
          const leaseMs = r.leaseExpiresAt ? Date.parse(r.leaseExpiresAt) : NaN;
          const updatedMs = Date.parse(r.updatedAt || r.startedAt || '');
          const expired = Number.isFinite(leaseMs)
            ? leaseMs <= nowMs
            : (Number.isFinite(updatedMs) && updatedMs <= cutoffMs);
          if (!expired) continue;
          r.status = 'timed_out';
          r.completedAt = r.completedAt || nowIso;
          r.updatedAt = nowIso;
          r.leaseExpiresAt = null;
          r.reconciledAt = nowIso;
          r.reconciliationReason = 'expired_execution_lease_reconciled';
          r.failure = r.failure || {
            code: 'EXECUTION_LEASE_EXPIRED',
            message: 'Execution lease expired without a persisted terminal transition; reconciled to timed_out while preserving historical record.',
            reconciled: true,
            reconciledAt: nowIso,
          };
          reconciledLocal += 1;
          if (localSampleIds.length < 20) localSampleIds.push(r.id);
          const wf = workflows.get(wfId);
          if (wf && wf.ownerId === ownerId && wf.status === 'running' && (wf.lastRunId === r.id || !wf.lastRunId)) {
            wf.status = 'timed_out';
            wf.updatedAt = nowIso;
          }
        }
      }

      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_runs_reconcile_stale_v1', {
        owner_subject_in: ownerId,
        stale_before_in: effectiveCutoffIso,
        limit_in: Math.max(1, Math.min(Number(limit) || 500, 5000)),
      });
      if (rpcRes.supported && isObj(rpcRes.value)) {
        return {
          ...rpcRes.value,
          reconciledLocalRuns: reconciledLocal,
          preservedHistoricalRecords: true,
        };
      }
      return {
        ok: true,
        reconciledRuns: reconciledLocal,
        reconciledWorkflows: reconciledLocal,
        reconciledLocalRuns: reconciledLocal,
        reconciledAt: nowIso,
        cutoff: effectiveCutoffIso,
        preservedHistoricalRecords: true,
        sampleRunIds: localSampleIds,
      };
    },

    async saveCheckpoint(db, cp) {
      await tryRpc(db, 'atax_mcp_workflow_checkpoint_put_v1', {
        owner_subject_in: cp.ownerId,
        payload: cp,
      });
      const key = `${cp.workflowId}::${cp.runId}::${cp.nodeId}::${cp.phase}`;
      checkpoints.set(key, JSON.parse(JSON.stringify(cp)));
      return cp;
    },

    async getCheckpoint(db, { ownerId, workflowId, runId, nodeId, phase, nowMs = Date.now() }) {
      // Enforce principal ownership + 24h expiry via parent workflow first
      const wf = await this.getWorkflow(db, { ownerId, workflowId, nowMs });
      if (!wf) {
        const err = new Error('Workflow not found.');
        err.code = 'NOT_FOUND';
        throw err;
      }
      const key = `${workflowId}::${runId}::${nodeId}::${phase}`;
      const local = checkpoints.get(key) || null;
      if (local) {
        if (local.ownerId && local.ownerId !== ownerId) {
          const err = new Error('Checkpoint owner authorization failed.');
          err.code = 'UNAUTHORIZED';
          throw err;
        }
        return JSON.parse(JSON.stringify(local));
      }
      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_checkpoint_get_v1', {
        owner_subject_in: ownerId,
        workflow_id_in: workflowId,
        run_id_in: runId,
        node_id_in: nodeId,
        phase_in: phase,
      });
      if (rpcRes.supported && isObj(rpcRes.value) && rpcRes.value.id) {
        return rpcRes.value;
      }
      return null;
    },

    async cleanupExpired(db, { ownerId = null, nowMs = Date.now() } = {}) {
      let deletedLocal = 0;
      for (const [id, wf] of workflows.entries()) {
        if (ownerId && wf.ownerId !== ownerId) continue;
        if (isTemporaryWorkflowExpired(wf, nowMs)) {
          workflows.delete(id);
          runsByWorkflow.delete(id);
          for (const cpKey of checkpoints.keys()) {
            if (cpKey.startsWith(`${id}::`)) checkpoints.delete(cpKey);
          }
          deletedLocal += 1;
        }
      }
      const rpcRes = await tryRpc(db, 'atax_mcp_workflow_cleanup_expired_v1', {
        owner_subject_in: ownerId,
      });
      const deletedRemote = rpcRes.supported && typeof rpcRes.value?.deletedWorkflows === 'number'
        ? rpcRes.value.deletedWorkflows
        : 0;
      return {
        deletedWorkflows: Math.max(deletedLocal, deletedRemote),
        cleanedAt: new Date(nowMs).toISOString(),
      };
    },

    async saveRunDebugTrace(db, trace) {
      if (!trace || !trace.workflowId || !trace.runId) return trace;
      const key = `${trace.workflowId}::${trace.runId}`;
      const cloned = JSON.parse(JSON.stringify(trace));
      debugTracesByRun.set(key, cloned);
      if (debugTracesByRun.size > 500) {
        const oldestKey = debugTracesByRun.keys().next().value;
        if (oldestKey) debugTracesByRun.delete(oldestKey);
      }
      // Persist bounded redacted debug trace durably so cross-isolate debug calls see nodes & edge payloads
      if (db && trace.ownerId) {
        const traceCp = createWorkflowCheckpointRecord({
          workflowId: trace.workflowId,
          runId: trace.runId,
          nodeId: '__run_debug_trace__',
          phase: 'output',
          payload: cloned,
          ownerId: trace.ownerId,
          maxBytes: 131072,
          nowMs: Date.now(),
        });
        await tryRpc(db, 'atax_mcp_workflow_checkpoint_put_v1', {
          owner_subject_in: trace.ownerId,
          payload: traceCp,
        });
      }
      return cloned;
    },

    async getRunDebugTrace(db, { ownerId, workflowId, runId }) {
      const key = `${workflowId}::${runId}`;
      const trace = debugTracesByRun.get(key) || null;
      if (trace) {
        if (trace.ownerId && ownerId && trace.ownerId !== ownerId) {
          const err = new Error('Workflow run owner authorization failed.');
          err.code = 'UNAUTHORIZED';
          throw err;
        }
        return JSON.parse(JSON.stringify(trace));
      }
      if (db && ownerId) {
        const rpcRes = await tryRpc(db, 'atax_mcp_workflow_checkpoint_get_v1', {
          owner_subject_in: ownerId,
          workflow_id_in: workflowId,
          run_id_in: runId,
          node_id_in: '__run_debug_trace__',
          phase_in: 'output',
        });
        if (rpcRes.supported && isObj(rpcRes.value) && isObj(rpcRes.value.payload)) {
          const payload = rpcRes.value.payload;
          if (payload.runId && Array.isArray(payload.nodes)) {
            debugTracesByRun.set(key, payload);
            return JSON.parse(JSON.stringify(payload));
          }
        }
      }
      return null;
    },

    async listCheckpointsForRun(db, { ownerId, workflowId, runId }) {
      const prefix = `${workflowId}::${runId}::`;
      const found = new Map();
      for (const [cpKey, cp] of checkpoints.entries()) {
        if (!cpKey.startsWith(prefix)) continue;
        if (cp.ownerId && ownerId && cp.ownerId !== ownerId) continue;
        found.set(`${cp.nodeId}::${cp.phase}`, JSON.parse(JSON.stringify(cp)));
      }
      if (db && typeof db.request === 'function') {
        try {
          const rows = await db.request(
            `capability_workflow_checkpoints?select=*&owner_subject=eq.${encodeURIComponent(ownerId)}&workflow_id=eq.${encodeURIComponent(workflowId)}&run_id=eq.${encodeURIComponent(runId)}&limit=256`
          );
          if (Array.isArray(rows)) {
            for (const row of rows) {
              if (!row?.node_id || !row?.phase) continue;
              const k = `${row.node_id}::${row.phase}`;
              if (!found.has(k)) {
                found.set(k, {
                  id: row.id,
                  workflowId: row.workflow_id || workflowId,
                  runId: row.run_id || runId,
                  ownerId: row.owner_subject || ownerId,
                  nodeId: row.node_id,
                  phase: row.phase,
                  payload: row.payload,
                  sizeBytes: row.size_bytes ?? 0,
                  truncated: Boolean(row.truncated),
                  redacted: Boolean(row.redacted),
                  capturedAt: row.captured_at || row.created_at || null,
                });
              }
            }
          }
        } catch {
          // Gracefully fall back to local checkpoints when direct REST table access is unavailable.
        }
      }
      return Array.from(found.values());
    },

    async getRunById(db, { ownerId, workflowId = null, runId }) {
      if (!runId) return null;
      if (workflowId) {
        const local = (runsByWorkflow.get(workflowId) || []).find((r) => r.id === runId && r.ownerId === ownerId);
        if (local) return JSON.parse(JSON.stringify(local));
      } else {
        for (const list of runsByWorkflow.values()) {
          const match = list.find((r) => r.id === runId && r.ownerId === ownerId);
          if (match) return JSON.parse(JSON.stringify(match));
        }
      }
      if (db && typeof db.request === 'function') {
        try {
          const wfFilter = workflowId ? `&workflow_id=eq.${encodeURIComponent(workflowId)}` : '';
          const rows = await db.request(
            `capability_workflow_runs?select=*&owner_subject=eq.${encodeURIComponent(ownerId)}&id=eq.${encodeURIComponent(runId)}${wfFilter}&limit=1`
          );
          if (Array.isArray(rows) && rows.length > 0) {
            const r = rows[0];
            return {
              id: r.id,
              workflowId: r.workflow_id,
              workflowRevision: r.workflow_revision,
              ownerId: r.owner_subject,
              status: r.status,
              nodeSummaries: Array.isArray(r.node_summaries) ? r.node_summaries : [],
              finalOutputSummary: r.final_output_summary ?? null,
              failure: r.failure ?? null,
              durationMs: r.duration_ms ?? 0,
              startedAt: r.started_at,
              updatedAt: r.updated_at,
              completedAt: r.completed_at,
              definitionSnapshot: r.definition_snapshot ?? null,
            };
          }
        } catch {
          // Fall through if table unavailable
        }
      }
      return null;
    },

    async listRecentRuns(db, { ownerId, sinceMs, untilMs = Date.now(), workflowId = null, status = null, limit = 50 }) {
      const merged = new Map();
      const sinceIso = new Date(sinceMs).toISOString();
      const fetchLimit = Math.max(1, Math.min(Number(limit) || 50, 200));

      const addRun = (r, wfMeta = null) => {
        if (!r || !r.id) return;
        if (r.ownerId && r.ownerId !== ownerId) return;
        if (workflowId && r.workflowId !== workflowId) return;
        if (status && r.status !== status) return;
        const tsMs = Date.parse(r.startedAt || r.updatedAt || r.completedAt || '');
        if (!Number.isFinite(tsMs) || tsMs < sinceMs || tsMs > untilMs) return;
        const localWf = wfMeta || workflows.get(r.workflowId) || null;
        merged.set(r.id, {
          runId: r.id,
          workflowId: r.workflowId,
          workflowName: localWf?.definition?.name || localWf?.name || r.workflowName || r.workflowId,
          workflowKind: localWf?.kind || r.workflowKind || null,
          workflowRevision: r.workflowRevision ?? 1,
          status: r.status,
          durationMs: r.durationMs ?? 0,
          startedAt: r.startedAt || null,
          completedAt: r.completedAt || null,
          stepCount: Array.isArray(r.nodeSummaries) ? r.nodeSummaries.length : (r.stepCount ?? 0),
          failure: r.failure ?? null,
          finalOutputSummary: r.finalOutputSummary ?? null,
        });
      };

      if (db && typeof db.request === 'function') {
        try {
          const wfFilter = workflowId ? `&workflow_id=eq.${encodeURIComponent(workflowId)}` : '';
          const statusFilter = status ? `&status=eq.${encodeURIComponent(status)}` : '';
          const rows = await db.request(
            `capability_workflow_runs?select=*&owner_subject=eq.${encodeURIComponent(ownerId)}&started_at=gte.${encodeURIComponent(sinceIso)}${wfFilter}${statusFilter}&order=started_at.desc&limit=${fetchLimit}`
          );
          if (Array.isArray(rows)) {
            for (const r of rows) {
              addRun({
                id: r.id,
                workflowId: r.workflow_id,
                workflowRevision: r.workflow_revision,
                ownerId: r.owner_subject,
                status: r.status,
                nodeSummaries: Array.isArray(r.node_summaries) ? r.node_summaries : [],
                finalOutputSummary: r.final_output_summary ?? null,
                failure: r.failure ?? null,
                durationMs: r.duration_ms ?? 0,
                startedAt: r.started_at,
                updatedAt: r.updated_at,
                completedAt: r.completed_at,
              });
            }
          }
        } catch {
          // Gracefully fall back to local run store when REST table query is unavailable.
        }
      }

      for (const [wfId, list] of runsByWorkflow.entries()) {
        if (workflowId && wfId !== workflowId) continue;
        const wf = workflows.get(wfId) || null;
        for (const r of list) {
          addRun(r, wf);
        }
      }

      return Array.from(merged.values())
        .sort((a, b) => Date.parse(b.startedAt || '') - Date.parse(a.startedAt || ''))
        .slice(0, fetchLimit);
    },

    // Snapshot for UI dashboard routes
    listAllActiveForOwner(ownerId, nowMs = Date.now()) {
      const items = [];
      for (const wf of workflows.values()) {
        if (ownerId && wf.ownerId !== ownerId) continue;
        if (isTemporaryWorkflowExpired(wf, nowMs)) continue;
        const runs = (runsByWorkflow.get(wf.id) || []).filter((r) => !ownerId || r.ownerId === ownerId);
        items.push({
          ...wf,
          runs: runs.slice(0, 10),
        });
      }
      return items.sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));
    },
  };
}

export const defaultWorkflowPersistenceStore = createWorkflowPersistenceStore();

/**
 * Creates a complete Unified Capability Workflow service bound to the Worker's
 * Stock Capability registry, Custom Capability resolver, and persistence store.
 */
import {
  REMOTE_WORKFLOW_NODE_KIND,
} from '../../shared/remote-workflow-protocol.mjs';
import {
  createRemoteWorkflowAdapter,
} from './remote-workflow-adapter.mjs';

export function createCapabilityWorkflowService({
  storageVolumeExecutor = null,
  storageVolumeRegistry = null,
  hydraDriveExecutor = null,
  fernaFurnaceExecutor = null,
  terraBurrowExecutor = null,
  brainContextExecutor = null,
  remoteWorkflowAdapter = null,
  localWorkerStore = null,
  dispatchStore = null,
  moduleAdapterRegistry = null,
  getTools = () => [],
  invokeTool = async () => {
    throw new Error('Internal capability tool invoker not configured.');
  },
  invokeCustomEndpoint = null,
  listCustomCapabilities = null,
  canUseScope = () => true,
  store = defaultWorkflowPersistenceStore,
  dispatcher = null,
} = {}) {
  const effectiveRemoteWorkflowAdapter =
    remoteWorkflowAdapter ||
    (localWorkerStore || dispatchStore
      ? createRemoteWorkflowAdapter({ localWorkerStore, dispatchStore })
      : null);
  const adapterRegistry = moduleAdapterRegistry && typeof moduleAdapterRegistry.getByNodeKind === 'function'
    ? moduleAdapterRegistry
    : createWorkflowNodeAdapterRegistry();
  const activeRunControllers = new Map(); // runId -> AbortController
  async function loadCustomCapabilities({ db, principal, query = null }) {
    if (typeof listCustomCapabilities === 'function') {
      const items = await listCustomCapabilities({ db, principal, query });
      return Array.isArray(items) ? items : [];
    }
    if (!db || typeof db.rpc !== 'function') return [];
    try {
      const rows = await db.rpc('atax_mcp_capabilities_search_v1', {
        query_in: query || null,
      });
      if (!Array.isArray(rows)) return [];
      const endpointsByCapId = new Map();
      const missingEndpointCaps = rows.filter(
        (row) => !Array.isArray(row?.endpoints) && Number(row?.endpoint_count ?? 0) > 0
      );
      if (missingEndpointCaps.length > 0 && typeof db.request === 'function') {
        try {
          const epRows = await db.request('capability_endpoints?select=*&order=slug.asc');
          if (Array.isArray(epRows)) {
            for (const ep of epRows) {
              if (!ep || !ep.capability_id) continue;
              if (ep.endpoint_role === 'definition' && (!ep.execution_kind || ep.execution_kind === 'none')) continue;
              const list = endpointsByCapId.get(ep.capability_id) || [];
              list.push(ep);
              endpointsByCapId.set(ep.capability_id, list);
            }
          }
        } catch {
          // Fall back to per-capability resolve below if direct table query is unavailable.
        }
      }
      if (missingEndpointCaps.length > 0 && endpointsByCapId.size === 0) {
        const resolvedList = await Promise.all(
          missingEndpointCaps.slice(0, 25).map(async (row) => {
            try {
              const res = await db.rpc('atax_mcp_capability_resolve_v1', {
                slug_or_id_in: row.slug || row.id,
              });
              const eps = Array.isArray(res?.endpoints)
                ? res.endpoints.filter(
                    (ep) => !(ep?.endpoint_role === 'definition' && (!ep?.execution_kind || ep.execution_kind === 'none'))
                  )
                : [];
              return { capId: row.id || row.slug, eps };
            } catch {
              return { capId: row.id || row.slug, eps: [] };
            }
          })
        );
        for (const item of resolvedList) {
          if (item.eps.length > 0) endpointsByCapId.set(item.capId, item.eps);
        }
      }
      return rows.map((row) => {
        const rawEndpoints = Array.isArray(row.endpoints)
          ? row.endpoints
          : (endpointsByCapId.get(row.id) || endpointsByCapId.get(row.slug) || []);
        return {
          id: row.id || row.slug,
          slug: row.slug || row.id,
          category: 'custom',
          name: row.name || row.slug,
          description: String(row.description || '').slice(0, 280),
          status: row.status || 'active',
          endpoints: rawEndpoints.map((ep) => ({
            id: ep.id || ep.slug,
            slug: ep.slug || ep.id,
            capabilityId: row.id || row.slug,
            capabilitySlug: row.slug || row.id,
            category: 'custom',
            name: ep.name || ep.slug,
            description: String(ep.description || '').slice(0, 280),
            scope: ep.scope || 'atax:write',
            sideEffect: ep.side_effect || ep.sideEffect || 'write',
            confirmationRequired: Boolean(ep.confirmation_required ?? ep.confirmationRequired),
            status: ep.status || row.status || 'active',
            executionKind: ep.execution_kind || ep.executionKind || 'api',
            method: ep.method || null,
            urlTemplate: ep.url_template || ep.urlTemplate || null,
            inputSchema: ep.input_schema || ep.inputSchema || { type: 'object', properties: {} },
            outputSchema: ep.output_schema || ep.outputSchema || { type: 'object' },
          })),
        };
      });
    } catch {
      return [];
    }
  }

  const CUSTOM_CATALOG_TTL_MS = 30_000;
  let _customCatalogCache = null;

  async function loadCustomCapabilitiesCached({ db, principal }) {
    if (typeof listCustomCapabilities === 'function') {
      return loadCustomCapabilities({ db, principal });
    }
    const now = Date.now();
    const cacheKey = String(principal?.id || '');
    if (_customCatalogCache && _customCatalogCache.key === cacheKey && (now - _customCatalogCache.ts) < CUSTOM_CATALOG_TTL_MS) {
      return _customCatalogCache.items;
    }
    const items = await loadCustomCapabilities({ db, principal });
    _customCatalogCache = { key: cacheKey, ts: now, items };
    return items;
  }

  function definitionUsesCustomEndpoints(definition) {
    if (!definition || !Array.isArray(definition.nodes)) return true;
    return definition.nodes.some((n) => {
      if (!n || typeof n !== 'object') return false;
      const cat = n.capabilityCategory || n.category;
      return cat === 'custom' || (!cat && !isWorkflowInvokeNode(n) && n.kind !== 'script' && n.kind !== 'branch' && n.kind !== 'eval' && n.kind !== 'transform' && n.kind !== 'condition');
    });
  }

  /**
   * Loads the transitive Workflow dependency graph (both outgoing callees and,
   * when selfWorkflowId is provided, existing principal-owned callers) against
   * current persisted revisions so compose/validate/edit/save/execute all
   * reject direct and indirect cycles.
   */
  async function loadTransitiveWorkflowGraph({
    db,
    principal,
    rootDefinition,
    selfWorkflowId = null,
    includeCallers = false,
    nowMs = Date.now(),
  }) {
    const knownMap = new Map();
    const queue = [];
    const seen = new Set();

    const enqueueRefs = (def) => {
      for (const ref of extractReferencedWorkflows(def)) {
        if (ref.targetWorkflowId && !seen.has(ref.targetWorkflowId)) {
          seen.add(ref.targetWorkflowId);
          queue.push(ref.targetWorkflowId);
        }
      }
    };

    enqueueRefs(rootDefinition);

    // When editing an existing workflow, also load other principal-owned workflows
    // so cycles introduced by modifying a callee (e.g. A->B exists, now editing B->A)
    // are caught immediately.
    if (includeCallers && selfWorkflowId) {
      // Bound caller scan to saved workflows (temporary workflows cannot be
      // referenced as reusable subworkflows) and cap total fetches so
      // Cloudflare Workers' 50-subrequest budget is never exhausted.
      const summaries = await store.listWorkflows(db, {
        ownerId: principal.id,
        kind: 'saved',
        limit: 20,
        nowMs,
      }).catch(() => []);
      for (const item of summaries) {
        if (item?.id && item.kind !== 'temporary' && item.id !== selfWorkflowId && !seen.has(item.id)) {
          seen.add(item.id);
          queue.push(item.id);
        }
      }
    }

    const maxTransitiveLoads = includeCallers ? 25 : 40;
    while (queue.length > 0 && knownMap.size < maxTransitiveLoads) {
      const subId = queue.shift();
      if (subId === selfWorkflowId) continue;
      if (typeof subId === 'string' && subId.startsWith('run:')) {
        const snapRunId = subId.slice(4);
        const histRun = await store.getRunById(db, { ownerId: principal.id, runId: snapRunId }).catch(() => null);
        if (histRun?.definitionSnapshot) {
          knownMap.set(subId, { id: subId, kind: 'historical_snapshot', definition: histRun.definitionSnapshot, sourceRunId: snapRunId, sourceWorkflowId: histRun.workflowId || null });
          if (histRun.workflowId && histRun.workflowId !== selfWorkflowId && !knownMap.has(histRun.workflowId)) {
            knownMap.set(histRun.workflowId, { id: histRun.workflowId, kind: 'historical_snapshot', definition: histRun.definitionSnapshot, sourceRunId: snapRunId });
          }
          enqueueRefs(histRun.definitionSnapshot);
        }
        continue;
      }
      const full = await store.getWorkflow(db, {
        ownerId: principal.id,
        workflowId: subId,
        nowMs,
      }).catch(() => null);
      if (full) {
        knownMap.set(full.id, full);
        enqueueRefs(full.definition);
      }
    }

    return knownMap;
  }

  async function buildEndpointResolver({ db, principal, definition = null }) {
    const tools = getTools();
    const needsCustom = definitionUsesCustomEndpoints(definition);
    const customCatalog = needsCustom ? await loadCustomCapabilitiesCached({ db, principal }) : [];

    const customByKey = new Map();
    for (const cap of customCatalog) {
      if (cap.id) customByKey.set(cap.id, cap);
      if (cap.slug) customByKey.set(cap.slug, cap);
    }

    return ({ category, capabilityId, endpointId }) => {
      if (category === 'stock') {
        const found = resolveStockCapabilityEndpoint({
          tools,
          capabilityId,
          endpointId,
          principal,
          canUseScope,
        });
        return found ? found.endpoint : null;
      }
      if (category === 'custom') {
        const cap = customByKey.get(capabilityId);
        if (!cap) return null;
        const ep = (cap.endpoints || []).find((e) => e.id === endpointId || e.slug === endpointId);
        if (!ep) return null;
        return { ...ep, status: ep.status || cap.status || 'active' };
      }
      return null;
    };
  }

  const DISCOVERY_STOP_WORDS = new Set([
    'a', 'an', 'the', 'to', 'of', 'in', 'on', 'for', 'from', 'with', 'by', 'at', 'as',
    'is', 'are', 'be', 'do', 'does', 'how', 'can', 'could', 'should', 'would', 'i', 'we',
    'you', 'my', 'our', 'via', 'using', 'use', 'through', 'into', 'this', 'that', 'and', 'or',
  ]);

  const DISCOVERY_SYNONYMS = {
    repo: ['repository', 'repositories'],
    repos: ['repository', 'repositories'],
    repository: ['repo', 'repos'],
    repositories: ['repo', 'repos', 'repository'],
    inspect: ['view', 'check', 'examine', 'metadata', 'details', 'lookup'],
    read: ['get', 'fetch', 'view', 'contents', 'cat'],
    get: ['read', 'fetch'],
    file: ['files', 'contents', 'path', 'source'],
    files: ['file', 'contents', 'directory', 'entries', 'tree'],
    list: ['directory', 'entries', 'enumerate', 'ls', 'tree'],
    source: ['code', 'file', 'files', 'repository'],
    code: ['source', 'file', 'files', 'codebase', 'repository'],
    codebase: ['source', 'code', 'repository', 'file'],
    private: ['vault', 'account'],
    github: ['gh', 'repository', 'repo'],
    gh: ['github'],
  };

  const INACTIVE_CAPABILITY_STATUSES = new Set([
    'inactive', 'disabled', 'deprecated', 'archived', 'stale', 'placeholder', 'draft', 'deleted',
  ]);

  const PLACEHOLDER_PATTERN = /\b(?:placeholder|stub|deprecated|legacy[-_\s]?github|obsolete)\b/i;

  function isStaleOrPlaceholderEntry(entry) {
    if (!entry || typeof entry !== 'object') return true;
    const status = String(entry.status || 'active').trim().toLowerCase();
    if (INACTIVE_CAPABILITY_STATUSES.has(status)) return true;
    const text = `${entry.id || ''} ${entry.slug || ''} ${entry.name || ''} ${entry.description || ''}`;
    return PLACEHOLDER_PATTERN.test(text);
  }

  function tokenizeDiscoveryQuery(raw) {
    const cleaned = String(raw || '').toLowerCase().replace(/[^a-z0-9_.-]+/g, ' ').trim();
    if (!cleaned) return [];
    const tokens = cleaned
      .split(/\s+/)
      .flatMap((part) => part.split(/[_-]+/))
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && !DISCOVERY_STOP_WORDS.has(t));
    return [...new Set(tokens)];
  }

  function scoreEndpointForQuery(ep, cap, rawQuery, tokens) {
    const epName = `${ep.id || ''} ${ep.slug || ''} ${ep.name || ''}`.toLowerCase();
    const epDesc = String(ep.description || '').toLowerCase();
    const epKeywords = Array.isArray(ep.discoveryKeywords) ? ep.discoveryKeywords.join(' ').toLowerCase() : '';
    const schemaProps = ep.inputSchema?.properties && typeof ep.inputSchema.properties === 'object'
      ? Object.entries(ep.inputSchema.properties)
          .map(([k, v]) => `${k} ${v?.description || ''}`)
          .join(' ')
          .toLowerCase()
      : '';
    const capText = `${cap.name || ''} ${cap.slug || ''} ${cap.description || ''}`.toLowerCase();
    const epFull = `${epName} ${epDesc} ${epKeywords} ${schemaProps}`;

    let score = 0;
    let directHits = 0;
    let synonymHits = 0;

    if (rawQuery && epName.includes(rawQuery)) score += 60;
    else if (rawQuery && (epDesc.includes(rawQuery) || epKeywords.includes(rawQuery))) score += 35;

    for (const token of tokens) {
      const inName = epName.includes(token);
      const inKw = epKeywords.includes(token);
      const inDesc = epDesc.includes(token);
      const inSchema = schemaProps.includes(token);

      if (inName) {
        score += 22;
        directHits += 1;
      } else if (inKw) {
        score += 18;
        directHits += 1;
      } else if (inDesc) {
        score += 12;
        directHits += 1;
      } else if (inSchema) {
        score += 5;
        directHits += 1;
      } else {
        const syns = DISCOVERY_SYNONYMS[token] || [];
        const matchedSyn = syns.some((syn) => epName.includes(syn) || epKeywords.includes(syn) || epDesc.includes(syn));
        if (matchedSyn) {
          score += 9;
          synonymHits += 1;
        } else if (capText.includes(token)) {
          score += 2;
        }
      }
    }

    const totalHits = directHits + synonymHits;
    if (tokens.length === 1) {
      if (score === 0 && !epFull.includes(tokens[0])) return 0;
      return score;
    }

    // Require strong multi-token relevance for natural-language queries
    const minRequiredHits = tokens.length <= 2 ? tokens.length : Math.max(2, Math.ceil(tokens.length * 0.6));
    if (rawQuery && epFull.includes(rawQuery)) return score;
    if (directHits === 0 || totalHits < minRequiredHits) return 0;

    // Bonus for stock first-class endpoints and high token coverage
    if (totalHits === tokens.length) score += 20;
    if (directHits === tokens.length) score += 15;
    if (ep.category === 'stock') score += 4;
    return score;
  }

  function buildExampleInputForEndpoint(ep) {
    if (Array.isArray(ep.examples) && ep.examples.length > 0 && ep.examples[0]?.input && typeof ep.examples[0].input === 'object') {
      return { ...ep.examples[0].input };
    }
    const props = ep.inputSchema?.properties && typeof ep.inputSchema.properties === 'object'
      ? ep.inputSchema.properties
      : {};
    const required = Array.isArray(ep.inputSchema?.required) ? ep.inputSchema.required : [];
    const input = {};
    for (const key of required) {
      input[key] = `<${key}>`;
    }
    if (Object.prototype.hasOwnProperty.call(props, 'account') && !Object.prototype.hasOwnProperty.call(input, 'account')) {
      input.account = '<VAULT_ACCOUNT_ALIAS>';
    }
    return input;
  }

  async function discoverCapabilities({ db, principal, env = null, fetcher = globalThis.fetch, category = 'all', query = '', capabilityId = null, moduleCategory = null, includeModuleNodes = true }) {
    const q = String(query || '').trim().toLowerCase();
    const tokens = tokenizeDiscoveryQuery(q);
    const wantStock = category === 'all' || category === 'stock';
    const wantCustom = category === 'all' || category === 'custom';

    const stock = wantStock
      ? buildStockCapabilityCatalog({ tools: getTools(), principal, canUseScope })
      : [];

    const stockEndpointIds = new Set();
    for (const cap of stock) {
      for (const ep of cap.endpoints || []) {
        if (ep.id) stockEndpointIds.add(String(ep.id).toLowerCase());
        if (ep.slug) stockEndpointIds.add(String(ep.slug).toLowerCase());
      }
    }

    const rawCustom = wantCustom
      ? await loadCustomCapabilities({ db, principal, query: null })
      : [];

    // Filter out stale, inactive, placeholder, or duplicate custom capabilities/endpoints
    const custom = rawCustom
      .filter((cap) => !isStaleOrPlaceholderEntry(cap))
      .map((cap) => {
        const cleanEndpoints = (cap.endpoints || []).filter((ep) => {
          if (isStaleOrPlaceholderEntry(ep)) return false;
          const idKey = String(ep.id || '').toLowerCase();
          const slugKey = String(ep.slug || '').toLowerCase();
          if (stockEndpointIds.has(idKey) || stockEndpointIds.has(slugKey)) return false;
          return true;
        });
        return { ...cap, endpoints: cleanEndpoints, endpointCount: cleanEndpoints.length };
      })
      .filter((cap) => cap.endpoints.length > 0 || !q);

    let combined = [...stock, ...custom];
    if (capabilityId) {
      const target = String(capabilityId).trim();
      combined = combined.filter((c) => c.id === target || c.slug === target);
    }

    let topRankedEndpoint = null;
    let topRankedCap = null;
    let topRankedScore = 0;

    if (q) {
      const scoredCaps = [];
      for (const cap of combined) {
        const capMetaText = `${cap.name} ${cap.slug} ${cap.description}`.toLowerCase();
        const capDirectMatch = capMetaText.includes(q);
        const scoredEndpoints = (cap.endpoints || [])
          .map((ep) => ({ ep, score: scoreEndpointForQuery(ep, cap, q, tokens) }))
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score || String(a.ep.id).localeCompare(String(b.ep.id)));

        if (scoredEndpoints.length > 0) {
          const best = scoredEndpoints[0];
          if (best.score > topRankedScore) {
            topRankedScore = best.score;
            topRankedEndpoint = best.ep;
            topRankedCap = cap;
          }
          scoredCaps.push({
            cap: {
              ...cap,
              endpoints: scoredEndpoints.map((item) => item.ep),
              endpointCount: scoredEndpoints.length,
            },
            score: best.score + (capDirectMatch ? 10 : 0),
          });
        } else if (capDirectMatch) {
          scoredCaps.push({ cap, score: 15 });
        }
      }
      scoredCaps.sort((a, b) => b.score - a.score || (a.cap.category === 'stock' ? -1 : 1));
      combined = scoredCaps.map((item) => item.cap);
    }

    const executionContract = buildCapabilityDiscoveryExecutionContract();

    const formattedCapabilities = combined.map((cap) => ({
      id: cap.id,
      slug: cap.slug,
      category: cap.category,
      name: cap.name,
      description: cap.description,
      status: cap.status || 'active',
      endpointCount: (cap.endpoints || []).length,
      endpoints: (cap.endpoints || []).map((ep, epIndex) => {
        const accountRouting = ep.accountRouting ?? buildEndpointAccountRouting(ep);
        const connectorPreference = ep.connectorPreference ?? buildEndpointConnectorPreference(ep);
        const requiredInputs = Array.isArray(ep.inputSchema?.required) ? ep.inputSchema.required : [];
        const workflowRef = ep.workflowRef || {
          nodeKind: 'capability_endpoint',
          capabilityCategory: cap.category,
          capabilityId: cap.slug || cap.id,
          endpointId: ep.id,
        };
        // Include full schemas when capabilityId is targeted OR for top 10 matches of a natural-language query
        const includeEndpointSchema = Boolean(capabilityId) || (Boolean(q) && epIndex < 10);
        return {
          id: ep.id,
          slug: ep.slug,
          name: ep.name,
          description: ep.description,
          sideEffect: ep.sideEffect,
          confirmationRequired: Boolean(ep.confirmationRequired),
          scope: ep.scope,
          workflowRef,
          requiredInputs,
          ...(accountRouting ? { accountRouting } : {}),
          ...(connectorPreference ? { connectorPreference } : {}),
          ...(Array.isArray(ep.examples) && ep.examples.length > 0 ? { examples: ep.examples } : {}),
          ...(includeEndpointSchema
            ? { inputSchema: ep.inputSchema, outputSchema: ep.outputSchema }
            : { inputKeys: Object.keys(ep.inputSchema?.properties || {}) }),
        };
      }),
    }));

    let recommendedWorkflow = null;
    if (q && topRankedEndpoint && topRankedCap) {
      const topAccountRouting = topRankedEndpoint.accountRouting ?? buildEndpointAccountRouting(topRankedEndpoint);
      const topConnectorPreference = topRankedEndpoint.connectorPreference ?? buildEndpointConnectorPreference(topRankedEndpoint);
      recommendedWorkflow = {
        mcpEndpoint: 'atax_workflow',
        composeOperation: 'compose',
        executeOperation: 'execute',
        ...(topAccountRouting ? { accountRouting: topAccountRouting } : {}),
        ...(topConnectorPreference ? { connectorPreference: topConnectorPreference } : {}),
        definition: {
          name: `Run ${topRankedEndpoint.id}`,
          schemaVersion: 1,
          nodes: [
            {
              id: 'step_1',
              kind: 'capability_endpoint',
              capabilityCategory: topRankedCap.category,
              capabilityId: topRankedCap.slug || topRankedCap.id,
              endpointId: topRankedEndpoint.id,
              input: buildExampleInputForEndpoint(topRankedEndpoint),
            },
          ],
          edges: [],
          outputNodeId: 'step_1',
        },
      };
    }

    let moduleNodes = null;
    if (includeModuleNodes !== false && adapterRegistry && typeof adapterRegistry.listNodeKinds === 'function') {
      const catFilter = moduleCategory ? String(moduleCategory).trim().toLowerCase() : null;
      const registeredKinds = adapterRegistry.listNodeKinds();
      const grouped = new Map();
      for (const kind of registeredKinds) {
        const adapter = adapterRegistry.getByNodeKind(kind);
        if (!adapter) continue;
        const modCat = String(adapter.category || adapter.moduleCategory || 'techne').toLowerCase();
        if (catFilter && modCat !== catFilter) continue;
        const opsForKind = Array.isArray(adapter.operations?.[kind])
          ? adapter.operations[kind]
          : Array.isArray(adapter.operations)
            ? adapter.operations
            : Object.keys(adapter.operations || {});
        if (q) {
          const hay = `${modCat} ${kind} ${opsForKind.join(' ')}`.toLowerCase();
          if (!tokens.some((tok) => hay.includes(tok)) && !hay.includes(q)) continue;
        }
        if (!grouped.has(modCat)) {
          grouped.set(modCat, { category: modCat, adapters: [] });
        }
        grouped.get(modCat).adapters.push({
          nodeKind: kind,
          moduleCategory: modCat,
          operations: opsForKind,
          portSpec: adapter.portSpec?.[kind] || adapter.portSpec || {},
        });
      }
      const categoryEntries = Array.from(grouped.values()).sort((a, b) => a.category.localeCompare(b.category));
      moduleNodes = {
        categories: categoryEntries,
        totalAdapters: categoryEntries.reduce((acc, c) => acc + c.adapters.length, 0),
        nodeKinds: categoryEntries.flatMap((c) => c.adapters.map((a) => a.nodeKind)),
      };
    }

    let reusableWorkflows = [];
    if (principal?.id) {
      try {
        reusableWorkflows = await store.listWorkflows(db, {
          ownerId: principal.id,
          kind: 'saved',
          scope: 'reusable',
          query: q,
          includeDeprecated: false,
          limit: q ? 10 : 20,
        });
      } catch {
        reusableWorkflows = [];
      }
    }

    let remoteWorkers = [];
    if (effectiveRemoteWorkflowAdapter && typeof effectiveRemoteWorkflowAdapter.listRemoteWorkers === 'function') {
      try {
        remoteWorkers = await effectiveRemoteWorkflowAdapter.listRemoteWorkers({ query: q, env, fetcher, db });
      } catch {
        remoteWorkers = [];
      }
    }

    return {
      categories: ['stock', 'custom'],
      count: formattedCapabilities.length,
      executionContract,
      reusePolicy: {
        checkBeforeCreate: true,
        action: 'reuse_or_compose_before_creating',
        reusableWorkflowCount: reusableWorkflows.length,
        guidance: reusableWorkflows.length > 0
          ? 'Inspect matching reusableWorkflows first. Reuse an existing workflow or compose them with sub_workflow nodes before creating a new workflow.'
          : 'No matching reusable workflow found. Compose a new workflow and save it if generally reusable.',
      },
      reusableWorkflows,
      remoteWorkers,
      ...(moduleNodes ? { moduleNodes } : {}),
      ...(recommendedWorkflow ? { recommendedWorkflow } : {}),
      capabilities: formattedCapabilities,
    };
  }

  async function composeWorkflow({
    db,
    principal,
    definition = null,
    intention = null,
    assist = false,
    workingBrain = null,
    constraints = {},
    saveDraft = false,
    providerAccounts = null,
    env = {},
    kind = 'temporary',
    name = null,
    description = null,
    tags = null,
    preventDuplicate = false,
    reuseExisting = false,
    nowMs = Date.now(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');

    // Phase 4: Optional Indra-assisted workflow composition (manual composition unaffected)
    if ((assist || (typeof intention === 'string' && intention.trim())) && !definition) {
      const indra = createIndraService({ env, principal });
      let availableNodes = [];
      try {
        const catalog = await listAvailableWorkflowNodes({ db, principal, env, includeCapabilities: true, limit: 200 });
        availableNodes = [
          ...(Array.isArray(catalog?.capabilityNodes) ? catalog.capabilityNodes : []),
          ...(Array.isArray(catalog?.capabilities) ? catalog.capabilities : []),
        ];
      } catch {
        availableNodes = [];
      }
      const savedWorkflows = await store.listWorkflows(db, {
        ownerId: principal.id,
        kind: 'saved',
        limit: 50,
        nowMs,
      }).catch(() => []);
      const historicalWorkflows = await store.listRuns(db, {
        ownerId: principal.id,
        status: 'completed',
        limit: 30,
        nowMs,
      }).catch(() => []);

      const assisted = await indra.assistWorkflowComposition({
        intention,
        availableNodes,
        savedWorkflows,
        historicalWorkflows,
        workingBrain,
        constraints: { ...(constraints || {}), ...(name ? { name } : {}) },
        providerAccounts,
      });

      if (!assisted.ok || assisted.status === 'needs_clarification' || !assisted.proposedWorkflow) {
        return {
          entityKind: WORKFLOW_ENTITY_KIND,
          mode: 'indra_assisted',
          autoExecuted: false,
          ...assisted,
        };
      }

      const proposedDef = normalizeWorkflowDefinition({
        schemaVersion: 1,
        ...assisted.proposedWorkflow,
        ...(name ? { name } : {}),
        ...(description !== null && description !== undefined ? { description } : {}),
      });
      const endpointResolver = await buildEndpointResolver({ db, principal, definition: proposedDef });
      const knownWorkflowsById = await loadTransitiveWorkflowGraph({ db, principal, rootDefinition: proposedDef, nowMs });
      const validation = validateWorkflowDefinition(proposedDef, {
        endpointResolver,
        adapterRegistry,
        knownWorkflowsById,
        maxSubworkflowDepth: proposedDef.policy?.maxDepth ?? MAX_SUBWORKFLOW_DEPTH,
        maxTotalNodes: proposedDef.policy?.maxTotalNodes ?? MAX_TOTAL_EXECUTION_NODES,
      });
      if (!validation.valid) {
        const err = new Error(`Indra-composed workflow failed deterministic validation: ${validation.errors.join(' ')}`);
        err.code = validation.transitiveGraph?.cyclePath ? 'TRANSITIVE_WORKFLOW_CYCLE' : 'VALIDATION_FAILED';
        err.validation = validation;
        throw err;
      }

      let draftRecord = null;
      if (saveDraft) {
        draftRecord = await composeWorkflow({
          db,
          principal,
          definition: proposedDef,
          kind,
          name,
          description,
          tags,
          preventDuplicate,
          reuseExisting,
          nowMs,
        });
      }

      return {
        entityKind: WORKFLOW_ENTITY_KIND,
        mode: 'indra_assisted',
        status: 'proposed',
        autoExecuted: false,
        valid: true,
        proposedWorkflow: proposedDef,
        validation,
        rationale: assisted.rationale || null,
        selectedCandidates: assisted.selectedCandidates || [],
        indraRouting: assisted.indraRouting || null,
        ...(draftRecord ? { draft: draftRecord } : {}),
      };
    }
    if (kind === 'task' || (definition && definition.kind === 'task')) {
      const err = new Error('Workflow kind "task" has been removed; Capability Workflow is the sole executable work entity.');
      err.code = 'VALIDATION_FAILED';
      throw err;
    }
    if (kind !== 'temporary' && kind !== 'saved') {
      const err = new Error(`Invalid workflow kind "${kind}". Allowed: temporary, saved.`);
      err.code = 'VALIDATION_FAILED';
      throw err;
    }
    const normalizedDef = normalizeWorkflowDefinition({
      schemaVersion: 1,
      ...definition,
      ...(name ? { name } : {}),
      ...(description !== null && description !== undefined ? { description } : {}),
      ...(Array.isArray(tags) ? { tags: normalizeWorkflowTags(tags) } : (Array.isArray(definition?.tags) ? { tags: normalizeWorkflowTags(definition.tags) } : {})),
    });

    const endpointResolver = await buildEndpointResolver({ db, principal, definition: normalizedDef });
    const knownWorkflowsById = await loadTransitiveWorkflowGraph({
      db,
      principal,
      rootDefinition: normalizedDef,
      nowMs,
    });
    const validation = validateWorkflowDefinition(normalizedDef, {
      endpointResolver,
      adapterRegistry,
      knownWorkflowsById,
      maxSubworkflowDepth: normalizedDef.policy?.maxDepth ?? MAX_SUBWORKFLOW_DEPTH,
      maxTotalNodes: normalizedDef.policy?.maxTotalNodes ?? MAX_TOTAL_EXECUTION_NODES,
    });
    if (!validation.valid) {
      const err = new Error(`Invalid workflow definition: ${validation.errors.join(' ')}`);
      err.code = validation.transitiveGraph?.cyclePath ? 'TRANSITIVE_WORKFLOW_CYCLE' : 'VALIDATION_FAILED';
      err.validation = validation;
      throw err;
    }

    const baseRecord = kind === 'saved'
      ? createSavedWorkflowRecord({ ownerId: principal.id, definition: normalizedDef, scope: 'reusable', nowMs })
      : createTemporaryWorkflowRecord({ ownerId: principal.id, definition: normalizedDef, nowMs });

    const record = {
      ...baseRecord,
      entityKind: WORKFLOW_ENTITY_KIND,
      kind,
      name: normalizedDef.name || baseRecord.id,
      description: normalizedDef.description || '',
      tags: normalizeWorkflowTags(normalizedDef.tags),
    };

    let reuseCandidates = [];
    try {
      const existingSaved = await store.listWorkflows(db, {
        ownerId: principal.id,
        kind: 'saved',
        scope: 'reusable',
        includeDeprecated: false,
        limit: 100,
        nowMs,
      });
      reuseCandidates = findEquivalentWorkflowMatches(normalizedDef, existingSaved);
    } catch {
      reuseCandidates = [];
    }
    const exactMatch = reuseCandidates.find((c) => c.matchType === 'exact_graph') || null;
    if (exactMatch && (preventDuplicate || reuseExisting)) {
      return {
        workflowId: exactMatch.workflowId,
        reusedExisting: true,
        created: false,
        kind: 'saved',
        scope: 'reusable',
        name: exactMatch.name,
        slug: exactMatch.slug ?? null,
        tags: exactMatch.tags,
        revision: exactMatch.revision,
        graphSignature: exactMatch.graphSignature,
        reuseCandidates,
        warnings: [`Reused existing equivalent reusable workflow "${exactMatch.name}" (${exactMatch.workflowId}) instead of creating a duplicate.`],
      };
    }

    const persisted = await store.saveWorkflow(db, record);
    const warnings = [...(validation.warnings || [])];
    if (exactMatch) {
      warnings.push(
        `Equivalent reusable workflow "${exactMatch.name}" (${exactMatch.workflowId}) already exists (graphSignature ${exactMatch.graphSignature}). Prefer reusing it or passing reuseExisting: true.`
      );
    }
    return {
      workflowId: persisted.id,
      reusedExisting: false,
      created: true,
      kind: persisted.kind,
      scope: persisted.scope || (persisted.kind === 'temporary' ? 'temporary' : 'reusable'),
      name: persisted.name || normalizedDef.name || persisted.id,
      tags: normalizeWorkflowTags(persisted.tags || normalizedDef.tags),
      revision: persisted.revision,
      status: persisted.status,
      dependencies: persisted.dependencies || [],
      graphSignature: persisted.graphSignature || null,
      inputSchema: persisted.inputSchema ?? null,
      outputSchema: persisted.outputSchema ?? null,
      accessScope: persisted.accessScope || 'private',
      executionPermissions: persisted.executionPermissions || [],
      reuseCandidates,
      nodeCount: validation.stats.nodeCount,
      edgeCount: validation.stats.edgeCount,
      warnings,
      createdAt: persisted.createdAt,
      expiresAt: persisted.expiresAt ?? null,
    };
  }

  async function validateWorkflow({ db, principal, workflowId = null, definition = null, nowMs = Date.now() }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    let targetDef = definition;
    let selfId = workflowId;
    if (workflowId && !definition) {
      const existing = await store.getWorkflow(db, { ownerId: principal.id, workflowId, nowMs });
      if (!existing) throw new Error(`Workflow "${workflowId}" not found.`);
      targetDef = existing.definition;
      selfId = existing.id;
    }
    targetDef = normalizeWorkflowDefinition(targetDef);
    const endpointResolver = await buildEndpointResolver({ db, principal, definition: targetDef });
    const knownMap = await loadTransitiveWorkflowGraph({
      db,
      principal,
      rootDefinition: targetDef,
      selfWorkflowId: selfId,
      includeCallers: Boolean(selfId),
      nowMs,
    });
    return validateWorkflowDefinition(targetDef, {
      endpointResolver,
      adapterRegistry,
      knownWorkflowsById: knownMap,
      selfWorkflowId: selfId,
      maxSubworkflowDepth: targetDef?.policy?.maxDepth ?? MAX_SUBWORKFLOW_DEPTH,
      maxTotalNodes: targetDef?.policy?.maxTotalNodes ?? MAX_TOTAL_EXECUTION_NODES,
    });
  }

  async function executeWorkflow({
    db,
    principal,
    env = {},
    fetcher = globalThis.fetch,
    workflowId = null,
    definition = null,
    inputs = {},
    confirmed = false,
    timeoutMs = DEFAULT_RUN_TIMEOUT_MS,
    idempotencyKey = null,
    correlationId = null,
    awaitCompletion = true,
    executionMode = null,
    nowMs = Date.now(),
    context = {},
    resumeRunId = null,
    prehydratedOutputs = null,
    _depth = 0,
    _visitedSubworkflows = new Set(),
    _budgetTracker = null,
    _abortSignal = null,
    _callProvenanceParent = null,
    _callChain = [],
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    if (_depth > MAX_SUBWORKFLOW_DEPTH) {
      throw new Error(`Sub-workflow nesting exceeded maximum depth (${MAX_SUBWORKFLOW_DEPTH}).`);
    }

    if ((awaitCompletion === false || executionMode === 'event_driven') && _depth === 0 && !resumeRunId) {
      return admitWorkflowRun({
        db,
        principal,
        env,
        workflowId,
        definition,
        inputs,
        confirmed,
        timeoutMs,
        idempotencyKey,
        correlationId,
        nowMs,
        context,
      });
    }

    let workflow;
    let isEphemeralReadOnlyInline = false;
    let prebuiltEndpointResolver = null;
    if (workflowId) {
      workflow = await store.getWorkflow(db, { ownerId: principal.id, workflowId, nowMs });
      if (!workflow) {
        const err = new Error(`Workflow "${workflowId}" not found.`);
        err.code = 'NOT_FOUND';
        throw err;
      }
    } else if (definition) {
      const normalizedInlineDef = normalizeWorkflowDefinition({
        schemaVersion: 1,
        ...definition,
        ...(Array.isArray(definition?.tags) ? { tags: normalizeWorkflowTags(definition.tags) } : {}),
      });
      prebuiltEndpointResolver = await buildEndpointResolver({ db, principal, definition: normalizedInlineDef });
      const inlineNodes = Array.isArray(normalizedInlineDef.nodes) ? normalizedInlineDef.nodes : [];
      const READ_ONLY_BUILTIN_KINDS = new Set(['input', 'output', 'transform', 'branch', 'merge', 'filter', 'map', 'reduce', 'eval', 'script']);
      const allNodesReadOnly = inlineNodes.length > 0 && inlineNodes.every((n) => {
        const k = n?.kind || 'capability_endpoint';
        if (READ_ONLY_BUILTIN_KINDS.has(k)) return true;
        if (k === 'brain_context') {
          const op = String(n?.operation || n?.input?.operation || '').toLowerCase();
          return ['get_context', 'viewport', 'search_memory', 'list', 'inspect'].includes(op);
        }
        if (k === 'capability_endpoint') {
          const ep = prebuiltEndpointResolver({
            category: n.capabilityCategory || 'stock',
            capabilityId: n.capabilityId,
            endpointId: n.endpointId,
          });
          if (!ep) return false;
          if (ep.sideEffect === 'read' && !ep.confirmationRequired) return true;
          const method = String(ep.httpMethod || ep.method || '').toUpperCase();
          return method === 'GET' && !ep.confirmationRequired;
        }
        return false;
      });
      if (_depth === 0 && !resumeRunId && !idempotencyKey && !context?.persistInlineRun && allNodesReadOnly) {
        isEphemeralReadOnlyInline = true;
        const ephemeralBase = createTemporaryWorkflowRecord({ ownerId: principal.id, definition: normalizedInlineDef, nowMs });
        workflow = {
          ...ephemeralBase,
          entityKind: WORKFLOW_ENTITY_KIND,
          kind: 'temporary',
          scope: 'ephemeral',
          name: normalizedInlineDef.name || ephemeralBase.id,
          description: normalizedInlineDef.description || '',
          tags: normalizeWorkflowTags(normalizedInlineDef.tags),
        };
        await store.saveWorkflow(null, workflow);
      } else {
        const composed = await composeWorkflow({ db, principal, definition, kind: 'temporary', nowMs });
        workflow = await store.getWorkflow(db, { ownerId: principal.id, workflowId: composed.workflowId, nowMs });
      }
    } else {
      throw new Error('Either workflowId or definition is required to execute a workflow.');
    }

    workflow = { ...workflow, definition: normalizeWorkflowDefinition(workflow.definition) };

    if (isTemporaryWorkflowExpired(workflow, nowMs)) {
      const err = new Error('Temporary workflow has expired (24-hour retention limit).');
      err.code = 'WORKFLOW_EXPIRED';
      throw err;
    }
    if (workflow.ownerId !== principal.id) {
      const err = new Error('Workflow owner authorization failed.');
      err.code = 'UNAUTHORIZED';
      throw err;
    }

    if (_abortSignal?.aborted) {
      const err = new Error('Workflow execution was cancelled before start.');
      err.code = 'RUN_CANCELLED';
      throw err;
    }

    if (_depth === 0 && !resumeRunId && executionMode !== 'sync' && executionMode !== 'peer_data_plane' && !context?.peerExecution) {
      const chunkRes = await tryExecuteFullRemoteChunk({
        workflow, inputs, confirmed, timeoutMs, idempotencyKey, correlationId, nowMs, context,
        awaitCompletion, allowSingleRemoteChunk: false, db, principal, entityKind: WORKFLOW_ENTITY_KIND, decomposeWorkflowGraph, admitWorkflowRun, dispatchStore: (context.dispatcher || dispatcher)?.dispatchStore || defaultWorkflowDispatchStore,
      });
      if (chunkRes) return chunkRes;
    }

    const effectiveMaxDepth = Math.min(
      Number.isInteger(workflow.definition.policy?.maxDepth)
        ? workflow.definition.policy.maxDepth
        : MAX_SUBWORKFLOW_DEPTH,
      MAX_SUBWORKFLOW_DEPTH
    );
    const effectiveMaxTotalNodes = Number.isInteger(workflow.definition.policy?.maxTotalNodes)
      ? workflow.definition.policy.maxTotalNodes
      : MAX_TOTAL_EXECUTION_NODES;

    const budgetTracker = _budgetTracker || createExecutionBudgetTracker({
      maxDepth: effectiveMaxDepth,
      maxTotalNodes: effectiveMaxTotalNodes,
      runTimeoutMs: Math.min(Math.max(Number(timeoutMs) || DEFAULT_RUN_TIMEOUT_MS, 500), 300_000),
      startedAtMs: Date.now(),
    });
    budgetTracker.checkDepth(_depth);

    const endpointResolver = prebuiltEndpointResolver || await buildEndpointResolver({ db, principal, definition: workflow.definition });
    const knownWorkflowsById = await loadTransitiveWorkflowGraph({
      db,
      principal,
      rootDefinition: workflow.definition,
      selfWorkflowId: workflow.id,
      nowMs,
    });
    const validation = validateWorkflowDefinition(workflow.definition, {
      endpointResolver,
      adapterRegistry,
      knownWorkflowsById,
      selfWorkflowId: workflow.id,
      maxSubworkflowDepth: Math.max(1, budgetTracker.maxDepth - _depth),
      maxTotalNodes: budgetTracker.maxTotalNodes,
    });
    if (!validation.valid) {
      const err = new Error(`Workflow validation failed: ${validation.errors.join(' ')}`);
      err.code = validation.transitiveGraph?.cyclePath ? 'TRANSITIVE_WORKFLOW_CYCLE' : 'VALIDATION_FAILED';
      err.validation = validation;
      throw err;
    }

    if (isObj(workflow.definition.inputSchema)) {
      const inputCheck = validateValueAgainstPortSchema(inputs, workflow.definition.inputSchema, 'inputs');
      if (!inputCheck.valid) {
        const err = new Error(`Workflow input schema validation failed: ${inputCheck.errors.join(' ')}`);
        err.code = 'WORKFLOW_INPUT_SCHEMA_INVALID';
        throw err;
      }
    }

    // Pre-flight node argument validation before starting the run or writing run rows
    {
      const preflightNodes = Array.isArray(workflow.definition.nodes) ? workflow.definition.nodes : [];
      const preflightEdges = Array.isArray(workflow.definition.edges) ? workflow.definition.edges : [];
      const nodesWithIncoming = new Set(preflightEdges.map((e) => e?.to || e?.target).filter(Boolean));
      const argIssues = [];
      const expectedSchemas = {};
      const containsTemplate = (val) => {
        if (typeof val === 'string') return val.includes('{{');
        if (Array.isArray(val)) return val.some(containsTemplate);
        if (isObj(val)) return Object.values(val).some(containsTemplate);
        return false;
      };
      for (const n of preflightNodes) {
        if ((n?.kind || 'capability_endpoint') !== 'capability_endpoint') continue;
        const ep = endpointResolver({
          category: n.capabilityCategory || 'stock',
          capabilityId: n.capabilityId,
          endpointId: n.endpointId,
        });
        const schema = ep?.inputSchema;
        if (!isObj(schema)) continue;
        const staticInput = isObj(n.input) ? n.input : {};
        const hasDynamicBinding = nodesWithIncoming.has(n.id) || (isObj(n.inputMapping) && Object.keys(n.inputMapping).length > 0);
        const requiredFields = Array.isArray(schema.required) ? schema.required : [];
        const missingRequired = hasDynamicBinding
          ? []
          : requiredFields.filter((reqKey) => staticInput[reqKey] === undefined || staticInput[reqKey] === null);
        const typeErrors = [];
        if (isObj(schema.properties)) {
          for (const [propKey, propSchema] of Object.entries(schema.properties)) {
            if (!(propKey in staticInput)) continue;
            const val = staticInput[propKey];
            if (val === undefined || val === null || containsTemplate(val)) continue;
            if (propSchema?.type === 'string' && typeof val !== 'string') {
              typeErrors.push(`"${propKey}" must be a string (got ${typeof val})`);
            } else if (propSchema?.type === 'number' && typeof val !== 'number') {
              typeErrors.push(`"${propKey}" must be a number (got ${typeof val})`);
            } else if (propSchema?.type === 'integer' && !Number.isInteger(val)) {
              typeErrors.push(`"${propKey}" must be an integer`);
            } else if (propSchema?.type === 'boolean' && typeof val !== 'boolean') {
              typeErrors.push(`"${propKey}" must be a boolean (got ${typeof val})`);
            } else if (propSchema?.type === 'array' && !Array.isArray(val)) {
              typeErrors.push(`"${propKey}" must be an array`);
            } else if (propSchema?.type === 'object' && !isObj(val)) {
              typeErrors.push(`"${propKey}" must be an object`);
            }
          }
        }
        if (missingRequired.length > 0 || typeErrors.length > 0) {
          argIssues.push({
            nodeId: n.id,
            endpointId: n.endpointId,
            ...(missingRequired.length > 0 ? { missingRequired } : {}),
            ...(typeErrors.length > 0 ? { typeErrors } : {}),
          });
          expectedSchemas[n.id] = {
            endpointId: n.endpointId,
            required: requiredFields,
            properties: schema.properties || {},
          };
        }
      }
      if (argIssues.length > 0) {
        const summary = argIssues.map((i) => {
          const parts = [];
          if (i.missingRequired?.length) parts.push(`missing required: ${i.missingRequired.join(', ')}`);
          if (i.typeErrors?.length) parts.push(i.typeErrors.join('; '));
          return `node "${i.nodeId}" (${i.endpointId}): ${parts.join('; ')}`;
        }).join(' | ');
        const err = new Error(`Pre-flight node argument validation failed: ${summary}. Expected inputSchema: ${JSON.stringify(expectedSchemas)}`);
        err.code = 'INVALID_NODE_ARGUMENTS';
        err.details = { issues: argIssues, expectedSchemas };
        throw err;
      }
    }

    const cleanIdempotencyKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim().slice(0, 160)
      : null;
    if (cleanIdempotencyKey && !resumeRunId) {
      const priorRun = await store.findRunByIdempotencyKey(db, {
        ownerId: principal.id,
        workflowId: workflow.id,
        idempotencyKey: cleanIdempotencyKey,
      });
      if (priorRun) {
        return {
          entityKind: WORKFLOW_ENTITY_KIND,
          workflowId: workflow.id,
          runId: priorRun.id,
          workflowKind: workflow.kind,
          workflowScope: workflow.scope || (workflow.kind === 'saved' ? 'reusable' : 'temporary'),
          workflowRevision: priorRun.workflowRevision || workflow.revision,
          status: priorRun.status,
          idempotentReplay: true,
          idempotencyKey: cleanIdempotencyKey,
          steps: Array.isArray(priorRun.nodeSummaries) ? priorRun.nodeSummaries : [],
          finalOutputSummary: priorRun.finalOutputSummary ?? null,
          checkpoints: [],
          failure: priorRun.failure ?? null,
          startedAt: priorRun.startedAt,
          completedAt: priorRun.completedAt,
          durationMs: priorRun.durationMs ?? 0,
          expiresAt: workflow.expiresAt ?? null,
        };
      }
    }

    const run = createWorkflowRunRecord({
      workflow,
      ownerId: principal.id,
      nowMs,
      ...(resumeRunId ? { idFactory: () => resumeRunId.replace(/^r_/, '') } : {}),
    });
    if (resumeRunId) run.id = resumeRunId;
    const effectiveLeaseTimeoutMs = Math.min(Math.max(Number(timeoutMs) || DEFAULT_RUN_TIMEOUT_MS, 500), 300_000);
    run.status = 'running';
    run.ownerExecutionId = run.id;
    run.leaseExpiresAt = new Date(Math.max(nowMs, Date.now()) + effectiveLeaseTimeoutMs + 30_000).toISOString();
    if (cleanIdempotencyKey) run.idempotencyKey = cleanIdempotencyKey;

    // Persist running state before node checkpoints/dispatches to satisfy FK constraints (skipped for ephemeral one-off read-only inline runs)
    if (!isEphemeralReadOnlyInline) {
      await store.recordRun(db, run);
    }

    const nodes = workflow.definition.nodes || [];
    const edges = workflow.definition.edges || [];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const nodeOutputs = new Map();
    const nodeSummaries = [];
    const recordedCheckpoints = [];
    const fmrlChildren = [];
    const completedNodes = new Set();
    const runStartMs = Date.now();
    const effectiveRunTimeout = Math.min(Math.max(Number(timeoutMs) || DEFAULT_RUN_TIMEOUT_MS, 500), 300_000);
    const policyPlacement = isObj(workflow.definition.policy?.placement) ? workflow.definition.policy.placement : null;
    const maxParallelNodes = Math.max(
      1,
      Math.min(16, Number(workflow.definition.policy?.maxParallelNodes) || 8)
    );
    const activeDispatcher = context.dispatcher || dispatcher || null;

    // Initialize or inherit Recursive FMRL v2.1 envelope
    const fmrlEnvelope = context.fmrlEnvelope || createRecursiveEnvelope({
      runId: run.id,
      parentRunId: 'root',
      rootRunId: run.id,
      depth: _depth,
      maxDepth: Number.isInteger(workflow.definition.policy?.maxDepth)
        ? workflow.definition.policy.maxDepth
        : FMRL_DEFAULT_MAX_DEPTH,
      cycleGuard: [workflow.id],
      budgetRemaining: Number(workflow.definition.policy?.budgetRemaining ?? 100),
      scarcityTierCap: workflow.definition.policy?.scarcityTierCap || 'tier_4_local_worker',
    });

    // Hydrate pre-completed node outputs if resuming after coordinator restart
    if (prehydratedOutputs instanceof Map) {
      for (const [nId, val] of prehydratedOutputs.entries()) {
        if (nodeById.has(nId)) {
          nodeOutputs.set(nId, val);
          completedNodes.add(nId);
          const n = nodeById.get(nId);
          nodeSummaries.push({
            nodeId: nId,
            kind: n.kind || 'capability_endpoint',
            ...(n.capabilityId ? { capabilityId: n.capabilityId } : {}),
            ...(n.endpointId ? { endpointId: n.endpointId } : {}),
            status: 'completed',
            durationMs: 0,
            placement: 'reconciled',
          });
        }
      }
    }

    // Build dependency map (from edges + inputBindings.fromNode) for DAG wave scheduling
    const depsByNode = new Map();
    for (const n of nodes) {
      depsByNode.set(n.id, new Set());
    }
    for (const edge of edges) {
      if (depsByNode.has(edge.target) && nodeById.has(edge.source)) {
        depsByNode.get(edge.target).add(edge.source);
      }
    }
    for (const n of nodes) {
      if (isObj(n.inputBindings)) {
        for (const binding of Object.values(n.inputBindings)) {
          if (isObj(binding) && typeof binding.fromNode === 'string' && nodeById.has(binding.fromNode)) {
            depsByNode.get(n.id).add(binding.fromNode);
          }
        }
      }
    }

    let failure = null;
    let finalStatus = 'completed';
    let anyRemoteExecution = false;
    const remoteTargetsUsed = new Set();
    const dispatchIds = [];
    const nestedRuns = [];
    const runNodeTraces = new Map();
    const runEdgeTraces = [];
    const currentCallChain = [..._callChain, `${workflow.id}@r${workflow.revision ?? 1}`];
    const callProvenance = createWorkflowCallProvenance({
      parentWorkflowId: _callProvenanceParent?.workflowId || null,
      parentWorkflowRevision: _callProvenanceParent?.workflowRevision ?? null,
      parentRunId: _callProvenanceParent?.runId || null,
      callerNodeId: _callProvenanceParent?.callerNodeId || null,
      calleeWorkflowId: workflow.id,
      calleeWorkflowRevision: workflow.revision ?? 1,
      calleeRunId: run.id,
      depth: _depth,
      callChain: currentCallChain,
    });
    run.callProvenance = callProvenance;
    const runAbortController = new AbortController();
    activeRunControllers.set(run.id, runAbortController);
    const onParentAbort = () => runAbortController.abort();
    if (_abortSignal) {
      if (_abortSignal.aborted) runAbortController.abort();
      else _abortSignal.addEventListener('abort', onParentAbort, { once: true });
    }

    async function executeSingleNode(nodeId) {
      if (runAbortController.signal.aborted) {
        return {
          ok: false,
          status: 'failed',
          failure: {
            nodeId,
            code: 'RUN_CANCELLED',
            message: 'Workflow run was cancelled.',
          },
          summary: null,
        };
      }
      const elapsed = Date.now() - runStartMs;
      if (elapsed > effectiveRunTimeout || budgetTracker.remainingMs() <= 0) {
        return {
          ok: false,
          status: 'failed',
          failure: {
            nodeId,
            code: 'RUN_TIMEOUT',
            message: `Workflow run exceeded timeout (${effectiveRunTimeout}ms).`,
          },
          summary: null,
        };
      }

      const node = nodeById.get(nodeId);
      const kind = node.kind || 'capability_endpoint';
      const nodeInput = buildNodeInput(node, { edges, inputs, nodeOutputs, edgeTraceCollector: runEdgeTraces });
      const nodeStart = Date.now();
      const boundedInputTrace = boundPayloadForCheckpoint(nodeInput, MAX_CHECKPOINT_BYTES);
      runNodeTraces.set(node.id, {
        nodeId: node.id,
        kind,
        moduleCategory: resolveNodeModuleCategory(node, adapterRegistry),
        capabilityId: node.capabilityId || null,
        endpointId: node.endpointId || null,
        operation: node.operation || null,
        status: 'running',
        durationMs: 0,
        input: {
          payload: boundedInputTrace.payload,
          sizeBytes: boundedInputTrace.sizeBytes,
          truncated: boundedInputTrace.truncated,
          redacted: boundedInputTrace.redacted,
        },
        output: null,
        error: null,
      });

      // Opt-in input checkpoint
      if (node.checkpoints?.input === true) {
        const cp = createWorkflowCheckpointRecord({
          workflowId: workflow.id,
          runId: run.id,
          nodeId: node.id,
          phase: 'input',
          payload: nodeInput,
          ownerId: principal.id,
          maxBytes: node.checkpoints.maxBytes || MAX_CHECKPOINT_BYTES,
          nowMs: Date.now(),
        });
        await store.saveCheckpoint(isEphemeralReadOnlyInline ? null : db, cp);
        recordedCheckpoints.push(cp);
      }

      const moduleCategory = resolveNodeModuleCategory(node, adapterRegistry);
      let nestedStepMeta = {};
      try {
        budgetTracker.consumeNode(node.id);
        let output;
        let stepMeta = { placement: 'local' };
        const nodeTimeout = Math.min(
          Number(node.timeoutMs) || DEFAULT_NODE_TIMEOUT_MS,
          Math.max(250, effectiveRunTimeout - (Date.now() - runStartMs))
        );

        // Pre-flight capability authorization & confirmation check before local OR remote execution
        let resolvedEndpoint = null;
        if (kind === 'capability_endpoint') {
          const category = node.capabilityCategory || node.category || 'stock';
          resolvedEndpoint = endpointResolver({
            category,
            capabilityId: node.capabilityId,
            endpointId: node.endpointId,
          });
          if (!resolvedEndpoint) {
            const err = new Error(`Unknown ${category} capability endpoint "${node.capabilityId}/${node.endpointId}".`);
            err.code = 'ENDPOINT_NOT_FOUND';
            throw err;
          }
          if (resolvedEndpoint.status && resolvedEndpoint.status !== 'active') {
            const err = new Error(`Capability endpoint "${node.capabilityId}/${node.endpointId}" is not active.`);
            err.code = 'CAPABILITY_INACTIVE';
            throw err;
          }
          if (resolvedEndpoint.scope && !canUseScope(principal, resolvedEndpoint.scope)) {
            const err = new Error(`Principal not authorized for endpoint scope "${resolvedEndpoint.scope}".`);
            err.code = 'SCOPE_DENIED';
            throw err;
          }
          if (resolvedEndpoint.confirmationRequired && !confirmed && node.confirmed !== true) {
            const blockedFailure = {
              nodeId: node.id,
              code: 'CONFIRMATION_REQUIRED',
              message: `Endpoint "${node.capabilityId}/${node.endpointId}" requires explicit confirmation before executing side effects.`,
            };
            return {
              ok: false,
              status: 'blocked',
              failure: blockedFailure,
              summary: {
                nodeId: node.id,
                kind,
                capabilityId: node.capabilityId,
                endpointId: node.endpointId,
                status: 'blocked',
                durationMs: Date.now() - nodeStart,
                error: blockedFailure.message,
              },
            };
          }
        }

        // Distributed fleet placement & delegation when dispatcher is configured
        const effectiveNodePlacement = {
          ...(policyPlacement || {}),
          ...(isObj(node.placement) ? node.placement : {}),
        };
        const wantsDistributed = Boolean(
          activeDispatcher &&
          effectiveNodePlacement.mode &&
          effectiveNodePlacement.mode !== 'local_only' &&
          (kind === 'capability_endpoint' || isWorkflowInvokeNode(node))
        );

        let handledRemotely = false;
        if (wantsDistributed) {
          const remoteRes = await activeDispatcher.dispatchNode({
            db,
            principal,
            workflow,
            run,
            node,
            nodeInput,
            placementPolicy: {
              ...policyPlacement,
              confirmationSatisfied: Boolean(confirmed || node.confirmed),
            },
            fmrlParent: fmrlEnvelope,
            timeoutMs: nodeTimeout,
            signal: runAbortController.signal,
          });

          if (remoteRes.executedRemotely) {
            handledRemotely = true;
            anyRemoteExecution = true;
            output = remoteRes.output;
            if (remoteRes.placement?.workerId) remoteTargetsUsed.add(remoteRes.placement.workerId);
            if (remoteRes.dispatch?.dispatchId) dispatchIds.push(remoteRes.dispatch.dispatchId);
            stepMeta = {
              placement: 'remote',
              dispatchId: remoteRes.dispatch?.dispatchId,
              workerId: remoteRes.placement?.workerId,
              targetClass: remoteRes.placement?.targetClass,
              attempt: remoteRes.dispatch?.attempt || remoteRes.placement?.attempt || 1,
            };
            if (remoteRes.fmrl) {
              fmrlChildren.push(
                buildRecursiveReceipt({
                  envelope: remoteRes.fmrl,
                  status: 'completed',
                  verificationEvidence: [`dispatch:${remoteRes.dispatch?.dispatchId}`, `worker:${remoteRes.placement?.workerId}`],
                  children: Array.isArray(remoteRes.receipt?.children) ? remoteRes.receipt.children : [],
                })
              );
            }
          }
        }

        if (!handledRemotely) {
          const nodeExecutionBudgetMs = Number.isFinite(nodeTimeout) ? nodeTimeout : 60000;
          const invokeWorkflowNodeTool = async (toolName, toolArgs = {}) => {
            const raw = await invokeTool(
              toolName,
              toolArgs,
              principal,
              env,
              fetcher,
              {
                skipEnvelope: true,
                internalWorkflowExecution: true,
                workflowId: workflow.id,
                runId: run.id,
                nodeId: node.id,
                sessionId: context.sessionId || null,
                clientSessionId: context.clientSessionId || null,
                executionCtx: context.executionCtx || null,
              }
            );
            return unwrapInnerResult(raw);
          };
          if (kind === 'capability_endpoint') {
            const category = node.capabilityCategory || node.category || 'stock';
            if (category === 'stock') {
              output = await withTimeout(async () => {
                const rawRes = await invokeTool(
                  resolvedEndpoint.id,
                  nodeInput,
                  principal,
                  env,
                  fetcher,
                  {
                    skipEnvelope: true,
                    internalWorkflowExecution: true,
                    workflowId: workflow.id,
                    runId: run.id,
                    nodeId: node.id,
                    sessionId: context.sessionId || null,
                    clientSessionId: context.clientSessionId || null,
                    executionCtx: context.executionCtx || null,
                  }
                );
                return unwrapInnerResult(rawRes);
              }, nodeTimeout, `Stock endpoint ${node.capabilityId}/${node.endpointId}`);
            } else {
              output = await withTimeout(async () => {
                if (typeof invokeCustomEndpoint === 'function') {
                  return await invokeCustomEndpoint({
                    capabilityId: node.capabilityId,
                    endpointId: node.endpointId,
                    endpoint: resolvedEndpoint,
                    input: nodeInput,
                    principal,
                    db,
                    env,
                    fetcher,
                    confirmed: Boolean(confirmed || node.confirmed),
                  });
                }
                const rawRes = await invokeTool(
                  'atax_capability_endpoint_invoke',
                  {
                    capability: node.capabilityId,
                    endpoint: node.endpointId,
                    arguments: nodeInput,
                    confirmed: Boolean(confirmed || node.confirmed),
                  },
                  principal,
                  env,
                  fetcher,
                  {
                    skipEnvelope: true,
                    internalWorkflowExecution: true,
                    workflowId: workflow.id,
                    runId: run.id,
                    nodeId: node.id,
                    sessionId: context.sessionId || null,
                    clientSessionId: context.clientSessionId || null,
                    executionCtx: context.executionCtx || null,
                  }
                );
                return unwrapInnerResult(rawRes);
              }, nodeTimeout, `Custom endpoint ${node.capabilityId}/${node.endpointId}`);
            }
          } else if (isWorkflowInvokeNode(node)) {
            const historicalSnapshotRunId = (node.sourceType === 'historical_snapshot' || node.sourceRunId || node.snapshotRunId)
              ? String(node.sourceRunId || node.snapshotRunId || '').trim()
              : '';
            const targetWorkflowId = historicalSnapshotRunId
              ? `run:${historicalSnapshotRunId}`
              : getTargetWorkflowId(node);
            if (!targetWorkflowId) {
              const err = new Error(`Workflow invocation node "${node.id}" is missing targetWorkflowId or sourceRunId.`);
              err.code = 'VALIDATION_FAILED';
              throw err;
            }
            let historicalRunRecord = null;
            if (historicalSnapshotRunId) {
              historicalRunRecord = await store.getRunById(db, {
                ownerId: principal.id,
                runId: historicalSnapshotRunId,
              });
              if (!historicalRunRecord || !historicalRunRecord.definitionSnapshot) {
                const err = new Error(`Historical workflow snapshot run "${historicalSnapshotRunId}" not found or has no immutable definition snapshot.`);
                err.code = 'NOT_FOUND';
                throw err;
              }
            }
            const cycleIdsToCheck = [targetWorkflowId];
            if (historicalRunRecord?.workflowId) cycleIdsToCheck.push(historicalRunRecord.workflowId);
            for (const checkId of cycleIdsToCheck) {
              if (_visitedSubworkflows.has(checkId) || checkId === workflow.id) {
                const err = new Error(`Transitive workflow cycle detected on "${checkId}" (chain: ${[...currentCallChain, checkId].join(' -> ')}).`);
                err.code = 'TRANSITIVE_WORKFLOW_CYCLE';
                throw err;
              }
            }
            budgetTracker.checkDepth(_depth + 1);

            const mappedInputs = applyTypedPortMapping({
              mapping: node.inputMapping,
              sourceData: nodeInput,
              fallbackData: nodeInput,
              direction: 'input',
              nodeId: node.id,
            });

            const childFmrlRes = spawnChildEnvelope(fmrlEnvelope, {
              subtaskKey: targetWorkflowId,
              requestedTier: effectiveNodePlacement.scarcityTierCap || null,
            });
            if (!childFmrlRes.ok) {
              const err = new Error(childFmrlRes.error || `FMRL recursion limit reached (${childFmrlRes.code}).`);
              err.code = childFmrlRes.code || 'FMRL_MAX_DEPTH_REACHED';
              throw err;
            }
            const nextVisited = new Set(_visitedSubworkflows);
            nextVisited.add(workflow.id);
            const childTimeout = Math.max(250, Math.min(nodeTimeout, budgetTracker.remainingMs()));
            const subReceipt = await executeWorkflow({
              db,
              principal,
              env,
              fetcher,
              ...(historicalRunRecord
                ? { definition: structuredClone(historicalRunRecord.definitionSnapshot) }
                : { workflowId: targetWorkflowId }),
              inputs: mappedInputs,
              confirmed,
              timeoutMs: childTimeout,
              nowMs: Date.now(),
              context: { ...context, fmrlEnvelope: childFmrlRes.envelope, dispatcher: activeDispatcher },
              _depth: _depth + 1,
              _visitedSubworkflows: nextVisited,
              _budgetTracker: budgetTracker,
              _abortSignal: runAbortController.signal,
              _callProvenanceParent: {
                workflowId: workflow.id,
                workflowRevision: workflow.revision ?? 1,
                runId: run.id,
                callerNodeId: node.id,
              },
              _callChain: currentCallChain,
            });
            nestedRuns.push({
              callerNodeId: node.id,
              calleeWorkflowId: subReceipt.workflowId,
              calleeWorkflowRevision: subReceipt.workflowRevision,
              calleeRunId: subReceipt.runId,
              status: subReceipt.status,
              durationMs: subReceipt.durationMs,
              callProvenance: subReceipt.callProvenance || null,
              ...(subReceipt.failure ? { failure: subReceipt.failure } : {}),
            });
            nestedStepMeta = {
              targetWorkflowId: subReceipt.workflowId,
              calleeRunId: subReceipt.runId,
              calleeRevision: subReceipt.workflowRevision,
            };
            if (subReceipt.status !== 'completed') {
              const err = new Error(
                subReceipt.failure?.message || `Nested workflow "${targetWorkflowId}" ended with status ${subReceipt.status}.`
              );
              err.code = subReceipt.failure?.code || 'SUBWORKFLOW_FAILED';
              err.calleeWorkflowId = subReceipt.workflowId;
              err.calleeRunId = subReceipt.runId;
              err.calleeNodeId = subReceipt.failure?.nodeId || null;
              throw err;
            }
            const rawChildOutput = Object.prototype.hasOwnProperty.call(subReceipt, Symbol.for('atax.techne.finalOutput'))
              ? subReceipt[Symbol.for('atax.techne.finalOutput')]
              : subReceipt.finalOutputSummary;
            output = applyTypedPortMapping({
              mapping: node.outputMapping,
              sourceData: rawChildOutput,
              fallbackData: rawChildOutput,
              direction: 'output',
              nodeId: node.id,
            });
            fmrlChildren.push(
              subReceipt.fmrl || buildRecursiveReceipt({
                envelope: childFmrlRes.envelope,
                status: 'completed',
                verificationEvidence: [`workflow_invoke:${targetWorkflowId}@r${subReceipt.workflowRevision}`, `run:${subReceipt.runId}`],
              })
            );
          } else if (kind === REMOTE_WORKFLOW_NODE_KIND) {
            if (!effectiveRemoteWorkflowAdapter) {
              const err = new Error('Remote workflow adapter is not configured on this ATAX runtime.');
              err.code = 'REMOTE_UNAVAILABLE';
              throw err;
            }
            const remoteRes = await effectiveRemoteWorkflowAdapter.executeNode({
              db,
              principal,
              env,
              fetcher,
              workflow,
              run,
              node,
              nodeInput,
              timeoutMs: Math.max(250, Math.min(nodeTimeout, budgetTracker.remainingMs())),
              abortSignal: runAbortController.signal,
              parentProvenance: {
                callChain: currentCallChain,
                depth: _depth,
              },
              resolveGlobalWorkflow: async (sourceId) =>
                store.getWorkflow(db, { ownerId: principal.id, workflowId: sourceId, nowMs: Date.now() }),
            });
            output = remoteRes;
          } else if (kind === 'branch') {
            const field = node.conditionField ? readPath(nodeInput, node.conditionField) : nodeInput;
            const passed = node.equals !== undefined ? field === node.equals : Boolean(field);
            output = { passed, value: field, branch: passed ? 'true' : 'false' };
          } else if (kind === 'eval') {
            const value = node.field ? readPath(nodeInput, node.field) : nodeInput;
            const passed = node.expectedValue !== undefined && node.expectedValue !== ''
              ? String(value ?? '') === String(node.expectedValue)
              : value !== null && value !== undefined && value !== '' && value !== false;
            if (!passed) {
              const err = new Error(`Eval gate "${node.label || node.id}" did not pass.`);
              err.code = 'EVAL_FAILED';
              throw err;
            }
            output = { passed: true, value };
          } else if (kind === 'script') {
            output = nodeInput;
          } else if (kind === STORAGE_VOLUME_NODE_KIND) {
            const registryVol = storageVolumeRegistry instanceof Map
              ? storageVolumeRegistry.get(node.volumeId)
              : (typeof storageVolumeRegistry === 'function' ? await storageVolumeRegistry(node.volumeId, { principal }) : null);
            const volume = registryVol || createStorageVolumeDescriptor({
              volumeId: node.volumeId,
              provider: node.provider,
              accountAlias: node.accountAlias || null,
              bucketOrRoot: node.bucketOrRoot || '',
              basePath: node.basePath || '',
              workerId: node.workerId || null,
              permissions: node.permissions || [],
            });
            const runtimeOp = node.operation || nodeInput?.operation;
            const runtimePath = nodeInput?.path !== undefined ? nodeInput.path : (node.path || '');
            const grant = Array.isArray(context?.mentionGrants)
              ? context.mentionGrants.find((g) => g && g.resourceKind === 'storage_volume' && g.resourceId === volume.volumeId) || null
              : (context?.storageVolumeGrant || null);
            const authz = assertStorageVolumeOperationAuthorized({
              volume,
              operation: runtimeOp,
              path: runtimePath,
              grant,
            });
            if (typeof storageVolumeExecutor !== 'function') {
              const err = new Error(`No Storage Volume executor configured for provider "${volume.provider}".`);
              err.code = 'STORAGE_VOLUME_EXECUTOR_UNAVAILABLE';
              throw err;
            }
            const rawVolResult = await storageVolumeExecutor({
              volume,
              operation: authz.operation,
              path: authz.resolvedPath,
              content: nodeInput?.content ?? node.content ?? null,
              principal,
              context,
            });
            output = redactSecretFields(rawVolResult ?? {
              ok: true,
              volumeId: volume.volumeId,
              provider: volume.provider,
              operation: authz.operation,
              path: authz.resolvedPath,
            });
          } else if (kind === HYDRA_DRIVE_NODE_KIND) {
            const runtimeOp = String(node.operation || nodeInput?.operation || 'read').trim().toLowerCase();
            const runtimeShardCategory =
              node.shardCategory !== undefined && node.shardCategory !== null && node.shardCategory !== ''
                ? node.shardCategory
                : (nodeInput?.shardCategory || 'auto');
            const runtimeShardId =
              node.shardId !== undefined && node.shardId !== null && node.shardId !== ''
                ? node.shardId
                : (nodeInput?.shardId || null);
            const runtimePath =
              node.logicalPath !== undefined && node.logicalPath !== null && node.logicalPath !== ''
                ? node.logicalPath
                : (nodeInput?.logicalPath !== undefined ? nodeInput.logicalPath : (nodeInput?.path || ''));
            const runtimeSensitivity =
              nodeInput?.sensitivity || node.sensitivity || 'standard';
            const runtimeMimeType = nodeInput?.mimeType || node.mimeType || '';
            const runtimeContent = nodeInput?.content ?? node.content ?? null;
            const runtimeContentBase64 = nodeInput?.contentBase64 ?? node.contentBase64 ?? null;
            const runtimeStructuredRecord = Boolean(nodeInput?.structuredRecord ?? node.structuredRecord);
            const runtimeTableName = nodeInput?.tableName || node.tableName || null;

            const runtimeValidation = validateHydraDriveNode({
              id: node.id,
              operation: runtimeOp,
              shardCategory: runtimeShardCategory,
              shardId: runtimeShardId,
              logicalPath: runtimePath,
              sensitivity: runtimeSensitivity,
            });
            if (!runtimeValidation.valid) {
              const err = new Error(runtimeValidation.errors.join(' '));
              err.code = 'HYDRA_NODE_INVALID';
              throw err;
            }

            const explicitCategory =
              runtimeShardCategory && runtimeShardCategory !== 'auto' ? runtimeShardCategory : null;
            const sizeBytes =
              typeof runtimeContent === 'string'
                ? Buffer.byteLength(runtimeContent, 'utf8')
                : typeof runtimeContentBase64 === 'string'
                  ? Buffer.from(runtimeContentBase64, 'base64').byteLength
                  : 0;
            const classification = runtimePath
              ? classifyHydraAsset({
                  logicalPath: runtimePath,
                  mimeType: runtimeMimeType,
                  sizeBytes,
                  sensitivity: runtimeSensitivity,
                  explicitCategory,
                  structuredRecord: runtimeStructuredRecord,
                  tableName: runtimeTableName,
                })
              : null;

            const payload = {
              driveId: resolveMandatoryDriveAlias(nodeInput?.driveId || node.driveId),
              mandatoryPrimaryDrive: true,
              autoMirrorBackup: true,
              mirrorReplicationMode: 'automatic_deterministic',
              operation: runtimeOp,
              shardCategory: classification ? classification.category : (explicitCategory || 'auto'),
              requestedShardCategory: runtimeShardCategory,
              shardId: runtimeShardId,
              logicalPath: runtimePath || null,
              content: runtimeContent,
              contentBase64: runtimeContentBase64,
              mimeType: runtimeMimeType || null,
              sensitivity: runtimeSensitivity,
              structuredRecord: runtimeStructuredRecord,
              tableName: runtimeTableName,
              assetId: nodeInput?.assetId || node.assetId || null,
              pathPrefix: nodeInput?.pathPrefix || node.pathPrefix || null,
              query: nodeInput?.query || node.query || null,
              tags: Array.isArray(nodeInput?.tags) ? nodeInput.tags : (Array.isArray(node.tags) ? node.tags : []),
              assetKind: nodeInput?.assetKind || node.assetKind || null,
              limit: nodeInput?.limit || node.limit || null,
              reason: nodeInput?.reason || node.reason || null,
              triggerType: nodeInput?.triggerType || node.triggerType || 'manual',
              classification,
              principal,
              context,
            };

            let rawHydraResult;
            if (typeof hydraDriveExecutor === 'function') {
              rawHydraResult = await hydraDriveExecutor(payload);
            } else {
              const opToolMap = {
                overview: 'atax_hydra_overview',
                read: 'atax_hydra_asset_read',
                write: 'atax_hydra_asset_write',
                list: 'atax_hydra_asset_list',
                search: 'atax_hydra_asset_search',
                delete: 'atax_hydra_asset_delete',
                restore: 'atax_hydra_asset_restore',
                sync: 'atax_hydra_sync',
              };
              const targetTool = opToolMap[runtimeOp];
              if (!targetTool) {
                const err = new Error(`Unsupported Hydra Drive operation "${runtimeOp}".`);
                err.code = 'HYDRA_OPERATION_UNSUPPORTED';
                throw err;
              }
              rawHydraResult = await invokeWorkflowNodeTool(targetTool, {
                drive_id: payload.driveId,
                logical_path: payload.logicalPath || undefined,
                shard_category: explicitCategory || undefined,
                shard_id: payload.shardId || undefined,
                content: payload.content ?? undefined,
                content_base64: payload.contentBase64 ?? undefined,
                mime_type: payload.mimeType || undefined,
                sensitivity: payload.sensitivity,
                structured_record: payload.structuredRecord || undefined,
                table_name: payload.tableName || undefined,
                asset_id: payload.assetId || undefined,
                path_prefix: payload.pathPrefix || undefined,
                query: payload.query || undefined,
                tags: payload.tags && payload.tags.length > 0 ? payload.tags : undefined,
                limit: payload.limit || undefined,
                reason: payload.reason || undefined,
                trigger_type: payload.triggerType,
              });
            }

            const baseHydraOutput = rawHydraResult ?? {
              ok: true,
              driveId: payload.driveId,
              operation: runtimeOp,
              shardCategory: payload.shardCategory,
              shardId: payload.shardId,
              logicalPath: payload.logicalPath,
            };
            const firstHit = Array.isArray(baseHydraOutput?.hits) && baseHydraOutput.hits.length > 0
              ? baseHydraOutput.hits[0]
              : null;
            const resolvedAsset = baseHydraOutput?.asset || firstHit?.asset || null;
            const assetHandle = {
              kind: 'hydra_asset',
              driveId: baseHydraOutput?.driveId || payload.driveId,
              assetId: resolvedAsset?.assetId || firstHit?.assetId || payload.assetId || null,
              logicalPath: resolvedAsset?.logicalPath || firstHit?.logicalPath || payload.logicalPath || null,
              shardId: baseHydraOutput?.shardId || resolvedAsset?.primaryShardId || payload.shardId || null,
              assetKind: baseHydraOutput?.assetKind || firstHit?.assetKind || payload.assetKind || null,
              tags: baseHydraOutput?.tags || firstHit?.tags || payload.tags || [],
              primaryUrl: baseHydraOutput?.primaryUrl || firstHit?.primaryUrl || null,
              mirrorUrl: baseHydraOutput?.mirrorUrl || firstHit?.mirrorUrl || null,
              contentText: baseHydraOutput?.contentText ?? null,
            };
            output = redactSecretFields({
              ...baseHydraOutput,
              nodeKind: HYDRA_DRIVE_NODE_KIND,
              assetHandle,
            });
          } else if (kind === FERNA_FURNACE_NODE_KIND) {
            const runtimeOp = String(node.operation || nodeInput?.operation || 'run').trim().toLowerCase();
            const furnaceId = node.furnaceId || nodeInput?.furnaceId || null;
            const furnaceName = node.furnaceName || nodeInput?.furnaceName || null;
            const runtimeValidation = validateFernaFurnaceNode({
              id: node.id,
              operation: runtimeOp,
              furnaceId,
              furnaceName,
            });
            if (!runtimeValidation.valid) {
              const err = new Error(runtimeValidation.errors.join(' '));
              err.code = 'FERNA_NODE_INVALID';
              throw err;
            }
            const attachedAsset = nodeInput?.assetHandle || nodeInput?.asset || null;
            const brainContext = nodeInput?.brainContext || nodeInput?.context || null;
            const repoUrl = nodeInput?.repoUrl || node.repoUrl || attachedAsset?.primaryUrl || null;
            const scriptContent = nodeInput?.scriptContent || node.scriptContent || attachedAsset?.contentText || null;
            const repoBranch = nodeInput?.repoBranch || node.repoBranch || 'main';
            const fernaPayload = {
              furnaceId,
              furnaceName,
              operation: runtimeOp,
              attachedAsset,
              repoUrl,
              repoBranch,
              scriptContent,
              command: nodeInput?.command || node.command || null,
              brainContext,
              principal,
              context,
            };
            let rawFernaResult;
            if (typeof fernaFurnaceExecutor === 'function') {
              rawFernaResult = await fernaFurnaceExecutor(fernaPayload);
            } else if (runtimeOp === 'inspect') {
              rawFernaResult = await invokeWorkflowNodeTool('atax_ferna_overview', {});
            } else if (runtimeOp === 'attach_repo' && (furnaceName || furnaceId)) {
              rawFernaResult = await invokeWorkflowNodeTool('atax_ferna_furnace_upsert', {
                ...(furnaceId ? { id: furnaceId } : {}),
                name: furnaceName || furnaceId,
                ...(repoUrl ? { attachedRepoUrl: repoUrl } : {}),
                attachedRepoBranch: repoBranch,
              });
            } else if (runtimeOp === 'build' || runtimeOp === 'run' || runtimeOp === 'exec_script') {
              if (!furnaceId && !furnaceName) {
                const err = new Error('A real Ferna Furnace must be created or selected before executing work.');
                err.code = 'FERNA_FURNACE_REQUIRED';
                throw err;
              }
              const repository = String(repoUrl || '').trim()
                .replace(/^https?:\/\/github\.com\//i, '')
                .replace(/^git@github\.com:/i, '')
                .replace(/\.git$/i, '')
                .split(/[?#]/)[0];
              if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
                const err = new Error('Ferna build requires a valid GitHub owner/repository URL.');
                err.code = 'FERNA_REPOSITORY_REQUIRED';
                throw err;
              }
              const accountAlias = String(nodeInput?.githubAccount || nodeInput?.accountAlias || repository.split('/')[0]).toUpperCase();
              const branchResult = await invokeWorkflowNodeTool('atax_github_repository_branches_list', {
                repository,
                account: accountAlias,
              });
              const branches = Array.isArray(branchResult?.branches) ? branchResult.branches : [];
              const branchInfo = branches.find((item) => String(item?.name || '') === repoBranch);
              const ref = branchInfo?.commit_sha || branchInfo?.commitSha || branchInfo?.sha || branchInfo?.commit?.sha || null;
              if (!ref) {
                const err = new Error('Could not resolve an exact commit SHA for ' + repository + '@' + repoBranch + '.');
                err.code = 'FERNA_BRANCH_SHA_UNAVAILABLE';
                throw err;
              }
              let command = fernaPayload.command;
              if (runtimeOp === 'build' && !command) {
                command = 'npm install --omit=dev && npm run build && npm test';
              } else if (runtimeOp === 'exec_script' && !command && scriptContent) {
                if (scriptContent.length > 2500) {
                  const err = new Error('Ferna exec_script content exceeds the safe inline limit; provide a bounded command instead.');
                  err.code = 'FERNA_SCRIPT_TOO_LARGE';
                  throw err;
                }
                const bytes = new TextEncoder().encode(scriptContent);
                let binary = '';
                for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
                const encoded = btoa(binary);
                command = "printf '%s' '" + encoded + "' | base64 -d > /tmp/ferna-script.sh && bash /tmp/ferna-script.sh";
              }
              if (!command) {
                const err = new Error('Ferna ' + runtimeOp + ' requires a bounded command or scriptContent.');
                err.code = 'FERNA_COMMAND_REQUIRED';
                throw err;
              }
              if (command.length > 4000) {
                const err = new Error('Ferna command exceeds the FMRL command limit of 4000 characters.');
                err.code = 'FERNA_COMMAND_TOO_LARGE';
                throw err;
              }
              const repositoryInfo = await invokeWorkflowNodeTool('atax_github_repository_inspect', {
                repository,
                account: accountAlias,
              });
              const visibility = String(
                repositoryInfo?.visibility ||
                nodeInput?.visibility ||
                (repositoryInfo?.private === false || repositoryInfo?.is_private === false ? 'public' : 'private')
              ).toLowerCase();
              const orchestration = await invokeWorkflowNodeTool('atax_capability_fmrl_orchestrate', {
                mode: 'dispatch_ci',
                repository,
                branch: repoBranch,
                ref,
                visibility,
                source_provider: 'github',
                workload_type: nodeInput?.workloadType || 'ci_standard',
                required_capabilities: nodeInput?.requiredCapabilities || ['node', 'npm'],
                source_account: accountAlias,
                runner_os: nodeInput?.runnerOs || 'ubuntu-latest',
                ci_mode: nodeInput?.ciMode || 'direct',
                force_fmrl: nodeInput?.forceFmrl === true,
                interactive_client: nodeInput?.interactiveClient === true,
                ...(nodeInput?.fmrlAuthorization || nodeInput?.fmrl_authorization
                  ? { fmrl_authorization: nodeInput.fmrlAuthorization || nodeInput.fmrl_authorization }
                  : {}),
                command,
              });
              const ciExecution = orchestration?.ciExecution || orchestration?.result?.ciExecution || null;
              if (!ciExecution || ciExecution.ok !== true) {
                const err = new Error(ciExecution?.reason || ciExecution?.error || 'ATAX CI allocator could not dispatch the Ferna build.');
                err.code = ciExecution?.requiresUserDecision
                  ? (ciExecution?.error || 'FMRL_AUTHORIZATION_REQUIRED')
                  : (ciExecution?.error || 'FERNA_CI_DISPATCH_FAILED');
                err.details = {
                  tier: ciExecution?.tier || null,
                  fmrlStatus: ciExecution?.fmrlStatus || null,
                  requiresUserDecision: Boolean(ciExecution?.requiresUserDecision),
                  fmrlPrompt: ciExecution?.fmrlPrompt || null,
                  eligibleFmrlHostAccounts: ciExecution?.eligibleFmrlHostAccounts || [],
                  fmrlAuthorization: ciExecution?.fmrlAuthorization || null,
                  attempts: ciExecution?.attempts || [],
                };
                throw err;
              }
              const execution = ciExecution.execution || {};
              const provider = ciExecution.provider || execution.provider || null;
              const account = ciExecution.account || accountAlias;
              const tier = ciExecution.tier || null;
              if (tier === 'A_LOCAL_RUNTIME' || provider === 'local_runtime') {
                const err = new Error('The CI allocator selected local runtime, but no local Furnace executor is available in this workflow session.');
                err.code = 'FERNA_LOCAL_RUNTIME_UNAVAILABLE';
                throw err;
              }
              const executionId = execution.execution_id || execution.request_id || execution.id || null;
              const externalRunId = execution.external_run_id || execution.externalRunId || execution.run_id || null;
              if (!executionId && !externalRunId) {
                const err = new Error('ATAX CI allocator returned no inspectable execution identifier.');
                err.code = 'FERNA_CI_EXECUTION_ID_MISSING';
                throw err;
              }
              const inspectInput = {
                provider,
                account,
                ...(executionId ? { execution_id: executionId } : {}),
                ...(externalRunId ? { external_run_id: externalRunId } : {}),
                repository,
                ...(execution.project || execution.project_slug ? { project: execution.project || execution.project_slug } : {}),
                ...(execution.pool_repository || execution.poolRepository ? { pool_repository: execution.pool_repository || execution.poolRepository } : {}),
                ...(tier ? { tier } : {}),
              };
              let status = null;
              const maxPolls = Math.max(1, Math.min(30, Math.floor((nodeExecutionBudgetMs - 4000) / 2000)));
              for (let poll = 0; poll < maxPolls; poll += 1) {
                status = await invokeWorkflowNodeTool('atax_ci_inspect', inspectInput);
                const state = String(status?.status || status?.state || '').toLowerCase();
                const conclusion = String(status?.conclusion || '').toLowerCase();
                if (['completed', 'failed', 'cancelled', 'canceled', 'error', 'success', 'succeeded'].includes(state) || conclusion) break;
                if (poll + 1 < maxPolls) await new Promise((resolve) => setTimeout(resolve, 2000));
              }
              const state = String(status?.status || status?.state || '').toLowerCase();
              const conclusion = String(status?.conclusion || '').toLowerCase();
              const requiresCleanupVerification = String(tier || '').toUpperCase().includes('FMRL');
              const cleanupVerified = status?.cleanup_verified === true || status?.cleanupVerified === true;
              const succeeded = conclusion === 'success' || status?.success === true || state === 'success' || state === 'succeeded';
              if (!succeeded || (requiresCleanupVerification && !cleanupVerified)) {
                const err = new Error('Ferna CI execution did not reach verified success' + (requiresCleanupVerification ? ' and FMRL cleanup' : '') + '. Execution=' + executionId + '; state=' + (state || 'unknown') + '; conclusion=' + (conclusion || 'unknown') + '; cleanupVerified=' + cleanupVerified + '.');
                err.code = ['queued', 'running', 'in_progress', 'pending'].includes(state) ? 'FERNA_EXECUTION_PENDING' : 'FERNA_EXECUTION_FAILED';
                err.details = { provider, account, tier, executionId, externalRunId, state, conclusion, cleanupVerified, attempts: ciExecution.attempts || [] };
                throw err;
              }
              rawFernaResult = {
                ok: true,
                furnaceId: furnaceId || furnaceName,
                operation: runtimeOp,
                repoRef: repoUrl,
                artifactRef: 'furnace://' + (furnaceId || furnaceName) + '/build/' + ref,
                buildReceipt: {
                  provider,
                  account,
                  tier,
                  executionId,
                  externalRunId,
                  repository,
                  branch: repoBranch,
                  ref,
                  command,
                  state,
                  conclusion,
                  cleanupVerified: requiresCleanupVerification ? cleanupVerified : null,
                  runUrl: status?.run_url || status?.url || execution?.run_url || execution?.url || null,
                  attempts: ciExecution.attempts || [],
                },
              };
            } else {
              const err = new Error('Ferna operation "' + runtimeOp + '" has no real executor; no success result was fabricated.');
              err.code = 'FERNA_OPERATION_UNSUPPORTED';
              throw err;
            }
            output = redactSecretFields({
              ...rawFernaResult,
              nodeKind: FERNA_FURNACE_NODE_KIND,
              furnaceId: rawFernaResult?.furnaceId || rawFernaResult?.furnace?.id || rawFernaResult?.id || furnaceId || furnaceName,
              operation: runtimeOp,
              furnaceOutput: {
                furnaceId: rawFernaResult?.furnaceId || rawFernaResult?.furnace?.id || rawFernaResult?.id || furnaceId || furnaceName,
                artifactRef: rawFernaResult?.artifactRef || null,
                repoRef: rawFernaResult?.repoRef || repoUrl || null,
                attachedAsset,
                buildReceipt: rawFernaResult?.buildReceipt || null,
              },
            });
          } else if (kind === TERRA_BURROW_NODE_KIND) {
            const runtimeOp = String(node.operation || nodeInput?.operation || 'deploy').trim().toLowerCase();
            const burrowId = node.burrowId || nodeInput?.burrowId || null;
            const burrowName = node.burrowName || nodeInput?.burrowName || null;
            const runtimeValidation = validateTerraBurrowNode({
              id: node.id,
              operation: runtimeOp,
              burrowId,
              burrowName,
            });
            if (!runtimeValidation.valid) {
              const err = new Error(runtimeValidation.errors.join(' '));
              err.code = 'TERRA_NODE_INVALID';
              throw err;
            }
            const sourceAsset = nodeInput?.assetHandle || nodeInput?.asset || null;
            const furnaceOutput = nodeInput?.furnaceOutput || null;
            const brainContext = nodeInput?.brainContext || nodeInput?.context || null;
            const coreRepoUrl = nodeInput?.coreRepoUrl || node.coreRepoUrl || furnaceOutput?.repoRef || sourceAsset?.primaryUrl || null;
            const deploymentConfig = isObj(nodeInput?.deploymentConfig) ? nodeInput.deploymentConfig : {};
            const terraPayload = {
              burrowId,
              burrowName,
              operation: runtimeOp,
              sourceAsset,
              furnaceOutput,
              coreRepoUrl,
              furnaceId: nodeInput?.furnaceId || node.furnaceId || furnaceOutput?.furnaceId || null,
              deploymentConfig,
              appUrl: nodeInput?.appUrl || deploymentConfig.appUrl || null,
              endpointPath: nodeInput?.endpointPath || '/',
              method: nodeInput?.method || 'GET',
              body: nodeInput?.body ?? null,
              brainContext,
              principal,
              context,
            };
            let rawTerraResult;
            if (typeof terraBurrowExecutor === 'function') {
              rawTerraResult = await terraBurrowExecutor(terraPayload);
            } else if (runtimeOp === 'inspect') {
              rawTerraResult = await invokeWorkflowNodeTool('atax_terra_overview', {});
            } else if (runtimeOp === 'deploy' || runtimeOp === 'redeploy') {
              const provider = String(deploymentConfig.provider || 'cloudflare_pages').toLowerCase();
              if (provider !== 'cloudflare_pages') {
                const err = new Error('Terra deployment provider "' + provider + '" is not wired in this runtime. Supported provider: cloudflare_pages.');
                err.code = 'TERRA_PROVIDER_UNSUPPORTED';
                throw err;
              }
              const repository = String(coreRepoUrl || '').trim()
                .replace(/^https?:\/\/github\.com\//i, '')
                .replace(/^git@github\.com:/i, '')
                .replace(/\.git$/i, '')
                .split(/[?#]/)[0];
              if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
                const err = new Error('Terra deployment requires a valid GitHub owner/repository URL.');
                err.code = 'TERRA_REPOSITORY_REQUIRED';
                throw err;
              }
              const account = String(deploymentConfig.account || 'TODADJP');
              const projectName = String(deploymentConfig.projectName || burrowName || burrowId || '')
                .toLowerCase()
                .replace(/[^a-z0-9-]+/g, '-')
                .replace(/^-+|-+$/g, '')
                .slice(0, 58);
              if (!projectName) {
                const err = new Error('Terra deployment requires a Burrow name or Cloudflare Pages projectName.');
                err.code = 'TERRA_PROJECT_NAME_REQUIRED';
                throw err;
              }
              const productionBranch = String(deploymentConfig.productionBranch || nodeInput?.repoBranch || 'main');
              const deployResult = await invokeWorkflowNodeTool('atax_cloudflare_pages_deploy', {
                account,
                project_name: projectName,
                repository,
                production_branch: productionBranch,
                build_command: typeof deploymentConfig.buildCommand === 'string' ? deploymentConfig.buildCommand : '',
                destination_dir: deploymentConfig.destinationDir || '.',
              });
              let pagesStatus = await invokeWorkflowNodeTool('atax_cloudflare_pages_get', {
                account,
                project_name: projectName,
              });
              const maxPolls = Math.max(1, Math.min(20, Math.floor((nodeExecutionBudgetMs - 4000) / 3000)));
              let stageStatus = String(pagesStatus?.latest_deployment?.latest_stage?.status || pagesStatus?.latestDeployment?.latestStage?.status || '').toLowerCase();
              for (let poll = 0; poll < maxPolls && stageStatus !== 'success'; poll += 1) {
                if (stageStatus === 'failed' || stageStatus === 'failure' || stageStatus === 'canceled' || stageStatus === 'cancelled') break;
                await new Promise((resolve) => setTimeout(resolve, 3000));
                pagesStatus = await invokeWorkflowNodeTool('atax_cloudflare_pages_get', {
                  account,
                  project_name: projectName,
                });
                stageStatus = String(pagesStatus?.latest_deployment?.latest_stage?.status || pagesStatus?.latestDeployment?.latestStage?.status || '').toLowerCase();
              }
              if (stageStatus !== 'success') {
                const err = new Error('Cloudflare Pages deployment did not reach success; project=' + projectName + '; stage=' + (stageStatus || 'unknown') + '.');
                err.code = stageStatus === 'queued' || stageStatus === 'building' || stageStatus === 'deploying' ? 'TERRA_DEPLOY_PENDING' : 'TERRA_DEPLOY_FAILED';
                err.details = { projectName, stageStatus, deploymentId: deployResult?.deployment_id || deployResult?.id || null };
                throw err;
              }
              const appUrl = pagesStatus?.production_url || pagesStatus?.productionUrl || deployResult?.production_url || deployResult?.url || null;
              if (!appUrl) {
                const err = new Error('Cloudflare Pages reported a successful deployment but returned no production URL.');
                err.code = 'TERRA_APP_URL_MISSING';
                throw err;
              }
              const burrow = await invokeWorkflowNodeTool('atax_terra_burrow_upsert', {
                ...(burrowId ? { id: burrowId } : {}),
                name: burrowName || projectName,
                description: nodeInput?.description || 'Deployed by Terra through a Techne Workflow.',
                appUrl,
                uiEnabled: true,
                ...(coreRepoUrl ? { coreRepoUrl } : {}),
                ...(terraPayload.furnaceId ? { furnaceId: terraPayload.furnaceId } : {}),
              });
              if (burrow?.ok === false) {
                const err = new Error(burrow.error || 'Terra could not persist the deployed Burrow.');
                err.code = 'TERRA_BURROW_PERSIST_FAILED';
                throw err;
              }
              rawTerraResult = {
                ok: true,
                burrowId: burrow?.burrowId || burrow?.id || burrow?.burrow?.id || burrowId || burrowName || projectName,
                burrow,
                appUrl,
                provider: 'cloudflare_pages',
                deploymentId: pagesStatus?.latest_deployment?.id || pagesStatus?.latestDeployment?.id || deployResult?.deployment_id || deployResult?.id || null,
                status: 'active',
                providerStatus: stageStatus,
                deployedFrom: coreRepoUrl || null,
              };
            } else if (runtimeOp === 'health_check') {
              const provider = String(deploymentConfig.provider || 'cloudflare_pages').toLowerCase();
              if (provider !== 'cloudflare_pages') {
                const err = new Error('Terra health checks are not wired for provider "' + provider + '".');
                err.code = 'TERRA_PROVIDER_UNSUPPORTED';
                throw err;
              }
              const account = String(deploymentConfig.account || 'TODADJP');
              const projectName = String(deploymentConfig.projectName || burrowName || burrowId || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 58);
              const pagesStatus = await invokeWorkflowNodeTool('atax_cloudflare_pages_get', { account, project_name: projectName });
              const stageStatus = String(pagesStatus?.latest_deployment?.latest_stage?.status || pagesStatus?.latestDeployment?.latestStage?.status || '').toLowerCase();
              const appUrl = pagesStatus?.production_url || pagesStatus?.productionUrl || terraPayload.appUrl || null;
              if (stageStatus !== 'success' || !appUrl) {
                const err = new Error('Terra provider health check failed; project=' + projectName + '; stage=' + (stageStatus || 'unknown') + '.');
                err.code = 'TERRA_HEALTH_CHECK_FAILED';
                throw err;
              }
              const browser = await invokeWorkflowNodeTool('atax_browser_render', {
                account,
                url: appUrl,
                mode: 'scrape',
                wait_until: 'networkidle0',
                selectors: ['h1', '#calculator'],
              });
              if (browser?.ok === false || browser?.success === false) {
                const err = new Error('Terra deployment is live at the provider but failed the browser smoke check.');
                err.code = 'TERRA_BROWSER_HEALTH_FAILED';
                throw err;
              }
              rawTerraResult = {
                ok: true,
                burrowId: burrowId || burrowName || projectName,
                appUrl,
                provider: 'cloudflare_pages',
                deploymentId: pagesStatus?.latest_deployment?.id || pagesStatus?.latestDeployment?.id || null,
                status: 'healthy',
                providerStatus: stageStatus,
                browserVerified: true,
              };
            } else if (runtimeOp === 'invoke') {
              const appUrl = terraPayload.appUrl;
              if (!appUrl) {
                const err = new Error('Terra invoke requires the deployed Burrow appUrl.');
                err.code = 'TERRA_APP_URL_REQUIRED';
                throw err;
              }
              const targetUrl = new URL(terraPayload.endpointPath || '/', appUrl);
              const expectedProject = String(deploymentConfig.projectName || '').toLowerCase();
              if (targetUrl.protocol !== 'https:' || !targetUrl.hostname.endsWith('.pages.dev') || (expectedProject && targetUrl.hostname !== expectedProject + '.pages.dev')) {
                const err = new Error('Terra invoke target must match the configured Cloudflare Pages Burrow URL.');
                err.code = 'TERRA_INVOKE_TARGET_REJECTED';
                throw err;
              }
              const method = String(terraPayload.method || 'GET').toUpperCase();
              const requestBody = terraPayload.body;
              const response = await (typeof fetcher === 'function' ? fetcher : fetch)(targetUrl.toString(), {
                method,
                headers: {
                  accept: 'application/json, text/html',
                  ...(requestBody !== null && requestBody !== undefined ? { 'content-type': 'application/json' } : {}),
                },
                ...(requestBody !== null && requestBody !== undefined ? { body: JSON.stringify(requestBody) } : {}),
              });
              const responseText = await response.text();
              let responseData = responseText;
              try { responseData = JSON.parse(responseText); } catch {}
              if (!response.ok) {
                const err = new Error('Terra app invocation failed with HTTP ' + response.status + '.');
                err.code = 'TERRA_INVOKE_FAILED';
                err.details = { status: response.status, url: targetUrl.toString(), response: responseData };
                throw err;
              }
              rawTerraResult = {
                ok: true,
                burrowId: burrowId || burrowName || null,
                appUrl: targetUrl.toString(),
                status: response.status,
                response: responseData,
              };
            } else {
              const err = new Error('Terra operation "' + runtimeOp + '" is not supported by the configured provider; no success result was fabricated.');
              err.code = 'TERRA_OPERATION_UNSUPPORTED';
              throw err;
            }
            output = redactSecretFields({
              ...rawTerraResult,
              nodeKind: TERRA_BURROW_NODE_KIND,
              burrowId: rawTerraResult?.burrowId || burrowId || burrowName,
              operation: runtimeOp,
              terraDeployment: {
                burrowId: rawTerraResult?.burrowId || burrowId || burrowName,
                deployedFrom: rawTerraResult?.deployedFrom || furnaceOutput?.artifactRef || coreRepoUrl || sourceAsset?.logicalPath || null,
                appUrl: rawTerraResult?.appUrl || rawTerraResult?.burrow?.appUrl || null,
                status: rawTerraResult?.status || 'unknown',
                provider: rawTerraResult?.provider || deploymentConfig.provider || null,
                deploymentId: rawTerraResult?.deploymentId || null,
              },
            });
          } else if (kind === BRAIN_CONTEXT_NODE_KIND) {
            const runtimeOp = String(node.operation || nodeInput?.operation || 'get_context').trim().toLowerCase();
            const brainId = node.brainId || nodeInput?.brainId || null;
            const query = nodeInput?.query || node.query || '';
            const focusNodeId = nodeInput?.focusNodeId || node.focusNodeId || null;
            const runtimeValidation = validateBrainContextNode({
              id: node.id,
              operation: runtimeOp,
              brainId,
            });
            if (!runtimeValidation.valid) {
              const err = new Error(runtimeValidation.errors.join(' '));
              err.code = 'BRAIN_NODE_INVALID';
              throw err;
            }
            const brainPayload = {
              brainId,
              operation: runtimeOp,
              query,
              focusNodeId,
              limit: nodeInput?.limit || node.limit || 20,
              principal,
              context,
            };
            let rawBrainResult;
            if (typeof brainContextExecutor === 'function') {
              rawBrainResult = await brainContextExecutor(brainPayload);
            } else {
              const brainToolMap = {
                get_context: 'atax_brain_context',
                viewport: 'atax_viewport_get',
                search_memory: 'atax_memory_search',
                store_memory: 'atax_memory_store',
              };
              const targetTool = brainToolMap[runtimeOp] || 'atax_brain_context';
              rawBrainResult = await invokeWorkflowNodeTool(targetTool, {
                ...(brainId ? { brain_id: brainId } : {}),
                ...(query ? { query } : {}),
                ...(focusNodeId ? { node_id: focusNodeId } : {}),
              });
            }
            output = redactSecretFields({
              ...rawBrainResult,
              nodeKind: BRAIN_CONTEXT_NODE_KIND,
              brainId: rawBrainResult?.brainId || brainId,
              operation: runtimeOp,
              brainContext: rawBrainResult?.brainContext || rawBrainResult?.context || rawBrainResult,
            });
          } else {
            const registeredAdapter = adapterRegistry.getByNodeKind(kind);
            if (!registeredAdapter || typeof registeredAdapter.executeNode !== 'function') {
              const err = new Error(`No executor registered for workflow node kind "${kind}".`);
              err.code = 'NODE_EXECUTOR_UNAVAILABLE';
              throw err;
            }
            const rawAdapterOutput = await withTimeout(
              () => registeredAdapter.executeNode({
                node,
                nodeInput,
                principal,
                db,
                env,
                fetcher,
                context,
                signal: runAbortController.signal,
                invokeTool,
                confirmed: Boolean(confirmed || node.confirmed),
              }),
              nodeTimeout,
              `Module node ${registeredAdapter.category}/${kind}`
            );
            output = redactSecretFields(rawAdapterOutput);
          }
        }

        nodeOutputs.set(node.id, output);
        const boundedOutputTrace = boundPayloadForCheckpoint(output, MAX_CHECKPOINT_BYTES);
        const existingNodeTrace = runNodeTraces.get(node.id);
        if (existingNodeTrace) {
          existingNodeTrace.status = 'completed';
          existingNodeTrace.durationMs = Date.now() - nodeStart;
          existingNodeTrace.output = {
            payload: boundedOutputTrace.payload,
            sizeBytes: boundedOutputTrace.sizeBytes,
            truncated: boundedOutputTrace.truncated,
            redacted: boundedOutputTrace.redacted,
          };
        }

        // Opt-in output checkpoint
        if (node.checkpoints?.output === true) {
          const cp = createWorkflowCheckpointRecord({
            workflowId: workflow.id,
            runId: run.id,
            nodeId: node.id,
            phase: 'output',
            payload: output,
            ownerId: principal.id,
            maxBytes: node.checkpoints.maxBytes || MAX_CHECKPOINT_BYTES,
            nowMs: Date.now(),
          });
          await store.saveCheckpoint(isEphemeralReadOnlyInline ? null : db, cp);
          recordedCheckpoints.push(cp);
        }

        return {
          ok: true,
          status: 'completed',
          summary: {
            nodeId: node.id,
            kind,
            ...(moduleCategory ? { moduleCategory } : {}),
            ...(node.capabilityId ? { capabilityId: node.capabilityId } : {}),
            ...(node.endpointId ? { endpointId: node.endpointId } : {}),
            ...nestedStepMeta,
            status: 'completed',
            durationMs: Date.now() - nodeStart,
            ...(anyRemoteExecution || stepMeta.placement === 'remote' ? stepMeta : {}),
          },
        };
      } catch (err) {
        const safeMsg = redactSecretFields(String(err?.message || 'Node execution failed.'));
        const safeDetails = err?.details && isObj(err.details) ? redactSecretFields(err.details) : null;
        const safeFailure = safeDetails?.failure && isObj(safeDetails.failure)
          ? redactSecretFields(safeDetails.failure)
          : (err?.providerId || err?.status || err?.httpStatus || Array.isArray(err?.failoverChain)
              ? redactSecretFields({
                  code: err?.code || 'NODE_EXECUTION_FAILED',
                  stage: safeDetails?.stage || 'node_execution',
                  providerId: err?.providerId || safeDetails?.providerId || null,
                  accountAlias: err?.alias || safeDetails?.alias || null,
                  modelId: err?.model || safeDetails?.model || null,
                  httpStatus: Number.isFinite(Number(err?.httpStatus ?? err?.status)) ? Number(err?.httpStatus ?? err?.status) : null,
                  retryable: typeof err?.retryable === 'boolean' ? err.retryable : false,
                  message: safeMsg,
                })
              : null);
        const safeFailoverChain = Array.isArray(safeDetails?.failoverChain)
          ? safeDetails.failoverChain
          : (Array.isArray(err?.failoverChain) ? redactSecretFields(err.failoverChain) : []);
        const existingNodeTrace = runNodeTraces.get(node.id);
        if (existingNodeTrace) {
          existingNodeTrace.status = 'failed';
          existingNodeTrace.durationMs = Date.now() - nodeStart;
          existingNodeTrace.error = safeMsg;
          existingNodeTrace.errorCode = err?.code || 'NODE_EXECUTION_FAILED';
          if (safeFailure) existingNodeTrace.failure = safeFailure;
          if (safeDetails) existingNodeTrace.errorDetails = safeDetails;
          if (safeFailoverChain.length > 0) existingNodeTrace.failoverChain = safeFailoverChain;
        }
        return {
          ok: false,
          status: 'failed',
          failure: {
            nodeId: node.id,
            code: err?.code || 'NODE_EXECUTION_FAILED',
            message: safeMsg,
            ...(safeFailure ? { details: safeFailure } : {}),
            ...(safeFailoverChain.length > 0 ? { failoverChain: safeFailoverChain } : {}),
          },
          summary: {
            nodeId: node.id,
            kind,
            ...(moduleCategory ? { moduleCategory } : {}),
            ...(node.capabilityId ? { capabilityId: node.capabilityId } : {}),
            ...(node.endpointId ? { endpointId: node.endpointId } : {}),
            ...nestedStepMeta,
            status: 'failed',
            durationMs: Date.now() - nodeStart,
            ...(err?.dispatchId ? { dispatchId: err.dispatchId } : {}),
            ...(err?.workerId ? { workerId: err.workerId } : {}),
            ...(safeFailure ? { failure: safeFailure } : {}),
            error: safeMsg,
          },
        };
      }
    }

    // Execute DAG in parallel ready-node waves
    const remaining = new Set(validation.topologicalOrder.filter((id) => !completedNodes.has(id)));
    while (remaining.size > 0) {
      const ready = [];
      for (const nodeId of validation.topologicalOrder) {
        if (!remaining.has(nodeId)) continue;
        const deps = depsByNode.get(nodeId);
        let allSatisfied = true;
        if (deps) {
          for (const dep of deps) {
            if (!completedNodes.has(dep)) {
              allSatisfied = false;
              break;
            }
          }
        }
        if (allSatisfied) {
          ready.push(nodeId);
          if (ready.length >= maxParallelNodes) break;
        }
      }

      if (ready.length === 0) {
        finalStatus = 'failed';
        failure = {
          nodeId: Array.from(remaining)[0] || null,
          code: 'DAG_DEADLOCK',
          message: 'No ready workflow nodes could be scheduled.',
        };
        break;
      }

      const waveResults = ready.length === 1
        ? [await executeSingleNode(ready[0])]
        : await Promise.all(ready.map((nodeId) => executeSingleNode(nodeId)));

      let waveFailed = false;
      for (let i = 0; i < ready.length; i += 1) {
        const nodeId = ready[i];
        const res = waveResults[i];
        remaining.delete(nodeId);
        if (res.summary) nodeSummaries.push(res.summary);
        if (res.ok) {
          completedNodes.add(nodeId);
        } else if (!waveFailed) {
          waveFailed = true;
          finalStatus = res.status || 'failed';
          failure = res.failure;
        }
      }

      if (waveFailed) {
        runAbortController.abort();
        if (activeDispatcher && typeof activeDispatcher.cancelRunDispatches === 'function') {
          await activeDispatcher.cancelRunDispatches({
            db,
            principal,
            runId: run.id,
            reason: `sibling_node_${finalStatus}`,
          }).catch(() => {});
        }
        break;
      }
    }

    activeRunControllers.delete(run.id);
    if (_abortSignal) {
      _abortSignal.removeEventListener('abort', onParentAbort);
    }

    const completedIso = new Date(Math.max(nowMs, Date.now())).toISOString();
    const terminalNodeId = workflow.definition.outputNodeId
      || validation.topologicalOrder[validation.topologicalOrder.length - 1];
    let finalOutput = finalStatus === 'completed' ? nodeOutputs.get(terminalNodeId) : null;

    if (finalStatus === 'completed' && isObj(workflow.definition.outputSchema)) {
      const outputCheck = validateValueAgainstPortSchema(finalOutput, workflow.definition.outputSchema, 'output');
      if (!outputCheck.valid) {
        finalStatus = 'failed';
        failure = {
          nodeId: terminalNodeId,
          code: 'WORKFLOW_OUTPUT_SCHEMA_INVALID',
          message: `Workflow output schema validation failed: ${outputCheck.errors.join(' ')}`,
        };
        finalOutput = null;
      }
    }

    run.status = finalStatus;
    run.completedAt = completedIso;
    run.updatedAt = completedIso;
    run.leaseExpiresAt = null;
    run.nodeSummaries = nodeSummaries;
    run.failure = failure;
    run.durationMs = Math.max(0, Date.now() - runStartMs);

    const distributedSummary = anyRemoteExecution
      ? {
          remoteNodeCount: nodeSummaries.filter((s) => s.placement === 'remote').length,
          localNodeCount: nodeSummaries.filter((s) => s.placement !== 'remote').length,
          targetsUsed: Array.from(remoteTargetsUsed),
          dispatchIds,
        }
      : null;

    const fmrlReceipt = (anyRemoteExecution || fmrlChildren.length > 0)
      ? buildRecursiveReceipt({
          envelope: fmrlEnvelope,
          status: finalStatus === 'completed' ? 'completed' : 'failed',
          verificationEvidence: dispatchIds.map((id) => `dispatch:${id}`),
          children: fmrlChildren,
        })
      : null;

    const receipt = buildBoundedExecutionReceipt({
      workflow,
      run,
      nodeSummaries,
      finalOutput,
      checkpoints: recordedCheckpoints,
      failure,
      distributed: distributedSummary,
      fmrl: fmrlReceipt,
      callProvenance,
      nestedRuns,
      budget: budgetTracker.snapshot(),
      resolvedRevisions: validation.transitiveGraph?.resolvedRevisions || null,
    });
    run.finalOutputSummary = receipt.finalOutputSummary;
    Object.defineProperty(receipt, Symbol.for('atax.techne.finalOutput'), {
      value: finalOutput,
      enumerable: false,
      configurable: true,
    });

    const persistDb = isEphemeralReadOnlyInline ? null : db;
    await store.recordRun(persistDb, run);
    await store.saveRunDebugTrace(persistDb, {
      workflowId: workflow.id,
      workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
      runId: run.id,
      ownerId: principal.id,
      status: run.status,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      durationMs: run.durationMs,
      failure: run.failure,
      definitionSnapshot: workflow.definition,
      nodes: Array.from(runNodeTraces.values()),
      edges: runEdgeTraces,
    });
    if (isEphemeralReadOnlyInline) {
      receipt.persisted = false;
    }

    const linkedGoalId = workflow.goalId || workflow.provenance?.goalId || null;
    const linkedGoalNodeId = workflow.goalNodeId || workflow.provenance?.goalNodeId || null;
    if (linkedGoalId && db && typeof db.request === 'function') {
      const goalSync = await syncGoalWorkflowExecution({
        db,
        goalId: linkedGoalId,
        goalNodeId: linkedGoalNodeId,
        workflow,
        run,
        receipt,
      });
      if (goalSync) {
        receipt.goalSync = goalSync;
      }
    }

    return receipt;
  }

  /**
   * Workstream 2: Durable non-blocking workflow admission.
   * Persists temporary/saved workflow + immutable run snapshot + deterministically
   * decomposed initial ready dispatches + compact outbox wake-up events atomically
   * BEFORE returning the run identifier to the MCP caller.
   */
  async function admitWorkflowRun({
    db,
    principal,
    env = {},
    workflowId = null,
    definition = null,
    inputs = {},
    confirmed = false,
    timeoutMs = DEFAULT_RUN_TIMEOUT_MS,
    idempotencyKey = null,
    correlationId = null,
    nowMs = Date.now(),
    context = {},
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');

    let workflow;
    if (workflowId) {
      workflow = await store.getWorkflow(db, { ownerId: principal.id, workflowId, nowMs });
      if (!workflow) {
        const err = new Error(`Workflow "${workflowId}" not found.`);
        err.code = 'NOT_FOUND';
        throw err;
      }
    } else if (definition) {
      const composed = await composeWorkflow({ db, principal, definition, kind: 'temporary', nowMs });
      workflow = await store.getWorkflow(db, { ownerId: principal.id, workflowId: composed.workflowId, nowMs });
    } else {
      throw new Error('Either workflowId or definition is required to admit a workflow.');
    }

    workflow = { ...workflow, definition: normalizeWorkflowDefinition(workflow.definition) };

    if (isTemporaryWorkflowExpired(workflow, nowMs)) {
      const err = new Error('Temporary workflow has expired (24-hour retention limit).');
      err.code = 'WORKFLOW_EXPIRED';
      throw err;
    }
    if (workflow.ownerId !== principal.id) {
      const err = new Error('Workflow owner authorization failed.');
      err.code = 'UNAUTHORIZED';
      throw err;
    }

    const endpointResolver = await buildEndpointResolver({ db, principal, definition: workflow.definition });
    const knownWorkflowsById = await loadTransitiveWorkflowGraph({
      db,
      principal,
      rootDefinition: workflow.definition,
      selfWorkflowId: workflow.id,
      nowMs,
    });
    const validation = validateWorkflowDefinition(workflow.definition, {
      endpointResolver,
      adapterRegistry,
      knownWorkflowsById,
      selfWorkflowId: workflow.id,
      maxSubworkflowDepth: MAX_SUBWORKFLOW_DEPTH,
      maxTotalNodes: MAX_TOTAL_EXECUTION_NODES,
    });
    if (!validation.valid) {
      const err = new Error(`Workflow validation failed: ${validation.errors.join(' ')}`);
      err.code = validation.transitiveGraph?.cyclePath ? 'TRANSITIVE_WORKFLOW_CYCLE' : 'VALIDATION_FAILED';
      err.validation = validation;
      throw err;
    }

    if (isObj(workflow.definition.inputSchema)) {
      const inputCheck = validateValueAgainstPortSchema(inputs, workflow.definition.inputSchema, 'inputs');
      if (!inputCheck.valid) {
        const err = new Error(`Workflow input schema validation failed: ${inputCheck.errors.join(' ')}`);
        err.code = 'WORKFLOW_INPUT_SCHEMA_INVALID';
        throw err;
      }
    }

    const cleanIdempotencyKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim().slice(0, 160)
      : null;

    if (cleanIdempotencyKey) {
      const priorRun = await store.findRunByIdempotencyKey(db, {
        ownerId: principal.id,
        workflowId: workflow.id,
        idempotencyKey: cleanIdempotencyKey,
      });
      if (priorRun) {
        return {
          admitted: true,
          idempotentReplay: true,
          entityKind: WORKFLOW_ENTITY_KIND,
          workflowId: workflow.id,
          runId: priorRun.id,
          workflowKind: workflow.kind,
          workflowRevision: priorRun.workflowRevision || workflow.revision,
          correlationId: priorRun.correlationId || priorRun.id,
          idempotencyKey: cleanIdempotencyKey,
          status: priorRun.status,
          executionMode: priorRun.executionMode || 'event_driven',
          admittedAt: priorRun.admittedAt || priorRun.startedAt,
          expiresAt: workflow.expiresAt ?? null,
        };
      }
    }

    const run = createWorkflowRunRecord({
      workflow,
      ownerId: principal.id,
      nowMs,
    });
    const effectiveTimeout = Math.min(Math.max(Number(timeoutMs) || DEFAULT_RUN_TIMEOUT_MS, 500), 300_000);
    run.status = 'admitted';
    run.executionMode = 'event_driven';
    run.correlationId = typeof correlationId === 'string' && correlationId.trim()
      ? correlationId.trim().slice(0, 160)
      : run.id;
    run.idempotencyKey = cleanIdempotencyKey;
    run.inputsSnapshot = redactSecretFields(isObj(inputs) ? inputs : {});
    run.budgets = {
      runTimeoutMs: effectiveTimeout,
      maxDepth: Number.isInteger(workflow.definition.policy?.maxDepth)
        ? workflow.definition.policy.maxDepth
        : MAX_SUBWORKFLOW_DEPTH,
      maxTotalNodes: Number.isInteger(workflow.definition.policy?.maxTotalNodes)
        ? workflow.definition.policy.maxTotalNodes
        : MAX_TOTAL_EXECUTION_NODES,
    };
    run.admittedAt = new Date(nowMs).toISOString();

    const effectiveEnv = env && Object.keys(env).length > 0 ? env : (context?.env || {});
    const originDeploymentId = String(
      workflow?.originDeploymentId ||
        workflow?.registeredFromDeploymentId ||
        workflow?.metadata?.originDeploymentId ||
        effectiveEnv?.ATAX_DEPLOYMENT_ID ||
        ''
    ).trim() || null;
    const workflowWithOrigin = originDeploymentId && !workflow?.originDeploymentId
      ? { ...workflow, originDeploymentId }
      : workflow;

    const activeDispatcher =
      context.dispatcher ||
      dispatcher ||
      createDistributedWorkflowDispatcher({ dispatchStore: defaultWorkflowDispatchStore, env: effectiveEnv });

    // Atomically persist run + dispatches + outbox FIRST so idempotency_key checks in
    // atax_mcp_workflow_admit_v1 are never short-circuited by a prior recordRun insert.
    const { admission, decomposition, dispatches, outboxEvents } =
      await activeDispatcher.admitAndDecomposeRun({
        db,
        principal,
        workflow: workflowWithOrigin,
        run,
        inputs: run.inputsSnapshot,
        confirmed,
        correlationId: run.correlationId,
        idempotencyKey: cleanIdempotencyKey,
        sessionContext: {
          sessionId: context?.sessionId || context?.mcpSessionId || null,
          clientId: context?.clientId || null,
          workingBrainId: context?.workingBrainId || null,
        },
        env: effectiveEnv,
        nowMs,
      });

    if (!admission?.idempotentReplay) {
      await store.recordRun(db, run);
    }

    const AUTO_DRAIN_TARGET_CLASSES = ['cloud_remote', 'non_repo_ci', 'cloud_sandbox', 'persistent_hosting'];
    const execCtx = effectiveEnv?.__executionCtx || null;
    const autoDrainableDispatches = Array.isArray(dispatches)
      ? dispatches.filter((d) => AUTO_DRAIN_TARGET_CLASSES.includes(d?.targetClass))
      : [];
    const hasAutoDrainableDispatch = autoDrainableDispatches.length > 0;
    if (
      !admission?.idempotentReplay &&
      hasAutoDrainableDispatch &&
      execCtx &&
      typeof execCtx.waitUntil === 'function' &&
      typeof activeDispatcher.drainPendingOutboxDispatches === 'function' &&
      activeAutoDrainCount < MAX_CONCURRENT_AUTO_DRAINS
    ) {
      const drainEnv = effectiveEnv?.__workflowService
        ? effectiveEnv
        : new Proxy(effectiveEnv, {
            get(t, k, r) {
              if (k === '__workflowService') return { executeWorkflow };
              return Reflect.get(t, k, r);
            },
          });
      const outboxByDispatchId = new Map(
        (Array.isArray(outboxEvents) ? outboxEvents : [])
          .filter((e) => e?.eventType === 'dispatch.ready' && e?.dispatchId)
          .map((e) => [e.dispatchId, e])
      );
      const initialPriorityDispatches = autoDrainableDispatches.map((d) => ({
        dispatch: d,
        outboxEvent: outboxByDispatchId.get(d.dispatchId) || null,
      }));
      activeAutoDrainCount += 1;
      const drainTask = (async () => {
        const drainStartedAt = Date.now();
        let shouldContinue = true;
        let nextWavePriority = initialPriorityDispatches;
        try {
          for (let wave = 0; wave < MAX_AUTO_DRAIN_WAVES && shouldContinue; wave += 1) {
            if (Date.now() - drainStartedAt >= MAX_AUTO_DRAIN_MS) break;
            let unlockedAutoDrainable = false;
            const waveUnlockedPriority = [];
            const waveLimit = Math.min(3, Math.max(1, nextWavePriority.length || autoDrainableDispatches.length));
            const drainRes = await activeDispatcher.drainPendingOutboxDispatches({
              db,
              consumerId: originDeploymentId || 'atax-coordinator-consumer',
              targetClasses: AUTO_DRAIN_TARGET_CLASSES,
              limit: waveLimit,
              leaseSeconds: 60,
              env: drainEnv,
              priorityDispatches: nextWavePriority,
              onReceipt: async ({ dispatch, target, result, receipt }) => {
                const targetWorkflowId = dispatch?.workflowId || workflow.id;
                const targetRunId = dispatch?.runId || admission?.runId || run.id;
                const isOwnRun = targetWorkflowId === workflow.id && targetRunId === (admission?.runId || run.id);
                const recRes = await reconcileWorkflowDispatchReceipt({
                  db,
                  principal,
                  workflowId: targetWorkflowId,
                  runId: targetRunId,
                  workerId: target?.workerId || receipt?.workerId || dispatch?.targetWorkerId,
                  dispatchId: dispatch?.dispatchId,
                  fencingToken: result?.fencingToken ?? receipt?.fenceToken ?? dispatch?.fencingToken ?? 1,
                  receipt,
                  inputs: isOwnRun ? run.inputsSnapshot : {},
                  confirmed: isOwnRun ? confirmed : false,
                  nowMs: Date.now(),
                  env: effectiveEnv,
                  context: { ...context, env: effectiveEnv, dispatcher: activeDispatcher },
                });
                if (Array.isArray(recRes?.unlockedDispatches)) {
                  const unlockedAuto = recRes.unlockedDispatches.filter((d) =>
                    AUTO_DRAIN_TARGET_CLASSES.includes(d?.targetClass)
                  );
                  if (unlockedAuto.length > 0) {
                    unlockedAutoDrainable = true;
                    const unlockedOutboxByDispatch = new Map(
                      (Array.isArray(recRes?.outboxEvents) ? recRes.outboxEvents : [])
                        .filter((e) => e?.eventType === 'dispatch.ready' && e?.dispatchId)
                        .map((e) => [e.dispatchId, e])
                    );
                    for (const ud of unlockedAuto) {
                      waveUnlockedPriority.push({
                        dispatch: ud,
                        outboxEvent: unlockedOutboxByDispatch.get(ud.dispatchId) || null,
                      });
                    }
                  }
                }
              },
            });
            nextWavePriority = waveUnlockedPriority;
            shouldContinue = unlockedAutoDrainable && (drainRes?.processedCount || 0) > 0;
          }
        } finally {
          activeAutoDrainCount = Math.max(0, activeAutoDrainCount - 1);
        }
      })().catch(() => undefined);
      execCtx.waitUntil(drainTask);
    }

    return {
      admitted: true,
      idempotentReplay: Boolean(admission?.idempotentReplay),
      entityKind: WORKFLOW_ENTITY_KIND,
      workflowId: workflow.id,
      runId: admission?.runId || run.id,
      workflowKind: workflow.kind,
      workflowScope: workflow.scope || (workflow.kind === 'saved' ? 'reusable' : 'temporary'),
      workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
      correlationId: run.correlationId,
      idempotencyKey: cleanIdempotencyKey,
      status: admission?.status || 'admitted',
      executionMode: 'event_driven',
      initialDispatchIds: dispatches.map((d) => d.dispatchId),
      dispatches: dispatches.map((d) => ({
        dispatchId: d.dispatchId,
        nodeId: d.nodeId,
        targetClass: d.targetClass,
        targetWorkerId: d.targetWorkerId || null,
        selectedProvider: d.selectedProvider || null,
        gravityProfileId: d.gravityProfileId || null,
        status: d.status,
      })),
      outboxEvents: outboxEvents.map((e) => ({
        eventId: e.eventId,
        eventType: e.eventType,
        dispatchId: e.dispatchId,
        nodeId: e.nodeId,
        targetClass: e.targetClass,
      })),
      decomposition: {
        totalNodes: decomposition.totalNodes,
        waves: decomposition.waves,
        readyNodeIds: decomposition.parallelizableNodeIds,
      },
      admittedAt: admission?.admittedAt || run.admittedAt,
      expiresAt: workflow.expiresAt ?? null,
    };
  }

  /**
   * Workstream 6: Reconciles a completed/failed node dispatch receipt, unlocks
   * downstream nodes via deterministic decomposition, and persists the final
   * root workflow receipt once all required nodes reach a terminal state.
   */
  async function reconcileWorkflowDispatchReceipt({
    db,
    principal,
    workflowId,
    runId,
    workerId,
    dispatchId,
    fencingToken,
    receipt,
    inputs = {},
    confirmed = false,
    env = undefined,
    nowMs = Date.now(),
    context = {},
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const workflow = await store.getWorkflow(db, { ownerId: principal.id, workflowId, nowMs });
    if (!workflow) {
      const err = new Error(`Workflow "${workflowId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const runs = await store.listRuns(db, { ownerId: principal.id, workflowId: workflow.id, nowMs });
    const run = runs.find((r) => r.id === runId) || {
      id: runId,
      workflowId: workflow.id,
      workflowRevision: workflow.revision,
      definitionSnapshot: workflow.definition,
      ownerId: principal.id,
      status: 'running',
      startedAt: new Date(nowMs).toISOString(),
    };

    const activeDispatcher =
      context.dispatcher ||
      dispatcher ||
      createDistributedWorkflowDispatcher({ dispatchStore: defaultWorkflowDispatchStore });

    const result = await activeDispatcher.reconcileDispatchReceipt({
      db,
      principal,
      workflow,
      run,
      workerId,
      dispatchId,
      fencingToken,
      receipt,
      inputs: isObj(inputs) && Object.keys(inputs).length > 0 ? inputs : (run.inputsSnapshot || {}),
      confirmed,
      env: context?.env || env,
      nowMs,
    });

    run.ownerId = run.ownerId || principal.id;
    if (result.accepted && result.rootReceipt) {
      run.status = result.rootReceipt.status;
      run.finalOutputSummary = result.rootReceipt.finalOutput;
      run.failure = result.rootReceipt.failure ?? null;
      run.completedAt = result.rootReceipt.completedAt;
      run.nodeSummaries = result.rootReceipt.dispatches.map((d) => ({
        nodeId: d.nodeId,
        status: d.status === 'succeeded' ? 'completed' : d.status,
        dispatchId: d.dispatchId,
        workerId: d.workerId,
        targetClass: d.targetClass,
        gravityProfileId: d.gravityProfileId,
        selectedProvider: d.selectedProvider,
        selectedAccount: d.selectedAccount,
        selectedResourceId: d.selectedResourceId,
        ...(d.error ? { error: d.error } : {}),
      }));
      await store.recordRun(db, run);
    } else if (result.accepted && run.status === 'admitted') {
      run.status = 'running';
      await store.recordRun(db, run);
    }

    return result;
  }

  /**
   * Resumes a workflow run by reconciling durable dispatch state only.
   * Workload execution remains with external workers and outbox consumers.
   */
  async function resumeWorkflowRun({
    db,
    principal,
    workflowId,
    runId,
    inputs = {},
    confirmed = false,
    env = undefined,
    nowMs = Date.now(),
    context = {},
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    if (!workflowId || !runId) throw new Error('workflowId and runId are required to resume a workflow run.');

    const activeDispatcher = context.dispatcher || dispatcher || null;
    if (!activeDispatcher?.dispatchStore) {
      const err = new Error('EVENT_DRIVEN_RESUME_UNAVAILABLE: Durable dispatch storage is required to resume a workflow run.');
      err.code = 'EVENT_DRIVEN_RESUME_UNAVAILABLE';
      throw err;
    }

    const expiredDispatches = await activeDispatcher.dispatchStore.reconcileExpiredLeases(db, { runId, nowMs });
    const dispatches = await activeDispatcher.dispatchStore.listDispatchesForRun(db, {
      ownerId: principal.id,
      runId,
    });
    const workflow = await store.getWorkflow(db, { ownerId: principal.id, workflowId, nowMs });
    if (!workflow) {
      const err = new Error(`Workflow "${workflowId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const runHistory = await store.listRuns(db, { ownerId: principal.id, workflowId, limit: 100, nowMs });
    const run = runHistory.find((item) => (item.id || item.runId || item.run_id) === runId) || {
      id: runId,
      workflowId,
      workflowRevision: workflow.revision,
      definitionSnapshot: workflow.definition,
      ownerId: principal.id,
      status: 'running',
      inputsSnapshot: inputs,
      correlationId: runId,
    };

    // A receipt can be durable while its downstream-unlock transaction was
    // interrupted. Reconcile every already-succeeded receipt again; dispatcher
    // reconciliation is idempotent and only creates still-missing ready dispatches.
    for (const completedDispatch of dispatches.filter((d) => d.status === 'succeeded' && isObj(d.receipt))) {
      const workerId = completedDispatch.workerId || completedDispatch.targetWorkerId;
      if (!workerId) continue;
      await reconcileWorkflowDispatchReceipt({
        db,
        principal,
        workflowId,
        runId,
        workerId,
        dispatchId: completedDispatch.dispatchId,
        fencingToken: completedDispatch.fencingToken,
        receipt: completedDispatch.receipt,
        inputs: isObj(run.inputsSnapshot) ? run.inputsSnapshot : inputs,
        confirmed,
        nowMs,
        context: { ...context, dispatcher: activeDispatcher },
      });
    }

    const refreshedDispatches = await activeDispatcher.dispatchStore.listDispatchesForRun(db, {
      ownerId: principal.id,
      runId,
    });
    dispatches.splice(0, dispatches.length, ...refreshedDispatches);

    const completedNodeIds = dispatches.filter((d) => d.status === 'succeeded').map((d) => d.nodeId);
    const pendingDispatchIds = dispatches.filter((d) => d.status === 'pending').map((d) => d.dispatchId);
    const activeDispatchIds = dispatches.filter((d) => d.status === 'accepted' || d.status === 'running').map((d) => d.dispatchId);
    const expiredDispatchIds = (Array.isArray(expiredDispatches) ? expiredDispatches : []).map((d) => d.dispatchId);
    const hasActiveDispatch = dispatches.some((d) => ['pending', 'accepted', 'running'].includes(d.status));
    const allSucceeded = dispatches.length > 0 && dispatches.every((d) => d.status === 'succeeded');
    const hasTerminalFailure = dispatches.some((d) => ['failed', 'timed_out', 'cancelled', 'rejected'].includes(d.status));
    const status = run.status === 'completed' || allSucceeded
      ? 'completed'
      : hasActiveDispatch
        ? 'running'
        : expiredDispatchIds.length > 0
          ? 'needs_reconciliation'
          : run.status === 'failed' || hasTerminalFailure
            ? 'failed'
            : 'running';

    return {
      resumed: true,
      executionMode: 'event_driven',
      workflowId,
      runId,
      status,
      completedNodeIds,
      pendingDispatchIds,
      activeDispatchIds,
      expiredDispatchIds,
      requiresReconciliation: expiredDispatchIds.length > 0,
      dispatches: dispatches.map((d) => ({
        dispatchId: d.dispatchId,
        nodeId: d.nodeId,
        status: d.status,
        targetClass: d.targetClass,
        selectedProvider: d.selectedProvider || null,
      })),
      message: 'The existing durable dispatch graph remains authoritative. Resume does not execute workflow nodes in the MCP Worker; external workers and outbox consumers continue processing persisted dispatches.',
    };
  }

  async function cancelWorkflowRun({ db, principal, runId, reason = 'cancelled_by_user', context = {} }) {
    if (!principal?.id || !runId) throw new Error('principal and runId are required.');
    let localCancelled = false;
    const ctrl = activeRunControllers.get(runId);
    if (ctrl && !ctrl.signal.aborted) {
      ctrl.abort();
      localCancelled = true;
    }
    const activeDispatcher = context.dispatcher || dispatcher || null;
    if (!activeDispatcher || typeof activeDispatcher.cancelRunDispatches !== 'function') {
      return { cancelledCount: localCancelled ? 1 : 0, localCancelled, runId, reason };
    }
    const remoteRes = await activeDispatcher.cancelRunDispatches({ db, principal, runId, reason });
    return {
      ...remoteRes,
      localCancelled,
      cancelledCount: (remoteRes?.cancelledCount || 0) + (localCancelled ? 1 : 0),
    };
  }

  async function inspectWorkflow({ db, principal, workflowId, nowMs = Date.now() }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const wf = await store.getWorkflow(db, { ownerId: principal.id, workflowId, nowMs });
    if (!wf) {
      const err = new Error(`Workflow "${workflowId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const runs = await store.listRuns(db, { ownerId: principal.id, workflowId: wf.id, nowMs });
    return {
      entityKind: WORKFLOW_ENTITY_KIND,
      workflowId: wf.id,
      kind: wf.kind,
      scope: wf.scope || (wf.kind === 'temporary' ? 'temporary' : 'reusable'),
      ...(wf.goalId ? { goalId: wf.goalId } : {}),
      ...(wf.goalNodeId ? { goalNodeId: wf.goalNodeId } : {}),
      ...(wf.provenance ? { provenance: wf.provenance } : {}),
      name: wf.definition?.name || wf.name || wf.id,
      description: wf.definition?.description || wf.description || '',
      tags: normalizeWorkflowTags(wf.tags || wf.definition?.tags),
      slug: wf.slug ?? null,
      revision: wf.revision,
      status: wf.status,
      dependencies: Array.isArray(wf.dependencies) ? wf.dependencies : extractWorkflowDependencies(wf.definition),
      graphSignature: wf.graphSignature || computeWorkflowGraphSignature(wf.definition),
      inputSchema: wf.inputSchema ?? wf.definition?.inputSchema ?? null,
      outputSchema: wf.outputSchema ?? wf.definition?.outputSchema ?? null,
      accessScope: wf.accessScope || 'private',
      executionPermissions: Array.isArray(wf.executionPermissions) ? wf.executionPermissions : [],
      deprecatedAt: wf.deprecatedAt ?? null,
      deprecationReason: wf.deprecationReason ?? null,
      replacementWorkflowId: wf.replacementWorkflowId ?? null,
      definition: wf.definition,
      runs,
      createdAt: wf.createdAt,
      updatedAt: wf.updatedAt,
      expiresAt: wf.expiresAt ?? null,
    };
  }

  async function editWorkflow({ db, principal, workflowId, patch, nowMs = Date.now() }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const existing = await store.getWorkflow(db, { ownerId: principal.id, workflowId, nowMs });
    if (!existing) {
      const err = new Error(`Workflow "${workflowId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const updated = applyWorkflowEdit({ workflow: existing, ownerId: principal.id, patch, nowMs });
    updated.definition = normalizeWorkflowDefinition(updated.definition);
    if (containsEmbeddedCredentials(updated.definition)) {
      const err = new Error('Edited workflow definition must not embed raw credentials.');
      err.code = 'VALIDATION_FAILED';
      throw err;
    }
    const endpointResolver = await buildEndpointResolver({ db, principal, definition: updated.definition });
    const knownWorkflowsById = await loadTransitiveWorkflowGraph({
      db,
      principal,
      rootDefinition: updated.definition,
      selfWorkflowId: updated.id,
      includeCallers: true,
      nowMs,
    });
    const validation = validateWorkflowDefinition(updated.definition, {
      endpointResolver,
      adapterRegistry,
      knownWorkflowsById,
      selfWorkflowId: updated.id,
      maxSubworkflowDepth: updated.definition?.policy?.maxDepth ?? MAX_SUBWORKFLOW_DEPTH,
      maxTotalNodes: updated.definition?.policy?.maxTotalNodes ?? MAX_TOTAL_EXECUTION_NODES,
    });
    if (!validation.valid) {
      const err = new Error(`Edited workflow validation failed: ${validation.errors.join(' ')}`);
      err.code = validation.transitiveGraph?.cyclePath ? 'TRANSITIVE_WORKFLOW_CYCLE' : 'VALIDATION_FAILED';
      err.validation = validation;
      throw err;
    }
    const persisted = await store.saveWorkflow(db, {
      ...updated,
      name: updated.definition?.name || updated.name || updated.id,
      description: updated.definition?.description || updated.description || '',
      tags: normalizeWorkflowTags(patch?.tags !== undefined ? patch.tags : (updated.definition?.tags || updated.tags)),
    });
    return {
      workflowId: persisted.id,
      kind: persisted.kind,
      revision: persisted.revision,
      status: persisted.status,
      updatedAt: persisted.updatedAt,
      expiresAt: persisted.expiresAt ?? null,
      warnings: validation.warnings,
    };
  }

  async function rerunWorkflow(params) {
    if (!params.workflowId) throw new Error('workflowId is required to rerun a workflow.');
    return executeWorkflow({
      ...params,
      executionMode: 'event_driven',
      awaitCompletion: false,
    });
  }

  async function getCheckpoint({ db, principal, workflowId, runId, nodeId, phase, nowMs = Date.now() }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    if (!workflowId || !runId || !nodeId || (phase !== 'input' && phase !== 'output')) {
      throw new Error('workflowId, runId, nodeId, and phase (input | output) are required.');
    }
    const cp = await store.getCheckpoint(db, {
      ownerId: principal.id,
      workflowId,
      runId,
      nodeId,
      phase,
      nowMs,
    });
    if (!cp) {
      const err = new Error(`Checkpoint not found for (${workflowId}, ${runId}, ${nodeId}, ${phase}).`);
      err.code = 'CHECKPOINT_NOT_FOUND';
      throw err;
    }
    return {
      checkpointId: cp.id,
      workflowId: cp.workflowId,
      runId: cp.runId,
      nodeId: cp.nodeId,
      phase: cp.phase,
      payload: cp.payload,
      sizeBytes: cp.sizeBytes,
      truncated: Boolean(cp.truncated),
      redacted: Boolean(cp.redacted),
      capturedAt: cp.capturedAt,
    };
  }

  async function searchReusableWorkflows({
    db,
    principal,
    query = '',
    tags = null,
    capabilityId = null,
    dependencyWorkflowId = null,
    includeDeprecated = false,
    limit = 50,
    nowMs = Date.now(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const workflows = await store.listWorkflows(db, {
      ownerId: principal.id,
      kind: 'saved',
      scope: 'reusable',
      tags,
      query,
      capabilityId,
      dependencyWorkflowId,
      includeDeprecated,
      limit,
      nowMs,
    });
    return {
      count: workflows.length,
      scope: 'reusable',
      includeDeprecated,
      workflows,
    };
  }

  async function deprecateWorkflow({
    db,
    principal,
    workflowId,
    reason = '',
    replacementWorkflowId = null,
    nowMs = Date.now(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const existing = await store.getWorkflow(db, { ownerId: principal.id, workflowId, nowMs });
    if (!existing) {
      const err = new Error(`Workflow "${workflowId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const updated = applyWorkflowDeprecation({
      workflow: existing,
      ownerId: principal.id,
      reason,
      replacementWorkflowId,
      nowMs,
    });
    const persisted = await store.saveWorkflow(db, updated);
    return {
      workflowId: persisted.id,
      kind: persisted.kind,
      scope: persisted.scope || 'reusable',
      status: persisted.status,
      revision: persisted.revision,
      deprecatedAt: persisted.deprecatedAt,
      deprecationReason: persisted.deprecationReason,
      replacementWorkflowId: persisted.replacementWorkflowId,
      updatedAt: persisted.updatedAt,
    };
  }

  async function listWorkflowHistory({
    db,
    principal,
    kind = null,
    scope = null,
    tags = null,
    query = '',
    capabilityId = null,
    dependencyWorkflowId = null,
    includeDeprecated = true,
    deprecatedOnly = false,
    limit = 50,
    nowMs = Date.now(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const workflows = await store.listWorkflows(db, {
      ownerId: principal.id,
      kind,
      scope,
      tags,
      query,
      capabilityId,
      dependencyWorkflowId,
      includeDeprecated,
      deprecatedOnly,
      limit,
      nowMs,
    });
    const counts = {
      total: workflows.length,
      temporary: workflows.filter((w) => w.kind === 'temporary').length,
      savedReusable: workflows.filter((w) => w.kind === 'saved' && (w.scope || 'reusable') === 'reusable' && w.status !== 'deprecated').length,
      goalInstances: workflows.filter((w) => w.scope === 'goal_instance').length,
      deprecated: workflows.filter((w) => w.status === 'deprecated' || Boolean(w.deprecatedAt)).length,
    };
    return {
      count: workflows.length,
      counts,
      workflows,
    };
  }

  async function saveWorkflow({ db, principal, workflowId, name = null, description = null, slug = null, tags = null, nowMs = Date.now() }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const source = await store.getWorkflow(db, { ownerId: principal.id, workflowId, nowMs });
    if (!source) {
      const err = new Error(`Workflow "${workflowId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const promotedDef = normalizeWorkflowDefinition({
      ...source.definition,
      ...(name ? { name } : {}),
      ...(description !== null && description !== undefined ? { description } : {}),
      ...(slug ? { slug } : {}),
      tags: normalizeWorkflowTags(Array.isArray(tags) ? tags : (source.tags || source.definition?.tags)),
      promotedFromWorkflowId: source.id,
    });
    const endpointResolver = await buildEndpointResolver({ db, principal, definition: promotedDef });
    const knownWorkflowsById = await loadTransitiveWorkflowGraph({
      db,
      principal,
      rootDefinition: promotedDef,
      nowMs,
    });
    const validation = validateWorkflowDefinition(promotedDef, {
      endpointResolver,
      adapterRegistry,
      knownWorkflowsById,
      maxSubworkflowDepth: promotedDef?.policy?.maxDepth ?? MAX_SUBWORKFLOW_DEPTH,
      maxTotalNodes: promotedDef?.policy?.maxTotalNodes ?? MAX_TOTAL_EXECUTION_NODES,
    });
    if (!validation.valid) {
      const err = new Error(`Cannot save invalid workflow: ${validation.errors.join(' ')}`);
      err.code = validation.transitiveGraph?.cyclePath ? 'TRANSITIVE_WORKFLOW_CYCLE' : 'VALIDATION_FAILED';
      throw err;
    }
    const saved = createSavedWorkflowRecord({
      ownerId: principal.id,
      definition: promotedDef,
      slug,
      nowMs,
      idFactory: createTemporaryWorkflowId,
    });
    const persisted = await store.saveWorkflow(db, {
      ...saved,
      name: promotedDef.name || saved.id,
      description: promotedDef.description || '',
      tags: normalizeWorkflowTags(promotedDef.tags),
    });
    return {
      workflowId: persisted.id,
      promotedFromWorkflowId: source.id,
      kind: 'saved',
      name: persisted.name || promotedDef.name || persisted.id,
      slug: persisted.slug ?? null,
      tags: normalizeWorkflowTags(persisted.tags || promotedDef.tags),
      revision: persisted.revision,
      dependencies: persisted.dependencies || [],
      graphSignature: persisted.graphSignature || null,
      inputSchema: persisted.inputSchema ?? null,
      outputSchema: persisted.outputSchema ?? null,
      accessScope: persisted.accessScope || 'private',
      executionPermissions: persisted.executionPermissions || [],
      createdAt: persisted.createdAt,
      expiresAt: null,
    };
  }

  async function cleanupExpiredWorkflows({ db, principal, nowMs = Date.now() }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    return store.cleanupExpired(db, { ownerId: principal.id, nowMs });
  }

  async function instantiateGoalWorkflowNode({
    db,
    principal,
    goalId,
    sourceWorkflowId,
    goalNodeId = null,
    label = null,
    nowMs = Date.now(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const source = await store.getWorkflow(db, { ownerId: principal.id, workflowId: sourceWorkflowId, nowMs });
    if (!source) {
      const err = new Error(`Source workflow "${sourceWorkflowId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const { instanceWorkflow: rawInstanceWorkflow, goalWorkflowNode, provenance } = createGoalWorkflowNodeInstance({
      goalId,
      goalNodeId,
      sourceWorkflow: source,
      ownerId: principal.id,
      label,
      nowMs,
      idFactory: createTemporaryWorkflowId,
    });
    const instanceWorkflow = { ...rawInstanceWorkflow, definition: normalizeWorkflowDefinition(rawInstanceWorkflow.definition) };
    const persisted = await store.saveWorkflow(db, instanceWorkflow);
    const goalLink = (db && typeof db.request === 'function')
      ? await attachWorkflowNodeToGoal({
          db,
          goalId: provenance.goalId,
          goalNodeId: provenance.goalNodeId,
          workflowId: persisted.id,
          label: goalWorkflowNode.label || persisted.name || source.name,
          provenance,
          nowIso: persisted.createdAt,
        })
      : null;
    return {
      entityKind: WORKFLOW_ENTITY_KIND,
      workflowId: persisted.id,
      goalId: provenance.goalId,
      goalNodeId: provenance.goalNodeId,
      scope: 'goal_instance',
      revision: persisted.revision,
      provenance,
      goalWorkflowNode,
      ...(goalLink ? { goalLink } : {}),
      createdAt: persisted.createdAt,
    };
  }

  async function saveGoalWorkflowInstanceBack({
    db,
    principal,
    instanceWorkflowId,
    nowMs = Date.now(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const instanceWorkflow = await store.getWorkflow(db, {
      ownerId: principal.id,
      workflowId: instanceWorkflowId,
      nowMs,
    });
    if (!instanceWorkflow) {
      const err = new Error(`Goal-scoped workflow instance "${instanceWorkflowId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const normalizedInstanceWorkflow = { ...instanceWorkflow, definition: normalizeWorkflowDefinition(instanceWorkflow.definition) };
    const presetId = normalizedInstanceWorkflow.provenance?.sourceWorkflowId;
    if (!presetId) {
      const err = new Error(`Workflow "${instanceWorkflowId}" has no source preset provenance to save back to.`);
      err.code = 'VALIDATION_FAILED';
      throw err;
    }
    const presetWorkflow = await store.getWorkflow(db, {
      ownerId: principal.id,
      workflowId: presetId,
      nowMs,
    });
    if (!presetWorkflow) {
      const err = new Error(`Source preset workflow "${presetId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }

    // Revalidate transitive dependency graph against preset ID before saving back
    const endpointResolver = await buildEndpointResolver({ db, principal, definition: normalizedInstanceWorkflow.definition });
    const knownWorkflowsById = await loadTransitiveWorkflowGraph({
      db,
      principal,
      rootDefinition: normalizedInstanceWorkflow.definition,
      selfWorkflowId: presetWorkflow.id,
      includeCallers: true,
      nowMs,
    });
    const validation = validateWorkflowDefinition(normalizedInstanceWorkflow.definition, {
      endpointResolver,
      adapterRegistry,
      knownWorkflowsById,
      selfWorkflowId: presetWorkflow.id,
    });
    if (!validation.valid) {
      const err = new Error(`Cannot save back to preset "${presetWorkflow.id}": ${validation.errors.join(' ')}`);
      err.code = validation.transitiveGraph?.cyclePath ? 'TRANSITIVE_WORKFLOW_CYCLE' : 'VALIDATION_FAILED';
      throw err;
    }

    const { updatedPreset, updatedInstance } = saveGoalWorkflowInstanceBackToPreset({
      instanceWorkflow: normalizedInstanceWorkflow,
      presetWorkflow,
      ownerId: principal.id,
      nowMs,
    });
    const savedPreset = await store.saveWorkflow(db, updatedPreset);
    const savedInstance = await store.saveWorkflow(db, updatedInstance);
    return {
      entityKind: WORKFLOW_ENTITY_KIND,
      presetWorkflowId: savedPreset.id,
      presetRevision: savedPreset.revision,
      instanceWorkflowId: savedInstance.id,
      instanceRevision: savedInstance.revision,
      syncedRevision: savedInstance.provenance.syncedRevision,
      provenance: savedInstance.provenance,
    };
  }

  async function loadGoalWorkNode(db, goalId) {
    const cleanGoalId = String(goalId || '').trim();
    if (!cleanGoalId || !db || typeof db.request !== 'function') return null;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanGoalId);
    const filter = isUuid
      ? `id=eq.${encodeURIComponent(cleanGoalId)}`
      : `node_key=eq.${encodeURIComponent(cleanGoalId)}`;
    try {
      const rows = await db.request(`work_nodes?select=id,node_key,level,title,status,progress,metadata&${filter}&limit=1`);
      return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    } catch {
      return null;
    }
  }

  async function attachWorkflowNodeToGoal({ db, goalId, goalNodeId, workflowId, label, provenance, nowIso }) {
    const goalRow = await loadGoalWorkNode(db, goalId);
    if (!goalRow) return null;
    const meta = isObj(goalRow.metadata) ? { ...goalRow.metadata } : {};
    const existingNodes = Array.isArray(meta.workflowNodes) ? [...meta.workflowNodes] : [];
    const entry = {
      goalNodeId,
      workflowId,
      label: label || workflowId,
      scope: 'goal_instance',
      sourceWorkflowId: provenance?.sourceWorkflowId || null,
      sourceWorkflowRevision: provenance?.sourceWorkflowRevision ?? null,
      status: 'ready',
      lastRunId: null,
      updatedAt: nowIso || new Date().toISOString(),
    };
    const idx = existingNodes.findIndex((n) => n && (n.goalNodeId === goalNodeId || n.workflowId === workflowId));
    if (idx >= 0) {
      existingNodes[idx] = { ...existingNodes[idx], ...entry };
    } else {
      existingNodes.push(entry);
    }
    meta.workflowNodes = existingNodes;
    try {
      await db.request(`work_nodes?id=eq.${encodeURIComponent(goalRow.id)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          metadata: meta,
          updated_at: nowIso || new Date().toISOString(),
        }),
      });
      return {
        linked: true,
        goalWorkNodeId: goalRow.id,
        goalNodeId,
        workflowNodeCount: existingNodes.length,
      };
    } catch {
      return null;
    }
  }

  async function syncGoalWorkflowExecution({ db, goalId, goalNodeId, workflow, run, receipt }) {
    const goalRow = await loadGoalWorkNode(db, goalId);
    if (!goalRow) return null;
    const meta = isObj(goalRow.metadata) ? { ...goalRow.metadata } : {};
    const nodesList = Array.isArray(meta.workflowNodes) ? [...meta.workflowNodes] : [];
    const nowIso = run.completedAt || run.updatedAt || new Date().toISOString();
    const completedSteps = Array.isArray(run.nodeSummaries)
      ? run.nodeSummaries.filter((s) => s.status === 'completed').length
      : 0;
    const totalSteps = Array.isArray(run.nodeSummaries) ? run.nodeSummaries.length : 0;
    const acceptancePassed = run.status === 'completed' && !run.failure && (totalSteps === 0 || completedSteps === totalSteps);
    const evidence = {
      workflowId: workflow.id,
      workflowRevision: workflow.revision,
      runId: run.id,
      status: run.status,
      completedSteps,
      totalSteps,
      durationMs: run.durationMs ?? 0,
      completedAt: nowIso,
      ...(run.failure ? { failure: run.failure } : {}),
    };

    const idx = nodesList.findIndex(
      (n) => n && ((goalNodeId && n.goalNodeId === goalNodeId) || n.workflowId === workflow.id)
    );
    const updatedNodeEntry = {
      ...(idx >= 0 ? nodesList[idx] : {}),
      goalNodeId: goalNodeId || workflow.goalNodeId || `gwn_${workflow.id}`,
      workflowId: workflow.id,
      label: (idx >= 0 && nodesList[idx].label) || workflow.name || workflow.id,
      scope: 'goal_instance',
      sourceWorkflowId: workflow.provenance?.sourceWorkflowId || null,
      sourceWorkflowRevision: workflow.provenance?.sourceWorkflowRevision ?? null,
      status: run.status,
      lastRunId: run.id,
      durationMs: run.durationMs ?? 0,
      acceptancePassed,
      evidence,
      updatedAt: nowIso,
    };
    if (idx >= 0) {
      nodesList[idx] = updatedNodeEntry;
    } else {
      nodesList.push(updatedNodeEntry);
    }

    const totalWfNodes = nodesList.length;
    const completedWfNodes = nodesList.filter((n) => n.status === 'completed' && n.acceptancePassed !== false).length;
    const failedWfNodes = nodesList.filter((n) => n.status === 'failed' || n.status === 'timed_out').length;
    const goalProgressRatio = totalWfNodes > 0 ? Number((completedWfNodes / totalWfNodes).toFixed(4)) : 0;
    const goalProgress = Math.round(goalProgressRatio * 100);
    let nextGoalStatus = goalRow.status || 'in_progress';
    if (totalWfNodes > 0 && completedWfNodes === totalWfNodes) {
      nextGoalStatus = 'completed';
    } else if (failedWfNodes > 0) {
      nextGoalStatus = 'failed';
    } else if (completedWfNodes > 0) {
      nextGoalStatus = 'in_progress';
    }

    meta.workflowNodes = nodesList;
    meta.lastWorkflowExecution = evidence;
    const existingEvidence = Array.isArray(meta.workflowEvidence) ? meta.workflowEvidence.slice(-19) : [];
    meta.workflowEvidence = [...existingEvidence, evidence];

    try {
      await db.request(`work_nodes?id=eq.${encodeURIComponent(goalRow.id)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          status: nextGoalStatus,
          progress: goalProgressRatio,
          metadata: meta,
          updated_at: nowIso,
          ...(nextGoalStatus === 'completed' ? { completed_at: nowIso } : {}),
        }),
      });
      return {
        synced: true,
        goalWorkNodeId: goalRow.id,
        goalId,
        goalNodeId: updatedNodeEntry.goalNodeId,
        goalStatus: nextGoalStatus,
        goalProgress,
        completedWorkflowNodes: completedWfNodes,
        totalWorkflowNodes: totalWfNodes,
        acceptancePassed,
      };
    } catch {
      return null;
    }
  }

  async function reconcileStaleRuns({ db, principal, staleBeforeIso = null, limit = 500, nowMs = Date.now() }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    return store.reconcileStaleRuns(db, {
      ownerId: principal.id,
      staleBeforeIso,
      limit,
      nowMs,
    });
  }

  function getModuleNodeCatalog() {
    return adapterRegistry.describeCatalog();
  }

  /**
   * Debug a ran workflow via checkpoints and inspect the data flowing through
   * each edge and node of the ran workflow.
   */
  async function debugWorkflowRun({
    db,
    principal,
    workflowId = null,
    runId = null,
    nodeId = null,
    edgeId = null,
    phase = 'all',
    includeEdgeData = true,
    includeCheckpoints = true,
    assist = false,
    indraAssist = false,
    workingBrain = null,
    providerAccounts = null,
    env = {},
    nowMs = Date.now(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    if (!workflowId && !runId) {
      throw new Error('workflow_id or run_id is required to debug a workflow run.');
    }

    let resolvedWorkflowId = workflowId || null;
    let resolvedRunId = runId || null;
    let runRecord = null;

    if (resolvedRunId) {
      runRecord = await store.getRunById(db, {
        ownerId: principal.id,
        workflowId: resolvedWorkflowId,
        runId: resolvedRunId,
      });
      if (runRecord?.workflowId && !resolvedWorkflowId) {
        resolvedWorkflowId = runRecord.workflowId;
      }
    }

    if (!resolvedWorkflowId) {
      const err = new Error(`Workflow run "${resolvedRunId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }

    const wf = await store.getWorkflow(db, {
      ownerId: principal.id,
      workflowId: resolvedWorkflowId,
      nowMs,
    });
    if (!wf) {
      const err = new Error(`Workflow "${resolvedWorkflowId}" not found.`);
      err.code = 'NOT_FOUND';
      throw err;
    }

    if (!resolvedRunId) {
      const runs = await store.listRuns(db, { ownerId: principal.id, workflowId: wf.id, limit: 1, nowMs });
      resolvedRunId = wf.lastRunId || runs[0]?.id || null;
      if (!resolvedRunId) {
        const err = new Error(`Workflow "${wf.id}" has no recorded runs to debug.`);
        err.code = 'RUN_NOT_FOUND';
        throw err;
      }
      runRecord = await store.getRunById(db, {
        ownerId: principal.id,
        workflowId: wf.id,
        runId: resolvedRunId,
      }) || runs[0] || null;
    }

    const trace = await store.getRunDebugTrace(db, {
      ownerId: principal.id,
      workflowId: wf.id,
      runId: resolvedRunId,
    });

    const persistedCheckpoints = await store.listCheckpointsForRun(db, {
      ownerId: principal.id,
      workflowId: wf.id,
      runId: resolvedRunId,
    });

    const cpByNodePhase = new Map();
    for (const cp of persistedCheckpoints) {
      cpByNodePhase.set(`${cp.nodeId}::${cp.phase}`, cp);
    }

    const def = trace?.definitionSnapshot || runRecord?.definitionSnapshot || wf.definition || { nodes: [], edges: [] };
    const defNodes = Array.isArray(def.nodes) ? def.nodes : [];
    const defEdges = Array.isArray(def.edges) ? def.edges : [];
    const traceNodeMap = new Map((trace?.nodes || []).map((n) => [n.nodeId, n]));
    const summaryMap = new Map((runRecord?.nodeSummaries || []).map((s) => [s.nodeId, s]));

    // Build per-edge inspection data (prefer live trace, fall back to source output checkpoint)
    const traceEdgeMap = new Map((trace?.edges || []).map((e) => [e.edgeId, e]));
    let inspectedEdges = defEdges.map((edge, idx) => {
      const eId = edge.id || `${edge.source}->${edge.target}#${idx}`;
      const recorded = traceEdgeMap.get(eId);
      if (recorded) {
        return {
          ...recorded,
          ...(includeEdgeData === false ? { data: undefined } : {}),
        };
      }
      const srcOutCp = cpByNodePhase.get(`${edge.source}::output`);
      const srcTrace = traceNodeMap.get(edge.source);
      const srcPayload = srcOutCp ? srcOutCp.payload : srcTrace?.output?.payload;
      let data = null;
      let status = 'not_captured';
      if (srcPayload !== undefined) {
        const extracted = edge.sourceField ? readPath(srcPayload, edge.sourceField) : srcPayload;
        const bounded = boundPayloadForCheckpoint(extracted, MAX_CHECKPOINT_BYTES);
        data = {
          payload: bounded.payload,
          sizeBytes: bounded.sizeBytes,
          truncated: bounded.truncated,
          redacted: bounded.redacted,
        };
        status = 'derived_from_checkpoint';
      }
      return {
        edgeId: eId,
        source: edge.source,
        sourceHandle: edge.sourceHandle || edge.sourceField || 'out',
        sourceField: edge.sourceField || null,
        target: edge.target,
        targetHandle: edge.targetHandle || edge.targetField || 'in',
        targetField: edge.targetField || null,
        status,
        ...(includeEdgeData === false ? {} : { data }),
      };
    });

    // Build per-node inspection data merging trace, run summaries, and persisted checkpoints
    let inspectedNodes = defNodes.map((n) => {
      const tNode = traceNodeMap.get(n.id);
      const summary = summaryMap.get(n.id);
      const inCp = cpByNodePhase.get(`${n.id}::input`) || null;
      const outCp = cpByNodePhase.get(`${n.id}::output`) || null;

      const inputBlock = phase === 'output'
        ? undefined
        : inCp
          ? {
              source: 'checkpoint',
              checkpointId: inCp.id,
              payload: inCp.payload,
              sizeBytes: inCp.sizeBytes,
              truncated: Boolean(inCp.truncated),
              redacted: Boolean(inCp.redacted),
              capturedAt: inCp.capturedAt,
            }
          : tNode?.input
            ? { source: 'execution_trace', ...tNode.input }
            : null;

      const outputBlock = phase === 'input'
        ? undefined
        : outCp
          ? {
              source: 'checkpoint',
              checkpointId: outCp.id,
              payload: outCp.payload,
              sizeBytes: outCp.sizeBytes,
              truncated: Boolean(outCp.truncated),
              redacted: Boolean(outCp.redacted),
              capturedAt: outCp.capturedAt,
            }
          : tNode?.output
            ? { source: 'execution_trace', ...tNode.output }
            : null;

      const resolvedCategory = tNode?.moduleCategory || summary?.moduleCategory || resolveNodeModuleCategory(n, adapterRegistry);
      const outPayload = outputBlock?.payload && isObj(outputBlock.payload) ? outputBlock.payload : null;
      const failureDiag = tNode?.failure || summary?.failure || tNode?.errorDetails?.failure || null;
      const errDetails = tNode?.errorDetails || null;
      const neuraDiagnostics = resolvedCategory === 'neura'
        ? redactSecretFields({
            operation: outPayload?.operation || n.operation || n.input?.operation || tNode?.operation || null,
            selectedProvider:
              outPayload?.providerId ||
              outPayload?.modelSelection?.providerId ||
              outPayload?.selectedModel?.providerId ||
              outPayload?.routing?.provider_id ||
              failureDiag?.providerId ||
              errDetails?.providerId ||
              null,
            accountAlias:
              outPayload?.alias ||
              outPayload?.modelSelection?.alias ||
              outPayload?.selectedModel?.alias ||
              outPayload?.routing?.account_alias ||
              failureDiag?.accountAlias ||
              errDetails?.alias ||
              null,
            modelId:
              outPayload?.model ||
              outPayload?.modelSelection?.modelId ||
              outPayload?.selectedModel?.modelId ||
              outPayload?.routing?.model ||
              failureDiag?.modelId ||
              errDetails?.model ||
              null,
            readiness: outPayload?.readiness || outPayload?.modelSelection?.readiness || outPayload?.selectedModel?.readiness || null,
            httpStatus: outPayload?.httpStatus ?? failureDiag?.httpStatus ?? null,
            tokenUsage: outPayload?.tokenUsage || outPayload?.observability?.tokenUsage || null,
            failoverChain:
              outPayload?.failoverChain ||
              outPayload?.observability?.failoverChain ||
              outPayload?.routing?.failover_chain ||
              (Array.isArray(tNode?.failoverChain) && tNode.failoverChain.length > 0 ? tNode.failoverChain : null) ||
              (Array.isArray(errDetails?.failoverChain) && errDetails.failoverChain.length > 0 ? errDetails.failoverChain : null) ||
              [],
            workingBrainId: outPayload?.workingBrainId || null,
            failureStage: failureDiag?.stage || errDetails?.stage || null,
            errorCode: failureDiag?.code || tNode?.errorCode || null,
            retryable: typeof failureDiag?.retryable === 'boolean' ? failureDiag.retryable : null,
            failure: failureDiag,
          })
        : undefined;

      return {
        nodeId: n.id,
        kind: n.kind || 'capability_endpoint',
        moduleCategory: resolvedCategory,
        ...(n.capabilityId ? { capabilityId: n.capabilityId } : {}),
        ...(n.endpointId ? { endpointId: n.endpointId } : {}),
        ...(n.operation ? { operation: n.operation } : {}),
        status: tNode?.status || summary?.status || 'not_executed',
        durationMs: tNode?.durationMs ?? summary?.durationMs ?? 0,
        error: tNode?.error || summary?.error || null,
        ...(neuraDiagnostics ? { neuraDiagnostics } : {}),
        ...(inputBlock !== undefined ? { input: inputBlock } : {}),
        ...(outputBlock !== undefined ? { output: outputBlock } : {}),
        incomingEdgeIds: inspectedEdges.filter((e) => e.target === n.id).map((e) => e.edgeId),
        outgoingEdgeIds: inspectedEdges.filter((e) => e.source === n.id).map((e) => e.edgeId),
      };
    });

    if (nodeId) {
      inspectedNodes = inspectedNodes.filter((n) => n.nodeId === nodeId);
      inspectedEdges = inspectedEdges.filter((e) => e.source === nodeId || e.target === nodeId);
    }
    if (edgeId) {
      inspectedEdges = inspectedEdges.filter((e) => e.edgeId === edgeId);
    }

    const filteredCheckpoints = includeCheckpoints === false
      ? []
      : persistedCheckpoints
          .filter((cp) => cp.nodeId !== '__run_debug_trace__' && (!nodeId || cp.nodeId === nodeId) && (phase === 'all' || cp.phase === phase))
          .map((cp) => ({
            checkpointId: cp.id,
            nodeId: cp.nodeId,
            phase: cp.phase,
            payload: cp.payload,
            sizeBytes: cp.sizeBytes ?? 0,
            truncated: Boolean(cp.truncated),
            redacted: Boolean(cp.redacted),
            capturedAt: cp.capturedAt,
          }));

    const debugReport = {
      workflowId: wf.id,
      workflowName: wf.definition?.name || wf.name || wf.id,
      workflowRevision: trace?.workflowRevision ?? runRecord?.workflowRevision ?? wf.revision ?? 1,
      runId: resolvedRunId,
      status: trace?.status || runRecord?.status || wf.status || 'unknown',
      startedAt: trace?.startedAt || runRecord?.startedAt || null,
      completedAt: trace?.completedAt || runRecord?.completedAt || null,
      durationMs: trace?.durationMs ?? runRecord?.durationMs ?? 0,
      failure: trace?.failure ?? runRecord?.failure ?? null,
      summary: {
        totalNodes: inspectedNodes.length,
        completedNodes: inspectedNodes.filter((n) => n.status === 'completed').length,
        failedNodes: inspectedNodes.filter((n) => n.status === 'failed').length,
        totalEdges: inspectedEdges.length,
        transferredEdges: inspectedEdges.filter((e) => e.status === 'transferred' || e.status === 'derived_from_checkpoint').length,
        checkpointCount: filteredCheckpoints.length,
      },
      nodes: inspectedNodes,
      edges: inspectedEdges,
      ...(includeCheckpoints === false ? {} : { checkpoints: filteredCheckpoints }),
    };
    if (assist || indraAssist) {
      const indra = createIndraService({ env, principal });
      debugReport.indraAnalysis = await indra.assistWorkflowDebugging({
        debugReport,
        workflowDefinition: wf?.definition || null,
        focusNodeId: nodeId,
        workingBrain,
        providerAccounts,
      });
    }
    return debugReport;
  }

  /**
   * Fetch all available node kinds (built-in, registered module-category nodes,
   * and authorized capability endpoint nodes) with their operations and handles.
   */
  async function listAvailableWorkflowNodes({
    db,
    principal,
    env = null,
    fetcher = globalThis.fetch,
    moduleCategory = null,
    query = '',
    includeCapabilities = true,
    capabilityCategory = 'all',
    limit = 50,
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const catFilter = moduleCategory ? String(moduleCategory).trim().toLowerCase() : null;
    const q = String(query || '').trim().toLowerCase();
    const tokens = tokenizeDiscoveryQuery(q);
    const maxCapNodes = Math.max(1, Math.min(Number(limit) || 50, 200));

    const builtInKinds = [
      { nodeKind: 'capability_endpoint', moduleCategory: 'techne', description: 'Invoke an authorized Stock or Custom capability endpoint.' },
      { nodeKind: 'workflow_invoke', moduleCategory: 'techne', description: 'Invoke a saved reusable Workflow with typed input/output mapping.' },
      { nodeKind: 'branch', moduleCategory: 'techne', description: 'Evaluate a condition and route along true/false output handles.' },
      { nodeKind: 'eval', moduleCategory: 'techne', description: 'Assert an expected value or condition gate.' },
      { nodeKind: 'script', moduleCategory: 'techne', description: 'Inline data pass-through or script transform node.' },
    ];

    const nodeEntries = new Map();
    for (const entry of builtInKinds) {
      nodeEntries.set(entry.nodeKind, {
        nodeKind: entry.nodeKind,
        moduleCategory: entry.moduleCategory,
        source: 'built_in',
        description: entry.description,
        operations: [],
        handles: getWorkflowNodeHandles(entry.nodeKind, { adapterRegistry }),
      });
    }

    // Add all registered module-category adapter node kinds
    if (adapterRegistry && typeof adapterRegistry.listNodeKinds === 'function') {
      for (const kind of adapterRegistry.listNodeKinds()) {
        const adapter = adapterRegistry.getByNodeKind(kind);
        if (!adapter) continue;
        const modCat = String(adapter.category || BUILT_IN_NODE_KIND_TO_CATEGORY[kind] || 'techne').toLowerCase();
        const ops = Array.isArray(adapter.operations?.[kind])
          ? adapter.operations[kind]
          : Array.isArray(adapter.operations)
            ? adapter.operations
            : [];
        nodeEntries.set(kind, {
          nodeKind: kind,
          moduleCategory: modCat,
          source: 'module_adapter',
          description: `${modCat.charAt(0).toUpperCase() + modCat.slice(1)} module node (${kind}).`,
          operations: ops,
          handles: getWorkflowNodeHandles(kind, { adapterRegistry }),
        });
      }
    }

    // Ensure brain_context is also present if not registered via adapter
    if (!nodeEntries.has(BRAIN_CONTEXT_NODE_KIND)) {
      nodeEntries.set(BRAIN_CONTEXT_NODE_KIND, {
        nodeKind: BRAIN_CONTEXT_NODE_KIND,
        moduleCategory: 'neura',
        source: 'built_in',
        description: 'Neura Working Brain context & memory node.',
        operations: ['get_context', 'viewport', 'search_memory', 'store_memory'],
        handles: getWorkflowNodeHandles(BRAIN_CONTEXT_NODE_KIND, { adapterRegistry }),
      });
    }

    const matchesFilter = (entry) => {
      if (catFilter && entry.moduleCategory !== catFilter) return false;
      if (!q) return true;
      const hay = `${entry.nodeKind} ${entry.moduleCategory} ${entry.description || ''} ${(entry.operations || []).join(' ')}`.toLowerCase();
      if (hay.includes(q)) return true;
      return tokens.length > 0 && tokens.every((tok) => hay.includes(tok));
    };

    const nodes = Array.from(nodeEntries.values())
      .filter(matchesFilter)
      .sort((a, b) => a.moduleCategory.localeCompare(b.moduleCategory) || a.nodeKind.localeCompare(b.nodeKind));

    let capabilityNodes = [];
    if (includeCapabilities !== false && (!catFilter || catFilter === 'techne')) {
      const discovered = await discoverCapabilities({
        db,
        principal,
        env,
        fetcher,
        category: capabilityCategory || 'all',
        query: q,
        includeModuleNodes: false,
      });
      for (const cap of discovered.capabilities || []) {
        for (const ep of cap.endpoints || []) {
          if (capabilityNodes.length >= maxCapNodes) break;
          capabilityNodes.push({
            nodeKind: 'capability_endpoint',
            moduleCategory: 'techne',
            capabilityCategory: cap.category,
            capabilityId: cap.slug || cap.id,
            endpointId: ep.id,
            name: ep.name || ep.id,
            description: ep.description || '',
            requiredInputs: ep.requiredInputs || [],
            inputKeys: ep.inputKeys || Object.keys(ep.inputSchema?.properties || {}),
            handles: getWorkflowNodeHandles('capability_endpoint', { endpoint: ep, adapterRegistry }),
          });
        }
        if (capabilityNodes.length >= maxCapNodes) break;
      }
    }

    const byCategory = {};
    for (const cat of WORKFLOW_MODULE_CATEGORIES) {
      const catNodes = nodes.filter((n) => n.moduleCategory === cat);
      if (catNodes.length > 0) byCategory[cat] = catNodes.map((n) => n.nodeKind);
    }

    return {
      moduleCategories: WORKFLOW_MODULE_CATEGORIES,
      nodeCount: nodes.length,
      capabilityNodeCount: capabilityNodes.length,
      byCategory,
      nodes,
      ...(includeCapabilities !== false ? { capabilityNodes } : {}),
    };
  }

  const WORKFLOW_SEMANTIC_STOPWORDS = new Set([
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'onto', 'over', 'under',
    'node', 'nodes', 'workflow', 'handle', 'handles', 'input', 'inputs', 'output', 'outputs',
    'any', 'object', 'string', 'number', 'integer', 'boolean', 'array', 'null', 'data',
    'value', 'values', 'result', 'results', 'payload', 'default', 'primary', 'module',
    'category', 'capability', 'endpoint', 'atax', 'stock', 'custom', 'action', 'operation',
    'operations', 'target', 'source', 'step', 'run', 'runs', 'true', 'false', 'pass', 'fail',
    'out', 'in', 'use', 'using', 'via', 'all', 'get', 'set', 'list',
  ]);

  function extractWorkflowNodeSemanticTokens(parts = [], maxTokens = 32) {
    const out = [];
    const seen = new Set();
    const pushToken = (raw) => {
      const slug = normalizeSemanticSlug(raw);
      if (!slug || slug.length < 3 || WORKFLOW_SEMANTIC_STOPWORDS.has(slug) || seen.has(slug)) return;
      seen.add(slug);
      out.push(slug);
    };
    const visit = (item) => {
      if (out.length >= maxTokens || item === null || item === undefined) return;
      if (Array.isArray(item)) {
        for (const v of item) visit(v);
        return;
      }
      if (typeof item !== 'string') return;
      const trimmed = item.trim();
      if (!trimmed) return;
      // Include full normalized identifier when compact (e.g. hydra-drive, brain-context)
      const fullSlug = normalizeSemanticSlug(trimmed);
      if (fullSlug && fullSlug.length <= 40 && !fullSlug.includes('--')) {
        const pieceCount = fullSlug.split('-').filter(Boolean).length;
        if (pieceCount <= 3) pushToken(fullSlug);
      }
      // Split camelCase, snake_case, kebab-case, dots, slashes, and whitespace
      const splitCamel = trimmed.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
      const pieces = splitCamel.split(/[^a-zA-Z0-9]+/).filter(Boolean);
      for (const piece of pieces) {
        if (out.length >= maxTokens) break;
        pushToken(piece);
      }
    };
    visit(parts);
    return out;
  }

  function dotVec64(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
    return Math.max(-1, Math.min(1, sum));
  }

  function normalizeVec64Local(vec) {
    if (!Array.isArray(vec) || vec.length === 0) return null;
    let normSq = 0;
    for (let i = 0; i < vec.length; i += 1) normSq += vec[i] * vec[i];
    if (normSq <= 1e-12) return null;
    const inv = 1 / Math.sqrt(normSq);
    const out = new Array(vec.length);
    for (let i = 0; i < vec.length; i += 1) out[i] = vec[i] * inv;
    return out;
  }

  function resolveWorkingBrainDistortionContext(workingBrainId) {
    if (typeof workingBrainId !== 'string' || !workingBrainId.trim()) return null;
    const wb = getWorkingBrain(workingBrainId.trim());
    if (!wb || !wb.scopeKey) return null;
    const computed = computeScopeFabricAndGhostWires(wb.scopeKey);
    const fabric = computed?.fabric || null;
    const tagVectors64 = isObj(fabric?.tagVectors64) ? fabric.tagVectors64 : {};
    const baseTagVectors64 = isObj(fabric?.baseTagVectors64) ? fabric.baseTagVectors64 : {};
    const tagDeltas64 = isObj(fabric?.tagDeltas64) ? fabric.tagDeltas64 : {};
    const warpPairs = Array.isArray(fabric?.warpPairs) ? fabric.warpPairs : [];

    const baseVecCache = new Map();
    const getBaseVec = (slug) => {
      if (baseVecCache.has(slug)) return baseVecCache.get(slug);
      const v = Array.isArray(baseTagVectors64[slug]) && baseTagVectors64[slug].length === SEMANTIC_FABRIC_DIMS
        ? baseTagVectors64[slug]
        : buildTagVector64(slug);
      baseVecCache.set(slug, v || null);
      return v || null;
    };

    const getDistortedVec = (slug) => {
      const v = tagVectors64[slug];
      if (Array.isArray(v) && v.length === SEMANTIC_FABRIC_DIMS) return v;
      return getBaseVec(slug);
    };

    // Identify all tags with non-zero 64D distortion in this Working Brain
    const distortedTagMagnitudes = new Map();
    for (const [slug, delta] of Object.entries(tagDeltas64)) {
      if (!Array.isArray(delta) || delta.length !== SEMANTIC_FABRIC_DIMS) continue;
      let magSq = 0;
      for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) magSq += delta[d] * delta[d];
      const mag = Math.sqrt(magSq);
      if (mag > 1e-3) distortedTagMagnitudes.set(slug, mag);
    }
    for (const [slug, vec] of Object.entries(tagVectors64)) {
      if (distortedTagMagnitudes.has(slug)) continue;
      if (!Array.isArray(vec) || vec.length !== SEMANTIC_FABRIC_DIMS) continue;
      const base = getBaseVec(slug);
      if (!base) continue;
      let diffSq = 0;
      for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) {
        const diff = vec[d] - base[d];
        diffSq += diff * diff;
      }
      const mag = Math.sqrt(diffSq);
      if (mag > 1e-3) distortedTagMagnitudes.set(slug, mag);
    }

    const warpPairLookup = new Map();
    for (const pair of warpPairs) {
      const a = normalizeSemanticSlug(pair?.tagA || '');
      const b = normalizeSemanticSlug(pair?.tagB || '');
      const strength = Number(pair?.strength);
      if (!a || !b || a === b || !Number.isFinite(strength) || strength <= 0) continue;
      const key = a < b ? `${a}::${b}` : `${b}::${a}`;
      warpPairLookup.set(key, Math.max(warpPairLookup.get(key) || 0, Math.min(1, strength)));
    }

    // Build Working Brain distorted focus centroid from distorted tags
    let brainFocusVec = null;
    if (distortedTagMagnitudes.size > 0) {
      const acc = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
      for (const [slug, mag] of distortedTagMagnitudes.entries()) {
        const v = getDistortedVec(slug);
        if (!v) continue;
        const w = Math.max(0.1, Math.min(2.0, mag));
        for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) acc[d] += v[d] * w;
      }
      brainFocusVec = normalizeVec64Local(acc);
    }

    const distortionApplied = distortedTagMagnitudes.size > 0 || warpPairLookup.size > 0;

    return {
      workingBrainId: wb.id,
      workingBrainName: wb.name || wb.id,
      scopeKey: wb.scopeKey,
      distortionApplied,
      pinnedTagCount: distortedTagMagnitudes.size,
      warpPairCount: warpPairLookup.size,
      composedFromCount: Number.isFinite(Number(fabric?.composedFromCount)) ? Number(fabric.composedFromCount) : (Array.isArray(wb.mountedBrains) ? wb.mountedBrains.length : 0),
      activeMaskCount: Number.isFinite(Number(fabric?.activeMaskCount)) ? Number(fabric.activeMaskCount) : (Array.isArray(wb.masks) ? wb.masks.filter((m) => m?.enabled !== false).length : 0),
      distortedTagMagnitudes,
      warpPairLookup,
      brainFocusVec,
      getBaseVec,
      getDistortedVec,
    };
  }

  function buildCentroidVec64(tokens, vecGetter) {
    if (!Array.isArray(tokens) || tokens.length === 0) return null;
    const acc = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
    let count = 0;
    for (const slug of tokens) {
      const v = vecGetter(slug);
      if (!v) continue;
      for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) acc[d] += v[d];
      count += 1;
    }
    return count > 0 ? normalizeVec64Local(acc) : null;
  }

  function scoreCandidateWithWorkingBrainDistortion({
    brainCtx,
    targetTokens,
    targetBaseVec,
    targetDistVec,
    candidateTokens,
  }) {
    if (!brainCtx || !brainCtx.distortionApplied || !Array.isArray(candidateTokens) || candidateTokens.length === 0) {
      return {
        boost: 0,
        baseSimilarity: 0,
        distortedSimilarity: 0,
        vectorDelta: 0,
        brainContextAffinity: 0,
        warpedTokenMatches: [],
      };
    }

    const candBaseVec = buildCentroidVec64(candidateTokens, brainCtx.getBaseVec);
    const candDistVec = buildCentroidVec64(candidateTokens, brainCtx.getDistortedVec);

    const baseSimilarity = targetBaseVec && candBaseVec ? dotVec64(targetBaseVec, candBaseVec) : 0;
    const distortedSimilarity = targetDistVec && candDistVec ? dotVec64(targetDistVec, candDistVec) : 0;
    const centroidDelta = distortedSimilarity - baseSimilarity;

    // Pairwise distorted token alignment between target tokens and candidate tokens
    let bestPositivePairDelta = 0;
    let worstNegativePairDelta = 0;
    let bestWarpStrength = 0;
    const pairMatches = [];

    for (const t of targetTokens) {
      const tDistorted = brainCtx.distortedTagMagnitudes.has(t);
      for (const c of candidateTokens) {
        const cDistorted = brainCtx.distortedTagMagnitudes.has(c);
        const key = t < c ? `${t}::${c}` : `${c}::${t}`;
        const warpStrength = brainCtx.warpPairLookup.get(key) || 0;
        if (!tDistorted && !cDistorted && warpStrength <= 0) continue;

        const tBase = brainCtx.getBaseVec(t);
        const cBase = brainCtx.getBaseVec(c);
        const tDist = brainCtx.getDistortedVec(t);
        const cDist = brainCtx.getDistortedVec(c);
        if (!tBase || !cBase || !tDist || !cDist) continue;

        const pairBase = dotVec64(tBase, cBase);
        const pairDist = dotVec64(tDist, cDist);
        const pairDelta = pairDist - pairBase;

        if (pairDelta > bestPositivePairDelta) bestPositivePairDelta = pairDelta;
        if (pairDelta < worstNegativePairDelta) worstNegativePairDelta = pairDelta;
        if (warpStrength > bestWarpStrength) bestWarpStrength = warpStrength;

        if (Math.abs(pairDelta) >= 0.025 || warpStrength > 0) {
          pairMatches.push({
            targetToken: t,
            candidateToken: c,
            delta: Math.round(pairDelta * 10000) / 10000,
            distortedSimilarity: Math.round(pairDist * 10000) / 10000,
            ...(warpStrength > 0 ? { warpStrength: Math.round(warpStrength * 10000) / 10000 } : {}),
          });
        }
      }
    }

    pairMatches.sort((a, b) =>
      (Math.abs(b.delta) + (b.warpStrength || 0)) - (Math.abs(a.delta) + (a.warpStrength || 0))
      || a.targetToken.localeCompare(b.targetToken)
    );

    const dominantPairDelta = bestPositivePairDelta > 0 ? bestPositivePairDelta : worstNegativePairDelta;
    const brainContextAffinity = brainCtx.brainFocusVec && candDistVec
      ? Math.max(0, dotVec64(brainCtx.brainFocusVec, candDistVec))
      : 0;

    const rawBoost =
      centroidDelta * 45 +
      dominantPairDelta * 55 +
      bestWarpStrength * 30 +
      (brainContextAffinity > 0.12 ? (brainContextAffinity - 0.12) * 18 : 0);

    const boost = Math.round(Math.max(-45, Math.min(85, rawBoost)) * 100) / 100;

    return {
      boost,
      baseSimilarity: Math.round(baseSimilarity * 10000) / 10000,
      distortedSimilarity: Math.round(distortedSimilarity * 10000) / 10000,
      vectorDelta: Math.round(centroidDelta * 10000) / 10000,
      brainContextAffinity: Math.round(brainContextAffinity * 10000) / 10000,
      warpedTokenMatches: pairMatches.slice(0, 4),
    };
  }

  /**
   * Target a handle of a workflow node and return ranked suggestions of all
   * compatible nodes (both catalog nodes and non-cyclic existing workflow nodes)
   * that can be connected to that handle.
   *
   * Two-stage ranking:
   *  1. Compatibility gate: only nodes compatible with the target handle (and non-cyclic) qualify.
   *  2. Working Brain semantic distortion re-ranking: when an active Working Brain has
   *     64D semantic distortions (local fabric + mounted Long-Term Brains + Semantic Zone Masks),
   *     suggestions are re-ranked using distorted token alignment.
   */
  async function suggestCompatibleNodesForHandle({
    db,
    principal,
    workflowId = null,
    definition = null,
    nodeId = null,
    node = null,
    nodeKind = null,
    operation = null,
    capabilityId = null,
    endpointId = null,
    handle = null,
    direction = null,
    moduleCategory = null,
    query = '',
    includeCapabilities = true,
    workingBrainId = null,
    limit = 25,
    nowMs = Date.now(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const maxSuggestions = Math.max(1, Math.min(Number(limit) || 25, 100));

    let activeDefinition = isObj(definition) ? definition : null;
    if (!activeDefinition && workflowId) {
      const wf = await store.getWorkflow(db, { ownerId: principal.id, workflowId, nowMs });
      if (!wf) {
        const err = new Error(`Workflow "${workflowId}" not found.`);
        err.code = 'NOT_FOUND';
        throw err;
      }
      activeDefinition = wf.definition;
    }

    let targetNode = isObj(node) ? { ...node } : null;
    if (!targetNode && activeDefinition && nodeId) {
      const found = (Array.isArray(activeDefinition.nodes) ? activeDefinition.nodes : []).find((n) => n?.id === nodeId);
      if (!found) {
        const err = new Error(`Node "${nodeId}" not found in workflow.`);
        err.code = 'NODE_NOT_FOUND';
        throw err;
      }
      targetNode = { ...found };
    }
    if (!targetNode && nodeKind) {
      targetNode = {
        id: nodeId || 'target_node',
        kind: nodeKind,
        ...(operation ? { operation } : {}),
        ...(capabilityId ? { capabilityId } : {}),
        ...(endpointId ? { endpointId } : {}),
      };
    }
    if (!targetNode) {
      throw new Error('Provide (workflow_id or definition) + node_id, or node / node_kind to target a workflow node handle.');
    }

    // Resolve endpoint metadata if target node is a capability_endpoint
    let targetEndpoint = null;
    if ((targetNode.kind || 'capability_endpoint') === 'capability_endpoint' && targetNode.capabilityId && targetNode.endpointId) {
      const resolver = await buildEndpointResolver({ db, principal, definition: activeDefinition || { nodes: [targetNode], edges: [] } });
      targetEndpoint = resolver({
        category: targetNode.capabilityCategory || targetNode.category || 'stock',
        capabilityId: targetNode.capabilityId,
        endpointId: targetNode.endpointId,
      });
    }

    const targetHandles = getWorkflowNodeHandles(targetNode, { endpoint: targetEndpoint, adapterRegistry });
    const reqHandleId = typeof handle === 'string' && handle.trim() ? handle.trim() : null;
    const reqDir = typeof direction === 'string' && direction.trim() ? direction.trim().toLowerCase() : null;

    let resolvedHandle = null;
    if (reqHandleId) {
      if (reqDir === 'input') {
        resolvedHandle = targetHandles.inputs.find((h) => h.id === reqHandleId) || { id: reqHandleId, direction: 'input', dataTypes: ['any'], description: `Custom input handle "${reqHandleId}"` };
      } else if (reqDir === 'output') {
        resolvedHandle = targetHandles.outputs.find((h) => h.id === reqHandleId) || { id: reqHandleId, direction: 'output', dataTypes: ['any'], description: `Custom output handle "${reqHandleId}"` };
      } else {
        resolvedHandle = targetHandles.outputs.find((h) => h.id === reqHandleId)
          || targetHandles.inputs.find((h) => h.id === reqHandleId)
          || { id: reqHandleId, direction: 'output', dataTypes: ['any'], description: `Handle "${reqHandleId}"` };
      }
    } else if (reqDir === 'input') {
      resolvedHandle = targetHandles.inputs[0];
    } else {
      resolvedHandle = targetHandles.outputs[0];
    }

    const effectiveDirection = resolvedHandle.direction; // 'output' -> suggest downstream targets; 'input' -> suggest upstream sources
    const brainCtx = resolveWorkingBrainDistortionContext(workingBrainId);
    const targetTokens = extractWorkflowNodeSemanticTokens([
      targetNode.id,
      targetNode.kind,
      resolveNodeModuleCategory(targetNode, adapterRegistry),
      targetNode.operation,
      targetNode.capabilityId,
      targetNode.endpointId,
      targetNode.name,
      targetNode.description,
      targetEndpoint?.name,
      targetEndpoint?.description,
      resolvedHandle.id,
      resolvedHandle.description,
      resolvedHandle.dataTypes,
      activeDefinition?.name,
      activeDefinition?.description,
      activeDefinition?.tags,
      query,
    ]);
    const targetBaseVec = brainCtx?.distortionApplied ? buildCentroidVec64(targetTokens, brainCtx.getBaseVec) : null;
    const targetDistVec = brainCtx?.distortionApplied ? buildCentroidVec64(targetTokens, brainCtx.getDistortedVec) : null;

    const candidateFetchLimit = brainCtx?.distortionApplied ? Math.max(maxSuggestions, 250) : maxSuggestions;
    const available = await listAvailableWorkflowNodes({
      db,
      principal,
      moduleCategory,
      query,
      includeCapabilities,
      limit: candidateFetchLimit,
    });

    const suggestions = [];
    const excluded = [];

    const evaluateCandidate = (candidateNode, candidateHandles, meta, candidateTokenParts = []) => {
      const candidatePool = effectiveDirection === 'output' ? candidateHandles.inputs : candidateHandles.outputs;
      let bestMatch = null;
      let bestHandle = null;
      for (const ch of candidatePool) {
        const compat = effectiveDirection === 'output'
          ? areHandleTypesCompatible(resolvedHandle.dataTypes, ch.dataTypes)
          : areHandleTypesCompatible(ch.dataTypes, resolvedHandle.dataTypes);
        if (compat.compatible && (!bestMatch || compat.score > bestMatch.score)) {
          bestMatch = compat;
          bestHandle = ch;
        }
      }
      if (!bestMatch || !bestHandle) return;

      const portCheck = effectiveDirection === 'output'
        ? validateWorkflowPortCompatibility(targetNode, candidateNode)
        : validateWorkflowPortCompatibility(candidateNode, targetNode);

      if (!portCheck.compatible) {
        excluded.push({
          ...meta,
          reason: portCheck.warning || 'Incompatible workflow port types.',
        });
        return;
      }

      const edgeTemplate = effectiveDirection === 'output'
        ? {
            source: targetNode.id || '<source_node_id>',
            sourceHandle: resolvedHandle.id,
            target: meta.existingNodeId || `<new_${candidateNode.kind}_id>`,
            targetHandle: bestHandle.id,
          }
        : {
            source: meta.existingNodeId || `<new_${candidateNode.kind}_id>`,
            sourceHandle: bestHandle.id,
            target: targetNode.id || '<target_node_id>',
            targetHandle: resolvedHandle.id,
          };

      const compatibilityScore = bestMatch.score;
      const semanticDistortion = brainCtx?.distortionApplied
        ? scoreCandidateWithWorkingBrainDistortion({
            brainCtx,
            targetTokens,
            targetBaseVec,
            targetDistVec,
            candidateTokens: extractWorkflowNodeSemanticTokens(candidateTokenParts),
          })
        : null;
      const finalScore = semanticDistortion
        ? Math.round((compatibilityScore + semanticDistortion.boost) * 100) / 100
        : compatibilityScore;

      suggestions.push({
        ...meta,
        connectsAs: effectiveDirection === 'output' ? 'target' : 'source',
        recommendedHandle: bestHandle.id,
        compatibility: bestMatch.strength,
        compatibilityScore,
        score: finalScore,
        ...(semanticDistortion ? { semanticDistortion } : {}),
        matchedTypes: bestMatch.matchedTypes,
        edgeTemplate,
      });
    };

    for (const item of available.nodes) {
      evaluateCandidate(
        { id: item.nodeKind, kind: item.nodeKind },
        item.handles,
        {
          nodeKind: item.nodeKind,
          moduleCategory: item.moduleCategory,
          description: item.description,
          operations: item.operations,
        },
        [item.nodeKind, item.moduleCategory, item.description, item.operations]
      );
    }

    for (const capItem of available.capabilityNodes || []) {
      evaluateCandidate(
        {
          id: capItem.endpointId,
          kind: 'capability_endpoint',
          capabilityCategory: capItem.capabilityCategory,
          capabilityId: capItem.capabilityId,
          endpointId: capItem.endpointId,
        },
        capItem.handles,
        {
          nodeKind: 'capability_endpoint',
          moduleCategory: 'techne',
          capabilityCategory: capItem.capabilityCategory,
          capabilityId: capItem.capabilityId,
          endpointId: capItem.endpointId,
          name: capItem.name,
          description: capItem.description,
        },
        [capItem.capabilityCategory, capItem.capabilityId, capItem.endpointId, capItem.name, capItem.description, capItem.inputKeys]
      );
    }

    suggestions.sort((a, b) =>
      b.score - a.score
      || b.compatibilityScore - a.compatibilityScore
      || String(a.endpointId || a.nodeKind).localeCompare(String(b.endpointId || b.nodeKind))
    );

    // Also identify compatible existing nodes in the active workflow that wouldn't create a cycle
    const existingWorkflowNodes = [];
    if (activeDefinition && Array.isArray(activeDefinition.nodes) && targetNode.id) {
      const defEdges = Array.isArray(activeDefinition.edges) ? activeDefinition.edges : [];
      const reaches = (startId, goalId) => {
        const visited = new Set();
        const queue = [startId];
        while (queue.length > 0) {
          const cur = queue.shift();
          if (cur === goalId) return true;
          if (visited.has(cur)) continue;
          visited.add(cur);
          for (const e of defEdges) {
            if (e?.source === cur && e?.target && !visited.has(e.target)) {
              queue.push(e.target);
            }
          }
        }
        return false;
      };

      for (const existing of activeDefinition.nodes) {
        if (!existing?.id || existing.id === targetNode.id) continue;
        // Skip if connecting would create a cycle
        if (effectiveDirection === 'output' && reaches(existing.id, targetNode.id)) continue;
        if (effectiveDirection === 'input' && reaches(targetNode.id, existing.id)) continue;

        const existingHandles = getWorkflowNodeHandles(existing, { adapterRegistry });
        const pool = effectiveDirection === 'output' ? existingHandles.inputs : existingHandles.outputs;
        let best = null;
        let bestH = null;
        for (const h of pool) {
          const c = effectiveDirection === 'output'
            ? areHandleTypesCompatible(resolvedHandle.dataTypes, h.dataTypes)
            : areHandleTypesCompatible(h.dataTypes, resolvedHandle.dataTypes);
          if (c.compatible && (!best || c.score > best.score)) {
            best = c;
            bestH = h;
          }
        }
        if (!best || !bestH) continue;
        const portCheck = effectiveDirection === 'output'
          ? validateWorkflowPortCompatibility(targetNode, existing)
          : validateWorkflowPortCompatibility(existing, targetNode);
        if (!portCheck.compatible) continue;

        const existingCategory = resolveNodeModuleCategory(existing, adapterRegistry);
        const compatibilityScore = best.score;
        const semanticDistortion = brainCtx?.distortionApplied
          ? scoreCandidateWithWorkingBrainDistortion({
              brainCtx,
              targetTokens,
              targetBaseVec,
              targetDistVec,
              candidateTokens: extractWorkflowNodeSemanticTokens([
                existing.id,
                existing.kind,
                existingCategory,
                existing.operation,
                existing.capabilityId,
                existing.endpointId,
                existing.name,
                existing.description,
              ]),
            })
          : null;
        const finalScore = semanticDistortion
          ? Math.round((compatibilityScore + semanticDistortion.boost) * 100) / 100
          : compatibilityScore;

        existingWorkflowNodes.push({
          nodeId: existing.id,
          nodeKind: existing.kind || 'capability_endpoint',
          moduleCategory: existingCategory,
          recommendedHandle: bestH.id,
          compatibility: best.strength,
          compatibilityScore,
          score: finalScore,
          ...(semanticDistortion ? { semanticDistortion } : {}),
          matchedTypes: best.matchedTypes,
          edgeTemplate: effectiveDirection === 'output'
            ? { source: targetNode.id, sourceHandle: resolvedHandle.id, target: existing.id, targetHandle: bestH.id }
            : { source: existing.id, sourceHandle: bestH.id, target: targetNode.id, targetHandle: resolvedHandle.id },
        });
      }
      existingWorkflowNodes.sort((a, b) =>
        b.score - a.score
        || b.compatibilityScore - a.compatibilityScore
        || a.nodeId.localeCompare(b.nodeId)
      );
    }

    const slicedSuggestions = suggestions.slice(0, maxSuggestions);
    return {
      target: {
        ...(workflowId ? { workflowId } : {}),
        nodeId: targetNode.id || null,
        nodeKind: targetNode.kind || 'capability_endpoint',
        moduleCategory: resolveNodeModuleCategory(targetNode, adapterRegistry),
        handle: resolvedHandle,
        availableHandles: targetHandles,
      },
      workingBrainRanking: brainCtx
        ? {
            active: true,
            workingBrainId: brainCtx.workingBrainId,
            workingBrainName: brainCtx.workingBrainName,
            distortionApplied: brainCtx.distortionApplied,
            pinnedTagCount: brainCtx.pinnedTagCount,
            warpPairCount: brainCtx.warpPairCount,
            composedFromCount: brainCtx.composedFromCount,
            activeMaskCount: brainCtx.activeMaskCount,
            targetTokens,
          }
        : {
            active: false,
            workingBrainId: null,
            workingBrainName: null,
            distortionApplied: false,
            pinnedTagCount: 0,
            warpPairCount: 0,
            composedFromCount: 0,
            activeMaskCount: 0,
            targetTokens,
          },
      suggestionCount: slicedSuggestions.length,
      suggestions: slicedSuggestions,
      ...(existingWorkflowNodes.length > 0 ? { existingWorkflowNodes } : {}),
      ...(excluded.length > 0 ? { excluded } : {}),
    };
  }

  /**
   * Fetch history of all ran workflows within a bounded time window.
   * Defaults to the previous 5 minutes; maximum allowed duration is 30 days.
   */
  async function listWorkflowRunHistory({
    db,
    principal,
    duration = null,
    durationMinutes = null,
    durationHours = null,
    durationDays = null,
    durationSeconds = null,
    workflowId = null,
    status = null,
    limit = 50,
    nowMs = Date.now(),
  }) {
    if (!principal?.id) throw new Error('Authenticated principal is required.');
    const parsedWindow = parseWorkflowHistoryDuration({
      duration,
      durationMinutes,
      durationHours,
      durationDays,
      durationSeconds,
    });
    const sinceMs = nowMs - parsedWindow.durationMs;
    const runs = await store.listRecentRuns(db, {
      ownerId: principal.id,
      sinceMs,
      untilMs: nowMs,
      workflowId: workflowId || null,
      status: status || null,
      limit: Math.max(1, Math.min(Number(limit) || 50, 200)),
    });
    return {
      window: {
        duration: parsedWindow.duration,
        durationMs: parsedWindow.durationMs,
        sinceIso: new Date(sinceMs).toISOString(),
        untilIso: new Date(nowMs).toISOString(),
        defaultApplied: parsedWindow.defaultApplied,
        maxDurationDays: parsedWindow.maxDurationDays,
      },
      count: runs.length,
      runs,
    };
  }

  return {
    store,
    adapterRegistry,
    getModuleNodeCatalog,
    discoverCapabilities,
    composeWorkflow,
    validateWorkflow,
    admitWorkflowRun,
    reconcileWorkflowDispatchReceipt,
    executeWorkflow,
    inspectWorkflow,
    editWorkflow,
    rerunWorkflow,
    getCheckpoint,
    searchReusableWorkflows,
    deprecateWorkflow,
    listWorkflowHistory,
    debugWorkflowRun,
    listAvailableWorkflowNodes,
    suggestCompatibleNodesForHandle,
    listWorkflowRunHistory,
    saveWorkflow,
    instantiateGoalWorkflowNode,
    saveGoalWorkflowInstanceBack,
    cleanupExpiredWorkflows,
    resumeWorkflowRun,
    cancelWorkflowRun,
    reconcileStaleRuns,
  };
}

export const createWorkflowService = createCapabilityWorkflowService;
