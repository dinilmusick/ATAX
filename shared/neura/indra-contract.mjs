/**
 * Indra is Neura's unified fluid-intelligence service contract.
 * Gravity remains the shared routing/execution substrate.
 */

export const INDRA_CONTRACT_VERSION = 'indra.v1';
export const INDRA_VERSION = INDRA_CONTRACT_VERSION;
export const INDRA_OPERATION_CLASS = Object.freeze({
  DECISION: 'decision',
  GENERATION: 'generation',
});
export const INDRA_PROVIDER_ROLES = Object.freeze({
  DECISION_ONLY: 'decision_only',
  GENERATION_ONLY: 'generation_only',
  DUAL: 'dual',
});

export const INDRA_OPERATION_CLASSES = Object.freeze(['decision', 'generation']);

export const INDRA_ROUTING_PROFILES = Object.freeze({
  decision: 'neura.indra.decision.v1',
  generation: 'neura.indra.generation.v1',
});

export const INDRA_DECISION_OPERATIONS = Object.freeze([
  'decide',
  'select',
  'rank',
  'score',
  'evaluate',
  'classify',
  'compose',
  'workflow_compose',
  'workflow_debug',
  'brain_select',
  'brain_create_select',
  'agent_select',
  'agent_evaluate',
]);

export const INDRA_GENERATION_OPERATIONS = Object.freeze([
  'generate',
  'complete',
  'rewrite',
  'summarize',
  'explain',
  'code_generate',
  'content_generate',
  'agent_complete',
]);

const DECISION_OPERATIONS = new Set(INDRA_DECISION_OPERATIONS);
const GENERATION_OPERATIONS = new Set(INDRA_GENERATION_OPERATIONS);

export const INDRA_ERROR_CODES = Object.freeze({
  UNSUPPORTED_OPERATION: 'INDRA_UNSUPPORTED_OPERATION',
  OPERATION_CLASS_MISMATCH: 'INDRA_OPERATION_CLASS_MISMATCH',
  INVALID_REQUEST: 'INDRA_INVALID_REQUEST',
  NO_COMPATIBLE_PROVIDER: 'INDRA_NO_COMPATIBLE_PROVIDER',
  CROSS_CLASS_ROUTING_FORBIDDEN: 'INDRA_CROSS_CLASS_ROUTING_FORBIDDEN',
  INVALID_CREDENTIALS: 'INDRA_INVALID_CREDENTIALS',
  MISSING_ENTITLEMENT: 'INDRA_MISSING_ENTITLEMENT',
  PROVIDER_OUTAGE: 'INDRA_PROVIDER_OUTAGE',
  RATE_LIMITED: 'INDRA_RATE_LIMITED',
  TIMEOUT: 'INDRA_TIMEOUT',
  MALFORMED_STRUCTURED_RESPONSE: 'INDRA_MALFORMED_STRUCTURED_RESPONSE',
  CLARIFICATION_REQUIRED: 'INDRA_CLARIFICATION_REQUIRED',
  VALIDATION_FAILED: 'INDRA_VALIDATION_FAILED',
  UNAUTHORIZED: 'INDRA_UNAUTHORIZED',
  UNKNOWN_OPERATION: 'INDRA_UNSUPPORTED_OPERATION',
  PROVIDER_CLASS_MISMATCH: 'INDRA_CROSS_CLASS_ROUTING_FORBIDDEN',
  PROVIDER_UNAVAILABLE: 'INDRA_PROVIDER_OUTAGE',
  MALFORMED_RESPONSE: 'INDRA_MALFORMED_STRUCTURED_RESPONSE',
  INTERNAL_ERROR: 'INDRA_INTERNAL_ERROR',
});

const SECRET_KEY_RE = /(?:api[_-]?key|token|secret|password|passwd|authorization|cookie|credential|private[_-]?key|access[_-]?key|x-goog-api-key|bearer)/i;
const SECRET_VALUE_PATTERNS = [
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bsk-[0-9A-Za-z_-]{16,}\b/g,
  /\bgh[pousr]_[0-9A-Za-z]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi,
  /\b(?:x-goog-api-key|authorization)\s*[:=]\s*[^\s,;]+/gi,
];

function requiredString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`Indra ${field} is required.`);
  }
  return value.trim();
}

/** Classification is deterministic and contract-driven; unknown operations fail closed. */
export function classifyIndraOperation(operation) {
  const normalized = requiredString(operation, 'operation').toLowerCase();
  if (DECISION_OPERATIONS.has(normalized)) return 'decision';
  if (GENERATION_OPERATIONS.has(normalized)) return 'generation';
  throw new RangeError(
    `Unsupported Indra operation "${normalized}". Supply a registered decision or generation operation.`
  );
}

