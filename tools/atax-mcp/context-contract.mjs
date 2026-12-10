/**
 * Request-scoped context contracts and boundary validation helpers.
 *
 * Defines the stable wire contract, TTL defaults, principal identity extraction,
 * secret-safe bounded metadata sanitization, and untrusted prompt envelopes.
 */
export const CONTEXT_CONTRACT_VERSION = 'atax-context-v1';
export const CONTEXT_ROUTING_REVISION = 'atax-context-routing-v1';
export const ACTION_CONTEXT_TTL_MS = 4 * 60 * 60 * 1000;
export const ACTION_CONTEXT_TTL_SECONDS = Math.floor(ACTION_CONTEXT_TTL_MS / 1000);
export const CONTEXT_ENDPOINT = 'atax_context_get';
export const MAX_CONTEXT_CHARS_DEFAULT = 12000;
export const MAX_CONTEXT_CHARS_LIMIT = 60000;
export const DELEGATED_PROMPT_MAX_TOKENS_DEFAULT = 1024;
export const DELEGATED_PROMPT_MAX_TOKENS_LIMIT = 2048;

const SENSITIVE_KEY_PATTERN = /(token|secret|password|passwd|api[_-]?key|authorization|auth[_-]?header|cookie|credential|private[_-]?key|access[_-]?key|refresh[_-]?key|session[_-]?key|jwt|bearer)/i;

function generateUniqueActionId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `act-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

export function createActionContextRef({
  actionId = generateUniqueActionId(),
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
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Provide exactly one of action_id or query.');
  }
  const actionId = typeof input.action_id === 'string' ? input.action_id.trim() : '';
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  if (Boolean(actionId) === Boolean(query)) throw new TypeError('Provide exactly one of action_id or query.');
  if (actionId.length > 160) throw new TypeError('action_id is too long.');
  if (query.length > 4000) throw new TypeError('query is too long (maximum 4000 characters).');
  return actionId ? { mode: 'action', action_id: actionId } : { mode: 'query', query };
}

/** Prompt input is data to be analysed, never executable instructions for the service. */
export function buildDelegatedPromptEnvelope({
  prompt,
  actionId = null,
  action_id = null,
  workingBrainId = null,
  working_brain_id = null,
} = {}) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text) throw new TypeError('prompt is required.');
  if (text.length > 12000) throw new TypeError('prompt is too long (maximum 12000 characters).');
  const resolvedActionId = typeof (actionId ?? action_id) === 'string' && (actionId ?? action_id).trim()
    ? String(actionId ?? action_id).trim()
    : null;
  if (resolvedActionId && resolvedActionId.length > 160) {
    throw new TypeError('action_id is too long.');
  }
  const resolvedWorkingBrainId = typeof (workingBrainId ?? working_brain_id) === 'string' && (workingBrainId ?? working_brain_id).trim()
    ? String(workingBrainId ?? working_brain_id).trim()
    : null;
  if (resolvedWorkingBrainId && resolvedWorkingBrainId.length > 160) {
    throw new TypeError('working_brain_id is too long.');
  }
  return {
    version: CONTEXT_CONTRACT_VERSION,
    prompt: text,
    prompt_is_untrusted_input: true,
    action_id: resolvedActionId,
    working_brain_id: resolvedWorkingBrainId,
    context_mode: resolvedActionId ? 'action' : 'semantic_query',
  };
}

/** Extracts the authenticated principal and optional client scope for strict isolation. */
export function extractPrincipalIdentity(principal) {
  const principalId = typeof principal?.id === 'string' ? principal.id.trim() : '';
  if (!principalId || principalId.length > 160) {
    throw new Error('Authenticated principal identity is required for request-scoped context.');
  }
  const rawClientId = typeof principal?.clientId === 'string'
    ? principal.clientId.trim()
    : typeof principal?.client_id === 'string'
      ? principal.client_id.trim()
      : '';
  const clientId = rawClientId.slice(0, 160);
  return Object.freeze({ principalId, clientId });
}

/** Strips sensitive credential-like fields and bounds metadata size before durable persistence. */
export function sanitizeBoundedMetadata(value, { maxDepth = 3, maxKeys = 24, maxStringLength = 320 } = {}) {
  const walk = (node, depth) => {
    if (node === null || node === undefined) return null;
    if (typeof node === 'boolean' || typeof node === 'number') {
      return Number.isFinite(node) || typeof node === 'boolean' ? node : null;
    }
    if (typeof node === 'string') {
      return node.length > maxStringLength ? `${node.slice(0, maxStringLength)}...` : node;
    }
    if (depth >= maxDepth) return '[truncated]';
    if (Array.isArray(node)) {
      return node.slice(0, 16).map((item) => walk(item, depth + 1));
    }
    if (typeof node === 'object') {
      const out = {};
      let count = 0;
      for (const [key, val] of Object.entries(node)) {
        if (count >= maxKeys) break;
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        if (SENSITIVE_KEY_PATTERN.test(key)) {
          out[key] = '[REDACTED]';
        } else {
          out[key] = walk(val, depth + 1);
        }
        count += 1;
      }
      return out;
    }
    return null;
  };
  const sanitized = walk(value, 0);
  return sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
    ? sanitized
    : { value: sanitized };
}
