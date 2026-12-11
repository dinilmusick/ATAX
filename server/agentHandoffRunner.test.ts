import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  executeTargetedAgentHandoff,
  isTargetedHandoffTrigger,
  parseStructuredDecompositionResponse,
  runPeriodicAttendanceCycle,
  type TargetedHandoffTriggerPayload,
} from './agentHandoffRunner.ts';

function makePayload(overrides: Partial<TargetedHandoffTriggerPayload> = {}): TargetedHandoffTriggerPayload {
  return {
    handoffId: 'handoff-test-001',
    socketType: 'vision',
    socketId: 'vision-deep-42',
    rootSocketType: 'vision',
    rootSocketId: 'vision-deep-42',
    modelSelection: {
      selectionStrategy: 'explicit_model',
      providerId: 'google',
      modelId: 'gemini-2.5-flash',
      accountAlias: 'MAIN',
    },
    periodicAttendance: {
      enabled: true,
      cascadeChildren: true,
      maxCycles: 5,
      maxAgents: 2,
      leaseSeconds: 300,
      priority: 'high',
    },
    actorId: 'mcp-client-1',
    reason: 'Test targeted handoff',
    cycleDepth: 0,
    ...overrides,
  };
}

describe('Targeted Agent Handoff Runner', () => {
  it('identifies targeted handoff triggers cleanly', () => {
    assert.equal(isTargetedHandoffTrigger({ trigger_type: 'work_socket_handoff' }), true);
    assert.equal(
      isTargetedHandoffTrigger({
        trigger_type: 'balanced_work',
        payload: { handoffId: 'handoff-abc' },
      }),
      true,
    );
    assert.equal(isTargetedHandoffTrigger({ trigger_type: 'quota.refresh' }), false);
    assert.equal(isTargetedHandoffTrigger({}), false);
  });

  it('executeTargetedAgentHandoff resolves target socket directly without top-20 global queue truncation', async () => {
    const resolvedTargets: Array<{ socketType: string; socketId: string }> = [];
    const claimedSockets: Array<Record<string, unknown>> = [];

    const result = await executeTargetedAgentHandoff(
      {
        __skipRuntimeConfig: true,
        __resolveTargetSocket: async (target: { socketType: string; socketId: string }) => {
          resolvedTargets.push(target);
          return { id: target.socketId, title: 'Socket Ranked #55', description: 'Beyond top 20' };
        },
        __claimSocket: async (args: Record<string, unknown>) => {
          claimedSockets.push(args);
          return {
            claimed: true,
            claimToken: 'lease-tok-55',
            socket: { id: 'task-ranked-55', level: 'task' },
          };
        },
        __executeInference: async () => ({
          providerId: 'google',
          alias: 'MAIN',
          model: 'gemini-2.5-flash',
          text: 'Completed task #55 directly.',
        }),
        __commitOutcome: async (args: Record<string, unknown>) => ({
          ok: true,
          nodeId: args.nodeId,
          childNodes: [],
        }),
      },
      makePayload({
        socketType: 'task',
        socketId: 'task-ranked-55',
        rootSocketType: 'vision',
        rootSocketId: 'vision-root-1',
      }),
    );

    assert.equal(result.ok, true);
    assert.equal(result.claimAcquired, true);
    assert.equal(result.claimTokenPresent, true);
    assert.deepEqual(resolvedTargets, [{ socketType: 'task', socketId: 'task-ranked-55' }]);
    assert.equal(claimedSockets.length, 1);
    assert.equal(claimedSockets[0].socketId, 'task-ranked-55');
  });

  it('executeTargetedAgentHandoff aborts cleanly without LLM inference when claimWorkSocketAtomically yields no claimToken', async () => {
    let inferenceCalled = false;
    let commitCalled = false;

    const result = await executeTargetedAgentHandoff(
      {
        __skipRuntimeConfig: true,
        __resolveTargetSocket: async () => ({ id: 'vision-locked', title: 'Locked Vision' }),
        __claimSocket: async () => ({
          claimed: false,
          claimToken: null,
          reason: 'ALREADY_CLAIMED',
        }),
        __executeInference: async () => {
          inferenceCalled = true;
          return { providerId: 'google', alias: 'MAIN', model: 'gemini-2.5-flash', text: 'Should not run' };
        },
        __commitOutcome: async () => {
          commitCalled = true;
          return { ok: true };
        },
      },
      makePayload({ socketId: 'vision-locked' }),
    );

    assert.equal(result.ok, false);
    assert.equal(result.claimAcquired, false);
    assert.equal(result.claimTokenPresent, false);
    assert.equal(result.error, 'ALREADY_CLAIMED');
    assert.equal(inferenceCalled, false);
    assert.equal(commitCalled, false);
  });

  it('executeTargetedAgentHandoff parses vision/goal JSON decomposition into childNodes + validated decompositionFlow', async () => {
    const parsedDirect = parseStructuredDecompositionResponse(
      JSON.stringify({
        summary: 'Split vision into two goals',
        childNodes: [
          { id: 'goal-a', socketType: 'goal', title: 'Design API', priority: 'high' },
          { id: 'goal-b', socketType: 'goal', title: 'Deploy Workers', dependencies: ['goal-a'] },
        ],
        decompositionFlow: { kind: 'sequence' },
      }),
      'vision',
    );
    assert.equal(parsedDirect.ok, true);
    assert.equal(parsedDirect.childNodes.length, 2);
    assert.equal(parsedDirect.decompositionFlow?.kind, 'sequence');

    let capturedCommit: Record<string, unknown> | null = null;
    const result = await executeTargetedAgentHandoff(
      {
        __skipRuntimeConfig: true,
        __resolveTargetSocket: async () => ({ id: 'vision-decomp-1', title: 'Decompose Platform' }),
        __claimSocket: async () => ({
          claimed: true,
          claimToken: 'lease-tok-decomp',
          socket: { id: 'vision-decomp-1' },
        }),
        __executeInference: async () => ({
          providerId: 'google',
          alias: 'MAIN',
          model: 'gemini-2.5-flash',
          text: JSON.stringify({
            summary: 'Decomposed into 2 goals',
            childNodes: [
              { id: 'goal-1', socketType: 'goal', title: 'Goal One' },
              { id: 'goal-2', socketType: 'goal', title: 'Goal Two' },
            ],
            decompositionFlow: { kind: 'parallel' },
          }),
        }),
        __commitOutcome: async (args: Record<string, unknown>) => {
          capturedCommit = args;
          return { ok: true, childNodes: args.childNodes };
        },
        __enqueueTrigger: async () => ({ triggerId: 'trig-child' }),
      },
      makePayload({ socketType: 'vision', socketId: 'vision-decomp-1', rootSocketId: 'vision-decomp-1' }),
    );

    assert.equal(result.ok, true);
    assert.equal(result.decomposedChildCount, 2);
    assert.ok(capturedCommit);
    const committedChildren = (capturedCommit as Record<string, unknown>).childNodes as Array<Record<string, unknown>>;
    const committedFlow = (capturedCommit as Record<string, unknown>).decompositionFlow as Record<string, unknown>;
    assert.equal(committedChildren.length, 2);
    assert.equal(committedChildren[0].socketType, 'goal');
    assert.equal(committedFlow.kind, 'parallel');
  });

  it('executeTargetedAgentHandoff falls back safely to childNodes=[] when model returns plain prose', async () => {
    let capturedCommit: Record<string, unknown> | null = null;

    const result = await executeTargetedAgentHandoff(
      {
        __skipRuntimeConfig: true,
        __resolveTargetSocket: async () => ({ id: 'goal-prose-1', title: 'Goal Prose' }),
        __claimSocket: async () => ({
          claimed: true,
          claimToken: 'lease-tok-prose',
          socket: { id: 'goal-prose-1' },
        }),
        __executeInference: async () => ({
          providerId: 'google',
          alias: 'MAIN',
          model: 'gemini-2.5-flash',
          text: 'I analyzed the goal and summarized the approach in plain prose without JSON.',
        }),
        __commitOutcome: async (args: Record<string, unknown>) => {
          capturedCommit = args;
          return { ok: true, childNodes: [] };
        },
      },
      makePayload({ socketType: 'goal', socketId: 'goal-prose-1', rootSocketId: 'vision-root' }),
    );

    assert.equal(result.ok, true);
    assert.equal(result.decomposedChildCount, 0);
    assert.equal(result.enqueuedFollowUpTriggers, 0);
    assert.ok(capturedCommit);
    assert.deepEqual((capturedCommit as Record<string, unknown>).childNodes, []);
    assert.equal((capturedCommit as Record<string, unknown>).decompositionFlow, null);
  });

  it('executeTargetedAgentHandoff commits outcome with verification_status=pending_independent_verification and self_verification_allowed=false', async () => {
    let capturedCommit: Record<string, unknown> | null = null;

    const result = await executeTargetedAgentHandoff(
      {
        __skipRuntimeConfig: true,
        __resolveTargetSocket: async () => ({ id: 'task-verify-1', title: 'Verify Flags' }),
        __claimSocket: async () => ({
          claimed: true,
          claimToken: 'lease-tok-verify',
          socket: { id: 'task-verify-1' },
        }),
        __executeInference: async () => ({
          providerId: 'google',
          alias: 'MAIN',
          model: 'gemini-2.5-flash',
          text: 'Task finished with artifacts.',
        }),
        __commitOutcome: async (args: Record<string, unknown>) => {
          capturedCommit = args;
          return { ok: true, childNodes: [] };
        },
      },
      makePayload({ socketType: 'task', socketId: 'task-verify-1', rootSocketId: 'vision-root' }),
    );

    assert.equal(result.ok, true);
    assert.equal(result.verificationStatus, 'pending_independent_verification');
    assert.ok(capturedCommit);
    const commitResult = (capturedCommit as Record<string, unknown>).result as Record<string, unknown>;
    assert.equal((capturedCommit as Record<string, unknown>).claimToken, 'lease-tok-verify');
    assert.equal(commitResult.verification_status, 'pending_independent_verification');
    assert.equal(commitResult.self_verification_allowed, false);
  });

  it('executeTargetedAgentHandoff enqueues follow-up triggers scoped to rootSocketId when cascadeChildren=true', async () => {
    const enqueuedTriggers: Array<Record<string, unknown>> = [];

    const result = await executeTargetedAgentHandoff(
      {
        __skipRuntimeConfig: true,
        __resolveTargetSocket: async () => ({ id: 'goal-cascade-1', title: 'Cascade Goal' }),
        __claimSocket: async () => ({
          claimed: true,
          claimToken: 'lease-tok-cascade',
          socket: { id: 'goal-cascade-1' },
        }),
        __executeInference: async () => ({
          providerId: 'google',
          alias: 'MAIN',
          model: 'gemini-2.5-flash',
          text: JSON.stringify({
            summary: 'Split into 2 tasks',
            childNodes: [
              { id: 'task-c1', socketType: 'task', title: 'Child Task 1' },
              { id: 'task-c2', socketType: 'task', title: 'Child Task 2' },
            ],
            decompositionFlow: { kind: 'sequence' },
          }),
        }),
        __commitOutcome: async (args: Record<string, unknown>) => ({
          ok: true,
          childNodes: args.childNodes,
        }),
        __enqueueTrigger: async (entry: Record<string, unknown>) => {
          enqueuedTriggers.push(entry);
          return { triggerId: `trig-${enqueuedTriggers.length}` };
        },
      },
      makePayload({
        socketType: 'goal',
        socketId: 'goal-cascade-1',
        rootSocketType: 'vision',
        rootSocketId: 'vision-root-99',
        cycleDepth: 1,
      }),
    );

    assert.equal(result.ok, true);
    assert.equal(result.enqueuedFollowUpTriggers, 2);
    assert.equal(enqueuedTriggers.length, 2);
    assert.equal(enqueuedTriggers[0].rootSocketId, 'vision-root-99');
    assert.equal(enqueuedTriggers[0].cycleDepth, 2);
    assert.equal(enqueuedTriggers[0].socketId, 'task-c1');
    assert.equal(enqueuedTriggers[1].socketId, 'task-c2');
  });

  it('runPeriodicAttendanceCycle limits agents and cycles safely within Cloudflare Workers Free budgets', async () => {
    const readyList = Array.from({ length: 15 }, (_, idx) => ({
      socketType: 'task' as const,
      socketId: `task-sub-${idx + 1}`,
    }));
    const claimedIds: string[] = [];

    const cycleRes = await runPeriodicAttendanceCycle(
      {
        __skipRuntimeConfig: true,
        __listReadySubtreeSockets: async () => readyList,
        __resolveTargetSocket: async (s: { socketId: string }) => ({ id: s.socketId, title: s.socketId }),
        __claimSocket: async (args: { socketId: string }) => {
          claimedIds.push(args.socketId);
          return { claimed: true, claimToken: `tok-${args.socketId}`, socket: { id: args.socketId } };
        },
        __selectModel: async () => ({ providerId: 'google', modelId: 'gemini-2.5-flash', accountAlias: 'MAIN' }),
        __executeInference: async () => ({
          providerId: 'google',
          alias: 'MAIN',
          model: 'gemini-2.5-flash',
          text: 'Done',
        }),
        __commitOutcome: async () => ({ ok: true, childNodes: [] }),
      },
      {
        rootSocketType: 'vision',
        rootSocketId: 'vision-big',
        maxAgents: 99, // clamped to 5
        maxCyclesPerAgent: 99, // clamped to 10; total budget capped at 10
        triggerSource: 'cron_scheduled',
      },
    );

    assert.equal(cycleRes.ok, true);
    assert.equal(cycleRes.rootSocketId, 'vision-big');
    assert.ok(cycleRes.agentsSpawned <= 5);
    assert.equal(cycleRes.cyclesExecuted, 10);
    assert.equal(cycleRes.remainingReadySockets, 5);
    assert.equal(cycleRes.deferredReason, 'cycle_budget_reached');
    assert.equal(claimedIds.length, 10);
  });
});