export function normalizeIndraRequest(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Indra request must be an object.');
  }
  const operation = requiredString(input.operation, 'operation').toLowerCase();
  const operationClass = input.operationClass
    ? requiredString(input.operationClass, 'operationClass').toLowerCase()
    : classifyIndraOperation(operation);
  if (!INDRA_OPERATION_CLASSES.includes(operationClass)) {
    throw new RangeError('Indra operationClass must be "decision" or "generation".');
  }
  const expectedClass = classifyIndraOperation(operation);
  if (operationClass !== expectedClass) {
    throw new Error(
      `Indra operation "${operation}" belongs to "${expectedClass}", not "${operationClass}".`
    );
  }
  const payload = input.payload ?? {};
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('Indra payload must be an object.');
  }
  return Object.freeze({
    operation,
    operationClass,
    payload,
    intelligenceSpec: input.intelligenceSpec ?? input.intelligence_spec ?? null,
    workingBrainId: input.workingBrainId ?? input.working_brain_id ?? null,
    metadata: Object.freeze({ ...(input.metadata ?? {}) }),
  });
}

/** Produces routing intent only; Gravity performs provider selection and execution. */
export function createIndraRoutingPlan(input = {}) {
  const request = normalizeIndraRequest(input);
  return Object.freeze({
    service: 'indra',
    contractVersion: INDRA_CONTRACT_VERSION,
    operation: request.operation,
    operationClass: request.operationClass,
    gravityProfileId: INDRA_ROUTING_PROFILES[request.operationClass],
    executionKind:
      request.operationClass === 'decision' ? 'structured_decision' : 'token_generation',
    intelligenceSpec: request.operationClass === 'generation' ? request.intelligenceSpec : null,
    workingBrainId: request.workingBrainId,
    payload: request.payload,
    metadata: request.metadata,
    fallbackPolicy: 'same_operation_class_only',
  });
}

/** Deep-redacts credential-like fields and secret token patterns for safe observability. */
export function redactIndraSecrets(value, depth = 0) {
  if (depth > 8) return '[REDACTED_DEPTH_LIMIT]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    let out = value;
    for (const pattern of SECRET_VALUE_PATTERNS) {
      out = out.replace(pattern, '[REDACTED]');
    }
    return out;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactIndraSecrets(item, depth + 1));
  }
  const sanitized = {};
  for (const [key, val] of Object.entries(value)) {
    if (SECRET_KEY_RE.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = redactIndraSecrets(val, depth + 1);
    }
  }
  return sanitized;
}

/** Validates an extensible decision-provider adapter implementation. */
export function validateDecisionProviderAdapter(adapter) {
  const errors = [];
  if (!adapter || typeof adapter !== 'object') {
    return { valid: false, errors: ['Decision provider adapter must be an object.'] };
  }
  if (typeof adapter.id !== 'string' || !adapter.id.trim()) {
    errors.push('Decision provider adapter requires a non-empty string id.');
  }
  if (typeof adapter.providerKey !== 'string' || !adapter.providerKey.trim()) {
    errors.push('Decision provider adapter requires a non-empty string providerKey.');
  }
  if (typeof adapter.executeDecision !== 'function') {
    errors.push('Decision provider adapter requires an executeDecision(ctx) function.');
  }
  if (typeof adapter.verifyEntitlement !== 'function') {
    errors.push('Decision provider adapter requires a verifyEntitlement(ctx) function.');
  }
  if (
    adapter.supportedOperations !== undefined &&
    (!Array.isArray(adapter.supportedOperations) || adapter.supportedOperations.length === 0)
  ) {
    errors.push('Decision provider adapter supportedOperations must be a non-empty array when provided.');
  }
  return { valid: errors.length === 0, errors };
}

