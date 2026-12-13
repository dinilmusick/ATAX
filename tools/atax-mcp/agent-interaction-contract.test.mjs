import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTERACTION_MODALITIES, AgentInteractionError, normalizeInteractionModality,
  resolveInteractionModality, getInteractionPolicy, assertInteractionOperationAllowed,
} from '../../shared/agent-interaction-contract.mjs';

test('only conversation, planning and work are public modalities', () => {
  assert.deepEqual(Object.values(INTERACTION_MODALITIES), ['conversation', 'planning', 'work']);
  assert.throws(() => normalizeInteractionModality('GENESIS'), AgentInteractionError);
});
test('ambiguous and low-confidence intent requires clarification', () => {
  assert.equal(resolveInteractionModality({}).status, 'clarification_required');
  assert.equal(resolveInteractionModality({ modality: 'planning', confidence: 0.4 }).status, 'clarification_required');
  assert.equal(resolveInteractionModality({ modality: 'planning', confidence: 0.9 }).modality, 'planning');
});
test('conversation is read-only and cannot mutate nodes or execute sockets', () => {
  assert.equal(getInteractionPolicy('conversation').graphWrite, false);
  assert.doesNotThrow(() => assertInteractionOperationAllowed('conversation', 'read:memory'));
  assert.throws(() => assertInteractionOperationAllowed('conversation', 'create:vision'), (e) => e.code === 'conversation_is_read_only');
  assert.throws(() => assertInteractionOperationAllowed('conversation', 'claim:socket'), (e) => e.code === 'execution_requires_work_modality');
});
test('planning can create structure but cannot claim or execute work', () => {
  assert.doesNotThrow(() => assertInteractionOperationAllowed('planning', 'create:goal'));
  assert.throws(() => assertInteractionOperationAllowed('planning', 'execute:task'), (e) => e.code === 'execution_requires_work_modality');
});
test('work permits execution with evidence and independent verification requirements', () => {
  const policy = getInteractionPolicy('work');
  assert.equal(policy.executeWork, true);
  assert.equal(policy.requireEvidence, true);
  assert.equal(policy.requireIndependentVerification, true);
  assert.doesNotThrow(() => assertInteractionOperationAllowed('work', 'claim:socket'));
});
