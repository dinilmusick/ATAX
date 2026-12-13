/**
 * Chance-based, relevant Agent Guidance policy. Randomness is injected for tests.
 * Contextual documentation remains a separate deterministic channel.
 */
export const AGENT_GUIDANCE_CONTRACT_VERSION = 'agent-guidance-v1';
export const DEFAULT_GUIDANCE_MIN_ACTIONS = 5;
export const DEFAULT_GUIDANCE_COOLDOWN_ACTIONS = 8;
export const GUIDANCE_CATEGORIES = Object.freeze([
  'memory_consolidation', 'self_improvement', 'integration_opportunity',
  'optimization', 'knowledge_discovery',
]);

export function evaluateOpportunisticGuidance({
  actionCount = 0, lastTipActionCount = null,
  minimumActions = DEFAULT_GUIDANCE_MIN_ACTIONS,
  cooldownActions = DEFAULT_GUIDANCE_COOLDOWN_ACTIONS,
  probability = 0.1, random = Math.random, candidates = [],
} = {}) {
  const count = Math.max(0, Math.floor(Number(actionCount) || 0));
  const min = Math.max(0, Math.floor(Number(minimumActions) || 0));
  const cooldown = Math.max(0, Math.floor(Number(cooldownActions) || 0));
  const chance = Number(probability);
  if (count < min) return { delivered: false, reason: 'minimum_action_count_not_reached' };
  if (lastTipActionCount !== null && count - Number(lastTipActionCount) < cooldown) {
    return { delivered: false, reason: 'cooldown_active' };
  }
  if (!Number.isFinite(chance) || chance < 0 || chance > 1) throw new TypeError('probability must be between 0 and 1.');
  const eligible = (Array.isArray(candidates) ? candidates : []).filter((candidate) =>
    candidate && GUIDANCE_CATEGORIES.includes(candidate.category)
    && typeof candidate.message === 'string' && candidate.message.trim());
  if (!eligible.length) return { delivered: false, reason: 'no_relevant_candidate' };
  const sample = Number(random());
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1) throw new TypeError('random must return a number in [0, 1).');
  if (sample >= chance) return { delivered: false, reason: 'probability_not_met' };
  const selected = eligible[0];
  return {
    delivered: true, action_count: count,
    tip: {
      category: selected.category, message: selected.message.trim(),
      reason: selected.reason || null, related_system_key: selected.related_system_key || null,
      related_brain_id: selected.related_brain_id || null,
      suggested_action: selected.suggested_action || null,
      evidence_refs: Array.isArray(selected.evidence_refs) ? selected.evidence_refs : [],
      advisory: true,
    },
  };
}