/** Validates structured decision responses before returning them to consumers. */
export function validateStructuredDecisionResponse(response, { requiredFields = [] } = {}) {
  const errors = [];
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return { valid: false, errors: ['Structured decision response must be a JSON object.'] };
  }
  for (const field of requiredFields) {
    if (response[field] === undefined || response[field] === null) {
      errors.push(`Structured decision response is missing required field "${field}".`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Unified Indra response envelope with redacted observability metadata. */
export function createIndraResponseEnvelope({
  plan,
  result,
  provider = null,
  model = null,
  accountAlias = null,
  attempts = [],
  durationMs = 0,
  liveVerified = false,
  workingBrainId = null,
  observability = {},
}) {
  return Object.freeze({
    ok: true,
    service: 'indra',
    contractVersion: INDRA_CONTRACT_VERSION,
    operation: plan?.operation || null,
    operationClass: plan?.operationClass || null,
    gravityProfileId: plan?.gravityProfileId || null,
    executionKind: plan?.executionKind || null,
    fallbackPolicy: plan?.fallbackPolicy || 'same_operation_class_only',
    workingBrainId: workingBrainId ?? plan?.workingBrainId ?? null,
    result,
    routing: Object.freeze({
      provider,
      model,
      accountAlias,
      gravityProfileId: plan?.gravityProfileId || null,
      attempts: redactIndraSecrets(attempts),
    }),
    observability: Object.freeze({
      durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
      liveVerified: Boolean(liveVerified),
      redacted: true,
      ...redactIndraSecrets(observability),
    }),
  });
}

/** Unified Indra error envelope with redacted diagnostics. */
export function createIndraErrorEnvelope({
  plan = null,
  code = INDRA_ERROR_CODES.PROVIDER_OUTAGE,
  message = 'Indra operation failed.',
  retryable = false,
  statusCode = null,
  attempts = [],
  durationMs = 0,
  details = null,
}) {
  return Object.freeze({
    ok: false,
    service: 'indra',
    contractVersion: INDRA_CONTRACT_VERSION,
    operation: plan?.operation || null,
    operationClass: plan?.operationClass || null,
    gravityProfileId: plan?.gravityProfileId || null,
    fallbackPolicy: plan?.fallbackPolicy || 'same_operation_class_only',
    error: Object.freeze({
      code: String(code || INDRA_ERROR_CODES.PROVIDER_OUTAGE),
      message: String(redactIndraSecrets(String(message || 'Indra operation failed.'))),
      retryable: Boolean(retryable),
      ...(statusCode !== null && statusCode !== undefined ? { statusCode: Number(statusCode) } : {}),
      ...(details ? { details: redactIndraSecrets(details) } : {}),
    }),
    routing: Object.freeze({
      gravityProfileId: plan?.gravityProfileId || null,
      attempts: redactIndraSecrets(attempts),
    }),
    observability: Object.freeze({
      durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
      redacted: true,
    }),
  });
}


export function assertIndraProviderCompatibility({ operationClass, providerRole, providerId = 'unknown' } = {}) {
  const opClass = String(operationClass || '').toLowerCase();
  const role = String(providerRole || '').toLowerCase();
  if (opClass === INDRA_OPERATION_CLASS.DECISION && role === INDRA_PROVIDER_ROLES.GENERATION_ONLY) {
    return {
      compatible: false,
      errorCode: INDRA_ERROR_CODES.PROVIDER_CLASS_MISMATCH,
      reason: `Decision operation cannot be routed to generation-only provider "${providerId}".`,
    };
  }
  if (opClass === INDRA_OPERATION_CLASS.GENERATION && role === INDRA_PROVIDER_ROLES.DECISION_ONLY) {
    return {
      compatible: false,
      errorCode: INDRA_ERROR_CODES.PROVIDER_CLASS_MISMATCH,
      reason: `Generation operation cannot be routed to decision-only provider "${providerId}".`,
    };
  }
  return { compatible: true, errorCode: null, reason: null };
}

export function validateStructuredDecisionOutput(rawDecision, { operation = 'decide', candidates = [] } = {}) {
  const errors = [];
  if (!rawDecision || typeof rawDecision !== 'object' || Array.isArray(rawDecision)) {
    return { valid: false, errors: ['Structured decision output must be a JSON object.'], normalized: null };
  }
  const hasSelection = typeof rawDecision.selectedOptionId === 'string' || typeof rawDecision.selectedId === 'string';
  const hasRankings = Array.isArray(rawDecision.rankings);
  const hasScores = rawDecision.scores && typeof rawDecision.scores === 'object';
  const hasEvaluations = Array.isArray(rawDecision.evaluations) || Array.isArray(rawDecision.nodeEvaluations);
  const hasClarification = rawDecision.needsClarification === true;
  const hasProposedWorkflow = rawDecision.proposedWorkflow && typeof rawDecision.proposedWorkflow === 'object';

  if (!hasSelection && !hasRankings && !hasScores && !hasEvaluations && !hasClarification && !hasProposedWorkflow) {
    errors.push(`Structured decision output for "${operation}" must include selectedOptionId/selectedId, rankings, scores, evaluations, proposedWorkflow, or needsClarification.`);
  }
  if (errors.length > 0) {
    return { valid: false, errors, normalized: null };
  }
  return {
    valid: true,
    errors: [],
    normalized: {
      ...rawDecision,
      selectedOptionId: rawDecision.selectedOptionId ?? rawDecision.selectedId ?? null,
      confidence: Number.isFinite(Number(rawDecision.confidence)) ? Number(rawDecision.confidence) : null,
      rationale: typeof rawDecision.rationale === 'string' ? rawDecision.rationale : '',
    },
  };
}
