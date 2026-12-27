import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileTaskWorkflowToJS,
  executeTaskWorkflow,
  isExecutionEdge,
} from '../src/utils/taskWorkflowRunner.ts';
import {
  evaluateEvalNode,
  validateVisionsGraphConnection,
} from '../src/utils/executionProjection.ts';
import { buildTaskInternalProjection } from '../src/utils/taskGraphInternals.ts';
import type { TaskGraphNodeData } from '../src/types/substrate.ts';
import {
  executeStoredTaskWorkflow,
  hasStoredTaskWorkflow,
} from './taskWorkflowService.ts';
import * as visualStoreMod from '../tools/atax-mcp/visual-store.mjs';

const visualStore = visualStoreMod as unknown as {
  addCustomEdge: (edge: Record<string, unknown>) => { id: string };
  addScriptNode: (item: Record<string, unknown>) => { id: string };
  addTaskStep: (item: Record<string, unknown>) => { id: string };
  getVisualState: () => {
    customEdges: Array<{ id: string; lastStatus?: string; lastPayload?: string }>;
    taskSteps: Array<{ id: string; completed?: boolean; completedBy?: string }>;
  };
  resetVisualState: (target?: string) => unknown;
};

function makeSampleTask(overrides: Partial<TaskGraphNodeData> = {}): TaskGraphNodeData {
  return {
    id: 'task-wf-1',
    readableKey: 'TASK-WF-1',
    goalId: 'goal-1',
    title: 'Process metrics via Code-Mode workflow',
    description: 'Fetch raw data via capability, transform via JS script, evaluate, and emit output.',
    taskType: 'agent',
    status: 'active',
    verificationStatus: 'pending',
    executionActorType: 'agent',
    inputType: 'json',
    outputType: 'number',
    humanWorkspace: null,
    evalScript: 'gte:100',
    inputs: ['typed:json'],
    outputs: ['typed:number'],
    toolsAvailable: ['metrics-api'],
    contextLimit: null,
    checkpoints: [],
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

test('validateVisionsGraphConnection allows exec-step and exec-out to exec-in and rejects exec-to-data mismatches', () => {
  const stepToCap = validateVisionsGraphConnection({
    source: 'task-checklist:t1',
    target: 'cap-1',
    sourceHandle: 'exec-step:step-1',
    targetHandle: 'exec-in',
  });
  assert.equal(stepToCap.valid, true);
  assert.equal(stepToCap.label, 'exec');

  const execToData = validateVisionsGraphConnection({
    source: 'task-checklist:t1',
    target: 'script-1',
    sourceHandle: 'exec-step:step-1',
    targetHandle: 'in-script:any',
  });
  assert.equal(execToData.valid, false);
  assert.match(execToData.reason || '', /Execution pins/i);

  assert.equal(isExecutionEdge({ sourceHandle: 'exec-step:step-1', targetHandle: 'exec-in' }), true);
  assert.equal(isExecutionEdge({ sourceHandle: 'out-script:any', targetHandle: 'in-data:any' }), false);
});

test('evaluateEvalNode supports sandboxed js: predicates without eval/new Function', () => {
  const passRes = evaluateEvalNode({
    sourceValue: '{"score": 92, "ok": true}',
    expectedValue: '80',
    evaluatorScript: 'js: return value.ok === true && value.score >= Number(expected);',
  });
  assert.equal(passRes.status, 'pass');
  assert.equal(passRes.outputReleased, true);

  const failRes = evaluateEvalNode({
    sourceValue: '{"score": 45, "ok": true}',
    expectedValue: '80',
    evaluatorScript: 'js: return value.ok === true && value.score >= Number(expected);',
  });
  assert.equal(failRes.status, 'fail');
  assert.equal(failRes.outputReleased, false);
  assert.equal(failRes.outputValue, null);
});

test('buildTaskInternalProjection always projects a core Task Evaluator Gate even when evalScript is empty', () => {
  const task = makeSampleTask({ evalScript: '' });
  const proj = buildTaskInternalProjection({
    task,
    scopeKey: `visions:task:${task.id}`,
  });
  assert.equal(proj.evalNodes.length, 1);
  assert.equal(proj.evalNodes[0].title, 'Task Evaluator Gate');
  assert.equal(proj.evalNodes[0].evaluatorScript, 'nonempty');
});

test('executeTaskWorkflow chains numbered action exec pins -> capability -> script -> intra-task eval -> task output with wire traces', async () => {
  const task = makeSampleTask({ evalScript: 'gte:100' });
  const scopeKey = `visions:task:${task.id}`;
  const checklistId = `task-checklist:${task.id}`;

  const result = await executeTaskWorkflow({
    task,
    scopeKey,
    checklistNodeId: checklistId,
    steps: [
      {
        id: 'step-1',
        scopeKey,
        taskId: task.id,
        title: 'Fetch metrics from capability and compute weighted total',
        completed: false,
        capabilitySlugs: ['metrics-api'],
        scriptNodeIds: ['script-1'],
        links: [],
        createdAt: '2026-12-07T00:00:00.000Z',
        order: 0,
      },
    ],
    attachedCapabilities: [
      {
        id: 'cap-1',
        scopeKey,
        kind: 'capability',
        targetId: 'metrics-api',
        targetSlug: 'metrics-api',
        title: 'Metrics API',
        x: 300,
        y: 100,
      },
    ],
    scriptNodes: [
      {
        id: 'script-1',
        scopeKey,
        title: 'Sum & Scale',
        code: 'const rows = input.rows || []; return rows.reduce((a, b) => a + b, 0) * 10;',
        x: 600,
        y: 100,
      },
    ],
    objectVariables: [
      {
        id: 'var-out',
        scopeKey,
        ownerScope: 'task',
        ownerId: task.id,
        operation: 'set',
        portBinding: 'output',
        name: 'Task Output',
        valueType: 'number',
        value: '',
        x: 1100,
        y: 100,
      },
    ],
    fieldBreakNodes: [],
    evalNodes: [
      {
        id: `task-internal:${task.id}:eval:script`,
        scopeKey,
        title: 'Intra-Task Score Check',
        sourceType: 'number',
        expectedValue: '100',
        evaluatorScript: 'gte:100',
        lastStatus: 'pending',
        x: 860,
        y: 100,
      },
    ],
    branchingNodes: [],
    edges: [
      {
        id: 'e-exec-1',
        scopeKey,
        source: checklistId,
        target: 'cap-1',
        sourceHandle: 'exec-step:step-1',
        targetHandle: 'exec-in',
        label: 'exec',
      },
      {
        id: 'e-data-1',
        scopeKey,
        source: 'cap-1',
        target: 'script-1',
        sourceHandle: 'out-cap:capabilities',
        targetHandle: 'in-script:any',
        label: 'rows',
      },
      {
        id: 'e-eval-1',
        scopeKey,
        source: 'script-1',
        target: `task-internal:${task.id}:eval:script`,
        sourceHandle: 'out-script:any',
        targetHandle: 'source-in:number',
        label: 'score',
      },
      {
        id: 'e-out-1',
        scopeKey,
        source: `task-internal:${task.id}:eval:script`,
        target: 'var-out',
        sourceHandle: 'gated-out:number',
        targetHandle: 'set:number',
        label: 'final',
      },
    ],
    capabilityExecutor: async (ctx) => {
      assert.equal(ctx.capabilitySlug, 'metrics-api');
      return { rows: [4, 5, 6] }; // sum = 15 -> *10 = 150
    },
  });

  assert.equal(result.status, 'passed');
  assert.equal(result.finalOutput, 150);
  assert.equal(result.serializedFinalOutput, '150');
  assert.equal(result.stepResults.length, 1);
  assert.equal(result.stepResults[0].status, 'passed');
  assert.equal(result.taskEvalResult?.status, 'pass');
  assert.equal(result.wireTraces['e-data-1']?.serializedValue, '{"rows":[4,5,6]}');
  assert.equal(result.wireTraces['e-eval-1']?.serializedValue, '150');
  assert.equal(result.wireTraces['e-out-1']?.serializedValue, '150');
  assert.match(result.compiledJs, /async function runTaskWorkflow/);
  assert.match(result.compiledJs, /capabilities\["metrics-api"\]/);
});

test('executeTaskWorkflow halts and pinpoints exact failed step when intra-task Eval Gate fails', async () => {
  const task = makeSampleTask({ evalScript: 'gte:100' });
  const scopeKey = `visions:task:${task.id}`;
  const checklistId = `task-checklist:${task.id}`;

  const result = await executeTaskWorkflow({
    task,
    scopeKey,
    checklistNodeId: checklistId,
    steps: [
      {
        id: 'step-fail',
        scopeKey,
        taskId: task.id,
        title: 'Produce low score and check intra-task eval',
        completed: false,
        capabilitySlugs: [],
        scriptNodeIds: ['script-low'],
        links: [],
        createdAt: '2026-12-07T00:00:00.000Z',
        order: 0,
      },
    ],
    attachedCapabilities: [],
    scriptNodes: [
      {
        id: 'script-low',
        scopeKey,
        title: 'Low Score Script',
        code: 'return 25;',
        x: 300,
        y: 100,
      },
    ],
    objectVariables: [
      {
        id: 'var-out',
        scopeKey,
        ownerScope: 'task',
        ownerId: task.id,
        operation: 'set',
        portBinding: 'output',
        name: 'Task Output',
        valueType: 'number',
        value: '',
        x: 900,
        y: 100,
      },
    ],
    fieldBreakNodes: [],
    evalNodes: [
      {
        id: 'eval-intra-1',
        scopeKey,
        title: 'Minimum Threshold Gate',
        sourceType: 'number',
        expectedValue: '100',
        evaluatorScript: 'gte:100',
        lastStatus: 'pending',
        x: 600,
        y: 100,
      },
    ],
    branchingNodes: [],
    edges: [
      {
        id: 'e-exec-low',
        scopeKey,
        source: checklistId,
        target: 'script-low',
        sourceHandle: 'exec-step:step-fail',
        targetHandle: 'exec-in',
        label: 'exec',
      },
      {
        id: 'e-low-eval',
        scopeKey,
        source: 'script-low',
        target: 'eval-intra-1',
        sourceHandle: 'out-script:any',
        targetHandle: 'source-in:number',
        label: 'score',
      },
      {
        id: 'e-eval-out',
        scopeKey,
        source: 'eval-intra-1',
        target: 'var-out',
        sourceHandle: 'gated-out:number',
        targetHandle: 'set:number',
        label: 'gated',
      },
    ],
  });

  assert.equal(result.status, 'eval_failed');
  assert.equal(result.stepResults[0].status, 'failed');
  assert.equal(result.stepResults[0].failedNodeId, 'eval-intra-1');
  assert.equal(result.stepResults[0].evalStatus, 'fail');
  assert.equal(result.wireTraces['e-low-eval']?.serializedValue, '25');
  assert.equal(result.wireTraces['e-eval-out']?.status, 'blocked');
  assert.equal(result.nodeTraces['var-out'], undefined);

  const compiled = compileTaskWorkflowToJS({
    task,
    scopeKey,
    checklistNodeId: checklistId,
    steps: [],
    scriptNodes: [],
    attachedCapabilities: [],
    objectVariables: [],
    fieldBreakNodes: [],
    evalNodes: [],
    branchingNodes: [],
    edges: [],
  });
  assert.match(compiled, /runTaskWorkflow/);
});

test('executeStoredTaskWorkflow runs persisted task graph for MCP/periodic agents and writes wire traces to visual-store', async () => {
  const taskId = 'task-agent-stored-1';
  const scopeKey = `visions:task:${taskId}`;
  visualStore.resetVisualState('all');

  assert.equal(hasStoredTaskWorkflow(taskId), false);

  const step = visualStore.addTaskStep({
    id: 'step-stored-1',
    taskId,
    scopeKey,
    title: 'Compute summary metric',
    order: 0,
  });
  const script = visualStore.addScriptNode({
    id: 'script-stored-1',
    scopeKey,
    title: 'Compute 42',
    code: 'return { answer: 42 };',
    x: 400,
    y: 120,
  });
  const edge = visualStore.addCustomEdge({
    id: 'edge-stored-exec',
    scopeKey,
    source: `task-checklist:${taskId}`,
    target: script.id,
    sourceHandle: `exec-step:${step.id}`,
    targetHandle: 'exec-in',
    label: 'exec',
  });

  assert.equal(hasStoredTaskWorkflow(taskId), true);

  const summary = await executeStoredTaskWorkflow(
    {},
    {
      taskId,
      taskTitle: 'Agent Stored Workflow Task',
      actorLabel: 'mcp:test-agent',
      skipRemoteSync: true,
    }
  );

  assert.equal(summary.status, 'passed');
  assert.deepEqual(summary.finalOutput, { answer: 42 });
  assert.equal(summary.taskEvalResult?.status, 'pass');
  assert.equal(summary.wireTraceCount, 1);

  const persisted = visualStore.getVisualState();
  const persistedEdge = persisted.customEdges.find((e) => e.id === edge.id);
  assert.equal(persistedEdge?.lastStatus, 'ok');
  assert.ok(persistedEdge?.lastPayload);
  const persistedStep = persisted.taskSteps.find((s) => s.id === step.id);
  assert.equal(persistedStep?.completed, true);
  assert.equal(persistedStep?.completedBy, 'mcp:test-agent');

  visualStore.resetVisualState('all');
});

test('Code-Mode ScriptNode invokes wired capability endpoints and capability workflows via in-cap:capabilities without leaking raw intermediates', async () => {
  const task = makeSampleTask({
    id: 'task-code-mode-1',
    readableKey: 'TASK-CM-1',
    evalScript: 'gte:2',
    outputType: 'number',
  });
  const scopeKey = `visions:task:${task.id}`;
  const checklistId = `task-checklist:${task.id}`;
  const capCalls: Array<{ capabilitySlug: string; endpointSlug?: string; input: unknown }> = [];
  const wfCalls: Array<{ workflowSlug: string; input: unknown }> = [];

  const result = await executeTaskWorkflow({
    task,
    scopeKey,
    checklistNodeId: checklistId,
    steps: [
      {
        id: 'step-cm-1',
        scopeKey,
        taskId: task.id,
        title: 'Orchestrate GitHub endpoints and release workflow in Code-Mode JS',
        completed: false,
        capabilitySlugs: ['github'],
        scriptNodeIds: ['script-cm-1'],
        links: [],
        createdAt: '2026-12-08T00:00:00.000Z',
        order: 0,
      },
    ],
    attachedCapabilities: [
      {
        id: 'cap-gh',
        scopeKey,
        kind: 'capability',
        targetId: 'github',
        targetSlug: 'github',
        title: 'GitHub',
        x: 200,
        y: 260,
      },
      {
        id: 'wf-rel',
        scopeKey,
        kind: 'workflow',
        targetId: 'wf-release-1',
        targetSlug: 'release-pipeline',
        title: 'Release Pipeline',
        x: 200,
        y: 380,
      },
    ],
    scriptNodes: [
      {
        id: 'script-cm-1',
        scopeKey,
        title: 'Code-Mode Orchestrator',
        inputType: 'json',
        outputType: 'number',
        code: [
          'const prs = await capabilities["github"].call("list-prs", { repo: input.repo });',
          'const checks = await capabilities["github"]["get-checks"]({ prCount: prs.items.length });',
          'const deploy = await workflows["release-pipeline"]({ passed: checks.passed });',
          'return deploy.mergedCount;',
        ].join('\n'),
        x: 520,
        y: 120,
      },
    ],
    objectVariables: [
      {
        id: 'var-in-cm',
        scopeKey,
        ownerScope: 'task',
        ownerId: task.id,
        operation: 'get',
        portBinding: 'input',
        name: 'Task Input',
        valueType: 'json',
        value: '{"repo":"dinilmusick/ATAX"}',
        x: 200,
        y: 120,
      },
      {
        id: 'var-out-cm',
        scopeKey,
        ownerScope: 'task',
        ownerId: task.id,
        operation: 'set',
        portBinding: 'output',
        name: 'Task Output',
        valueType: 'number',
        value: '',
        x: 1080,
        y: 120,
      },
    ],
    fieldBreakNodes: [],
    evalNodes: [
      {
        id: `task-internal:${task.id}:eval:script`,
        scopeKey,
        title: 'Merged Count Check',
        sourceType: 'number',
        expectedValue: '2',
        evaluatorScript: 'gte:2',
        lastStatus: 'pending',
        x: 820,
        y: 120,
      },
    ],
    branchingNodes: [],
    edges: [
      {
        id: 'e-cm-exec',
        scopeKey,
        source: checklistId,
        target: 'script-cm-1',
        sourceHandle: 'exec-step:step-cm-1',
        targetHandle: 'exec-in',
        label: 'exec',
      },
      {
        id: 'e-cm-in',
        scopeKey,
        source: 'var-in-cm',
        target: 'script-cm-1',
        sourceHandle: 'get:json',
        targetHandle: 'in-script:json',
        label: 'payload',
      },
      {
        id: 'e-cm-cap',
        scopeKey,
        source: 'cap-gh',
        target: 'script-cm-1',
        sourceHandle: 'out-cap:capabilities',
        targetHandle: 'in-cap:capabilities',
        label: 'capabilities',
      },
      {
        id: 'e-cm-wf',
        scopeKey,
        source: 'wf-rel',
        target: 'script-cm-1',
        sourceHandle: 'out-cap:capabilities',
        targetHandle: 'in-cap:capabilities',
        label: 'capabilities',
      },
      {
        id: 'e-cm-eval',
        scopeKey,
        source: 'script-cm-1',
        target: `task-internal:${task.id}:eval:script`,
        sourceHandle: 'out-script:number',
        targetHandle: 'source-in:number',
        label: 'mergedCount',
      },
      {
        id: 'e-cm-out',
        scopeKey,
        source: `task-internal:${task.id}:eval:script`,
        target: 'var-out-cm',
        sourceHandle: 'gated-out:number',
        targetHandle: 'set:number',
        label: 'final',
      },
    ],
    capabilityEndpointsBySlug: {
      github: ['list-prs', 'get-checks'],
    },
    capabilityExecutor: async (ctx) => {
      capCalls.push({
        capabilitySlug: ctx.capabilitySlug,
        endpointSlug: ctx.endpointSlug,
        input: ctx.input,
      });
      if (ctx.endpointSlug === 'list-prs') {
        return { items: [{ number: 1915 }, { number: 1916 }, { number: 1917 }] };
      }
      if (ctx.endpointSlug === 'get-checks') {
        return { passed: 3 };
      }
      throw new Error(`Unexpected endpoint: ${ctx.endpointSlug}`);
    },
    workflowExecutor: async (ctx) => {
      wfCalls.push({ workflowSlug: ctx.workflowSlug, input: ctx.input });
      return { mergedCount: (ctx.input as { passed: number }).passed };
    },
  });

  assert.equal(result.status, 'passed', result.error || 'workflow failed');
  assert.equal(result.finalOutput, 3);
  assert.equal(result.serializedFinalOutput, '3');
  assert.equal(capCalls.length, 2);
  assert.equal(capCalls[0].endpointSlug, 'list-prs');
  assert.equal(capCalls[1].endpointSlug, 'get-checks');
  assert.equal(wfCalls.length, 1);
  assert.equal(wfCalls[0].workflowSlug, 'release-pipeline');
  assert.equal(result.wireTraces['e-cm-cap']?.serializedValue, 'bound:capability:github');
  assert.equal(result.wireTraces['e-cm-wf']?.serializedValue, 'bound:workflow:release-pipeline');
});
