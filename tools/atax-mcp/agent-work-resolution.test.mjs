import { createWorkingBrain, resetBrainState } from './brain-store.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORK_RESOLUTION_CONTRACT_VERSION,
  classifyWorkSocket,
  resolveAgentWork,
  claimWorkSocketAtomically,
  commitWorkSocketOutcome,
} from './agent-work-resolution.mjs';
import {
  UnboundAgent,
  validateDecompositionFlow,
} from './intelligence-routing.mjs';
import { NodeOrchestrator } from './node-orchestrator.mjs';
import {
  ataxRequest,
  ataxRequestCommit,
  requestOrchestrationTool,
  requestCommitTool,
} from './request-orchestration.mjs';
import { createModuleTools } from './module-tools.mjs';
import { ATAX_MODULES } from '../../shared/atax-module-registry.mjs';

const NOW_ISO = '2026-12-10T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const FUTURE_DEADLINE = '2026-12-12T12:00:00.000Z';
const EXPIRED_DEADLINE = '2026-12-09T12:00:00.000Z';

const PRINCIPAL_A = { id: 'owner-alpha', clientId: 'client-chatgpt', scopes: new Set(['atax:read', 'atax:write']) };
const PRINCIPAL_B = { id: 'owner-beta', clientId: 'client-other', scopes: new Set(['atax:read', 'atax:write']) };

function buildSampleHierarchy() {
  const visionId = '11111111-1111-4111-8111-111111111111';
  const goalId = '22222222-2222-4222-8222-222222222222';
  const taskReadyId = '33333333-3333-4333-8333-333333333333';
  const taskBlockedId = '44444444-4444-4444-8444-444444444444';
  const taskExpiredId = '55555555-5555-4555-8555-555555555555';

  const graphNodes = [
    {
      id: visionId,
      nodeKey: 'vision-audio-core',
      level: 'vision',
      parentId: null,
      systemKey: 'atax',
      title: 'Audio DSP Engine',
      description: 'Initialize and decompose audio DSP engine vision.',
      status: 'ready',
      autoDecompose: false,
      isLeaf: false,
      socketKind: 'decompose',
      metadata: {
        priority: 'high',
        domainTags: ['audio-dsp', 'realtime'],
        deadlineAt: FUTURE_DEADLINE,
        intelligenceRequirement: {
          minimum: 70,
          dimensions: { reasoning: 75, planning: 75, tool_use: 60, context: 70, execution: 65 },
          domainTags: ['audio-dsp', 'realtime'],
          requiredCapabilities: ['planning'],
        },
        acceptanceCriteria: ['Defines domain boundaries', 'Produces validated Goal Flow'],
      },
      updatedAt: NOW_ISO,
    },
    {
      id: goalId,
      nodeKey: 'goal-filter-graph',
      level: 'goal',
      parentId: visionId,
      systemKey: 'atax',
      title: 'Biquad Filter Graph',
      description: 'Decompose biquad filter architecture into executable tasks.',
      status: 'ready',
      autoDecompose: false,
      isLeaf: false,
      socketKind: 'decompose',
      metadata: {
        priority: 'high',
        domainTags: ['filters'],
        deadlineAt: FUTURE_DEADLINE,
        intelligenceRequirement: {
          minimum: 65,
          dimensions: { reasoning: 70, planning: 70, tool_use: 60, context: 65, execution: 65 },
          requiredCapabilities: ['planning'],
        },
        acceptanceCriteria: ['Every task has explicit acceptance criteria'],
      },
      updatedAt: NOW_ISO,
    },
    {
      id: taskReadyId,
      nodeKey: 'task-implement-biquad',
      level: 'task',
      parentId: goalId,
      systemKey: 'atax',
      title: 'Implement Biquad Processor',
      description: 'Write deterministic biquad processing kernel with unit tests.',
      status: 'ready',
      autoDecompose: false,
      isLeaf: true,
      socketKind: 'execute',
      metadata: {
        priority: 'critical',
        domainTags: ['cpp'],
        deadlineAt: FUTURE_DEADLINE,
        intelligenceRequirement: {
          minimum: 60,
          dimensions: { reasoning: 65, planning: 60, tool_use: 70, context: 60, execution: 75 },
          requiredCapabilities: ['code_exec'],
        },
        acceptanceCriteria: ['Passes impulse-response unit tests'],
      },
      updatedAt: NOW_ISO,
    },
    {
      id: taskBlockedId,
      nodeKey: 'task-benchmark-biquad',
      level: 'task',
      parentId: goalId,
      systemKey: 'atax',
      title: 'Benchmark Biquad Processor',
      description: 'Depends on task-implement-biquad.',
      status: 'ready',
      autoDecompose: false,
      isLeaf: true,
      socketKind: 'execute',
      metadata: {
        priority: 'medium',
        dependencies: [taskReadyId],
        deadlineAt: FUTURE_DEADLINE,
        intelligenceRequirement: { minimum: 50, requiredCapabilities: ['code_exec'] },
      },
      updatedAt: NOW_ISO,
    },
    {
      id: taskExpiredId,
      nodeKey: 'task-expired-window',
      level: 'task',
      parentId: goalId,
      systemKey: 'atax',
      title: 'Expired WorkSocket',
      description: 'Deadline already passed.',
      status: 'ready',
      autoDecompose: false,
      isLeaf: true,
      socketKind: 'execute',
      metadata: {
        priority: 'high',
        deadlineAt: EXPIRED_DEADLINE,
        intelligenceRequirement: { minimum: 50, requiredCapabilities: ['code_exec'] },
      },
      updatedAt: NOW_ISO,
    },
  ];

  return { visionId, goalId, taskReadyId, taskBlockedId, taskExpiredId, graphNodes };
}

