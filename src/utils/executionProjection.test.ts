import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVITY_VISUAL_TOKENS,
  arePortTypesCompatible,
  deriveTaskActivityState,
  evaluateEvalNode,
  parseTypedHandle,
  projectTaskExecution,
  propagateActivityStates,
  validateVisionsGraphConnection,
} from './executionProjection.ts';
import type {
  GoalGraphNodeData,
  TaskGraphNodeData,
  VisionGraphNodeData,
} from '../types/substrate.ts';

test('ACTIVITY_VISUAL_TOKENS uses canonical vocabulary across states', () => {
  assert.equal(ACTIVITY_VISUAL_TOKENS.idle.animate, false);
  assert.equal(ACTIVITY_VISUAL_TOKENS.human_active.animate, true);
  assert.equal(ACTIVITY_VISUAL_TOKENS.agent_active.animate, true);
  assert.equal(ACTIVITY_VISUAL_TOKENS.both_active.animate, true);
  assert.equal(ACTIVITY_VISUAL_TOKENS.blocked_error.animate, false);
});

test('deriveTaskActivityState maps durable status, actor, and blocker cleanly', () => {
  assert.equal(
    deriveTaskActivityState({ status: 'queued', executionActorType: 'agent', leaseState: 'no_claim' }),
    'idle'
  );
  assert.equal(
    deriveTaskActivityState({
      status: 'running',
      executionActorType: 'human',
      leaseState: 'lease_valid',
      claimedByHumanSubject: 'user-1',
    }),
    'human_active'
  );
  assert.equal(
    deriveTaskActivityState({
      status: 'running',
      executionActorType: 'agent',
      leaseState: 'lease_valid',
      claimedByAgentId: 'agent-1',
    }),
    'agent_active'
  );
  assert.equal(
    deriveTaskActivityState({
      status: 'running',
      executionActorType: 'agent',
      leaseState: 'lease_valid',
      claimedByHumanSubject: 'user-1',
      claimedByAgentId: 'agent-1',
    }),
    'both_active'
  );
  assert.equal(
    deriveTaskActivityState({
      status: 'blocked',
      executionActorType: 'agent',
      leaseState: 'lease_valid',
      blocker: 'CI failed',
    }),
    'blocked_error'
  );
});

test('propagateActivityStates rolls up Task -> Goal -> Vision without granting claims', () => {
  const visions: VisionGraphNodeData[] = [
    {
      id: 'v1',
      readableKey: 'VIS-1',
      title: 'Vision 1',
      description: '',
      targetType: 'system',
      targetLabel: 'atax',
      status: 'planning',
      goalsCount: 1,
      position: { x: 0, y: 0 },
    },
  ];
  const goals: GoalGraphNodeData[] = [
    {
      id: 'g1',
      readableKey: 'G-1',
      visionId: 'v1',
      title: 'Goal 1',
      goalType: 'feature',
      priority: 1,
      status: 'active',
      blockerNotoriety: 0,
      progress: 0,
      maxIterations: 0,
      currentIteration: 0,
      tasksCount: 2,
      position: { x: 0, y: 0 },
    },
  ];
  const baseTask = (
    id: string,
    actor: 'human' | 'agent',
    status: string,
    leaseState: 'lease_valid' | 'no_claim'
  ): TaskGraphNodeData => ({
    id,
    readableKey: id,
    goalId: 'g1',
    title: id,
    taskType: 'general',
    status,
    verificationStatus: 'not_started',
    executionActorType: actor,
    humanWorkspace: null,
    evalScript: '',
    inputs: [],
    outputs: [],
    toolsAvailable: [],
    contextLimit: null,
    checkpoints: [],
    occupancy: {
      agentDisplayLabel: null,
      claimedAt: null,
      heartbeatAt: null,
      claimExpiresAt: null,
      leaseState,
      currentStep: null,
      blocker: null,
    },
    blockerNotoriety: 0,
    position: { x: 0, y: 0 },
  });

  const propagated = propagateActivityStates(visions, goals, [
    baseTask('t1', 'human', 'running', 'lease_valid'),
    baseTask('t2', 'agent', 'running', 'lease_valid'),
  ]);
  assert.equal(propagated.goals[0].activityState, 'both_active');
  assert.equal(propagated.visions[0].activityState, 'both_active');
});

