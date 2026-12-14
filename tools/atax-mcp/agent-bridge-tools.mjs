import { randomUUID } from 'node:crypto';
import { normalizeAgentBridgeMessage } from '../../shared/working-brain-agent-contract.mjs';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import { createRemoteControlStore } from './remote-control-store.mjs';
import {
  WorkingBrainScopeError,
  WORKING_BRAIN_SELECTION_REQUIRED,
  WORKING_BRAIN_SELECTION_PROTOCOL,
  resolveExplicitWorkingBrain,
} from './working-brain-scope.mjs';
import { listWorkingBrains, getWorkingBrain } from './visual-store.mjs';

const DEFAULT_TIMEOUT_MS = 15000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 60000;

export class AgentBridgeError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentBridgeError';
    this.code = code;
    this.details = details;
  }

  toStructuredError() {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...this.details,
      },
    };
  }
}

const schema = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

function hasCanonicalBridgeBacking(env = {}) {
  if (!env || typeof env !== 'object') return false;
  const hasSupabase = Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  const hasKv = Boolean(env.ATAX_LOCAL_WORKERS_KV);
  return hasSupabase || hasKv;
}

function normalizeCanonicalAgent(worker) {
  return {
    id: String(worker.workerId || worker.id || ''),
    name: String(worker.hostname || worker.label || worker.workerId || worker.id || ''),
    status: String(worker.status || 'unknown'),
    online: Boolean(worker.online ?? worker.status === 'online'),
    platform: worker.platform || null,
    capabilities: Array.isArray(worker.capabilities) ? worker.capabilities : [],
    lastSeenAt: worker.lastSeenAt || worker.updatedAt || null,
    source: 'atax_canonical_registry',
  };
}

function createCanonicalAgentBridge(env, fetcher = fetch) {
  const workerStore = createLocalWorkerStore(env, fetcher);
  const controlStore = createRemoteControlStore(env, fetcher);

  return {
    isCanonical: true,
    async listAgents() {
      const workers = await workerStore.listWorkers();
      return (Array.isArray(workers) ? workers : [])
        .map(normalizeCanonicalAgent)
        .filter((agent) => agent.id);
    },
    async sendMessage({ agentId, message, workingBrainId, correlationId, sessionId, conversationId, principal }) {
      const workers = await workerStore.listWorkers();
      const target = (Array.isArray(workers) ? workers : []).find(
        (w) => String(w.workerId || w.id || '') === agentId,
      );
      if (!target) {
        throw new AgentBridgeError(
          'AGENT_NOT_FOUND',
          `Registered agent "${agentId}" was not found. ATAX never spawns or creates agents on demand.`,
          { agentId },
        );
      }

      const posted = await controlStore.postMessage(agentId, {
        senderType: 'mcp_agent',
        senderLabel: principal?.id ? String(principal.id) : 'mcp-client',
        body: message,
        metadata: {
          workingBrainId,
          correlationId,
          sessionId: sessionId || null,
          conversationId: conversationId || null,
          transport: 'atax_agent_bridge',
        },
      });

      return {
        accepted: true,
        agentId,
        workingBrainId,
        correlationId,
        sessionId: sessionId || null,
        conversationId: conversationId || null,
        messageId: posted?.id || null,
        deliveredAt: posted?.createdAt || new Date().toISOString(),
        transport: 'atax_canonical_message_board',
      };
    },
  };
}

function getBridgeAdapter(ctx) {
  const custom = ctx?.env?.__ataxAgentBridge;
  if (custom && typeof custom === 'object') return custom;
  if (hasCanonicalBridgeBacking(ctx?.env)) {
    return createCanonicalAgentBridge(ctx.env, ctx.fetcher || fetch);
  }
  throw new AgentBridgeError(
    'AGENT_BRIDGE_UNAVAILABLE',
    'Agent bridge adapter is not configured. ATAX only bridges already-running registered agents and never spawns agents.',
  );
}