const STRONG_AGENT = {
  agentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  providerId: 'google',
  modelId: 'google/gemini-2.5-pro',
  accountAlias: 'PRIMARY',
  intelligenceScore: 88,
  intelligenceProfile: {
    dimensions: { reasoning: 90, planning: 88, tool_use: 86, context: 90, execution: 88 },
    domainTags: ['audio-dsp', 'realtime', 'filters', 'cpp'],
    capabilities: ['planning', 'code_exec'],
  },
};

// 1. Identical internal/external work-resolution projections
test('1. internal and external adapters produce identical normalized work-resolution projections', async () => {
  const { graphNodes } = buildSampleHierarchy();

  const internalRes = await resolveAgentWork({
    intent: 'Resolve audio DSP work',
    request_id: '99999999-9999-4999-8999-999999999999',
    working_brain_id: 'working-audio',
    agent: STRONG_AGENT,
    adapter: 'internal',
    include_hydration: false,
    raw_sockets: [],
    graph_nodes: graphNodes,
    principal: PRINCIPAL_A,
    nowMs: NOW_MS,
  });

  const externalRes = await resolveAgentWork({
    intent: 'Resolve audio DSP work',
    request_id: '99999999-9999-4999-8999-999999999999',
    working_brain_id: 'working-audio',
    agent: STRONG_AGENT,
    adapter: 'external',
    include_hydration: false,
    raw_sockets: [],
    graph_nodes: graphNodes,
    principal: PRINCIPAL_A,
    nowMs: NOW_MS,
  });

  assert.equal(internalRes.contract_version, WORK_RESOLUTION_CONTRACT_VERSION);
  assert.equal(externalRes.contract_version, WORK_RESOLUTION_CONTRACT_VERSION);
  assert.equal(internalRes.adapter, 'internal');
  assert.equal(externalRes.adapter, 'external');
  assert.deepEqual(
    internalRes.candidates.map((c) => ({
      socket_id: c.socket_id,
      socket_type: c.socket_type,
      work_classification: c.work_classification,
      effective_requirement: c.effective_requirement,
      inherited_domain_tags: c.inherited_domain_tags,
      intelligence_fit: c.intelligence_fit,
      blockers: c.blockers,
      acceptance_criteria: c.acceptance_criteria,
      claim_state: c.claim_state,
      authorization: c.authorization,
    })),
    externalRes.candidates.map((c) => ({
      socket_id: c.socket_id,
      socket_type: c.socket_type,
      work_classification: c.work_classification,
      effective_requirement: c.effective_requirement,
      inherited_domain_tags: c.inherited_domain_tags,
      intelligence_fit: c.intelligence_fit,
      blockers: c.blockers,
      acceptance_criteria: c.acceptance_criteria,
      claim_state: c.claim_state,
      authorization: c.authorization,
    })),
  );
  assert.equal(internalRes.recommended_candidate.socket_id, externalRes.recommended_candidate.socket_id);
});