test('projectTaskExecution projects active context, browser capability isolation, heartbeat, and ledger events without synthesis', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  const proj = projectTaskExecution({
    taskId: 'task-1',
    status: 'running',
    executionActorType: 'agent',
    leaseState: 'lease_valid',
    claimedByAgentId: 'agent-1',
    heartbeatAt: '2026-11-30T11:59:30Z',
    currentStep: 'Inspecting PR #1843',
    toolsAvailable: ['browser-automation'],
    events: [
      {
        id: 1,
        event_type: 'context_read',
        agent_id: 'agent-1',
        message: 'Read Vision spec note',
        payload: { context_node_id: 'sticky-1', context_node_name: 'Spec Note' },
        occurred_at: '2026-11-30T11:59:10Z',
      },
      {
        id: 2,
        event_type: 'browser_action',
        agent_id: 'agent-1',
        message: 'Opened Playwright session',
        payload: { capability_slug: 'browser-automation', session_id: 'pw-sess-1' },
        occurred_at: '2026-11-30T11:59:20Z',
      },
      {
        id: 3,
        event_type: 'heartbeat',
        agent_id: 'agent-1',
        message: 'Running graph projection checks',
        occurred_at: '2026-11-30T11:59:30Z',
      },
    ],
    nowMs: now,
  });

  assert.equal(proj.activityState, 'agent_active');
  assert.equal(proj.activeContextNodeId, 'sticky-1');
  assert.equal(proj.activeCapabilitySlug, 'browser-automation');
  assert.equal(proj.activeEnvironmentKind, 'browser');
  assert.equal(proj.heartbeat.noteId, 'heartbeat-note:task-1');
  assert.equal(proj.heartbeat.text, 'Running graph projection checks');
  assert.equal(proj.heartbeat.stale, false);
  assert.equal(proj.executionLog.length, 3);
  assert.equal(proj.capabilities[0].sessionScope, 'agent_task');
  assert.equal(proj.capabilities[0].usageCount, 1);
  assert.equal(proj.capabilities[0].active, true);
  assert.equal(proj.capabilityUsageCounts?.['browser-automation'], 1);
  assert.equal(proj.contextUsageCounts?.['sticky-1'], 1);
  assert.equal(proj.heartbeatCount, 1);
  assert.equal(proj.variableUsageCounts?.input, 1);

  // Supports object-map tools_used and result_submitted evidence arrays from persisted task_events
  const resultEventProj = projectTaskExecution({
    taskId: 'task-tools-map',
    status: 'completed',
    executionActorType: 'agent',
    leaseState: 'lease_expired',
    toolsAvailable: ['github', 'supabase'],
    events: [
      {
        id: 587,
        event_type: 'result_submitted',
        message: 'PR verified',
        payload: {
          tools_used: { github: 'PR #36', supabase: 'persisted' },
          evidence: [{ type: 'ci' }, { type: 'verification' }],
        },
        occurred_at: '2026-11-30T11:59:30Z',
      },
    ],
    nowMs: now,
  });
  assert.equal(resultEventProj.capabilityUsageCounts?.github, 1);
  assert.equal(resultEventProj.capabilityUsageCounts?.supabase, 1);
  assert.equal(resultEventProj.evalUsageCount, 2);
  assert.equal(resultEventProj.variableUsageCounts?.output, 1);

  // When no heartbeat exists, never synthesize heartbeat text
  const emptyProj = projectTaskExecution({
    taskId: 'task-2',
    status: 'queued',
    executionActorType: 'human',
    leaseState: 'no_claim',
    toolsAvailable: [],
    events: [],
    nowMs: now,
  });
  assert.equal(emptyProj.heartbeat.text, null);
  assert.equal(emptyProj.activeContextNodeId, null);
  assert.equal(emptyProj.capabilities[0].sessionScope, 'human_task');
  assert.equal(emptyProj.capabilities[0].capabilitySlug, 'human-browser');

  // Human and Agent browser sessions must remain strictly isolated even if event carries generic session_id
  const humanProj = projectTaskExecution({
    taskId: 'task-human-1',
    status: 'running',
    executionActorType: 'human',
    leaseState: 'lease_valid',
    claimedByHumanSubject: 'human-1',
    toolsAvailable: ['human-browser'],
    events: [
      {
        id: 10,
        event_type: 'browser_action',
        message: 'Human opened interactive browser',
        payload: { capability_slug: 'human-browser', session_id: 'shared-name' },
        occurred_at: '2026-11-30T11:59:30Z',
      },
    ],
    nowMs: now,
  });
  const agentProj = projectTaskExecution({
    taskId: 'task-agent-1',
    status: 'running',
    executionActorType: 'agent',
    leaseState: 'lease_valid',
    claimedByAgentId: 'agent-1',
    toolsAvailable: ['browser-automation'],
    events: [
      {
        id: 11,
        event_type: 'browser_action',
        message: 'Agent opened Playwright',
        payload: { capability_slug: 'browser-automation', session_id: 'shared-name' },
        occurred_at: '2026-11-30T11:59:30Z',
      },
    ],
    nowMs: now,
  });
  assert.notEqual(humanProj.capabilities[0].sessionId, agentProj.capabilities[0].sessionId);
  assert.ok(humanProj.capabilities[0].sessionId?.startsWith('human_task:task-human-1:'));
  assert.ok(agentProj.capabilities[0].sessionId?.startsWith('agent_task:task-agent-1:'));
});

