import {
  compileTaskToCanonicalWorkflow,
  executeTaskWorkflow,
  type CapabilityExecutorFn,
  type WorkflowExecutorFn,
} from '../src/utils/taskWorkflowRunner.ts';
import { getTaskChecklistNodeId } from '../src/utils/taskGraphInternals.ts';
import type {
  AttachedCapabilityItem,
  BranchingNodeItem,
  CustomEdgeItem,
  EvalNodeItem,
  FieldBreakNodeItem,
  ObjectVariableItem,
  ScriptNodeItem,
  TaskChecklistStepItem,
  TaskWorkflowRunResult,
} from '../src/types/substrate.ts';
import * as visualStoreMod from '../tools/atax-mcp/visual-store.mjs';
import {
  hydrateVisualStateFromSupabase,
  persistVisualStateToSupabase,
} from './visualStateSync.ts';

const visualStore = visualStoreMod as unknown as {
  getVisualState: () => Record<string, unknown>;
  recordTaskWorkflowRunInStore: (runResult: TaskWorkflowRunResult, actorLabel?: string) => unknown;
};

export interface StoredTaskWorkflowExecutionParams {
  taskId: string;
  taskTitle?: string;
  readableKey?: string;
  evalScript?: string;
  onlyStepId?: string | null;
  actorLabel?: string;
  capabilityExecutor?: CapabilityExecutorFn;
  workflowExecutor?: WorkflowExecutorFn;
  capabilityEndpointsBySlug?: Record<string, string[]>;
  timeoutMs?: number;
  skipRemoteSync?: boolean;
}

export interface CompactTaskWorkflowExecutionSummary {
  runId: string;
  taskId: string;
  scopeKey: string;
  status: TaskWorkflowRunResult['status'];
  durationMs: number;
  finalOutput: unknown;
  serializedFinalOutput: string | null;
  taskEvalResult: TaskWorkflowRunResult['taskEvalResult'];
  stepResults: Array<{
    stepId: string;
    stepIndex: number;
    title: string;
    status: string;
    serializedOutput: string | null;
    evalStatus: string | null;
    failedNodeId: string | null;
    error: string | null;
  }>;
  wireTraceCount: number;
  failedStepId: string | null;
  failedNodeId: string | null;
  error: string | null;
  compiledJs: string;
  canonicalWorkflow: {
    schemaVersion: number;
    kind: string;
    taskId: string | null;
    name: string;
    description: string;
    nodes: unknown[];
    edges: unknown[];
  };
}

export function hasStoredTaskWorkflow(taskId: string): boolean {
  const cleanId = String(taskId || '').trim();
  if (!cleanId) return false;
  const scopeKey = `visions:task:${cleanId}`;
  const state = visualStore.getVisualState() as Record<string, unknown[]>;
  const steps = ((state.taskSteps || []) as TaskChecklistStepItem[]).filter(
    (s: TaskChecklistStepItem) => s.scopeKey === scopeKey && s.taskId === cleanId
  );
  if (steps.length === 0) return false;
  const edges = ((state.customEdges || []) as CustomEdgeItem[]).filter(
    (e: CustomEdgeItem) => e.scopeKey === scopeKey
  );
  const scripts = ((state.scriptNodes || []) as ScriptNodeItem[]).filter(
    (sn: ScriptNodeItem) => sn.scopeKey === scopeKey
  );
  return edges.length > 0 || scripts.length > 0;
}

/**
 * Executes a Task's visual Code-Mode node workflow on the server/Worker on behalf of
 * an MCP client agent or a periodically spawned ATAX agent.
 *
 * Persists every wire's last passed payload, node execution trace, step result, and
 * evaluator verdict back to the visual store (and Supabase when configured), while
 * returning a context-clean summary so the agent never has to read raw intermediate
 * tool payloads unless debugging a specific failed wire.
 */