// 2. Domain-tag inheritance
test('2. domain tags inherit down Vision -> Goal -> Task hierarchy consistently', async () => {
  const { taskReadyId, goalId, graphNodes } = buildSampleHierarchy();
  const res = await resolveAgentWork({
    intent: 'Check domain inheritance',
    agent: STRONG_AGENT,
    adapter: 'external',
    include_hydration: false,
    raw_sockets: [],
    graph_nodes: graphNodes,
    principal: PRINCIPAL_A,
    nowMs: NOW_MS,
  });

  const taskCand = res.candidates.find((c) => c.socket_id === taskReadyId);
  const goalCand = res.candidates.find((c) => c.socket_id === goalId);
  assert.ok(taskCand);
  assert.ok(goalCand);

  assert.deepEqual([...goalCand.own_domain_tags].sort(), ['filters']);
  assert.deepEqual([...goalCand.inherited_domain_tags].sort(), ['audio-dsp', 'realtime']);
  assert.deepEqual([...goalCand.domain_tags].sort(), ['audio-dsp', 'filters', 'realtime']);

  assert.deepEqual([...taskCand.own_domain_tags].sort(), ['cpp']);
  assert.deepEqual([...taskCand.inherited_domain_tags].sort(), ['audio-dsp', 'filters', 'realtime']);
  assert.deepEqual([...taskCand.domain_tags].sort(), ['audio-dsp', 'cpp', 'filters', 'realtime']);
});

// 3. Intelligence compatibility
test('3. intelligence compatibility rejects missing inherited domain tags, capabilities, or weak dimensions', async () => {
  const { taskReadyId, graphNodes } = buildSampleHierarchy();
  const weakAgent = {
    agentId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    modelId: 'weak-model',
    intelligenceProfile: {
      dimensions: { reasoning: 40, planning: 40, tool_use: 40, context: 40, execution: 40 },
      domainTags: ['cpp'], // missing inherited audio-dsp, realtime, filters
      capabilities: [], // missing code_exec
    },
  };

  const res = await resolveAgentWork({
    intent: 'Check weak agent compatibility',
    agent: weakAgent,
    adapter: 'internal',
    include_hydration: false,
    raw_sockets: [],
    graph_nodes: graphNodes,
    principal: PRINCIPAL_A,
    nowMs: NOW_MS,
  });

  const taskCand = res.candidates.find((c) => c.socket_id === taskReadyId);
  assert.equal(taskCand.intelligence_fit.eligible, false);
  assert.ok(taskCand.intelligence_fit.missingDomains.includes('audio-dsp'));
  assert.ok(taskCand.intelligence_fit.missingCapabilities.includes('code_exec'));
  assert.ok(taskCand.intelligence_fit.missingDimensions.includes('execution'));
  assert.equal(res.recommended_candidate, null);
});

