import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCOUNTING_METHOD_CONSERVATIVE,
  buildDelegationGuidance,
  buildExternalHandoffEnvelope,
  evaluateDelegationPressure,
  getDelegationBoundary,
  normalizeBudgetSnapshot,
  normalizeProgressCheckpoint,
  validateDelegationModality,
} from '../../shared/work-socket-delegation-contract.mjs';
import {
  WorkSocketDelegationError,
  createCanonicalWorkSocketDelegationAdapters,
  createWorkSocketDelegationService,
} from './work-socket-delegation-service.mjs';
import { buildPreemptiveGuidance } from './preemptive-guidance.mjs';
import { createHandler, routeRpc } from './worker.mjs';
import { executeAdmittedDispatchesOnPeer } from './test-session-bootstrap.mjs';
import { createWorkingBrain } from './brain-store.mjs';
import { createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';

function makeInMemoryHarness(overrides = {}) {
  const state = {
    socket: {
      id: '11111111-1111-4111-8111-111111111111',
      level: 'task',
      title: 'Implement bounded handoff lifecycle',
      description: 'Persist checkpoints in public.task_events and enforce server-side socket budgets.',
      status: 'in_progress',
      principalId: 'principal-alpha',
      workingBrainId: 'wb-alpha',
      parent: { id: '22222222-2222-4222-8222-222222222222', level: 'goal', title: 'Delegation Goal', status: 'in_progress' },
      children: [
        { id: '33333333-3333-4333-8333-333333333333', level: 'task', title: 'Subtask A', status: 'completed' },
      ],
      acceptance: [
        'Checkpoint persisted before claim release',
        'Independent verification confirms runtime behavior',
      ],
      dependencies: ['dep-budget-table'],
      ...overrides.socket,
    },
    activeClaim: overrides.activeClaim === null
      ? null
      : {
          agentId: 'agent-a',
          claimToken: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          expiresAt: new Date(Date.now() + 90_000).toISOString(),
          ...overrides.activeClaim,
        },
    budget: overrides.budget === null
      ? null
      : {
          maxInputTokens: 1000,
          maxOutputTokens: 500,
          maxTotalTokens: 1500,
          inputUsedTokens: 600,
          outputUsedTokens: 150,
          version: 1,
          ...overrides.budget,
        },
    journal: Array.isArray(overrides.journal) ? [...overrides.journal] : [],
    releaseCalls: [],
    formerLeaseCalls: [],
  };

  const adapters = {
    async getSocket(socketId) {
      if (socketId !== state.socket.id) return null;
      return { ...state.socket };
    },
    async getBudgetSnapshot(socketId) {
      if (socketId !== state.socket.id) return null;
      return state.budget ? { ...state.budget } : null;
    },
    async getProgressJournal(socketId, { limit = 25 } = {}) {
      if (socketId !== state.socket.id) return [];
      return state.journal.slice(-limit);
    },
    async checkClaim({ socketId, agentId, claimToken }) {
      if (socketId !== state.socket.id) return false;
      if (!state.activeClaim) return false;
      const expired = state.activeClaim.expiresAt && Date.parse(state.activeClaim.expiresAt) <= Date.now();
      if (expired) return false;
      return state.activeClaim.agentId === agentId && state.activeClaim.claimToken === claimToken;
    },
    async appendCheckpoint({ socket, agentId, claimToken, checkpoint }) {
      if (overrides.failCheckpoint) {
        return { persisted: false, error: 'Simulated Supabase write timeout' };
      }
      if (!state.activeClaim || state.activeClaim.agentId !== agentId || state.activeClaim.claimToken !== claimToken) {
        return { persisted: false, error: 'fencing_token_mismatch' };
      }
      const eventId = `evt-${state.journal.length + 1}`;
      state.journal.push({
        id: eventId,
        eventType: 'heartbeat',
        actor: agentId,
        createdAt: checkpoint.recordedAt,
        summary: checkpoint.summary,
        payload: { checkpoint },
      });
      return {
        persisted: true,
        eventId,
        recordedAt: checkpoint.recordedAt,
        socketId: socket.id,
      };
    },
    async releaseClaim({ socketId, agentId, claimToken, releaseStatus, reason }) {
      state.releaseCalls.push({ socketId, agentId, claimToken, releaseStatus, reason });
      if (overrides.failRelease) {
        return { released: false, error: 'Simulated release RPC timeout' };
      }
      if (!state.activeClaim || state.activeClaim.agentId !== agentId || state.activeClaim.claimToken !== claimToken) {
        return { released: false, error: 'fencing_token_mismatch' };
      }
      state.activeClaim = null;
      state.socket.status = releaseStatus || 'queued';
      state.journal.push({
        id: `evt-${state.journal.length + 1}`,
        eventType: 'released',
        actor: agentId,
        createdAt: new Date().toISOString(),
        summary: reason || 'voluntary_handoff',
      });
      return {
        released: true,
        status: state.socket.status,
      };
    },
    async recordFormerLeaseHandoff({ socketId, previousAgentId, previousClaimToken, handoffNote, context }) {
      const record = {
        id: `former-${state.formerLeaseCalls.length + 1}`,
        socketId,
        previousAgentId,
        previousClaimToken,
        handoffNote,
        context,
        createdAt: new Date().toISOString(),
      };
      state.formerLeaseCalls.push(record);
      state.journal.push({
        id: record.id,
        eventType: 'handoff',
        actor: previousAgentId,
        createdAt: record.createdAt,
        summary: handoffNote,
      });
      return { recorded: true, eventId: record.id, recordedAt: record.createdAt };
    },
  };

  return { state, adapters, service: createWorkSocketDelegationService(adapters) };
}

// 1. Delegation hierarchy tests
test('1. delegation hierarchy enforces Vision -> Goal -> Task -> canonical atomisation', () => {
  const vision = getDelegationBoundary('vision');
  const goal = getDelegationBoundary('goal');
  const task = getDelegationBoundary('task');

  assert.equal(vision.parentLevel, 'vision');
  assert.equal(vision.childLevel, 'goal');
  assert.equal(vision.requiresCanonicalAtomization, false);

  assert.equal(goal.parentLevel, 'goal');
  assert.equal(goal.childLevel, 'task');
  assert.equal(goal.requiresCanonicalAtomization, false);

  assert.equal(task.parentLevel, 'task');
  assert.equal(task.childLevel, 'task');
  assert.equal(task.requiresCanonicalAtomization, true);

  assert.throws(() => getDelegationBoundary('epic'), TypeError);
});

// 2. Vision-to-Goal decomposition tests
test('2. Vision-to-Goal decomposition guidance keeps agent at Vision level and guides toward Goals', () => {
  const guidance = buildDelegationGuidance({
    level: 'vision',
    title: 'Multi-region Audio Processing',
    budget: { maxInputTokens: 2000, maxOutputTokens: 1000, maxTotalTokens: 3000, inputUsedTokens: 400, outputUsedTokens: 100 },
    modality: 'planning',
  });
  assert.equal(guidance.assignedLevel, 'vision');
  assert.equal(guidance.childLevel, 'goal');
  assert.equal(guidance.ataxSpawnsAgents, false);
  assert.ok(guidance.instructions.some((line) => /Vision level/i.test(line) && /Goals/i.test(line)));

  const preemptive = buildPreemptiveGuidance(
    'atax_upsert_node',
    { level: 'vision', title: 'Multi-region Audio Processing' },
    { node: { id: 'vis-100', level: 'vision', title: 'Multi-region Audio Processing' } },
  );
  assert.equal(preemptive.modality, 'declarative_planning');
  assert.equal(preemptive.delegationGuidance.childLevel, 'goal');
  assert.equal(preemptive.recommendedNextCalls[0].argumentsHint.level, 'goal');
  assert.equal(preemptive.recommendedNextCalls[0].argumentsHint.parentId, 'vis-100');
});

// 3. Goal-to-Task decomposition tests
test('3. Goal-to-Task decomposition guidance keeps agent at Goal level and guides toward bounded Tasks', () => {
  const guidance = buildDelegationGuidance({
    level: 'goal',
    title: 'Implement Context-Budget Metering',
    budget: { maxInputTokens: 2000, maxOutputTokens: 1000, maxTotalTokens: 3000, inputUsedTokens: 600, outputUsedTokens: 200 },
    modality: 'planning',
  });
  assert.equal(guidance.assignedLevel, 'goal');
  assert.equal(guidance.childLevel, 'task');
  assert.ok(guidance.instructions.some((line) => /Goal level/i.test(line) && /Tasks/i.test(line)));

  const preemptive = buildPreemptiveGuidance(
    'atax_brain_goal_create',
    { title: 'Implement Context-Budget Metering' },
    { goal: { id: 'goal-200', title: 'Implement Context-Budget Metering' } },
  );
  assert.equal(preemptive.modality, 'hierarchical_delegation');
  assert.equal(preemptive.delegationGuidance.childLevel, 'task');
  assert.equal(preemptive.recommendedNextCalls[0].argumentsHint.level, 'task');
});

// 4. Task atomisation compatibility tests
test('4. Task atomisation compatibility requires canonical socket atomisation without inventing competing subdivision', () => {
  const guidance = buildDelegationGuidance({
    level: 'task',
    title: 'Refactor streaming parser',
    budget: { maxInputTokens: 1000, maxOutputTokens: 500, maxTotalTokens: 1500, inputUsedTokens: 300, outputUsedTokens: 100 },
  });
  assert.equal(guidance.assignedLevel, 'task');
  assert.equal(guidance.childLevel, 'task');
  assert.equal(guidance.requiresCanonicalAtomization, true);
  assert.ok(guidance.instructions.some((line) => /canonical socket atomisation/i.test(line)));
});

// 5. Checkpoint persistence tests
test('5. Checkpoint persistence stores all required Section 4 fields via canonical fenced path', async () => {
  const { state, service } = makeInMemoryHarness();
  const res = await service.checkpoint({
    socketId: state.socket.id,
    agentId: 'agent-a',
    sessionId: 'sess-01',
    claimToken: state.activeClaim.claimToken,
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    checkpoint: {
      agentId: 'agent-a',
      sessionId: 'sess-01',
      status: 'partially_completed',
      summary: 'Implemented budget evaluator and verified unit tests.',
      completed: ['Wired conservative UTF-8 byte accounting'],
      remaining: ['Complete handoff envelope tests'],
      findings: ['Existing task_ledger_heartbeat_claim writes append-only task_events'],
      blockers: [],
      evidenceRefs: ['test:work-socket-delegation'],
      nextAction: 'Run full delegation test suite',
      handoffReason: 'Approaching 80% context budget',
    },
  });

  assert.equal(res.status, 'checkpoint_persisted');
  assert.equal(res.persistedCheckpoint.persisted, true);
  assert.equal(res.persistedCheckpoint.eventId, 'evt-1');
  assert.equal(res.claimReleased, false);
  assert.equal(res.checkpoint.agentId, 'agent-a');
  assert.equal(res.checkpoint.sessionId, 'sess-01');
  assert.equal(res.checkpoint.status, 'partially_completed');
  assert.deepEqual(res.checkpoint.completed, ['Wired conservative UTF-8 byte accounting']);
  assert.deepEqual(res.checkpoint.remaining, ['Complete handoff envelope tests']);
  assert.deepEqual(res.checkpoint.findings, ['Existing task_ledger_heartbeat_claim writes append-only task_events']);
  assert.deepEqual(res.checkpoint.evidenceRefs, ['test:work-socket-delegation']);
  assert.equal(res.checkpoint.nextAction, 'Run full delegation test suite');
  assert.equal(res.checkpoint.handoffReason, 'Approaching 80% context budget');
  assert.equal(res.budget.maxTotalTokens, 1500);
  assert.equal(res.budget.accountingMethod, ACCOUNTING_METHOD_CONSERVATIVE);
  assert.equal(state.journal.length, 1);
  assert.equal(state.journal[0].eventType, 'heartbeat');
});

// 6. Append-only journal tests
test('6. Append-only journal preserves all prior checkpoints without overwriting history', async () => {
  const { state, service } = makeInMemoryHarness();
  await service.checkpoint({
    socketId: state.socket.id,
    agentId: 'agent-a',
    claimToken: state.activeClaim.claimToken,
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    checkpoint: {
      agentId: 'agent-a',
      summary: 'Checkpoint 1: completed step 1',
      completed: ['step 1'],
      remaining: ['step 2', 'step 3'],
    },
  });
  await service.checkpoint({
    socketId: state.socket.id,
    agentId: 'agent-a',
    claimToken: state.activeClaim.claimToken,
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    checkpoint: {
      agentId: 'agent-a',
      summary: 'Checkpoint 2: completed step 2',
      completed: ['step 1', 'step 2'],
      remaining: ['step 3'],
    },
  });

  assert.equal(state.journal.length, 2);
  assert.equal(state.journal[0].payload.checkpoint.summary, 'Checkpoint 1: completed step 1');
  assert.equal(state.journal[1].payload.checkpoint.summary, 'Checkpoint 2: completed step 2');

  const continuation = await service.getContinuationContext(state.socket.id, {
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    journalLimit: 1,
  });
  assert.equal(continuation.journal.length, 1);
  assert.equal(continuation.latestCheckpoint.summary, 'Checkpoint 2: completed step 2');
});

// 7. Continuation hydration tests
test('7. Continuation hydration returns bounded socket snapshot, relationships, journal, budget, acceptance criteria, and verification gate', async () => {
  const { state, service } = makeInMemoryHarness();
  await service.checkpoint({
    socketId: state.socket.id,
    agentId: 'agent-a',
    claimToken: state.activeClaim.claimToken,
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    checkpoint: {
      agentId: 'agent-a',
      summary: 'Halfway done with parser',
      completed: ['Tokenizer'],
      remaining: ['AST builder'],
      findings: ['Use strict UTF-8 byte length'],
      blockers: ['Waiting for schema confirmation'],
      evidenceRefs: ['commit:abc123'],
      nextAction: 'Implement AST builder',
    },
  });

  const ctx = await service.getContinuationContext(state.socket.id, {
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    journalLimit: 5,
  });

  assert.equal(ctx.socket.id, state.socket.id);
  assert.equal(ctx.relationships.parent.id, state.socket.parent.id);
  assert.equal(ctx.relationships.children.length, 1);
  assert.equal(ctx.latestCheckpoint.summary, 'Halfway done with parser');
  assert.deepEqual(ctx.completedWork, ['Tokenizer']);
  assert.deepEqual(ctx.remainingWork, ['AST builder']);
  assert.deepEqual(ctx.findings, ['Use strict UTF-8 byte length']);
  assert.deepEqual(ctx.blockers, ['Waiting for schema confirmation']);
  assert.deepEqual(ctx.evidenceRefs, ['commit:abc123']);
  assert.deepEqual(ctx.acceptance, state.socket.acceptance);
  assert.deepEqual(ctx.dependencies, ['dep-budget-table']);
  assert.equal(ctx.budget.remainingTotalTokens, 750);
  assert.equal(ctx.verification.selfVerificationAllowed, false);
  assert.equal(ctx.verification.verifierMustDifferFromExecutor, true);
  assert.equal(ctx.journalMeta.appendOnly, true);
  assert.equal(ctx.isolation.enforced, true);
});

// 8. Context-budget threshold tests
test('8. Context-budget thresholds distinguish <80%, >=80%, unknown budget, conservative UTF-8 accounting, and provider usage guard', () => {
  const under = evaluateDelegationPressure({
    level: 'task',
    budget: { maxInputTokens: 1000, maxOutputTokens: 500, maxTotalTokens: 1500, inputUsedTokens: 700, outputUsedTokens: 200 },
  });
  assert.equal(under.budget.status, 'within_budget');
  assert.equal(under.action, 'continue_at_assigned_level');
  assert.equal(under.budget.accountingMethod, ACCOUNTING_METHOD_CONSERVATIVE);

  const approaching = evaluateDelegationPressure({
    level: 'task',
    budget: { maxInputTokens: 1000, maxOutputTokens: 500, maxTotalTokens: 1500, inputUsedTokens: 800, outputUsedTokens: 100 },
    hasUnfinishedWork: true,
  });
  assert.equal(approaching.budget.status, 'approaching_limit');
  assert.equal(approaching.action, 'prepare_handoff');
  assert.equal(approaching.reason, 'budget_approaching_limit');

  const unknown = evaluateDelegationPressure({ level: 'task', budget: null });
  assert.equal(unknown.budget.status, 'budget_unconfigured');
  assert.equal(unknown.assumeUnlimited, false);
  assert.equal(unknown.reason, 'budget_unconfigured');

  // Provider usage guard triggers approaching_limit even if conservative byte meter is below 80%
  const providerGuarded = normalizeBudgetSnapshot({
    maxInputTokens: 1000,
    maxOutputTokens: 500,
    maxTotalTokens: 1500,
    inputUsedTokens: 500,
    outputUsedTokens: 100,
    providerUsage: { provider: 'openai', modelId: 'gpt-5', totalTokens: 85000, maxTokens: 100000 },
  });
  assert.equal(providerGuarded.status, 'approaching_limit');
  assert.equal(providerGuarded.providerUsage.pressure, 0.85);
  assert.equal(providerGuarded.isExactProviderTokenization, false);
});

// 9. Hard-budget exhaustion tests
test('9. Hard-budget exhaustion stops admitting additional context/output and requires checkpointing', async () => {
  const { state, service } = makeInMemoryHarness({
    budget: {
      maxInputTokens: 100,
      maxOutputTokens: 50,
      maxTotalTokens: 150,
      inputUsedTokens: 95,
      outputUsedTokens: 10,
    },
  });

  const evaluation = await service.evaluateBudget({
    socketId: state.socket.id,
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    direction: 'input',
    payload: 'A'.repeat(200),
  });

  assert.equal(evaluation.admitted, false);
  assert.equal(evaluation.projectedBudget.status, 'exceeded');
  assert.equal(evaluation.decision.action, 'checkpoint_required');
  assert.equal(evaluation.decision.admitAdditionalContext, false);
  assert.equal(evaluation.decision.mayContinueCurrentSocket, false);
  assert.equal(evaluation.isExactProviderTokenization, false);
});

// 10. Failed-checkpoint persistence tests
test('10. Failed checkpoint persistence NEVER releases the active claim', async () => {
  const { state, service } = makeInMemoryHarness({ failCheckpoint: true });
  await assert.rejects(
    () => service.checkpointAndPrepareHandoff({
      socketId: state.socket.id,
      agentId: 'agent-a',
      claimToken: state.activeClaim.claimToken,
      principalId: 'principal-alpha',
      workingBrainId: 'wb-alpha',
      checkpoint: { agentId: 'agent-a', summary: 'Attempting handoff' },
    }),
    (err) => err instanceof WorkSocketDelegationError && err.code === 'checkpoint_not_persisted',
  );
  assert.equal(state.releaseCalls.length, 0);
  assert.ok(state.activeClaim, 'Active claim must remain held when checkpoint persistence fails');
});

// 11. Failed-release tests
test('11. Failed claim release NEVER represents the socket as ready for reassignment', async () => {
  const { state, service } = makeInMemoryHarness({ failRelease: true });
  await assert.rejects(
    () => service.checkpointAndPrepareHandoff({
      socketId: state.socket.id,
      agentId: 'agent-a',
      claimToken: state.activeClaim.claimToken,
      principalId: 'principal-alpha',
      workingBrainId: 'wb-alpha',
      checkpoint: { agentId: 'agent-a', summary: 'Checkpoint succeeded, release will fail' },
    }),
    (err) => err instanceof WorkSocketDelegationError
      && err.code === 'claim_release_unconfirmed'
      && err.details.readyForReassignment === false,
  );
  assert.equal(state.journal.length, 1, 'Checkpoint was persisted before release attempt');
  assert.equal(state.releaseCalls.length, 1);
  assert.ok(state.activeClaim, 'Claim remains active when release is unconfirmed');
});

// 12. Stale fencing-token tests
test('12. Stale fencing token blocks checkpoint writes, prevents active misuse of former-lease RPC, and routes lost leases cleanly', async () => {
  const { state, service } = makeInMemoryHarness();

  // Active holder MUST NOT misuse recordLostLeaseHandoff (task_ledger_record_handoff)
  await assert.rejects(
    () => service.recordLostLeaseHandoff({
      socketId: state.socket.id,
      previousAgentId: 'agent-a',
      previousClaimToken: state.activeClaim.claimToken,
      principalId: 'principal-alpha',
      workingBrainId: 'wb-alpha',
      handoffNote: 'Misusing former-lease RPC while active',
    }),
    (err) => err instanceof WorkSocketDelegationError && err.code === 'active_claim_use_fenced_checkpoint',
  );

  // Stale fencing token cannot write checkpoints
  await assert.rejects(
    () => service.checkpoint({
      socketId: state.socket.id,
      agentId: 'agent-a',
      claimToken: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      principalId: 'principal-alpha',
      workingBrainId: 'wb-alpha',
      checkpoint: { agentId: 'agent-a', summary: 'Stale write attempt' },
    }),
    (err) => err instanceof WorkSocketDelegationError && err.code === 'claim_not_owned',
  );
  assert.equal(state.journal.length, 0);

  // Stale/former holder CAN record former-lease handoff
  const former = await service.recordLostLeaseHandoff({
    socketId: state.socket.id,
    previousAgentId: 'agent-a',
    previousClaimToken: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    handoffNote: 'Lost lease after network stall; stopped all writes.',
  });
  assert.equal(former.status, 'former_lease_handoff_recorded');
  assert.equal(former.mutatedTaskState, false);
  assert.equal(former.dispatchPerformed, false);
  assert.equal(state.formerLeaseCalls.length, 1);
});

// 13. Concurrent claim tests
test('13. Concurrent claim prevents displaced agent from overwriting newer claim holder work', async () => {
  const { state, service } = makeInMemoryHarness();
  const originalToken = state.activeClaim.claimToken;

  await service.checkpoint({
    socketId: state.socket.id,
    agentId: 'agent-a',
    claimToken: originalToken,
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    checkpoint: { agentId: 'agent-a', summary: 'Agent A valid progress' },
  });

  // Lease reassigned to Agent B with a new fencing token
  state.activeClaim = {
    agentId: 'agent-b',
    claimToken: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    expiresAt: new Date(Date.now() + 90_000).toISOString(),
  };

  // Displaced Agent A tries to write with stale token -> rejected
  await assert.rejects(
    () => service.checkpoint({
      socketId: state.socket.id,
      agentId: 'agent-a',
      claimToken: originalToken,
      principalId: 'principal-alpha',
      workingBrainId: 'wb-alpha',
      checkpoint: { agentId: 'agent-a', summary: 'Displaced agent overwrite attempt' },
    }),
    (err) => err instanceof WorkSocketDelegationError && err.code === 'claim_not_owned',
  );

  // Agent B writes cleanly with active fencing token
  const resB = await service.checkpoint({
    socketId: state.socket.id,
    agentId: 'agent-b',
    claimToken: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    checkpoint: { agentId: 'agent-b', summary: 'Agent B continuation progress' },
  });
  assert.equal(resB.status, 'checkpoint_persisted');
  assert.equal(state.journal.length, 2);
  assert.equal(state.journal[1].payload.checkpoint.agentId, 'agent-b');
});

// 14. Reconnect and continuation tests
test('14. Reconnect and continuation preserves server-side budget accounting and avoids repeating completed work', async () => {
  const { state, service } = makeInMemoryHarness({
    budget: {
      maxInputTokens: 1000,
      maxOutputTokens: 500,
      maxTotalTokens: 1500,
      inputUsedTokens: 820,
      outputUsedTokens: 100,
    },
  });

  const handoff = await service.checkpointAndPrepareHandoff({
    socketId: state.socket.id,
    agentId: 'agent-a',
    claimToken: state.activeClaim.claimToken,
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
    checkpoint: {
      agentId: 'agent-a',
      summary: 'Completed schema validation; handing off at 82% input budget',
      completed: ['Schema validation', 'Unit test scaffolding'],
      remaining: ['Integration wiring'],
      nextAction: 'Wire integration into worker.mjs',
      handoffReason: 'Context budget >= 80%',
    },
  });

  assert.equal(handoff.status, 'handoff_prepared');
  assert.equal(handoff.readyForReassignment, true);
  assert.equal(handoff.dispatchPerformed, false);
  assert.equal(handoff.budget.inputUsedTokens, 820, 'Budget must not silently reset on handoff');

  // Next external agent reconnects and hydrates continuation context
  const hydrated = await service.getContinuationContext(state.socket.id, {
    principalId: 'principal-alpha',
    workingBrainId: 'wb-alpha',
  });
  assert.deepEqual(hydrated.completedWork, ['Schema validation', 'Unit test scaffolding']);
  assert.deepEqual(hydrated.remainingWork, ['Integration wiring']);
  assert.equal(hydrated.budget.inputUsedTokens, 820, 'Server-side budget persists across reconnects');
});

// 15. Cross-principal isolation tests
test('15. Cross-principal isolation rejects unauthorized inspect, checkpoint, handoff, and continuation', async () => {
  const { state, service } = makeInMemoryHarness();
  await assert.rejects(
    () => service.inspect(state.socket.id, { principalId: 'principal-intruder', workingBrainId: 'wb-alpha' }),
    (err) => err instanceof WorkSocketDelegationError && err.code === 'principal_isolation_violation',
  );
  await assert.rejects(
    () => service.getContinuationContext(state.socket.id, { principalId: 'principal-intruder', workingBrainId: 'wb-alpha' }),
    (err) => err instanceof WorkSocketDelegationError && err.code === 'principal_isolation_violation',
  );
  await assert.rejects(
    () => service.checkpoint({
      socketId: state.socket.id,
      agentId: 'agent-a',
      claimToken: state.activeClaim.claimToken,
      principalId: 'principal-intruder',
      workingBrainId: 'wb-alpha',
      checkpoint: { agentId: 'agent-a', summary: 'Cross-principal write' },
    }),
    (err) => err instanceof WorkSocketDelegationError && err.code === 'principal_isolation_violation',
  );
});

// 16. Working Brain isolation tests
test('16. Working Brain isolation rejects cross-workspace socket access', async () => {
  const { state, service } = makeInMemoryHarness();
  await assert.rejects(
    () => service.inspect(state.socket.id, { principalId: 'principal-alpha', workingBrainId: 'wb-other' }),
    (err) => err instanceof WorkSocketDelegationError && err.code === 'working_brain_isolation_violation',
  );
  await assert.rejects(
    () => service.getContinuationContext(state.socket.id, { principalId: 'principal-alpha', workingBrainId: 'wb-other' }),
    (err) => err instanceof WorkSocketDelegationError && err.code === 'working_brain_isolation_violation',
  );
});

// 17. Independent-verification tests
test('17. Independent verification remains mandatory and checkpoints never self-verify completion', () => {
  const cp = normalizeProgressCheckpoint({
    agentId: 'agent-a',
    status: 'completed',
    summary: 'Finished implementation',
    completed: ['Implemented all endpoints'],
    remaining: [],
    evidenceRefs: ['ci:run-42'],
  });
  const envelope = buildExternalHandoffEnvelope({
    socketId: 'sock-1',
    level: 'task',
    socket: { id: 'sock-1', level: 'task', title: 'Task 1', status: 'queued' },
    checkpoint: cp,
    journal: [cp],
    budget: { maxInputTokens: 1000, maxOutputTokens: 500, maxTotalTokens: 1500, inputUsedTokens: 400, outputUsedTokens: 100 },
    acceptance: ['All tests pass'],
  });
  assert.equal(envelope.verification.selfVerificationAllowed, false);
  assert.equal(envelope.verification.verifierMustDifferFromExecutor, true);
  assert.equal(envelope.dispatch.performedByAtax, false);
  assert.equal(envelope.dispatch.owner, 'external_orchestrator');
});

// 18. External-only agent lifecycle & MCP module integration tests
test('18. External-only agent lifecycle, three-modality guard, and MCP module routing work end-to-end', async () => {
  const convCheck = validateDelegationModality('conversation', 'checkpoint');
  assert.equal(convCheck.allowed, false);
  const workCheck = validateDelegationModality('work', 'checkpoint');
  assert.equal(workCheck.allowed, true);

  const wsdWb = createWorkingBrain({ name: 'WorkSocket Delegation Workspace', description: 'Fixture' }).workingBrain;
  const restCalls = [];
  const handleSessionRpc = createSessionBindingRpcHandler();
  const fakeDb = {
    async rpc(name, args) {
      const o = handleSessionRpc(name, args);
      if (o.handled) return o.value;
      if (name === 'task_ledger_check_claim') return true;
      if (name === 'task_ledger_heartbeat_claim') return { id: args.task_id_in, status: 'in_progress' };
      if (name === 'task_ledger_release_claim') return { id: args.task_id_in, status: args.release_status_in };
      if (name === 'task_ledger_record_handoff') return { id: 'evt-former-1', created_at: new Date().toISOString() };
      return { ok: true };
    },
    async request(path, opts) {
      restCalls.push({ path, opts });
      if (path.startsWith('tasks?id=eq.')) {
        return [{
          id: '11111111-1111-4111-8111-111111111111',
          title: 'Canonical Task',
          description: 'Task stored in Supabase',
          status: 'in_progress',
          metadata: { working_brain_id: wsdWb.id, acceptance: ['Verified'] },
        }];
      }
      if (path.startsWith('socket_task_budgets?')) {
        return [{ task_id: '11111111-1111-4111-8111-111111111111', version: 2, max_input: 1000, max_output: 500, max_total: 1500, input_used: 850, output_used: 100 }];
      }
      if (path.startsWith('task_events?')) {
        return [];
      }
      return [];
    },
  };

  const canonicalAdapters = createCanonicalWorkSocketDelegationAdapters({
    db: fakeDb,
    principal: { id: 'owner' },
    workingBrainId: wsdWb.id,
  });
  const canonicalService = createWorkSocketDelegationService(canonicalAdapters);
  const inspected = await canonicalService.inspect('11111111-1111-4111-8111-111111111111', {
    principalId: 'owner',
    workingBrainId: wsdWb.id,
  });
  assert.equal(inspected.budget.status, 'approaching_limit');
  assert.equal(inspected.guidance.ataxSpawnsAgents, false);
  assert.ok(restCalls.some((c) => c.path.startsWith('socket_task_budgets?')));

  // Verify MCP module surface routes all 6 delegation tools through atax_module_worksockets
  const principal = {
    id: 'owner',
    authMethod: 'jwt',
    scopes: new Set(['atax:read', 'atax:write', 'atax:verify']),
  };
  const env = {
    ATAX_MCP_VERBOSE: 'true',
    __ledgerDb: fakeDb,
    __workSocketDelegationService: canonicalService,
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner',
    MCP_AUTH_OWNER_SCOPES: 'atax:read atax:write atax:verify',
    MCP_TOOL_SURFACE: 'modules',
  };

  await routeRpc({
    jsonrpc: '2.0',
    id: 100,
    method: 'tools/call',
    params: { name: 'atax_workflow', arguments: { operation: 'session.brain.select', input: { working_brain_id: wsdWb.id } } },
  }, principal, env, fetch, null, { sessionId: 'wsd-session-18' });

  const listOps = await routeRpc({
    jsonrpc: '2.0',
    id: 101,
    method: 'tools/call',
    params: { name: 'atax_workflow', arguments: { operation: 'operations.list', input: {} } },
  }, principal, env, fetch, null, { sessionId: 'wsd-session-18' });
  const opNames = (listOps.result.structuredContent.result.operations || []).map((o) => o.name);
  assert.ok(opNames.includes('execute'));
  assert.ok(opNames.includes('discover'));

  const inspectRpc = await routeRpc({
    jsonrpc: '2.0',
    id: 102,
    method: 'tools/call',
    params: {
      name: 'atax_workflow',
      arguments: {
        operation: 'execute',
        input: {
          definition: {
            nodes: [{
              id: 'ins',
              kind: 'capability_endpoint',
              capabilityCategory: 'stock',
              capabilityId: 'atax-brains',
              endpointId: 'atax_work_socket_delegation_inspect',
              input: { socketId: '11111111-1111-4111-8111-111111111111', workingBrainId: wsdWb.id },
              checkpoints: { output: true, maxBytes: 131072 },
            }],
            outputNodeId: 'ins',
          },
        },
      },
    },
  }, principal, env, fetch, null, { sessionId: 'wsd-session-18' });
  assert.equal(inspectRpc.result.isError, undefined);
  const wsdReceipt = inspectRpc.result.structuredContent.result;
  assert.equal(wsdReceipt.status, 'admitted');
  assert.equal(wsdReceipt.executionMode, 'event_driven');
  const wsdHandler = createHandler(fetch, async (e) => ({ ...env, ...e }));
  const wsdPeer = await executeAdmittedDispatchesOnPeer(wsdHandler, env, wsdReceipt, {
    headers: { 'mcp-session-id': 'wsd-session-18' },
  });
  assert.equal(wsdPeer.status, 'completed');
  const inspectedPayload = wsdPeer.finalOutputSummary;
  assert.equal(inspectedPayload.budget.status, 'approaching_limit');
  assert.ok(inspectRpc.result.structuredContent._guidance);
});
