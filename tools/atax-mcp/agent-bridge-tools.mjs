/**
 * Public MCP bridge to already-running, externally-created ATAX agent sessions.
 * ATAX MUST NOT create, spawn, or schedule agents. Every message is scoped to
 * the Working Brain explicitly selected by the requesting MCP client.
 */
import { ATAX_AGENT_BRIDGE_MESSAGE_SCHEMA, normalizeAgentBridgeMessage } from '../../shared/working-brain-agent-contract.mjs';

const emptySchema = { type: 'object', properties: {}, additionalProperties: false };

function adapterFrom(ctx, key) {
  const adapter = ctx?.env?.[key];
  if (!adapter || typeof adapter !== 'object') throw new Error('ATAX agent bridge adapter is not configured (' + key + ').');
  return adapter;
}

export const agentBridgeTools = [
  {
    name: 'atax_agent_sessions_list',
    description: 'List registered, reachable agent sessions created externally. Does not spawn or schedule agents.',
    scope: 'atax:read',
    inputSchema: emptySchema,
    invoke: async (_args = {}, _db = null, principal = null, ctx = {}) => {
      const adapter = adapterFrom(ctx, '__ataxAgentBridge');
      if (typeof adapter.listAgents !== 'function') throw new Error('Agent bridge does not implement listAgents.');
      const agents = await adapter.listAgents({ principal, sessionId: ctx?.sessionId || ctx?.clientSessionId || null });
      return { agents: Array.isArray(agents) ? agents : [], count: Array.isArray(agents) ? agents.length : 0 };
    },
  },
  {
    name: 'atax_agent_message',
    description: 'Message an already-running external agent. workingBrainId is mandatory and must come from the MCP client explicit Working Brain selection.',
    scope: 'atax:write',
    inputSchema: ATAX_AGENT_BRIDGE_MESSAGE_SCHEMA,
    invoke: async (args = {}, _db = null, principal = null, ctx = {}) => {
      const input = normalizeAgentBridgeMessage(args);
      const adapter = adapterFrom(ctx, '__ataxAgentBridge');
      if (typeof adapter.sendMessage !== 'function') throw new Error('Agent bridge does not implement sendMessage.');
      return adapter.sendMessage(input, { principal, sessionId: ctx?.sessionId || ctx?.clientSessionId || null });
    },
  },
];
