import test from 'node:test';
import assert from 'node:assert/strict';
import type { TaskGraphNodeData } from '../types/substrate';
import {
  TASK_CHECKLIST_NODE_SIZE,
  TASK_HEARTBEAT_NODE_SIZE,
  buildTaskInternalProjection,
  getTaskChecklistNodeId,
  isProjectedTaskInternalNodeId,
} from './taskGraphInternals';
import { buildParentPortVariables } from './graphFields';

function sampleTask(overrides: Partial<TaskGraphNodeData> = {}): TaskGraphNodeData {
  return {
    id: 'task-abc',
    readableKey: 'TASK-101',
    goalId: 'goal-1',
    title: 'Verify Provider Credentials',
    description: 'Audit and verify GitHub & Cloudflare tokens before launch.',
    taskType: 'verification',
    status: 'waiting',
    verificationStatus: 'pending',
    executionActorType: 'human',
    inputType: 'json',
    outputType: 'json',
    humanWorkspace: {
      instructions: 'Sign into provider console and paste verified fingerprint.',
      resources: [
        {
          label: 'Security Runbook',
          url: 'https://docs.example.com/runbook',
          description: 'Step-by-step verification checklist',
        },
      ],
      resultPrompt: 'Provide signed audit JSON',
    },
    evalScript: 'json.has(status)',
    inputs: ['typed:json'],
    outputs: ['typed:json'],
    toolsAvailable: ['github-oauth', 'vault-audit'],
    contextLimit: { usedTokens: 1200, maxTokens: 8000, windowLabel: '8k' },
    checkpoints: [
      {
        parameterId: 'cp-1',
        predicateKey: 'audit_signed',
        objective: 'Signed audit output attached',
        status: 'passed',
      },
    ],
    occupancy: {
      agentDisplayLabel: null,
      claimedAt: null,
      heartbeatAt: null,
      claimExpiresAt: null,
      leaseState: 'no_claim',
      currentStep: null,
      blocker: null,
    },
    blockerNotoriety: 0,
    position: { x: 0, y: 0 },
    ...overrides,
  };
}

test('buildTaskInternalProjection centers Heartbeat & Checklist with zero internal edges and zero overlap', () => {
  const task = sampleTask();
  const scopeKey = 'visions:task:task-abc';
  const parentPortVars = buildParentPortVariables({
    navLevel: 'task',
    parentNode: task,
  });

  const proj = buildTaskInternalProjection({
    task,
    scopeKey,
    capabilitiesCatalog: [
      {
        id: 'cap-gh',
        slug: 'github-oauth',
        name: 'GitHub OAuth',
        description: 'Repo access capability',
        status: 'active',
        skills: [],
        scripts: [],
        repos: [],
        endpoints: [],
        mcpServers: [],
        mcpExports: [],
      },
    ],
    parentPortVars,
  });

  assert.equal(proj.checklistNode.id, getTaskChecklistNodeId('task-abc'));
  assert.equal(proj.checklistNode.width, TASK_CHECKLIST_NODE_SIZE.width);
  assert.equal(proj.checklistNode.height, TASK_CHECKLIST_NODE_SIZE.height);
  assert.equal(isProjectedTaskInternalNodeId(proj.checklistNode.id, 'task-abc'), true);
  assert.equal(proj.edges.length, 0);

  const hbNote = proj.stickyNotes.find((n) => n.name === 'Human Heartbeat' && n.isHeartbeat);
  assert.ok(hbNote);
  assert.equal(hbNote.width, TASK_HEARTBEAT_NODE_SIZE.width);
  assert.equal(hbNote.height, TASK_HEARTBEAT_NODE_SIZE.height);
  assert.match(hbNote.text, /Status: WAITING/);
  assert.ok(hbNote.y + hbNote.height < proj.checklistNode.y);

  assert.equal(proj.groupBoxes.length, 1);
  assert.ok(proj.stickyNotes.some((n) => n.name === 'Instructions'));
  assert.ok(proj.stickyNotes.some((n) => n.name === 'Task Context'));
  assert.ok(proj.stickyNotes.some((n) => n.name === 'Security Runbook'));
  assert.equal(proj.attachedCapabilities.length, 2);
  assert.equal(proj.attachedCapabilities[0].title, 'GitHub OAuth');
  assert.equal(proj.evalNodes.length, 1);
  assert.equal(proj.evalNodes[0].lastStatus, 'pass');
  assert.equal(proj.objectVariables.length, 2);

  for (const cap of proj.attachedCapabilities) {
    assert.ok(cap.x > proj.groupBoxes[0].x + proj.groupBoxes[0].width);
    assert.ok(cap.x + 210 < proj.checklistNode.x);
  }
  for (const ev of proj.evalNodes) {
    assert.ok(ev.x > proj.checklistNode.x + proj.checklistNode.width);
  }
});