async function withBoundedTimeout(promise, timeoutMs, agentId, correlationId) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new AgentBridgeError(
              'AGENT_MESSAGE_TIMEOUT',
              `Agent "${agentId}" did not respond within ${timeoutMs}ms.`,
              { agentId, correlationId, timeoutMs },
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const agentBridgeTools = [
  {
    name: 'atax_agent_sessions_list',
    description:
      'List already-running registered external agent sessions from ATAX canonical agent registry. ATAX never spawns, creates, or schedules agents.',
    scope: 'atax:read',
    inputSchema: schema({
      onlineOnly: { type: 'boolean', description: 'When true, filter to currently online registered agents.' },
    }),
    invoke: async (args, _db, principal, ctx) => {
      const adapter = getBridgeAdapter(ctx);
      if (typeof adapter.listAgents !== 'function') {
        throw new AgentBridgeError('AGENT_BRIDGE_INVALID', 'Agent bridge does not implement listAgents.');
      }
      const sessionId = ctx?.sessionId || ctx?.clientSessionId || null;
      const rawAgents = await adapter.listAgents({ principal, sessionId });
      const agents = Array.isArray(rawAgents)
        ? (args?.onlineOnly ? rawAgents.filter((a) => a?.online === true || a?.status === 'online') : rawAgents)
        : [];
      return {
        agents,
        count: agents.length,
        spawnsAgents: false,
      };
    },
  },
  {
    name: 'atax_agent_message',
    description:
      'Message an already-running registered agent. Explicit workingBrainId is mandatory and must come from the MCP client Working Brain selection. Supports correlation IDs, bounded timeouts, and session isolation. Never spawns agents.',
    scope: 'atax:write',
    inputSchema: schema({
      agentId: { type: 'string', minLength: 1, maxLength: 160, description: 'Registered agent ID.' },
      message: { type: 'string', minLength: 1, maxLength: 16000, description: 'Message payload to deliver.' },
      workingBrainId: { type: 'string', minLength: 1, maxLength: 160, description: 'Mandatory explicit Working Brain ID.' },
      working_brain_id: { type: 'string', minLength: 1, maxLength: 160, description: 'Alias for workingBrainId.' },
      correlationId: { type: 'string', minLength: 1, maxLength: 160, description: 'Optional correlation ID for request/response tracing.' },
      conversationId: { type: 'string', minLength: 1, maxLength: 160, description: 'Optional isolated conversation/session identifier.' },
      timeoutMs: { type: 'integer', minimum: MIN_TIMEOUT_MS, maximum: MAX_TIMEOUT_MS, description: 'Bounded timeout in ms (1000..60000, default 15000).' },
    }, ['agentId', 'message']),
    invoke: async (args, _db, principal, ctx) => {
      const adapter = getBridgeAdapter(ctx);
      if (typeof adapter.sendMessage !== 'function') {
        throw new AgentBridgeError('AGENT_BRIDGE_INVALID', 'Agent bridge does not implement sendMessage.');
      }

      const rawWorkingBrainId = String(args?.workingBrainId || args?.working_brain_id || '').trim();
      if (!rawWorkingBrainId) {
        throw new WorkingBrainScopeError(
          WORKING_BRAIN_SELECTION_REQUIRED,
          'workingBrainId is required for agent messaging. Select a Working Brain from the catalogue first.',
          {
            operation: 'atax_agent_message',
            protocol: WORKING_BRAIN_SELECTION_PROTOCOL,
          },
        );
      }

      // Validate against the live Working Brain catalogue when running with canonical bridge or explicit validation enabled
      let validatedWorkingBrainId = rawWorkingBrainId;
      if (adapter.isCanonical || ctx?.env?.__validateWorkingBrain === true) {
        const scope = resolveExplicitWorkingBrain(
          { workingBrainId: rawWorkingBrainId },
          { listWorkingBrains, getWorkingBrainById: getWorkingBrain, operation: 'atax_agent_message' },
        );
        validatedWorkingBrainId = scope.workingBrainId;
      }

      const correlationId = typeof args?.correlationId === 'string' && args.correlationId.trim()
        ? args.correlationId.trim().slice(0, 160)
        : `corr_${randomUUID()}`;
      const validated = {
        ...normalizeAgentBridgeMessage({
          agentId: args?.agentId,
          message: args?.message,
          workingBrainId: validatedWorkingBrainId,
          conversationId: args?.conversationId,
        }),
        correlationId,
      };

      const timeoutMs = Math.max(
        MIN_TIMEOUT_MS,
        Math.min(MAX_TIMEOUT_MS, Number(args?.timeoutMs) || DEFAULT_TIMEOUT_MS),
      );
      const sessionId = ctx?.sessionId || ctx?.clientSessionId || null;
      const conversationId = typeof args?.conversationId === 'string' && args.conversationId.trim()
        ? args.conversationId.trim().slice(0, 160)
        : sessionId;

      const result = await withBoundedTimeout(
        adapter.sendMessage({
          ...validated,
          sessionId,
          conversationId,
          timeoutMs,
          principal,
        }),
        timeoutMs,
        validated.agentId,
        validated.correlationId,
      );

      return {
        ...result,
        agentId: validated.agentId,
        workingBrainId: validated.workingBrainId,
        correlationId: validated.correlationId,
        sessionId,
        conversationId,
      };
    },
  },
];
