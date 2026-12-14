/**
 * Contracts for explicit, client-owned Working Brain selection.
 * Working Brains are independent peers; no global active brain exists.
 */
export const WORKING_BRAIN_SELECTION_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    workingBrainId: { type: 'string', minLength: 1, maxLength: 160 },
    clientSessionId: { type: 'string', minLength: 1, maxLength: 160 },
    purpose: { type: 'string', minLength: 1, maxLength: 2000 },
  },
  required: ['workingBrainId'],
  additionalProperties: false,
});

export function normalizeWorkingBrainSelection(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Working Brain selection must be an object.');
  const workingBrainId = typeof input.workingBrainId === 'string' ? input.workingBrainId.trim() : '';
  if (!workingBrainId || workingBrainId.length > 160) {
    throw new TypeError('workingBrainId is required; list the catalogue and explicitly select a Working Brain first.');
  }
  const clientSessionId = typeof input.clientSessionId === 'string' ? input.clientSessionId.trim() : '';
  const purpose = typeof input.purpose === 'string' ? input.purpose.trim() : '';
  return {
    workingBrainId,
    clientSessionId: clientSessionId ? clientSessionId.slice(0, 160) : null,
    purpose: purpose ? purpose.slice(0, 2000) : null,
    selectionMode: 'explicit',
    globalSelection: false,
  };
}

export const ATAX_AGENT_BRIDGE_MESSAGE_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    agentId: { type: 'string', minLength: 1, maxLength: 160 },
    message: { type: 'string', minLength: 1, maxLength: 12000 },
    conversationId: { type: 'string', maxLength: 160 },
    workingBrainId: { type: 'string', minLength: 1, maxLength: 160 },
    metadata: { type: 'object' },
  },
  required: ['agentId', 'message', 'workingBrainId'],
  additionalProperties: false,
});

export function normalizeAgentBridgeMessage(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Agent message must be an object.');
  const agentId = typeof input.agentId === 'string' ? input.agentId.trim() : '';
  const message = typeof input.message === 'string' ? input.message.trim() : '';
  const workingBrainId = typeof input.workingBrainId === 'string' ? input.workingBrainId.trim() : '';
  if (!agentId || agentId.length > 160) throw new TypeError('agentId is required.');
  if (!message || message.length > 12000) throw new TypeError('message must contain 1–12000 characters.');
  if (!workingBrainId || workingBrainId.length > 160) throw new TypeError('workingBrainId is required; agent communication must be scoped to an explicitly selected Working Brain.');
  return {
    agentId, message, workingBrainId,
    conversationId: typeof input.conversationId === 'string' ? input.conversationId.slice(0, 160) : null,
    metadata: input.metadata && typeof input.metadata === 'object' && !Array.isArray(input.metadata) ? input.metadata : {},
  };
}
