/**
 * Request-scoped Working Brain agent-routing contract.
 *
 * The deterministic router remains the default. This contract defines the optional
 * agent-assisted path without allowing an agent to mutate the global active brain.
 */
export const WORKING_BRAIN_AGENT_ROUTE_MODES = Object.freeze([
  'select_existing',
  'create_or_select',
]);

export const WORKING_BRAIN_AGENT_ROUTE_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    request: { type: 'string', minLength: 1, maxLength: 12000 },
    requestId: { type: 'string', minLength: 1, maxLength: 160 },
    mode: { type: 'string', enum: WORKING_BRAIN_AGENT_ROUTE_MODES },
    candidateWorkingBrainIds: {
      type: 'array',
      maxItems: 100,
      uniqueItems: true,
      items: { type: 'string', minLength: 1, maxLength: 160 },
    },
    createIfNoMatch: { type: 'boolean' },
  },
  required: ['request'],
  additionalProperties: false,
});

export function normalizeWorkingBrainAgentRouteInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Working Brain route input must be an object.');
  }
  const request = typeof input.request === 'string' ? input.request.trim() : '';
  if (!request || request.length > 12000) {
    throw new TypeError('request must contain 1–12000 characters.');
  }
  const mode = input.mode || (input.createIfNoMatch === true ? 'create_or_select' : 'select_existing');
  if (!WORKING_BRAIN_AGENT_ROUTE_MODES.includes(mode)) {
    throw new TypeError('Unsupported Working Brain agent-routing mode.');
  }
  const ids = input.candidateWorkingBrainIds ?? [];
  if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string' || !id.trim())) {
    throw new TypeError('candidateWorkingBrainIds must contain at most 100 non-empty IDs.');
  }
  return {
    request,
    requestId: typeof input.requestId === 'string' && input.requestId.trim()
      ? input.requestId.trim().slice(0, 160)
      : null,
    mode,
    candidateWorkingBrainIds: [...new Set(ids.map(id => id.trim()))],
    createIfNoMatch: mode === 'create_or_select',
    requestScoped: true,
    sessionScoped: true,
    mutateGlobalSelection: false,
  };
}

export function validateWorkingBrainAgentRouteResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new TypeError('Agent router returned an invalid result.');
  }
  const action = result.action;
  if (!['select_existing', 'create_working_brain', 'clarify', 'no_match'].includes(action)) {
    throw new TypeError('Agent router returned an unsupported action.');
  }
  if (action === 'select_existing' && !(typeof result.workingBrainId === 'string' && result.workingBrainId.trim())) {
    throw new TypeError('select_existing requires workingBrainId.');
  }
  if (action === 'create_working_brain') {
    const draft = result.workingBrainDraft;
    if (!draft || typeof draft !== 'object' || typeof draft.name !== 'string' || !draft.name.trim()) {
      throw new TypeError('create_working_brain requires a named workingBrainDraft.');
    }
  }
  return {
    ...result,
    requestScoped: true,
    sessionScoped: true,
    mutateGlobalSelection: false,
  };
}

export const ATAX_AGENT_BRIDGE_MESSAGE_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    agentId: { type: 'string', minLength: 1, maxLength: 160 },
    message: { type: 'string', minLength: 1, maxLength: 12000 },
    conversationId: { type: 'string', maxLength: 160 },
    workingBrainId: { type: 'string', maxLength: 160 },
    metadata: { type: 'object' },
  },
  required: ['agentId', 'message'],
  additionalProperties: false,
});

export function normalizeAgentBridgeMessage(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Agent message must be an object.');
  }
  const agentId = typeof input.agentId === 'string' ? input.agentId.trim() : '';
  const message = typeof input.message === 'string' ? input.message.trim() : '';
  if (!agentId || agentId.length > 160) throw new TypeError('agentId is required.');
  if (!message || message.length > 12000) throw new TypeError('message must contain 1–12000 characters.');
  return {
    agentId,
    message,
    conversationId: typeof input.conversationId === 'string' ? input.conversationId.slice(0, 160) : null,
    workingBrainId: typeof input.workingBrainId === 'string' ? input.workingBrainId.slice(0, 160) : null,
    metadata: input.metadata && typeof input.metadata === 'object' && !Array.isArray(input.metadata)
      ? input.metadata
      : {},
  };
}