test('buildTaskInternalProjection projects agent heartbeat, lifetime usage counts, active glow, and avoids duplicating user-attached capabilities', () => {
  const task = sampleTask({
    id: 'task-agent-1',
    executionActorType: 'agent',
    status: 'running',
    humanWorkspace: null,
    checkpoints: [],
    evalScript: 'nonempty',
    execution: {
      activityState: 'agent_active',
      activeContextNodeId: 'task-internal:task-agent-1:instructions',
      activeContextName: 'Task Objective',
      activeCapabilitySlug: 'github-oauth',
      activeEnvironmentKind: 'runtime',
      activeEnvironmentSessionId: null,
      heartbeat: {
        noteId: 'hb-1',
        text: 'Running unit checks',
        heartbeatAt: '2026-12-01T10:00:00Z',
        currentStep: 'test_suite',
        stale: false,
      },
      capabilities: [
        {
          capabilitySlug: 'runner-vm',
          capabilityName: 'Runner VM',
          environmentKind: 'vm',
          sessionScope: 'agent_task',
          sessionId: 'sess-9',
          active: false,
          status: 'idle',
          lastActionAt: '2026-12-01T10:00:00Z',
          lastActionMessage: 'Executed suite',
          isolationBoundary: 'isolated',
          usageCount: 4,
        },
      ],
      executionLog: [
        {
          id: 'log-1',
          taskId: 'task-agent-1',
          eventType: 'capability_invoked',
          category: 'capability_invocation',
          actorType: 'agent',
          actorLabel: 'claude-worker',
          message: 'Ran build verification',
          occurredAt: '2026-12-01T10:00:00Z',
          capabilitySlug: 'github-oauth',
        },
      ],
      capabilityUsageCounts: {
        'github-oauth': 7,
        'runner-vm': 4,
      },
      contextUsageCounts: {
        'task-internal:task-agent-1:instructions': 3,
      },
      heartbeatCount: 5,
      evalUsageCount: 2,
      variableUsageCounts: { input: 2, output: 1 },
    },
  });

  const proj = buildTaskInternalProjection({
    task,
    scopeKey: 'visions:task:task-agent-1',
    existingAttachedCaps: [
      {
        id: 'manual-cap-1',
        scopeKey: 'visions:task:task-agent-1',
        kind: 'capability',
        targetId: 'runner-vm',
        targetSlug: 'runner-vm',
        title: 'Runner VM',
        x: 350,
        y: 80,
      },
    ],
  });

  assert.equal(proj.edges.length, 0);
  assert.ok(!proj.attachedCapabilities.some((c) => c.targetSlug === 'runner-vm'));

  const ghCap = proj.attachedCapabilities.find((c) => c.targetSlug === 'github-oauth');
  assert.ok(ghCap);
  assert.equal(ghCap.usageCount, 7);
  assert.equal(ghCap.isActive, true);

  const objectiveNote = proj.stickyNotes.find((n) => n.name === 'Task Objective');
  assert.ok(objectiveNote);
  assert.equal(objectiveNote.usageCount, 3);

  const hbNote = proj.stickyNotes.find((n) => n.name === 'Agent Heartbeat');
  assert.ok(hbNote);
  assert.equal(hbNote.usageCount, 5);
  assert.match(hbNote.text, /Status: RUNNING/);
  assert.match(hbNote.text, /Running unit checks/);

  assert.ok(proj.stickyNotes.some((n) => n.name === 'Execution Feed'));
  assert.equal(proj.evalNodes.length, 1);
  assert.equal(proj.evalNodes[0].title, 'Acceptance Eval Gate');
  assert.equal(proj.evalNodes[0].usageCount, 2);
});
