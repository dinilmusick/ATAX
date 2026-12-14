/**
 * Public MCP bridge to already-running, externally-created ATAX agent sessions.
 *
 * ATAX persists identity/routing/context but MUST NOT create, spawn, or schedule agents.
 * Runtime adapters are injected by the host and are deliberately not implemented here.
 */
import {
  ATAX_AGENT_BRIDGE_MESSAGE_SCHEMA,
  WORKING_BRAIN_AGENT_ROUTE_SCHEMA,
  normalizeAgentBridgeMessage,
  normalizeWorkingBrainAgentRouteInput,
  validateWorkingBrainAgentRouteResult,
} from '../../shared/working-brain-agent-contract.mjs';

const emptySchema = { type: 'object', properties: {}, additionalProperties: false };

function adapterFrom(ctx, key) {
  const adapter = ctx?.env?.[key];
  if (!adapter || typeof adapter !== 'object') {
    throw new Error(`ATAX agent bridge adapter is not configured (${key}).`);
  }
  return adapter;
}

export const agentBridgeTools = [
  {
    name: 'atax_agent_sessions_list',
    description: 'List externally-created ATAX agent sessions that are currently registered and reachable. This does not spawn or schedule agents.',
    scope: 'atax:read',
    inputSchema: emptySchema,
    invoke: async (_args = {}, _db = null, _principal = null, ctx = {}) => {
      const adapter = adapterFrom(ctx, '__ataxAgentBridge');
      if (typeof adapter.listAgents !== 'function') throw new Error('Agent bridge does not implement listAgents.');
      const agents = await adapter.listAgents({ principal: ctx?.principal ?? null });
      return { agents: Array.isArray(agents) ? agents : [], count: Array.isArray(agents) ? agents.length : 0 };
    },
  },
  {
    name: 'atax_agent_message',
    description: 'Send a message to an already-running, externally-created ATAX agent session and return its response or accepted message receipt. Does not create or schedule an agent.',
    scope: 'atax:write',
    inputSchema: ATAX_AGENT_BRIDGE_MESSAGE_SCHEMA,
    invoke: async (args = {}, _db = null, _principal = null, ctx = {}) => {
      const input = normalizeAgentBridgeMessage(args);
      const adapter = adapterFrom(ctx, '__ataxAgentBridge');
      if (typeof adapter.sendMessage !== 'function') throw new Error('Agent bridge does not implement sendMessage.');
      return adapter.sendMessage(input, { principal: ctx?.principal ?? null, sessionId: ctx?.sessionId || ctx?.clientSessionId || null });
    },
  },
  {
    name: 'atax_working_brain_route_agent',
    description: 'Ask a registered ATAX agent to recommend or propose creation of the best Working Brain for a request. This is request-scoped and must not change the global active Working Brain.',
    scope: 'atax:write',
    inputSchema: WORKING_BRAIN_AGENT_ROUTE_SCHEMA,
    invoke: async (args = {}, _db = null, _principal = null, ctx = {}) => {
      const input = normalizeWorkingBrainAgentRouteInput(args);
      const adapter = adapterFrom(ctx, '__workingBrainAgentRouter');
      if (typeof adapter.route !== 'function') throw new Error('Working Brain agent router does not implement route.');
      const result = await adapter.route(input, { principal: ctx?.principal ?? null, sessionId: ctx?.sessionId || ctx?.clientSessionId || null });
      return validateWorkingBrainAgentRouteResult(result);
    },
  },
];
