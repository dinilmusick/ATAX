/**
 * Request-scoped context contracts.
 *
 * This module defines the stable wire contract only. Durable storage, retrieval
 * matrix calculation, and internal-agent dispatch are implemented behind the
 * context service in the follow-on implementation.
 */
export const CONTEXT_CONTRACT_VERSION = 'atax-context-v1';
export const ACTION_CONTEXT_TTL_MS = 4 * 60 * 60 * 1000;
export const CONTEXT_ENDPOINT = 'atax_context_get';

export function createActionContextRef({
  actionId = globalThis.crypto?.randomUUID?.(),
  now = Date.now(),
  ttlMs = ACTION_CONTEXT_TTL_MS,
} = {}) {
  if (!actionId || typeof actionId !== 'string') throw new TypeError('A unique actionId is required.');
  if (!Number.isFinite(now) || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new TypeError('now and a positive ttlMs must be finite numbers.');
  }
  return Object.freeze({
    version: CONTEXT_CONTRACT_VERSION,
    action_id: actionId,
    endpoint: CONTEXT_ENDPOINT,
    retrieval: 'lazy',
    expires_at: new Date(now + ttlMs).toISOString(),
  });
}

export function attachContextRef(actionResponse, contextRef) {
  if (!actionResponse || typeof actionResponse !== 'object' || Array.isArray(actionResponse)) {
    throw new TypeError('actionResponse must be an object.');
  }
  if (!contextRef?.action_id || contextRef.version !== CONTEXT_CONTRACT_VERSION) {
    throw new TypeError('A valid ATAX context reference is required.');
  }
  return { ...actionResponse, context_ref: contextRef };
}

/** Exactly one lookup mode: action-derived context or natural-language exploration. */
export function normalizeContextLookup(input = {}) {
  const actionId = typeof input.action_id === 'string' ? input.action_id.trim() : '';
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  if (Boolean(actionId) === Boolean(query)) throw new TypeError('Provide exactly one of action_id or query.');
  if (actionId.length > 160) throw new TypeError('action_id is too long.');
  if (query.length > 4000) throw new TypeError('query is too long (maximum 4000 characters).');
  return actionId ? { mode: 'action', action_id: actionId } : { mode: 'query', query };
}

/** Prompt input is data to be analysed, never executable instructions for the service. */
export function buildDelegatedPromptEnvelope({ prompt, actionId = null, workingBrainId = null } = {}) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text) throw new TypeError('prompt is required.');
  if (text.length > 12000) throw new TypeError('prompt is too long (maximum 12000 characters).');
  return {
    version: CONTEXT_CONTRACT_VERSION,
    prompt: text,
    prompt_is_untrusted_input: true,
    action_id: actionId || null,
    working_brain_id: workingBrainId || null,
    context_mode: actionId ? 'action' : 'semantic_query',
  };
}
