import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentWorkContinuityError, buildContinuityHandoffEnvelope, buildDelegationGuidance, normalizeContextBudget, normalizeJournalEntry } from '../../shared/agent-work-continuity-contract.mjs';
import { createAgentWorkContinuityService } from './agent-work-continuity-service.mjs';

test('Vision and Goal guidance delegates only to the next canonical level', () => {
  assert.equal(buildDelegationGuidance({ socketType: 'vision' }).delegation.child_socket_type, 'goal');
  assert.equal(buildDelegationGuidance({ socketType: 'goal' }).delegation.child_socket_type, 'task');
  assert.equal(buildDelegationGuidance({ socketType: 'task' }).delegation.child_socket_type, null);
  assert.equal(buildDelegationGuidance({ socketType: 'task' }).budget.handoff_recommended, false);
});
test('ATAX returns external handoff guidance and never claims to spawn agents', () => {
  const result = buildDelegationGuidance({ socketType: 'goal' });
  assert.equal(result.delegation.external_agent_host_required, true);
  assert.equal(result.delegation.atax_spawns_agents, false);
});
test('journal records agent-run identity and completed/remaining work', () => {
  const entry = normalizeJournalEntry({
    socket_type: 'task', socket_id: 'task-1', agent_id: 'agent-a', agent_run_id: 'run-a',
    status: 'partially_completed', summary: 'Implemented API boundary.',
    completed: ['Request validation'], remaining: ['Wire durable adapter'],
    findings: ['Atomic claim remains authoritative'], usage: { input_tokens: 120, output_tokens: 40 },
  });
  assert.equal(entry.agent_run_id, 'run-a');
  assert.deepEqual(entry.remaining, ['Wire durable adapter']);
});
test('budget projection warns near limit and hard-stops at exhaustion', () => {
  const warning = normalizeContextBudget({ max_tokens: 10000, consumed_tokens: 8500 });
  assert.equal(warning.state, 'handoff_recommended');
  assert.equal(warning.remaining_tokens, 1500);
  const exhausted = normalizeContextBudget({ max_tokens: 1000, consumed_tokens: 900, reserved_tokens: 100 });
  assert.equal(exhausted.state, 'exhausted');
  assert.equal(exhausted.handoff_required, true);
});
test('invalid budget and missing journal identity fail closed', () => {
  assert.throws(() => normalizeContextBudget({ max_tokens: -1 }), AgentWorkContinuityError);
  assert.throws(() => normalizeJournalEntry({ socket_type: 'vision' }), AgentWorkContinuityError);
});
test('handoff carries latest journal state and external-host dispatch contract', () => {
  const entry = { socket_type: 'goal', socket_id: 'goal-1', agent_id: 'agent-a', agent_run_id: 'run-a', status: 'partially_completed', summary: 'Decomposed work.', completed: ['API tasks'], remaining: ['Persistence'] };
  const envelope = buildContinuityHandoffEnvelope({ socketType: 'goal', socketId: 'goal-1', agentId: 'agent-a', agentRunId: 'run-a', budget: { max_tokens: 5000, consumed_tokens: 4000 }, journal: [entry] });
  assert.equal(envelope.latest_progress.remaining[0], 'Persistence');
  assert.equal(envelope.dispatch.mode, 'external_agent_handoff_request');
  assert.equal(envelope.dispatch.atax_spawns_or_schedules_agent, false);
  assert.deepEqual(envelope.acceptance_criteria, []);
});
test('service refuses fake durability when persistence adapters are absent', async () => {
  const service = createAgentWorkContinuityService();
  await assert.rejects(service.appendJournalEntry({ socket_type: 'task', socket_id: 'task-1', agent_id: 'agent-a', agent_run_id: 'run-a', summary: 'Progress' }), (e) => e.code === 'adapter_not_implemented');
});
// TODO(handoff): Supabase RPC adapter tests: append-only enforcement, principal isolation,
// deterministic pagination, idempotency and concurrent budget reservation/reconciliation.
// TODO(handoff): End-to-end tests for sequential agent resume, interruption recovery,
// bounded journal hydration, claim fencing, budget exhaustion and external-only lifecycle.

test('service adapters receive trusted principal scope for every durable operation', async () => {
  const seen = [];
  const service = createAgentWorkContinuityService({
    appendJournalEntry: async ({ entry }) => { seen.push(entry.principal_id); return { ok: true }; },
    listJournalEntries: async ({ principalId }) => { seen.push(principalId); return []; },
    checkpointBudget: async ({ principalId, budget }) => { seen.push(principalId); return budget; },
  });
  const principal = { id: 'principal-123' };
  await service.appendJournalEntry({
    socket_type: 'task', socket_id: 'task-1', agent_id: 'agent-a', agent_run_id: 'run-a', summary: 'checkpoint',
  }, { principal });
  await service.getJournal({ socket_type: 'task', socket_id: 'task-1' }, { principal });
  await service.checkpointBudget({
    socket_type: 'task', socket_id: 'task-1', agent_id: 'agent-a', agent_run_id: 'run-a', max_tokens: 1000,
  }, { principal });
  assert.deepEqual(seen, ['principal-123', 'principal-123', 'principal-123']);
});

test('service rejects durable journal access without an authenticated principal', async () => {
  const service = createAgentWorkContinuityService({
    appendJournalEntry: async () => ({ ok: true }),
  });
  await assert.rejects(
    service.appendJournalEntry({
      socket_type: 'task', socket_id: 'task-1', agent_id: 'agent-a', agent_run_id: 'run-a', summary: 'checkpoint',
    }),
    (error) => error.code === 'principal_required',
  );
});
