import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDelegationGuidance, buildExternalHandoffEnvelope, evaluateDelegationPressure,
  getDelegationBoundary, normalizeBudgetSnapshot, normalizeProgressCheckpoint,
} from '../../shared/work-socket-delegation-contract.mjs';
import { createWorkSocketDelegationService, WorkSocketDelegationError } from './work-socket-delegation-service.mjs';

const budget = (inputUsed = 10, outputUsed = 10) => ({
  maxInputTokens: 100, maxOutputTokens: 100, maxTotalTokens: 200,
  inputUsedTokens: inputUsed, outputUsedTokens: outputUsed,
});
const checkpoint = (overrides = {}) => ({
  agentId: 'agent-a', status: 'partially_completed', summary: 'Partial implementation saved',
  completed: ['Schema inspected'], remaining: ['Wire MCP adapter'],
  findings: ['Existing task_events is append-only'], blockers: [],
  evidenceRefs: ['commit:abc123'], nextAction: 'Implement the adapter', budget: budget(), ...overrides,
});

test('delegation boundary preserves hierarchy and requires canonical task atomisation', () => {
  assert.equal(getDelegationBoundary('vision').childLevel, 'goal');
  assert.equal(getDelegationBoundary('goal').childLevel, 'task');
  assert.equal(getDelegationBoundary('task').requiresCanonicalAtomization, true);
});
test('budget pressure distinguishes unknown, approaching and exhausted states', () => {
  assert.equal(normalizeBudgetSnapshot({}).status, 'budget_unconfigured');
  assert.equal(evaluateDelegationPressure({ level: 'goal', budget: budget(80, 10) }).action, 'prepare_handoff');
  assert.equal(evaluateDelegationPressure({ level: 'goal', budget: budget(101, 10) }).action, 'checkpoint_required');
  assert.equal(evaluateDelegationPressure({ level: 'goal', budget: budget(), hasUnfinishedWork: false }).action, 'continue_or_finalize');
});
test('checkpoint is bounded and preserves handoff-relevant fields', () => {
  const value = normalizeProgressCheckpoint(checkpoint());
  assert.equal(value.status, 'partially_completed');
  assert.deepEqual(value.remaining, ['Wire MCP adapter']);
  assert.throws(() => normalizeProgressCheckpoint(checkpoint({ summary: '' })), /summary/);
  assert.throws(() => normalizeProgressCheckpoint(checkpoint({ completed: Array(40).fill('x') })), /at most/);
});
test('guidance keeps agent at assigned abstraction level and never asks ATAX to spawn', () => {
  const guidance = buildDelegationGuidance({ level: 'vision', title: 'Vision A', budget: budget(85, 10) });
  assert.equal(guidance.assignedLevel, 'vision');
  assert.equal(guidance.childLevel, 'goal');
  assert.equal(guidance.recommendedAction, 'prepare_handoff');
  assert.equal(guidance.ataxSpawnsAgents, false);
  assert.match(guidance.instructions.join(' '), /external orchestrator/i);
});
test('handoff envelope includes journal, checkpoint, acceptance and independent verification gate', () => {
  const envelope = buildExternalHandoffEnvelope({
    socketId: 'socket-1', level: 'task', checkpoint: checkpoint(),
    journal: [{ event_type: 'heartbeat', message: 'checkpoint' }],
    acceptance: ['Child task verified'],
  });
  assert.equal(envelope.handoffKind, 'external_transient_agent_continuation');
  assert.equal(envelope.dispatch.performedByAtax, false);
  assert.equal(envelope.verification.selfVerificationAllowed, false);
  assert.equal(envelope.journal.length, 1);
  assert.deepEqual(envelope.acceptance, ['Child task verified']);
});
function adapters(overrides = {}) {
  const calls = [];
  return {
    calls,
    getSocket: async () => ({ id: 'socket-1', level: 'goal', title: 'Goal A', status: 'in_progress' }),
    getBudgetSnapshot: async () => budget(),
    getProgressJournal: async () => [{ event_type: 'heartbeat', message: 'checkpoint' }],
    checkClaim: async () => true,
    appendCheckpoint: async () => { calls.push('checkpoint'); return { persisted: true, eventId: 'event-1' }; },
    releaseClaim: async () => { calls.push('release'); return { released: true }; },
    ...overrides,
  };
}
test('service persists checkpoint before releasing claim and prepares but does not dispatch', async () => {
  const a = adapters();
  const service = createWorkSocketDelegationService(a);
  const result = await service.checkpointAndPrepareHandoff({
    socketId: 'socket-1', agentId: 'agent-a', claimToken: 'fence-1', checkpoint: checkpoint(),
    acceptance: ['Child task verified'],
  });
  assert.deepEqual(a.calls, ['checkpoint', 'release']);
  assert.equal(result.status, 'handoff_prepared');
  assert.equal(result.dispatchPerformed, false);
});
test('service refuses to checkpoint after claim fencing is lost', async () => {
  const a = adapters({ checkClaim: async () => false });
  const service = createWorkSocketDelegationService(a);
  await assert.rejects(() => service.checkpointAndPrepareHandoff({
    socketId: 'socket-1', agentId: 'agent-a', claimToken: 'stale', checkpoint: checkpoint(),
  }), (error) => error instanceof WorkSocketDelegationError && error.code === 'claim_not_owned');
  assert.deepEqual(a.calls, []);
});
test('service never releases a claim when checkpoint persistence is unconfirmed', async () => {
  const a = adapters({ appendCheckpoint: async () => ({ persisted: false }) });
  const service = createWorkSocketDelegationService(a);
  await assert.rejects(() => service.checkpointAndPrepareHandoff({
    socketId: 'socket-1', agentId: 'agent-a', claimToken: 'fence-1', checkpoint: checkpoint(),
  }), (error) => error instanceof WorkSocketDelegationError && error.code === 'checkpoint_not_persisted');
  assert.deepEqual(a.calls, []);
});
