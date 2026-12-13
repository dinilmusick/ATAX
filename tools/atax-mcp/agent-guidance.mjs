/**
 * MCP response integration seam for opportunistic Agent Guidance.
 * Durable per-session counters and relevant candidates must be injected by
 * the completing implementation; this module never spawns agents or writes memories.
 */
import { evaluateOpportunisticGuidance } from '../../shared/agent-guidance-contract.mjs';

export function buildAgentGuidance({ actionCount, lastTipActionCount, candidates, config = {}, random = Math.random } = {}) {
  return evaluateOpportunisticGuidance({
    actionCount, lastTipActionCount, candidates, random,
    minimumActions: config.minimumActions,
    cooldownActions: config.cooldownActions,
    probability: config.probability,
  });
}

export function attachAgentGuidance(response, guidance) {
  const base = response && typeof response === 'object' && !Array.isArray(response)
    ? { ...response } : { value: response };
  if (guidance && guidance.delivered && guidance.tip) base._agent_guidance = { ...guidance.tip, advisory: true };
  return base;
}