export async function executeStoredTaskWorkflow(
  env: Record<string, string | undefined> = {},
  params: StoredTaskWorkflowExecutionParams
): Promise<CompactTaskWorkflowExecutionSummary> {
  const taskId = String(params.taskId || '').trim();
  if (!taskId) {
    throw new Error('taskId is required to execute a task workflow.');
  }
  const scopeKey = `visions:task:${taskId}`;

  if (!params.skipRemoteSync) {
    await hydrateVisualStateFromSupabase(env).catch(() => undefined);
  }

  const state = visualStore.getVisualState() as Record<string, unknown[]>;
  const steps: TaskChecklistStepItem[] = ((state.taskSteps || []) as TaskChecklistStepItem[])
    .filter((s: TaskChecklistStepItem) => s.scopeKey === scopeKey && s.taskId === taskId)
    .sort((a: TaskChecklistStepItem, b: TaskChecklistStepItem) => a.order - b.order);

  const scriptNodes: ScriptNodeItem[] = ((state.scriptNodes || []) as ScriptNodeItem[]).filter(
    (sn: ScriptNodeItem) => sn.scopeKey === scopeKey
  );
  const attachedCapabilities: AttachedCapabilityItem[] = ((state.attachedCapabilities || []) as AttachedCapabilityItem[]).filter(
    (ac: AttachedCapabilityItem) => ac.scopeKey === scopeKey
  );
  const objectVariables: ObjectVariableItem[] = ((state.objectVariables || []) as ObjectVariableItem[]).filter(
    (ov: ObjectVariableItem) => ov.scopeKey === scopeKey && ov.operation !== 'definition'
  );
  const fieldBreakNodes: FieldBreakNodeItem[] = ((state.fieldBreakNodes || []) as FieldBreakNodeItem[]).filter(
    (fb: FieldBreakNodeItem) => fb.scopeKey === scopeKey
  );
  const storedEvals: EvalNodeItem[] = ((state.evalNodes || []) as EvalNodeItem[]).filter(
    (en: EvalNodeItem) => en.scopeKey === scopeKey
  );
  const branchingNodes: BranchingNodeItem[] = ((state.branchingNodes || []) as BranchingNodeItem[]).filter(
    (bn: BranchingNodeItem) => bn.scopeKey === scopeKey
  );
  const edges: CustomEdgeItem[] = ((state.customEdges || []) as CustomEdgeItem[]).filter(
    (ce: CustomEdgeItem) => ce.scopeKey === scopeKey
  );

  // Ensure the core Task Evaluator Gate is always evaluated even if not explicitly created
  const evalNodes: EvalNodeItem[] = [...storedEvals];
  const hasCoreEval = evalNodes.some((e) =>
    e.id.startsWith(`task-internal:${taskId}:eval:`)
  );
  if (!hasCoreEval) {
    evalNodes.push({
      id: `task-internal:${taskId}:eval:script`,
      scopeKey,
      title: 'Task Evaluator Gate',
      sourceType: 'any',
      expectedValue: '',
      evaluatorScript: (params.evalScript || '').trim() || 'nonempty',
      lastStatus: 'pending',
      x: 840,
      y: 260,
    });
  }

  const graphInput = {
    task: {
      id: taskId,
      readableKey: params.readableKey || `TASK-${taskId.slice(0, 8)}`,
      title: params.taskTitle || `Task ${taskId}`,
      status: 'active',
      evalScript: params.evalScript || '',
      outputType: 'any' as const,
    },
    scopeKey,
    checklistNodeId: getTaskChecklistNodeId(taskId),
    steps,
    scriptNodes,
    attachedCapabilities,
    objectVariables,
    fieldBreakNodes,
    evalNodes,
    branchingNodes,
    edges,
    onlyStepId: params.onlyStepId ?? null,
    capabilityExecutor: params.capabilityExecutor,
    workflowExecutor: params.workflowExecutor,
    capabilityEndpointsBySlug: params.capabilityEndpointsBySlug,
    timeoutMs: params.timeoutMs,
  };
  const canonicalWorkflow = compileTaskToCanonicalWorkflow(graphInput);
  const runResult = await executeTaskWorkflow(graphInput);

  visualStore.recordTaskWorkflowRunInStore(runResult, params.actorLabel || 'agent-workflow-runner');
  if (!params.skipRemoteSync) {
    await persistVisualStateToSupabase(env).catch(() => undefined);
  }

  const failedStep = runResult.stepResults.find((sr) => sr.status === 'failed') || null;

  return {
    runId: runResult.runId,
    taskId: runResult.taskId,
    scopeKey: runResult.scopeKey,
    status: runResult.status,
    durationMs: runResult.durationMs,
    finalOutput: runResult.finalOutput,
    serializedFinalOutput: runResult.serializedFinalOutput,
    taskEvalResult: runResult.taskEvalResult,
    stepResults: runResult.stepResults.map((sr) => ({
      stepId: sr.stepId,
      stepIndex: sr.stepIndex,
      title: sr.title,
      status: sr.status,
      serializedOutput: sr.serializedOutput ?? null,
      evalStatus: sr.evalStatus ?? null,
      failedNodeId: sr.failedNodeId ?? null,
      error: sr.error ?? null,
    })),
    wireTraceCount: Object.keys(runResult.wireTraces).length,
    failedStepId: failedStep?.stepId ?? null,
    failedNodeId: failedStep?.failedNodeId ?? null,
    error: runResult.error ?? null,
    compiledJs: runResult.compiledJs,
    canonicalWorkflow,
  };
}
