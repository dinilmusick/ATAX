/**
 * Default ATAX 3.0 Techne Module Adapter Registry.
 *
 * Registers every real ATAX module category into the canonical Techne runtime so
 * production execution reaches all module adapters through `atax_workflow`:
 *   - Neura: neura_brain_context, neura_model_rank, neura_llm_inference, neura_intelligence
 *   - Agora: agora_message, agora_approval
 *   - Techne & Work Continuity: work_socket, techne_core, techne_deployment
 *   - Plus catalog metadata for built-in Hydra (hydra_drive, storage_volume),
 *     Ferna (ferna_furnace), and Terra (terra_burrow) nodes executed natively
 *     by capability-workflow-service.mjs.
 */

import {
  WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
  createWorkflowNodeAdapterRegistry,
} from '../../shared/techne-workflow-contract.mjs';
import {
  NEURA_WORKFLOW_NODE_KINDS,
  NEURA_NODE_CATALOG,
} from '../../shared/neura/contract.mjs';
import {
  createNeuraWorkflowNodeRegistry,
} from './neura-workflow-adapters.mjs';
import {
  createAgoraWorkflowAdapter,
  listAgoraNodeDescriptors,
} from './elements/agora-workflow-adapter.mjs';

const ENVELOPE_KEYS = new Set([
  'nodeKind',
  'moduleCategory',
  'operation',
  'tool',
  'result',
  'ok',
  'status',
  'provenance',
  'metadata',
  'receipt',
  '_guidance',
  '_cortex',
  'context_ref',
  'working_brain',
  'working_brain_guidance',
]);

/**
 * Strip adapter envelope fields when control-flow edges forward upstream output
 * into a downstream node whose underlying tool uses strict additionalProperties: false.
 */
export function sanitizeForwardedToolArgs(node, nodeInput) {
  const explicit = node?.input && typeof node.input === 'object' && !Array.isArray(node.input) ? node.input : {};
  if (!nodeInput || typeof nodeInput !== 'object' || Array.isArray(nodeInput)) {
    return { ...explicit };
  }
  const merged = {};
  for (const [k, v] of Object.entries(nodeInput)) {
    if (Object.prototype.hasOwnProperty.call(explicit, k)) {
      merged[k] = explicit[k];
    } else if (!ENVELOPE_KEYS.has(k)) {
      merged[k] = v;
    }
  }
  for (const [k, v] of Object.entries(explicit)) {
    merged[k] = v;
  }
  return merged;
}

const WORK_SOCKET_OP_MAP = Object.freeze({
  discover: 'atax_work_socket_discover',
  enter: 'atax_claim_socket',
  claim: 'atax_claim_socket',
  commit: 'atax_commit_socket',
  heartbeat: 'atax_work_socket_heartbeat',
  journal_append: 'atax_work_socket_agent_journal_append',
  journal_get: 'atax_work_socket_agent_journal_get',
  budget_checkpoint: 'atax_work_socket_agent_budget_checkpoint',
  delegation_inspect: 'atax_work_socket_delegation_inspect',
  delegation_budget_check: 'atax_work_socket_delegation_budget_check',
  delegation_checkpoint: 'atax_work_socket_delegation_checkpoint',
  delegation_handoff: 'atax_work_socket_delegation_handoff',
  delegation_continuation: 'atax_work_socket_delegation_continuation',
  former_lease_handoff: 'atax_work_socket_former_lease_handoff',
  request: 'atax_request',
  request_commit: 'atax_request_commit',
});

const TECHNE_CORE_OP_MAP = Object.freeze({
  intro_documentation: 'atax_intro_documentation',
  client_system_prompt_get: 'atax_client_system_prompt_get',
  skills_search: 'atax_skills_search',
  skill_get: 'atax_skill_get',
  skill_import_github: 'atax_skill_import_github',
});

const AGORA_APPROVAL_OP_MAP = Object.freeze({
  create: 'atax_agora_approval_create',
  get: 'atax_agora_approval_get',
  list: 'atax_agora_approvals_list',
  respond: 'atax_agora_approval_respond',
});

const TECHNE_DEPLOYMENT_OPS = Object.freeze([
  'deployments_list',
  'health',
]);

function unwrapToolResponse(res) {
  if (!res || typeof res !== 'object') return res;
  if (res.isError) {
    const msg = res.content?.[0]?.text || res.structuredContent?.error?.message || 'Underlying module tool execution failed.';
    const err = new Error(msg);
    err.code = res.structuredContent?.error?.code || 'MODULE_TOOL_ERROR';
    throw err;
  }
  if (res.structuredContent && Object.prototype.hasOwnProperty.call(res.structuredContent, 'result')) {
    return res.structuredContent.result;
  }
  return res;
}

