/**
 * Canonical three-modality interaction contract.
 * Natural-language classification remains an agent responsibility;
 * side-effect boundaries are enforced by MCP dispatch integration.
 */
export const AGENT_INTERACTION_CONTRACT_VERSION = 'agent-interaction-v1';
export const INTERACTION_MODALITIES = Object.freeze({
  CONVERSATION: 'conversation',
  PLANNING: 'planning',
  WORK: 'work',
});
const MODALITIES = new Set(Object.values(INTERACTION_MODALITIES));

export class AgentInteractionError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentInteractionError';
    this.code = code;
    this.details = details;
  }
}

export function normalizeInteractionModality(value) {
  const modality = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!MODALITIES.has(modality)) {
    throw new AgentInteractionError(
      'interaction_modality_required',
      'Choose conversation, planning, or work.',
      { supported_modalities: [...MODALITIES] },
    );
  }
  return modality;
}

/** Missing/ambiguous intent must be clarified; this function never guesses. */
export function resolveInteractionModality({ modality = null, confidence = null, minimumConfidence = 0.75 } = {}) {
  if (!MODALITIES.has(String(modality || '').toLowerCase())) {
    return { status: 'clarification_required', reason: 'modality_not_resolved', supported_modalities: [...MODALITIES] };
  }
  const score = Number(confidence);
  if (!Number.isFinite(score) || score < minimumConfidence) {
    return { status: 'clarification_required', reason: 'modality_confidence_below_threshold', supported_modalities: [...MODALITIES] };
  }
  return { status: 'resolved', modality: String(modality).toLowerCase(), confidence: score };
}

export function getInteractionPolicy(value) {
  const modality = normalizeInteractionModality(value);
  if (modality === 'conversation') return Object.freeze({
    modality, graphRead: true, graphWrite: false, executeWork: false,
    discoverWorkSockets: false, claimWorkSockets: false,
    persistConversationMemory: 'explicit_or_guidance_prompt',
  });
  if (modality === 'planning') return Object.freeze({
    modality, graphRead: true, graphWrite: true, executeWork: false,
    discoverWorkSockets: false, claimWorkSockets: false,
    allowedPlanningEntities: ['vision', 'goal', 'task', 'dependency', 'workflow', 'acceptance', 'verification'],
  });
  return Object.freeze({
    modality, graphRead: true, graphWrite: true, executeWork: true,
    discoverWorkSockets: true, claimWorkSockets: true,
    decompositionAllowed: 'when_required_to_bound_claimed_work',
    requireEvidence: true, requireIndependentVerification: true,
  });
}

export function assertInteractionOperationAllowed(modalityValue, operation) {
  const policy = getInteractionPolicy(modalityValue);
  const op = String(operation || '').trim().toLowerCase();
  const graphMutation = /^(create|update|delete|upsert|mutate|promote|mount|unmount|commit)(:|$)/.test(op);
  const workExecution = /^(discover|claim|execute|submit|verify|finalize)(:|$)/.test(op);
  if (graphMutation && !policy.graphWrite) {
    throw new AgentInteractionError('conversation_is_read_only',
      'Conversation may retrieve context and respond, but cannot mutate planning graph nodes.',
      { modality: policy.modality, operation: op });
  }
  if (workExecution && !policy.executeWork) {
    throw new AgentInteractionError('execution_requires_work_modality',
      'WorkSocket discovery, claiming and execution require the work modality.',
      { modality: policy.modality, operation: op });
  }
  return { allowed: true, modality: policy.modality, operation: op };
}