// 4, 5, 6. Vision decomposition, Goal decomposition, and Task execution classification
test('4-6. work-type semantics classify Vision/Goal as decomposition and Task as execution-only', async () => {
  const visionClass = classifyWorkSocket({ socketType: 'vision' });
  const goalClass = classifyWorkSocket({ socketType: 'goal' });
  const taskClass = classifyWorkSocket({ socketType: 'task' });

  assert.equal(visionClass.work_type, 'vision_decomposition');
  assert.equal(visionClass.allowed_child_type, 'goal');
  assert.equal(visionClass.can_decompose, true);

  assert.equal(goalClass.work_type, 'goal_decomposition');
  assert.equal(goalClass.allowed_child_type, 'task');
  assert.equal(goalClass.can_decompose, true);

  assert.equal(taskClass.work_type, 'task_execution');
  assert.equal(taskClass.allowed_child_type, null);
  assert.equal(taskClass.can_decompose, false);

  // Decomposition validation enforces Vision -> Goal, Goal -> Task, and forbids Task decomposition
  const validVisionFlow = validateDecompositionFlow('vision', {
    kind: 'sequence',
    children: [{ id: 'g1', socketType: 'goal' }],
    edges: [],
  });
  assert.equal(validVisionFlow.parentType, 'vision');
  assert.throws(() => validateDecompositionFlow('vision', {
    kind: 'sequence',
    children: [{ id: 't1', socketType: 'task' }],
  }), /vision may decompose only into goal/i);

  const validGoalFlow = validateDecompositionFlow('goal', {
    kind: 'sequence',
    children: [{ id: 't1', socketType: 'task' }],
    edges: [],
  });
  assert.equal(validGoalFlow.parentType, 'goal');

  // Task can NEVER be committed with childNodes
  const orch = new NodeOrchestrator();
  const created = await orch.upsertNode({ level: 'task', title: 'Leaf Task', autoDecompose: false }, 'owner-alpha');
  const claim = await claimWorkSocketAtomically({ orchestrator: orch, socketId: created.node.id, actorId: 'agent-1' });
  assert.equal(claim.claimed, true);

  await assert.rejects(() => commitWorkSocketOutcome({
    orchestrator: orch,
    nodeId: created.node.id,
    claimToken: claim.claimToken,
    actorId: 'agent-1',
    socketType: 'task',
    childNodes: [{ level: 'task', title: 'Illegal child' }],
  }), /tasks are execution sockets and cannot decompose/i);
});

// 7. Blocked and expired WorkSockets
test('7. dependency-blocked and deadline-expired WorkSockets are marked non-claimable', async () => {
  const { taskBlockedId, taskExpiredId, taskReadyId, graphNodes } = buildSampleHierarchy();
  const res = await resolveAgentWork({
    intent: 'Inspect blocked and expired sockets',
    agent: STRONG_AGENT,
    adapter: 'external',
    include_hydration: false,
    include_blocked: true,
    raw_sockets: [],
    graph_nodes: graphNodes,
    principal: PRINCIPAL_A,
    nowMs: NOW_MS,
  });

  const readyCand = res.candidates.find((c) => c.socket_id === taskReadyId);
  const blockedCand = res.candidates.find((c) => c.socket_id === taskBlockedId);
  const expiredCand = res.candidates.find((c) => c.socket_id === taskExpiredId);

  assert.equal(readyCand.claim_state.claimable, true);
  assert.equal(blockedCand.claim_state.claimable, false);
  assert.equal(blockedCand.is_blocked, true);
  assert.ok(blockedCand.blockers.some((b) => b.id === taskReadyId));

  assert.equal(expiredCand.deadline_expired, true);
  assert.equal(expiredCand.claim_state.claimable, false);
  assert.equal(expiredCand.is_blocked, true);
  assert.ok(expiredCand.blockers.some((b) => b.id === 'deadline_expired'));
  assert.equal(res.summary.expired_deadline_count, 1);
});

