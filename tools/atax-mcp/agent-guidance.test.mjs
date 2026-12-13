import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentGuidance, attachAgentGuidance } from './agent-guidance.mjs';

const candidates = [{
  category: 'memory_consolidation',
  message: 'Preserve the verified architecture decision in the selected Working Brain.',
  reason: 'A durable decision was observed.',
  suggested_action: 'review_memory_candidate',
}];

test('tips do not appear before the action threshold', () => {
  const result = buildAgentGuidance({ actionCount: 4, candidates, random: () => 0 });
  assert.equal(result.delivered, false);
  assert.equal(result.reason, 'minimum_action_count_not_reached');
});
test('tips can be delivered deterministically after the threshold', () => {
  const result = buildAgentGuidance({ actionCount: 6, candidates, random: () => 0.01, config: { probability: 0.1 } });
  assert.equal(result.delivered, true);
  assert.equal(result.tip.category, 'memory_consolidation');
  assert.equal(result.tip.advisory, true);
});
test('tips respect cooldown and reject irrelevant categories', () => {
  const cooldown = buildAgentGuidance({ actionCount: 10, lastTipActionCount: 5, candidates, random: () => 0, config: { cooldownActions: 8 } });
  assert.equal(cooldown.reason, 'cooldown_active');
  const invalid = buildAgentGuidance({ actionCount: 10, candidates: [{ category: 'execute', message: 'not a guidance category' }], random: () => 0 });
  assert.equal(invalid.reason, 'no_relevant_candidate');
});
test('guidance attachment is additive', () => {
  const result = attachAgentGuidance({ ok: true }, { delivered: true, tip: candidates[0] });
  assert.equal(result.ok, true);
  assert.equal(result._agent_guidance.advisory, true);
});
