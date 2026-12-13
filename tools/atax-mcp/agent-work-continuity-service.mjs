/**
 * Durable WorkSocket continuity service foundation.
 * Runtime adapters are supplied by the canonical Supabase/control-plane layer.
 * There is deliberately no process-local persistence fallback.
 */
import { buildContinuityHandoffEnvelope, buildDelegationGuidance, normalizeContextBudget, normalizeJournalEntry } from '../../shared/agent-work-continuity-contract.mjs';

export class AgentWorkContinuityServiceError extends Error {
  constructor(code, message) { super(message); this.name = 'AgentWorkContinuityServiceError'; this.code = code; }
}
function principalSubject(principal) { return principal?.id || principal?.subject || principal?.sub || null; }
function requirePrincipal(principal) {
  const id = principalSubject(principal);
  if (!id) throw new AgentWorkContinuityServiceError('principal_required', 'Authenticated principal identity is required for durable continuity state.');
  return String(id).slice(0, 160);
}
function requireAdapter(adapter, name) {
  if (typeof adapter !== 'function') throw new AgentWorkContinuityServiceError('adapter_not_implemented', 'Durable adapter "' + name + '" is not wired.');
  return adapter;
}
export function createAgentWorkContinuityService(adapters = {}) {
  return {
    async appendJournalEntry(input, context = {}) {
      const entry = normalizeJournalEntry(input);
      return requireAdapter(adapters.appendJournalEntry, 'appendJournalEntry')({ entry: { ...entry, principal_id: requirePrincipal(context.principal) }, principal: context.principal, db: context.db });
    },
    async getJournal(input, context = {}) {
      const socketType = String(input?.socket_type ?? input?.socketType ?? '').trim().toLowerCase();
      const socketId = String(input?.socket_id ?? input?.socketId ?? '').trim();
      if (!socketId) throw new TypeError('socket_id is required.');
      return requireAdapter(adapters.listJournalEntries, 'listJournalEntries')({
        principalId: requirePrincipal(context.principal), socketType, socketId, after: input?.after ?? null,
        limit: Math.max(1, Math.min(100, Number(input?.limit) || 30)),
        principal: context.principal, db: context.db,
      });
    },
    async checkpointBudget(input, context = {}) {
      const budget = normalizeContextBudget(input);
      return requireAdapter(adapters.checkpointBudget, 'checkpointBudget')({
        principalId: requirePrincipal(context.principal),
        socketType: input.socket_type ?? input.socketType,
        socketId: input.socket_id ?? input.socketId,
        agentId: input.agent_id ?? input.agentId,
        agentRunId: input.agent_run_id ?? input.agentRunId,
        budget: { ...budget, principal_id: requirePrincipal(context.principal) }, principal: context.principal, db: context.db,
      });
    },
    guidance(input = {}) { return buildDelegationGuidance(input); },
    buildHandoff(input = {}) { return buildContinuityHandoffEnvelope(input); },
  };
}
