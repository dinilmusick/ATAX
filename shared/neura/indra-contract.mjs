/**
 * Indra is Neura's unified intelligence service contract.
 * Gravity remains the shared routing/execution substrate.
 */
export const INDRA_OPERATION_CLASSES = Object.freeze(['decision', 'generation']);
export const INDRA_ROUTING_PROFILES = Object.freeze({
  decision: 'neura.indra.decision.v1',
  generation: 'neura.indra.generation.v1',
});
const DECISION_OPERATIONS = new Set([
  'decide', 'select', 'rank', 'score', 'evaluate', 'classify',
  'workflow_compose', 'workflow_debug', 'brain_select', 'brain_create_select',
]);
const GENERATION_OPERATIONS = new Set([
  'generate', 'complete', 'rewrite', 'summarize', 'explain',
  'code_generate', 'content_generate',
]);
function requiredString(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`Indra ${field} is required.`);
  return value.trim();
}
/** Classification is deterministic and contract-driven; unknown operations fail closed. */
export function classifyIndraOperation(operation) {
  const normalized = requiredString(operation, 'operation').toLowerCase();
  if (DECISION_OPERATIONS.has(normalized)) return 'decision';
  if (GENERATION_OPERATIONS.has(normalized)) return 'generation';
  throw new RangeError(`Unsupported Indra operation "${normalized}". Supply a registered decision or generation operation.`);
}
export function normalizeIndraRequest(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Indra request must be an object.');
  const operation = requiredString(input.operation, 'operation').toLowerCase();
  const operationClass = input.operationClass
    ? requiredString(input.operationClass, 'operationClass').toLowerCase()
    : classifyIndraOperation(operation);
  if (!INDRA_OPERATION_CLASSES.includes(operationClass)) throw new RangeError('Indra operationClass must be "decision" or "generation".');
  const expectedClass = classifyIndraOperation(operation);
  if (operationClass !== expectedClass) throw new Error(`Indra operation "${operation}" belongs to "${expectedClass}", not "${operationClass}".`);
  const payload = input.payload ?? {};
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TypeError('Indra payload must be an object.');
  return Object.freeze({
    operation, operationClass, payload,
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
    operation: request.operation,
    operationClass: request.operationClass,
    gravityProfileId: INDRA_ROUTING_PROFILES[request.operationClass],
    executionKind: request.operationClass === 'decision' ? 'structured_decision' : 'token_generation',
    intelligenceSpec: request.operationClass === 'generation' ? request.intelligenceSpec : null,
    workingBrainId: request.workingBrainId,
    payload: request.payload,
    metadata: request.metadata,
    fallbackPolicy: 'same_operation_class_only',
  });
}