test('arePortTypesCompatible and evaluateEvalNode enforce typed connections and pass/fail gating', () => {
  assert.equal(arePortTypesCompatible('string', 'string'), true);
  assert.equal(arePortTypesCompatible('string', 'number'), false);
  assert.equal(arePortTypesCompatible('json', 'any'), true);
  assert.deepEqual(parseTypedHandle('set:number'), { role: 'set', dataType: 'number' });

  const passRes = evaluateEvalNode({
    sourceValue: 'build-ok',
    expectedValue: 'build-ok',
    evaluatorScript: 'equals',
  });
  assert.equal(passRes.status, 'pass');
  assert.equal(passRes.outputReleased, true);
  assert.equal(passRes.outputValue, 'build-ok');

  const failRes = evaluateEvalNode({
    sourceValue: 'build-failed',
    expectedValue: 'build-ok',
    evaluatorScript: 'equals',
  });
  assert.equal(failRes.status, 'fail');
  assert.equal(failRes.outputReleased, false);
  assert.equal(failRes.outputValue, null);
});

test('validateVisionsGraphConnection enforces multi-in cap/ctx and single-in typed input ports', () => {
  assert.deepEqual(parseTypedHandle('in-cap:capabilities'), { role: 'in-cap', dataType: 'any' });
  assert.deepEqual(parseTypedHandle('in-ctx:context'), { role: 'in-ctx', dataType: 'any' });
  assert.deepEqual(parseTypedHandle('in-typed:json'), { role: 'in-typed', dataType: 'json' });
  assert.deepEqual(parseTypedHandle('out-typed:json'), { role: 'out-typed', dataType: 'json' });

  // Multi-in capabilities allows multiple incoming connections
  const capRes = validateVisionsGraphConnection(
    { source: 'b2', target: 't1', sourceHandle: 'out-0', targetHandle: 'in-cap:capabilities' },
    [{ source: 'b1', target: 't1', sourceHandle: 'out-0', targetHandle: 'in-cap:capabilities' }]
  );
  assert.equal(capRes.valid, true);

  // Context input rejects typed non-context outputs, accepts sticky out-ctx:context
  const ctxOk = validateVisionsGraphConnection({
    source: 'sticky-1',
    target: 't1',
    sourceHandle: 'out-ctx:context',
    targetHandle: 'in-ctx:context',
  });
  assert.equal(ctxOk.valid, true);

  const ctxBad = validateVisionsGraphConnection({
    source: 't0',
    target: 't1',
    sourceHandle: 'out-typed:number',
    targetHandle: 'in-ctx:context',
  });
  assert.equal(ctxBad.valid, false);

  // Typed Input is single-in & type-checked
  const typedFirst = validateVisionsGraphConnection({
    source: 't0',
    target: 't1',
    sourceHandle: 'out-typed:json',
    targetHandle: 'in-typed:json',
  });
  assert.equal(typedFirst.valid, true);

  const typedSecond = validateVisionsGraphConnection(
    { source: 't2', target: 't1', sourceHandle: 'out-typed:json', targetHandle: 'in-typed:json' },
    [{ source: 't0', target: 't1', sourceHandle: 'out-typed:json', targetHandle: 'in-typed:json' }]
  );
  assert.equal(typedSecond.valid, false);

  const typedMismatch = validateVisionsGraphConnection({
    source: 't0',
    target: 't1',
    sourceHandle: 'out-typed:string',
    targetHandle: 'in-typed:number',
  });
  assert.equal(typedMismatch.valid, false);

  // FieldBreak distinct field-in.* handles allow multiple child nodes to set separate fields independently
  const field1Ok = validateVisionsGraphConnection({
    source: 'task-1',
    target: 'fbreak-1',
    sourceHandle: 'out-typed:string',
    targetHandle: 'field-in.fld_1:string',
  });
  assert.equal(field1Ok.valid, true);

  const field2Ok = validateVisionsGraphConnection(
    {
      source: 'task-2',
      target: 'fbreak-1',
      sourceHandle: 'out-typed:number',
      targetHandle: 'field-in.fld_2:number',
    },
    [
      {
        source: 'task-1',
        target: 'fbreak-1',
        sourceHandle: 'out-typed:string',
        targetHandle: 'field-in.fld_1:string',
      },
    ]
  );
  assert.equal(field2Ok.valid, true);

  // Duplicate wire onto the exact same field-in.* handle is blocked
  const field1Dup = validateVisionsGraphConnection(
    {
      source: 'task-3',
      target: 'fbreak-1',
      sourceHandle: 'out-typed:string',
      targetHandle: 'field-in.fld_1:string',
    },
    [
      {
        source: 'task-1',
        target: 'fbreak-1',
        sourceHandle: 'out-typed:string',
        targetHandle: 'field-in.fld_1:string',
      },
    ]
  );
  assert.equal(field1Dup.valid, false);

  // Type mismatch on a field-in.* handle is rejected
  const fieldTypeMismatch = validateVisionsGraphConnection({
    source: 'task-3',
    target: 'fbreak-1',
    sourceHandle: 'out-typed:boolean',
    targetHandle: 'field-in.fld_2:number',
  });
  assert.equal(fieldTypeMismatch.valid, false);
});