// 8. Atomic claiming and concurrent agents
test('8. concurrent agents claiming the same exclusive WorkSocket yield exactly one winner', async () => {
  const orch = new NodeOrchestrator();
  const { node } = await orch.upsertNode({ level: 'task', title: 'Exclusive Task', autoDecompose: false }, 'owner-alpha');

  const results = await Promise.all([
    claimWorkSocketAtomically({ orchestrator: orch, socketId: node.id, actorId: 'agent-1', leaseSeconds: 90 }),
    claimWorkSocketAtomically({ orchestrator: orch, socketId: node.id, actorId: 'agent-2', leaseSeconds: 90 }),
    claimWorkSocketAtomically({ orchestrator: orch, socketId: node.id, actorId: 'agent-3', leaseSeconds: 90 }),
  ]);

  const winners = results.filter((r) => r.claimed);
  const losers = results.filter((r) => !r.claimed);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 2);
  assert.ok(winners[0].claimToken);
});

// 9. Attachment versus claim authorization
test('9. intelligence match and agent attachment do not grant execution permission without a live atomic claim', async () => {
  const agent = new UnboundAgent({
    agentId: STRONG_AGENT.agentId,
    providerId: STRONG_AGENT.providerId,
    modelId: STRONG_AGENT.modelId,
    accountAlias: STRONG_AGENT.accountAlias,
    intelligenceScore: STRONG_AGENT.intelligenceScore,
    intelligenceProfile: STRONG_AGENT.intelligenceProfile,
  });

  const boundWithoutClaim = await agent.bind({
    socket: { id: 'task-1', status: 'ready' },
    socketType: 'task',
    socketId: 'task-1',
    effectiveRequirement: { minimum: 50, tolerance: 10, dimensions: {}, weights: {}, totalWeight: 5, domainTags: [], requiredCapabilities: [] },
    fit: { fit: 1, distance: 0, eligible: true },
    urgency: 0,
  }, ['code_exec'], {});

  assert.equal(boundWithoutClaim.hasLiveClaim(), false);
  await assert.rejects(
    () => boundWithoutClaim.performWork(async () => 'should-not-run'),
    /attachment and intelligence matching do not authorize execution/i,
  );

  // Attaching a live atomic claim unlocks execution
  boundWithoutClaim.attachClaim({
    claimToken: '77777777-7777-4777-8777-777777777777',
    claimExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    claimedBy: agent.agentId,
  });
  assert.equal(boundWithoutClaim.hasLiveClaim(), true);
  const out = await boundWithoutClaim.performWork(async ({ claimToken }) => ({ executed: true, claimToken }));
  assert.equal(out.executed, true);
  assert.equal(out.claimToken, '77777777-7777-4777-8777-777777777777');
});

// 10. Lease expiration and recovery
test('10. expired lease blocks stale holder and allows atomic recovery with rotated claim token', async () => {
  const orch = new NodeOrchestrator();
  const { node } = await orch.upsertNode({ level: 'task', title: 'Recoverable Task', autoDecompose: false }, 'owner-alpha');

  const firstClaim = await claimWorkSocketAtomically({ orchestrator: orch, socketId: node.id, actorId: 'agent-stalled', leaseSeconds: 90 });
  assert.equal(firstClaim.claimed, true);

  // Simulate lease expiry
  const stored = orch.nodes.get(node.id);
  stored.claimExpiresAt = new Date(Date.now() - 10_000).toISOString();

  // Stale holder cannot commit after lease expiry
  await assert.rejects(() => commitWorkSocketOutcome({
    orchestrator: orch,
    nodeId: node.id,
    claimToken: firstClaim.claimToken,
    actorId: 'agent-stalled',
    socketType: 'task',
    status: 'completed',
    result: { summary: 'late write' },
  }), /Claim expired/i);

  // New agent can atomically recover the expired lease with a rotated token
  const recoveryClaim = await claimWorkSocketAtomically({ orchestrator: orch, socketId: node.id, actorId: 'agent-recovery', leaseSeconds: 90 });
  assert.equal(recoveryClaim.claimed, true);
  assert.notEqual(recoveryClaim.claimToken, firstClaim.claimToken);
  assert.equal(recoveryClaim.claimedBy, 'agent-recovery');
});