/**
 * Build the default production Techne module adapter registry.
 * Wires Neura, Agora, Techne & Work Continuity adapters, plus catalog metadata
 * for built-in Hydra, Ferna, and Terra node kinds.
 */
export function createDefaultModuleAdapterRegistry({
  invokeTool = null,
  neuraDeps = {},
  agoraOptions = {},
  canUseScope = null,
} = {}) {
  const neuraRegistry = createNeuraWorkflowNodeRegistry(neuraDeps);
  const agoraAdapter = createAgoraWorkflowAdapter({
    ...(agoraOptions || {}),
    ...(typeof canUseScope === 'function' ? { canUseScope } : {}),
  });

  const neuraOperations = {};
  for (const kind of NEURA_WORKFLOW_NODE_KINDS) {
    const catalogForKind = NEURA_NODE_CATALOG.find((entry) => entry.kind === kind);
    neuraOperations[kind] = catalogForKind ? [...(catalogForKind.operations || [])] : [];
  }

  const agoraDescriptors = listAgoraNodeDescriptors();
  const agoraMessageOps = agoraDescriptors.map((d) => d.operation);

  const adapters = [
    // 1. Neura: Brain lifecycle/context, Intelligence Specs, Model ranking, LLM inference, Composed Intelligence
    {
      contractVersion: WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
      category: 'neura',
      nodeKinds: [...NEURA_WORKFLOW_NODE_KINDS],
      operations: neuraOperations,
      validateNode: (node, ctx) => neuraRegistry.validateNode(node, ctx),
      executeNode: async ({ node, nodeInput, principal, db, env, fetcher, context, signal }) => {
        const effectiveNode = {
          ...node,
          input: nodeInput && typeof nodeInput === 'object' ? nodeInput : (node.input || {}),
        };
        return neuraRegistry.executeNode(effectiveNode, {
          principal,
          db,
          env,
          fetcher,
          context,
          signal,
          input: nodeInput && typeof nodeInput === 'object' ? nodeInput : (node.input || {}),
          upstreamInput: nodeInput,
        });
      },
    },

    // 2. Agora: Messaging, Threads/Channels, Mentions, Collaboration, Approvals/Polls
    {
      contractVersion: WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
      category: 'agora',
      nodeKinds: ['agora_message', 'agora_approval'],
      operations: {
        agora_message: agoraMessageOps,
        agora_approval: Object.keys(AGORA_APPROVAL_OP_MAP),
      },
      validateNode: (node) => {
        const errors = [];
        const kind = node?.kind;
        const op = typeof node?.operation === 'string' ? node.operation.trim() : '';
        if (kind === 'agora_message') {
          if (!op) {
            errors.push(`Node "${node?.id || 'unknown'}" (agora_message) requires an operation.`);
          } else if (!agoraMessageOps.includes(op)) {
            errors.push(`Node "${node?.id || 'unknown'}" (agora_message) has unsupported operation "${op}". Supported: ${agoraMessageOps.join(', ')}.`);
          }
        } else if (kind === 'agora_approval') {
          if (!op || !AGORA_APPROVAL_OP_MAP[op]) {
            errors.push(`Node "${node?.id || 'unknown'}" (agora_approval) has unsupported operation "${op}". Supported: ${Object.keys(AGORA_APPROVAL_OP_MAP).join(', ')}.`);
          }
        }
        return { valid: errors.length === 0, errors, warnings: [] };
      },
      executeNode: async ({ node, nodeInput, principal, db, env, fetcher, context, signal, invokeTool: ctxInvoke }) => {
        if (node.kind === 'agora_message') {
          return agoraAdapter.executeNode({
            node,
            upstreamInput: nodeInput,
            runtimeParams: node.input || {},
            confirmed: Boolean(context?.confirmed || node.confirmed || node.input?.confirmed),
            principal,
            db,
            env,
            fetcher,
            signal,
          });
        }
        const toolName = AGORA_APPROVAL_OP_MAP[node.operation];
        const callTool = ctxInvoke || invokeTool;
        if (typeof callTool !== 'function') {
          throw new Error(`No tool invoker configured for agora_approval operation "${node.operation}".`);
        }
        const args = sanitizeForwardedToolArgs(node, nodeInput);
        const res = await callTool(toolName, args, principal, env, fetcher, {
          skipEnvelope: true,
          sessionId: context?.sessionId || null,
          clientSessionId: context?.clientSessionId || null,
          executionCtx: context?.executionCtx || null,
        });
        return {
          nodeKind: 'agora_approval',
          moduleCategory: 'agora',
          operation: node.operation,
          tool: toolName,
          result: unwrapToolResponse(res),
        };
      },
    },

    // 3. Techne & Work Continuity: work_socket, techne_core, techne_deployment
    {
      contractVersion: WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
      category: 'techne',
      nodeKinds: ['work_socket', 'techne_core', 'techne_deployment'],
      operations: {
        work_socket: Object.keys(WORK_SOCKET_OP_MAP),
        techne_core: Object.keys(TECHNE_CORE_OP_MAP),
        techne_deployment: [...TECHNE_DEPLOYMENT_OPS],
      },
      validateNode: (node) => {
        const errors = [];
        const kind = node?.kind;
        const op = typeof node?.operation === 'string' ? node.operation.trim() : '';
        if (kind === 'work_socket' && !WORK_SOCKET_OP_MAP[op]) {
          errors.push(`Node "${node?.id || 'unknown'}" (work_socket) has unsupported operation "${op}". Supported: ${Object.keys(WORK_SOCKET_OP_MAP).join(', ')}.`);
        } else if (kind === 'techne_core' && !TECHNE_CORE_OP_MAP[op]) {
          errors.push(`Node "${node?.id || 'unknown'}" (techne_core) has unsupported operation "${op}". Supported: ${Object.keys(TECHNE_CORE_OP_MAP).join(', ')}.`);
        } else if (kind === 'techne_deployment' && !TECHNE_DEPLOYMENT_OPS.includes(op)) {
          errors.push(`Node "${node?.id || 'unknown'}" (techne_deployment) has unsupported operation "${op}". Supported: ${TECHNE_DEPLOYMENT_OPS.join(', ')}.`);
        }
        return { valid: errors.length === 0, errors, warnings: [] };
      },
      executeNode: async ({ node, nodeInput, principal, db, env, fetcher, context, invokeTool: ctxInvoke }) => {
        const callTool = ctxInvoke || invokeTool;
        if (node.kind === 'techne_deployment') {
          if (node.operation === 'health') {
            return {
              nodeKind: 'techne_deployment',
              moduleCategory: 'techne',
              operation: 'health',
              status: 'ok',
              runtime: 'atax-3.0-single-mcp',
              checkedAt: new Date().toISOString(),
            };
          }
          // deployments_list
          let rows = [];
          if (db && typeof db.request === 'function') {
            try {
              const fetched = await db.request('atax_workers?select=*&limit=50');
              if (Array.isArray(fetched)) rows = fetched;
            } catch {
              rows = [];
            }
          }
          return {
            nodeKind: 'techne_deployment',
            moduleCategory: 'techne',
            operation: 'deployments_list',
            deployments: rows,
            count: rows.length,
          };
        }

        const opMap = node.kind === 'work_socket' ? WORK_SOCKET_OP_MAP : TECHNE_CORE_OP_MAP;
        const toolName = opMap[node.operation];
        if (!toolName) {
          throw new Error(`Unsupported ${node.kind} operation "${node.operation}".`);
        }
        if (typeof callTool !== 'function') {
          throw new Error(`No tool invoker configured for ${node.kind} operation "${node.operation}".`);
        }
        const args = sanitizeForwardedToolArgs(node, nodeInput);
        const res = await callTool(toolName, args, principal, env, fetcher, {
          skipEnvelope: true,
          sessionId: context?.sessionId || null,
          clientSessionId: context?.clientSessionId || null,
          executionCtx: context?.executionCtx || null,
        });
        return {
          nodeKind: node.kind,
          moduleCategory: 'techne',
          operation: node.operation,
          tool: toolName,
          result: unwrapToolResponse(res),
        };
      },
    },

    // 4. Built-in Hydra, Ferna, Terra catalog registrations (executed natively in capability-workflow-service.mjs)
    {
      contractVersion: WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
      category: 'hydra',
      nodeKinds: ['hydra_drive', 'storage_volume'],
      operations: {
        hydra_drive: ['write', 'read', 'list', 'search', 'delete', 'restore', 'redistribute', 'sync', 'backup'],
        storage_volume: ['read', 'write', 'list', 'delete', 'sync'],
      },
    },
    {
      contractVersion: WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
      category: 'ferna',
      nodeKinds: ['ferna_furnace'],
      operations: {
        ferna_furnace: ['upsert', 'attach_repo', 'build', 'exec', 'activity', 'verify', 'delete'],
      },
    },
    {
      contractVersion: WORKFLOW_MODULE_ADAPTER_CONTRACT_VERSION,
      category: 'terra',
      nodeKinds: ['terra_burrow'],
      operations: {
        terra_burrow: ['upsert', 'deploy', 'health', 'restart', 'pause', 'resume', 'exec', 'link_capability', 'delete'],
      },
    },
  ];

  return createWorkflowNodeAdapterRegistry(adapters);
}
