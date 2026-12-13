/**
 * @deprecated Historical internal-agent handoff implementation. These tools are intentionally
 * not registered in the public MCP surface; ATAX never spawns or schedules agents.
 * Retain temporarily for migration/tests only, then remove after legacy references and
 * persisted trigger dependencies have been audited.
 *
 * @fileoverview MCP tool definitions for inspecting runnable ATAX models and
 * handing WorkSockets (`vision`, `goal`, `task`, `system`, `subsystem`) over to
 * ATAX-managed background agents with periodic subtree continuation.
 *
 * Prefix Routing (`shared/atax-module-registry.mjs`):
 * - `atax_intelligence_models_available` -> `atax_module_intelligence`
 * - `atax_work_socket_agent_handoff`     -> `atax_module_worksockets`
 * - `atax_work_socket_agent_status`      -> `atax_module_worksockets`
 * - `atax_work_socket_periodic_attend`   -> `atax_module_worksockets`
 */

import {
  AGENT_HANDOFF_INPUT_SCHEMA,
  AGENT_STATUS_INPUT_SCHEMA,
  AVAILABLE_MODELS_INPUT_SCHEMA,
  PERIODIC_ATTEND_INPUT_SCHEMA,
} from '../../shared/agent-socket-handoff-contract.mjs';
import {
  attendPeriodicWorkSockets,
  getWorkSocketAgentStatus,
  handoffWorkSocketToAgent,
  listAvailableModelsForSocket,
} from './agent-handoff-service.mjs';

/**
 * Extract normalized env, ledger db, principal, fetcher, and optional
 * Cloudflare ExecutionContext from worker/MCP call conventions.
 * @param {Record<string, unknown>} [envOrContext]
 * @param {{ waitUntil?: Function } | null} [executionCtx]
 */
function buildServiceContext(envOrContext = {}, executionCtx = undefined) {
  const source = envOrContext && typeof envOrContext === 'object' ? envOrContext : {};
  const env = source.env && typeof source.env === 'object' ? source.env : source;
  const ctx =
    executionCtx ||
    (source.executionCtx && typeof source.executionCtx === 'object' ? source.executionCtx : null) ||
    (env.__executionCtx && typeof env.__executionCtx === 'object' ? env.__executionCtx : null);
  return {
    env,
    db: source.db ?? null,
    principal: source.principal ?? null,
    fetcher: source.fetcher,
    executionCtx: ctx,
  };
}

export const ataxIntelligenceModelsAvailableTool = {
  name: 'atax_intelligence_models_available',
  description:
    'List runnable ATAX (providerId, modelId, accountAlias) candidates filtered by configured provider accounts, live remaining quota, confidence, capabilities, and optional target WorkSocket intelligence fit.',
  scope: 'atax:read',
  inputSchema: AVAILABLE_MODELS_INPUT_SCHEMA,
  invoke: async (args = {}, db = null, principal = null, ctx = {}) =>
    listAvailableModelsForSocket(args, buildServiceContext({ ...ctx, db, principal }, ctx?.executionCtx)),
  handler: async (args = {}, envOrContext = {}, executionCtx = undefined) =>
    listAvailableModelsForSocket(args, buildServiceContext(envOrContext, executionCtx)),
};

export const ataxWorkSocketAgentHandoffTool = {
  name: 'atax_work_socket_agent_handoff',
  description:
    'Hand off an existing or inline WorkSocket (vision, goal, task, system, subsystem) to an ATAX internal agent so execution/decomposition starts immediately in the background (ctx.waitUntil) and child work continues periodically.',
  scope: 'atax:write',
  inputSchema: AGENT_HANDOFF_INPUT_SCHEMA,
  invoke: async (args = {}, db = null, principal = null, ctx = {}) =>
    handoffWorkSocketToAgent(args, buildServiceContext({ ...ctx, db, principal }, ctx?.executionCtx)),
  handler: async (args = {}, envOrContext = {}, executionCtx = undefined) =>
    handoffWorkSocketToAgent(args, buildServiceContext(envOrContext, executionCtx)),
};

export const ataxWorkSocketAgentStatusTool = {
  name: 'atax_work_socket_agent_status',
  description:
    'Inspect progress of a delegated WorkSocket handoff, attached ATAX agent, queued periodic triggers, verification state, and child WorkSockets.',
  scope: 'atax:read',
  inputSchema: AGENT_STATUS_INPUT_SCHEMA,
  invoke: async (args = {}, db = null, principal = null, ctx = {}) =>
    getWorkSocketAgentStatus(args, buildServiceContext({ ...ctx, db, principal }, ctx?.executionCtx)),
  handler: async (args = {}, envOrContext = {}, executionCtx = undefined) =>
    getWorkSocketAgentStatus(args, buildServiceContext(envOrContext, executionCtx)),
};

export const ataxWorkSocketPeriodicAttendTool = {
  name: 'atax_work_socket_periodic_attend',
  description:
    'Trigger or preview bounded ATAX periodic agent attendance across a root WorkSocket subtree or targeted socket so decomposed child goals and tasks keep progressing.',
  scope: 'atax:write',
  inputSchema: PERIODIC_ATTEND_INPUT_SCHEMA,
  invoke: async (args = {}, db = null, principal = null, ctx = {}) =>
    attendPeriodicWorkSockets(args, buildServiceContext({ ...ctx, db, principal }, ctx?.executionCtx)),
  handler: async (args = {}, envOrContext = {}, executionCtx = undefined) =>
    attendPeriodicWorkSockets(args, buildServiceContext(envOrContext, executionCtx)),
};

export const intelligenceHandoffTools = [
  ataxIntelligenceModelsAvailableTool,
];

export const workSocketHandoffTools = [
  ataxWorkSocketAgentHandoffTool,
  ataxWorkSocketAgentStatusTool,
  ataxWorkSocketPeriodicAttendTool,
];

export const agentHandoffTools = [
  ...intelligenceHandoffTools,
  ...workSocketHandoffTools,
];