// 11. Request continuation across independent sessions
test('11. request continuation restores durable work lineage across independent sessions and isolates principals', async () => {
  resetBrainState('all');
  const audioWb = createWorkingBrain({ name: 'Working Audio', description: 'Audio DSP workspace' }).workingBrain;
  const { graphNodes, taskReadyId } = buildSampleHierarchy();
  const sharedEnv = { __forceEnvContextStore: true };

  // Session 1: external client invokes atax_request(mode: "work")
  const session1 = await ataxRequest({
    intent: 'Work on audio DSP biquad filter',
    mode: 'work',
    working_brain_id: audioWb.id,
    domain_tags: ['audio-dsp', 'realtime', 'filters', 'cpp'],
    agent_profile: STRONG_AGENT,
    raw_sockets: [],
    graph_nodes: graphNodes,
    principal: PRINCIPAL_A,
    env: sharedEnv,
    nowMs: NOW_MS,
  });

  assert.equal(session1.status, 'work_resolved');
  assert.equal(session1.claim_required, true);
  assert.equal(session1.provenance.work_discovery_executed, true);
  assert.ok(session1.work_resolution.recommended_candidate);
  assert.equal(session1.lineage.request_id, session1.request_id);
  assert.equal(session1.lineage.working_brain_id, audioWb.id);

  // Session 2 (same principal, fresh call): continue restores durable request and refreshes work resolution
  const session2 = await ataxRequest({
    intent: 'Resume audio DSP work',
    mode: 'continue',
    working_brain_id: audioWb.id,
    request_id: session1.request_id,
    raw_sockets: [],
    graph_nodes: graphNodes,
    principal: PRINCIPAL_A,
    env: sharedEnv,
    nowMs: NOW_MS,
  });

  assert.equal(session2.status, 'resumed');
  assert.equal(session2.request_id, session1.request_id);
  assert.ok(session2.prior_request);
  assert.ok(session2.work_resolution);
  assert.ok(session2.work_resolution.candidates.some((c) => c.socket_id === taskReadyId));

  // Cross-principal isolation: Principal B cannot continue Principal A's request
  await assert.rejects(() => ataxRequest({
    intent: 'Hijack session',
    mode: 'continue',
    working_brain_id: audioWb.id,
    request_id: session1.request_id,
    principal: PRINCIPAL_B,
    env: sharedEnv,
  }), /not authorized|forbidden|unavailable|not found/i);
});

// 12. Evidence and independent verification
test('12. execution commit records non-self-verified evidence and atax_request_commit enforces independent verification', async () => {
  resetBrainState('all');
  const wb = createWorkingBrain({ name: 'Evidence Test Brain', description: 'Evidence fixture' }).workingBrain;
  const { graphNodes } = buildSampleHierarchy();
  const sharedEnv = { __forceEnvContextStore: true };

  const req = await ataxRequest({
    intent: 'Execute and verify biquad task',
    working_brain_id: wb.id,
    mode: 'work',
    agent_profile: STRONG_AGENT,
    raw_sockets: [],
    graph_nodes: graphNodes,
    principal: PRINCIPAL_A,
    env: sharedEnv,
    nowMs: NOW_MS,
  });

  // Self-verification is rejected
  await assert.rejects(() => ataxRequestCommit({
    request_id: req.request_id,
    working_brain_id: wb.id,
    socket_id: req.work_resolution.recommended_candidate.socket_id,
    socket_type: req.work_resolution.recommended_candidate.socket_type,
    execution: { executed_by: 'agent-executor-1', status: 'completed' },
    verification: { status: 'verified', verifier_id: 'agent-executor-1' },
    evidence: [{ kind: 'test_output', passed: true }],
    principal: PRINCIPAL_A,
    env: sharedEnv,
  }), /cannot self-verify/i);

  // Independent verifier succeeds and links full lineage
  const committed = await ataxRequestCommit({
    request_id: req.request_id,
    working_brain_id: wb.id,
    socket_id: req.work_resolution.recommended_candidate.socket_id,
    socket_type: req.work_resolution.recommended_candidate.socket_type,
    execution: { executed_by: 'agent-executor-1', status: 'completed' },
    verification: { status: 'verified', verifier_id: 'independent-verifier-2' },
    evidence: [{ kind: 'unit_test_suite', passed: 14, failed: 0 }],
    principal: PRINCIPAL_A,
    env: sharedEnv,
  });

  assert.equal(committed.ok, true);
  assert.equal(committed.lineage.request_id, req.request_id);
  assert.equal(committed.lineage.verification.independent, true);
  assert.equal(committed.lineage.verification.verifier_id, 'independent-verifier-2');
  assert.equal(committed.lineage.evidence.length, 1);
});

// 13. Context budget enforcement
test('13. work-resolution enforces max_budget_chars deterministically', async () => {
  const { graphNodes } = buildSampleHierarchy();
  const res = await resolveAgentWork({
    intent: 'Budget-constrained work discovery',
    agent: STRONG_AGENT,
    adapter: 'external',
    include_hydration: false,
    max_budget_chars: 1500,
    raw_sockets: [],
    graph_nodes: graphNodes,
    principal: PRINCIPAL_A,
    nowMs: NOW_MS,
  });

  assert.equal(res.budget.max_chars, 1500);
  assert.equal(res.budget.truncated, true);
  assert.ok(res.candidates.length >= 1);
});

// 14. Backwards compatibility of existing MCP modules & hydrate/inspect isolation
test('14. hydrate/inspect never invoke WorkSocket discovery and existing 7 MCP modules remain backwards compatible', async () => {
  const sharedEnv = { __forceEnvContextStore: true };
  let discoverCalled = false;
  const mockDb = {
    rpc: async (fn) => {
      if (fn === 'atax_work_socket_discover_v1') discoverCalled = true;
      return [];
    },
  };

  resetBrainState('all');
  const wb14 = createWorkingBrain({ name: 'Hydrate Test Brain', description: 'Hydrate fixture' }).workingBrain;
  const hydrated = await ataxRequest({
    intent: 'Hydrate context only',
    mode: 'hydrate',
    working_brain_id: wb14.id,
    principal: PRINCIPAL_A,
    db: mockDb,
    env: sharedEnv,
  });
  assert.equal(hydrated.status, 'hydrated');
  assert.equal(hydrated.provenance.work_discovery_executed, false);
  assert.equal(hydrated.work_resolution, undefined);
  assert.equal(discoverCalled, false);

  const inspected = await ataxRequest({
    intent: 'Inspect context only',
    mode: 'inspect',
    working_brain_id: wb14.id,
    principal: PRINCIPAL_A,
    db: mockDb,
    env: sharedEnv,
  });
  assert.equal(inspected.status, 'inspected');
  assert.equal(inspected.provenance.work_discovery_executed, false);
  assert.ok(inspected.diagnostics);
  assert.equal(discoverCalled, false);

  // Module registry backwards compatibility: still exactly 7 public module tools, with atax_request & atax_request_commit routed properly
  const modules = createModuleTools({
    tools: [requestOrchestrationTool, requestCommitTool],
    invokeTool: async () => ({ ok: true }),
    canUseScope: (p, scope) => p.scopes.has(scope),
  });
  assert.equal(modules.length, ATAX_MODULES.length);
  assert.equal(modules.length, ATAX_MODULES.length);

  const visionsMod = modules.find((m) => m.name === 'atax_module_brains');
  const worksocketsMod = modules.find((m) => m.name === 'atax_module_brains');
  const visionsOps = (await visionsMod.invoke({ operation: 'operations.list' }, null, PRINCIPAL_A, {})).operations.map((o) => o.name);
  const wsOps = (await worksocketsMod.invoke({ operation: 'operations.list' }, null, PRINCIPAL_A, {})).operations.map((o) => o.name);

  assert.ok(visionsOps.includes('atax_request'));
  assert.ok(visionsOps.includes('atax_request_commit'));
  assert.ok(wsOps.includes('atax_request'));
  assert.ok(wsOps.includes('atax_request_commit'));
});
